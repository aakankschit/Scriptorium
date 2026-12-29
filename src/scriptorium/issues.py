"""Comments as GitHub issues, and issues back as comments.

A coauthor comments in Scriptorium; the comments are kept as drafts on this computer until the
author submits them, one GitHub issue each, assigned to people. Issues come back through
`sync` into a cache, and the ledger shows them as one more round (`ISSUE.42`, see ledger.py).

    drafts(repo) / save_draft / delete_draft     comments not yet sent
    preview(repo, keys) / submit(repo, keys)     who GitHub will email, then make the issues
    sync(repo, reviews_dir)                      read every issue and its replies; send held-back posts
    reply / assign / push_status                 act on one issue

Who holds what: the issue holds the comment's text, author, the quoted sentence and where it was,
assignees, open or closed and the replies. The ledger holds the response, the detailed status and
the rest of the author's decisions, in `reviews/issues/<number>.json` (only when one is set). The
issue's open or closed wins over the ledger's status (ledger.settle). Nothing here writes a
tracked file except to record what a person did to that comment.

An issue is one of ours when its body holds a data block that parses and names one of the paper's
source files, never by its label. Anyone can file an issue on a public repository, so text from
an author who is not an owner, member or collaborator is `trusted: false`: the app does not
apply it. Nothing in a body is run or used as a path.

Errors a person can act on are `github.GitHubError` (a `SystemExit` with a sentence).
"""

from __future__ import annotations

import hashlib
import json
import re
import secrets
import threading
from contextlib import nullcontext
from datetime import datetime, timezone
from pathlib import Path

from . import config as kitconfig
from . import github
from . import history as H
from . import ledger as L
from ._fs import rel_posix
from .ledger import parse_body, permalink, render_body  # noqa: F401  (the body's text lives where the round is composed)

LABEL = "scriptorium"
LABEL_COLOR = "5319e7"
LABEL_TEXT = "A comment made in Scriptorium"
TITLE_MAX = 80
SECTION_MAX = 40
LOGIN = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$")
# Closing an issue: declined and duplicate say "not planned", everything else "completed".
NOT_PLANNED = ("declined", "duplicate")


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _paper(repo: Path) -> Path:
    return kitconfig.find_repo(Path(repo))


# ---------------------------------------------------------------------------
# Titles
# ---------------------------------------------------------------------------

def _plain(text: str) -> str:
    """A heading without its `{#id}` attributes or markup."""
    text = re.sub(r"\{[^}]*\}", "", text)
    text = re.sub(r"!?\[([^\]]*)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"[*`]|(?<!\w)_|_(?!\w)", "", text)
    return re.sub(r"\s+", " ", text).strip(" #")


def heading_of(path: Path) -> str | None:
    """The first heading of a source file, outside its front matter and code."""
    try:
        lines = path.read_text(errors="ignore", encoding="utf-8").splitlines()
    except OSError:
        return None
    return _heading(lines)


def _heading(lines: list[str], at: int | None = None) -> str | None:
    """First heading for a title, or the last heading up to the original selection."""
    i = 0
    if lines and lines[0].strip() == "---":
        i = next((n + 1 for n in range(1, len(lines)) if lines[n].strip() in ("---", "...")), 0)
    fence = None
    found = None
    for ln in lines[i:at]:
        m = re.match(r"^\s*(`{3,}|~{3,})", ln)
        if m:
            fence = None if fence and m.group(1)[0] == fence[0] and len(m.group(1)) >= len(fence) else (fence or m.group(1))
            continue
        if fence:
            continue
        h = re.match(r"^#{1,6}\s+(.+)$", ln)
        if h and _plain(h.group(1)):
            found = _plain(h.group(1))
            if at is None:
                break
    return found


def _fit(text: str, n: int) -> str:
    """`text` cut at a word boundary, with an ellipsis, to at most n characters."""
    if len(text) <= n:
        return text
    cut = text[:n - 1]
    if " " in cut:
        cut = cut.rsplit(" ", 1)[0]
    return cut.rstrip(" ,;:-") + "…"


def title_of(draft: dict, repo: Path) -> str:
    """`{section}: {first words of the comment}`, at most 80 characters."""
    file = rel_posix(draft["file"])
    section = heading_of(_paper(repo) / file) or Path(file).name.removesuffix(".qmd").replace("_", "")
    section = _fit(section, SECTION_MAX)
    words = re.sub(r"\s+", " ", draft.get("comment") or "").strip()
    room = TITLE_MAX - len(section) - 2
    if len(words) <= room:
        words = words.rstrip(".").rstrip()
    words = _fit(words, room) or "a comment on this passage"
    return f"{section}: {words}"


# ---------------------------------------------------------------------------
# Drafts: comments not yet sent
# ---------------------------------------------------------------------------

def _reviews(repo: Path) -> Path:
    """The paper's reviews folder, as the server finds it. The store of drafts, cache and notes is found
    from this folder alone (ledger.issues_store), so the ledger and this module always agree on it."""
    from . import sends
    return sends.reviews_path(kitconfig.load(_paper(repo), strict=False), _paper(repo))


def _drafts_path(repo: Path) -> Path:
    return L.issues_store(_reviews(repo)) / "drafts.json"


def drafts(repo: Path) -> list[dict]:
    got = L.read_json(_drafts_path(repo), {"schema": 1, "drafts": []})
    return [d for d in got.get("drafts") or [] if isinstance(d, dict) and d.get("key")]


def _write_drafts(repo: Path, items: list[dict]) -> None:
    L.write_json(_drafts_path(repo), {"schema": 1, "drafts": items})


def _git(repo: Path, *args: str) -> str:
    return H.git(_paper(repo), *args, check=False)


def head_if_unchanged(repo: Path, file: str) -> str | None:
    """HEAD, when `file` is a file of that version with nothing changed since; else None."""
    repo = _paper(repo)
    head = H.git(repo, "rev-parse", "-q", "--verify", "HEAD^{commit}", check=False)
    if not head:
        return None
    if not H.git(repo, "ls-files", "--", file, check=False):
        return None
    return None if H.git(repo, "status", "--porcelain", "--", file, check=False) else head


def save_draft(repo: Path, draft: dict) -> dict:
    """Make or update (by `key`) a draft. A key, a time and the version it was written against are made
    when they are not given: the version is HEAD only when the file is as HEAD has it."""
    d = dict(draft)
    if not isinstance(d.get("file"), str) or not d["file"].strip():
        raise github.GitHubError("A comment needs the file it is about.")
    d["file"] = rel_posix(d["file"])
    if type(d.get("line")) is not int or d["line"] < 1:
        raise github.GitHubError("A comment needs the line it is about.")
    if type(d.get("end_line")) is not int or d["end_line"] < d["line"]:
        d["end_line"] = d["line"]
    if not (d.get("comment") or "").strip():
        change = d.get("suggestion")
        if not isinstance(change, dict) or change.get("old") == change.get("new"):
            raise github.GitHubError("Write the comment before saving it.")
        d["comment"] = "Suggested change"
    for k in ("quote", "context"):
        d[k] = d.get(k) if isinstance(d.get(k), str) else ""
    sug = d.get("suggestion")
    d["suggestion"] = ({"old": str(sug.get("old") or ""), "new": str(sug.get("new") or "")}
                       if isinstance(sug, dict) else None)
    d["assignees"] = list(dict.fromkeys(a for a in d.get("assignees") or [] if isinstance(a, str) and a))
    d["key"] = d.get("key") or secrets.token_hex(6)
    d["created"] = d.get("created") or _now()
    if "sha" not in d or (d["sha"] is None and not draft.get("key")):   # (a new draft: the app has no version to give)
        d["sha"] = head_if_unchanged(repo, d["file"])
    items = drafts(repo)
    for i, old in enumerate(items):
        if old["key"] == d["key"]:
            items[i] = d
            break
    else:
        items.append(d)
    _write_drafts(repo, items)
    return d


def delete_draft(repo: Path, key: str) -> None:
    _write_drafts(repo, [d for d in drafts(repo) if d["key"] != key])


# ---------------------------------------------------------------------------
# Preview and submit
# ---------------------------------------------------------------------------

def _names(repo: Path) -> dict[str, str]:
    """The name of each coauthor whose GitHub login is linked in the paper's `[coauthors]`."""
    out = {}
    for v in (kitconfig.load(_paper(repo), strict=False).get("coauthors") or {}).values():
        if isinstance(v, dict) and v.get("github") and v.get("name"):
            out[str(v["github"]).lower()] = v["name"]
    return out


def _on_a_remote_branch(repo: Path, sha: str | None) -> bool:
    if not sha:
        return False
    out = _git(repo, "branch", "-r", "--contains", sha)
    return any(ln.strip() and " -> " not in ln for ln in out.splitlines())


def preview(repo: Path, keys: list[str]) -> dict:
    """What submitting would do, asking GitHub only to read: the repository, who is assignable, who
    would be emailed. `problems` (sentences) non-empty means `submit` refuses."""
    facts = github.repo_facts(repo)
    known = {d["key"]: d for d in drafts(repo)}
    chosen = [known[k] for k in keys if k in known]
    problems = []
    if len(chosen) != len(set(keys)) or not keys:
        problems.append("Choose the comments to submit." if not keys else
                        "Some of these comments are no longer drafts. Close this window and look at the drafts again.")
    if not facts["has_issues"]:
        problems.append(f"Issues are turned off for {facts['slug']} on GitHub. Turn them on in the repository's "
                        "settings, then try again.")
    able = {p["login"].lower(): p for p in github.assignable(repo)} if chosen else {}
    names = _names(repo)
    counts: dict[str, int] = {}
    unassignable: list[str] = []
    for d in chosen:
        for login in d["assignees"]:
            if login.lower() in able:
                counts[able[login.lower()]["login"]] = counts.get(able[login.lower()]["login"], 0) + 1
            elif login not in unassignable:
                unassignable.append(login)
    people = [{"login": login, "name": able[login.lower()].get("name") or names.get(login.lower()), "count": n}
              for login, n in counts.items()]
    # A confirmation applies to exactly the drafts and destination shown in the dialog.
    author = _login(github.api("GET", "user"))
    if not author:
        raise github.GitHubError("Sign in to GitHub to confirm who will post these comments.")
    confirmation = _confirmation({**facts, "author": author}, chosen)
    return {"confirmation": confirmation, "author": author, "slug": facts["slug"], "url": facts["url"], "private": facts["private"],
            "visibility": facts["visibility"], "has_issues": facts["has_issues"], "can_push": facts["can_push"],
            "count": len(chosen),
            "people": people, "unassignable": unassignable,
            "unlinked": sum(not _on_a_remote_branch(repo, d.get("sha")) for d in chosen), "problems": problems}


def _confirmation(facts: dict, chosen: list[dict]) -> str:
    payload = [facts["slug"], facts["visibility"], facts["private"], facts["author"], chosen]
    return hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()


def _login(user) -> str | None:
    return user.get("login") if isinstance(user, dict) else None


def issue_from_api(raw: dict, slug: str, *, replies: list | None = None, names: dict | None = None) -> dict:
    """GitHub's issue as the cache keeps it (`replies` as given, or none yet)."""
    body = raw.get("body") or ""
    meta = parse_body(body)
    author = _login(raw.get("user")) or ""
    return {"number": raw["number"], "title": raw.get("title") or "", "state": raw.get("state") or "open",
            "state_reason": raw.get("state_reason"), "author": author,
            "author_name": (names or {}).get(author.lower()), "association": raw.get("author_association") or "NONE",
            "created": raw.get("created_at"), "updated": raw.get("updated_at"), "closed_at": raw.get("closed_at"),
            "assignees": [x for x in (_login(a) for a in raw.get("assignees") or []) if x],
            "labels": [(x.get("name") if isinstance(x, dict) else str(x)) for x in raw.get("labels") or []],
            "url": raw.get("html_url") or f"https://github.com/{slug}/issues/{raw['number']}", "body": body,
            "meta": meta, "replies": replies or []}


def reply_from_api(raw: dict) -> dict:
    return {"id": raw.get("id"), "author": _login(raw.get("user")) or "", "text": raw.get("body") or "",
            "date": raw.get("created_at")}


def _cache_for(rd: Path, slug: str) -> dict:
    cache = L.read_cache(rd)
    if cache.get("slug") != slug:   # another repository's issues are not this paper's
        cache = {**L.CACHE_DEFAULT, "slug": slug, "issues": {}}
    return cache


def _remember(rd: Path, slug: str, issue: dict, lock=None, *, keep: bool = False) -> None:
    """Put one issue in the cache now (read-modify-write, under `lock`); with `keep`, one already there stays."""
    with lock or nullcontext():
        cache = _cache_for(rd, slug)
        if not (keep and str(issue["number"]) in cache["issues"]):
            cache["issues"][str(issue["number"])] = issue
            L.write_cache(rd, cache)


def _all_issues(slug: str) -> list[dict]:
    raw = github.api("GET", f"repos/{slug}/issues?state=all", paginate=True) or []
    return [i for i in raw if isinstance(i, dict) and "pull_request" not in i and isinstance(i.get("number"), int)]


def _ensure_label(slug: str) -> bool:
    """Make the label when it is missing; whether issues can carry it."""
    try:
        github.api("POST", f"repos/{slug}/labels", {"name": LABEL, "color": LABEL_COLOR, "description": LABEL_TEXT})
    except github.GitHubError as e:
        return e.status == 422   # 422: it is there already
    return True


NO_PUSH_WHY = "your account cannot assign people in this repository"
CANNOT_BE_ASSIGNED_WHY = "they cannot be assigned in this repository"


def _not_taken(asked: list[str], got) -> list[str]:
    """The logins that were asked for and that GitHub's answer does not list. GitHub leaves out anyone who cannot be
    assigned, and every assignee (and label) when the account has no push access, and still answers 2xx."""
    kept = {(_login(x) or "").lower() for x in got or []}
    return [a for a in dict.fromkeys(asked) if a.lower() not in kept]


def _dropped_why(dropped: list[str], can_push: bool) -> str | None:
    """A clause that follows "GitHub did not assign <logins>:"."""
    if not dropped:
        return None
    return NO_PUSH_WHY if not can_push else CANNOT_BE_ASSIGNED_WHY


def submit(repo: Path, keys: list[str], *, lock=None, confirmation: str | None = None) -> dict:
    """Make one issue per draft, in the order of `keys`. A draft whose key is already in an issue (an earlier
    attempt got that far) is not made again. Stops at the first failure: the drafts that were not made stay."""
    rd = _reviews(repo)
    order = list(dict.fromkeys(keys))
    known = {d["key"]: d for d in drafts(repo)}
    todo = [k for k in order if k in known]
    p = preview(repo, todo) if todo else github.repo_facts(repo)
    if todo and p["problems"]:
        raise github.GitHubError(" ".join(p["problems"]))
    if confirmation is not None and (confirmation != p.get("confirmation") or
                                     confirmation != _confirmation(p, [known[k] for k in todo])):
        raise github.GitHubError("The GitHub account, repository, visibility or drafts changed. Review the updated preview before submitting.")
    slug = p["slug"]
    have: dict[str, dict] = {}
    for raw in _all_issues(slug):
        meta = parse_body(raw.get("body") or "")
        if meta and isinstance(meta.get("key"), str):
            have[meta["key"]] = raw
    gone = [k for k in order if k not in known and k not in have]
    if gone or not order:
        raise github.GitHubError("Some of these comments are no longer drafts. Close this window and look at the "
                                 "drafts again." if order else "Choose the comments to submit.")
    names = _names(repo)
    created: list[dict] = []
    label: bool | None = None
    sources, versions = L.issue_sources(rd), {}
    for i, key in enumerate(order):
        done = have.get(key)
        d = known.get(key)
        wanted = d["assignees"] if d else []
        if done is None:
            if label is None:
                label = _ensure_label(slug)
            body = render_body(d, slug, link=_on_a_remote_branch(repo, d.get("sha")))
            req = {"title": title_of(d, repo), "body": body, "assignees": wanted}
            try:
                try:
                    done = github.api("POST", f"repos/{slug}/issues", {**req, **({"labels": [LABEL]} if label else {})})
                except github.GitHubError as e:
                    if not label or e.status != 422:
                        raise
                    label = False   # the label could not be applied: the issue is made without it
                    done = github.api("POST", f"repos/{slug}/issues", req)
            except github.GitHubError as e:
                return {"created": created, "failed": {"key": key, "why": str(e)}, "remaining": order[i + 1:]}
            dropped = _not_taken(wanted, done.get("assignees"))
        else:
            dropped = []
        issue = issue_from_api(done, slug, names=names)
        _remember_section(repo, issue, {}, sources, versions)
        with lock or nullcontext():
            _remember(rd, slug, issue, keep=key in have)
            delete_draft(repo, key)
        created.append({"key": key, "number": issue["number"], "url": issue["url"], "assignees": issue["assignees"],
                        "dropped": dropped, "dropped_why": _dropped_why(dropped, bool(p["can_push"]))})
    return {"created": created, "failed": None, "remaining": []}


# ---------------------------------------------------------------------------
# Reading GitHub: sync
# ---------------------------------------------------------------------------

def _why(e: github.GitHubError) -> str:
    if e.signed_out:
        return "You are not signed in to GitHub, so the comments were not refreshed. Sign in to GitHub, then try again."
    if e.offline:
        return "GitHub could not be reached, so the comments were not refreshed. Check the internet connection."
    return f"The comments were not refreshed. {e}"


def _number_of(comment: dict) -> int | None:
    m = re.search(r"/issues/(\d+)$", str(comment.get("issue_url") or ""))
    if m:
        return int(m.group(1))
    return comment["issue_number"] if type(comment.get("issue_number")) is int else None


COMPARED = ("updated", "state", "state_reason", "assignees", "body", "replies", "association", "original_section")


def _remember_section(repo: Path, issue: dict, previous: dict, sources: set[str],
                      versions: dict[tuple[str, str], list[str]]) -> None:
    """Keep the section the reviewer saw, even after the section moves or disappears.

    Only a source already seen in this paper or an exact match in its Git history
    can qualify. Never open a working-tree path taken from a remote issue.
    """
    meta = issue.get("meta") or {}
    file = meta.get("file")
    if not isinstance(file, str) or not file:
        return
    if (previous.get("meta") == meta and previous.get("verified_source") == file
            and previous.get("association") == issue["association"]):
        issue.update(verified_source=file, original_section=previous.get("original_section"))
        return
    path = rel_posix(file)
    sha, line = meta.get("sha"), meta.get("line")
    known = path in sources
    if (issue["association"] in L.TRUSTED and isinstance(sha, str) and re.fullmatch("[0-9a-f]{40}", sha)
            and type(line) is int and line > 0 and path.endswith((".qmd", ".md"))
            and not any(p in ("", ".", "..") for p in path.split("/")) and "\0" not in path):
        # One local lookup per distinct historical file per refresh, including on a fresh clone.
        if (sha, path) not in versions:
            versions[sha, path] = H.git(repo, "cat-file", "blob", f"{sha}:{path}", check=False,
                                        env={"GIT_NO_LAZY_FETCH": "1"}).splitlines()
        lines = versions[sha, path]
        context = meta.get("context")
        if (isinstance(context, str) and context.strip() and
                lines[line - 1:line - 1 + len(context.splitlines())] == context.splitlines()):
            known = True
            issue["original_section"] = _heading(lines, line)
    if known:
        issue["verified_source"] = file
        if not issue.get("original_section"):
            # Original Scriptorium titles carry the file's heading before the comment.
            title, sep, _ = issue["title"].partition(": ")
            issue["original_section"] = title if sep else Path(path).stem.strip("_")


def sync(repo: Path, reviews_dir: Path, *, lock=None) -> dict:
    """Read every issue (pull requests left out) and every issue comment, rebuild the cache (all of them: whether
    one is ours is read from its body when the round is composed), and send what
    a person authorised that did not get through. A failure to reach GitHub is not an error: `why` says it,
    and the cache stays as it was. No tracked file is touched by reading."""
    rd = Path(reviews_dir)
    old = L.read_cache(rd)
    res = {"synced": old.get("synced"), "total": len(old["issues"]), "new": [], "changed": [], "pushed": [], "why": None}
    try:
        slug = github.slug(repo)
        if not slug:
            raise github.GitHubError("This paper is not on GitHub yet. Open it from GitHub (File ▸ Open from GitHub), "
                                     "or give it a GitHub repository as its remote, then try again.")
        raw = _all_issues(slug)
        every = github.api("GET", f"repos/{slug}/issues/comments", paginate=True) or []
    except github.GitHubError as e:
        res["why"] = _why(e)
        return res
    replies: dict[int, list] = {}
    for c in every:
        n = _number_of(c) if isinstance(c, dict) else None
        if n is not None:
            replies.setdefault(n, []).append(reply_from_api(c))
    names = _names(repo)
    issues = {}
    for r in raw:
        it = issue_from_api(r, slug, replies=sorted(replies.get(r["number"], []), key=lambda x: (x["date"] or "", x["id"] or 0)),
                            names=names)
        issues[str(it["number"])] = it
    sources = L.issue_sources(rd)
    before = old["issues"] if old.get("slug") == slug else {}
    versions = {}
    for n, it in issues.items():
        _remember_section(repo, it, before.get(n, {}), sources, versions)
        if n not in before:
            if L.issue_meta(it, sources) is not None:
                res["new"].append(int(n))
        elif any(before[n].get(k) != it.get(k) for k in COMPARED):
            res["changed"].append(int(n))
    # A deleted or transferred issue must leave the UI on an automatic refresh too.
    res["changed"].extend(int(n) for n in before.keys() - issues.keys() if n.isdecimal())
    res["new"].sort()
    res["changed"].sort()
    stamp = _now()
    if github.slug(repo) != slug:
        res["why"] = "This paper changed repositories during refresh. Refresh again to read the new issues."
        return res
    with lock or nullcontext():
        # A reply, assignment or submission can finish while the two GETs run.
        # Keep the newer local result until the next snapshot catches up.
        current = L.read_cache(rd)
        if current != old:
            if current.get("slug") != slug:
                return res
            for n, item in current["issues"].items():
                if before.get(n) != item:
                    issues[n] = item
        L.write_cache(rd, {"schema": 1, "slug": slug, "synced": stamp, "issues": issues})
    res["synced"], res["total"] = stamp, len(issues)
    local = L.read_local(rd)
    for n in sorted(int(k) for k, v in local.items() if isinstance(v, dict) and v.get("pending") == "retry"):
        issue = issues.get(str(n))
        # Older local notes may lack a target. Use the tracked record only
        # when it independently identifies the same repository and comment.
        target = local[str(n)].get("target") or L.read_tracked(rd, n).get("target")
        if not issue or not L.issue_meta(issue, sources) or target != L.issue_target(slug, issue):
            res["why"] = f"Response to #{n} was not sent. Verify the original repository and issue before retrying."
            continue
        try:
            push_status(repo, reviews_dir, f"{L.ISSUE_PREFIX}.{n}", post=True, lock=lock)
        except github.GitHubError:
            continue
        if (L.read_local(rd).get(str(n)) or {}).get("pending") is None:
            res["pushed"].append(n)
    return res


# ---------------------------------------------------------------------------
# Acting on one issue
# ---------------------------------------------------------------------------

def _number(cid: str) -> int:
    m = re.fullmatch(rf"{L.ISSUE_PREFIX}\.(\d+)", cid.strip(), re.I)
    if not m:
        raise github.GitHubError(f"{cid} is not a comment from a GitHub issue.")
    return int(m.group(1))


def _cached(repo: Path, rd: Path, cid: str) -> tuple[str, dict]:
    n = _number(cid)
    cache = L.read_cache(rd)
    issue = cache["issues"].get(str(n))
    if not issue or not cache.get("slug") or not L.issue_meta(issue, L.issue_sources(rd)):
        raise github.GitHubError(f"Issue #{n} is not in this computer's copy of the issues. Refresh from GitHub, "
                                 "then try again.")
    if cache["slug"].lower() != (github.slug(repo) or "").lower():
        raise github.GitHubError("The paper’s GitHub repository changed. Refresh the issues before posting.")
    return cache["slug"], issue


def _composed(reviews_dir: Path, cid: str) -> dict:
    return L.locate_id(reviews_dir, cid)[2]


def reply(repo: Path, cid: str, text: str, *, lock=None, reviews_dir: Path | None = None) -> dict:
    """Post `text` as a comment on the issue. Returns the composed comment (the cache is updated)."""
    if not (text or "").strip():
        raise github.GitHubError("Write the reply before posting it.")
    rd = Path(reviews_dir) if reviews_dir else _reviews(repo)
    slug, issue = _cached(repo, rd, cid)
    got = github.api("POST", f"repos/{slug}/issues/{issue['number']}/comments", {"body": text})
    with lock or nullcontext():
        cache = _cache_for(rd, slug)
        now = cache["issues"].get(str(issue["number"]))
        if now is not None:
            now["replies"] = [*now.get("replies", []), reply_from_api(got)]
            now["updated"] = max(now.get("updated") or "", got.get("created_at") or "")
            L.write_cache(rd, cache)
    return _composed(rd, cid)


def assign(repo: Path, cid: str, logins: list[str], *, lock=None, reviews_dir: Path | None = None) -> dict:
    """Replace the issue's assignees. GitHub silently leaves out anyone who cannot be assigned (and everyone, when
    the account has no push access): the cache holds whom it kept. Returns the composed comment, with `dropped`
    (the logins asked for that GitHub did not take) and `dropped_why` (a clause, or None)."""
    rd = Path(reviews_dir) if reviews_dir else _reviews(repo)
    slug, issue = _cached(repo, rd, cid)
    bad = [x for x in logins if not isinstance(x, str) or not LOGIN.match(x)]
    if bad:
        raise github.GitHubError(f"{bad[0]!r} is not a GitHub login.")
    asked = list(dict.fromkeys(logins))
    got = github.api("PATCH", f"repos/{slug}/issues/{issue['number']}", {"assignees": asked})
    with lock or nullcontext():
        cache = _cache_for(rd, slug)
        now = cache["issues"].get(str(issue["number"]))
        if now is not None and isinstance(got, dict):
            now["assignees"] = [x for x in (_login(a) for a in got.get("assignees") or []) if x]
            now["updated"] = got.get("updated_at") or now.get("updated")
            L.write_cache(rd, cache)
    dropped = _not_taken(asked, got.get("assignees") if isinstance(got, dict) else None)
    why = None
    if dropped:
        try:
            can_push = bool(github.repo_facts(repo)["can_push"])
        except github.GitHubError:
            can_push = True    # not known: do not blame the account
        why = _dropped_why(dropped, can_push)
    return {**_composed(rd, cid), "dropped": dropped, "dropped_why": why}


def push_status(repo: Path, reviews_dir: Path, cid: str, *, post: bool, lock=None) -> dict:
    """The status of an issue's comment was changed so that it disagrees with the issue's open or closed.
    `post` false: keep it here, held back, and send nothing. `post` true: a status that closes (see
    ledger.CLOSED) posts the response (when there is one that GitHub does not have: an earlier post is
    edited, not repeated) and closes the issue, "not planned" for declined and duplicate; any other status
    opens a closed issue again. Success clears what was pending. GitHub being out of reach is not an error:
    the change stays, marked to be sent again (`pending` retry, and why). Returns the composed comment."""
    n = _number(cid)
    base = Path(reviews_dir)
    if not post:
        with lock or nullcontext():
            L.set_local(base, n, pending="held", pending_why=None)
        return _composed(base, cid)
    key = (str(base.resolve()), n)
    with _INFLIGHT_LOCK:
        if key in _INFLIGHT:                    # a post is under way for this issue: it will do it (pin 16)
            return _composed(base, cid)
        _INFLIGHT.add(key)
    try:
        return _push(repo, base, cid, n, lock)
    finally:
        with _INFLIGHT_LOCK:
            _INFLIGHT.discard(key)


_INFLIGHT: set[tuple[str, int]] = set()
_INFLIGHT_LOCK = threading.Lock()


def _adopt(slug: str, n: int, response: str) -> dict | None:
    """A comment by the signed-in account whose body is `response`: an earlier post that reached GitHub
    but whose answer was lost here."""
    me = github.account().get("login")
    if not me:
        return None
    for c in github.api("GET", f"repos/{slug}/issues/{n}/comments", paginate=True) or []:
        if isinstance(c, dict) and ((c.get("user") or {}).get("login") or "").lower() == me.lower() \
                and (c.get("body") or "").strip() == response:
            return c
    return None


def _person_reopened(base: Path, n: int) -> bool:
    """Whether a person set a status that does not close on an issue that is closed on GitHub, and it is not on GitHub
    yet. `open` is the default status, so it leaves no tracked file: `ledger.note_issue_status` noted it (`reopen`).
    Without the note, a status that was never set here is not a reason to reopen (pin 20)."""
    note = L.read_local(base).get(str(n)) or {}
    return bool(note.get("reopen")) and note.get("pending") in ("held", "retry")


def _push(repo: Path, base: Path, cid: str, n: int, lock) -> dict:
    slug, issue = _cached(repo, base, cid)
    tracked = L.read_tracked(base, n)
    target = L.issue_target(slug, issue)
    note = L.read_local(base).get(str(n)) or {}
    if any(row.get("target") and row["target"] != target for row in (note, tracked)):
        raise github.GitHubError("This response belongs to another GitHub issue. Check the paper’s remote.")
    # the settled status (pin 20): an issue a coauthor closed on GitHub, with nothing recorded here, is settled
    # as applied (or declined, duplicate); it is reopened only by a status a person set that does not close.
    status = tracked.get("status") or "open"
    if status == "open" and issue.get("state") == "closed" and not _person_reopened(base, n):
        status = L.settle(issue, status, None)
    response = (tracked.get("response") or "").strip()
    posted = tracked.get("posted") or None
    try:
        if status in L.CLOSED:
            sha1 = hashlib.sha1(response.encode("utf-8")).hexdigest()
            if response and not (posted and posted.get("sha1") == sha1):
                if posted and posted.get("comment_id"):
                    got = github.api("PATCH", f"repos/{slug}/issues/comments/{posted['comment_id']}", {"body": response})
                else:
                    got = _adopt(slug, n, response) or github.api("POST", f"repos/{slug}/issues/{n}/comments",
                                                                  {"body": response})
                posted = {"comment_id": got["id"], "sha1": sha1}
                with lock or nullcontext():
                    L.update_tracked(base, n, {"posted": posted})
                    _replace_reply(base, slug, n, got)
            if issue.get("state") != "closed":
                got = github.api("PATCH", f"repos/{slug}/issues/{n}",
                                 {"state": "closed", "state_reason": "not_planned" if status in NOT_PLANNED else "completed"})
                _issue_state(base, slug, n, got, lock)
        elif issue.get("state") == "closed":
            got = github.api("PATCH", f"repos/{slug}/issues/{n}", {"state": "open"})
            _issue_state(base, slug, n, got, lock)
    except github.GitHubError as e:
        with lock or nullcontext():
            L.set_local(base, n, pending="retry", pending_why=_retry_why(e))
        return _composed(base, cid)
    with lock or nullcontext():
        L.set_local(base, n, pending=None, pending_why=None, reopen=None)
    return _composed(base, cid)


def _retry_why(e: github.GitHubError) -> str:
    if e.signed_out:
        return "You are not signed in to GitHub. Sign in, then post it again."
    if e.offline:
        return "GitHub could not be reached. It will be posted when you are online."
    return f"GitHub did not take it: {e}"


def _issue_state(rd: Path, slug: str, n: int, got: dict, lock) -> None:
    with lock or nullcontext():
        cache = _cache_for(rd, slug)
        now = cache["issues"].get(str(n))
        if now is not None and isinstance(got, dict):
            for k, src in (("state", "state"), ("state_reason", "state_reason"), ("closed_at", "closed_at"),
                           ("updated", "updated_at")):
                now[k] = got.get(src)
            L.write_cache(rd, cache)


def _replace_reply(rd: Path, slug: str, n: int, got: dict) -> None:
    """The cache's replies after the response was posted or edited."""
    cache = _cache_for(rd, slug)
    now = cache["issues"].get(str(n))
    if now is None:
        return
    new = reply_from_api(got)
    now["replies"] = [r for r in now.get("replies", []) if r.get("id") != new["id"]] + [new]
    now["replies"].sort(key=lambda x: (x["date"] or "", x["id"] or 0))
    L.write_cache(rd, cache)

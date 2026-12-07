"""Bringing a coauthor's versions in: look at what the remote has, merge it into the paper,
settle what both of you changed, and take it all back if need be.

`status` says what is waiting on the remote and whether getting it is safe now. `pull` is
"get the latest": it fetches, refuses while a file that is coming in has unsaved changes
here, takes a checkpoint (History can put the paper back), then merges. Git fast-forwards
when it can and makes a merge version when it cannot. Two kinds of file are merged here
rather than shown as a conflict: a round's comments.json and a tracked issues/<number>.json
(`merge_ledger`, which loses neither coauthor's answers); the round's comments.md is then
regenerated. Every other conflict is left for the author: `conflicts` lists them with the
three texts, `resolve` settles one file, `finish` completes the merge version and `abort`
puts the paper back as it was before the pull.

Versions only move through the branch's own upstream: refs/scriptorium/ (checkpoints) is
never merged, fetched on purpose or pushed. The merge is made with the author's own name
and email; `set_identity` writes them into this paper's .git/config, never the global one.
Network git runs as in versions.py (no prompts, a time limit, never with the history lock
held). Everything raises `history.HistoryError` with a sentence to act on, except `status`,
which never raises.

The command line is `scriptorium history get-latest` (history.py).
"""

from __future__ import annotations

import contextlib
import json
import os
import re
from pathlib import Path

from . import history as H
from . import versions as V
from .history import LOCK, HistoryError

KINDS = ("offline", "signed-out", "no-remote", "no-access", "identity", "unfinished", "other")


class SyncError(HistoryError):
    """A `HistoryError` that also says what kind of trouble it is (`kind`, one of KINDS), so the app need not
    match the sentence. The server returns it as the error's `data`."""

    def __init__(self, message: str, kind: str = "other"):
        super().__init__(message)
        self.kind = kind


def kind_of(text: str) -> str:
    """What git's own words about a failed fetch mean: offline, signed-out, no-access or other."""
    t = (text or "").lower()
    if re.search(r"authentication failed|could not read username|could not read password|terminal prompts disabled|"
                 r"invalid username or password|bad credentials|http 401|returned error: 401", t):
        return "signed-out"
    if re.search(r"permission denied|repository not found|access denied|http 403|returned error: 40[34]|"
                 r"not found|does not appear to be a git repository|write access", t):
        return "no-access"
    if re.search(r"could not resolve host|could not resolve hostname|network is unreachable|connection timed out|"
                 r"connection refused|failed to connect|unable to access|did not answer|timed out|no route to host|"
                 r"could not read from remote", t):
        return "offline"
    return "other"

INCOMING_SHOWN = 30
FETCH_TIMEOUT = 120                 # seconds: a big paper over a slow line
MERGE_TIMEOUT = V.COMMIT_TIMEOUT

IDENTITY_HELP = ("Git does not know your name and email yet, and getting the latest versions makes a merge "
                 "version signed with them. Set them in Scriptorium (they are written for this paper only), "
                 "or in Terminal with these two lines, then get the latest again:\n"
                 '  git config user.name "Your Name"\n'
                 '  git config user.email "you@example.com"')

# A line that opens or closes a conflict in a file (the `=======` line alone proves nothing: it
# underlines a heading in Markdown).
MARKER = re.compile(r"^(?:<{7}|>{7})(?: |$)", re.MULTILINE)


def _credential_args() -> list[str]:
    """How git signs in to GitHub, or [] (see versions._credential_args)."""
    return V._credential_args()


# ---------------------------------------------------------------------------
# Looking at the repository
# ---------------------------------------------------------------------------

def _merging(repo: Path) -> bool:
    return V._git_paths(repo, "MERGE_HEAD")[0].exists()


def _other_under_way(repo: Path) -> str | None:
    names = [(n, what) for n, what in V.UNDER_WAY if n != "MERGE_HEAD"]
    for p, (_, what) in zip(V._git_paths(repo, *(n for n, _ in names)), names):
        if p.exists():
            return what
    return None


def _unmerged(repo: Path) -> dict[str, dict[int, tuple[str, str]]]:
    """path -> {stage: (mode, blob id)} of every file the merge left in conflict."""
    out: dict[str, dict[int, tuple[str, str]]] = {}
    for rec in H._z(H.git(repo, "ls-files", "-u", "-z")):
        head, path = rec.split("\t", 1)
        mode, sha, stage = head.split()
        out.setdefault(path, {})[int(stage)] = (mode, sha)
    return dict(sorted(out.items()))


def _blob(repo: Path, sha: str) -> bytes:
    return H._run(repo, "cat-file", "blob", sha)


def _decode(data: bytes) -> str | None:
    """The text of a file, or None when it is binary (or not UTF-8, which the app cannot show)."""
    if b"\0" in data[:8000]:
        return None
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        return None


def _lit(path: str) -> str:
    return f":(literal){path}"


def _is_view(path: str, index: set[str]) -> bool:
    """A round's generated comments.md: it is rebuilt from comments.json, never decided by hand."""
    d, _, name = path.rpartition("/")
    return name == "comments.md" and (f"{d}/comments.json" if d else "comments.json") in index


def _rel_prefix(repo: Path, reviews_dir) -> str | None:
    """The reviews folder relative to the paper ("" when it is the paper itself), None when it lies outside."""
    if reviews_dir is None:
        return None
    try:
        rel = Path(reviews_dir).resolve().relative_to(Path(repo).resolve()).as_posix()
    except ValueError:
        return None
    return "" if rel == "." else rel


def _ledger_kind(path: str, prefix: str) -> str | None:
    base = f"{prefix}/" if prefix else ""
    if not path.startswith(base):
        return None
    parts = path[len(base):].split("/")
    if len(parts) == 2 and parts[1] == "comments.json" and parts[0] != "issues":
        return "round"
    if len(parts) == 2 and parts[0] == "issues" and re.fullmatch(r"\d+\.json", parts[1]):
        return "issue"
    return None


@contextlib.contextmanager
def _in(repo: Path):
    """The ledger's view writer reads the paper's sources from the current folder."""
    try:
        here = Path.cwd()
    except OSError:
        here = None
    if here is not None and here.resolve() == Path(repo).resolve():
        yield
        return
    os.chdir(repo)
    try:
        yield
    finally:
        if here is not None:
            with contextlib.suppress(OSError):
                os.chdir(here)


def _incoming_files(repo: Path, head: str | None, up: str) -> list[str]:
    """What the remote's versions change, against the last version both sides have."""
    full = f"refs/remotes/{up}"
    base = H.git(repo, "merge-base", head, full, check=False) if head else ""
    return sorted(H._z(H.git(repo, "diff", "--name-only", "-z", "--no-renames", base or H._empty_tree(repo), full,
                             "--")))


def _overlap(repo: Path, incoming: list[str]) -> list[str]:
    """Incoming files that are changed here without a version, or that are here as files git does not track."""
    if not incoming:
        return []
    changed = {r["path"] for r in H.changed(repo, "HEAD")}
    tracked = set(H._z(H.git(repo, "ls-files", "-z")))
    return [p for p in incoming if p in changed or (p not in tracked and os.path.lexists(repo / p))]


def _identity(repo: Path) -> dict | None:
    name = H.git(repo, "config", "--get", "user.name", check=False).strip()
    email = H.git(repo, "config", "--get", "user.email", check=False).strip()
    return {"name": name, "email": email} if name and email else None


def _check_identity(repo: Path) -> None:
    try:
        V._check_identity(repo)
    except HistoryError:
        raise SyncError(IDENTITY_HELP, "identity") from None


# ---------------------------------------------------------------------------
# What is waiting
# ---------------------------------------------------------------------------

def status(repo: Path, *, fetch: bool = False) -> dict:
    """`versions.remote`, and what the remote has that the paper does not. Never raises."""
    res = V.remote(repo, fetch=fetch)
    res.update(state="idle", incoming=[], incoming_files=[], overlap=[], identity=None, kind=None)
    if not res["ok"]:
        res["kind"] = _why_kind(res)
        return res
    if res.get("fetch_error"):
        res["kind"] = kind_of(res["fetch_error"])
    elif res["remote"] is None or res["upstream"] is None:
        res["kind"] = "no-remote"
    try:
        repo = Path(repo)
        with LOCK:
            res["identity"] = _identity(repo)
            if _merging(repo):
                res["state"] = "merging"
                res["kind"] = "unfinished"
                return res
            up = res["upstream"]
            head = H._head(repo)
            if up and head:
                res["incoming"] = V._log(repo, f"refs/remotes/{up}", "--not", head, n=INCOMING_SHOWN)
                _add_authors(repo, res["incoming"], f"refs/remotes/{up}", head)
                if H.git(repo, "rev-list", "-n1", f"refs/remotes/{up}", "--not", head, "--", check=False):
                    res["incoming_files"] = _incoming_files(repo, head, up)
                    res["overlap"] = _overlap(repo, res["incoming_files"])
    except SystemExit:
        pass
    except Exception:  # noqa: BLE001  (never raises)
        pass
    return res


# ---------------------------------------------------------------------------
# Getting the latest
# ---------------------------------------------------------------------------

def _why_kind(res: dict) -> str:
    """The kind of a status that is not ok: no remote, or the reason git gave."""
    why = res.get("why") or ""
    if res.get("remote") is None and res.get("branch") is not None and "remote" in why.lower():
        return "no-remote"
    return kind_of(why)


def _add_authors(repo: Path, rows: list[dict], up: str, head: str) -> None:
    """Each incoming version's author name."""
    out = H.git(repo, "log", f"-n{INCOMING_SHOWN}", "--format=%H%x00%an", up, "--not", head, "--", check=False)
    names = dict(line.split("\0", 1) for line in out.splitlines() if "\0" in line)
    for r in rows:
        r["author"] = names.get(r["sha"], "")


def _ready(repo: Path) -> tuple[str, str]:
    """(branch, remote) to get the latest from; raises when the paper cannot take it now."""
    if _merging(repo):
        raise SyncError("Getting the latest is already under way: some files need a decision. "
                           "Finish it, or cancel it to put the paper back as it was.", "unfinished")
    what = _other_under_way(repo)
    if what:
        raise SyncError(f"{what} is under way in this repository. Finish it (or abort it) in Terminal first, "
                           "then get the latest.", "unfinished")
    branch = V._branch(repo)
    if branch is None:
        raise SyncError("The paper is not on a branch right now, so there is nothing to get the latest into. "
                           "Switch to a branch in Terminal first (for example `git switch main`).")
    if not H._head(repo):
        raise SyncError("There is no version of the paper here yet: save one first, "
                           "or open the paper from GitHub instead.")
    remotes = V._remotes(repo)
    if not remotes:
        raise SyncError("This paper has no remote, so there are no coauthors' versions to get. Open the paper "
                           "from GitHub, or add a remote in Terminal with `git remote add origin URL`.", "no-remote")
    rname = V._remote_name(repo, branch, remotes)
    if rname is None:
        raise SyncError("This paper has several remotes and none is called origin, so it is not clear where "
                           "to get the latest from. Push once in Terminal with `git push -u REMOTE "
                           f"{branch}`; after that, getting the latest works from here.", "no-remote")
    if not H.git(repo, "config", "--get", f"branch.{branch}.merge", check=False):
        raise SyncError(f"The branch {branch} is not connected to a branch on the remote yet, so there is "
                           "nothing to compare with. Push your versions once (Push Versions), then get the latest.", "no-remote")
    return branch, rname


def _fetch(repo: Path, rname: str) -> None:
    r = V._call(repo, *V.NET_CONFIG, *V._fetch_config(rname), *_credential_args(), "fetch", "--quiet",
                rname, timeout=FETCH_TIMEOUT,
                env=V._net_env(repo))
    if r is None:
        raise SyncError("The remote did not answer within two minutes. Check the connection, "
                           "then get the latest again.", "offline")
    if r.returncode != 0:
        said = V._tail(V._scrub(V._text(r)))
        raise SyncError("Could not reach the remote to look for new versions. Git said:\n"
                        f"{said or f'exit status {r.returncode}'}", kind_of(said))


def _count(repo: Path, *revs: str) -> int:
    return int(H.git(repo, "rev-list", "--count", *revs, "--"))


def _fast_forwards(repo: Path, head: str, full: str) -> bool:
    r = V._call(repo, "merge-base", "--is-ancestor", head, full, timeout=MERGE_TIMEOUT)
    return r is not None and r.returncode == 0


def _names(repo: Path, a: str, b: str) -> list[str]:
    return sorted(H._z(H.git(repo, "diff", "--name-only", "-z", "--no-renames", a, b, "--")))


def pull(repo: Path, reviews_dir: Path) -> dict:
    """Get the latest: fetch, then merge the remote's versions into the paper."""
    repo = H._require(repo)
    with LOCK:
        _, rname = _ready(repo)
    # The network is not waited on with the lock held: a checkpoint must not queue behind a slow fetch.
    _fetch(repo, rname)
    with LOCK:
        branch, rname = _ready(repo)
        up = V._upstream(repo, branch)
        if up is None:
            raise SyncError(f"The remote has no branch {branch} to get versions from. Push your versions once "
                               "(Push Versions), then get the latest.", "no-remote")
        head = H._head(repo)
        full = f"refs/remotes/{up}"
        n = _count(repo, full, "--not", head)
        if n == 0:
            return {"state": "current"}
        overlap = _overlap(repo, _incoming_files(repo, head, up))
        if not overlap and not _fast_forwards(repo, head, full):
            # A merge version cannot be made over a file staged for the next version, whatever it is.
            overlap = sorted(H._z(H.git(repo, "diff", "--cached", "--name-only", "-z", "--no-renames")))
        if overlap:
            return {"state": "needs_version", "files": overlap}
        _check_identity(repo)
        H.checkpoint(repo, kind="sync", label="Before getting the latest", meta={"upstream": up, "versions": n})
        r = V._call(repo, "merge", "--ff", "--no-edit", "-m", f"Get the latest from {up}", full,
                    timeout=MERGE_TIMEOUT, env={"GIT_MERGE_AUTOEDIT": "no"})
        if r is None:
            if _merging(repo):
                V._call(repo, "merge", "--abort", timeout=MERGE_TIMEOUT)
            raise SyncError("Getting the latest took longer than a minute and was stopped (a commit hook or a "
                               "signing program may be waiting for something). Check History: the paper was "
                               "recorded just before.")
        if r.returncode == 0:
            return {"state": "merged", "versions": n, "files": _names(repo, head, "HEAD")}
        if not _merging(repo):
            raise SyncError("The latest versions could not be brought in. Git said:\n"
                               f"{V._tail(V._scrub(V._text(r, both=True)))}")
        _auto_ledger(repo, reviews_dir)
        left = conflicts(repo)
        if left:
            return {"state": "conflicts", "files": left}
        return _complete(repo)


def _complete(repo: Path) -> dict:
    """Make the merge version from what is staged."""
    _settle_views(repo)
    if _unmerged(repo):
        raise SyncError("Some files still need a decision before the merge can be finished.", "unfinished")
    head = H._head(repo)
    n = _count(repo, "MERGE_HEAD", "--not", "HEAD")
    r = V._call(repo, "commit", "--no-edit", "--cleanup=strip", "-q", timeout=MERGE_TIMEOUT)
    if r is None:
        raise SyncError("Finishing took longer than a minute and was stopped (a commit hook or a signing "
                           "program may be waiting for something). Nothing was finished: try again, or cancel.")
    if r.returncode != 0:
        out = V._text(r, both=True)
        if "tell me who you are" in out or "unable to auto-detect email" in out:
            raise SyncError(IDENTITY_HELP, "identity")
        raise SyncError(f"The merge version was not saved: a commit hook or git stopped it.\n{V._tail(out)}")
    return {"state": "merged", "versions": n, "files": _names(repo, head, "HEAD")}


# ---------------------------------------------------------------------------
# The ledger: merged, not shown as a conflict
# ---------------------------------------------------------------------------

def _auto_ledger(repo: Path, reviews_dir) -> None:
    """Merge every conflicted comments.json and issues/<n>.json that both sides have and that reads as JSON."""
    prefix = _rel_prefix(repo, reviews_dir)
    if prefix is None:
        return
    for path, st in _unmerged(repo).items():
        kind = _ledger_kind(path, prefix)
        if kind is None or 2 not in st or 3 not in st:
            continue
        try:
            ours = json.loads(_blob(repo, st[2][1]).decode("utf-8"))
            theirs = json.loads(_blob(repo, st[3][1]).decode("utf-8"))
            base = json.loads(_blob(repo, st[1][1]).decode("utf-8")) if 1 in st else None
        except ValueError:
            continue                        # not JSON on one side: the author sees it as text
        if not (isinstance(ours, dict) and isinstance(theirs, dict)):
            continue
        merged = merge_ledger(base if isinstance(base, dict) else None, ours, theirs)
        (repo / path).write_bytes((json.dumps(merged, indent=1, ensure_ascii=False) + "\n").encode("utf-8"))
        H.git(repo, "add", "--", _lit(path))
        if kind == "round":
            _refresh_view(repo, path.rpartition("/")[0], merged)


def _refresh_view(repo: Path, folder: str, data: dict) -> None:
    """Rebuild a round's comments.md from its merged ledger and stage it, when git tracks it."""
    view = f"{folder}/comments.md" if folder else "comments.md"
    st = _unmerged(repo).get(view)
    if st is None and not H.git(repo, "ls-files", "-z", "--", _lit(view), check=False):
        return
    from . import ledger
    try:
        with _in(repo):
            ledger.write_view(repo / folder if folder else repo, data)
    except Exception:  # noqa: BLE001  (a round the view writer cannot read keeps its own side's view)
        if st is None or 2 not in st:
            return
        (repo / view).write_bytes(_blob(repo, st[2][1]))
    H.git(repo, "add", "--", _lit(view))


def _settle_views(repo: Path) -> None:
    """Rebuild the comments.md of every round whose comments.json is no longer in conflict."""
    un = _unmerged(repo)
    if not un:
        return
    index = set(H._z(H.git(repo, "ls-files", "-z")))
    for path in un:
        if not _is_view(path, index):
            continue
        sibling = f"{path.rpartition('/')[0]}/comments.json".lstrip("/")
        if sibling in un:
            continue
        try:
            data = json.loads((repo / sibling).read_bytes().decode("utf-8"))
            if not isinstance(data, dict):
                raise ValueError("not a round")
        except (OSError, ValueError):
            data = None
        if data is not None:
            _refresh_view(repo, path.rpartition("/")[0], data)
        if path in _unmerged(repo):
            ours = un[path].get(2)
            if ours:
                (repo / path).write_bytes(_blob(repo, ours[1]))
                H.git(repo, "add", "--", _lit(path))


# ---------------------------------------------------------------------------
# Conflicts
# ---------------------------------------------------------------------------

def _conflict_file(repo: Path, path: str, st: dict) -> dict:
    texts, binary = {}, False
    for stage, key in ((1, "base"), (2, "ours"), (3, "theirs")):
        if stage not in st:
            texts[key] = None
        elif st[stage][0] == "160000":
            texts[key], binary = None, True
        else:
            texts[key] = _decode(_blob(repo, st[stage][1]))
            binary = binary or texts[key] is None
    if 2 not in st or 3 not in st:
        kind = "deleted"
    else:
        kind = "binary" if binary else "text"
    merged = None
    f = repo / path
    if kind != "binary" and f.is_file():
        merged = _decode(f.read_bytes())
    return {"path": path, "kind": kind, "base": texts["base"], "ours": texts["ours"], "theirs": texts["theirs"],
            "merged": merged}


def conflicts(repo: Path) -> list[dict]:
    """The files the merge could not settle by itself, with the three texts and the file with markers."""
    repo = H._require(repo)
    with LOCK:
        un = _unmerged(repo)
        index = set(H._z(H.git(repo, "ls-files", "-z"))) if un else set()
        return [_conflict_file(repo, p, st) for p, st in un.items() if not _is_view(p, index)]


def resolve(repo: Path, path: str, *, text: str | None = None, side: str | None = None) -> list[dict]:
    """Settle one file: with `text`, or by taking a whole side ("ours" is this computer's). Returns what remains."""
    repo = H._require(repo)
    if (text is None) == (side is None):
        raise SyncError("Give either the text the file should have, or the side to keep, not both.")
    if side is not None and side not in ("ours", "theirs"):
        raise SyncError("The side to keep is either “ours” (this computer's) or “theirs”.")
    path = H._norm_path(path)
    with LOCK:
        if not _merging(repo):
            raise SyncError("No merge is under way, so there is no file to settle.")
        st = _unmerged(repo).get(path)
        if st is None:
            raise SyncError(f"{path} is not in conflict (it may be settled already).")
        if text is not None:
            if not isinstance(text, str):
                raise SyncError("The text of the file must be text.")
            if MARKER.search(text):
                raise SyncError(f"The text for {path} still has conflict markers (lines starting with <<<<<<< "
                                   "or >>>>>>>). Choose which version of each passage to keep, remove the markers, "
                                   "then save it.")
            if "\0" in text:
                raise SyncError(f"{path} is not a text file: keep one side of it instead.")
            if any(s[0] == "160000" or _decode(_blob(repo, s[1])) is None for s in st.values()):
                raise SyncError(f"{path} is not a text file: keep one side of it instead.")
            if path.endswith(".json"):
                try:
                    json.loads(text)
                except ValueError as e:
                    raise SyncError(f"The text for {path} is not valid JSON ({e}); fix it, then save it.") from None
            f = repo / path
            f.parent.mkdir(parents=True, exist_ok=True)
            f.write_bytes(text.encode("utf-8"))
            H.git(repo, "add", "--", _lit(path))
        else:
            stage = 2 if side == "ours" else 3
            if stage in st:
                H.git(repo, "checkout", f"--{side}", "--", _lit(path))
                H.git(repo, "add", "--", _lit(path))
            else:
                H.git(repo, "rm", "-f", "-q", "--", _lit(path))
        _settle_views(repo)
        return conflicts(repo)


def finish(repo: Path) -> dict:
    """Every conflict settled: make the merge version."""
    repo = H._require(repo)
    with LOCK:
        if not _merging(repo):
            raise SyncError("No merge is under way, so there is nothing to finish.")
        left = conflicts(repo)
        if left:
            names = ", ".join(c["path"] for c in left[:5]) + (f" and {len(left) - 5} more" if len(left) > 5 else "")
            raise SyncError(f"{len(left)} file(s) still need a decision: {names}.", "unfinished")
        return _complete(repo)


def abort(repo: Path) -> dict:
    """Give up the merge: the paper is as it was before getting the latest."""
    repo = H._require(repo)
    with LOCK:
        if not _merging(repo):
            raise SyncError("No merge is under way, so there is nothing to cancel.")
        r = V._call(repo, "merge", "--abort", timeout=MERGE_TIMEOUT)
        if r is None or r.returncode != 0:
            why = "it took longer than a minute" if r is None else V._tail(V._text(r, both=True))
            raise SyncError(f"The merge could not be cancelled: {why}. The paper's earlier state is in History.")
        return {"state": "aborted"}


def set_identity(repo: Path, name: str, email: str) -> dict:
    """Write the name and email that versions of this paper are saved with, into this paper's own git config."""
    repo = H._require(repo)
    name, email = str(name or "").strip(), str(email or "").strip()
    if not name or "\n" in name or "\r" in name or "<" in name or ">" in name:
        raise SyncError("Give your name as one line of text.")
    if not re.fullmatch(r"[^\s@<>]+@[^\s@<>]+", email):
        raise SyncError("Give your email as one address, like you@example.org.")
    with LOCK:
        H.git(repo, "config", "--local", "user.name", name)
        H.git(repo, "config", "--local", "user.email", email)
    return {"name": name, "email": email}


# ---------------------------------------------------------------------------
# Merging a ledger file
# ---------------------------------------------------------------------------

_MISSING = object()


def _stamp(d) -> str:
    v = d.get("updated") if isinstance(d, dict) else None
    return v if isinstance(v, str) else ""


def _pick(base, ours, theirs, theirs_wins: bool):
    """One field: what only one side changed is kept; when both changed it, the later side's wins."""
    if ours == theirs:
        return ours
    if base is not _MISSING:
        if ours == base:
            return theirs
        if theirs == base:
            return ours
    if ours is _MISSING:
        return theirs
    if theirs is _MISSING:
        return ours
    return theirs if theirs_wins else ours


def _merge_dict(base: dict | None, ours: dict, theirs: dict, theirs_wins: bool, skip: tuple = ()) -> dict:
    out = {}
    for k in [*ours, *(k for k in theirs if k not in ours)]:
        if k in skip:
            continue
        b = _MISSING if base is None else base.get(k, _MISSING)
        v = _pick(b, ours.get(k, _MISSING), theirs.get(k, _MISSING), theirs_wins)
        if v is not _MISSING:
            out[k] = v
    return out


def _merge_posted(ours, theirs):
    """A tracked issue file's `posted` ({comment_id, sha1}: the response comment on GitHub): the side that
    posted has it; when both did, the comment with the higher id (the later one) is the one kept."""
    mine = ours if isinstance(ours, dict) and ours else None
    other = theirs if isinstance(theirs, dict) and theirs else None
    if mine is None or other is None:
        return mine or other
    def cid(d):
        v = d.get("comment_id")
        return v if isinstance(v, int) and not isinstance(v, bool) else -1
    return other if cid(other) > cid(mine) else mine


def _merge_record(base, ours, theirs):
    """One comment, or one tracked issue file: field by field, the side updated later wins a field both changed."""
    if not (isinstance(ours, dict) and isinstance(theirs, dict)):
        return ours
    base = base if isinstance(base, dict) else None
    out = _merge_dict(base, ours, theirs, _stamp(theirs) >= _stamp(ours), skip=("posted",))
    posted = _merge_posted(ours.get("posted"), theirs.get("posted"))
    if posted is not None:
        out["posted"] = posted
    if "updated" in ours or "updated" in theirs:
        out["updated"] = max(_stamp(ours), _stamp(theirs)) or out.get("updated")
    return out


def merge_ledger(base: dict | None, ours: dict, theirs: dict) -> dict:
    """Merge two coauthors' versions of one ledger file, as JSON data (pure, and total).

    A round's comments.json: comments are matched by `id`; one only a side has is kept; one both
    sides changed is merged field by field, taking from the side whose `updated` is later what both
    changed (ties: theirs). A field only one side changed against `base` is that side's whatever the
    dates say, so one coauthor's response is not lost to another's status. Order: as in `ours`, then
    comments only `theirs` has, in their order. The round's own fields follow the same rule.
    A tracked issues/<number>.json is one record and merged the same way."""
    if not isinstance(ours, dict) or not isinstance(theirs, dict):
        return ours if isinstance(ours, dict) else theirs if isinstance(theirs, dict) else {}
    base = base if isinstance(base, dict) else None
    if "comments" not in ours and "comments" not in theirs:
        out = _merge_record(base, ours, theirs)
        if "number" in ours or "number" in theirs:      # a tracked issue file keeps the key, null when neither posted
            out.setdefault("posted", None)
        return out

    def comments(d) -> list:
        c = d.get("comments") if isinstance(d, dict) else None
        return list(c) if isinstance(c, list) else []

    def ident(c):
        i = c.get("id") if isinstance(c, dict) else None
        return i if isinstance(i, str) else None

    mine, other = comments(ours), comments(theirs)
    base_by = {ident(c): c for c in comments(base) if ident(c) is not None}
    other_by: dict = {}
    for c in other:
        if ident(c) is not None:
            other_by.setdefault(ident(c), c)
    used: set = set()
    merged = []
    for c in mine:
        i = ident(c)
        if i is not None and i in other_by and i not in used:
            used.add(i)
            merged.append(_merge_record(base_by.get(i), c, other_by[i]))
        else:
            merged.append(c)
    for c in other:
        i = ident(c)
        if i is not None and i in used:
            continue
        if i is None and c in merged:
            continue
        if i is not None:
            used.add(i)
        merged.append(c)
    top_wins = (_stamp(theirs) >= _stamp(ours))
    out = _merge_dict(base, ours, theirs, top_wins, skip=("comments", "round"))
    if "round" in ours or "round" in theirs:
        ro, rt = ours.get("round", _MISSING), theirs.get("round", _MISSING)
        rb = base.get("round", _MISSING) if base else _MISSING
        if isinstance(ro, dict) and isinstance(rt, dict):
            out["round"] = _merge_dict(rb if isinstance(rb, dict) else None, ro, rt,
                                       top_wins or _stamp(rt) >= _stamp(ro))
        else:
            v = _pick(rb, ro, rt, top_wins)
            if v is not _MISSING:
                out["round"] = v
    out["comments"] = merged
    # keep the key order of `ours`
    order = [k for k in ours if k in out] + [k for k in out if k not in ours]
    return {k: out[k] for k in order}

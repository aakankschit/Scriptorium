"""Versions of the paper: the commits the author saves, the timeline of the paper's
history, and pushing to a remote.

A version is a commit on the author's branch, made only when the author asks for
one. A checkpoint (history.py) is a hidden commit under refs/scriptorium/, made
around an assistant's turn; checkpoints are never pushed.

`save` commits only the files it is given (as `git commit --only` does): what the
author has staged for other files stays staged. The author's own commit hooks run.
Nothing here ever asks a question in a terminal: every git command that may reach
the network runs with prompts turned off and a time limit.

The command line is `scriptorium history save | versions | remote | push | name |
diff | comment` (see history.py).
"""

from __future__ import annotations

import contextlib
import os
import re
import signal
import subprocess
from datetime import datetime, timezone
from pathlib import Path

from . import history as H
from .history import LOCK, HistoryError

TAG_PREFIX = "version/"
SEND_TAG_PREFIX = "sent/"          # sends.TAG_PREFIX
COMMIT_TIMEOUT = 60                # seconds: a signing prompt or a slow hook must not hang the app
FETCH_TIMEOUT = 30
PUSH_TIMEOUT = 120
UNPUSHED_SHOWN = 20
TAIL = 2000                        # letters of git's or a hook's output kept in a message

# Operations that must be finished before a version can be saved: (file in the git folder, what it is).
UNDER_WAY = (("MERGE_HEAD", "A merge"), ("rebase-merge", "A rebase"), ("rebase-apply", "A rebase"),
             ("CHERRY_PICK_HEAD", "A cherry-pick"), ("REVERT_HEAD", "A revert"))

IDENTITY_HELP = ("Git does not know your name and email yet, and every version is saved with them. "
                 "In Terminal, run these two lines with your own name and email, then save again:\n"
                 '  git config --global user.name "Your Name"\n'
                 '  git config --global user.email "you@example.com"')

# Credentials in a URL: scheme://user:password@host/... (the part before @ is dropped).
URL_USER = re.compile(r"\b([A-Za-z][A-Za-z0-9+.-]*://)[^/@\s]+@")


# ---------------------------------------------------------------------------
# Running git with a time limit, never asking anything
# ---------------------------------------------------------------------------

def _scrub(text: str | None) -> str:
    """`text` with any user name and password taken out of the URLs in it."""
    return URL_USER.sub(r"\1", text or "")


def _tail(text: str, n: int = TAIL) -> str:
    text = (text or "").strip()
    return text if len(text) <= n else "…" + text[-n:]


def _stop(proc: subprocess.Popen) -> None:
    """End git and whatever it started (a hook, a signing program): politely first,
    so that git removes its lock files, then by force."""
    if os.name == "nt":
        with contextlib.suppress(OSError):
            subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"], capture_output=True)
        if proc.poll() is None:
            with contextlib.suppress(OSError):
                proc.terminate()
        try:
            proc.communicate(timeout=5)
        except subprocess.TimeoutExpired:
            if proc.poll() is None:
                with contextlib.suppress(OSError):
                    proc.kill()
            with contextlib.suppress(subprocess.TimeoutExpired):
                proc.communicate(timeout=5)
        return
    for sig in (signal.SIGTERM, getattr(signal, "SIGKILL", signal.SIGTERM)):
        try:
            if hasattr(os, "killpg"):
                os.killpg(proc.pid, sig)
            else:
                proc.kill()
        except (ProcessLookupError, PermissionError, OSError):
            pass
        try:
            proc.communicate(timeout=5)
            return
        except subprocess.TimeoutExpired:
            continue


def _net_env(repo: Path) -> dict:
    """No prompt for a password or a host key: a question nobody can see would hang."""
    env = {"GIT_TERMINAL_PROMPT": "0", "GCM_INTERACTIVE": "never", "LC_ALL": "C"}
    if not (os.environ.get("GIT_SSH_COMMAND") or os.environ.get("GIT_SSH")
            or H.git(repo, "config", "--get", "core.sshCommand", check=False)):
        env["GIT_SSH_COMMAND"] = "ssh -o BatchMode=yes"
    return env


NET_CONFIG = ("-c", "credential.interactive=never")


def _fetch_config(rname: str) -> tuple[str, ...]:
    """Never fetch the checkpoints (refs/scriptorium/), whatever the remote's own fetch lines say
    (`+refs/*:refs/*` in a mirror): a negative refspec added for this one command."""
    return ("-c", f"remote.{rname}.fetch=^refs/scriptorium/*")


def _credential_args() -> list[str]:
    """The `-c` arguments that let git sign in to GitHub through `gh`, or [] when they are not
    to be had. github.py is reached only here, and only when asked: a paper that is not on GitHub,
    or a computer without `gh`, goes on as before."""
    try:
        from . import github
        return list(github.git_credential_args())
    except Exception:  # noqa: BLE001  (a missing or broken module must never stop a fetch or a push)
        return []


def _call(repo: Path, *args: str, timeout: float, env: dict | None = None,
          input: bytes | None = None) -> subprocess.CompletedProcess | None:
    """Run git in a process group of its own, with stdin closed (or `input`).
    None when it took longer than `timeout` seconds and was stopped."""
    # LC_ALL=C: git's words are matched in English (an unknown identity, a refused push, a fetch that could not
    # connect), so a coauthor whose system speaks another language must get the English ones. The C locale also
    # makes git ignore LANGUAGE.
    full = {**os.environ, "GIT_TERMINAL_PROMPT": "0", "LC_ALL": "C", **(env or {})}
    group = ({"creationflags": getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)}
             if os.name == "nt" else {"start_new_session": True})
    try:
        proc = subprocess.Popen(["git", *args], cwd=repo, env=full, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                stdin=subprocess.PIPE if input is not None else subprocess.DEVNULL,
                                **group)
    except OSError as e:
        raise HistoryError(f"Cannot run git in {repo}: {e}") from None
    try:
        out, err = proc.communicate(input, timeout=timeout)
    except subprocess.TimeoutExpired:
        _stop(proc)
        return None
    return subprocess.CompletedProcess(proc.args, proc.returncode, out, err)


def _text(r: subprocess.CompletedProcess, both: bool = False) -> str:
    out = (r.stdout or b"") + b"\n" + (r.stderr or b"") if both else (r.stderr or b"")
    return out.decode("utf-8", errors="replace").strip()


def _nul(paths: list[str]) -> bytes:
    return "\0".join(paths).encode() + b"\0"


# ---------------------------------------------------------------------------
# The branch, the remote
# ---------------------------------------------------------------------------

def _branch(repo: Path) -> str | None:
    """The branch HEAD is on (it may have no commit yet), or None when HEAD is detached."""
    ref = H.git(repo, "symbolic-ref", "-q", "HEAD", check=False)
    return ref.removeprefix("refs/heads/") if ref.startswith("refs/heads/") else None


def _remotes(repo: Path) -> list[str]:
    return H.git(repo, "remote", check=False).split()


def _remote_name(repo: Path, branch: str | None, remotes: list[str]) -> str | None:
    """The branch's own remote; else the only remote, or origin when there are several."""
    if not remotes:
        return None
    if branch:
        own = H.git(repo, "config", "--get", f"branch.{branch}.remote", check=False)
        if own in remotes:
            return own
    if len(remotes) == 1:
        return remotes[0]
    return "origin" if "origin" in remotes else None


def _upstream(repo: Path, branch: str | None) -> str | None:
    """The remote branch this branch is pushed to ("origin/main"), when it is set and known here."""
    if not branch:
        return None
    full = H.git(repo, "rev-parse", "-q", "--symbolic-full-name", f"{branch}@{{upstream}}", check=False)
    if not full.startswith("refs/remotes/"):
        return None  # none set, never fetched, or a branch of this same repository
    if not H.git(repo, "rev-parse", "-q", "--verify", full, check=False):
        return None
    return full.removeprefix("refs/remotes/")


def _commit_info(repo: Path, rev: str) -> dict:
    sha, short, ts, subject = H.git(repo, "log", "-1", "--format=%H%x00%h%x00%ct%x00%s", rev, "--").split("\0", 3)
    return {"sha": sha, "short": short, "subject": subject, "time": H._iso(int(ts))}


def _log(repo: Path, *revs: str, n: int) -> list[dict]:
    out = H.git(repo, "log", f"-n{n}", "--format=%H%x00%h%x00%ct%x00%s%x00", *revs, "--", check=False)
    rows = []
    for rec in out.split("\0\n"):
        f = rec.lstrip("\n").split("\0")
        if len(f) >= 4 and f[0]:
            rows.append({"sha": f[0], "short": f[1], "subject": f[3], "time": H._iso(int(f[2]))})
    return rows


# ---------------------------------------------------------------------------
# Names of versions
# ---------------------------------------------------------------------------

def slug(name: str) -> str:
    """A version's name as it goes in its tag: lower case, anything but a-z 0-9 . _ - as one '-'."""
    s = re.sub(r"[^a-z0-9._-]+", "-", str(name).lower()).strip("-")
    return s[:60].strip("-")


def _new_tag(repo: Path, name) -> tuple[str, str]:
    """(`version/<slug>`, the tag's message) for a name not taken yet; nothing is written."""
    text = str(name if name is not None else "").strip()
    s = slug(text)
    if not s:
        raise HistoryError("A version's name needs at least one letter or digit.")
    tag = TAG_PREFIX + s
    if subprocess.run(["git", "check-ref-format", f"refs/tags/{tag}"], cwd=repo, capture_output=True).returncode:
        raise HistoryError(f"“{text}” cannot be a version's name: use letters, digits and single dots.")
    if H.git(repo, "rev-parse", "-q", "--verify", f"refs/tags/{tag}", check=False):
        raise HistoryError(f"A version is named “{s}” already ({tag}). Choose another name.")
    return tag, text


def _check_identity(repo: Path) -> None:
    """Git has a name and email to save versions with, set by the author (not guessed)."""
    for what in ("GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"):
        if not H.git(repo, "-c", "user.useConfigOnly=true", "var", what, check=False):
            raise HistoryError(IDENTITY_HELP)


def _make_tag(repo: Path, tag: str, message: str, sha: str) -> None:
    r = _call(repo, "tag", "-a", "--cleanup=whitespace", "-F", "-", tag, sha,
              input=message.encode(), timeout=COMMIT_TIMEOUT)
    if r is None:
        raise HistoryError("Naming the version took longer than a minute and was stopped "
                           "(a signing program may be waiting for something).")
    if r.returncode != 0:
        raise HistoryError(f"The version could not be named: {_tail(_scrub(_text(r, both=True)))}")


def name(repo: Path, rev: str, name: str) -> dict:
    """Put the tag `version/<slug>` on the commit `rev`, with `name` as its message."""
    repo = H._require(repo)
    with LOCK:
        rev = str(rev or "")
        sha = H.git(repo, "rev-parse", "-q", "--verify", "--end-of-options", f"{rev}^{{commit}}",
                    check=False) if rev else ""
        if not sha:
            raise HistoryError(f"There is no commit {rev!r} in this repository.")
        tag, message = _new_tag(repo, name)
        _check_identity(repo)
        _make_tag(repo, tag, message, sha)
        return {"tag": tag, "sha": sha}


# ---------------------------------------------------------------------------
# Saving a version
# ---------------------------------------------------------------------------

def _git_paths(repo: Path, *names: str) -> list[Path]:
    out = H.git(repo, "rev-parse", *[a for n in names for a in ("--git-path", n)]).splitlines()
    return [Path(p) if Path(p).is_absolute() else repo / p for p in out]


def _nothing_under_way(repo: Path) -> None:
    for p, (_, what) in zip(_git_paths(repo, *(n for n, _ in UNDER_WAY)), UNDER_WAY):
        if p.exists():
            raise HistoryError(f"{what} is under way in this repository. Finish it (or abort it) in Terminal "
                               "first, then save the version.")


def _unstage(repo: Path, paths: list[str]) -> None:
    """Take out of the author's index the files this call put in it."""
    if paths:
        H.git(repo, "update-index", "--force-remove", "-z", "--stdin", input=_nul(paths), check=False)


def save(repo: Path, message: str, paths: list[str] | None = None, *, name: str | None = None) -> dict:
    """Commit the chosen files (all that changed, when `paths` is None) as they are on
    disk, on the author's branch. With `name`, the commit is also tagged `version/<slug>`."""
    repo = H._require(repo)
    with LOCK:
        branch = _branch(repo)
        if branch is None:
            raise HistoryError("The paper is not on a branch right now, so a version would not be kept on one. "
                               "Switch to a branch in Terminal first (for example `git switch main`).")
        ref = f"refs/heads/{branch}"
        _nothing_under_way(repo)
        message = str(message or "").strip()
        if not message:
            raise HistoryError("A version needs a message: say in a few words what changed.")

        head = H._head(repo)
        rows = (H.changed(repo, "HEAD") if head
                else H._diff(repo, H._empty_tree(repo), H._snapshot(repo)[0]))
        changed = [r["path"] for r in rows]
        if paths is None:
            chosen = list(changed)
        else:
            if isinstance(paths, (str, bytes)):
                paths = [paths]
            known, chosen = set(changed), []
            for p in list(paths):
                q = H._norm_path(p)
                if q not in known:
                    raise HistoryError(f"{q} has no changes to save: it is the same as in the last version, "
                                       "or it is not part of the paper.")
                if q not in chosen:
                    chosen.append(q)
        if not chosen:
            raise HistoryError("Nothing to save: no file has changed since the last version." if not changed
                               else "Nothing to save: no file was chosen.")
        tag = _new_tag(repo, name) if name is not None else None
        _check_identity(repo)

        in_index = set(H._z(H.git(repo, "ls-files", "-z")))
        to_add = [p for p in chosen if p not in in_index and os.path.lexists(repo / p)]
        literal = {"GIT_LITERAL_PATHSPECS": "1"}
        lock_file = _git_paths(repo, "index.lock")[0]
        had_lock = lock_file.exists()

        def stopped_lock() -> None:
            # A git stopped by force leaves its lock behind; only one this call's git made is removed.
            if not had_lock and lock_file.exists():
                with contextlib.suppress(OSError):
                    lock_file.unlink()

        try:
            if to_add:
                r = _call(repo, "add", "--pathspec-from-file=-", "--pathspec-file-nul", env=literal,
                          input=_nul(to_add), timeout=COMMIT_TIMEOUT)
                if r is None:
                    stopped_lock()
                    raise HistoryError("Saving the version took longer than a minute and was stopped. "
                                       "Nothing was saved.")
                if r.returncode != 0:
                    raise HistoryError(f"The version was not saved: {_tail(_text(r, both=True))}")
            # Literal per path, not GIT_LITERAL_PATHSPECS: the hooks inherit the environment.
            r = _call(repo, "commit", "--only", "-q", "-F", "-", "--", *(f":(literal){p}" for p in chosen),
                      input=message.encode(), timeout=COMMIT_TIMEOUT)
            if r is None:
                stopped_lock()
                now = H.git(repo, "rev-parse", "-q", "--verify", ref, check=False)
                parent = H.git(repo, "rev-parse", "-q", "--verify", f"{now}^", check=False) if now else ""
                # A commit that was made before the time ran out (a slow hook after it) stands.
                if not (now and now != head and (parent == head if head else not parent)):
                    raise HistoryError("Saving the version took longer than a minute and was stopped (a commit "
                                       "hook or a signing program may be waiting for something). Nothing was saved.")
            elif r.returncode != 0:
                out = _text(r, both=True)
                if "tell me who you are" in out or "unable to auto-detect email" in out:
                    raise HistoryError(IDENTITY_HELP)
                raise HistoryError(f"The version was not saved: a commit hook or git stopped it.\n{_tail(out)}")
        except BaseException:
            _unstage(repo, to_add)
            raise

        sha = H.git(repo, "rev-parse", "--verify", ref)
        made_tag = None
        if tag:
            try:
                _make_tag(repo, tag[0], tag[1], sha)
            except HistoryError as e:
                raise HistoryError(f"The version was saved, but it could not be named. {e.code}") from None
            made_tag = tag[0]
        info = _commit_info(repo, sha)
        files = H._z(H.git(repo, "diff-tree", "-r", "--root", "--no-commit-id", "--no-renames", "--name-only",
                           "-z", sha))
        return {**info, "branch": branch, "files": sorted(files), "tag": made_tag}


# ---------------------------------------------------------------------------
# The timeline
# ---------------------------------------------------------------------------

def _tags_by_commit(repo: Path) -> dict[str, list[str]]:
    out: dict[str, list[str]] = {}
    f = H.git(repo, "for-each-ref", "--format=%(refname:strip=2)%00%(objectname)%00%(*objectname)",
              "refs/tags", check=False).splitlines()
    for line in f:
        parts = line.split("\0")
        if len(parts) == 3:
            out.setdefault(parts[2] or parts[1], []).append(parts[0])
    return {k: sorted(v) for k, v in out.items()}


def _files_of(repo: Path, commits: list[tuple[str, str]]) -> dict[str, list[str]]:
    """The paths each commit changed against its first parent (all of them for a root commit)."""
    if not commits:
        return {}
    lines = "".join(f"{sha} {parent}\n" if parent else f"{sha}\n" for sha, parent in commits)
    out = H._z(H.git(repo, "diff-tree", "--stdin", "--always", "-r", "--root", "--no-renames", "--name-only",
                     "-z", input=lines.encode()))
    files: dict[str, list[str]] = {sha: [] for sha, _ in commits}
    order = [sha for sha, _ in commits]
    i, current = 0, None
    for tok in out:
        if i < len(order) and tok == order[i]:
            current, i = tok, i + 1
        elif current:
            files[current].append(tok)
    return files


def _under(path: str, want: str) -> bool:
    return path == want or path.startswith(want + "/")


def _version_entries(repo: Path, limit: int, want: str | None) -> list[dict]:
    head = H._head(repo)
    if not head:
        return []
    args = ["log", "--first-parent", f"-n{limit}", "--format=%H%x00%h%x00%ct%x00%an%x00%P%x00%s%x00", head, "--"]
    if want:
        args.append(f":(literal){want}")
    rows = []
    for rec in H.git(repo, *args).split("\0\n"):
        f = rec.lstrip("\n").split("\0")
        if len(f) >= 6 and f[0]:
            rows.append(f)
    if not rows:
        return []
    files = _files_of(repo, [(f[0], (f[4].split() or [""])[0]) for f in rows])
    tags = _tags_by_commit(repo)
    up = _upstream(repo, _branch(repo))
    unpushed = set(H.git(repo, "rev-list", head, "--not", f"refs/remotes/{up}", "--").split()) if up else set()
    return [{"kind": "version", "rev": f[0], "time": H._iso(int(f[2])), "title": f[5], "files": files.get(f[0], []),
             "short": f[1], "author": f[3], "tags": tags.get(f[0], []), "parent": (f[4].split() or [None])[0],
             "pushed": (f[0] not in unpushed) if up else None} for f in rows]


def _turn_entries(repo: Path, limit: int, want: str | None, skip) -> list[dict]:
    cps = {c["id"]: c for c in H._all(repo)}
    out = []
    for t in H.turns(repo, None):
        if not t["after"] or len(out) >= limit:
            continue
        files = [r["path"] for r in H.changed(repo, t["before"], t["after"], skip=skip)]
        if not files or (want and not any(_under(f, want) for f in files)):
            continue
        meta = t["meta"]
        before, after = cps.get(t["before"]) or {}, cps.get(t["after"]) or {}
        out.append({"kind": "turn", "rev": t["after"], "time": after.get("time") or t["time"],
                    "title": before.get("label") or "The assistant's turn", "files": files,
                    "before": t["before"], "assistant": meta.get("assistant"), "comment": meta.get("comment")})
    return out


def _restore_entries(repo: Path, limit: int) -> list[dict]:
    titles = {"before-restore": "Before a restore", "before-undo": "Before an undo"}
    return [{"kind": "restore", "rev": c["id"], "time": c["time"], "title": titles[c["kind"]], "files": []}
            for c in H._all(repo) if c["kind"] in titles][:limit]


def _noon(day: str) -> str | None:
    """12:00 local time on `day` (YYYY-MM-DD), as an ISO time."""
    try:
        d = datetime.strptime(str(day)[:10], "%Y-%m-%d").replace(hour=12)
    except ValueError:
        return None
    return H._iso(int(d.astimezone(timezone.utc).timestamp()))


def _send_entries(repo: Path, limit: int, reviews_dir: Path | None) -> list[dict]:
    if reviews_dir is None:
        return []
    from . import sends
    try:
        registry = sends.load_registry(Path(reviews_dir))["sends"]
    except (OSError, ValueError):
        return []
    tagged = {}
    for line in H.git(repo, "for-each-ref", "--format=%(refname:strip=2)%00%(taggerdate:unix)",
                      f"refs/tags/{SEND_TAG_PREFIX}", check=False).splitlines():
        t, _, ts = line.partition("\0")
        if ts.strip().isdigit():
            tagged[t] = H._iso(int(ts))
    out = []
    for s in reversed(registry):   # newest last in the registry
        if not isinstance(s, dict) or not s.get("id") or not s.get("commit"):
            continue
        when = tagged.get(f"{SEND_TAG_PREFIX}{s['id']}") or _noon(s.get("date") or "")
        if when is None:
            continue
        to = [str(x) for x in s.get("to") or []]
        out.append({"kind": "send", "rev": s["commit"], "time": when, "title": "Sent to " + ", ".join(to),
                    "files": [], "to": to, "id": s["id"]})
    return out[:limit]


def timeline(repo: Path, limit: int = 100, *, path: str | None = None, reviews_dir: Path | None = None,
             skip: tuple[str, ...] = ()) -> list[dict]:
    """The paper's history, newest first: versions, the assistant's turns, the checkpoints
    taken before a restore or an undo, and the sends. With `path`, only what changed it."""
    if not H.available(repo)["ok"]:
        return []
    repo = Path(repo)
    limit = max(0, int(limit if limit is not None else 100))
    if limit == 0:
        return []
    want = H._norm_path(path) if path is not None else None
    out = _version_entries(repo, limit, want) + _turn_entries(repo, limit, want, skip)
    if want is None:
        out += _restore_entries(repo, limit) + _send_entries(repo, limit, reviews_dir)
    out.sort(key=lambda e: e["time"], reverse=True)
    return out[:limit]


# ---------------------------------------------------------------------------
# The remote
# ---------------------------------------------------------------------------

def remote(repo: Path, *, fetch: bool = False) -> dict:
    """Where the versions are pushed and how many are not yet. Never raises. With
    `fetch`, the remote is asked first what it has."""
    res = {"ok": False, "why": None, "branch": None, "remote": None, "upstream": None, "url": None,
           "ahead": None, "behind": None, "unpushed": [], "last_version": None, "fetched": False,
           "fetch_error": None}
    a = H.available(repo)
    if not a["ok"]:
        res["why"] = a["why"]
        return res
    try:
        repo = Path(repo)
        branch = _branch(repo)
        remotes = _remotes(repo)
        rname = _remote_name(repo, branch, remotes)
        res.update(branch=branch, remote=rname)
        if rname:
            res["url"] = _scrub(H.git(repo, "remote", "get-url", rname, check=False)) or None
        if fetch and rname:
            r = _call(repo, *NET_CONFIG, *_fetch_config(rname), *_credential_args(), "fetch", "--quiet",
                      rname, timeout=FETCH_TIMEOUT,
                      env=_net_env(repo))
            if r is None:
                res["fetch_error"] = "The remote did not answer within 30 seconds."
            elif r.returncode != 0:
                res["fetch_error"] = _tail(_scrub(_text(r))) or f"git fetch stopped (exit status {r.returncode})"
            else:
                res["fetched"] = True
        head = H._head(repo)
        if head:
            res["last_version"] = _commit_info(repo, head)
        up = _upstream(repo, branch)
        if up:
            res["upstream"] = up
            full = f"refs/remotes/{up}"
            if head:
                behind, ahead = H.git(repo, "rev-list", "--left-right", "--count", f"{full}...{head}", "--").split()
                res["behind"], res["ahead"] = int(behind), int(ahead)
                res["unpushed"] = _log(repo, head, "--not", full, n=UNPUSHED_SHOWN)
            else:
                res["ahead"], res["behind"] = 0, int(H.git(repo, "rev-list", "--count", full, "--"))
        elif head and remotes:
            res["unpushed"] = _log(repo, head, "--not", "--remotes", n=UNPUSHED_SHOWN)
        res["ok"] = True
    except SystemExit as e:
        res.update(ok=False, why=_scrub(str(e.code)))
    except Exception as e:  # noqa: BLE001  (never raises)
        res.update(ok=False, why=f"The remote could not be read: {_scrub(str(e))}")
    return res


def push(repo: Path) -> dict:
    """Push the branch, and the named versions and sends on it, to the remote. Returns `remote()`."""
    repo = H._require(repo)
    with LOCK:
        branch = _branch(repo)
        if branch is None:
            raise HistoryError("The paper is not on a branch right now, so there is nothing to push. "
                               "Switch to a branch in Terminal first (for example `git switch main`).")
        if not H._head(repo):
            raise HistoryError("There is no version to push yet: save one first.")
        remotes = _remotes(repo)
        if not remotes:
            raise HistoryError("This paper has no remote, so there is nowhere to push. Make a private repository "
                               "for it (on GitHub, say), add it in Terminal with `git remote add origin URL`, "
                               "then push again.")
        up = _upstream(repo, branch)
        if up:
            rname = H.git(repo, "config", "--get", f"branch.{branch}.remote")
            merge = H.git(repo, "config", "--get", f"branch.{branch}.merge")
            # Only the branch itself (and the tags on it) goes: never refs/scriptorium/, whatever the config says.
            args = ["push", "--follow-tags", rname, f"refs/heads/{branch}:{merge}"]
        else:
            rname = remotes[0] if len(remotes) == 1 else "origin" if "origin" in remotes else None
            if rname is None:
                raise HistoryError("This paper has several remotes and none is called origin, so it is not clear "
                                   "where to push. Push once in Terminal with `git push -u REMOTE "
                                   f"{branch}`; after that, pushing works from here.")
            args = ["push", "--follow-tags", "-u", rname, f"refs/heads/{branch}:refs/heads/{branch}"]
        env = _net_env(repo)
    # The network is not waited on with the lock held: a checkpoint must not queue behind a slow push.
    r = _call(repo, *NET_CONFIG, *_credential_args(), *args, timeout=PUSH_TIMEOUT, env=env)
    if r is None:
        raise HistoryError("Pushing took longer than two minutes and was stopped. Check the connection, "
                           "then push again.")
    if r.returncode != 0:
        err = _text(r)
        if any("[rejected]" in line and ("fetch first" in line or "non-fast-forward" in line)
               for line in err.splitlines()):
            behind = HistoryError("The remote has versions this computer does not have yet, so it refused the push. "
                                  "Bring them here first with History ▸ Get the Latest, then push again.")
            behind.kind = "behind"      # the app offers Get the Latest (the server returns it as the error's `data`)
            raise behind
        raise HistoryError(f"Pushing did not work. Git said:\n{_tail(_scrub(err)) or f'exit status {r.returncode}'}")
    return remote(repo)


# ---------------------------------------------------------------------------
# What to compare with
# ---------------------------------------------------------------------------

def targets(repo: Path, *, reviews_dir: Path | None = None, skip: tuple[str, ...] = ()) -> list[dict]:
    """The versions worth comparing the paper with, most likely first. Never raises."""
    out: list[dict] = []
    seen: set[tuple[str, str]] = set()

    def add(rev: str, label: str, kind: str) -> None:
        if (rev, kind) not in seen:
            seen.add((rev, kind))
            out.append({"rev": rev, "label": label, "kind": kind})

    if not H.available(repo)["ok"]:
        return out
    repo = Path(repo)
    with contextlib.suppress(SystemExit, Exception):
        if H._head(repo):
            add("HEAD", "the last version", "version")
    with contextlib.suppress(SystemExit, Exception):
        for t in H.turns(repo, None):
            if t["after"] and H.changed(repo, t["before"], t["after"], skip=skip):
                add(t["before"], "before the assistant's last turn", "turn")
                break
    if reviews_dir is not None:
        with contextlib.suppress(SystemExit, Exception):
            from . import sends
            registry = sends.load_registry(Path(reviews_dir))["sends"]
            people: list[str] = []
            for s in registry:
                for ini in s.get("to") or []:
                    if ini not in people:
                        people.append(ini)
            for ini in people:
                s = sends.last_send_to(registry, ini)
                if s and s.get("commit"):
                    add(s["commit"], f"what {ini} read (sent {s['id']})", "send")
    with contextlib.suppress(SystemExit, Exception):
        for line in H.git(repo, "for-each-ref", "--sort=-creatordate",
                          "--format=%(refname:strip=2)%00%(objecttype)%00%(contents:subject)",
                          f"refs/tags/{TAG_PREFIX}", check=False).splitlines():
            tag, kind, subject = (line.split("\0") + ["", ""])[:3]
            words = subject.strip() if kind == "tag" else ""
            add(tag, f"version “{words or tag.removeprefix(TAG_PREFIX)}”", "named")
    return out


# ---------------------------------------------------------------------------
# Text for assistants
# ---------------------------------------------------------------------------

def diff(repo: Path, a: str, b: str | None = None, *, paths: list[str] | None = None, word: bool = True,
         skip: tuple[str, ...] = ()) -> str:
    """The changes from `a` to `b` (the paper as it is on disk now, when `b` is None) as
    git's patch text, word by word unless `word` is false."""
    repo = H._require(repo)
    if paths is not None:
        if isinstance(paths, (str, bytes)):
            paths = [paths]
        paths = [H._norm_path(p) for p in list(paths)]
        if not paths:
            return ""
    with LOCK:
        ta = H.git(repo, "rev-parse", H._resolve(repo, a) + "^{tree}")
        tb = H.git(repo, "rev-parse", H._resolve(repo, b) + "^{tree}") if b is not None else H._snapshot(repo)[0]
    specs = [f":(literal){p}" for p in paths or []] + [f":(exclude,literal){p}" for p in H._norm_prefixes(skip)]
    out = H._run(repo, "-c", "core.quotePath=false", "diff", "--no-color", "--no-ext-diff",
                 *(["--word-diff=plain"] if word else []), ta, tb, "--", *specs)
    return out.decode("utf-8", errors="replace")


# ---------------------------------------------------------------------------
# A diff PDF since any version
# ---------------------------------------------------------------------------

def diff_pdf(rev: str, reviews_dir: Path, *, render_in: Path | None = None, rebuild: bool = False, lock=None,
             root: str | None = None) -> dict:
    """The latexdiff PDF of the paper's documents since `rev` (a send, tag, commit or
    checkpoint), built as `scriptorium diff --since REV` builds it and written beside
    it in the paper's output folder. `render_in` is a copy of the paper to render the
    text in. `{pdf, label}`, or `{pdf: None, label, same: True}` when the text is the
    same as at `rev`."""
    from . import sends
    lock = lock or contextlib.nullcontext()
    repo = Path.cwd()
    rev = str(rev or "").strip()
    with lock:
        registry = sends.load_registry(Path(reviews_dir).resolve())["sends"]
    send = sends.find_send(registry, rev)
    base = rev
    if not send:
        # Checked before anything slow: a checkpoint id becomes its commit, which git can render.
        sha = H.git(repo, "rev-parse", "-q", "--verify", f"{H.REF_PREFIX}{rev}^{{commit}}", check=False) \
            if H.ID_RE.match(rev) else ""
        if not sha and rev and not rev.startswith("-"):
            sha = H.git(repo, "rev-parse", "-q", "--verify", "--end-of-options", f"{rev}^{{commit}}", check=False)
        if not sha:
            raise HistoryError(f"There is no version {rev!r} to compare with: give a send, a named version, "
                               "a commit or a checkpoint.")
        if H.ID_RE.match(rev):
            base = sha
    from . import respond as R
    from . import reply
    with lock:
        p = R.Paper(reviews_dir, root)
    head = H.git(repo, "rev-parse", "-q", "--verify", "HEAD", check=False)
    if head and not sends.unsent_changes(repo, p.reviews_dir, p.docs):
        old = send["commit"] if send else H.git(repo, "rev-parse", "--verify", "-q", f"{base}^{{commit}}", check=False)
        if old and not sends.text_changed(repo, old, head, p.reviews_dir):
            return {"pdf": None, "label": rev, "same": True}
    if not p.can_diff():
        from .texdiff import MISSING_LATEXDIFF
        raise SystemExit(f"error: {MISSING_LATEXDIFF}")
    from . import review
    from .pdf import Document
    with reply.DIFF_LOCK:
        plain = review.plain_diff(base, p.repo, p.cfg, p.root, p.docs, p.reviews_dir, rebuild=rebuild,
                                  render_in=render_in)
        out = review.output_dir(p.repo) / f"diff-since-{review.safe_label(rev)}.pdf"
        doc = Document(plain["pdf"])
        sends.put_legend(doc[0], sends.DIFF_LEGEND.format(base=plain["label"], who="you"))
        with lock:
            out.parent.mkdir(parents=True, exist_ok=True)
            doc.save(str(out) + ".tmp")
            os.replace(str(out) + ".tmp", out)
    return {"pdf": str(out.resolve()), "label": plain["label"]}

"""Checkpoints of the paper, so that what an assistant changed in one turn can be seen and taken back.

    scriptorium history status [--json]
    scriptorium history list [-n N] [--json]                 checkpoints, newest first
    scriptorium history turns [-n N] [--json]                assistant turns, newest first
    scriptorium history checkpoint [--label TEXT] [--json]
    scriptorium history changed A [B] [--json]               files that differ (B left out: the paper now)
    scriptorium history show REV PATH                        a file's text at a checkpoint or commit
    scriptorium history undo [--turn T | BEFORE AFTER] [--dry-run] [--json] [-- PATH ...]
    scriptorium history restore REV [--dry-run] [--json] [-- PATH ...]

    scriptorium history save -m MESSAGE [--name NAME] [-- PATH ...]   a version: commit what changed
    scriptorium history versions [PATH] [--limit N] [--json]           the timeline, newest first
    scriptorium history remote [--fetch] [--json]                      what is pushed and what is not
    scriptorium history push
    scriptorium history name REV NAME                                   name a version (tag version/NAME)
    scriptorium history diff A [B] [--lines] [-- PATH ...]              the changes as text
    scriptorium history comment ID [--json]                             a comment's changes, and how they stand
    scriptorium history get-latest [--json]                             get the versions coauthors saved (1: it needs you)

A checkpoint is a snapshot of the whole paper as it is on disk, uncommitted work and
new files included, kept as a commit under refs/scriptorium/checkpoints/ in the
paper's own .git. The author's branch, HEAD, index (what is staged) and stash are
never touched: snapshots are built in a private index file of this module's own
(<git dir>/scriptorium/index), and git rewrites whichever index it works on even
for `write-tree`, so the real one is never handed to a writing command.

`undo` takes back what changed between two checkpoints, file by file, and leaves
alone any file the author changed since; `restore` makes files what they were at
a checkpoint or commit. Both take a checkpoint first, so they can be taken back too.
From the command line both leave the reviews folder alone: the review ledger is
not rolled back with the text; `undo --turn ID` drops what that turn recorded for
a comment in the files it put back.

A version is a commit on your branch, made by `save` (versions.py): only the files
it saves are committed, and what you staged for other files stays staged.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path

REF_PREFIX = "refs/scriptorium/checkpoints/"
BIG = 50 * 1024 * 1024
LOCK = threading.RLock()

IDENTITY = {"GIT_AUTHOR_NAME": "Scriptorium", "GIT_AUTHOR_EMAIL": "scriptorium@localhost",
            "GIT_COMMITTER_NAME": "Scriptorium", "GIT_COMMITTER_EMAIL": "scriptorium@localhost"}
MARK = "scriptorium: "
ID_RE = re.compile(r"^\d{8}T\d{6}-[0-9a-f]{6}$")
# Every command that writes the private index: a stat-trusting or split index would
# let an unchanged-looking file be skipped, or leave a sharedindex file beside it.
PRIVATE_CONFIG = ("-c", "core.ignorestat=false", "-c", "core.splitIndex=false")


class HistoryError(SystemExit):
    """A `SystemExit` whose code is a sentence for the author."""


# ---------------------------------------------------------------------------
# Running git
# ---------------------------------------------------------------------------

def _run(repo: Path, *args: str, env: dict | None = None, check: bool = True, input: bytes | None = None) -> bytes:
    """git's raw stdout. `git()` is built on this; `text_at` needs the bytes as they are."""
    full = {**os.environ, **(env or {})}
    # Commands that only read must not take the index lock to refresh it in passing.
    full.setdefault("GIT_OPTIONAL_LOCKS", "0")
    try:
        r = subprocess.run(["git", *args], cwd=repo, capture_output=True, input=input, env=full)
    except FileNotFoundError:
        if check:
            missing = "git" if Path(repo).is_dir() else f"the folder {repo}"
            raise HistoryError(f"Cannot run git: {missing} was not found.") from None
        return b""
    except OSError as e:
        if check:
            raise HistoryError(f"Cannot run git in {repo}: {e}") from None
        return b""
    if r.returncode != 0:
        if check:
            err = r.stderr.decode("utf-8", errors="replace").strip()
            raise HistoryError(f"git {' '.join(args[:3])} failed: {err or f'exit status {r.returncode}'}")
        return b""
    return r.stdout


def git(repo: Path, *args: str, env: dict | None = None, check: bool = True, input: bytes | None = None) -> str:
    out = _run(repo, *args, env=env, check=check, input=input)
    return out.decode("utf-8", errors="replace").removesuffix("\n")


def _z(out: str) -> list[str]:
    """Fields of NUL-separated output."""
    return [f for f in out.split("\0") if f]


# ---------------------------------------------------------------------------
# Whether history can work here
# ---------------------------------------------------------------------------

def available(repo: Path) -> dict:
    res = {"ok": False, "why": None, "git": None, "head": None}
    try:
        repo = Path(repo)
        if shutil.which("git") is None:
            res["why"] = "Git is not installed on this computer, so there is no history."
            return res
        m = re.search(r"(\d+(?:\.\d+)+)", git(Path.cwd() if not repo.is_dir() else repo, "--version", check=False))
        res["git"] = m.group(1) if m else None
        if not repo.is_dir():
            res["why"] = f"The folder {repo} does not exist."
            return res
        if git(repo, "rev-parse", "--is-inside-work-tree", check=False) != "true":
            res["why"] = "This folder is not a git repository, so there is no history."
            return res
        # A prefix means repo is a subfolder: a snapshot would take in the whole larger repository.
        if git(repo, "rev-parse", "--show-prefix", check=False):
            top = git(repo, "rev-parse", "--show-toplevel", check=False)
            res["why"] = (f"The paper is a subfolder of a larger git repository ({top}); "
                          "history works only for a paper that is its own repository.")
            return res
        res["head"] = git(repo, "rev-parse", "-q", "--verify", "HEAD^{commit}", check=False) or None
        attrs = repo / ".gitattributes"
        if attrs.is_file() and re.search(r"filter=lfs\b", attrs.read_text(errors="replace", encoding="utf-8")):
            if not git(repo, "lfs", "version", check=False):
                res["why"] = "The paper keeps files in Git LFS, but Git LFS is not installed on this computer."
                return res
        res["ok"] = True
        return res
    except Exception as e:  # never raises: the app asks this to decide whether to show history at all
        res["ok"] = False
        res["why"] = res["why"] or f"History is not available: {e}"
        return res


def _require(repo: Path) -> Path:
    a = available(repo)
    if not a["ok"]:
        raise HistoryError(a["why"])
    return Path(repo)


def _head(repo: Path) -> str | None:
    return git(repo, "rev-parse", "-q", "--verify", "HEAD^{commit}", check=False) or None


# ---------------------------------------------------------------------------
# The paper now, in the private index
# ---------------------------------------------------------------------------

def _private_index(repo: Path) -> Path:
    p = Path(git(repo, "rev-parse", "--git-path", "scriptorium/index"))
    p = p if p.is_absolute() else (repo / p)
    p.parent.mkdir(parents=True, exist_ok=True)
    if not p.exists():
        real = Path(git(repo, "rev-parse", "--git-path", "index"))
        real = real if real.is_absolute() else (repo / real)
        # Starting from the author's index means the first snapshot need not hash every file.
        # With no real index git creates ours on the first add (an empty file would be rejected).
        if real.is_file() and real.stat().st_size > 0:
            shutil.copy2(real, p)
    return p


def _penv(repo: Path) -> dict:
    return {"GIT_INDEX_FILE": str(_private_index(repo))}


def _big_untracked(repo: Path) -> list[str]:
    """Untracked (by the author's own index), non-ignored files over BIG that Git LFS does not handle."""
    big = []
    for rel in _z(git(repo, "ls-files", "-z", "--others", "--exclude-standard")):
        try:
            st = (repo / rel).lstat()
        except OSError:
            continue
        if st.st_size > BIG and not os.path.islink(repo / rel):
            big.append(rel)
    if not big:
        return []
    out = _z(git(repo, "check-attr", "-z", "--stdin", "filter", input="\0".join(big).encode() + b"\0"))
    lfs = {out[i] for i in range(0, len(out) - 2, 3) if out[i + 2] == "lfs"}
    return sorted(p for p in big if p not in lfs)


def _snapshot(repo: Path) -> tuple[str, list[str]]:
    """The tree of the paper as it is on disk now, and the large files left out of it."""
    with LOCK:
        env = _penv(repo)
        skipped = _big_untracked(repo)
        excl = [f":(exclude,literal){p}" for p in skipped]
        git(repo, *PRIVATE_CONFIG, "add", "-A", "--", ".", *excl, env=env)
        # The private index outlives each call, so it can hold files that should no longer be in a
        # snapshot: one captured while untracked and ignored since, or one captured small that grew.
        # `add -A` skips an ignored file the private index does not have yet, even when the author's
        # index tracks it (`git add -f`); tracked files are always in, so add those by force.
        forced = [p for p in _z(git(repo, "ls-files", "-z", "-c", "-i", "--exclude-standard"))
                  if os.path.lexists(repo / p)]
        if forced:
            git(repo, *PRIVATE_CONFIG, "add", "-f", "--pathspec-from-file=-", "--pathspec-file-nul",
                env={**env, "GIT_LITERAL_PATHSPECS": "1"}, input="\0".join(forced).encode() + b"\0")
        tracked = set(_z(git(repo, "ls-files", "-z")))
        ignored = _z(git(repo, "ls-files", "-z", "-c", "-i", "--exclude-standard", env=env))
        drop = sorted({p for p in ignored if p not in tracked} | set(skipped))
        if drop:
            git(repo, *PRIVATE_CONFIG, "update-index", "--force-remove", "-z", "--stdin", env=env,
                input="\0".join(drop).encode() + b"\0")
        tree = git(repo, *PRIVATE_CONFIG, "write-tree", env=env)
        return tree, skipped


def _empty_tree(repo: Path) -> str:
    return git(repo, "hash-object", "-t", "tree", "--stdin", input=b"")


# ---------------------------------------------------------------------------
# Checkpoints
# ---------------------------------------------------------------------------

def _iso(ts: int) -> str:
    return datetime.fromtimestamp(ts, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _new_id(repo: Path, now: datetime) -> str:
    """`<UTC second>-<6 hex>`. The hex is the microsecond, raised above any id already taken in
    that second, so that ids sort by time even within one second (turn-before before turn-after)."""
    stamp = now.strftime("%Y%m%dT%H%M%S")
    n = now.microsecond
    taken = [r.removeprefix(REF_PREFIX) for r in
             git(repo, "for-each-ref", "--format=%(refname)", f"{REF_PREFIX}{stamp}-*").splitlines()]
    for t in taken:
        if ID_RE.match(t):
            n = max(n, int(t.split("-")[1], 16) + 1)
    if n > 0xFFFFFF:
        raise HistoryError("Too many checkpoints in one second.")
    return f"{stamp}-{n:06x}"


def checkpoint(repo: Path, *, kind: str, label: str = "", meta: dict | None = None) -> dict:
    """Record the paper as it is on disk now."""
    repo = _require(repo)
    kind, label = str(kind), str(label or "")
    if not kind or "\n" in kind or "\r" in kind:
        raise HistoryError("A checkpoint's kind must be one line of text.")
    try:
        meta = json.loads(json.dumps({} if meta is None else meta))  # a copy: never keep the caller's dict
    except (TypeError, ValueError) as e:
        raise HistoryError(f"A checkpoint's meta must be JSON: {e}") from None
    with LOCK:
        tree, skipped = _snapshot(repo)
        head = _head(repo)
        for _ in range(5):
            now = datetime.now(timezone.utc)
            cid = _new_id(repo, now)
            record = json.dumps({"id": cid, "kind": kind, "label": label, "meta": meta}, separators=(",", ":"))
            subject = " ".join((label or kind).split()) or kind
            date = f"@{int(now.timestamp())} +0000"
            env = {**IDENTITY, "GIT_AUTHOR_DATE": date, "GIT_COMMITTER_DATE": date}
            commit = git(repo, "commit-tree", "--no-gpg-sign", tree, *(["-p", head] if head else []),
                         "-m", subject, "-m", MARK + record, env=env)
            # An empty old value makes this create-only: a clash with another process retries with a new id.
            git(repo, "update-ref", REF_PREFIX + cid, commit, "", check=False)
            if git(repo, "rev-parse", "-q", "--verify", REF_PREFIX + cid, check=False) == commit:
                return {"id": cid, "commit": commit, "tree": tree, "time": _iso(int(now.timestamp())),
                        "kind": kind, "label": label, "meta": meta, "skipped": skipped}
        raise HistoryError("Could not record a checkpoint: its name was taken each time.")


def _parse(cid: str, commit: str, ts: str, body: str) -> dict:
    rec = {}
    for line in body.splitlines():
        if line.startswith(MARK):
            try:
                rec = json.loads(line[len(MARK):])
            except ValueError:
                rec = {}
    meta = rec.get("meta") if isinstance(rec.get("meta"), dict) else {}
    return {"id": cid, "commit": commit, "time": _iso(int(ts or 0)), "kind": str(rec.get("kind", "")),
            "label": str(rec.get("label", "")), "meta": meta}


def _all(repo: Path, pattern: str = REF_PREFIX) -> list[dict]:
    out = git(repo, "for-each-ref", "--format=%(refname)%00%(objectname)%00%(committerdate:unix)%00%(contents)%00",
              pattern)
    f = out.split("\0")
    items = []
    for i in range(0, len(f) - 3, 4):
        cid = f[i].strip("\n").removeprefix(REF_PREFIX)
        if ID_RE.match(cid):
            items.append(_parse(cid, f[i + 1], f[i + 2], f[i + 3]))
    items.sort(key=lambda c: c["id"], reverse=True)
    return items


def checkpoints(repo: Path, limit: int | None = 200) -> list[dict]:
    """Newest first."""
    items = _all(_require(repo))
    return items if limit is None else items[:max(0, limit)]


def get(repo: Path, cid: str) -> dict:
    repo = _require(repo)
    if not ID_RE.match(str(cid)):
        raise HistoryError(f"There is no checkpoint {cid}.")
    items = _all(repo, REF_PREFIX + str(cid))
    if not items:
        raise HistoryError(f"There is no checkpoint {cid}.")
    return items[0]


def _resolve(repo: Path, rev: str) -> str:
    rev = str(rev)
    if ID_RE.match(rev):
        sha = git(repo, "rev-parse", "-q", "--verify", f"{REF_PREFIX}{rev}^{{commit}}", check=False)
        if sha:
            return sha
    sha = git(repo, "rev-parse", "-q", "--verify", "--end-of-options", f"{rev}^{{commit}}", check=False) if rev else ""
    if not sha:
        raise HistoryError(f"{rev!r} is neither a checkpoint nor a commit of this repository.")
    return sha


def resolve(repo: Path, rev: str) -> str:
    """The full commit sha of a checkpoint id, or of anything git takes as a commit. A checkpoint id wins."""
    return _resolve(_require(repo), rev)


def prune(repo: Path, keep_days: int = 30, keep_min: int = 100) -> int:
    """Delete checkpoints older than keep_days, always keeping the newest keep_min. Objects are left to gc."""
    repo = _require(repo)
    with LOCK:
        items = _all(repo)
        cutoff = (datetime.now(timezone.utc) - timedelta(days=keep_days)).strftime("%Y-%m-%dT%H:%M:%SZ")
        # `<=`: times are whole seconds, so keep_days=0 means everything up to now.
        old = [c for c in items[max(0, keep_min):] if c["time"] <= cutoff]
        if old:
            # Deleting with the old value: a ref that moved meanwhile is not removed.
            cmds = "".join(f"delete {REF_PREFIX}{c['id']} {c['commit']}\n" for c in old)
            git(repo, "update-ref", "--stdin", input=cmds.encode())
        return len(old)


# ---------------------------------------------------------------------------
# Looking
# ---------------------------------------------------------------------------

def _norm_prefixes(prefixes) -> tuple[str, ...]:
    out = []
    for p in prefixes or ():
        p = str(p).replace("\\", "/").strip("/")
        while p.startswith("./"):
            p = p[2:]
        if p and p != ".":
            out.append(p)
    return tuple(out)


def _under(path: str, prefixes: tuple[str, ...]) -> bool:
    return any(path == p or path.startswith(p + "/") for p in prefixes)


def _diff(repo: Path, ta: str, tb: str) -> list[dict]:
    states = {"A": "added", "D": "deleted"}
    names = _z(git(repo, "diff-tree", "-r", "-z", "--no-renames", "--name-status", ta, tb))
    rows = {}
    for i in range(0, len(names) - 1, 2):
        rows[names[i + 1]] = {"path": names[i + 1], "state": states.get(names[i][:1], "modified"),
                              "added": None, "deleted": None, "binary": False}
    for rec in _z(git(repo, "diff-tree", "-r", "-z", "--no-renames", "--no-textconv", "--numstat", ta, tb)):
        added, deleted, path = rec.split("\t", 2)
        if path in rows:
            if added == "-":
                rows[path]["binary"] = True
            else:
                rows[path]["added"], rows[path]["deleted"] = int(added), int(deleted)
    return [rows[p] for p in sorted(rows)]


def changed(repo: Path, a: str, b: str | None = None, *, skip: tuple[str, ...] = ()) -> list[dict]:
    """The files that differ going from a to b (b None: the paper as it is on disk now), sorted by path."""
    repo = _require(repo)
    with LOCK:
        ta = _resolve(repo, a) + "^{tree}"
        tb = _resolve(repo, b) + "^{tree}" if b is not None else _snapshot(repo)[0]
        ta, tb = git(repo, "rev-parse", ta), git(repo, "rev-parse", tb)
        skip = _norm_prefixes(skip)
        return [r for r in _diff(repo, ta, tb) if not _under(r["path"], skip)]


def text_at(repo: Path, rev: str, path: str) -> str | None:
    """The text of path at rev (a Git LFS file's real content), or None when it was not there."""
    repo = _require(repo)
    sha = _resolve(repo, rev)
    path = _norm_path(path)
    spec = f"{sha}:{path}"
    if git(repo, "cat-file", "-t", spec, check=False) != "blob":
        return None
    return _run(repo, "cat-file", "--filters", spec).decode("utf-8", errors="replace")


def status(repo: Path) -> dict:
    """The branch, the last commit, and what differs between it and the paper now. Never raises."""
    res = {"ok": False, "why": None, "branch": None, "head": None, "changed": []}
    a = available(repo)
    if not a["ok"]:
        res["why"] = a["why"]
        return res
    try:
        repo = Path(repo)
        with LOCK:
            head = _head(repo)
            if head:
                res["branch"] = git(repo, "symbolic-ref", "-q", "--short", "HEAD", check=False) or None
                sha, short, ts, subject = git(repo, "log", "-1", "--format=%H%x00%h%x00%ct%x00%s", head).split("\0", 3)
                res["head"] = {"sha": sha, "short": short, "subject": subject, "time": _iso(int(ts))}
                res["changed"] = changed(repo, "HEAD")
            else:
                res["changed"] = _diff(repo, _empty_tree(repo), _snapshot(repo)[0])
        res["ok"] = True
    except SystemExit as e:
        res.update(ok=False, why=str(e.code), branch=None, head=None, changed=[])
    except Exception as e:
        res.update(ok=False, why=f"History is not available: {e}", branch=None, head=None, changed=[])
    return res


# ---------------------------------------------------------------------------
# Turns
# ---------------------------------------------------------------------------

def turns(repo: Path, limit: int | None = 50) -> list[dict]:
    """Assistant turns, newest first: the turn-before and turn-after checkpoints of each."""
    items = list(reversed(_all(_require(repo))))  # oldest first, so the first turn-before of a turn wins
    found: dict[str, dict] = {}
    for c in items:
        t = c["meta"].get("turn")
        if not isinstance(t, str):
            continue
        if c["kind"] == "turn-before" and t not in found:
            found[t] = {"turn": t, "before": c["id"], "after": None, "time": c["time"], "meta": c["meta"]}
    for c in items:
        t = c["meta"].get("turn")
        if c["kind"] == "turn-after" and isinstance(t, str) and t in found and c["id"] > found[t]["before"]:
            found[t]["after"] = c["id"]  # the last one, if a turn somehow ended twice
    out = sorted(found.values(), key=lambda r: r["before"], reverse=True)
    return out if limit is None else out[:max(0, limit)]


# ---------------------------------------------------------------------------
# Taking back
# ---------------------------------------------------------------------------

def _norm_path(p) -> str:
    s = str(p).replace("\\", "/")
    while s.startswith("./"):
        s = s[2:]
    s = s.rstrip("/")
    if not s or s.startswith("/") or re.match(r"^[A-Za-z]:", s) or ".." in s.split("/") or s == ".":
        raise HistoryError(f"{p!r} is not a path inside the paper.")
    return s


def _entries(repo: Path, tree: str) -> dict[str, tuple[str, str]]:
    """path -> (mode, blob id) of every file in a tree."""
    out = {}
    for rec in _z(git(repo, "ls-tree", "-r", "-z", "--full-tree", tree)):
        head, path = rec.split("\t", 1)
        mode, _type, sha = head.split()
        out[path] = (mode, sha)
    return out


ON_DISK_ONLY = ("?", "?")  # on disk, but not in a snapshot (ignored or large): identical to nothing


def _now_state(repo: Path, now: dict, path: str):
    if path in now:
        return now[path]
    return ON_DISK_ONLY if os.path.lexists(repo / path) else None


def _write(repo: Path, commit: str, paths: list[str], deleted: list[str]) -> None:
    """Make `paths` their content at commit (LFS content smudged) and delete `deleted`."""
    if paths:
        env = {**_penv(repo), "GIT_LITERAL_PATHSPECS": "1"}
        git(repo, *PRIVATE_CONFIG, "restore", f"--source={commit}", "--worktree",
            "--pathspec-from-file=-", "--pathspec-file-nul", env=env, input="\0".join(paths).encode() + b"\0")
    top = repo.resolve()
    for rel in deleted:
        f = repo / rel
        if os.path.isdir(f) and not os.path.islink(f):
            continue  # never a folder: a file path that is now a folder is the author's
        try:
            os.unlink(f)
        except FileNotFoundError:
            pass
        d = f.parent.resolve()
        while d != top and top in d.parents:
            try:
                d.rmdir()  # only an empty folder; stops at the first that is not
            except OSError:
                break
            d = d.parent


def undo(repo: Path, before: str, after: str, *, paths: list[str] | None = None, protect: tuple[str, ...] = (),
         dry_run: bool = False) -> dict:
    """Take back what changed from `before` to `after`, leaving alone the files the author changed since."""
    repo = _require(repo)
    protect = _norm_prefixes(protect)
    want = None if paths is None else {_norm_path(p) for p in paths}
    with LOCK:
        cb, ca = _resolve(repo, before), _resolve(repo, after)
        tb, ta = git(repo, "rev-parse", cb + "^{tree}"), git(repo, "rev-parse", ca + "^{tree}")
        now = _entries(repo, _snapshot(repo)[0])
        at_b, at_a = _entries(repo, tb), _entries(repo, ta)
        res = {"reverted": [], "already": [], "conflicts": [], "protected": [], "checkpoint": None}
        for r in _diff(repo, tb, ta):
            p = r["path"]
            if want is not None and p not in want:
                continue
            if _under(p, protect):
                res["protected"].append(p)
                continue
            cur = _now_state(repo, now, p)
            if cur == at_a.get(p):
                res["reverted"].append(p)
            elif cur == at_b.get(p):
                res["already"].append(p)
            else:
                res["conflicts"].append(p)
        for k in ("reverted", "already", "conflicts", "protected"):
            res[k].sort()
        if dry_run or not res["reverted"]:
            return res
        res["checkpoint"] = checkpoint(repo, kind="before-undo", meta={"before": before, "after": after})["id"]
        _write(repo, cb, [p for p in res["reverted"] if p in at_b], [p for p in res["reverted"] if p not in at_b])
        return res


def restore(repo: Path, rev: str, *, paths: list[str] | None = None, protect: tuple[str, ...] = (),
            dry_run: bool = False) -> dict:
    """Make files on disk identical to their state at rev, whatever happened since."""
    repo = _require(repo)
    protect = _norm_prefixes(protect)
    want = None if paths is None else sorted({_norm_path(p) for p in paths})
    with LOCK:
        c = _resolve(repo, rev)
        t = git(repo, "rev-parse", c + "^{tree}")
        now_tree = _snapshot(repo)[0]
        now, at = _entries(repo, now_tree), _entries(repo, t)
        res = {"restored": [], "deleted": [], "protected": [], "checkpoint": None}
        if want is None:
            # Only what a snapshot sees: an ignored or large file on disk is never deleted here.
            todo = [r["path"] for r in _diff(repo, t, now_tree)]
        else:
            todo = want
            for p in want:  # every given path is checked before anything is written
                if _under(p, protect):
                    continue
                if p not in at and os.path.isdir(repo / p) and not os.path.islink(repo / p):
                    raise HistoryError(f"{p} is a folder; give the files in it.")
                if p not in at and not os.path.lexists(repo / p):
                    raise HistoryError(f"{p} was not there at {rev} and is not there now.")
        for p in todo:
            if _under(p, protect):
                res["protected"].append(p)
            elif p in at:
                if _now_state(repo, now, p) != at[p]:
                    res["restored"].append(p)
            elif os.path.lexists(repo / p):
                res["deleted"].append(p)
        for k in ("restored", "deleted", "protected"):
            res[k].sort()
        if dry_run or not (res["restored"] or res["deleted"]):
            return res
        res["checkpoint"] = checkpoint(repo, kind="before-restore", meta={"rev": rev})["id"]
        _write(repo, c, res["restored"], res["deleted"])
        return res


# ---------------------------------------------------------------------------
# Command line
# ---------------------------------------------------------------------------

def _reviews_prefix(repo: Path) -> tuple[str, ...]:
    """The reviews folder relative to the paper, which undo and restore never roll back."""
    try:
        from . import config as kitconfig
        from . import sends as S
        rd = S.reviews_path(kitconfig.load(repo, strict=False), repo)
        try:
            return (rd.relative_to(repo.resolve()).as_posix(),)
        except ValueError:
            return ()  # kept outside the paper: nothing in the paper to protect
    except Exception:
        return ("reviews",)


def _print_json(obj) -> None:
    print(json.dumps(obj, indent=2, ensure_ascii=False))


def _print_files(rows: list[dict]) -> None:
    mark = {"added": "A", "deleted": "D", "modified": "M"}
    for r in rows:
        n = "binary" if r["binary"] else f"+{r['added']} -{r['deleted']}"
        print(f"  {mark[r['state']]} {r['path']}  ({n})")


def _say(head: str, files: list[str]) -> None:
    if files:
        print(head)
        for f in files:
            print(f"  {f}")


def main(argv: list[str] | None = None, prog: str | None = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    ap = argparse.ArgumentParser(prog=prog, description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("status", help="the branch, the last commit, and what changed since")
    p.add_argument("--json", action="store_true")
    p = sub.add_parser("list", help="checkpoints, newest first")
    p.add_argument("-n", type=int, default=200); p.add_argument("--json", action="store_true")
    p = sub.add_parser("turns", help="assistant turns, newest first")
    p.add_argument("-n", type=int, default=50); p.add_argument("--json", action="store_true")
    p = sub.add_parser("checkpoint", help="record the paper as it is now")
    p.add_argument("--label", default=""); p.add_argument("--json", action="store_true")
    p = sub.add_parser("changed", help="files that differ from A to B (or to the paper now)")
    p.add_argument("a"); p.add_argument("b", nargs="?"); p.add_argument("--json", action="store_true")
    p = sub.add_parser("show", help="a file's text at a checkpoint or commit")
    p.add_argument("rev"); p.add_argument("path")
    p = sub.add_parser("undo", help="take back a turn, or what changed from BEFORE to AFTER")
    p.add_argument("--turn"); p.add_argument("revs", nargs="*", metavar="BEFORE AFTER")
    p.add_argument("--dry-run", action="store_true"); p.add_argument("--json", action="store_true")
    p = sub.add_parser("restore", help="make files what they were at REV")
    p.add_argument("rev"); p.add_argument("--dry-run", action="store_true")
    p.add_argument("--json", action="store_true")
    p = sub.add_parser("save", help="save a version: commit what changed (or the files after --)")
    p.add_argument("-m", "--message", required=True); p.add_argument("--name", help="name it, as tag version/NAME")
    p.add_argument("--json", action="store_true")
    p = sub.add_parser("versions", help="the timeline: versions, assistant turns, restores and sends")
    p.add_argument("path", nargs="?"); p.add_argument("--limit", type=int, default=100)
    p.add_argument("--json", action="store_true")
    p = sub.add_parser("remote", help="the remote, and the versions not pushed to it")
    p.add_argument("--fetch", action="store_true"); p.add_argument("--json", action="store_true")
    sub.add_parser("push", help="push the versions to the remote")
    p = sub.add_parser("name", help="name a version (tag version/NAME)")
    p.add_argument("rev"); p.add_argument("name")
    p = sub.add_parser("get-latest", help="get the versions coauthors saved, and say how it went")
    p.add_argument("--json", action="store_true")
    p = sub.add_parser("diff", help="the changes from A to B (or to the paper now), as text")
    p.add_argument("a"); p.add_argument("b", nargs="?")
    p.add_argument("--lines", action="store_true", help="line by line, not word by word")
    p = sub.add_parser("comment", help="the changes recorded for a comment, and whether each still stands")
    from .ledger import UNTRUSTED_FLAG
    p.add_argument("--include-untrusted", **UNTRUSTED_FLAG)
    p.add_argument("id"); p.add_argument("--json", action="store_true")

    # Paths come after `--`, so that they can never be taken for revisions.
    paths: list[str] = []
    if "--" in argv:
        i = argv.index("--")
        a = ap.parse_args(argv[:i])
        if a.cmd in ("undo", "restore", "save", "diff"):
            paths = argv[i + 1:]
        else:
            a = ap.parse_args(argv)
    else:
        a = ap.parse_args(argv)

    repo = Path.cwd()
    if a.cmd == "status":
        s = status(repo)
        if a.json:
            _print_json(s)
            return 0 if s["ok"] else 1
        if not s["ok"]:
            print(s["why"], file=sys.stderr)
            return 1
        h = s["head"]
        print(f"On {s['branch'] or ('a detached HEAD' if h else 'a repository with no commit yet')}"
              + (f", last commit {h['short']} {h['subject']} ({h['time']})" if h else ""))
        if s["changed"]:
            print(f"{len(s['changed'])} file(s) differ from the last commit:")
            _print_files(s["changed"])
        else:
            print("Nothing differs from the last commit.")
    elif a.cmd == "list":
        items = checkpoints(repo, limit=a.n)
        if a.json:
            _print_json(items)
        for c in [] if a.json else items:
            print(f"{c['id']}  {c['time']}  {c['kind']}" + (f"  {c['label']}" if c["label"] else ""))
        if not a.json and not items:
            print("No checkpoints yet.")
    elif a.cmd == "turns":
        items = turns(repo, limit=a.n)
        if a.json:
            _print_json(items)
        for t in [] if a.json else items:
            print(f"{t['turn']}  {t['time']}  {t['before']} -> {t['after'] or '(not finished)'}")
        if not a.json and not items:
            print("No turns yet.")
    elif a.cmd == "checkpoint":
        c = checkpoint(repo, kind="manual", label=a.label)
        if a.json:
            _print_json(c)
        else:
            print(f"Checkpoint {c['id']}" + (f": {c['label']}" if c["label"] else ""))
            _say("Left out as too large (and not in Git LFS):", c["skipped"])
    elif a.cmd == "changed":
        rows = changed(repo, a.a, a.b)
        if a.json:
            _print_json(rows)
        elif rows:
            _print_files(rows)
        else:
            print("No files differ.")
    elif a.cmd == "show":
        text = text_at(repo, a.rev, a.path)
        if text is None:
            raise HistoryError(f"{a.path} was not there at {a.rev}.")
        sys.stdout.write(text)
    elif a.cmd == "undo":
        if a.turn and a.revs:
            ap.error("give either --turn or BEFORE AFTER, not both")
        if a.revs and len(a.revs) != 2:
            ap.error("give two revisions, BEFORE and AFTER (paths go after --)")
        turn = None
        if a.revs:
            before, after = a.revs
        else:
            done = [t for t in turns(repo, limit=None) if t["after"] and (a.turn is None or t["turn"] == a.turn)]
            if not done:
                raise HistoryError(f"There is no finished turn {a.turn}." if a.turn
                                   else "There is no finished turn to undo.")
            before, after, turn = done[0]["before"], done[0]["after"], done[0]["turn"]
        r = undo(repo, before, after, paths=paths or None, protect=_reviews_prefix(repo), dry_run=a.dry_run)
        if turn and not a.dry_run and r["reverted"]:
            # as the app does: what the turn recorded for a comment goes with the files that went back,
            # whether the turn was named (--turn) or is the last one
            rd = _reviews_dir(repo)
            if rd is not None and rd.is_dir():
                from . import changes
                try:
                    r["forgotten"] = changes.forget(rd, turn=turn, files=r["reverted"])
                except Exception as e:  # noqa: BLE001  (the files are back; a ledger that cannot be read must not undo that)
                    print(f"note: the files are back, but the review ledger could not be read to drop what the turn "
                          f"recorded for a comment: {e}", file=sys.stderr)
        if a.json:
            _print_json(r)
        else:
            verb = "Would put back" if a.dry_run else "Put back"
            _say(f"{verb} as they were before:", r["reverted"])
            _say("Already as they were before:", r["already"])
            _say("Left alone, because they were changed since:", r["conflicts"])
            _say("Left alone, in the reviews folder:", r["protected"])
            if not (r["reverted"] or r["already"] or r["conflicts"] or r["protected"]):
                print("Nothing to take back.")
            if r.get("forgotten"):
                print(f"Dropped {r['forgotten']} change(s) the turn had recorded for a comment.")
            if r["checkpoint"]:
                print(f"To take this back: {ap.prog} restore {r['checkpoint']}")
    elif a.cmd == "restore":
        r = restore(repo, a.rev, paths=paths or None, protect=_reviews_prefix(repo), dry_run=a.dry_run)
        if a.json:
            _print_json(r)
        else:
            pre = "Would " if a.dry_run else ""
            _say(f"{pre}{'put back' if pre else 'Put back'} as at {a.rev}:", r["restored"])
            _say(f"{pre}{'delete' if pre else 'Deleted'} (not there at {a.rev}):", r["deleted"])
            _say("Left alone, in the reviews folder:", r["protected"])
            if not (r["restored"] or r["deleted"]):
                print(f"Nothing to do: the files are as at {a.rev}.")
            if r["checkpoint"]:
                print(f"To take this back: {ap.prog} restore {r['checkpoint']}")
    elif a.cmd == "get-latest":
        return _get_latest_cli(a, repo)
    else:
        return _versions_cli(a, repo, paths)
    return 0


def _get_latest_cli(a, repo: Path) -> int:
    """`scriptorium history get-latest`: what `sync.pull` did, in a sentence. 1 when it could not finish."""
    from . import sync
    r = sync.pull(repo, _reviews_dir(repo) or repo / "reviews")
    if a.json:
        _print_json(r)
    elif r["state"] == "current":
        print("You already have the latest versions.")
    elif r["state"] == "merged":
        n = r["versions"]
        print(f"Got {n} version{'s' if n != 1 else ''} from your coauthors, changing {len(r['files'])} file(s).")
        _say("Changed:", r["files"])
    elif r["state"] == "needs_version":
        print("Save a version of your changes to these files first, then get the latest:")
        _say("", r["files"])
    else:
        print(f"You and a coauthor both changed {len(r['files'])} file(s). Open the paper in Scriptorium to settle "
              "each one (History ▸ Get the Latest):")
        _say("", [f["path"] for f in r["files"]])
    return 0 if r["state"] in ("current", "merged") else 1


def _reviews_dir(repo: Path) -> Path | None:
    """The reviews folder, found as the app finds it (None when the settings cannot be read)."""
    try:
        from . import config as kitconfig
        from . import sends as S
        cfg = kitconfig.load(repo, strict=False)
        return S.reviews_path(cfg, Path(cfg.get("repo") or repo))
    except Exception:
        return None


def _versions_cli(a, repo: Path, paths: list[str]) -> int:
    """The subcommands of versions.py: save, versions, remote, push, name, diff, comment."""
    from . import versions as V
    if a.cmd == "save":
        r = V.save(repo, a.message, paths or None, name=a.name)
        if a.json:
            _print_json(r)
        else:
            print(f"Saved {r['short']} on {r['branch']}: {r['subject']}" + (f" (named {r['tag']})" if r["tag"] else ""))
            for f in r["files"]:
                print(f"  {f}")
    elif a.cmd == "versions":
        items = V.timeline(repo, a.limit, path=a.path, reviews_dir=_reviews_dir(repo), skip=_reviews_prefix(repo))
        if a.json:
            _print_json(items)
            return 0
        for e in items:
            if e["kind"] == "version":
                extra = "" if e["pushed"] is None else ("" if e["pushed"] else "  (not pushed)")
                tags = f"  [{', '.join(e['tags'])}]" if e["tags"] else ""
                print(f"{e['time']}  version {e['short']}  {e['title']}  ({e['author']}){tags}{extra}")
            elif e["kind"] == "turn":
                print(f"{e['time']}  turn    {e['rev']}  {e['title']}  ({e['assistant'] or 'assistant'}"
                      + (f", for {e['comment']}" if e["comment"] else "") + ")")
            elif e["kind"] == "restore":
                print(f"{e['time']}  saved   {e['rev']}  {e['title']}")
            else:
                print(f"{e['time']}  send    {e['id']}  {e['title']}")
            if e["files"] and e["kind"] in ("version", "turn"):
                print("    " + ", ".join(e["files"][:6]) + (f" and {len(e['files']) - 6} more" if len(e["files"]) > 6 else ""))
        if not items:
            print("Nothing in the history yet.")
    elif a.cmd == "remote":
        r = V.remote(repo, fetch=a.fetch)
        if a.json:
            _print_json(r)
            return 0 if r["ok"] else 1
        if not r["ok"]:
            print(r["why"], file=sys.stderr)
            return 1
        if r["fetch_error"]:
            print(f"Could not ask the remote: {r['fetch_error']}", file=sys.stderr)
        if not r["remote"]:
            print("No remote: the versions are only on this computer.")
        else:
            print(f"Remote {r['remote']}: {r['url'] or '(no address)'}")
            if r["upstream"]:
                print(f"{r['branch']} is pushed to {r['upstream']}: {r['ahead']} version(s) not pushed, "
                      f"{r['behind']} on the remote not here")
            else:
                print(f"{r['branch'] or 'This branch'} has not been pushed yet.")
        for c in r["unpushed"]:
            print(f"  not pushed: {c['short']}  {c['time']}  {c['subject']}")
    elif a.cmd == "push":
        r = V.push(repo)
        print(f"Pushed {r['branch']} to {r['upstream'] or r['remote']}.")
    elif a.cmd == "name":
        r = V.name(repo, a.rev, a.name)
        print(f"Named {r['sha'][:10]} {r['tag']}")
    elif a.cmd == "diff":
        sys.stdout.write(V.diff(repo, a.a, a.b, paths=paths or None, word=not a.lines,
                                skip=() if paths else _reviews_prefix(repo)))
    elif a.cmd == "comment":
        return _comment_cli(repo, a.id, a.json, a.include_untrusted)
    return 0


def _comment_cli(repo: Path, cid: str, as_json: bool, include_untrusted: bool = False) -> int:
    from . import changes
    from . import ledger as L
    include = L.check_untrusted_flag(include_untrusted)
    rd = _reviews_dir(repo)
    if rd is None or not rd.is_dir():
        raise HistoryError("This paper has no review ledger yet.")
    _, _, c = L.locate_id(rd, cid)
    entry = changes.states(rd).get(c["id"]) or {"state": None, "by": [], "records": []}
    records = entry["records"]
    issue = c.get("issue")
    if isinstance(issue, dict) and issue.get("trusted") is not True and not include:
        # the words taken out and put in may come from an issue written by someone who is not a coauthor
        records = [{**r, "old": "", "new": "", "withheld": L.untrusted_line(c)} for r in records]
    if as_json:
        _print_json({"id": c["id"], "state": entry["state"], "by": entry["by"], "changes": records})
        return 0
    if not records:
        print(f"No change is recorded for {c['id']}.")
        return 0
    print(f"{c['id']}: {entry['state']}" + (f" (replaced by {', '.join(entry['by'])})" if entry["by"] else ""))
    for r in records:
        where = f"{r['file']}:{r['line']}" if r.get("line") else r["file"]
        print(f"  {where}  {r['state']}  ({r.get('by') or ''}, {r.get('at') or ''})")
        if r.get("withheld"):
            print(f"    {r['withheld']}")
        if r.get("old"):
            print(f"    taken out: {' '.join(r['old'].split())[:200]}")
        if r.get("new"):
            print(f"    put in:    {' '.join(r['new'].split())[:200]}")
        if r.get("replaced_by"):
            print(f"    replaced by the change for {r['replaced_by']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

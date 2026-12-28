"""`scriptorium.versions`: saving a version (a commit on the author's branch), the
timeline, the remote and pushing, compare targets, diffs for assistants, and the
command line, server and doctor around them.

Written blind, from the contract alone. Every repository, remote and clone lives
under tmp_path; remotes are bare repositories there; nothing reaches the network.
Git's global and system configuration are shut out (HOME and XDG_CONFIG_HOME point
at an empty folder), and each test repository sets its own identity.

Ambiguities in the contract that these tests deliberately leave unpinned:
- which checkpoint (before or after) times a "turn" entry: turns here are planted
  with both checkpoints in the same second, so either reading gives the same time;
- the order of entries with equal `time`: no ordering assertion involves a tie;
- `fetched` after a failed fetch; `unpushed` when there is no remote at all;
- a slug whose 60-character cut lands on "-" (strip-then-cut vs cut-then-strip);
- the order inside a version entry's `tags` (compared sorted);
- which label survives when two coauthors share the same newest send (only the
  "no duplicate rev+kind" rule is checked);
- whether a turn that changed only skipped (reviews) files is "a turn that changed
  nothing" in the timeline (not tested there; in `targets` `skip` has no other use,
  so it is tested there);
- human (non-JSON) CLI layout: only the facts the contract names are looked for;
- after a failed save the index *entries* must be as before (`ls-files -s`); the
  index file's raw bytes may legitimately differ after add-then-unstage;
- the 60 s commit timeout is not tested (it would need a minute-long hook or a
  guessed constant name);
- "credentials never echoed" for push is only checked for `remote()`'s URL: pushing
  to a URL with credentials would mean contacting a server.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import time
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from scriptorium import changes, history, sends
from scriptorium._fs import unlink_or_rmtree
from scriptorium.history import HistoryError

pytestmark = pytest.mark.skipif(not shutil.which("git"), reason="needs git")

TIME_RE = re.compile(r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$")
SAFE: dict[str, Path] = {}
NAME, EMAIL = "Lead Author", "lead@example.org"


def versions():
    """Imported late, so that a missing module fails each test rather than the collection."""
    from scriptorium import versions as v
    return v


# ---------------------------------------------------------------------------
# Hermetic git, and never the worktree
# ---------------------------------------------------------------------------

@pytest.fixture(autouse=True)
def hermetic(tmp_path, monkeypatch):
    home = tmp_path / "home"
    (home / ".config").mkdir(parents=True)
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("XDG_CONFIG_HOME", str(home / ".config"))
    monkeypatch.setenv("GIT_CONFIG_NOSYSTEM", "1")
    monkeypatch.setenv("GIT_TERMINAL_PROMPT", "0")
    for k in ("GIT_CONFIG_GLOBAL", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_AUTHOR_NAME",
              "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL", "GIT_AUTHOR_DATE",
              "GIT_COMMITTER_DATE", "SCRIPTORIUM_REVIEWS_DIR", "MK_REVIEWS_DIR", "EMAIL"):
        monkeypatch.delenv(k, raising=False)
    # A command that acts on the current folder acts on a scratch folder, never the worktree.
    monkeypatch.chdir(tmp_path)
    SAFE["root"] = tmp_path.resolve()
    yield
    SAFE.pop("root", None)


def _inside(path) -> None:
    p = Path(path).resolve()
    root = SAFE.get("root")
    assert root is not None and (p == root or root in p.parents), f"refusing to run git outside tmp_path: {p}"


def g(repo, *args, env=None, check=True, input=None, raw=False) -> str:
    _inside(repo)
    r = subprocess.run(["git", *args], cwd=repo, capture_output=True, input=input,
                       env={**os.environ, **(env or {})}, stdin=None if input is not None else subprocess.DEVNULL)
    if r.returncode and check:
        raise AssertionError(f"(test setup) git {args} failed: {r.stderr.decode(errors='replace')}")
    out = r.stdout.decode("utf-8", "replace") if not r.returncode else ""
    return out if raw else out.rstrip("\n")


def when(day: int, hour: int = 10, month: int = 1) -> str:
    return f"2026-{month:02d}-{day:02d}T{hour:02d}:00:00+0000"


def iso(day: int, hour: int = 10, month: int = 1) -> str:
    return f"2026-{month:02d}-{day:02d}T{hour:02d}:00:00Z"


def dated(stamp: str) -> dict:
    return {"GIT_AUTHOR_DATE": stamp, "GIT_COMMITTER_DATE": stamp}


def write(repo, rel, content="x\n") -> None:
    f = Path(repo) / rel
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_bytes(content if isinstance(content, bytes) else content.encode())


def configure(repo) -> None:
    for k, v in (("user.name", NAME), ("user.email", EMAIL), ("commit.gpgsign", "false"),
                 ("tag.gpgsign", "false"), ("core.hooksPath", str(Path(repo) / ".git" / "hooks"))):
        g(repo, "config", k, v)


def init(path: Path) -> Path:
    path.mkdir(parents=True, exist_ok=True)
    g(path, "init", "-q", "-b", "main")
    configure(path)
    return path


def commit_all(repo, msg, stamp=None) -> str:
    g(repo, "add", "-A")
    g(repo, "commit", "-q", "--no-verify", "-m", msg, env=dated(stamp) if stamp else None)
    return g(repo, "rev-parse", "HEAD")


TOML = 'root = "manuscript.qmd"\nreviews_dir = "{reviews}"\n'


def make_paper(tmp_path, name="paper", reviews="reviews", commit=True) -> Path:
    repo = init(tmp_path / name)
    write(repo, "scriptorium.toml", TOML.format(reviews=reviews))
    write(repo, "manuscript.qmd", "---\ntitle: T\n---\n\nThe text.\n")
    write(repo, "a.txt", "alpha beta\n")
    write(repo, "b.txt", "bravo\n")
    write(repo, "c.txt", "charlie\n")
    write(repo, ".gitignore", "ignored/\n*.log\n")
    if commit:
        commit_all(repo, "first", when(1))
    return repo


@pytest.fixture
def paper(tmp_path) -> Path:
    return make_paper(tmp_path)


def head(repo) -> str:
    return g(repo, "rev-parse", "-q", "--verify", "HEAD", check=False)


def staged(repo) -> str:
    return g(repo, "ls-files", "-s", "-z", raw=True)


def staged_entry(repo, path) -> str:
    return g(repo, "ls-files", "-s", "-z", "--", f":(literal){path}", raw=True)


def refs(repo) -> dict[str, str]:
    out = {}
    for ln in g(repo, "for-each-ref", "--format=%(refname) %(objectname)").splitlines():
        r, sha = ln.rsplit(" ", 1)
        out[r] = sha
    return out


def index_hash(repo) -> str | None:
    idx = Path(g(repo, "rev-parse", "--git-path", "index"))
    idx = idx if idx.is_absolute() else Path(repo) / idx
    return hashlib.sha256(idx.read_bytes()).hexdigest() if idx.exists() else None


def disk(repo) -> dict[str, bytes]:
    files = {}
    for root, ds, fs in os.walk(repo):
        if ".git" in ds:
            ds.remove(".git")
        for f in fs:
            p = Path(root) / f
            files[p.relative_to(repo).as_posix()] = p.read_bytes()
    return files


def state(repo, raw_index=False) -> dict:
    s = {"head": head(repo), "symref": g(repo, "symbolic-ref", "-q", "HEAD", check=False),
         "staged": staged(repo), "stash": g(repo, "stash", "list"), "refs": refs(repo), "disk": disk(repo)}
    if raw_index:
        s["index"] = index_hash(repo)
    return s


def tree_files(repo, rev) -> set[str]:
    return {p for p in g(repo, "ls-tree", "-r", "-z", "--name-only", rev, raw=True).split("\0") if p}


def blob(repo, spec) -> bytes:
    _inside(repo)
    return subprocess.run(["git", "cat-file", "blob", spec], cwd=repo, check=True, capture_output=True).stdout


def tree_with(repo, changes_: dict, base="HEAD") -> str:
    """A tree: base's, with each path set to bytes (or removed for None). Built in a scratch index."""
    idx = Path(repo).parent / f"scratch-index-{uuid.uuid4().hex}"
    env = {"GIT_INDEX_FILE": str(idx)}
    if base and g(repo, "rev-parse", "-q", "--verify", f"{base}^{{tree}}", check=False):
        g(repo, "read-tree", base, env=env)
    else:
        g(repo, "read-tree", "--empty", env=env)
    for p, c in changes_.items():
        if c is None:
            g(repo, "update-index", "--force-remove", "--", p, env=env)
        else:
            sha = g(repo, "hash-object", "-w", "--stdin", input=c if isinstance(c, bytes) else c.encode())
            g(repo, "update-index", "--add", "--cacheinfo", f"100644,{sha},{p}", env=env)
    tree = g(repo, "write-tree", env=env)
    idx.unlink(missing_ok=True)
    return tree


def plant(repo, at: datetime, kind: str, *, tree: str | None = None, label="", meta=None, n=0) -> str:
    """A checkpoint written as history.py writes them, at a chosen time and with a chosen tree."""
    cid = f"{at:%Y%m%dT%H%M%S}-{n:06x}"
    msg = (label or kind) + "\n\nscriptorium: " + json.dumps(
        {"id": cid, "kind": kind, "label": label, "meta": meta or {}}, separators=(",", ":"))
    tree = tree or g(repo, "rev-parse", "HEAD^{tree}")
    parent = head(repo)
    stamp = at.strftime("%Y-%m-%dT%H:%M:%S+0000")
    env = {"GIT_AUTHOR_NAME": "Scriptorium", "GIT_AUTHOR_EMAIL": "scriptorium@localhost",
           "GIT_COMMITTER_NAME": "Scriptorium", "GIT_COMMITTER_EMAIL": "scriptorium@localhost", **dated(stamp)}
    c = g(repo, "commit-tree", tree, *(["-p", parent] if parent else []), "-m", msg, env=env)
    g(repo, "update-ref", history.REF_PREFIX + cid, c)
    return cid


def plant_turn(repo, at: datetime, tid: str, after: dict, *, label="", meta=None, base="HEAD") -> tuple[str, str]:
    """A finished turn: before = base's tree, after = base's tree with `after` applied, both in the same second."""
    m = {"turn": tid, **(meta or {})}
    tb = tree_with(repo, {}, base=base)
    ta = tree_with(repo, after, base=base)
    b = plant(repo, at, "turn-before", tree=tb, label=label, meta=m, n=0)
    a = plant(repo, at, "turn-after", tree=ta, label=label, meta=m, n=1)
    return b, a


def utc(day, hour=10, month=1) -> datetime:
    return datetime(2026, month, day, hour, 0, 0, tzinfo=timezone.utc)


def bare(tmp_path, name="remote.git") -> Path:
    p = tmp_path / name
    p.mkdir()
    g(p, "init", "-q", "--bare", "-b", "main")
    return p


def clone(tmp_path, src: Path, name="other") -> Path:
    dest = tmp_path / name
    g(tmp_path, "clone", "-q", str(src), str(dest))
    configure(dest)
    return dest


def with_upstream(tmp_path, repo, name="remote.git") -> Path:
    b = bare(tmp_path, name)
    g(repo, "remote", "add", "origin", str(b))
    g(repo, "push", "-q", "-u", "origin", "main")
    return b


def hook(repo, name: str, body: str) -> None:
    f = Path(repo) / ".git" / "hooks" / name
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_text("#!/bin/sh\n" + body + "\n", newline="\n")
    f.chmod(f.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)


def msg_of(e) -> str:
    return str(e.value.code if hasattr(e.value, "code") else e.value)


def raises(fn, *args, **kw) -> str:
    with pytest.raises(HistoryError) as e:
        fn(*args, **kw)
    return msg_of(e)


def add_send(repo, reviews: Path, sid: str, commit: str, to: list[str], date: str, tag_stamp: str | None = None):
    reg = sends.load_registry(reviews)
    reg["sends"].append({
        "id": sid, "tag": f"sent/{sid}" if tag_stamp else None, "date": date, "commit": commit,
        "short": commit[:7], "dirty": False, "to": to, "names": {}, "note": "", "dir": f"sent/{sid}",
        "pdf": "paper.pdf", "documents": {}, "formats": ["pdf"], "diffs": {}, "sha256": {}, "tool": "test"})
    sends.save_registry(reviews, reg)
    if tag_stamp:
        g(repo, "tag", "-a", f"sent/{sid}", "-m", f"Sent to {', '.join(to)}", commit,
          env={"GIT_COMMITTER_DATE": tag_stamp})


# ===========================================================================
# save: what goes into the commit
# ===========================================================================

def test_save_with_no_paths_commits_modified_deleted_and_untracked_files(paper):
    old = head(paper)
    write(paper, "a.txt", "alpha gamma\n")
    (paper / "b.txt").unlink()
    write(paper, "new dir/d.txt", "delta\n")
    write(paper, "ignored/x.txt", "never\n")
    write(paper, "run.log", "never either\n")
    expected = tree_with(paper, {"a.txt": "alpha gamma\n", "b.txt": None, "new dir/d.txt": "delta\n"})
    before_disk = disk(paper)

    r = versions().save(paper, "  Tighten the intro  \n")

    new = head(paper)
    assert g(paper, "rev-parse", "HEAD^") == old, "exactly one commit on top of the old HEAD"
    assert g(paper, "rev-parse", "HEAD^{tree}") == expected, "HEAD's tree plus the changed files as on disk"
    assert r["sha"] == new and new.startswith(r["short"]) and len(r["short"]) < 40
    assert r["subject"] == "Tighten the intro" == g(paper, "log", "-1", "--format=%s")
    assert g(paper, "log", "-1", "--format=%B").strip() == "Tighten the intro", "the message is stripped"
    assert r["branch"] == "main" and g(paper, "symbolic-ref", "HEAD") == "refs/heads/main"
    assert r["files"] == ["a.txt", "b.txt", "new dir/d.txt"]
    assert r["tag"] is None
    assert TIME_RE.match(r["time"]) and r["time"] == history._iso(int(g(paper, "log", "-1", "--format=%ct")))
    assert disk(paper) == before_disk, "saving never changes a file on disk"
    assert "ignored/x.txt" not in tree_files(paper, "HEAD") and "run.log" not in tree_files(paper, "HEAD")


def test_save_of_chosen_paths_leaves_other_staged_entries_staged_byte_for_byte(paper):
    write(paper, "c.txt", "STAGED c\n")
    g(paper, "add", "c.txt")
    write(paper, "c.txt", "DISK c\n")
    write(paper, "staged-new.txt", "STAGED new\n")
    g(paper, "add", "staged-new.txt")
    write(paper, "a.txt", "alpha gamma\n")
    g(paper, "add", "a.txt")
    write(paper, "a.txt", "alpha delta\n")     # the chosen file's staged content differs from disk
    write(paper, "b.txt", "bravo two\n")       # changed, not chosen, not staged
    others_before = {p: staged_entry(paper, p) for p in ("c.txt", "staged-new.txt", "b.txt", "manuscript.qmd")}
    old_tree = g(paper, "rev-parse", "HEAD^{tree}")

    r = versions().save(paper, "only a", ["a.txt"])

    assert r["files"] == ["a.txt"]
    assert g(paper, "rev-parse", "HEAD^{tree}") == tree_with(paper, {"a.txt": "alpha delta\n"}, base=old_tree), \
        "the commit takes a.txt as on disk and nothing that was merely staged"
    assert blob(paper, "HEAD:c.txt") == b"charlie\n" and "staged-new.txt" not in tree_files(paper, "HEAD")
    for p, entry in others_before.items():
        assert staged_entry(paper, p) == entry, f"{p}'s index entry changed"
    assert blob(paper, ":c.txt") == b"STAGED c\n" and blob(paper, ":staged-new.txt") == b"STAGED new\n"
    assert g(paper, "ls-files", "-s", "--", "a.txt").split()[1] == g(paper, "rev-parse", "HEAD:a.txt"), \
        "the chosen path's index entry equals the new commit"
    assert (paper / "c.txt").read_text() == "DISK c\n" and (paper / "a.txt").read_text() == "alpha delta\n"


def test_save_leaves_a_staged_removal_of_another_file_staged(paper):
    g(paper, "rm", "-q", "--cached", "c.txt")          # staged for deletion, still on disk
    write(paper, "a.txt", "alpha gamma\n")
    versions().save(paper, "only a", ["a.txt"])
    assert "c.txt" in tree_files(paper, "HEAD"), "a removal that was only staged is not committed"
    assert g(paper, "ls-files", "--", "c.txt") == "", "and it stays staged"
    assert (paper / "c.txt").read_text() == "charlie\n"


def test_save_of_an_untracked_and_a_deleted_chosen_path(paper):
    write(paper, "fresh.txt", "fresh\n")
    write(paper, "other-new.txt", "not chosen\n")
    (paper / "b.txt").unlink()
    write(paper, "c.txt", "charlie two\n")
    r = versions().save(paper, "add fresh, drop b", ["fresh.txt", "b.txt"])
    assert r["files"] == ["b.txt", "fresh.txt"]
    files = tree_files(paper, "HEAD")
    assert "fresh.txt" in files and "b.txt" not in files and "other-new.txt" not in files
    assert blob(paper, "HEAD:c.txt") == b"charlie\n", "c.txt was not chosen"
    assert g(paper, "ls-files", "-s", "--", "fresh.txt").split()[1] == g(paper, "rev-parse", "HEAD:fresh.txt")
    assert g(paper, "ls-files", "--", "b.txt") == "", "the deleted chosen path is gone from the index too"
    assert g(paper, "ls-files", "--", "other-new.txt") == "", "an untracked file not chosen stays untracked"


SPECIAL = ["with space.txt", "-n.txt", ":(glob)s.txt", "a[1]*.txt", "résumé.txt", "deep/er/nested.txt"]
if os.name == "nt":
    SPECIAL = ["with space.txt", "-n.txt", "(glob)s.txt", "a[1].txt", "résumé.txt", "deep/er/nested.txt"]


def test_save_takes_awkward_names_literally(paper):
    for p in SPECIAL + ["a1.txt", "a1x.txt", "s.txt"]:
        write(paper, p, f"{p}\n")
    r = versions().save(paper, "awkward names", SPECIAL)
    assert r["files"] == sorted(SPECIAL)
    files = tree_files(paper, "HEAD")
    assert set(SPECIAL) <= files
    assert not {"a1.txt", "a1x.txt", "s.txt"} & files, "a name that looks like a pattern took in other files"


def test_save_includes_the_reviews_folder_and_tracked_ignored_files_but_never_untracked_ignored(paper):
    write(paper, "keep.log", "tracked though ignored\n")
    g(paper, "add", "-f", "keep.log")
    commit_all(paper, "keep the log", when(2))
    write(paper, "keep.log", "changed\n")
    write(paper, "fresh.log", "ignored and untracked\n")
    write(paper, "reviews/2026-01-01_x/comments.json", '{"comments": []}\n')
    r = versions().save(paper, "with the ledger")
    assert "reviews/2026-01-01_x/comments.json" in r["files"], "the ledger is part of the paper"
    assert "keep.log" in r["files"] and blob(paper, "HEAD:keep.log") == b"changed\n"
    assert "fresh.log" not in tree_files(paper, "HEAD")


def test_save_refuses_a_path_that_is_not_among_the_changed_files_and_changes_nothing(paper):
    write(paper, "a.txt", "alpha gamma\n")
    write(paper, "fresh.log", "ignored\n")
    before = state(paper)
    for bad in ("c.txt", "no-such-file.txt", "fresh.log"):
        m = raises(versions().save, paper, "msg", ["a.txt", bad])
        assert bad in m, f"the error names the offending path {bad!r}: {m!r}"
        assert state(paper) == before


def test_save_with_an_empty_selection_or_nothing_changed_is_refused(paper):
    write(paper, "a.txt", "alpha gamma\n")
    before = state(paper)
    m = raises(versions().save, paper, "msg", [])
    assert "Nothing to save" in m
    assert state(paper) == before
    g(paper, "checkout", "-q", "--", "a.txt")
    before = state(paper)
    # A clean paper with paths=None selects nothing: the same refusal (an empty selection).
    m = raises(versions().save, paper, "msg")
    assert "Nothing to save" in m
    assert state(paper) == before


@pytest.mark.parametrize("message", ["", "   ", "\n\t \n"])
def test_save_with_an_empty_message_is_refused(paper, message):
    write(paper, "a.txt", "alpha gamma\n")
    before = state(paper)
    raises(versions().save, paper, message)
    assert state(paper) == before


def test_save_outside_a_repository_is_refused_with_the_reason(tmp_path):
    loose = tmp_path / "loose"
    loose.mkdir()
    write(loose, "a.txt")
    m = raises(versions().save, loose, "msg")
    assert m == history.available(loose)["why"]


def test_save_on_an_unborn_branch_makes_a_root_commit_of_what_a_checkpoint_takes(tmp_path):
    repo = make_paper(tmp_path, commit=False)
    write(repo, "ignored/x.txt", "never\n")
    write(repo, "run.log", "never\n")
    r = versions().save(repo, "First version")
    assert g(repo, "rev-list", "--parents", "-n", "1", "HEAD").split() == [r["sha"]], "a root commit"
    want = {".gitignore", "a.txt", "b.txt", "c.txt", "manuscript.qmd", "scriptorium.toml"}
    assert tree_files(repo, "HEAD") == want
    assert r["files"] == sorted(want) and r["branch"] == "main"
    assert g(repo, "for-each-ref", "--format=%(refname)", "refs/heads") == "refs/heads/main"


def test_save_of_some_paths_on_an_unborn_branch(tmp_path):
    repo = make_paper(tmp_path, commit=False)
    r = versions().save(repo, "First version", ["a.txt", "manuscript.qmd"])
    assert tree_files(repo, "HEAD") == {"a.txt", "manuscript.qmd"} and r["files"] == ["a.txt", "manuscript.qmd"]
    assert g(repo, "ls-files", "--", "b.txt") == "", "files not chosen are not staged"


def test_save_on_a_detached_head_is_refused(paper):
    write(paper, "a.txt", "alpha gamma\n")
    commit_all(paper, "second", when(2))
    g(paper, "checkout", "-q", "--detach", "HEAD~1")
    write(paper, "c.txt", "changed\n")
    before = state(paper)
    raises(versions().save, paper, "msg")
    assert state(paper) == before


def test_save_during_a_real_merge_is_refused_and_says_to_finish_it_in_terminal(paper):
    g(paper, "branch", "side")
    g(paper, "checkout", "-q", "side")
    write(paper, "b.txt", "bravo on side\n")
    commit_all(paper, "side", when(2))
    g(paper, "checkout", "-q", "main")
    write(paper, "c.txt", "charlie on main\n")
    commit_all(paper, "main", when(3))
    g(paper, "merge", "-q", "--no-commit", "--no-ff", "side")
    gitdir = Path(g(paper, "rev-parse", "--absolute-git-dir"))
    assert (gitdir / "MERGE_HEAD").exists()
    write(paper, "a.txt", "alpha gamma\n")
    before = state(paper)
    m = raises(versions().save, paper, "msg")
    assert "merge" in m.lower() and "Terminal" in m, m
    assert state(paper) == before and (gitdir / "MERGE_HEAD").exists()


@pytest.mark.parametrize("marker,is_dir,word", [
    ("rebase-merge", True, "rebase"), ("rebase-apply", True, "rebase"),
    ("CHERRY_PICK_HEAD", False, "cherry"), ("REVERT_HEAD", False, "revert")])
def test_save_with_an_operation_in_progress_is_refused(paper, marker, is_dir, word):
    gitdir = Path(g(paper, "rev-parse", "--absolute-git-dir"))
    if is_dir:
        (gitdir / marker).mkdir()
    else:
        (gitdir / marker).write_text(head(paper) + "\n")
    write(paper, "a.txt", "alpha gamma\n")
    before = state(paper)
    m = raises(versions().save, paper, "msg")
    assert word in m.lower() and "Terminal" in m, m
    assert state(paper) == before


def test_save_runs_the_authors_hooks(paper, tmp_path):
    marker = tmp_path / "hook-ran"
    hook(paper, "pre-commit", f'touch "{marker.as_posix()}"')
    seen = tmp_path / "msg-seen"
    hook(paper, "commit-msg", f'cp "$1" "{seen.as_posix()}"')
    write(paper, "a.txt", "alpha gamma\n")
    versions().save(paper, "Hooked")
    assert marker.exists(), "the pre-commit hook did not run: the version was not made with git commit"
    assert seen.read_text().strip() == "Hooked"


@pytest.mark.parametrize("which", ["pre-commit", "commit-msg"])
def test_a_failing_hook_leaves_head_branch_and_index_as_before(paper, which):
    hook(paper, which, 'echo "HOOK SAID NO: trailing spaces on line 3" >&2\nexit 1')
    write(paper, "c.txt", "STAGED c\n")
    g(paper, "add", "c.txt")
    write(paper, "a.txt", "alpha gamma\n")
    write(paper, "fresh.txt", "untracked and chosen\n")
    before = state(paper)
    m = raises(versions().save, paper, "msg", ["a.txt", "fresh.txt"])
    assert "HOOK SAID NO" in m, f"the hook's output is in the error: {m!r}"
    after = state(paper)
    assert after["head"] == before["head"] and after["symref"] == before["symref"]
    assert after["staged"] == before["staged"], "the index entries are as before the call"
    assert g(paper, "ls-files", "--", "fresh.txt") == "", "the untracked chosen file is not left staged"
    assert after["refs"] == before["refs"] and after["stash"] == before["stash"] and after["disk"] == before["disk"]


def test_a_failing_hook_with_a_named_version_makes_no_tag(paper):
    hook(paper, "pre-commit", "echo nope >&2\nexit 1")
    write(paper, "a.txt", "alpha gamma\n")
    before = refs(paper)
    raises(versions().save, paper, "msg", name="Submitted")
    assert refs(paper) == before


def test_save_without_a_name_and_email_tells_the_author_how_to_set_them(paper):
    g(paper, "config", "--unset", "user.name")
    g(paper, "config", "--unset", "user.email")
    g(paper, "config", "user.useConfigOnly", "true")
    write(paper, "a.txt", "alpha gamma\n")
    before = state(paper)
    m = raises(versions().save, paper, "msg")
    assert "git config --global user.name" in m and "git config --global user.email" in m, m
    assert state(paper) == before


def test_save_keeps_checkpoints_and_the_stash_and_moves_only_the_branch_and_the_tag(paper):
    write(paper, "b.txt", "stashed\n")
    g(paper, "stash", "push", "-q", "-m", "mine")
    history.checkpoint(paper, kind="manual", label="kept")
    write(paper, "a.txt", "alpha gamma\n")
    before_refs, before_stash = refs(paper), g(paper, "stash", "list")
    old = head(paper)
    r = versions().save(paper, "Submitted version", name="Submitted to JACS!")
    after = refs(paper)
    assert g(paper, "stash", "list") == before_stash
    assert {k: v for k, v in after.items() if k.startswith("refs/scriptorium/")} == \
           {k: v for k, v in before_refs.items() if k.startswith("refs/scriptorium/")}
    changed_refs = {k for k in set(after) | set(before_refs) if after.get(k) != before_refs.get(k)}
    assert changed_refs == {"refs/heads/main", "refs/tags/version/submitted-to-jacs"}
    assert g(paper, "rev-parse", "HEAD^") == old and r["tag"] == "version/submitted-to-jacs"


# ===========================================================================
# naming a version: the tag
# ===========================================================================

SLUGS = [
    ("Submitted to JACS!", "submitted-to-jacs"),
    ("v1.2_final", "v1.2_final"),
    ("--Draft   #3--", "draft-3"),
    ("Über Revision", "ber-revision"),
    ("A" * 80, "a" * 60),
    ("Second round: reply to JS & JD", "second-round-reply-to-js-jd"),
]


@pytest.mark.parametrize("name,slug", SLUGS)
def test_save_with_a_name_tags_the_new_commit_with_the_slug(paper, name, slug):
    write(paper, "a.txt", "alpha gamma\n")
    r = versions().save(paper, "msg", name=name)
    assert r["tag"] == f"version/{slug}"
    assert g(paper, "cat-file", "-t", f"refs/tags/version/{slug}") == "tag", "an annotated tag"
    assert g(paper, "rev-parse", f"version/{slug}^{{commit}}") == r["sha"]
    assert g(paper, "for-each-ref", "--format=%(contents)", f"refs/tags/version/{slug}").strip() == name.strip()


@pytest.mark.parametrize("bad", ["!!!", "   ", "---", "日本語"])
def test_a_name_with_an_empty_slug_is_refused_before_anything_is_committed(paper, bad):
    write(paper, "a.txt", "alpha gamma\n")
    before = state(paper)
    raises(versions().save, paper, "msg", name=bad)
    assert state(paper) == before


def test_an_existing_tag_is_refused_before_anything_is_committed(paper):
    g(paper, "tag", "-a", "version/submitted", "-m", "Submitted")
    write(paper, "a.txt", "alpha gamma\n")
    g(paper, "add", "a.txt")
    write(paper, "b.txt", "bravo two\n")
    before = state(paper)
    m = raises(versions().save, paper, "msg", name="Submitted")
    assert "version/submitted" in m or "Submitted" in m, m
    assert state(paper) == before


def test_name_puts_a_tag_on_an_existing_commit(paper):
    first = head(paper)
    write(paper, "a.txt", "alpha gamma\n")
    commit_all(paper, "second", when(2))
    write(paper, "b.txt", "stashed\n")
    g(paper, "stash", "push", "-q", "-m", "mine")
    history.checkpoint(paper, kind="manual")
    write(paper, "b.txt", "uncommitted\n")
    before = state(paper)
    r = versions().name(paper, "HEAD~1", "Draft One")
    assert r == {"tag": "version/draft-one", "sha": first}
    assert g(paper, "cat-file", "-t", "refs/tags/version/draft-one") == "tag"
    assert g(paper, "rev-parse", "version/draft-one^{commit}") == first
    after = state(paper)
    assert {k: v for k, v in after["refs"].items() if k != "refs/tags/version/draft-one"} == before["refs"]
    assert {k: after[k] for k in ("head", "symref", "staged", "stash", "disk")} == \
           {k: before[k] for k in ("head", "symref", "staged", "stash", "disk")}


def test_name_refuses_an_existing_tag_an_empty_slug_and_an_unknown_rev(paper):
    versions().name(paper, "HEAD", "Draft one")
    before = refs(paper)
    raises(versions().name, paper, "HEAD", "draft ONE")
    raises(versions().name, paper, "HEAD", "?!")
    raises(versions().name, paper, "no-such-rev", "Fine name")
    assert refs(paper) == before


# ===========================================================================
# timeline
# ===========================================================================

@pytest.fixture
def story(paper):
    """main: first (day 1), second (day 2, a.txt), a merge of side (day 4; side's commit day 3
    changed b.txt), then a turn (day 5), a before-restore (day 6), a send (day 7 tag), a
    before-undo (day 8), and an unfinished and an empty turn."""
    second = None
    write(paper, "a.txt", "alpha gamma\n")
    g(paper, "add", "-A")
    g(paper, "commit", "-q", "-m", "second", env={"GIT_AUTHOR_DATE": when(20, month=1), "GIT_COMMITTER_DATE": when(2)})
    second = head(paper)
    g(paper, "branch", "side")
    g(paper, "checkout", "-q", "side")
    write(paper, "b.txt", "bravo on side\n")
    side = commit_all(paper, "side work", when(3))
    g(paper, "checkout", "-q", "main")
    g(paper, "merge", "-q", "--no-ff", "--no-edit", "side", env=dated(when(4)))
    merge = head(paper)
    g(paper, "branch", "-D", "side")
    g(paper, "tag", "-a", "version/merged", "-m", "Merged", merge, env={"GIT_COMMITTER_DATE": when(4, 11)})
    b, a = plant_turn(paper, utc(5), "t1", {"c.txt": "charlie by claude\n", "reviews/sends.json": "{}\n"},
                      label="Tighten the conclusion", meta={"comment": "JS3.08", "assistant": "claude", "label": "Tighten the conclusion"})
    plant(paper, utc(6), "before-restore", meta={"rev": "x"})
    reviews = paper / "reviews"
    add_send(paper, reviews, "2026-01-07", second, ["JS", "JD"], "2026-01-07", tag_stamp=when(7, 15))
    plant(paper, utc(8), "before-undo", meta={"before": b, "after": a})
    plant(paper, utc(9), "turn-before", meta={"turn": "t-unfinished"})
    plant_turn(paper, utc(10), "t-empty", {})
    return {"repo": paper, "first": g(paper, "rev-list", "--max-parents=0", "HEAD"), "second": second,
            "side": side, "merge": merge, "before": b, "after": a, "reviews": reviews}


def test_timeline_kinds_order_and_fields(story):
    repo = story["repo"]
    tl = versions().timeline(repo, reviews_dir=story["reviews"], skip=("reviews",))
    kinds = [(e["kind"], e["time"]) for e in tl]
    assert kinds == [("restore", iso(8)), ("send", iso(7, 15)), ("restore", iso(6)), ("turn", iso(5)),
                     ("version", iso(4)), ("version", iso(2)), ("version", iso(1))], kinds
    times = [e["time"] for e in tl]
    assert times == sorted(times, reverse=True) and all(TIME_RE.match(t) for t in times)
    for e in tl:
        assert {"kind", "rev", "time", "title", "files"} <= set(e)


def test_timeline_versions_follow_the_first_parent_line(story):
    repo = story["repo"]
    vs = [e for e in versions().timeline(repo) if e["kind"] == "version"]
    assert [e["rev"] for e in vs] == g(repo, "rev-list", "--first-parent", "HEAD").split()
    assert story["side"] not in [e["rev"] for e in vs], "a commit of a merged branch is not on the first-parent line"
    merge, second, first = vs
    assert [e["parent"] for e in vs] == [second["rev"], first["rev"], None]
    assert merge["files"] == ["b.txt"], "files against the first parent"
    assert second["files"] == ["a.txt"]
    assert sorted(first["files"]) == sorted(tree_files(repo, story["first"])), "a root commit lists every path"
    assert second["time"] == iso(2), "the committer time, not the author time"
    for e in vs:
        assert e["author"] == NAME and "@" not in json.dumps(e["author"])
        assert e["rev"].startswith(e["short"]) and len(e["rev"]) == 40
        assert e["title"] == g(repo, "log", "-1", "--format=%s", e["rev"])
        assert e["pushed"] is None, "no upstream: pushed is null"
    assert merge["tags"] == ["version/merged"]
    assert first["tags"] == []


def test_timeline_version_tags_list_every_tag(story):
    repo = story["repo"]
    g(repo, "tag", "plain", story["second"])
    vs = {e["rev"]: e for e in versions().timeline(repo, reviews_dir=story["reviews"]) if e["kind"] == "version"}
    assert sorted(vs[story["second"]]["tags"]) == ["plain", "sent/2026-01-07"]


def test_timeline_turn_entries(story):
    repo = story["repo"]
    tl = versions().timeline(repo, skip=("reviews",))
    turns = [e for e in tl if e["kind"] == "turn"]
    assert len(turns) == 1, "an unfinished turn and a turn that changed nothing are left out"
    t = turns[0]
    assert (t["rev"], t["before"]) == (story["after"], story["before"])
    assert t["title"] == "Tighten the conclusion"
    assert t["comment"] == "JS3.08" and t["assistant"] == "claude"
    assert t["files"] == ["c.txt"], "the reviews folder is left out by skip"
    with_reviews = [e for e in versions().timeline(repo) if e["kind"] == "turn"][0]
    assert sorted(with_reviews["files"]) == ["c.txt", "reviews/sends.json"], "skip=() leaves nothing out"
    assert history.text_at(repo, t["rev"], "c.txt") == "charlie by claude\n"
    assert history.text_at(repo, t["before"], "c.txt") == "charlie\n"


def test_timeline_restore_and_send_entries(story):
    repo = story["repo"]
    tl = versions().timeline(repo, reviews_dir=story["reviews"])
    restores = [e for e in tl if e["kind"] == "restore"]
    assert [(e["title"], e["files"]) for e in restores] == [("Before an undo", []), ("Before a restore", [])]
    assert all(history.ID_RE.match(e["rev"]) for e in restores), "a restore entry's rev is its checkpoint id"
    send = [e for e in tl if e["kind"] == "send"]
    assert len(send) == 1
    s = send[0]
    assert (s["rev"], s["time"], s["title"], s["to"], s["id"], s["files"]) == \
           (story["second"], iso(7, 15), "Sent to JS, JD", ["JS", "JD"], "2026-01-07", [])
    assert history.text_at(repo, s["rev"], "a.txt") == "alpha gamma\n"
    assert not [e for e in versions().timeline(repo) if e["kind"] == "send"], "reviews_dir=None: no sends"


@pytest.fixture
def pacific(monkeypatch):
    if not hasattr(time, "tzset"):
        pytest.skip("needs time.tzset")
    with monkeypatch.context() as m:
        m.setenv("TZ", "America/Los_Angeles")
        time.tzset()
        try:
            yield
        finally:
            m.undo()
            time.tzset()


def test_a_send_without_its_tag_is_timed_at_noon_local_time_of_its_date(paper, pacific):
    reviews = paper / "reviews"
    add_send(paper, reviews, "2026-03-02", head(paper), ["XY"], "2026-03-02")
    s = [e for e in versions().timeline(paper, reviews_dir=reviews) if e["kind"] == "send"]
    noon = datetime(2026, 3, 2, 12, 0, 0).astimezone()   # local time (here: Los Angeles)
    assert len(s) == 1 and s[0]["time"] == history._iso(int(noon.timestamp())) == "2026-03-02T20:00:00Z"
    assert s[0]["title"] == "Sent to XY"


def test_timeline_path_filter(story):
    repo = story["repo"]
    tl = versions().timeline(repo, path="c.txt", reviews_dir=story["reviews"], skip=("reviews",))
    assert [(e["kind"], e["rev"]) for e in tl] == [("turn", story["after"]), ("version", story["first"])], \
        "only what changed c.txt; no restore or send entries"
    tl = versions().timeline(repo, path="b.txt", reviews_dir=story["reviews"])
    assert [(e["kind"], e["rev"]) for e in tl] == [("version", story["merge"]), ("version", story["first"])]


def test_timeline_limit(story):
    repo = story["repo"]
    full = versions().timeline(repo, reviews_dir=story["reviews"])
    two = versions().timeline(repo, 2, reviews_dir=story["reviews"])
    assert two == full[:2] and len(two) == 2
    assert len(versions().timeline(repo, 1, path="b.txt")) == 1


def test_timeline_pushed_flags(paper, tmp_path):
    first = head(paper)
    with_upstream(tmp_path, paper)
    write(paper, "a.txt", "alpha gamma\n")
    second = commit_all(paper, "second", when(2))
    vs = {e["rev"]: e["pushed"] for e in versions().timeline(paper) if e["kind"] == "version"}
    assert vs == {first: True, second: False}


def test_timeline_of_no_repository_is_empty(tmp_path):
    assert versions().timeline(tmp_path / "missing") == []
    loose = tmp_path / "loose"
    loose.mkdir()
    assert versions().timeline(loose) == []


def test_timeline_reads_without_touching_the_index_head_or_refs(story):
    repo = story["repo"]
    write(repo, "a.txt", "alpha delta\n")
    g(repo, "add", "a.txt")
    before = state(repo, raw_index=True)
    versions().timeline(repo, reviews_dir=story["reviews"], path="a.txt")
    versions().timeline(repo, reviews_dir=story["reviews"])
    assert state(repo, raw_index=True) == before


# ===========================================================================
# remote
# ===========================================================================

REMOTE_KEYS = {"ok", "why", "branch", "remote", "upstream", "url", "ahead", "behind", "unpushed",
               "last_version", "fetched", "fetch_error"}


def test_remote_with_no_remote(paper):
    r = versions().remote(paper)
    assert REMOTE_KEYS <= set(r)
    assert r["ok"] is True and r["branch"] == "main"
    assert (r["remote"], r["upstream"], r["url"], r["ahead"], r["behind"]) == (None, None, None, None, None)
    assert r["fetched"] is False and r["fetch_error"] is None
    h = head(paper)
    assert r["last_version"] == {"sha": h, "short": r["last_version"]["short"], "subject": "first", "time": iso(1)}
    assert h.startswith(r["last_version"]["short"])


def test_remote_never_raises(tmp_path):
    r = versions().remote(tmp_path / "missing")
    assert r["ok"] is False and r["why"]
    loose = tmp_path / "loose"
    loose.mkdir()
    assert versions().remote(loose)["ok"] is False


def test_remote_with_a_bare_remote_and_no_upstream_lists_what_no_remote_branch_has(paper, tmp_path):
    for i in range(2, 5):
        write(paper, "a.txt", f"alpha {i}\n")
        commit_all(paper, f"v{i}", when(i))
    b = bare(tmp_path)
    g(paper, "remote", "add", "origin", str(b))
    g(paper, "push", "-q", "origin", "HEAD~2:refs/heads/old")
    g(paper, "fetch", "-q", "origin")
    r = versions().remote(paper)
    assert (r["remote"], r["upstream"], r["ahead"], r["behind"]) == ("origin", None, None, None)
    assert r["url"] == str(b)
    assert [u["sha"] for u in r["unpushed"]] == g(paper, "rev-list", "HEAD", "--not", "--remotes").split()
    assert [u["subject"] for u in r["unpushed"]] == ["v4", "v3"]
    assert {"sha", "short", "subject", "time"} <= set(r["unpushed"][0])


def test_remote_unpushed_is_at_most_twenty_newest_first(paper, tmp_path):
    for i in range(2, 28):
        write(paper, "a.txt", f"alpha {i}\n")
        commit_all(paper, f"v{i}", f"2026-02-{i:02d}T10:00:00+0000")
    b = bare(tmp_path)
    g(paper, "remote", "add", "origin", str(b))
    r = versions().remote(paper)
    assert [u["sha"] for u in r["unpushed"]] == g(paper, "rev-list", "-n", "20", "HEAD").split()


def test_remote_ahead_behind_and_fetch(paper, tmp_path):
    b = with_upstream(tmp_path, paper)
    write(paper, "a.txt", "alpha two\n")
    commit_all(paper, "local one", when(2))
    write(paper, "a.txt", "alpha three\n")
    commit_all(paper, "local two", when(3))
    other = clone(tmp_path, b)
    write(other, "z.txt", "from a coauthor\n")
    commit_all(other, "theirs", when(4))
    g(other, "push", "-q", "origin", "main")

    r = versions().remote(paper)
    assert (r["upstream"], r["ahead"], r["behind"], r["fetched"]) == ("origin/main", 2, 0, False)
    assert [u["subject"] for u in r["unpushed"]] == ["local two", "local one"]
    tracking = g(paper, "rev-parse", "refs/remotes/origin/main")

    r = versions().remote(paper, fetch=True)
    assert (r["ahead"], r["behind"], r["fetched"], r["fetch_error"]) == (2, 1, True, None)
    assert g(paper, "rev-parse", "refs/remotes/origin/main") != tracking
    assert versions().remote(paper)["behind"] == 1, "known from the last fetch"


def test_remote_without_fetch_never_fetches(paper, tmp_path):
    b = with_upstream(tmp_path, paper)
    other = clone(tmp_path, b)
    write(other, "z.txt", "theirs\n")
    commit_all(other, "theirs", when(4))
    g(other, "push", "-q", "origin", "main")
    tracking = g(paper, "rev-parse", "refs/remotes/origin/main")
    assert versions().remote(paper)["behind"] == 0
    assert g(paper, "rev-parse", "refs/remotes/origin/main") == tracking


def test_a_failed_fetch_is_reported_and_the_rest_still_answered(paper, tmp_path):
    b = with_upstream(tmp_path, paper)
    write(paper, "a.txt", "alpha two\n")
    commit_all(paper, "local one", when(2))
    unlink_or_rmtree(b)
    r = versions().remote(paper, fetch=True)
    assert isinstance(r["fetch_error"], str) and r["fetch_error"]
    assert (r["upstream"], r["ahead"], r["behind"]) == ("origin/main", 1, 0)
    assert r["last_version"]["subject"] == "local one"


def test_remote_url_has_credentials_removed(paper):
    # Not a bare repository: only remote() without fetch is asked, so nothing is contacted.
    g(paper, "remote", "add", "origin", "http://writer:s3cr3t-pass@127.0.0.1:9/paper.git")
    r = versions().remote(paper)
    assert r["url"] == "http://127.0.0.1:9/paper.git"
    assert "s3cr3t-pass" not in json.dumps(r) and "writer:" not in json.dumps(r)


# ===========================================================================
# push
# ===========================================================================

def bare_refs(b: Path) -> dict[str, str]:
    return refs(b)


def test_push_with_no_remote_is_refused(paper):
    before = state(paper)
    m = raises(versions().push, paper)
    assert "no remote" in m.lower(), m
    assert state(paper) == before


def test_push_on_a_detached_head_or_unborn_branch_is_refused(paper, tmp_path):
    b = bare(tmp_path)
    g(paper, "remote", "add", "origin", str(b))
    g(paper, "checkout", "-q", "--detach")
    raises(versions().push, paper)
    assert bare_refs(b) == {}
    fresh = make_paper(tmp_path, "fresh", commit=False)
    b2 = bare(tmp_path, "fresh.git")
    g(fresh, "remote", "add", "origin", str(b2))
    raises(versions().push, fresh)
    assert bare_refs(b2) == {}


def test_push_without_upstream_sets_it_and_takes_tags_but_never_checkpoints(paper, tmp_path):
    b = bare(tmp_path, "backup.git")
    g(paper, "remote", "add", "backup", str(b))
    write(paper, "a.txt", "alpha two\n")
    versions().save(paper, "named", name="Submitted")
    history.checkpoint(paper, kind="manual", label="private")
    write(paper, "b.txt", "stashed\n")
    g(paper, "stash", "push", "-q", "-m", "mine")
    before = state(paper)
    r = versions().push(paper)
    assert r["upstream"] == "backup/main" and r["remote"] == "backup" and r["ahead"] == 0
    assert g(paper, "rev-parse", "--abbrev-ref", "main@{upstream}") == "backup/main"
    pushed = bare_refs(b)
    assert pushed.get("refs/heads/main") == head(paper)
    assert "refs/tags/version/submitted" in pushed, "annotated tags follow"
    assert not [k for k in pushed if k.startswith("refs/scriptorium/")], "checkpoints are never pushed"
    after = state(paper)
    for k in ("head", "symref", "staged", "stash", "disk"):
        assert after[k] == before[k], k
    assert {k: v for k, v in after["refs"].items() if k.startswith("refs/scriptorium/")} == \
           {k: v for k, v in before["refs"].items() if k.startswith("refs/scriptorium/")}


def test_push_with_upstream_pushes_new_versions_and_their_tags(paper, tmp_path):
    b = with_upstream(tmp_path, paper)
    write(paper, "a.txt", "alpha two\n")
    versions().save(paper, "second", name="Round two")
    history.checkpoint(paper, kind="manual")
    r = versions().push(paper)
    assert (r["upstream"], r["ahead"], r["behind"], r["unpushed"]) == ("origin/main", 0, 0, [])
    pushed = bare_refs(b)
    assert pushed["refs/heads/main"] == head(paper) and "refs/tags/version/round-two" in pushed
    assert not [k for k in pushed if k.startswith("refs/scriptorium/")]


def test_push_never_sends_checkpoints_even_with_a_catch_all_push_refspec(paper, tmp_path):
    # An author's remote configured to push every ref: the contract says refs/scriptorium/* are never pushed.
    b = with_upstream(tmp_path, paper)
    g(paper, "config", "--add", "remote.origin.push", "+refs/*:refs/*")
    history.checkpoint(paper, kind="manual")
    write(paper, "a.txt", "alpha two\n")
    commit_all(paper, "second", when(2))
    try:
        versions().push(paper)
    except HistoryError:
        pass   # refusing is acceptable; sending the checkpoints is not
    assert not [k for k in bare_refs(b) if k.startswith("refs/scriptorium/")]


def test_a_branch_not_called_main(paper, tmp_path):
    g(paper, "checkout", "-q", "-b", "draft")
    write(paper, "a.txt", "alpha gamma\n")
    main_before = g(paper, "rev-parse", "refs/heads/main")
    r = versions().save(paper, "on draft")
    assert r["branch"] == "draft" and g(paper, "rev-parse", "refs/heads/draft") == r["sha"]
    assert g(paper, "rev-parse", "refs/heads/main") == main_before
    b = bare(tmp_path)
    g(paper, "remote", "add", "origin", str(b))
    assert versions().remote(paper)["branch"] == "draft"
    p = versions().push(paper)
    assert p["upstream"] == "origin/draft" and p["branch"] == "draft"
    assert bare_refs(b) == {"refs/heads/draft": r["sha"]}


def test_push_goes_to_the_upstreams_remote_not_origin(paper, tmp_path):
    up, o = bare(tmp_path, "up.git"), bare(tmp_path, "o.git")
    g(paper, "remote", "add", "origin", str(o))
    g(paper, "remote", "add", "work", str(up))
    g(paper, "push", "-q", "-u", "work", "main")
    write(paper, "a.txt", "alpha two\n")
    commit_all(paper, "second", when(2))
    r = versions().push(paper)
    assert r["upstream"] == "work/main" and r["ahead"] == 0
    assert bare_refs(up)["refs/heads/main"] == head(paper) and bare_refs(o) == {}


def test_a_push_that_fails_for_another_reason_says_what_git_said(paper, tmp_path):
    b = with_upstream(tmp_path, paper)
    write(paper, "a.txt", "alpha two\n")
    commit_all(paper, "second", when(2))
    unlink_or_rmtree(b)
    before = state(paper)
    m = raises(versions().push, paper)
    assert m and "git pull" not in m, f"not a rejection for missing commits: {m!r}"
    assert state(paper) == before


def test_remote_fetch_without_an_upstream_and_without_a_remote(paper, tmp_path):
    for i in range(2, 5):
        write(paper, "a.txt", f"alpha {i}\n")
        commit_all(paper, f"v{i}", when(i))
    b = bare(tmp_path)
    g(paper, "remote", "add", "origin", str(b))
    g(paper, "push", "-q", "origin", "HEAD~2:refs/heads/old")
    g(paper, "update-ref", "-d", "refs/remotes/origin/old")
    assert len(versions().remote(paper)["unpushed"]) == 4, "nothing is known of the remote yet"
    r = versions().remote(paper, fetch=True)
    assert r["fetched"] is True and r["fetch_error"] is None
    assert [u["subject"] for u in r["unpushed"]] == ["v4", "v3"], "after the fetch, what the remote has is known"
    lone = make_paper(tmp_path, "lone")
    r = versions().remote(lone, fetch=True)
    assert r["remote"] is None and r["ok"] is True


def test_remote_on_an_unborn_branch(tmp_path):
    fresh = make_paper(tmp_path, "fresh", commit=False)
    r = versions().remote(fresh)
    assert r["last_version"] is None and r["ahead"] is None and r["upstream"] is None


def test_push_with_several_remotes_goes_to_origin(paper, tmp_path):
    a, o = bare(tmp_path, "a.git"), bare(tmp_path, "o.git")
    g(paper, "remote", "add", "aaa", str(a))
    g(paper, "remote", "add", "origin", str(o))
    r = versions().push(paper)
    assert r["upstream"] == "origin/main"
    assert bare_refs(o).get("refs/heads/main") == head(paper) and bare_refs(a) == {}


def test_push_with_several_remotes_and_no_origin_is_refused(paper, tmp_path):
    a, z = bare(tmp_path, "a.git"), bare(tmp_path, "z.git")
    g(paper, "remote", "add", "aaa", str(a))
    g(paper, "remote", "add", "zzz", str(z))
    raises(versions().push, paper)
    assert bare_refs(a) == {} and bare_refs(z) == {}


def test_a_rejected_push_says_to_pull_first(paper, tmp_path):
    b = with_upstream(tmp_path, paper)
    other = clone(tmp_path, b)
    write(other, "z.txt", "theirs\n")
    theirs = commit_all(other, "theirs", when(3))
    g(other, "push", "-q", "origin", "main")
    write(paper, "a.txt", "mine\n")
    commit_all(paper, "mine", when(4))
    before = state(paper)
    m = raises(versions().push, paper)
    assert "Get the Latest" in m, m
    assert bare_refs(b)["refs/heads/main"] == theirs
    after = state(paper)
    assert (after["head"], after["staged"], after["disk"]) == (before["head"], before["staged"], before["disk"])


# ===========================================================================
# targets
# ===========================================================================

def test_targets_order_labels_and_kinds(paper):
    reviews = paper / "reviews"
    first = head(paper)
    g(paper, "tag", "version/plain", first)                    # lightweight: labelled with its slug
    write(paper, "a.txt", "alpha two\n")
    second = commit_all(paper, "second", when(2))
    g(paper, "tag", "-a", "version/round-one", "-m", "Round one", second, env={"GIT_COMMITTER_DATE": when(2, 12)})
    write(paper, "a.txt", "alpha three\n")
    third = commit_all(paper, "third", when(3))
    g(paper, "tag", "-a", "version/submitted", "-m", "Submitted to JACS", third, env={"GIT_COMMITTER_DATE": when(3, 12)})
    b1, _ = plant_turn(paper, utc(4), "t1", {"c.txt": "by claude\n"})
    plant_turn(paper, utc(5), "t2", {})                          # changed nothing
    add_send(paper, reviews, "2026-01-02", first, ["JS"], "2026-01-02")
    add_send(paper, reviews, "2026-01-03", second, ["JD", "JS"], "2026-01-03")
    add_send(paper, reviews, "2026-01-04", third, ["JD"], "2026-01-04")
    t = versions().targets(paper, reviews_dir=reviews)
    assert t == [
        {"rev": "HEAD", "label": "the last version", "kind": "version"},
        {"rev": b1, "label": "before the assistant's last turn", "kind": "turn"},
        {"rev": second, "label": "what JS read (sent 2026-01-03)", "kind": "send"},
        {"rev": third, "label": "what JD read (sent 2026-01-04)", "kind": "send"},
        {"rev": "version/submitted", "label": "version \u201cSubmitted to JACS\u201d", "kind": "named"},
        {"rev": "version/round-one", "label": "version \u201cRound one\u201d", "kind": "named"},
        {"rev": "version/plain", "label": "version \u201cplain\u201d", "kind": "named"},
    ]
    assert [x for x in versions().targets(paper) if x["kind"] == "send"] == [], "no reviews_dir: no sends"


def test_targets_skip_decides_which_turn_changed_something(paper):
    b1, _ = plant_turn(paper, utc(4), "t1", {"c.txt": "by claude\n"})
    b2, _ = plant_turn(paper, utc(5), "t2", {"reviews/x/comments.json": "{}\n"})
    turn = lambda **kw: [x["rev"] for x in versions().targets(paper, **kw) if x["kind"] == "turn"]  # noqa: E731
    assert turn() == [b2]
    assert turn(skip=("reviews",)) == [b1]


def test_targets_have_no_duplicate_rev_and_kind(paper):
    reviews = paper / "reviews"
    add_send(paper, reviews, "2026-01-02", head(paper), ["JS", "JD"], "2026-01-02")
    t = versions().targets(paper, reviews_dir=reviews)
    pairs = [(x["rev"], x["kind"]) for x in t]
    assert len(pairs) == len(set(pairs))
    assert [x["kind"] for x in t].count("send") == 1


def test_targets_without_a_head_or_a_repository(tmp_path):
    fresh = make_paper(tmp_path, "fresh", commit=False)
    assert [x for x in versions().targets(fresh) if x["kind"] == "version"] == []
    assert versions().targets(tmp_path / "missing") == []


# ===========================================================================
# diff
# ===========================================================================

def test_diff_against_now_is_word_level_and_includes_untracked_files(paper):
    write(paper, "a.txt", "alpha gamma\n")
    write(paper, "fresh.txt", "fresh words here\n")
    write(paper, "run.log", "ignored words\n")
    g(paper, "add", "a.txt")
    before = state(paper, raw_index=True)
    d = versions().diff(paper, "HEAD")
    assert "[-beta-]{+gamma+}" in d
    assert "fresh.txt" in d and "fresh words here" in d, "untracked files of now are included"
    assert "run.log" not in d
    assert state(paper, raw_index=True) == before, "diff writes nothing the author owns"


def test_diff_by_lines(paper):
    write(paper, "a.txt", "alpha gamma\n")
    d = versions().diff(paper, "HEAD", word=False)
    assert "-alpha beta" in d and "+alpha gamma" in d and "[-" not in d and "{+" not in d


def test_diff_limited_to_paths_and_skipping_prefixes(paper):
    write(paper, "a.txt", "alpha gamma\n")
    write(paper, "b.txt", "bravo two\n")
    write(paper, "reviews/r/comments.json", '{"ledger": true}\n')
    only_a = versions().diff(paper, "HEAD", paths=["a.txt"])
    assert "a.txt" in only_a and "b.txt" not in only_a and "comments.json" not in only_a
    everything = versions().diff(paper, "HEAD")
    assert "comments.json" in everything
    skipped = versions().diff(paper, "HEAD", skip=("reviews",))
    assert "comments.json" not in skipped and "a.txt" in skipped and "b.txt" in skipped


def test_diff_between_two_revisions_and_checkpoints(paper):
    first = head(paper)
    write(paper, "a.txt", "alpha gamma\n")
    second = commit_all(paper, "second", when(2))
    assert "[-beta-]{+gamma+}" in versions().diff(paper, first, second)
    assert "[-gamma-]{+beta+}" in versions().diff(paper, second, first)
    b, a = plant_turn(paper, utc(5), "t1", {"c.txt": "charlie delta\n"})
    assert "{+delta+}" in versions().diff(paper, b, a)


def test_diff_between_two_revisions_with_paths_skip_and_lines(paper):
    first = head(paper)
    write(paper, "a.txt", "alpha gamma\n")
    write(paper, "b.txt", "bravo two\n")
    write(paper, "reviews/r/comments.json", '{"ledger": true}\n')
    second = commit_all(paper, "second", when(2))
    write(paper, "a.txt", "alpha on disk only\n")      # "now" must not leak into a diff of two commits
    d = versions().diff(paper, first, second, paths=["a.txt"], word=False)
    assert "+alpha gamma" in d and "-alpha beta" in d and "b.txt" not in d and "{+" not in d
    assert "on disk only" not in d
    d = versions().diff(paper, first, second, skip=("reviews",))
    assert "comments.json" not in d and "b.txt" in d and "[-beta-]{+gamma+}" in d
    assert "comments.json" in versions().diff(paper, first, second)


def test_diff_is_empty_when_nothing_differs(paper):
    assert versions().diff(paper, "HEAD") == ""
    write(paper, "a.txt", "alpha gamma\n")
    assert versions().diff(paper, "HEAD", paths=["b.txt"]) == ""


# ===========================================================================
# command line
# ===========================================================================

def cli(*argv) -> int:
    from scriptorium import cli as C
    return C.main(list(argv))


def test_cli_save_prints_the_short_sha_and_files(paper, monkeypatch, capsys):
    monkeypatch.chdir(paper)
    write(paper, "a.txt", "alpha gamma\n")
    write(paper, "b.txt", "bravo two\n")
    assert cli("history", "save", "-m", "Only a", "--", "a.txt") == 0
    out = capsys.readouterr().out
    assert g(paper, "rev-parse", "--short", "HEAD") in out and "a.txt" in out
    assert tree_files(paper, "HEAD") >= {"a.txt"} and blob(paper, "HEAD:b.txt") == b"bravo\n"
    assert g(paper, "log", "-1", "--format=%s") == "Only a"
    assert cli("history", "save", "-m", "All", "--name", "Draft two") == 0
    assert g(paper, "rev-parse", "version/draft-two^{commit}") == head(paper)
    assert blob(paper, "HEAD:b.txt") == b"bravo two\n"


def test_cli_versions_json_path_and_limit(paper, monkeypatch, capsys):
    monkeypatch.chdir(paper)
    write(paper, "a.txt", "alpha gamma\n")
    second = commit_all(paper, "second", when(2))
    write(paper, "b.txt", "bravo two\n")
    third = commit_all(paper, "third", when(3))
    capsys.readouterr()
    cli("history", "versions", "--json")
    tl = json.loads(capsys.readouterr().out)
    assert [e["rev"] for e in tl if e["kind"] == "version"][:2] == [third, second]
    cli("history", "versions", "a.txt", "--json")
    assert [e["rev"] for e in json.loads(capsys.readouterr().out) if e["kind"] == "version"][0] == second
    cli("history", "versions", "--limit", "1", "--json")
    assert len(json.loads(capsys.readouterr().out)) == 1
    cli("history", "versions")
    assert "third" in capsys.readouterr().out


def test_cli_remote_push_and_name(paper, tmp_path, monkeypatch, capsys):
    monkeypatch.chdir(paper)
    capsys.readouterr()
    cli("history", "remote", "--json")
    assert json.loads(capsys.readouterr().out)["remote"] is None
    b = bare(tmp_path)
    g(paper, "remote", "add", "origin", str(b))
    assert cli("history", "push") == 0
    assert bare_refs(b)["refs/heads/main"] == head(paper)
    capsys.readouterr()
    cli("history", "remote", "--fetch", "--json")
    r = json.loads(capsys.readouterr().out)
    assert (r["upstream"], r["ahead"], r["fetched"]) == ("origin/main", 0, True)
    assert cli("history", "name", "HEAD", "Final draft") == 0
    assert g(paper, "cat-file", "-t", "refs/tags/version/final-draft") == "tag"


def test_cli_diff(paper, monkeypatch, capsys):
    monkeypatch.chdir(paper)
    write(paper, "a.txt", "alpha gamma\n")
    write(paper, "b.txt", "bravo two\n")
    capsys.readouterr()
    cli("history", "diff", "HEAD")
    out = capsys.readouterr().out
    assert "[-beta-]{+gamma+}" in out and "b.txt" in out
    cli("history", "diff", "HEAD", "--lines")
    out = capsys.readouterr().out
    assert "+alpha gamma" in out and "{+" not in out
    cli("history", "diff", "HEAD", "--", "a.txt")
    out = capsys.readouterr().out
    assert "a.txt" in out and "b.txt" not in out


def test_cli_existing_history_subcommands_still_work(paper, monkeypatch, capsys):
    monkeypatch.chdir(paper)
    write(paper, "a.txt", "alpha gamma\n")
    capsys.readouterr()
    assert cli("history", "status", "--json") == 0
    assert json.loads(capsys.readouterr().out)["branch"] == "main"
    assert cli("history", "checkpoint", "--json") == 0
    cid = json.loads(capsys.readouterr().out)["id"]
    assert cli("history", "list", "--json") == 0
    assert [c["id"] for c in json.loads(capsys.readouterr().out)] == [cid]


def test_cli_errors_are_history_errors(paper, monkeypatch):
    monkeypatch.chdir(paper)
    with pytest.raises(SystemExit) as e:
        cli("history", "save", "-m", "nothing changed")
    assert isinstance(e.value.code, str) and "Nothing to save" in e.value.code, e.value.code
    with pytest.raises(SystemExit) as e:
        cli("history", "push")
    assert isinstance(e.value.code, str) and "no remote" in e.value.code.lower(), e.value.code


# --- the ledger: `history comment` and `history undo --turn` ---------------

WELL = "The method reproduces experimental hydration free energies well."
RMSE = "The method reproduces experimental hydration free energies with an RMSE of 1.1 kcal/mol (n = 42)."
TABLE = "The method reproduces experimental hydration free energies closely (Table 2)."
INTRO = "Hydration free energies were computed for 42 neutral solutes."
OUTRO = "Here the free energy of transfer from gas to water is meant throughout the text."
RESULTS = "sections/_results.qmd"
OTHER = "sections/_other.qmd"


def page(*ps: str) -> str:
    return "\n\n".join(ps) + "\n"


def entry(prefix: str, n: int, line: int, text: str) -> dict:
    return {"id": f"{prefix}.{n:02d}", "seq": n, "page": 1, "type": "Highlight", "author": prefix, "created": None,
            "comment": f"Comment {n}", "quote": text, "context": text, "replies": [], "crop": None,
            "anchor": {"file": RESULTS, "line": line, "text": text, "score": 100.0, "method": "fuzzy",
                       "candidates": []},
            "current": {"file": RESULTS, "line": line, "state": "same", "checked": "2026-11-01"},
            "kind": None, "status": "open", "response": "", "links": {}, "group": None, "proposal": None,
            "resolved_in": None, "flags": []}


def ledger_paper(tmp_path, reviews_rel="notes/reviews") -> tuple[Path, Path]:
    """A paper whose reviews folder is not the default one, with JS's and JD's rounds."""
    repo = make_paper(tmp_path, "ledgered", reviews=reviews_rel, commit=False)
    write(repo, RESULTS, page(INTRO, WELL, OUTRO))
    write(repo, OTHER, page("Other text stays as it is for now."))
    reviews = repo / reviews_rel
    for folder, prefix, who, comments in (
            ("2026-10-20_smith", "JS3", "John Smith", [entry("JS3", 8, 3, WELL), entry("JS3", 11, 5, OUTRO)]),
            ("2026-10-28_doe", "JD2", "Jane Doe", [entry("JD2", 19, 3, WELL)])):
        rd = reviews / folder
        rd.mkdir(parents=True)
        (rd / "comments.json").write_text(json.dumps({
            "schema": 2, "round": {"prefix": prefix, "reviewer": who, "round": int(prefix[-1]), "received": folder[:10],
                                   "source": "pdf", "send_id": None, "pdf": "annotated.pdf", "pages": 3,
                                   "pdf_sha256": "0" * 64},
            "comments": comments}))
    commit_all(repo, "draft", when(1))
    return repo, reviews


def test_cli_comment_lists_a_comments_changes_with_their_state(tmp_path, monkeypatch, capsys):
    repo, reviews = ledger_paper(tmp_path)
    monkeypatch.chdir(repo)
    changes.record_edit(reviews, "JS3.08", RESULTS, page(INTRO, WELL, OUTRO), page(INTRO, RMSE, OUTRO), by="hand")
    write(repo, RESULTS, page(INTRO, RMSE, OUTRO))
    capsys.readouterr()
    assert cli("history", "comment", "JS3.08") == 0
    out = capsys.readouterr().out
    assert "stands" in out
    changes.record_edit(reviews, "JD2.19", RESULTS, page(INTRO, RMSE, OUTRO), page(INTRO, TABLE, OUTRO), by="claude")
    write(repo, RESULTS, page(INTRO, TABLE, OUTRO))
    assert changes.states(reviews)["JS3.08"]["state"] == "edited"
    cli("history", "comment", "JS3.08")
    out = capsys.readouterr().out
    assert "edited" in out and "JD2.19" in out, f"the state and what replaced it: {out!r}"


def test_cli_undo_turn_drops_the_turns_records_for_the_files_that_went_back(tmp_path, monkeypatch, capsys):
    repo, reviews = ledger_paper(tmp_path)
    monkeypatch.chdir(repo)
    # an earlier turn's record, which must stay
    changes.record_edit(reviews, "JS3.11", RESULTS, page(INTRO, WELL, OUTRO),
                        page(INTRO, WELL, OUTRO.replace("is meant", "is always meant")), by="claude", turn="t0")
    write(repo, RESULTS, page(INTRO, WELL, OUTRO.replace("is meant", "is always meant")))
    before = history.checkpoint(repo, kind="turn-before", meta={"turn": "t1", "comment": "JS3.08"})["id"]
    write(repo, RESULTS, page(INTRO, RMSE, OUTRO.replace("is meant", "is always meant")))
    write(repo, OTHER, page("Other text the turn rewrote completely, sentence by sentence."))
    after = history.checkpoint(repo, kind="turn-after", meta={"turn": "t1", "comment": "JS3.08"})["id"]
    made = changes.record_turn(repo, reviews, "JS3.08", before, after, by="claude", turn="t1")
    assert sorted({r["file"] for r in made}) == [OTHER, RESULTS], "(test setup) one record per file"
    write(repo, OTHER, page("Other text the author then changed by hand."))     # a conflict: left alone
    ledger_before = {p: p.read_bytes() for p in reviews.rglob("*.json")}
    files_before = disk(repo)
    assert cli("history", "undo", "--turn", "t1", "--dry-run") == 0
    assert {p: p.read_bytes() for p in reviews.rglob("*.json")} == ledger_before, "a dry run drops no record"
    assert disk(repo) == files_before
    assert cli("history", "undo", "--turn", "t1") == 0
    assert (repo / RESULTS).read_text() == page(INTRO, WELL, OUTRO.replace("is meant", "is always meant"))
    st = changes.states(reviews)
    assert [r["file"] for r in st["JS3.08"]["records"]] == [OTHER], \
        "the reverted file's record is dropped; the file left alone keeps its record"
    assert "JS3.11" in st, "another turn's record stays"


def test_cli_undo_turn_without_a_ledger_still_undoes(paper, monkeypatch):
    monkeypatch.chdir(paper)
    history.checkpoint(paper, kind="turn-before", meta={"turn": "t1"})
    write(paper, "a.txt", "alpha by claude\n")
    history.checkpoint(paper, kind="turn-after", meta={"turn": "t1"})
    assert cli("history", "undo", "--turn", "t1") == 0
    assert (paper / "a.txt").read_text() == "alpha beta\n"
    assert not (paper / "reviews").exists()


# ===========================================================================
# server
# ===========================================================================

SERVER = {"versions.save": True, "versions.name": True, "versions.timeline": False, "versions.remote": False,
          "versions.push": False, "versions.targets": False}


@pytest.mark.parametrize("name,locked", SERVER.items())
def test_server_methods_are_registered_slow_and_locked_as_specified(name, locked):
    from scriptorium import server
    assert name in server.METHODS, f"{name} is not a server method"
    fn, slow = server.METHODS[name]
    assert slow is True
    assert (fn not in server.UNLOCKED) is locked


def test_server_round_trips(tmp_path):
    from test_server import Client
    repo, reviews = ledger_paper(tmp_path)
    b = bare(tmp_path)
    g(repo, "remote", "add", "origin", str(b))
    add_send(repo, reviews, "2026-01-01", head(repo), ["JS"], "2026-01-01", tag_stamp=when(1, 15))
    commit_all(repo, "record the send", when(2))
    plant_turn(repo, utc(3), "t1", {RESULTS: page(INTRO, RMSE, OUTRO),
                                    "notes/reviews/2026-10-20_smith/comments.json": "{}\n"}, label="Quantify")
    write(repo, "a.txt", "alpha gamma\n")
    write(repo, "b.txt", "bravo two\n")
    c = Client(repo)
    try:
        err = c.call("versions.save", message="Nothing", paths=[])
        assert "error" in err and "Nothing to save" in err["error"]["message"]
        saved = c.result("versions.save", message="Only a", paths=["a.txt"], name="Round two")
        assert saved["files"] == ["a.txt"] and saved["tag"] == "version/round-two" and saved["sha"] == head(repo)
        named = c.result("versions.name", rev="HEAD~1", name="Before round two")
        assert named == {"tag": "version/before-round-two", "sha": g(repo, "rev-parse", "HEAD~1")}

        tl = c.result("versions.timeline")
        kinds = {e["kind"] for e in tl}
        assert {"version", "turn", "send"} <= kinds, "the server passes the paper's reviews folder"
        turn = next(e for e in tl if e["kind"] == "turn")
        assert turn["files"] == [RESULTS], "the server leaves the reviews folder out of a turn's files"
        assert len(c.result("versions.timeline", limit=1)) == 1
        assert {e["kind"] for e in c.result("versions.timeline", path="a.txt")} == {"version"}

        r = c.result("versions.remote")
        assert (r["remote"], r["upstream"]) == ("origin", None)
        pushed = c.result("versions.push")
        assert pushed["upstream"] == "origin/main" and pushed["ahead"] == 0
        assert bare_refs(b)["refs/heads/main"] == head(repo)
        assert c.result("versions.remote", fetch=True)["fetched"] is True

        t = c.result("versions.targets")
        assert t[0] == {"rev": "HEAD", "label": "the last version", "kind": "version"}
        assert {"turn", "send", "named"} <= {x["kind"] for x in t}
    finally:
        c.close()


# ===========================================================================
# doctor
# ===========================================================================

def notes(rep) -> list[str]:
    return [i["text"] for i in rep.items if i["level"] == "note"]


def test_doctor_notes_a_paper_with_no_remote(paper):
    from scriptorium import doctor
    rep = doctor.Report(quiet=True)
    doctor.check_versions(paper, rep)
    assert any("remote" in n.lower() for n in notes(rep)), notes(rep)


def test_doctor_notes_versions_not_pushed(paper, tmp_path):
    from scriptorium import doctor
    with_upstream(tmp_path, paper)
    rep = doctor.Report(quiet=True)
    doctor.check_versions(paper, rep)
    assert notes(rep) == [], "pushed, recent, nothing changed: nothing to note"
    for i in (2, 3):
        write(paper, "a.txt", f"alpha {i}\n")
        commit_all(paper, f"v{i}", datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S+0000"))
    rep = doctor.Report(quiet=True)
    doctor.check_versions(paper, rep)
    assert any(re.search(r"\b2\b", n) for n in notes(rep)), notes(rep)


def test_doctor_notes_an_old_last_version_with_files_changed_since(tmp_path):
    from scriptorium import doctor
    repo = make_paper(tmp_path, commit=False)
    commit_all(repo, "old", (datetime.now(timezone.utc) - timedelta(days=40)).strftime("%Y-%m-%dT%H:%M:%S+0000"))
    with_upstream(tmp_path, repo)
    rep = doctor.Report(quiet=True)
    doctor.check_versions(repo, rep)
    assert notes(rep) == [], "old, but nothing changed since"
    for p in ("a.txt", "b.txt", "c.txt"):
        write(repo, p, "changed\n")
    rep = doctor.Report(quiet=True)
    doctor.check_versions(repo, rep)
    assert any(re.search(r"\b3\b", n) for n in notes(rep)), notes(rep)


def test_doctor_does_not_note_a_recent_version_with_changes(tmp_path):
    from scriptorium import doctor
    repo = make_paper(tmp_path, commit=False)
    commit_all(repo, "recent", (datetime.now(timezone.utc) - timedelta(days=2)).strftime("%Y-%m-%dT%H:%M:%S+0000"))
    with_upstream(tmp_path, repo)
    for p in ("a.txt", "b.txt", "c.txt"):
        write(repo, p, "changed\n")
    rep = doctor.Report(quiet=True)
    doctor.check_versions(repo, rep)
    assert notes(rep) == [], "two days old: not worth a note, however many files changed"


def test_doctor_never_fetches(paper, tmp_path):
    from scriptorium import doctor
    b = with_upstream(tmp_path, paper)
    other = clone(tmp_path, b)
    write(other, "z.txt", "theirs\n")
    commit_all(other, "theirs", when(4))
    g(other, "push", "-q", "origin", "main")
    tracking = g(paper, "rev-parse", "refs/remotes/origin/main")
    doctor.check_versions(paper, doctor.Report(quiet=True))
    assert g(paper, "rev-parse", "refs/remotes/origin/main") == tracking


def test_run_checks_calls_check_versions_only_for_a_repository_with_a_commit(tmp_path, monkeypatch):
    from scriptorium import config, doctor
    seen = []
    monkeypatch.setattr(doctor, "check_versions", lambda repo, rep: seen.append(Path(repo).resolve()))
    repo = make_paper(tmp_path)
    monkeypatch.chdir(repo)
    doctor.run_checks(config.load(repo, strict=False), doctor.Report(quiet=True), python=False)
    assert seen == [repo.resolve()]
    seen.clear()
    fresh = make_paper(tmp_path, "fresh", commit=False)
    monkeypatch.chdir(fresh)
    doctor.run_checks(config.load(fresh, strict=False), doctor.Report(quiet=True), python=False)
    assert seen == []

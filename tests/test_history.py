"""`scriptorium.history`: checkpoints of a paper kept inside its own .git, and taking
back what an assistant turn changed. The tests are written from the contract. What
they guard is the author's work: the index, HEAD, the stash and the author's refs must
never move, working files change only in `undo` and `restore`, and a file the author
touched after a turn is never overwritten. Needs git; the LFS tests need git-lfs."""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest

from scriptorium import history
from scriptorium.history import HistoryError

pytestmark = pytest.mark.skipif(not shutil.which("git"), reason="needs git")

IDENT = {"GIT_AUTHOR_NAME": "Lead Author", "GIT_AUTHOR_EMAIL": "lead@example.org",
         "GIT_COMMITTER_NAME": "Lead Author", "GIT_COMMITTER_EMAIL": "lead@example.org"}
ID_RE = re.compile(r"^\d{8}T\d{6}-[0-9a-f]{6}$")
TIME_RE = re.compile(r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$")
INTRO = "sections/_intro.qmd"
NAMES = ["with space.qmd", "-n.qmd", 'quo"te.qmd', "it's.qmd", "résumé.qmd", "deep/er/nested.qmd",
         "a[1]*.qmd", ":(glob)s.qmd"]
DECOYS = ["a1.qmd", "a1x.qmd"]


def lfs_available() -> bool:
    try:
        return subprocess.run(["git", "lfs", "version"], capture_output=True).returncode == 0
    except OSError:
        return False


needs_lfs = pytest.mark.skipif(not shutil.which("git") or not lfs_available(), reason="needs git-lfs")


@pytest.fixture(autouse=True)
def hermetic_git(tmp_path, monkeypatch):
    """Identity in the environment, no global or system git configuration."""
    empty = tmp_path / "global-gitconfig"
    empty.write_text("")
    for k, v in IDENT.items():
        monkeypatch.setenv(k, v)
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(empty))
    monkeypatch.setenv("GIT_CONFIG_NOSYSTEM", "1")
    monkeypatch.delenv("SCRIPTORIUM_REVIEWS_DIR", raising=False)


# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------

def g(repo, *args, env=None, check=True, raw=False, input=None) -> str:
    r = subprocess.run(["git", *args], cwd=repo, capture_output=True, input=input,
                       env={**os.environ, **(env or {})})
    if r.returncode and check:
        raise AssertionError(f"git {args} failed: {r.stderr.decode(errors='replace')}")
    out = r.stdout.decode("utf-8", "replace") if not r.returncode else ""
    return out if raw else out.rstrip("\n")


def blob(repo, rev, path) -> bytes:
    return subprocess.run(["git", "cat-file", "blob", f"{rev}:{path}"], cwd=repo, check=True,
                          capture_output=True).stdout


def tree_files(repo, rev) -> set[str]:
    return {p for p in g(repo, "ls-tree", "-r", "-z", "--name-only", rev, raw=True).split("\0") if p}


def write(repo, rel, content="x\n") -> None:
    f = Path(repo) / rel
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_bytes(content if isinstance(content, bytes) else content.encode())


def read(repo, rel) -> bytes | None:
    f = Path(repo) / rel
    return f.read_bytes() if f.is_file() else None


def remove(repo, rel) -> None:
    (Path(repo) / rel).unlink()


def disk(repo) -> tuple[dict, set]:
    """Every file outside .git (bytes) and every directory."""
    files, dirs = {}, set()
    for root, ds, fs in os.walk(repo):
        if ".git" in ds:
            ds.remove(".git")
        rel = Path(root).relative_to(repo).as_posix()
        dirs.add(rel)
        for f in fs:
            p = Path(root) / f
            files[p.relative_to(repo).as_posix()] = p.read_bytes()
    return files, dirs


def snapshot(repo, working=True) -> dict:
    """The state the invariant says a function must not change."""
    idx = Path(g(repo, "rev-parse", "--git-path", "index"))
    idx = idx if idx.is_absolute() else Path(repo) / idx
    snap = {
        "head": g(repo, "rev-parse", "-q", "--verify", "HEAD", check=False),
        "symref": g(repo, "symbolic-ref", "-q", "HEAD", check=False),
        "index": hashlib.sha256(idx.read_bytes()).hexdigest() if idx.exists() else None,
        "stash": g(repo, "stash", "list"),
        "refs": [ln for ln in g(repo, "for-each-ref", "--format=%(refname) %(objectname)").splitlines()
                 if not ln.startswith("refs/scriptorium/")],
    }
    if working:
        snap["status"] = g(repo, "status", "--porcelain=v1", "-uall", "--ignored", raw=True,
                           env={"GIT_OPTIONAL_LOCKS": "0"})
        snap["files"] = disk(repo)
    return snap


def make_repo(tmp_path, name="r", files=None, commit=True) -> Path:
    repo = tmp_path / name
    repo.mkdir()
    g(repo, "init", "-q", "-b", "main")
    for rel, content in (files or {}).items():
        write(repo, rel, content)
    if commit:
        g(repo, "add", "-A")
        g(repo, "commit", "-qm", "first")
    return repo


def plant(repo, when: datetime, kind="manual", label="", meta=None, n=0) -> dict:
    """A checkpoint written the way the contract describes, at a time of our choosing."""
    cid = f"{when:%Y%m%dT%H%M%S}-{n:06x}"
    msg = (label or kind) + "\n\nscriptorium: " + json.dumps(
        {"id": cid, "kind": kind, "label": label, "meta": meta or {}}, separators=(",", ":"))
    head = g(repo, "rev-parse", "-q", "--verify", "HEAD^{tree}", check=False)
    tree = head or g(repo, "mktree", input=b"")
    date = when.strftime("%Y-%m-%dT%H:%M:%S+0000")
    env = {"GIT_AUTHOR_NAME": "Scriptorium", "GIT_AUTHOR_EMAIL": "scriptorium@localhost",
           "GIT_COMMITTER_NAME": "Scriptorium", "GIT_COMMITTER_EMAIL": "scriptorium@localhost",
           "GIT_AUTHOR_DATE": date, "GIT_COMMITTER_DATE": date}
    commit = g(repo, "commit-tree", tree, "-m", msg, env=env)
    g(repo, "update-ref", history.REF_PREFIX + cid, commit)
    return {"id": cid, "commit": commit, "time": when.strftime("%Y-%m-%dT%H:%M:%SZ")}


def turn(repo, edit, tid="t1"):
    b = history.checkpoint(repo, kind="turn-before", meta={"turn": tid})["id"]
    edit()
    a = history.checkpoint(repo, kind="turn-after", meta={"turn": tid})["id"]
    return b, a


def ids(repo) -> list[str]:
    return [c["id"] for c in history.checkpoints(repo, limit=None)]


@pytest.fixture
def busy(paper, tmp_path):
    """A paper with months of work: a stash entry, a staged change that differs from the
    disk, an unstaged change, untracked files, ignored files of every kind, and a deleted file."""
    repo = paper
    write(repo, "SI.qmd", "stashed change\n")
    g(repo, "stash", "push", "-q", "-m", "mine")
    write(repo, INTRO, "STAGED\n")
    g(repo, "add", INTRO)
    write(repo, INTRO, "DISK\n")
    write(repo, "manuscript.qmd", "---\ntitle: T\n---\n\nunstaged edit\n")
    write(repo, "staged_only.qmd", "S\n")
    g(repo, "add", "staged_only.qmd")
    write(repo, "staged_only.qmd", "D\n")
    write(repo, "ghost.qmd", "G\n")
    g(repo, "add", "ghost.qmd")
    remove(repo, "ghost.qmd")
    write(repo, "notes.qmd", "untracked notes\n")
    write(repo, "_output/x.pdf", "ignored by .gitignore\n")
    write(repo, "scratch.tex", "ignored by pattern\n")
    write(repo, "local-only.txt", "ignored by info/exclude\n")
    write(repo, "thing.globalignored", "ignored by core.excludesFile\n")
    with (repo / ".git" / "info" / "exclude").open("a") as f:
        f.write("local-only.txt\n")
    gi = tmp_path / "global-ignore"
    gi.write_text("*.globalignored\n")
    g(repo, "config", "core.excludesFile", str(gi))
    remove(repo, "sections/si/_extra.qmd")
    return repo


BUSY_TREE = {".gitignore", "_authors.yml", "_quarto.yml", "scriptorium.toml", "manuscript.qmd", INTRO,
             "SI.qmd", "notes.qmd", "staged_only.qmd"}


# ---------------------------------------------------------------------------
# HistoryError and the git helper
# ---------------------------------------------------------------------------

def test_history_error_is_a_system_exit_with_a_string_code():
    assert issubclass(HistoryError, SystemExit)
    e = HistoryError("cannot do this")
    assert isinstance(e.code, str) and e.code == "cannot do this"


def test_errors_raised_by_functions_carry_a_sentence(paper):
    with pytest.raises(HistoryError) as e:
        history.get(paper, "20000101T000000-abcdef")
    assert isinstance(e.value.code, str) and e.value.code.strip()
    with pytest.raises(SystemExit):
        history.resolve(paper, "no-such-revision")


def test_git_helper_strips_one_trailing_newline_and_runs_in_repo(paper):
    assert history.git(paper, "rev-parse", "HEAD") == g(paper, "rev-parse", "HEAD")
    assert history.git(paper, "rev-parse", "--show-toplevel").endswith("my-paper")


def test_git_helper_check_false_returns_empty_and_check_true_raises_with_stderr(paper):
    assert history.git(paper, "cat-file", "-p", "zzznotanobject", check=False) == ""
    with pytest.raises(HistoryError) as e:
        history.git(paper, "cat-file", "-p", "zzznotanobject")
    assert "zzznotanobject" in e.value.code


def test_git_helper_merges_env_and_passes_input(paper):
    assert history.git(paper, "var", "GIT_AUTHOR_IDENT", env={"GIT_AUTHOR_NAME": "Zed"}).startswith("Zed ")
    assert history.git(paper, "hash-object", "--stdin", input=b"hello\n") == "ce013625030ba8dba906f756967f9e9ca394464a"


# ---------------------------------------------------------------------------
# available / status
# ---------------------------------------------------------------------------

def test_available_in_a_normal_paper(paper):
    a = history.available(paper)
    assert a["ok"] is True and a["why"] is None
    assert a["head"] == g(paper, "rev-parse", "HEAD")
    assert re.match(r"^\d+\.\d+", a["git"]) and a["git"] in g(paper, "--version")


def test_available_not_a_repository(tmp_path):
    plain = tmp_path / "plain"
    plain.mkdir()
    a = history.available(plain)
    assert a["ok"] is False and a["why"] and isinstance(a["why"], str)
    assert a["head"] is None


def test_available_never_raises_on_a_missing_folder(tmp_path):
    a = history.available(tmp_path / "does-not-exist")
    assert a["ok"] is False and a["why"]


def test_available_refuses_a_paper_in_a_subfolder(paper):
    sub = paper / "sections"
    a = history.available(sub)
    assert a["ok"] is False and a["why"]
    before = snapshot(paper)
    with pytest.raises(HistoryError):
        history.checkpoint(sub, kind="manual")
    assert snapshot(paper) == before
    assert g(paper, "for-each-ref", "refs/scriptorium") == ""
    assert history.status(sub)["ok"] is False


def test_available_a_repository_with_no_commit_is_ok(tmp_path):
    repo = make_repo(tmp_path, files={"a.qmd": "a\n"}, commit=False)
    a = history.available(repo)
    assert a["ok"] is True and a["head"] is None


def test_available_without_git_on_path_is_not_ok_and_does_not_raise(paper, tmp_path, monkeypatch):
    empty = tmp_path / "emptybin"
    empty.mkdir()
    monkeypatch.setenv("PATH", str(empty))
    a = history.available(paper)
    assert a["ok"] is False and a["git"] is None and a["why"]
    s = history.status(paper)
    assert s == {"ok": False, "why": s["why"], "branch": None, "head": None, "changed": []}
    with pytest.raises(HistoryError):
        history.checkpoint(paper, kind="manual")


def test_available_refuses_lfs_rules_when_git_lfs_is_missing(paper, tmp_path, monkeypatch):
    gitbin = shutil.which("git")
    bindir = tmp_path / "onlygit"
    bindir.mkdir()
    (bindir / "git").symlink_to(gitbin)
    monkeypatch.setenv("PATH", str(bindir))
    if subprocess.run(["git", "lfs", "version"], capture_output=True).returncode == 0 \
            or subprocess.run(["git", "--version"], capture_output=True).returncode != 0:
        pytest.skip("cannot hide git-lfs from git here")
    write(paper, ".gitattributes", "*.png filter=lfs diff=lfs merge=lfs -text\n")
    a = history.available(paper)
    assert a["ok"] is False and a["why"]


def test_status_of_a_normal_paper(paper):
    s = history.status(paper)
    assert s["ok"] is True and s["branch"] == "main"
    h = s["head"]
    assert h["sha"] == g(paper, "rev-parse", "HEAD") and h["sha"].startswith(h["short"]) and len(h["short"]) >= 4
    assert h["subject"] == "draft 1"
    assert re.match(r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(Z|\+00:00)$", h["time"])
    assert s["changed"] == [] == history.changed(paper, "HEAD")


def test_status_lists_the_last_commit_against_the_paper_now(busy):
    s = history.status(busy)
    assert s["changed"] == history.changed(busy, "HEAD")
    states = {c["path"]: c["state"] for c in s["changed"]}
    assert states["notes.qmd"] == "added" and states["sections/si/_extra.qmd"] == "deleted"
    assert states[INTRO] == "modified"


def test_status_detached_head_has_no_branch(paper):
    g(paper, "checkout", "-q", "--detach")
    s = history.status(paper)
    assert s["ok"] and s["branch"] is None and s["head"] is not None


def test_status_with_no_commit_lists_every_file_as_added(tmp_path):
    repo = make_repo(tmp_path, files={"a.qmd": "a\n", "d/b.qmd": "b\nb\n", ".gitignore": "ign.txt\n", "ign.txt": "i\n"},
                     commit=False)
    s = history.status(repo)
    assert s["ok"] and s["branch"] is None and s["head"] is None
    assert {c["path"]: c["state"] for c in s["changed"]} == {".gitignore": "added", "a.qmd": "added", "d/b.qmd": "added"}


def test_status_when_unavailable_returns_ok_false_and_empty_fields(tmp_path):
    plain = tmp_path / "plain"
    plain.mkdir()
    s = history.status(plain)
    assert s["ok"] is False and s["why"] and s["branch"] is None and s["head"] is None and s["changed"] == []


# ---------------------------------------------------------------------------
# the invariant
# ---------------------------------------------------------------------------

def readonly_ops():
    return {
        "checkpoint": lambda r, c: history.checkpoint(r, kind="manual", label="x", meta={"k": 1}),
        "checkpoints": lambda r, c: history.checkpoints(r),
        "get": lambda r, c: history.get(r, c.b),
        "resolve_checkpoint": lambda r, c: history.resolve(r, c.b),
        "resolve_head": lambda r, c: history.resolve(r, "HEAD"),
        "changed_head_now": lambda r, c: history.changed(r, "HEAD"),
        "changed_two_checkpoints": lambda r, c: history.changed(r, c.b, c.a),
        "changed_skip": lambda r, c: history.changed(r, c.b, None, skip=("sections",)),
        "text_at_checkpoint": lambda r, c: history.text_at(r, c.a, INTRO),
        "text_at_head": lambda r, c: history.text_at(r, "HEAD", INTRO),
        "text_at_missing": lambda r, c: history.text_at(r, "HEAD", "nope.qmd"),
        "status": lambda r, c: history.status(r),
        "available": lambda r, c: history.available(r),
        "turns": lambda r, c: history.turns(r),
        "prune": lambda r, c: history.prune(r, keep_days=0, keep_min=0),
        "undo_dry": lambda r, c: history.undo(r, c.b, c.a, dry_run=True),
        "restore_dry_checkpoint": lambda r, c: history.restore(r, c.b, dry_run=True),
        "restore_dry_head": lambda r, c: history.restore(r, "HEAD", dry_run=True),
    }


@pytest.mark.parametrize("op", sorted(readonly_ops()))
def test_read_only_functions_leave_the_authors_state_untouched(busy, op):
    first = history.checkpoint(busy, kind="turn-before", meta={"turn": "1"})
    write(busy, "manuscript.qmd", "---\ntitle: T\n---\n\nedited in the turn\n")
    last = history.checkpoint(busy, kind="turn-after", meta={"turn": "1"})
    ctx = SimpleNamespace(b=first["id"], a=last["id"])
    fn = readonly_ops()[op]
    before = snapshot(busy)
    fn(busy, ctx)
    fn(busy, ctx)
    assert snapshot(busy) == before


FIRST_USE = {
    "checkpoint": lambda r: history.checkpoint(r, kind="manual"),
    "changed_now": lambda r: history.changed(r, "HEAD"),
    "changed_two_revisions": lambda r: history.changed(r, "HEAD", "HEAD"),
    "status": lambda r: history.status(r),
    "restore_dry": lambda r: history.restore(r, "HEAD", dry_run=True),
    "undo_dry": lambda r: history.undo(r, "HEAD", "HEAD", dry_run=True),
    "checkpoints": lambda r: history.checkpoints(r),
    "prune": lambda r: history.prune(r),
}


@pytest.mark.parametrize("op", sorted(FIRST_USE))
def test_the_very_first_call_on_a_busy_paper_leaves_it_untouched(busy, op):
    before = snapshot(busy)
    FIRST_USE[op](busy)
    assert snapshot(busy) == before


def test_checkpoint_keeps_the_real_index_byte_identical_over_many_calls(busy):
    for i in range(3):
        write(busy, "notes.qmd", f"changed {i}\n")
        before = snapshot(busy)
        history.checkpoint(busy, kind="manual")
        assert snapshot(busy) == before


def test_checkpoint_with_no_real_index_does_not_create_one(tmp_path):
    repo = make_repo(tmp_path, files={"a.qmd": "a\n"}, commit=False)
    assert not (repo / ".git" / "index").exists()
    history.checkpoint(repo, kind="manual")
    assert not (repo / ".git" / "index").exists()
    assert g(repo, "symbolic-ref", "HEAD") == "refs/heads/main"


def test_real_undo_changes_only_working_files(busy):
    b, a = turn(busy, lambda: write(busy, "manuscript.qmd", "turn edit\n"))
    before = snapshot(busy, working=False)
    res = history.undo(busy, b, a)
    assert res["reverted"] == ["manuscript.qmd"]
    assert snapshot(busy, working=False) == before


def test_real_restore_changes_only_working_files(busy):
    before = snapshot(busy, working=False)
    cp = history.checkpoint(busy, kind="manual")["id"]
    write(busy, "notes.qmd", "later\n")
    res = history.restore(busy, cp)
    assert res["restored"] == ["notes.qmd"]
    assert snapshot(busy, working=False) == before
    res = history.restore(busy, "HEAD")
    assert "notes.qmd" in res["deleted"] and "sections/si/_extra.qmd" in res["restored"]
    assert snapshot(busy, working=False) == before


def test_failed_operations_leave_the_authors_state_untouched(busy):
    cp = history.checkpoint(busy, kind="manual")["id"]
    before = snapshot(busy)
    n = len(ids(busy))
    for bad in (lambda: history.get(busy, "nope"),
                lambda: history.resolve(busy, "nope"),
                lambda: history.undo(busy, cp, "nope"),
                lambda: history.undo(busy, "nope", cp),
                lambda: history.restore(busy, "nope"),
                lambda: history.restore(busy, cp, paths=["manuscript.qmd", "nowhere.qmd"]),
                lambda: history.changed(busy, "nope"),
                lambda: history.text_at(busy, "nope", "a.qmd")):
        with pytest.raises(HistoryError):
            bad()
    assert snapshot(busy) == before
    assert len(ids(busy)) == n


# ---------------------------------------------------------------------------
# checkpoint contents
# ---------------------------------------------------------------------------

def test_checkpoint_records_the_paper_as_it_is_on_disk(busy):
    cp = history.checkpoint(busy, kind="manual")
    files = tree_files(busy, cp["commit"])
    assert files == BUSY_TREE
    assert cp["tree"] == g(busy, "rev-parse", cp["commit"] + "^{tree}")
    assert "notes.qmd" in files                                   # untracked, not ignored
    assert not files & {"_output/x.pdf", "scratch.tex", "local-only.txt", "thing.globalignored"}
    assert "sections/si/_extra.qmd" not in files                  # deleted on disk
    assert "ghost.qmd" not in files                               # staged, then removed from disk


def test_checkpoint_takes_the_disk_not_the_staged_content(busy):
    cp = history.checkpoint(busy, kind="manual")
    assert blob(busy, cp["commit"], INTRO) == b"DISK\n"
    assert blob(busy, cp["commit"], "staged_only.qmd") == b"D\n"
    assert blob(busy, cp["commit"], "manuscript.qmd") == b"---\ntitle: T\n---\n\nunstaged edit\n"


def test_checkpoint_includes_a_tracked_file_that_gitignore_would_ignore(paper):
    write(paper, "_output/forced.txt", "kept\n")
    g(paper, "add", "-f", "_output/forced.txt")
    g(paper, "commit", "-qm", "force")
    write(paper, "_output/forced.txt", "kept, edited\n")
    write(paper, "_output/other.txt", "ignored\n")
    cp = history.checkpoint(paper, kind="manual")
    files = tree_files(paper, cp["commit"])
    assert "_output/forced.txt" in files and "_output/other.txt" not in files
    assert blob(paper, cp["commit"], "_output/forced.txt") == b"kept, edited\n"


def test_a_file_that_became_ignored_after_an_earlier_checkpoint_leaves_the_next_one(paper):
    write(paper, "draft.tmp", "scratch\n")
    first = history.checkpoint(paper, kind="manual")
    assert "draft.tmp" in tree_files(paper, first["commit"])
    with (paper / ".gitignore").open("a") as f:
        f.write("*.tmp\n")
    second = history.checkpoint(paper, kind="manual")
    assert "draft.tmp" not in tree_files(paper, second["commit"])


def test_checkpoints_follow_edits_deletions_and_reverts_between_calls(paper):
    t0 = history.checkpoint(paper, kind="manual")["tree"]
    write(paper, INTRO, "edited\n")
    t1 = history.checkpoint(paper, kind="manual")
    assert t1["tree"] != t0 and blob(paper, t1["commit"], INTRO) == b"edited\n"
    remove(paper, "SI.qmd")
    t2 = history.checkpoint(paper, kind="manual")
    assert "SI.qmd" not in tree_files(paper, t2["commit"])
    g(paper, "checkout", "-q", "--", "SI.qmd", INTRO)
    t3 = history.checkpoint(paper, kind="manual")
    assert t3["tree"] == t0


def test_the_private_index_is_kept_between_calls_and_is_not_the_real_one(paper):
    history.checkpoint(paper, kind="manual")
    private = Path(g(paper, "rev-parse", "--git-path", "scriptorium/index"))
    private = private if private.is_absolute() else paper / private
    assert private.is_file()
    assert private != Path(g(paper, "rev-parse", "--absolute-git-dir")) / "index"


def test_big_untracked_files_are_left_out_and_listed_sorted(paper, monkeypatch):
    monkeypatch.setattr(history, "BIG", 20)
    write(paper, "z-big.dat", "z" * 21)
    write(paper, "a-big.dat", "a" * 40)
    write(paper, "edge.dat", "e" * 20)        # exactly BIG is not larger than BIG
    write(paper, INTRO, "tracked and large " * 10)
    cp = history.checkpoint(paper, kind="manual")
    files = tree_files(paper, cp["commit"])
    assert cp["skipped"] == ["a-big.dat", "z-big.dat"]
    assert "edge.dat" in files and not files & {"a-big.dat", "z-big.dat"}
    assert INTRO in files                      # tracked files are always in
    assert history.changed(paper, "HEAD", None) == history.changed(paper, "HEAD", cp["id"])


def test_a_file_that_grew_past_the_limit_since_an_earlier_checkpoint_is_left_out(paper, monkeypatch):
    monkeypatch.setattr(history, "BIG", 20)
    write(paper, "grow.dat", "small")
    first = history.checkpoint(paper, kind="manual")
    assert "grow.dat" in tree_files(paper, first["commit"]) and first["skipped"] == []
    write(paper, "grow.dat", "g" * 100)
    second = history.checkpoint(paper, kind="manual")
    assert "grow.dat" not in tree_files(paper, second["commit"]) and second["skipped"] == ["grow.dat"]


def test_skipped_is_empty_for_an_ordinary_paper(paper):
    assert history.checkpoint(paper, kind="manual")["skipped"] == []


def test_id_time_commit_and_ref_formats(paper):
    cp = history.checkpoint(paper, kind="manual")
    assert ID_RE.match(cp["id"]) and TIME_RE.match(cp["time"])
    t = datetime.strptime(cp["id"][:15], "%Y%m%dT%H%M%S").replace(tzinfo=timezone.utc)
    assert abs((datetime.now(timezone.utc) - t).total_seconds()) < 120
    assert cp["time"] == t.strftime("%Y-%m-%dT%H:%M:%SZ")
    assert len(cp["commit"]) == 40 and len(cp["tree"]) == 40
    assert g(paper, "rev-parse", history.REF_PREFIX + cp["id"]) == cp["commit"]
    assert history.REF_PREFIX == "refs/scriptorium/checkpoints/"
    assert (cp["kind"], cp["label"], cp["meta"], cp["skipped"]) == ("manual", "", {}, [])


def test_checkpoints_in_the_same_second_get_different_ids_but_the_same_tree(paper):
    cps = [history.checkpoint(paper, kind="manual") for _ in range(6)]
    assert len({c["id"] for c in cps}) == 6
    assert len({c["commit"] for c in cps}) == 6
    assert len({c["tree"] for c in cps}) == 1
    assert cps[0]["tree"] == g(paper, "rev-parse", "HEAD^{tree}")


def test_checkpoint_parent_is_head(paper):
    cp = history.checkpoint(paper, kind="manual")
    assert g(paper, "rev-list", "--parents", "-n1", cp["commit"]).split() == [cp["commit"], g(paper, "rev-parse", "HEAD")]


def test_checkpoint_in_a_repository_with_no_commit_has_no_parent(tmp_path):
    repo = make_repo(tmp_path, files={"a.qmd": "a\n", "d/b.qmd": "b\n"}, commit=False)
    cp = history.checkpoint(repo, kind="manual")
    assert g(repo, "rev-list", "--parents", "-n1", cp["commit"]).split() == [cp["commit"]]
    assert tree_files(repo, cp["commit"]) == {"a.qmd", "d/b.qmd"}
    assert g(repo, "rev-parse", "-q", "--verify", "HEAD", check=False) == ""


def test_message_carries_the_label_or_kind_and_a_json_line(paper):
    labelled = history.checkpoint(paper, kind="turn-before", label="Before the turn", meta={"turn": "7"})
    plain = history.checkpoint(paper, kind="before-undo")
    m1 = g(paper, "log", "-1", "--format=%B", labelled["commit"]).split("\n")
    assert m1[0] == "Before the turn" and m1[1] == ""
    line = next(ln for ln in m1 if ln.startswith("scriptorium: "))
    assert json.loads(line[len("scriptorium: "):]) == {"id": labelled["id"], "kind": "turn-before",
                                                       "label": "Before the turn", "meta": {"turn": "7"}}
    assert g(paper, "log", "-1", "--format=%B", plain["commit"]).split("\n")[0] == "before-undo"


def test_kind_label_and_meta_round_trip_through_get_and_checkpoints(paper):
    meta = {"turn": "3", "files": ["a.qmd", "é.qmd"], "nested": {"x": [1, 2.5, None, True], "ü": "日本語"}, "q": 'say "hi"\\'}
    label = "Überarbeitung – 日本語 \"quoted\""
    cp = history.checkpoint(paper, kind="turn-before", label=label, meta=meta)
    assert cp["meta"] == meta and cp["label"] == label
    for rec in (history.get(paper, cp["id"]), next(c for c in history.checkpoints(paper) if c["id"] == cp["id"])):
        assert (rec["kind"], rec["label"], rec["meta"]) == ("turn-before", label, meta)
        assert rec["commit"] == cp["commit"]
        assert set(rec) == {"id", "commit", "time", "kind", "label", "meta"}


def test_each_argument_changes_what_is_recorded(paper):
    a = history.checkpoint(paper, kind="manual")
    b = history.checkpoint(paper, kind="turn-after", label="L", meta={"turn": "9"})
    ra, rb = history.get(paper, a["id"]), history.get(paper, b["id"])
    assert (ra["kind"], ra["label"], ra["meta"]) == ("manual", "", {})
    assert (rb["kind"], rb["label"], rb["meta"]) == ("turn-after", "L", {"turn": "9"})


def test_checkpoint_works_with_no_identity_anywhere_and_never_uses_the_authors(paper, tmp_path, monkeypatch):
    for k in IDENT:
        monkeypatch.delenv(k)
    for k in ("EMAIL", "GIT_AUTHOR_DATE", "GIT_COMMITTER_DATE"):
        monkeypatch.delenv(k, raising=False)
    empty = tmp_path / "empty-config"
    empty.write_text("")
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(empty))
    monkeypatch.setenv("GIT_CONFIG_SYSTEM", str(empty))
    monkeypatch.setenv("HOME", str(tmp_path / "nohome"))
    cp = history.checkpoint(paper, kind="manual")
    assert g(paper, "log", "-1", "--format=%an|%ae|%cn|%ce", cp["commit"]) == \
        "Scriptorium|scriptorium@localhost|Scriptorium|scriptorium@localhost"


def test_author_identity_is_fixed_even_when_the_author_has_one(paper):
    g(paper, "config", "user.name", "Local Person")
    g(paper, "config", "user.email", "local@example.org")
    cp = history.checkpoint(paper, kind="manual")
    assert g(paper, "log", "-1", "--format=%an|%ae|%cn|%ce", cp["commit"]) == \
        "Scriptorium|scriptorium@localhost|Scriptorium|scriptorium@localhost"


def test_checkpoint_works_in_a_repository_with_no_identity_and_no_commit(tmp_path, monkeypatch):
    for k in IDENT:
        monkeypatch.delenv(k)
    repo = make_repo(tmp_path, files={"a.qmd": "a\n"}, commit=False)
    cp = history.checkpoint(repo, kind="manual")
    assert g(repo, "log", "-1", "--format=%an", cp["commit"]) == "Scriptorium"


@pytest.mark.parametrize("committed", [True, False])
@pytest.mark.parametrize("name", NAMES)
def test_checkpoint_stores_awkward_names_exactly(tmp_path, name, committed):
    repo = make_repo(tmp_path, files={"base.qmd": "b\n", **({name: "v0\n"} if committed else {})})
    write(repo, name, "disk\n")
    cp = history.checkpoint(repo, kind="manual")
    assert tree_files(repo, cp["commit"]) == {"base.qmd", name}
    assert blob(repo, cp["commit"], name) == b"disk\n"


# ---------------------------------------------------------------------------
# checkpoints / get / resolve / prune
# ---------------------------------------------------------------------------

def test_checkpoints_is_empty_with_none(paper):
    assert history.checkpoints(paper) == []


def test_checkpoints_newest_first_and_limit(paper):
    now = datetime.now(timezone.utc).replace(microsecond=0)
    old = [plant(paper, now - timedelta(days=d), n=d) for d in (5, 3, 9)]
    new = history.checkpoint(paper, kind="manual")
    listed = history.checkpoints(paper)
    assert [c["id"] for c in listed] == [new["id"], old[1]["id"], old[0]["id"], old[2]["id"]]
    assert [c["time"] for c in listed[1:]] == [o["time"] for o in (old[1], old[0], old[2])]
    assert [c["id"] for c in history.checkpoints(paper, limit=2)] == [new["id"], old[1]["id"]]
    assert len(history.checkpoints(paper, limit=None)) == 4
    assert ids(paper) == sorted(ids(paper), reverse=True)


def test_get_returns_one_and_refuses_an_unknown_id(paper):
    cp = history.checkpoint(paper, kind="manual", label="mine")
    assert history.get(paper, cp["id"])["label"] == "mine"
    with pytest.raises(HistoryError):
        history.get(paper, "20000101T000000-ffffff")


def test_resolve_accepts_checkpoint_ids_head_tags_branches_and_shas(paper):
    head = g(paper, "rev-parse", "HEAD")
    write(paper, INTRO, "second\n")
    g(paper, "commit", "-qam", "second")
    g(paper, "tag", "sent/2026-11-05", head)
    g(paper, "tag", "-a", "-m", "annotated", "ann", head)
    g(paper, "branch", "side", head)
    tip = g(paper, "rev-parse", "HEAD")
    cp = history.checkpoint(paper, kind="manual")
    assert history.resolve(paper, cp["id"]) == cp["commit"]
    assert history.resolve(paper, "HEAD") == tip
    assert history.resolve(paper, "sent/2026-11-05") == head
    assert history.resolve(paper, "ann") == head                     # annotated tag peeled to the commit
    assert history.resolve(paper, "side") == head
    assert history.resolve(paper, "main") == tip
    assert history.resolve(paper, head) == head
    assert history.resolve(paper, head[:8]) == head


@pytest.mark.parametrize("rev", ["nonsense", "HEAD~50", "", "refs/heads/none"])
def test_resolve_refuses_what_names_nothing(paper, rev):
    with pytest.raises(HistoryError):
        history.resolve(paper, rev)


def test_resolve_refuses_a_tree(paper):
    with pytest.raises(HistoryError):
        history.resolve(paper, g(paper, "rev-parse", "HEAD^{tree}"))


def test_a_checkpoint_id_wins_over_a_branch_of_the_same_name(paper):
    cp = history.checkpoint(paper, kind="manual")
    g(paper, "branch", cp["id"], "HEAD")
    assert history.resolve(paper, cp["id"]) == cp["commit"] != g(paper, "rev-parse", "HEAD")


def test_prune_keeps_the_newest_keep_min_whatever_their_age_and_deletes_the_rest(paper):
    now = datetime.now(timezone.utc).replace(microsecond=0)
    old = [plant(paper, now - timedelta(days=40 + i), n=i) for i in range(3)]   # newest old first
    fresh = history.checkpoint(paper, kind="manual")
    assert history.prune(paper, keep_days=30, keep_min=100) == 0
    assert len(ids(paper)) == 4
    n = history.prune(paper, keep_days=30, keep_min=2)
    assert n == 2
    assert ids(paper) == [fresh["id"], old[0]["id"]]
    assert history.prune(paper, keep_days=30, keep_min=2) == 0
    assert history.prune(paper, keep_days=30, keep_min=0) == 1
    assert ids(paper) == [fresh["id"]]                              # recent, so kept by age


def test_prune_keep_days_decides_which_are_old(paper):
    now = datetime.now(timezone.utc).replace(microsecond=0)
    week = plant(paper, now - timedelta(days=7), n=1)
    forty = plant(paper, now - timedelta(days=40), n=2)
    fresh = history.checkpoint(paper, kind="manual")
    assert history.prune(paper, keep_days=30, keep_min=0) == 1
    assert ids(paper) == [fresh["id"], week["id"]]
    assert history.prune(paper, keep_days=3, keep_min=0) == 1
    assert ids(paper) == [fresh["id"]]


def test_prune_with_zero_days_deletes_all_but_keep_min(paper):
    now = datetime.now(timezone.utc).replace(microsecond=0)
    for i in range(4):
        plant(paper, now - timedelta(days=1 + i), n=i)
    assert history.prune(paper, keep_days=0, keep_min=3) == 1
    assert len(ids(paper)) == 3
    assert history.prune(paper, keep_days=0, keep_min=0) == 3
    assert ids(paper) == []


def test_prune_leaves_other_refs_alone(paper):
    g(paper, "tag", "keepme")
    g(paper, "branch", "keepbranch")
    now = datetime.now(timezone.utc).replace(microsecond=0)
    plant(paper, now - timedelta(days=90), n=1)
    before = snapshot(paper)
    assert history.prune(paper, keep_days=1, keep_min=0) == 1
    assert snapshot(paper) == before
    assert g(paper, "rev-parse", "keepme")


# ---------------------------------------------------------------------------
# changed / text_at
# ---------------------------------------------------------------------------

def test_changed_reports_states_and_line_counts_against_the_disk(paper):
    write(paper, "manuscript.qmd", "---\ntitle: T\n---\n\n{{< include sections/_intro.qmd >}}\nnew line\n")
    write(paper, "fresh.qmd", "1\n2\n3\n")
    n_si = len(read(paper, "SI.qmd").decode().splitlines())
    remove(paper, "SI.qmd")
    res = history.changed(paper, "HEAD")
    assert res == [
        {"path": "SI.qmd", "state": "deleted", "added": 0, "deleted": n_si, "binary": False},
        {"path": "fresh.qmd", "state": "added", "added": 3, "deleted": 0, "binary": False},
        {"path": "manuscript.qmd", "state": "modified", "added": 1, "deleted": 0, "binary": False},
    ]
    assert history.changed(paper, "HEAD", None) == res


def test_changed_direction_flips_between_checkpoints(paper):
    a = history.checkpoint(paper, kind="manual")["id"]
    n_intro = len(read(paper, INTRO).decode().splitlines())
    write(paper, "fresh.qmd", "1\n2\n")
    remove(paper, "SI.qmd")
    write(paper, INTRO, "only one line now\n")
    b = history.checkpoint(paper, kind="manual")["id"]
    fwd = {c["path"]: c for c in history.changed(paper, a, b)}
    back = {c["path"]: c for c in history.changed(paper, b, a)}
    assert {p: c["state"] for p, c in fwd.items()} == {"SI.qmd": "deleted", "fresh.qmd": "added", INTRO: "modified"}
    assert {p: c["state"] for p, c in back.items()} == {"SI.qmd": "added", "fresh.qmd": "deleted", INTRO: "modified"}
    assert (fwd["fresh.qmd"]["added"], fwd["fresh.qmd"]["deleted"]) == (2, 0)
    assert (back["fresh.qmd"]["added"], back["fresh.qmd"]["deleted"]) == (0, 2)
    assert (fwd[INTRO]["added"], fwd[INTRO]["deleted"]) == (1, n_intro)
    assert (back[INTRO]["added"], back[INTRO]["deleted"]) == (n_intro, 1)


def test_changed_with_no_difference_is_empty(paper):
    assert history.changed(paper, "HEAD") == []
    cp = history.checkpoint(paper, kind="manual")["id"]
    assert history.changed(paper, "HEAD", cp) == [] and history.changed(paper, cp) == []


def test_changed_marks_binary_files_with_no_counts(paper):
    write(paper, "old.bin", b"\x00\x01\x02\xff" * 8)
    g(paper, "add", "old.bin")
    g(paper, "commit", "-qm", "bin")
    write(paper, "old.bin", b"\x00\x09\x02\xff" * 8)
    write(paper, "new.bin", b"\x00\xff\x00\xfe")
    res = {c["path"]: c for c in history.changed(paper, "HEAD")}
    assert res["old.bin"] == {"path": "old.bin", "state": "modified", "added": None, "deleted": None, "binary": True}
    assert res["new.bin"] == {"path": "new.bin", "state": "added", "added": None, "deleted": None, "binary": True}


def test_changed_against_now_counts_untracked_and_never_ignored_files(busy):
    ch = {c["path"] for c in history.changed(busy, "HEAD")}
    assert "notes.qmd" in ch and "staged_only.qmd" in ch
    assert not ch & {"_output/x.pdf", "scratch.tex", "local-only.txt", "thing.globalignored", "ghost.qmd"}


def test_changed_against_now_creates_no_ref_and_no_checkpoint(busy):
    before = g(busy, "for-each-ref", "--format=%(refname) %(objectname)")
    history.changed(busy, "HEAD")
    history.changed(busy, "HEAD", None, skip=("sections",))
    assert g(busy, "for-each-ref", "--format=%(refname) %(objectname)") == before
    assert history.checkpoints(busy) == []


def test_changed_skip_matches_whole_path_components(paper):
    write(paper, "reviews/x/comments.json", "{}\n")
    write(paper, "reviews/top.json", "{}\n")
    write(paper, "reviews.qmd", "r\n")
    write(paper, "reviewsx/a.qmd", "r\n")
    write(paper, "sections/si/new.qmd", "r\n")
    paths = lambda **kw: [c["path"] for c in history.changed(paper, "HEAD", **kw)]
    assert paths() == ["reviews.qmd", "reviews/top.json", "reviews/x/comments.json", "reviewsx/a.qmd", "sections/si/new.qmd"]
    assert paths(skip=("reviews",)) == ["reviews.qmd", "reviewsx/a.qmd", "sections/si/new.qmd"]
    assert paths(skip=("reviews/x",)) == ["reviews.qmd", "reviews/top.json", "reviewsx/a.qmd", "sections/si/new.qmd"]
    assert paths(skip=("reviews.qmd", "sections/si")) == ["reviews/top.json", "reviews/x/comments.json", "reviewsx/a.qmd"]
    assert paths(skip=("reviews/x/comments.json",)) == ["reviews.qmd", "reviews/top.json", "reviewsx/a.qmd", "sections/si/new.qmd"]


def test_changed_skip_applies_between_two_revisions_too(paper):
    a = history.checkpoint(paper, kind="manual")["id"]
    write(paper, "reviews/x.json", "{}\n")
    write(paper, "other.qmd", "o\n")
    b = history.checkpoint(paper, kind="manual")["id"]
    assert [c["path"] for c in history.changed(paper, a, b, skip=("reviews",))] == ["other.qmd"]


def test_changed_has_no_rename_detection(paper):
    old = read(paper, INTRO)
    remove(paper, INTRO)
    write(paper, "sections/renamed.qmd", old)
    res = history.changed(paper, "HEAD")
    n = len(old.decode().splitlines())
    assert [(c["path"], c["state"], c["added"], c["deleted"]) for c in res] == [
        (INTRO, "deleted", 0, n), ("sections/renamed.qmd", "added", n, 0)]


def test_changed_is_sorted_by_path(paper):
    for p in ("b.qmd", "a.qmd", "Z.qmd", "a/b.qmd", "a-b.qmd", "_u.qmd"):
        write(paper, p, "x\n")
    got = [c["path"] for c in history.changed(paper, "HEAD")]
    assert got == sorted(got) and len(got) == 6


def test_changed_leaves_out_large_untracked_files_against_now(paper, monkeypatch):
    monkeypatch.setattr(history, "BIG", 10)
    write(paper, "big.dat", "b" * 50)
    write(paper, "small.dat", "s")
    assert [c["path"] for c in history.changed(paper, "HEAD")] == ["small.dat"]


@pytest.mark.parametrize("committed", [True, False])
@pytest.mark.parametrize("name", NAMES)
def test_changed_with_awkward_names(tmp_path, name, committed):
    repo = make_repo(tmp_path, files={"base.qmd": "b\n", **{d: "decoy\n" for d in DECOYS}, **({name: "v0\n"} if committed else {})})
    write(repo, name, "v1\nline2\n")
    res = history.changed(repo, "HEAD")
    assert [(c["path"], c["state"]) for c in res] == [(name, "modified" if committed else "added")]
    cp = history.checkpoint(repo, kind="manual")["id"]
    assert [c["path"] for c in history.changed(repo, "HEAD", cp)] == [name]
    assert [c["path"] for c in history.changed(repo, "HEAD", cp, skip=(name,))] == []


def test_text_at_head_checkpoint_tag_and_missing(paper):
    original = read(paper, INTRO).decode()
    g(paper, "tag", "sent/2026-11-05")
    write(paper, INTRO, "version two\n")
    write(paper, "later.qmd", "later\n")
    cp = history.checkpoint(paper, kind="manual")["id"]
    write(paper, INTRO, "version three on disk\n")
    assert history.text_at(paper, "HEAD", INTRO) == original
    assert history.text_at(paper, "sent/2026-11-05", INTRO) == original
    assert history.text_at(paper, cp, INTRO) == "version two\n"
    assert history.text_at(paper, cp, "later.qmd") == "later\n"
    assert history.text_at(paper, "HEAD", "later.qmd") is None
    assert history.text_at(paper, cp, "nope.qmd") is None


def test_text_at_non_ascii_and_invalid_bytes(paper):
    write(paper, "u.qmd", "Größe — 日本語 é\n")
    write(paper, "bad.qmd", b"ok \xff\xfe end\n")
    cp = history.checkpoint(paper, kind="manual")["id"]
    assert history.text_at(paper, cp, "u.qmd") == "Größe — 日本語 é\n"
    assert history.text_at(paper, cp, "bad.qmd") == "ok \ufffd\ufffd end\n"


def test_text_at_refuses_a_revision_that_names_nothing(paper):
    with pytest.raises(HistoryError):
        history.text_at(paper, "nonsense", INTRO)


@pytest.mark.parametrize("committed", [True, False])
@pytest.mark.parametrize("name", NAMES)
def test_text_at_with_awkward_names(tmp_path, name, committed):
    repo = make_repo(tmp_path, files={"base.qmd": "b\n", **{d: "decoy\n" for d in DECOYS}, **({name: "v0\n"} if committed else {})})
    write(repo, name, "disk\n")
    cp = history.checkpoint(repo, kind="manual")["id"]
    assert history.text_at(repo, cp, name) == "disk\n"
    assert history.text_at(repo, "HEAD", name) == ("v0\n" if committed else None)
    assert history.text_at(repo, "HEAD", "nothing-here.qmd") is None


def test_text_at_does_not_glob(tmp_path):
    repo = make_repo(tmp_path, files={"a1.qmd": "one\n", "a1x.qmd": "two\n"})
    assert history.text_at(repo, "HEAD", "a[1]*.qmd") is None
    assert history.text_at(repo, "HEAD", "*.qmd") is None
    assert history.text_at(repo, "HEAD", ":(glob)*.qmd") is None


# ---------------------------------------------------------------------------
# turns
# ---------------------------------------------------------------------------

def test_turns_pair_checkpoints_by_meta_turn(paper):
    b1 = history.checkpoint(paper, kind="turn-before", label="first", meta={"turn": "t1", "who": "claude"})
    write(paper, INTRO, "edited\n")
    a1 = history.checkpoint(paper, kind="turn-after", meta={"turn": "t1", "extra": "after"})
    b2 = history.checkpoint(paper, kind="turn-before", meta={"turn": "t2"})
    history.checkpoint(paper, kind="manual", meta={"turn": "t9"})
    history.checkpoint(paper, kind="turn-after", meta={"turn": "t8"})        # no before: not a turn
    res = {t["turn"]: t for t in history.turns(paper)}
    assert set(res) == {"t1", "t2"}
    assert res["t1"] == {"turn": "t1", "before": b1["id"], "after": a1["id"], "time": b1["time"],
                         "meta": {"turn": "t1", "who": "claude"}}
    assert res["t2"]["before"] == b2["id"] and res["t2"]["after"] is None
    assert set(res["t2"]) == {"turn", "before", "after", "time", "meta"}


def test_turns_are_newest_first_and_limited(paper):
    now = datetime.now(timezone.utc).replace(microsecond=0)
    p = {}
    for i, tid in enumerate(("t1", "t2", "t3", "t4")):
        t0 = now - timedelta(days=10 - 2 * i)
        p[tid] = plant(paper, t0, kind="turn-before", meta={"turn": tid}, n=i)
        if tid != "t4":
            plant(paper, t0 + timedelta(minutes=5), kind="turn-after", meta={"turn": tid}, n=100 + i)
    res = history.turns(paper)
    assert [t["turn"] for t in res] == ["t4", "t3", "t2", "t1"]
    assert res[0]["after"] is None and all(t["after"] for t in res[1:])
    assert [t["before"] for t in res] == [p[t]["id"] for t in ("t4", "t3", "t2", "t1")]
    assert [t["time"] for t in res] == [p[t]["time"] for t in ("t4", "t3", "t2", "t1")]
    assert [t["turn"] for t in history.turns(paper, limit=2)] == ["t4", "t3"]
    assert history.turns(paper, limit=None) == res


def test_turns_is_empty_with_no_checkpoints(paper):
    assert history.turns(paper) == []


# ---------------------------------------------------------------------------
# undo
# ---------------------------------------------------------------------------

def test_undo_reverts_a_modified_file_and_can_itself_be_taken_back(paper):
    original = read(paper, INTRO)
    b, a = turn(paper, lambda: write(paper, INTRO, "assistant rewrote this\n"))
    n = len(ids(paper))
    res = history.undo(paper, b, a)
    assert res["reverted"] == [INTRO] and res["already"] == res["conflicts"] == res["protected"] == []
    assert read(paper, INTRO) == original
    assert set(res) == {"reverted", "already", "conflicts", "protected", "checkpoint"}
    rec = history.get(paper, res["checkpoint"])
    assert rec["kind"] == "before-undo" and len(ids(paper)) == n + 1
    assert history.text_at(paper, res["checkpoint"], INTRO) == "assistant rewrote this\n"
    before_files = disk(paper)[0]
    out = history.restore(paper, res["checkpoint"])
    assert read(paper, INTRO) == b"assistant rewrote this\n" and out["restored"] == [INTRO]
    assert history.restore(paper, res["checkpoint"])["restored"] == []
    assert {k: v for k, v in disk(paper)[0].items() if k != INTRO} == {k: v for k, v in before_files.items() if k != INTRO}


def test_undo_deletes_a_file_the_turn_created_and_the_folders_it_emptied(paper):
    write(paper, "keep/mine.qmd", "mine\n")

    def edit():
        write(paper, "newdir/sub/f.qmd", "created\n")
        write(paper, "keep/f.qmd", "created\n")
        write(paper, "sections/g.qmd", "created\n")

    b, a = turn(paper, edit)
    res = history.undo(paper, b, a)
    assert res["reverted"] == ["keep/f.qmd", "newdir/sub/f.qmd", "sections/g.qmd"]
    assert not (paper / "newdir").exists()                       # emptied, all the way up
    assert (paper / "keep" / "mine.qmd").is_file() and not (paper / "keep" / "f.qmd").exists()
    assert (paper / "sections").is_dir() and paper.is_dir()


def test_undo_brings_back_a_file_the_turn_deleted_even_in_a_deleted_folder(paper):
    si, extra = read(paper, "SI.qmd"), read(paper, "sections/si/_extra.qmd")

    def edit():
        remove(paper, "SI.qmd")
        shutil.rmtree(paper / "sections" / "si")

    b, a = turn(paper, edit)
    res = history.undo(paper, b, a)
    assert res["reverted"] == ["SI.qmd", "sections/si/_extra.qmd"]
    assert read(paper, "SI.qmd") == si and read(paper, "sections/si/_extra.qmd") == extra


def test_undo_leaves_a_file_the_author_edited_since_and_still_reverts_the_rest(paper):
    mine = b"the author's later edit, with \xff bytes\n"
    other = read(paper, "manuscript.qmd")

    def edit():
        write(paper, INTRO, "assistant\n")
        write(paper, "manuscript.qmd", "assistant too\n")
        write(paper, "created.qmd", "assistant new\n")
        remove(paper, "SI.qmd")
        write(paper, "sections/si/_extra.qmd", "assistant\n")

    b, a = turn(paper, edit)
    write(paper, INTRO, mine)                                    # edited after the turn
    write(paper, "created.qmd", "author kept it and changed it\n")
    write(paper, "SI.qmd", "author recreated it differently\n")
    remove(paper, "sections/si/_extra.qmd")                      # author deleted a file the turn modified
    res = history.undo(paper, b, a)
    assert res["conflicts"] == sorted(["SI.qmd", INTRO, "created.qmd", "sections/si/_extra.qmd"])
    assert res["reverted"] == ["manuscript.qmd"]
    assert read(paper, INTRO) == mine
    assert read(paper, "created.qmd") == b"author kept it and changed it\n"
    assert read(paper, "SI.qmd") == b"author recreated it differently\n"
    assert read(paper, "sections/si/_extra.qmd") is None
    assert read(paper, "manuscript.qmd") == other
    assert history.get(paper, res["checkpoint"])["kind"] == "before-undo"


def test_undo_reports_a_file_already_back_at_its_old_state_and_takes_no_checkpoint(paper):
    original = read(paper, INTRO)
    b, a = turn(paper, lambda: (write(paper, INTRO, "assistant\n"), write(paper, "new.qmd", "n\n"),
                                remove(paper, "SI.qmd")))
    si = g(paper, "show", "HEAD:SI.qmd", raw=True).encode()
    write(paper, INTRO, original)
    remove(paper, "new.qmd")
    write(paper, "SI.qmd", si)
    n = len(ids(paper))
    res = history.undo(paper, b, a)
    assert res == {"reverted": [], "already": sorted([INTRO, "SI.qmd", "new.qmd"]), "conflicts": [],
                   "protected": [], "checkpoint": None}
    assert len(ids(paper)) == n


def test_undo_with_nothing_to_revert_has_no_checkpoint(paper):
    b, a = turn(paper, lambda: None)
    n = len(ids(paper))
    assert history.undo(paper, b, a) == {"reverted": [], "already": [], "conflicts": [], "protected": [], "checkpoint": None}
    assert len(ids(paper)) == n


def test_undo_paths_limits_what_is_reverted_and_ignores_paths_that_did_not_change(paper):
    def edit():
        write(paper, INTRO, "a\n")
        write(paper, "manuscript.qmd", "m\n")
        write(paper, "SI.qmd", "s\n")

    b, a = turn(paper, edit)
    res = history.undo(paper, b, a, paths=["manuscript.qmd", "_authors.yml", "never-existed.qmd"])
    assert res["reverted"] == ["manuscript.qmd"] and res["conflicts"] == [] and res["already"] == []
    assert read(paper, INTRO) == b"a\n" and read(paper, "SI.qmd") == b"s\n"
    assert read(paper, "manuscript.qmd") != b"m\n"
    none = history.undo(paper, b, a, paths=["_authors.yml"])
    assert none["reverted"] == [] and none["checkpoint"] is None


def test_undo_paths_can_report_conflicts_only_for_the_paths_asked(paper):
    b, a = turn(paper, lambda: (write(paper, INTRO, "a\n"), write(paper, "SI.qmd", "s\n")))
    write(paper, INTRO, "author\n")
    write(paper, "SI.qmd", "author too\n")
    res = history.undo(paper, b, a, paths=[INTRO])
    assert res["conflicts"] == [INTRO] and res["reverted"] == [] and res["checkpoint"] is None


def test_undo_protect_keeps_files_untouched_and_lists_them(paper):
    def edit():
        write(paper, "reviews/x/comments.json", "turn\n")
        write(paper, "reviews/new.json", "turn\n")
        write(paper, "reviews.qmd", "not under the folder\n")
        write(paper, INTRO, "turn\n")

    b, a = turn(paper, edit)
    write(paper, "reviews/x/comments.json", "author changed a protected file\n")
    res = history.undo(paper, b, a, protect=("reviews",))
    assert res["protected"] == ["reviews/new.json", "reviews/x/comments.json"]
    assert res["conflicts"] == []
    assert sorted(res["reverted"]) == ["reviews.qmd", INTRO]
    assert read(paper, "reviews/x/comments.json") == b"author changed a protected file\n"
    assert read(paper, "reviews/new.json") == b"turn\n"
    assert read(paper, "reviews.qmd") is None
    without = history.undo(paper, b, a, dry_run=True)
    assert without["protected"] == [] and "reviews/new.json" in without["reverted"] + without["conflicts"]


def test_undo_with_only_protected_paths_takes_no_checkpoint_and_writes_nothing(paper):
    b, a = turn(paper, lambda: write(paper, "reviews/x.json", "t\n"))
    n = len(ids(paper))
    res = history.undo(paper, b, a, protect=("reviews",))
    assert res["protected"] == ["reviews/x.json"] and res["checkpoint"] is None and len(ids(paper)) == n
    assert read(paper, "reviews/x.json") == b"t\n"


def test_undo_keeps_the_authors_later_edits_to_other_files(paper):
    b, a = turn(paper, lambda: write(paper, INTRO, "assistant\n"))
    write(paper, "SI.qmd", "author edit after the turn\n")
    write(paper, "mine.qmd", "author's new file\n")
    remove(paper, "_authors.yml")
    history.undo(paper, b, a)
    assert read(paper, "SI.qmd") == b"author edit after the turn\n"
    assert read(paper, "mine.qmd") == b"author's new file\n"
    assert read(paper, "_authors.yml") is None


def test_undo_never_touches_ignored_files_or_large_untracked_ones(paper, monkeypatch):
    monkeypatch.setattr(history, "BIG", 60)
    write(paper, "_output/x.pdf", "ignored, before\n")

    def edit():
        write(paper, "_output/x.pdf", "ignored, changed in the turn\n")
        write(paper, "_output/new.pdf", "ignored, created in the turn\n")
        write(paper, "huge.dat", "h" * 100)
        write(paper, "small.dat", "s")
        write(paper, "scratch.tex", "ignored\n")

    b, a = turn(paper, edit)
    res = history.undo(paper, b, a)
    assert res["reverted"] == ["small.dat"]
    assert read(paper, "_output/x.pdf") == b"ignored, changed in the turn\n"
    assert read(paper, "_output/new.pdf") is not None and read(paper, "huge.dat") is not None
    assert read(paper, "scratch.tex") is not None
    assert history.undo(paper, b, a, dry_run=True)["reverted"] == []


def test_undo_dry_run_reports_the_same_lists_and_writes_nothing(busy):
    def edit():
        write(busy, "manuscript.qmd", "turn\n")
        write(busy, "turn-new.qmd", "turn\n")
        write(busy, "sections/_intro.qmd", "turn\n")

    b, a = turn(busy, edit)
    write(busy, INTRO, "author after\n")
    n = len(ids(busy))
    before = snapshot(busy)
    dry = history.undo(busy, b, a, dry_run=True)
    assert snapshot(busy) == before and len(ids(busy)) == n
    assert dry["checkpoint"] is None
    real = history.undo(busy, b, a)
    assert real["checkpoint"] is not None
    assert {k: v for k, v in real.items() if k != "checkpoint"} == {k: v for k, v in dry.items() if k != "checkpoint"}
    assert dry["reverted"] == ["manuscript.qmd", "turn-new.qmd"] and dry["conflicts"] == [INTRO]


def test_undo_takes_the_state_before_undoing_in_its_checkpoint(paper):
    b, a = turn(paper, lambda: (write(paper, INTRO, "after\n"), write(paper, "new.qmd", "n\n")))
    write(paper, "SI.qmd", "author later\n")
    res = history.undo(paper, b, a)
    cp = res["checkpoint"]
    assert history.text_at(paper, cp, INTRO) == "after\n"
    assert history.text_at(paper, cp, "new.qmd") == "n\n"
    assert history.text_at(paper, cp, "SI.qmd") == "author later\n"
    assert history.text_at(paper, b, INTRO) == read(paper, INTRO).decode()


def test_undo_works_between_any_two_revisions(paper):
    original = read(paper, INTRO)
    write(paper, INTRO, "second commit\n")
    g(paper, "commit", "-qam", "second")
    second = g(paper, "rev-parse", "HEAD")
    res = history.undo(paper, "HEAD~1", "HEAD")
    assert res["reverted"] == [INTRO] and read(paper, INTRO) == original
    assert history.undo(paper, second, second)["reverted"] == []


def test_undo_in_a_repository_with_no_commit(tmp_path):
    repo = make_repo(tmp_path, files={"a.qmd": "v1\n"}, commit=False)
    b, a = turn(repo, lambda: (write(repo, "a.qmd", "v2\n"), write(repo, "b/c.qmd", "new\n")))
    res = history.undo(repo, b, a)
    assert res["reverted"] == ["a.qmd", "b/c.qmd"] and read(repo, "a.qmd") == b"v1\n" and not (repo / "b").exists()
    commit = history.get(repo, res["checkpoint"])["commit"]
    assert g(repo, "rev-list", "--parents", "-n1", commit).split() == [commit]
    history.restore(repo, res["checkpoint"])
    assert read(repo, "a.qmd") == b"v2\n"


@pytest.mark.parametrize("name", NAMES)
def test_undo_a_modified_awkward_name(tmp_path, name):
    repo = make_repo(tmp_path, files={"base.qmd": "b\n", name: "v0\n", **{d: "decoy v0\n" for d in DECOYS}})

    def edit():
        write(repo, name, "v1\n")
        for d in DECOYS:
            write(repo, d, "decoy v1\n")

    b, a = turn(repo, edit)
    res = history.undo(repo, b, a, paths=[name])
    assert res["reverted"] == [name] and res["conflicts"] == res["already"] == []
    assert read(repo, name) == b"v0\n"
    assert all(read(repo, d) == b"decoy v1\n" for d in DECOYS)
    rest = history.undo(repo, b, a)
    assert rest["reverted"] == sorted(DECOYS) and rest["already"] == [name]
    assert history.undo(repo, b, a, protect=(name,), dry_run=True)["protected"] == [name]


@pytest.mark.parametrize("name", NAMES)
def test_undo_a_created_awkward_name(tmp_path, name):
    repo = make_repo(tmp_path, files={"base.qmd": "b\n", **{d: "decoy v0\n" for d in DECOYS}})

    def edit():
        write(repo, name, "new\n")
        for d in DECOYS:
            write(repo, d, "decoy v1\n")

    b, a = turn(repo, edit)
    res = history.undo(repo, b, a, paths=[name])
    assert res["reverted"] == [name]
    assert read(repo, name) is None
    if "/" in name:
        assert not (repo / name.split("/")[0]).exists()
    assert all(read(repo, d) == b"decoy v1\n" for d in DECOYS)


@pytest.mark.parametrize("name", NAMES)
def test_undo_a_deleted_awkward_name(tmp_path, name):
    repo = make_repo(tmp_path, files={"base.qmd": "b\n", name: "v0\n", **{d: "decoy v0\n" for d in DECOYS}})

    def edit():
        remove(repo, name)
        for d in DECOYS:
            write(repo, d, "decoy v1\n")

    b, a = turn(repo, edit)
    res = history.undo(repo, b, a, paths=[name])
    assert res["reverted"] == [name] and read(repo, name) == b"v0\n"
    assert all(read(repo, d) == b"decoy v1\n" for d in DECOYS)


@pytest.mark.parametrize("name", NAMES)
def test_undo_conflict_on_an_awkward_name_leaves_it_untouched(tmp_path, name):
    repo = make_repo(tmp_path, files={"base.qmd": "b\n", name: "v0\n"})
    b, a = turn(repo, lambda: write(repo, name, "v1\n"))
    write(repo, name, "author\n")
    res = history.undo(repo, b, a)
    assert res["conflicts"] == [name] and read(repo, name) == b"author\n"


# ---------------------------------------------------------------------------
# restore
# ---------------------------------------------------------------------------

def test_restore_the_whole_paper_to_a_checkpoint(paper):
    write(paper, "keep.qmd", "kept\n")
    cp = history.checkpoint(paper, kind="manual")["id"]
    state = disk(paper)[0]
    write(paper, INTRO, "changed since\n")
    write(paper, "created-since/deep/f.qmd", "new\n")
    remove(paper, "SI.qmd")
    write(paper, "_output/x.pdf", "ignored\n")
    n = len(ids(paper))
    pre = disk(paper)[0]
    res = history.restore(paper, cp)
    assert res["restored"] == ["SI.qmd", INTRO] and res["deleted"] == ["created-since/deep/f.qmd"]
    assert res["protected"] == [] and set(res) == {"restored", "deleted", "protected", "checkpoint"}
    assert not (paper / "created-since").exists()
    after = disk(paper)[0]
    assert {k: v for k, v in after.items() if k != "_output/x.pdf"} == {k: v for k, v in state.items() if k != "_output/x.pdf"}
    assert after["_output/x.pdf"] == b"ignored\n"
    rec = history.get(paper, res["checkpoint"])
    assert rec["kind"] == "before-restore" and len(ids(paper)) == n + 1
    history.restore(paper, res["checkpoint"])
    assert disk(paper)[0] == pre


def test_restore_the_whole_paper_to_head(busy):
    ignored = {p: read(busy, p) for p in ("_output/x.pdf", "scratch.tex", "local-only.txt", "thing.globalignored")}
    res = history.restore(busy, "HEAD")
    assert res["deleted"] == ["notes.qmd", "staged_only.qmd"]
    assert {"manuscript.qmd", INTRO, "sections/si/_extra.qmd"} <= set(res["restored"])
    for p in ("manuscript.qmd", INTRO, "sections/si/_extra.qmd", "SI.qmd", "_authors.yml"):
        assert read(busy, p) == g(busy, "show", f"HEAD:{p}", raw=True).encode()
    assert not (busy / "notes.qmd").exists()
    assert {p: read(busy, p) for p in ignored} == ignored
    assert history.changed(busy, "HEAD") == []


def test_restore_to_a_tag_and_a_sha(paper):
    original = read(paper, INTRO)
    g(paper, "tag", "sent/2026-11-05")
    sha = g(paper, "rev-parse", "HEAD")
    write(paper, INTRO, "now\n")
    assert history.restore(paper, "sent/2026-11-05")["restored"] == [INTRO] and read(paper, INTRO) == original
    write(paper, INTRO, "now\n")
    assert history.restore(paper, sha)["restored"] == [INTRO]


def test_restore_given_paths_touches_only_those(paper):
    cp = history.checkpoint(paper, kind="manual")["id"]
    write(paper, INTRO, "changed\n")
    write(paper, "manuscript.qmd", "changed\n")
    write(paper, "extra.qmd", "created\n")
    remove(paper, "SI.qmd")
    res = history.restore(paper, cp, paths=[INTRO, "extra.qmd", "SI.qmd"])
    assert res["restored"] == ["SI.qmd", INTRO] and res["deleted"] == ["extra.qmd"]
    assert read(paper, "manuscript.qmd") == b"changed\n"
    res = history.restore(paper, cp, paths=["manuscript.qmd"])
    assert res["restored"] == ["manuscript.qmd"] and res["deleted"] == []


def test_restore_files_already_identical_are_in_neither_list_and_take_no_checkpoint(paper):
    cp = history.checkpoint(paper, kind="manual")["id"]
    n = len(ids(paper))
    res = history.restore(paper, cp)
    assert res == {"restored": [], "deleted": [], "protected": [], "checkpoint": None}
    assert history.restore(paper, cp, paths=[INTRO, "manuscript.qmd"]) == res
    assert len(ids(paper)) == n


def test_restore_refuses_a_path_that_exists_nowhere_and_names_it(paper):
    cp = history.checkpoint(paper, kind="manual")["id"]
    write(paper, INTRO, "changed\n")
    with pytest.raises(HistoryError) as e:
        history.restore(paper, cp, paths=["nowhere.qmd"])
    assert "nowhere.qmd" in e.value.code
    assert read(paper, INTRO) == b"changed\n"
    with pytest.raises(HistoryError):
        history.restore(paper, cp, paths=[INTRO, "nowhere.qmd"])
    assert read(paper, INTRO) == b"changed\n"            # nothing was written before the refusal
    assert len(ids(paper)) == 1


def test_restore_refuses_an_unknown_revision(paper):
    with pytest.raises(HistoryError):
        history.restore(paper, "no-such-rev")


def test_restore_protect_keeps_files_untouched_whatever_rev_says(paper):
    cp = history.checkpoint(paper, kind="manual")["id"]
    write(paper, "reviews/x/c.json", "created since\n")
    write(paper, INTRO, "changed\n")
    res = history.restore(paper, cp, protect=("reviews",))
    assert res["protected"] == ["reviews/x/c.json"] and res["deleted"] == [] and res["restored"] == [INTRO]
    assert read(paper, "reviews/x/c.json") == b"created since\n"
    unprot = history.restore(paper, cp, dry_run=True)
    assert unprot["deleted"] == ["reviews/x/c.json"] and unprot["protected"] == []


def test_restore_protect_with_given_paths_lists_them_and_writes_nothing(paper):
    cp = history.checkpoint(paper, kind="manual")["id"]
    write(paper, INTRO, "changed\n")
    n = len(ids(paper))
    res = history.restore(paper, cp, paths=[INTRO], protect=("sections",))
    assert res["protected"] == [INTRO] and res["restored"] == [] and res["checkpoint"] is None
    assert read(paper, INTRO) == b"changed\n" and len(ids(paper)) == n


def test_restore_protected_reviews_with_a_file_deleted_since(paper):
    write(paper, "reviews/x.json", "kept\n")
    cp = history.checkpoint(paper, kind="manual")["id"]
    remove(paper, "reviews/x.json")
    res = history.restore(paper, cp, protect=("reviews",))
    assert res["protected"] == ["reviews/x.json"] and res["restored"] == [] and not (paper / "reviews" / "x.json").exists()


def test_restore_dry_run_reports_and_writes_nothing(busy):
    cp = history.checkpoint(busy, kind="manual")["id"]
    write(busy, "notes.qmd", "later\n")
    write(busy, "new-since.qmd", "later\n")
    n = len(ids(busy))
    before = snapshot(busy)
    dry = history.restore(busy, cp, dry_run=True)
    assert snapshot(busy) == before and len(ids(busy)) == n
    assert dry["checkpoint"] is None and dry["restored"] == ["notes.qmd"] and dry["deleted"] == ["new-since.qmd"]
    real = history.restore(busy, cp)
    assert {k: v for k, v in real.items() if k != "checkpoint"} == {k: v for k, v in dry.items() if k != "checkpoint"}
    assert real["checkpoint"] is not None


def test_restore_deletes_the_emptied_folders_but_not_the_paper(paper):
    cp = history.checkpoint(paper, kind="manual")["id"]
    write(paper, "only/here/f.qmd", "x\n")
    history.restore(paper, cp)
    assert not (paper / "only").exists() and paper.is_dir()


def test_restore_does_not_follow_a_stale_private_index(paper):
    """Checkpoint, edit, restore, then checkpoint again: the next snapshot is the restored paper."""
    first = history.checkpoint(paper, kind="manual")
    write(paper, INTRO, "scribble\n")
    history.restore(paper, first["id"])
    again = history.checkpoint(paper, kind="manual")
    assert again["tree"] == first["tree"]


@pytest.mark.parametrize("name", NAMES)
def test_restore_a_modified_awkward_name(tmp_path, name):
    repo = make_repo(tmp_path, files={"base.qmd": "b\n", name: "v0\n", **{d: "decoy v0\n" for d in DECOYS}})
    cp = history.checkpoint(repo, kind="manual")["id"]
    write(repo, name, "v1\n")
    for d in DECOYS:
        write(repo, d, "decoy v1\n")
    res = history.restore(repo, cp, paths=[name])
    assert res["restored"] == [name] and res["deleted"] == []
    assert read(repo, name) == b"v0\n" and all(read(repo, d) == b"decoy v1\n" for d in DECOYS)
    rest = history.restore(repo, cp, protect=(name,))
    assert rest["restored"] == sorted(DECOYS)
    write(repo, name, "v2\n")
    prot = history.restore(repo, cp, protect=(name,))
    assert prot["protected"] == [name] and read(repo, name) == b"v2\n"


@pytest.mark.parametrize("name", NAMES)
def test_restore_deletes_an_awkward_name_created_since(tmp_path, name):
    repo = make_repo(tmp_path, files={"base.qmd": "b\n", **{d: "decoy v0\n" for d in DECOYS}})
    cp = history.checkpoint(repo, kind="manual")["id"]
    write(repo, name, "new\n")
    for d in DECOYS:
        write(repo, d, "decoy v1\n")
    res = history.restore(repo, cp, paths=[name])
    assert res["deleted"] == [name] and res["restored"] == [] and read(repo, name) is None
    assert all(read(repo, d) == b"decoy v1\n" for d in DECOYS)
    if "/" in name:
        assert not (repo / name.split("/")[0]).exists()


@pytest.mark.parametrize("name", NAMES)
def test_restore_recreates_an_awkward_name_deleted_since(tmp_path, name):
    repo = make_repo(tmp_path, files={"base.qmd": "b\n", name: "v0\n", **{d: "decoy v0\n" for d in DECOYS}})
    cp = history.checkpoint(repo, kind="manual")["id"]
    remove(repo, name)
    for d in DECOYS:
        write(repo, d, "decoy v1\n")
    res = history.restore(repo, cp, paths=[name])
    assert res["restored"] == [name] and read(repo, name) == b"v0\n"
    assert all(read(repo, d) == b"decoy v1\n" for d in DECOYS)


# ---------------------------------------------------------------------------
# the command line
# ---------------------------------------------------------------------------

def cli(capsys, *argv):
    """(status, stdout, stderr), whether main returns or ends the process."""
    capsys.readouterr()
    try:
        rc = history.main(list(argv))
    except SystemExit as e:
        out = capsys.readouterr()
        if isinstance(e.code, str):
            return 1, out.out, out.err + e.code
        return int(e.code or 0), out.out, out.err
    out = capsys.readouterr()
    return rc, out.out, out.err


def jcli(capsys, *argv):
    rc, out, err = cli(capsys, *argv)
    assert rc == 0, err
    return json.loads(out)


def test_cli_status_json(paper, capsys):
    write(paper, "new.qmd", "n\n")
    out = jcli(capsys, "status", "--json")
    assert out == json.loads(json.dumps(history.status(paper)))
    assert out["ok"] and out["branch"] == "main" and [c["path"] for c in out["changed"]] == ["new.qmd"]


def test_cli_status_plain_succeeds(paper, capsys):
    rc, out, _ = cli(capsys, "status")
    assert rc == 0 and out.strip()


def test_cli_checkpoint_label_and_list_json(paper, capsys):
    out = jcli(capsys, "checkpoint", "--label", "before lunch", "--json")
    assert ID_RE.match(out["id"])
    rec = history.get(paper, out["id"])
    assert rec["kind"] == "manual" and rec["label"] == "before lunch"
    jcli(capsys, "checkpoint", "--json")
    listed = jcli(capsys, "list", "--json")
    assert listed == json.loads(json.dumps(history.checkpoints(paper)))
    assert len(listed) == 2 and listed[0]["id"] != listed[1]["id"]
    assert len(jcli(capsys, "list", "-n", "1", "--json")) == 1
    rc, out, _ = cli(capsys, "list")
    assert rc == 0 and rec["id"] in out


def test_cli_list_with_no_checkpoints(paper, capsys):
    assert jcli(capsys, "list", "--json") == []
    assert cli(capsys, "list")[0] == 0


def test_cli_turns_json(paper, capsys):
    b, a = turn(paper, lambda: write(paper, INTRO, "x\n"), tid="t1")
    out = jcli(capsys, "turns", "--json")
    assert out == json.loads(json.dumps(history.turns(paper)))
    assert out[0]["before"] == b and out[0]["after"] == a
    assert len(jcli(capsys, "turns", "-n", "1", "--json")) == 1


def test_cli_changed_with_one_and_two_revisions(paper, capsys):
    a = history.checkpoint(paper, kind="manual")["id"]
    write(paper, "new.qmd", "n\n")
    b = history.checkpoint(paper, kind="manual")["id"]
    write(paper, "newer.qmd", "n\n")
    assert [c["path"] for c in jcli(capsys, "changed", a, "--json")] == ["new.qmd", "newer.qmd"]
    assert jcli(capsys, "changed", a, b, "--json") == json.loads(json.dumps(history.changed(paper, a, b)))
    assert [c["path"] for c in jcli(capsys, "changed", a, b, "--json")] == ["new.qmd"]
    rc, out, _ = cli(capsys, "changed", a, b)
    assert rc == 0 and "new.qmd" in out


def test_cli_show_prints_the_text_and_fails_for_a_missing_file(paper, capsys):
    rc, out, _ = cli(capsys, "show", "HEAD", INTRO)
    assert rc == 0 and out.rstrip("\n") == read(paper, INTRO).decode().rstrip("\n")
    rc, out, err = cli(capsys, "show", "HEAD", "nope.qmd")
    assert rc == 1 and (err.strip() or out.strip())


def test_cli_undo_with_no_arguments_picks_the_newest_finished_turn(paper, capsys):
    original = read(paper, INTRO)
    turn(paper, lambda: write(paper, INTRO, "assistant\n"), tid="t1")
    time_gap = history.checkpoint(paper, kind="turn-before", meta={"turn": "t2"})     # unfinished, and newer
    assert time_gap["id"]
    rc, out, _ = cli(capsys, "undo")
    assert rc == 0 and INTRO in out
    assert read(paper, INTRO) == original


def test_cli_undo_with_no_turn_at_all_ends_with_a_message(paper, capsys):
    history.checkpoint(paper, kind="turn-before", meta={"turn": "only-before"})
    rc, out, err = cli(capsys, "undo")
    assert rc == 1 and err.strip()
    with pytest.raises(SystemExit) as e:
        history.main(["undo"])
    assert isinstance(e.value.code, str) and e.value.code


def test_cli_undo_dry_run_json_prints_the_result_and_writes_nothing(paper, capsys):
    turn(paper, lambda: (write(paper, INTRO, "assistant\n"), write(paper, "new.qmd", "n\n")))
    n = len(ids(paper))
    before = snapshot(paper)
    out = jcli(capsys, "undo", "--dry-run", "--json")
    assert out == {"reverted": ["new.qmd", INTRO], "already": [], "conflicts": [], "protected": [], "checkpoint": None}
    assert snapshot(paper) == before and len(ids(paper)) == n


def test_cli_undo_by_turn_by_revisions_and_by_paths(paper, capsys):
    original = read(paper, INTRO)
    b1, a1 = turn(paper, lambda: (write(paper, INTRO, "one\n"), write(paper, "SI.qmd", "one\n")), tid="t1")
    b2, a2 = turn(paper, lambda: write(paper, "manuscript.qmd", "two\n"), tid="t2")
    out = jcli(capsys, "undo", "--turn", "t1", "--json", "--", INTRO)
    assert out["reverted"] == [INTRO] and read(paper, INTRO) == original and read(paper, "SI.qmd") == b"one\n"
    out = jcli(capsys, "undo", b2, a2, "--json")
    assert out["reverted"] == ["manuscript.qmd"]
    out = jcli(capsys, "undo", b1, a1, "--json", "--", "SI.qmd")
    assert out["reverted"] == ["SI.qmd"] and out["checkpoint"]


def test_cli_undo_plain_summary_names_reverted_and_conflicting_files(paper, capsys):
    turn(paper, lambda: (write(paper, INTRO, "assistant\n"), write(paper, "manuscript.qmd", "assistant\n")))
    write(paper, INTRO, "author\n")
    rc, out, _ = cli(capsys, "undo")
    assert rc == 0 and "manuscript.qmd" in out and INTRO in out
    assert read(paper, INTRO) == b"author\n"


def test_cli_undo_and_restore_leave_the_reviews_folder_alone(paper, capsys):
    base = history.checkpoint(paper, kind="manual")["id"]

    def edit():
        write(paper, "reviews/x/comments.json", "assistant\n")
        write(paper, INTRO, "assistant\n")

    turn(paper, edit)
    out = jcli(capsys, "undo", "--json")
    assert out["reverted"] == [INTRO] and out["protected"] == ["reviews/x/comments.json"]
    assert read(paper, "reviews/x/comments.json") == b"assistant\n"
    out = jcli(capsys, "restore", base, "--json")
    assert "reviews/x/comments.json" not in out["deleted"] and out["protected"] == ["reviews/x/comments.json"]
    assert read(paper, "reviews/x/comments.json") == b"assistant\n"


def test_cli_restore_with_paths_and_json(paper, capsys):
    cp = history.checkpoint(paper, kind="manual")["id"]
    write(paper, INTRO, "x\n")
    write(paper, "manuscript.qmd", "y\n")
    out = jcli(capsys, "restore", cp, "--json", "--", INTRO)
    assert set(out) == {"restored", "deleted", "protected", "checkpoint"}
    assert out["restored"] == [INTRO] and out["checkpoint"]
    assert read(paper, "manuscript.qmd") == b"y\n"
    rc, text, _ = cli(capsys, "restore", cp)
    assert rc == 0 and "manuscript.qmd" in text and read(paper, "manuscript.qmd") != b"y\n"


def test_cli_restore_dry_run_json_writes_nothing(paper, capsys):
    cp = history.checkpoint(paper, kind="manual")["id"]
    write(paper, INTRO, "x\n")
    before = snapshot(paper)
    out = jcli(capsys, "restore", cp, "--dry-run", "--json")
    assert out == {"restored": [INTRO], "deleted": [], "protected": [], "checkpoint": None}
    assert snapshot(paper) == before


def test_cli_restore_with_an_awkward_path_after_dashes(paper, capsys):
    write(paper, "-n.qmd", "v0\n")
    cp = history.checkpoint(paper, kind="manual")["id"]
    write(paper, "-n.qmd", "v1\n")
    out = jcli(capsys, "restore", cp, "--json", "--", "-n.qmd")
    assert out["restored"] == ["-n.qmd"] and read(paper, "-n.qmd") == b"v0\n"


def test_cli_a_history_error_ends_the_process_with_its_message(paper, capsys):
    with pytest.raises(SystemExit) as e:
        history.main(["restore", "nonsense-revision"])
    assert isinstance(e.value.code, str) and e.value.code
    with pytest.raises(SystemExit) as e:
        history.main(["restore", history.checkpoint(paper, kind="manual")["id"], "--", "nowhere.qmd"])
    assert "nowhere.qmd" in e.value.code


# ---------------------------------------------------------------------------
# Git LFS
# ---------------------------------------------------------------------------

@pytest.fixture
def lfs_repo(tmp_path):
    repo = tmp_path / "lfs"
    repo.mkdir()
    g(repo, "init", "-q", "-b", "main")
    g(repo, "lfs", "install", "--local")
    write(repo, ".gitattributes", "*.bin filter=lfs diff=lfs merge=lfs -text\n")
    write(repo, "data.bin", "real bytes v1\n")
    write(repo, "note.qmd", "plain\n")
    g(repo, "add", "-A")
    g(repo, "commit", "-qm", "lfs")
    return repo


@needs_lfs
def test_lfs_available_is_ok_when_git_lfs_works(lfs_repo):
    assert history.available(lfs_repo)["ok"] is True


@needs_lfs
def test_lfs_modified_file_is_checkpointed_and_restore_brings_back_real_bytes(lfs_repo):
    write(lfs_repo, "data.bin", "real bytes v2, edited on disk\n")
    cp = history.checkpoint(lfs_repo, kind="manual")["id"]
    assert history.text_at(lfs_repo, cp, "data.bin") == "real bytes v2, edited on disk\n"
    assert history.text_at(lfs_repo, "HEAD", "data.bin") == "real bytes v1\n"
    assert "data.bin" in {c["path"] for c in history.changed(lfs_repo, "HEAD", cp)}
    write(lfs_repo, "data.bin", "something else entirely\n")
    res = history.restore(lfs_repo, cp, paths=["data.bin"])
    assert res["restored"] == ["data.bin"]
    assert read(lfs_repo, "data.bin") == b"real bytes v2, edited on disk\n"
    res = history.restore(lfs_repo, "HEAD")
    assert res["restored"] == ["data.bin"] and read(lfs_repo, "data.bin") == b"real bytes v1\n"


@needs_lfs
def test_lfs_text_at_returns_content_not_the_pointer(lfs_repo):
    text = history.text_at(lfs_repo, "HEAD", "data.bin")
    assert text == "real bytes v1\n" and "git-lfs" not in text


@needs_lfs
def test_lfs_undo_writes_real_bytes_back(lfs_repo):
    b, a = turn(lfs_repo, lambda: write(lfs_repo, "data.bin", "assistant bytes\n"))
    res = history.undo(lfs_repo, b, a)
    assert res["reverted"] == ["data.bin"] and read(lfs_repo, "data.bin") == b"real bytes v1\n"
    res = history.restore(lfs_repo, res["checkpoint"])
    assert read(lfs_repo, "data.bin") == b"assistant bytes\n"


@needs_lfs
def test_lfs_undo_restores_a_deleted_lfs_file(lfs_repo):
    b, a = turn(lfs_repo, lambda: remove(lfs_repo, "data.bin"))
    assert history.undo(lfs_repo, b, a)["reverted"] == ["data.bin"]
    assert read(lfs_repo, "data.bin") == b"real bytes v1\n"


@needs_lfs
def test_lfs_untracked_file_over_the_limit_is_kept_but_a_plain_one_is_left_out(lfs_repo, monkeypatch):
    monkeypatch.setattr(history, "BIG", 10)
    write(lfs_repo, "new.bin", "an lfs file longer than ten bytes\n")
    write(lfs_repo, "big.txt", "a plain file longer than ten bytes\n")
    cp = history.checkpoint(lfs_repo, kind="manual")
    assert cp["skipped"] == ["big.txt"]
    assert history.text_at(lfs_repo, cp["id"], "new.bin") == "an lfs file longer than ten bytes\n"
    assert history.text_at(lfs_repo, cp["id"], "big.txt") is None


@needs_lfs
def test_lfs_checkpoint_leaves_the_authors_state_untouched(lfs_repo):
    write(lfs_repo, "data.bin", "edited\n")
    write(lfs_repo, "untracked.qmd", "u\n")
    before = snapshot(lfs_repo)
    history.checkpoint(lfs_repo, kind="manual")
    history.changed(lfs_repo, "HEAD")
    history.text_at(lfs_repo, "HEAD", "data.bin")
    assert snapshot(lfs_repo) == before

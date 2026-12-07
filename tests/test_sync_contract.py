"""`scriptorium.sync`: getting the latest versions from coauthors (section 3.4 of
docs/collaboration-contract.md): `merge_ledger`, `status`, `pull`, `conflicts`,
`resolve`, `finish`, `abort` and `set_identity`.

Written blind, from the contract alone. The module is skipped until it exists. Every
repository, remote and clone lives under tmp_path; remotes are bare repositories there
(plain paths, so nothing reaches a network and no `gh` is needed); git's own
configuration and any signed-in `gh` of this computer are shut out.

Still open in the contract, and so left unpinned here:
- which side is "later" for a round's own fields when only `base` is None and both
  differ (taken as theirs, per 3.2a item 13); the order of the fields in a merged
  comment (compared as dicts);
- what `resolve` raises when it refuses (any SystemExit is accepted);
- `versions` in a `merged` result when a merge version was made (the count of incoming
  versions, or that plus the merge version): only "at least one" is asserted; for a
  fast-forward it is the number of incoming versions;
- the order of `files` in `needs_version` and `merged` (compared as sets);
- `kind` for a file one side deleted and the other changed is taken as "deleted", and
  for a file both added with different bytes that hold a NUL as "binary" (the contract
  names the kinds but not when each applies);
- `pull` with no remote or an unreachable one, and `status` fields other than the ones
  named: not tested;
- how `sends.json` looks: any text file in `reviews/` that is not a round's
  comments.json and has no `comments.md` beside it stands in for it.
"""

from __future__ import annotations

import copy
import json
import os
import shutil
import subprocess
import types
from pathlib import Path

import pytest

from scriptorium._fs import unlink_or_rmtree

pytestmark = pytest.mark.skipif(not shutil.which("git"), reason="needs git")

sync = pytest.importorskip("scriptorium.sync")

from scriptorium import history, ledger  # noqa: E402  (after the skip)

REMOTE_KEYS = {"ok", "why", "branch", "remote", "upstream", "url", "ahead", "behind", "unpushed",
               "last_version", "fetched", "fetch_error"}
NEW_KEYS = {"state", "incoming", "incoming_files", "overlap", "identity"}
MARKERS = ("<<<<<<<", "=======", ">>>>>>>")
RESULTS = "\n".join(f"Result line {i}." for i in range(1, 13)) + "\n"


# ---------------------------------------------------------------------------
# Hermetic git, helpers
# ---------------------------------------------------------------------------

@pytest.fixture(autouse=True)
def hermetic(tmp_path, monkeypatch):
    home = tmp_path / "home"
    (home / ".config").mkdir(parents=True)
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))
    monkeypatch.setenv("XDG_CONFIG_HOME", str(home / ".config"))
    monkeypatch.setenv("GIT_CONFIG_NOSYSTEM", "1")
    monkeypatch.setenv("GIT_TERMINAL_PROMPT", "0")
    monkeypatch.setenv("GH_CONFIG_DIR", str(tmp_path / "gh-config"))
    for k in ("GIT_CONFIG_GLOBAL", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "SCRIPTORIUM_GH",
              "SCRIPTORIUM_FAKE_GH", "GH_TOKEN", "GITHUB_TOKEN", "SCRIPTORIUM_REVIEWS_DIR", "MK_REVIEWS_DIR"):
        monkeypatch.delenv(k, raising=False)


def g(repo, *args, check=True) -> str:
    r = subprocess.run(["git", *args], cwd=repo, capture_output=True, text=True, encoding="utf-8")
    if r.returncode and check:
        raise AssertionError(f"(test setup) git {args} failed: {r.stderr}")
    return r.stdout.strip() if not r.returncode else ""


def configure(repo) -> None:
    for k, v in (("user.name", "Lead Author"), ("user.email", "lead@example.org"),
                 ("commit.gpgsign", "false"), ("core.autocrlf", "false")):
        g(repo, "config", k, v)


def put(repo: Path, rel: str, text: str | bytes) -> None:
    p = Path(repo) / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    if isinstance(text, bytes):
        p.write_bytes(text)
    else:
        p.write_text(text, encoding="utf-8", newline="\n")


def read(repo: Path, rel: str) -> str:
    return (Path(repo) / rel).read_text(encoding="utf-8")


def commit(repo: Path, msg: str, files: dict | None = None, *, push: bool = False, remove=()) -> str:
    for rel, text in (files or {}).items():
        put(repo, rel, text)
    for rel in remove:
        g(repo, "rm", "-q", "-f", rel)
    g(repo, "add", "-A")
    g(repo, "commit", "-q", "-m", msg)
    if push:
        g(repo, "push", "-q", "origin", "main")
    return g(repo, "rev-parse", "HEAD")


def snapshot(root: Path) -> dict[str, bytes]:
    """Every file under `root` except git's own, as {posix relpath: bytes}."""
    out = {}
    for dirpath, dirs, names in os.walk(root):
        dirs[:] = [d for d in dirs if d != ".git"]
        for n in names:
            p = Path(dirpath) / n
            out[p.relative_to(root).as_posix()] = p.read_bytes()
    return out


def own_refs(repo: Path) -> str:
    """Local refs (branches, tags, Scriptorium's checkpoints), not the remote-tracking ones."""
    rows = g(repo, "for-each-ref", "--format=%(refname) %(objectname)").splitlines()
    return "\n".join(r for r in rows if not r.startswith("refs/remotes/"))


def parents(repo: Path, rev: str = "HEAD") -> list[str]:
    return g(repo, "rev-list", "--parents", "-n", "1", rev).split()[1:]


def unmerged(repo: Path) -> list[str]:
    return sorted({ln.split("\t", 1)[1] for ln in g(repo, "ls-files", "-u").splitlines()})


def merging(repo: Path) -> bool:
    return bool(g(repo, "rev-parse", "-q", "--verify", "MERGE_HEAD", check=False))


def paths_of(rows) -> list[str]:
    return sorted(r["path"] for r in rows)


@pytest.fixture
def pair(paper, tmp_path):
    """`paper` is this computer's copy; `theirs` is a coauthor's clone of the same bare remote.
    The paper has a twelve-line file, so that edits far apart merge without conflict."""
    configure(paper)
    put(paper, "sections/_results.qmd", RESULTS)
    g(paper, "add", "-A")
    g(paper, "commit", "-q", "-m", "results")
    bare = tmp_path / "remote.git"
    bare.mkdir()
    g(bare, "init", "-q", "--bare", "-b", "main")
    g(paper, "remote", "add", "origin", str(bare))
    g(paper, "push", "-q", "-u", "origin", "main")
    theirs = tmp_path / "theirs"
    g(tmp_path, "clone", "-q", str(bare), str(theirs))
    configure(theirs)
    g(theirs, "config", "user.name", "John Smith")
    g(theirs, "config", "user.email", "jsmith@example.org")
    return types.SimpleNamespace(mine=paper, theirs=theirs, bare=bare, reviews=paper / "reviews")


def line_edit(text: str, old: str, new: str) -> str:
    assert old in text
    return text.replace(old, new)


# ---------------------------------------------------------------------------
# merge_ledger: a pure function
# ---------------------------------------------------------------------------

def comment(n: int, **kw) -> dict:
    return {"id": f"JS1.{n:02d}", "seq": n, "page": 1, "comment": f"Comment {n}.", "quote": f"Quote {n}.",
            "kind": None, "status": "open", "response": "", "links": {}, "flags": [], "group": None,
            "proposal": None, "resolved_in": None, "updated": "2026-11-30", **kw}


def rnd(*comments: dict, **round_fields) -> dict:
    return {"schema": 2, "round": {"prefix": "JS1", "initials": "JS", "reviewer": "John Smith", "round": 1,
                                   "source": "pdf", "send_id": None, **round_fields},
            "comments": list(comments)}


def ids(data: dict) -> list[str]:
    return [c["id"] for c in data["comments"]]


def by_id(data: dict, cid: str) -> dict:
    return next(c for c in data["comments"] if c["id"] == cid)


@pytest.mark.parametrize("base_mode", ["base", "none"])
def test_merge_keeps_a_comment_only_one_side_has(base_mode):
    base = rnd(comment(1)) if base_mode == "base" else None
    ours = rnd(comment(1), comment(2, comment="Only ours."))
    theirs = rnd(comment(1), comment(3, comment="Only theirs."))
    merged = sync.merge_ledger(base, ours, theirs)
    assert ids(merged) == ["JS1.01", "JS1.02", "JS1.03"]
    assert by_id(merged, "JS1.02")["comment"] == "Only ours."
    assert by_id(merged, "JS1.03")["comment"] == "Only theirs."


def test_merge_order_is_ours_then_new_ones_from_theirs_in_their_order():
    ours = rnd(comment(1), comment(5), comment(2))
    theirs = rnd(comment(7), comment(2), comment(1), comment(4), comment(6))
    merged = sync.merge_ledger(rnd(comment(1), comment(2)), ours, theirs)
    assert ids(merged) == ["JS1.01", "JS1.05", "JS1.02", "JS1.07", "JS1.04", "JS1.06"]


@pytest.mark.parametrize("base_mode", ["base", "none"])
def test_merge_same_field_changed_on_both_sides_takes_the_later_updated(base_mode):
    base = rnd(comment(1)) if base_mode == "base" else None
    ours = rnd(comment(1, status="applied", updated="2026-12-05"))
    theirs = rnd(comment(1, status="declined", updated="2026-12-02"))
    assert by_id(sync.merge_ledger(base, ours, theirs), "JS1.01")["status"] == "applied"
    assert by_id(sync.merge_ledger(base, theirs, ours), "JS1.01")["status"] == "applied"


@pytest.mark.parametrize("base_mode", ["base", "none"])
def test_merge_a_tie_on_updated_goes_to_theirs(base_mode):
    base = rnd(comment(1)) if base_mode == "base" else None
    ours = rnd(comment(1, status="applied", updated="2026-12-05"))
    theirs = rnd(comment(1, status="declined", updated="2026-12-05"))
    assert by_id(sync.merge_ledger(base, ours, theirs), "JS1.01")["status"] == "declined"


def test_merge_the_side_that_changed_wins_when_the_other_did_not():
    base = rnd(comment(1), comment(2))
    ours = rnd(comment(1), comment(2, response="Ours.", updated="2026-12-04"))
    theirs = rnd(comment(1, status="answered", response="Theirs.", updated="2026-12-05"), comment(2))
    merged = sync.merge_ledger(base, ours, theirs)
    assert by_id(merged, "JS1.01")["status"] == "answered"
    assert by_id(merged, "JS1.01")["response"] == "Theirs."
    assert by_id(merged, "JS1.02")["response"] == "Ours."
    flipped = sync.merge_ledger(base, theirs, ours)
    assert by_id(flipped, "JS1.01")["response"] == "Theirs."
    assert by_id(flipped, "JS1.02")["response"] == "Ours."


def test_merge_keeps_each_sides_own_field_whatever_the_dates():
    base = rnd(comment(1))
    ours = rnd(comment(1, status="applied", updated="2026-12-01"))                  # older
    theirs = rnd(comment(1, response="Their words.", updated="2026-12-09"))        # later
    for a, b in ((ours, theirs), (theirs, ours)):
        c = by_id(sync.merge_ledger(base, a, b), "JS1.01")
        assert (c["status"], c["response"]) == ("applied", "Their words.")


def test_merge_with_no_base_takes_each_differing_field_from_the_later_side():
    ours = rnd(comment(1, status="applied", updated="2026-12-05"))
    theirs = rnd(comment(1, response="Their words.", updated="2026-12-02"))
    for a, b in ((ours, theirs), (theirs, ours)):
        c = by_id(sync.merge_ledger(None, a, b), "JS1.01")
        assert (c["status"], c["response"]) == ("applied", "")


def test_merge_a_comment_with_no_updated_counts_as_earliest():
    plain = comment(1, status="applied")
    del plain["updated"]
    dated = comment(1, status="declined", updated="2020-01-01")
    for base in (rnd(comment(1)), None):
        assert by_id(sync.merge_ledger(base, rnd(plain), rnd(dated)), "JS1.01")["status"] == "declined"
        assert by_id(sync.merge_ledger(base, rnd(dated), rnd(plain)), "JS1.01")["status"] == "declined"


def test_merge_round_fields_follow_the_same_rule_and_both_changed_takes_theirs():
    base = rnd(comment(1), received="2026-11-30", send_id=None)
    ours = rnd(comment(1), received="2026-12-01", send_id="s1")
    theirs = rnd(comment(1), received="2026-12-02", send_id=None)
    r = sync.merge_ledger(base, ours, theirs)["round"]
    assert r["received"] == "2026-12-02"            # both changed: theirs
    assert r["send_id"] == "s1"                      # only ours changed: ours kept
    r = sync.merge_ledger(base, theirs, ours)["round"]
    assert r["received"] == "2026-12-01" and r["send_id"] == "s1"


def test_merge_leaves_fields_nobody_touched_alone():
    ours = rnd(comment(1, status="applied", updated="2026-12-05"))
    theirs = rnd(comment(1, status="declined", updated="2026-12-02"))
    c = by_id(sync.merge_ledger(rnd(comment(1)), ours, theirs), "JS1.01")
    assert (c["comment"], c["quote"], c["seq"], c["id"]) == ("Comment 1.", "Quote 1.", 1, "JS1.01")


def test_merge_of_equal_sides_is_that_side():
    side = rnd(comment(1, response="Same.", updated="2026-12-01"), comment(2))
    assert sync.merge_ledger(rnd(comment(1), comment(2)), copy.deepcopy(side), copy.deepcopy(side)) == side


def test_merge_returns_a_comments_json_shape_and_changes_no_input():
    base = rnd(comment(1))
    ours = rnd(comment(1, status="applied", updated="2026-12-05"), comment(2))
    theirs = rnd(comment(1, status="declined", updated="2026-12-02"), comment(3))
    before = copy.deepcopy((base, ours, theirs))
    merged = sync.merge_ledger(base, ours, theirs)
    assert (base, ours, theirs) == before
    assert merged["schema"] == 2 and merged["round"]["prefix"] == "JS1"
    assert isinstance(merged["comments"], list)
    merged["comments"][0]["status"] = "scribbled"      # the result shares nothing with the inputs
    assert (base, ours, theirs) == before


def test_merge_of_one_comment_tracked_files():
    def tracked(**kw):
        return {"schema": 1, "number": 42, "status": "open", "response": "", "posted": None, "kind": None,
                "group": None, "links": {}, "flags": [], "proposal": None, "changes": [],
                "resolved_in": None, "updated": "2026-11-30", **kw}
    base = tracked()
    ours = tracked(status="applied", response="Ours.", updated="2026-12-05")
    theirs = tracked(status="declined", response="Theirs.", updated="2026-12-02")
    before = copy.deepcopy((base, ours, theirs))
    for b in (base, None):
        m = sync.merge_ledger(b, ours, theirs)
        assert (m["status"], m["response"], m["number"]) == ("applied", "Ours.", 42)
        assert sync.merge_ledger(b, theirs, ours)["status"] == "applied"
        tie = sync.merge_ledger(b, ours, tracked(status="declined", response="Theirs.", updated="2026-12-05"))
        assert (tie["status"], tie["response"]) == ("declined", "Theirs.")
    assert (base, ours, theirs) == before
    only = sync.merge_ledger(base, tracked(), tracked(status="noted", updated="2026-12-03"))
    assert only["status"] == "noted"


# ---------------------------------------------------------------------------
# status
# ---------------------------------------------------------------------------

def test_status_carries_the_remote_facts_and_the_new_keys(pair):
    s = sync.status(pair.mine)
    assert REMOTE_KEYS <= set(s) and NEW_KEYS <= set(s)
    assert s["ok"] is True and s["state"] == "idle"
    assert (s["incoming"], s["incoming_files"], s["overlap"]) == ([], [], [])
    assert (s["behind"], s["ahead"]) == (0, 0)


def test_status_sees_incoming_versions_only_after_a_fetch(pair):
    commit(pair.theirs, "Their change", {"sections/_results.qmd": line_edit(RESULTS, "line 12", "line twelve")},
           push=True)
    assert sync.status(pair.mine)["incoming"] == []
    s = sync.status(pair.mine, fetch=True)
    assert s["fetched"] is True and s["behind"] == 1
    assert [c["subject"] for c in s["incoming"]] == ["Their change"]
    assert s["incoming_files"] == ["sections/_results.qmd"]
    assert s["overlap"] == []


def test_status_incoming_is_newest_first_and_at_most_thirty(pair):
    for i in range(32):
        commit(pair.theirs, f"Change {i}", {"sections/_results.qmd": RESULTS + f"Extra {i}.\n"})
    g(pair.theirs, "push", "-q", "origin", "main")
    s = sync.status(pair.mine, fetch=True)
    assert s["behind"] == 32 and len(s["incoming"]) == 30
    assert s["incoming"][0]["subject"] == "Change 31"
    assert s["incoming"][-1]["subject"] == "Change 2"


def test_status_overlap_is_incoming_files_changed_here_without_a_version_or_untracked(pair):
    commit(pair.theirs, "Theirs", {"sections/_results.qmd": line_edit(RESULTS, "line 12", "line twelve"),
                                   "sections/_new.qmd": "Their new file.\n", "SI.qmd": "---\ntitle: SI2\n---\n"},
           push=True)
    put(pair.mine, "sections/_results.qmd", line_edit(RESULTS, "line 1.", "line one."))   # edited, no version
    put(pair.mine, "sections/_new.qmd", "My own file by the same name.\n")                 # untracked
    put(pair.mine, "sections/_elsewhere.qmd", "Not incoming.\n")                           # untracked, not incoming
    s = sync.status(pair.mine, fetch=True)
    assert sorted(s["incoming_files"]) == ["SI.qmd", "sections/_new.qmd", "sections/_results.qmd"]
    assert sorted(s["overlap"]) == ["sections/_new.qmd", "sections/_results.qmd"]


def test_status_a_file_changed_in_a_version_here_is_not_an_overlap(pair):
    commit(pair.theirs, "Theirs", {"sections/_results.qmd": line_edit(RESULTS, "line 12", "line twelve")}, push=True)
    commit(pair.mine, "Mine", {"sections/_results.qmd": line_edit(RESULTS, "line 1.", "line one.")})
    s = sync.status(pair.mine, fetch=True)
    assert s["incoming_files"] == ["sections/_results.qmd"] and s["overlap"] == []
    assert s["ahead"] == 1 and s["behind"] == 1


def test_status_identity_is_the_papers_git_name_and_email_or_none(pair, monkeypatch):
    for k in ("GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"):
        monkeypatch.delenv(k, raising=False)
    assert sync.status(pair.mine)["identity"] == {"name": "Lead Author", "email": "lead@example.org"}
    g(pair.mine, "config", "--unset", "user.name")
    g(pair.mine, "config", "--unset", "user.email")
    g(pair.mine, "config", "user.useConfigOnly", "true")
    assert sync.status(pair.mine)["identity"] is None


def test_set_identity_writes_only_this_papers_config(pair, tmp_path):
    r = sync.set_identity(pair.mine, "Maria Garcia", "mgarcia@example.org")
    assert r == {"name": "Maria Garcia", "email": "mgarcia@example.org"}
    assert g(pair.mine, "config", "--local", "user.name") == "Maria Garcia"
    assert g(pair.mine, "config", "--local", "user.email") == "mgarcia@example.org"
    assert not (tmp_path / "home" / ".gitconfig").exists()
    assert not (tmp_path / "home" / ".config" / "git" / "config").exists()


def test_status_never_raises(pair, tmp_path):
    (tmp_path / "plain").mkdir()
    lone = tmp_path / "lone"
    lone.mkdir()
    g(lone, "init", "-q", "-b", "main")
    for target in (tmp_path / "missing", tmp_path / "plain", lone, pair.mine):
        for fetch in (False, True):
            assert isinstance(sync.status(target, fetch=fetch), dict)
    # a remote that is gone
    unlink_or_rmtree(pair.bare)       # git's objects are read-only on Windows
    s = sync.status(pair.mine, fetch=True)
    assert isinstance(s, dict) and s["fetched"] is False


def test_status_never_raises_in_the_middle_of_a_merge(pair):
    start_conflict(pair)
    s = sync.status(pair.mine)
    assert s["state"] == "merging" and isinstance(s["incoming"], list)


# ---------------------------------------------------------------------------
# pull: the states
# ---------------------------------------------------------------------------

def test_pull_with_nothing_incoming_is_current(pair):
    before = (snapshot(pair.mine), own_refs(pair.mine))
    assert sync.pull(pair.mine, pair.reviews) == {"state": "current"}
    assert (snapshot(pair.mine), own_refs(pair.mine)) == before
    assert not merging(pair.mine)


def test_pull_fast_forwards_when_this_computer_has_no_version_of_its_own(pair):
    commit(pair.theirs, "First", {"sections/_results.qmd": line_edit(RESULTS, "line 12", "line twelve")})
    top = commit(pair.theirs, "Second", {"sections/_extra.qmd": "More.\n"}, push=True)
    put(pair.mine, "SI.qmd", "---\ntitle: SI edited here\n---\n")        # dirty, not incoming: no obstacle
    r = sync.pull(pair.mine, pair.reviews)
    assert r["state"] == "merged" and r["versions"] == 2
    assert set(r["files"]) == {"sections/_results.qmd", "sections/_extra.qmd"}
    assert g(pair.mine, "rev-parse", "HEAD") == top
    assert len(parents(pair.mine)) == 1 and not merging(pair.mine)
    assert "line twelve" in read(pair.mine, "sections/_results.qmd")
    assert read(pair.mine, "SI.qmd") == "---\ntitle: SI edited here\n---\n"
    syncs = [c for c in history.checkpoints(pair.mine) if c["kind"] == "sync"]
    assert [c["label"] for c in syncs] == ["Before getting the latest"]


def test_pull_makes_a_merge_version_when_both_sides_have_versions(pair):
    commit(pair.theirs, "Theirs", {"sections/_results.qmd": line_edit(RESULTS, "line 12", "line twelve")}, push=True)
    mine = commit(pair.mine, "Mine", {"sections/_results.qmd": line_edit(RESULTS, "line 1.", "line one.")})
    r = sync.pull(pair.mine, pair.reviews)
    assert r["state"] == "merged" and r["versions"] >= 1
    assert "sections/_results.qmd" in r["files"]
    assert len(parents(pair.mine)) == 2 and mine in parents(pair.mine)
    text = read(pair.mine, "sections/_results.qmd")
    assert "line twelve" in text and "line one." in text
    assert not merging(pair.mine) and not unmerged(pair.mine)
    assert [c["label"] for c in history.checkpoints(pair.mine) if c["kind"] == "sync"] == \
        ["Before getting the latest"]
    assert sync.status(pair.mine)["state"] == "idle"


def test_pull_needs_a_version_first_when_a_changed_file_is_incoming_and_changes_nothing(pair):
    commit(pair.theirs, "Theirs", {"sections/_results.qmd": line_edit(RESULTS, "line 12", "line twelve"),
                                   "sections/_new.qmd": "Their new file.\n", "SI.qmd": "---\ntitle: SI2\n---\n"},
           push=True)
    put(pair.mine, "sections/_results.qmd", line_edit(RESULTS, "line 1.", "line one."))
    put(pair.mine, "sections/_new.qmd", "My own file by the same name.\n")
    before = (snapshot(pair.mine), own_refs(pair.mine), g(pair.mine, "status", "--porcelain"))
    r = sync.pull(pair.mine, pair.reviews)
    assert r["state"] == "needs_version"
    assert sorted(r["files"]) == ["sections/_new.qmd", "sections/_results.qmd"]
    assert (snapshot(pair.mine), own_refs(pair.mine), g(pair.mine, "status", "--porcelain")) == before
    assert not merging(pair.mine)
    assert not [c for c in history.checkpoints(pair.mine) if c["kind"] == "sync"]


def test_pull_needs_a_version_for_an_untracked_file_alone(pair):
    commit(pair.theirs, "Theirs", {"sections/_new.qmd": "Their new file.\n"}, push=True)
    put(pair.mine, "sections/_new.qmd", "My own file by the same name.\n")
    r = sync.pull(pair.mine, pair.reviews)
    assert r == {"state": "needs_version", "files": ["sections/_new.qmd"]}
    assert read(pair.mine, "sections/_new.qmd") == "My own file by the same name.\n"


def test_pull_needs_a_version_for_staged_changes_when_it_would_not_fast_forward(pair):
    commit(pair.theirs, "Theirs", {"sections/_results.qmd": line_edit(RESULTS, "line 12", "line twelve")}, push=True)
    commit(pair.mine, "Mine", {"sections/_results.qmd": line_edit(RESULTS, "line 1.", "line one.")})
    put(pair.mine, "SI.qmd", "---\ntitle: SI staged\n---\n")
    g(pair.mine, "add", "SI.qmd")
    before = (snapshot(pair.mine), g(pair.mine, "rev-parse", "HEAD"))
    r = sync.pull(pair.mine, pair.reviews)
    assert r == {"state": "needs_version", "files": ["SI.qmd"]}
    assert (snapshot(pair.mine), g(pair.mine, "rev-parse", "HEAD")) == before and not merging(pair.mine)


def test_pull_after_saving_the_version_goes_through(pair):
    commit(pair.theirs, "Theirs", {"sections/_results.qmd": line_edit(RESULTS, "line 12", "line twelve")}, push=True)
    put(pair.mine, "sections/_results.qmd", line_edit(RESULTS, "line 1.", "line one."))
    assert sync.pull(pair.mine, pair.reviews)["state"] == "needs_version"
    commit(pair.mine, "Saved")
    r = sync.pull(pair.mine, pair.reviews)
    assert r["state"] == "merged"
    assert "line twelve" in read(pair.mine, "sections/_results.qmd")
    assert "line one." in read(pair.mine, "sections/_results.qmd")


# ---------------------------------------------------------------------------
# Conflicts
# ---------------------------------------------------------------------------

INTRO = "# Introduction {#sec-intro}\n\nAdaptive selection recovers more top compounds than legacy selection.\n" \
        "The advantage grows as the recovery window widens.\n"
MINE = line_edit(INTRO, "grows as", "grows quickly as")
THEIRS = line_edit(INTRO, "grows as", "shrinks as")


def start_conflict(pair, extra_mine: dict | None = None, extra_theirs: dict | None = None) -> dict:
    """Both sides change the same line of sections/_intro.qmd. Pulls; returns the result."""
    commit(pair.theirs, "Theirs", {"sections/_intro.qmd": THEIRS, **(extra_theirs or {})}, push=True)
    commit(pair.mine, "Mine", {"sections/_intro.qmd": MINE, **(extra_mine or {})})
    return sync.pull(pair.mine, pair.reviews)


def test_pull_reports_a_text_conflict_and_leaves_the_paper_mid_merge(pair):
    r = start_conflict(pair)
    assert r["state"] == "conflicts" and paths_of(r["files"]) == ["sections/_intro.qmd"]
    assert merging(pair.mine) and unmerged(pair.mine) == ["sections/_intro.qmd"]
    f = r["files"][0]
    assert set(f) >= {"path", "kind", "base", "ours", "theirs", "merged"}
    assert f["kind"] == "text"
    assert (f["base"], f["ours"], f["theirs"]) == (INTRO, MINE, THEIRS)
    assert all(m in f["merged"] for m in MARKERS) and "grows quickly as" in f["merged"] and "shrinks as" in f["merged"]
    assert sync.status(pair.mine)["state"] == "merging"


def test_conflicts_lists_the_same_files_as_pull(pair):
    r = start_conflict(pair)
    c = sync.conflicts(pair.mine)
    assert paths_of(c) == paths_of(r["files"]) and c[0]["kind"] == "text"
    assert c[0]["ours"] == MINE and c[0]["theirs"] == THEIRS


def test_resolve_with_text_stages_it_and_returns_what_remains(pair):
    r = start_conflict(pair, {"sections/_results.qmd": line_edit(RESULTS, "line 1.", "line one.")},
                       {"sections/_results.qmd": line_edit(RESULTS, "line 1.", "line uno.")})
    assert paths_of(r["files"]) == ["sections/_intro.qmd", "sections/_results.qmd"]
    left = sync.resolve(pair.mine, "sections/_intro.qmd", text=INTRO + "Both views.\n")
    assert paths_of(left) == ["sections/_results.qmd"]
    assert read(pair.mine, "sections/_intro.qmd") == INTRO + "Both views.\n"
    assert unmerged(pair.mine) == ["sections/_results.qmd"]
    assert sync.resolve(pair.mine, "sections/_results.qmd", side="theirs") == []
    assert "line uno." in read(pair.mine, "sections/_results.qmd")


@pytest.mark.parametrize("side, want", [("ours", MINE), ("theirs", THEIRS)])
def test_resolve_with_a_side_takes_the_whole_file(pair, side, want):
    start_conflict(pair)
    assert sync.resolve(pair.mine, "sections/_intro.qmd", side=side) == []
    assert read(pair.mine, "sections/_intro.qmd") == want
    assert unmerged(pair.mine) == []


def test_resolve_refuses_text_that_still_holds_conflict_markers(pair):
    r = start_conflict(pair)
    for bad in (r["files"][0]["merged"], INTRO + "<<<<<<< mine\nx\n=======\ny\n>>>>>>> theirs\n"):
        with pytest.raises(SystemExit):
            sync.resolve(pair.mine, "sections/_intro.qmd", text=bad)
    assert paths_of(sync.conflicts(pair.mine)) == ["sections/_intro.qmd"]
    assert unmerged(pair.mine) == ["sections/_intro.qmd"]


def test_finish_completes_the_merge_version_once_everything_is_resolved(pair):
    start_conflict(pair)
    sync.resolve(pair.mine, "sections/_intro.qmd", text=INTRO + "Settled.\n")
    r = sync.finish(pair.mine)
    assert r["state"] == "merged" and isinstance(r["versions"], int) and isinstance(r["files"], list)
    assert "sections/_intro.qmd" in r["files"]
    assert not merging(pair.mine) and len(parents(pair.mine)) == 2
    assert read(pair.mine, "sections/_intro.qmd") == INTRO + "Settled.\n"
    assert g(pair.mine, "status", "--porcelain") == ""
    assert sync.status(pair.mine)["state"] == "idle"


def test_finish_refuses_while_a_conflict_remains(pair):
    start_conflict(pair)
    head = g(pair.mine, "rev-parse", "HEAD")
    with pytest.raises(SystemExit):
        sync.finish(pair.mine)
    assert g(pair.mine, "rev-parse", "HEAD") == head and merging(pair.mine)


def test_finish_refuses_when_no_merge_is_under_way(pair):
    with pytest.raises(SystemExit):
        sync.finish(pair.mine)


def test_abort_puts_the_paper_back_exactly(pair):
    ledger_pair(pair)                          # a round, so that a merged ledger file is in play too
    ledger_conflict(pair)
    commit(pair.theirs, "Theirs", {"sections/_intro.qmd": THEIRS}, push=True)
    commit(pair.mine, "Mine", {"sections/_intro.qmd": MINE})
    put(pair.mine, "SI.qmd", "---\ntitle: SI edited here\n---\n")    # unsaved, unrelated to the incoming files
    head = g(pair.mine, "rev-parse", "HEAD")
    before = (snapshot(pair.mine), g(pair.mine, "status", "--porcelain"))
    assert sync.pull(pair.mine, pair.reviews)["state"] == "conflicts"
    assert snapshot(pair.mine) != before[0]
    assert sync.abort(pair.mine) == {"state": "aborted"}
    assert not merging(pair.mine) and g(pair.mine, "rev-parse", "HEAD") == head
    assert (snapshot(pair.mine), g(pair.mine, "status", "--porcelain")) == before
    assert sync.status(pair.mine)["state"] == "idle"


def test_a_file_one_side_deleted_and_the_other_changed_is_a_deleted_conflict(pair):
    commit(pair.theirs, "Theirs", {"sections/_results.qmd": line_edit(RESULTS, "line 6.", "line six.")}, push=True)
    commit(pair.mine, "Mine", remove=["sections/_results.qmd"])
    r = sync.pull(pair.mine, pair.reviews)
    assert r["state"] == "conflicts" and paths_of(r["files"]) == ["sections/_results.qmd"]
    f = r["files"][0]
    assert f["kind"] == "deleted" and f["ours"] is None and "line six." in f["theirs"]
    assert sync.resolve(pair.mine, "sections/_results.qmd", side="ours") == []
    assert not (pair.mine / "sections" / "_results.qmd").exists()
    sync.finish(pair.mine)
    assert not merging(pair.mine)


def test_a_binary_conflict_has_no_texts_and_takes_a_whole_side(pair):
    commit(pair.theirs, "Theirs", {"figures/f.bin": b"\x00theirs\x01"}, push=True)
    commit(pair.mine, "Mine", {"figures/f.bin": b"\x00mine\x02"})
    r = sync.pull(pair.mine, pair.reviews)
    assert r["state"] == "conflicts" and paths_of(r["files"]) == ["figures/f.bin"]
    f = r["files"][0]
    assert f["kind"] == "binary" and (f["base"], f["ours"], f["theirs"]) == (None, None, None)
    assert sync.resolve(pair.mine, "figures/f.bin", side="theirs") == []
    assert (pair.mine / "figures" / "f.bin").read_bytes() == b"\x00theirs\x01"
    sync.finish(pair.mine)
    assert not merging(pair.mine)


def test_a_sends_json_conflict_is_shown_as_text(pair):
    commit(pair.mine, "Sends", {"reviews/sends.json": '{"sends": [], "note": "base"}\n'}, push=True)
    g(pair.theirs, "pull", "-q", "origin", "main")
    commit(pair.theirs, "Theirs", {"reviews/sends.json": '{"sends": [], "note": "theirs"}\n'}, push=True)
    commit(pair.mine, "Mine", {"reviews/sends.json": '{"sends": [], "note": "mine"}\n'})
    r = sync.pull(pair.mine, pair.reviews)
    assert r["state"] == "conflicts" and paths_of(r["files"]) == ["reviews/sends.json"]
    assert r["files"][0]["kind"] == "text" and r["files"][0]["ours"] == '{"sends": [], "note": "mine"}\n'


# ---------------------------------------------------------------------------
# The ledger inside a merge
# ---------------------------------------------------------------------------

ROUND_DIR = "reviews/JS1"


def write_round(repo: Path, data: dict) -> None:
    """Save a round the way the app does (comments.json and its comments.md), from `repo`."""
    cwd = Path.cwd()
    os.chdir(repo)
    try:
        rd = repo / ROUND_DIR
        rd.mkdir(parents=True, exist_ok=True)
        ledger.save(rd, data)
    finally:
        os.chdir(cwd)


def round_data(**changes) -> dict:
    """The round both clones start from: two comments, `changes` = {id: fields}."""
    cs = []
    for n in (1, 2):
        c = comment(n, anchor={"file": "sections/_intro.qmd", "line": 3, "text": "x", "method": "manual"},
                    current=None, type="highlight", quote_kind="highlight", context="", replies=[], author="John Smith",
                    created="2026-11-30", source_ref=str(n))
        c.update(changes.get(c["id"], {}))
        cs.append(c)
    d = rnd(*cs, received="2026-11-30", pdf="js1.pdf", pages=1, pdf_sha256="0" * 64)
    return d


def ledger_pair(pair) -> None:
    """A tracked round, committed by this computer and brought to the coauthor's clone."""
    write_round(pair.mine, round_data())
    commit(pair.mine, "A round", push=True)
    g(pair.theirs, "pull", "-q", "origin", "main")
    assert (pair.mine / ROUND_DIR / "comments.md").exists()


def ledger_conflict(pair) -> None:
    """Both sides settle JS1.01 differently (the same line, so git itself conflicts); theirs
    is the later change and also adds a response to JS1.02 and a new comment."""
    write_round(pair.theirs, round_data(**{
        "JS1.01": {"status": "declined", "response": "Not for this paper.", "updated": "2026-12-05"},
        "JS1.02": {"response": "Fixed it.", "updated": "2026-12-03"}}))
    commit(pair.theirs, "Their answers", push=True)
    write_round(pair.mine, round_data(**{"JS1.01": {"status": "applied", "updated": "2026-12-02"}}))
    commit(pair.mine, "My answer")


def test_a_ledger_conflict_is_merged_not_shown(pair):
    ledger_pair(pair)
    ledger_conflict(pair)
    r = sync.pull(pair.mine, pair.reviews)
    assert r["state"] == "merged", r
    data = json.loads(read(pair.mine, f"{ROUND_DIR}/comments.json"))
    assert by_id(data, "JS1.01")["status"] == "declined"
    assert by_id(data, "JS1.01")["response"] == "Not for this paper."
    assert by_id(data, "JS1.02")["response"] == "Fixed it."
    for rel in (f"{ROUND_DIR}/comments.json", f"{ROUND_DIR}/comments.md"):
        assert not any(m in read(pair.mine, rel) for m in MARKERS), rel
    assert "declined" in read(pair.mine, f"{ROUND_DIR}/comments.md")
    assert not merging(pair.mine) and not unmerged(pair.mine)


def test_the_ledger_never_reaches_the_conflict_list_but_a_text_conflict_does(pair):
    ledger_pair(pair)
    ledger_conflict(pair)
    commit(pair.theirs, "Their text", {"sections/_intro.qmd": THEIRS}, push=True)
    commit(pair.mine, "My text", {"sections/_intro.qmd": MINE})
    r = sync.pull(pair.mine, pair.reviews)
    assert r["state"] == "conflicts" and paths_of(r["files"]) == ["sections/_intro.qmd"]
    assert paths_of(sync.conflicts(pair.mine)) == ["sections/_intro.qmd"]
    # the ledger files are already settled and staged: no markers, nothing unmerged
    assert unmerged(pair.mine) == ["sections/_intro.qmd"]
    for rel in (f"{ROUND_DIR}/comments.json", f"{ROUND_DIR}/comments.md"):
        assert not any(m in read(pair.mine, rel) for m in MARKERS), rel
    data = json.loads(read(pair.mine, f"{ROUND_DIR}/comments.json"))
    assert by_id(data, "JS1.01")["status"] == "declined"
    # finishing keeps the settled ledger
    sync.resolve(pair.mine, "sections/_intro.qmd", side="ours")
    sync.finish(pair.mine)
    data = json.loads(read(pair.mine, f"{ROUND_DIR}/comments.json"))
    assert by_id(data, "JS1.01")["status"] == "declined" and by_id(data, "JS1.02")["response"] == "Fixed it."
    assert not any(m in read(pair.mine, f"{ROUND_DIR}/comments.md") for m in MARKERS)


def test_a_conflict_in_a_tracked_issue_file_is_merged_not_shown(pair):
    def issue_file(**kw):
        d = {"schema": 1, "number": 42, "status": "open", "response": "", "posted": None, "kind": None,
             "group": None, "links": {}, "flags": [], "proposal": None, "changes": [], "resolved_in": None,
             "updated": "2026-11-30", **kw}
        return json.dumps(d, indent=1) + "\n"
    commit(pair.mine, "An issue", {"reviews/issues/42.json": issue_file(status="partial", response="Base.")}, push=True)
    g(pair.theirs, "pull", "-q", "origin", "main")
    commit(pair.theirs, "Theirs", {"reviews/issues/42.json": issue_file(
        status="declined", response="Theirs.", updated="2026-12-05")}, push=True)
    commit(pair.mine, "Mine", {"reviews/issues/42.json": issue_file(
        status="applied", response="Ours.", updated="2026-12-02")})
    r = sync.pull(pair.mine, pair.reviews)
    assert r["state"] == "merged", r
    d = json.loads(read(pair.mine, "reviews/issues/42.json"))
    assert (d["status"], d["response"]) == ("declined", "Theirs.")
    assert not unmerged(pair.mine)

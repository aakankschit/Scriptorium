"""`scriptorium.sync`: bringing a coauthor's versions in (fetch, merge, conflicts, their
resolution, the ledger merge, git identity), and the two changes in `versions.py` that
go with it (credentials on fetch and push, the reworded "remote is ahead" error).

Every repository, remote and clone lives under tmp_path: remotes are bare repositories
there, two clones are two coauthors, nothing reaches the network. Git's global and system
configuration are shut out, each clone sets its own identity, and the GitHub credential
helper is stubbed (github.py is never imported here). Made-up people only.
"""

from __future__ import annotations

import copy
import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

from scriptorium import history, ledger
from scriptorium import sync as S
from scriptorium import versions as V
from scriptorium.history import HistoryError

pytestmark = pytest.mark.skipif(not shutil.which("git"), reason="needs git")

ME = ("John Smith", "jsmith@example.org")
THEY = ("Jane Doe", "jdoe@example.org")
SAFE: dict[str, Path] = {}


# ---------------------------------------------------------------------------
# Hermetic git, and the two coauthors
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
    for k in ("GIT_CONFIG_GLOBAL", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_AUTHOR_NAME",
              "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL", "GIT_AUTHOR_DATE",
              "GIT_COMMITTER_DATE", "SCRIPTORIUM_REVIEWS_DIR", "MK_REVIEWS_DIR", "EMAIL"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.chdir(tmp_path)
    SAFE["root"] = tmp_path.resolve()
    # github.py is another worker's: the one place sync and versions reach it is stubbed here.
    monkeypatch.setattr(V, "_credential_args", lambda: [])
    yield
    SAFE.pop("root", None)


def g(repo, *args, env=None, check=True, input=None) -> str:
    p = Path(repo).resolve()
    root = SAFE["root"]
    assert p == root or root in p.parents, f"refusing to run git outside tmp_path: {p}"
    r = subprocess.run(["git", *args], cwd=repo, capture_output=True, input=input,
                       env={**os.environ, **(env or {})}, stdin=None if input is not None else subprocess.DEVNULL)
    if r.returncode and check:
        raise AssertionError(f"(test setup) git {args} failed: {r.stderr.decode(errors='replace')}")
    return r.stdout.decode("utf-8", "replace").rstrip("\n") if not r.returncode else ""


def write(repo, rel, content) -> None:
    f = Path(repo) / rel
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_bytes(content if isinstance(content, bytes) else content.encode("utf-8"))


def read(repo, rel) -> str:
    return (Path(repo) / rel).read_bytes().decode("utf-8")


def identify(repo, who=ME) -> None:
    for k, v in (("user.name", who[0]), ("user.email", who[1]), ("commit.gpgsign", "false"),
                 ("tag.gpgsign", "false"), ("core.hooksPath", str(Path(repo) / ".git" / "hooks"))):
        g(repo, "config", k, v)


def commit_all(repo, msg) -> str:
    g(repo, "add", "-A")
    g(repo, "commit", "-q", "--no-verify", "-m", msg)
    return g(repo, "rev-parse", "HEAD")


DOC = "Intro paragraph one.\n\nMethods paragraph two.\n\nResults paragraph three.\n\nEnd paragraph four.\n"
TOML = 'root = "manuscript.qmd"\nreviews_dir = "reviews"\n'


class World:
    """A bare remote, this computer's paper (`me`), and a coauthor's copy (`they`)."""

    def __init__(self, tmp_path: Path):
        self.root = tmp_path
        self.me = tmp_path / "me"
        self.me.mkdir()
        g(self.me, "init", "-q", "-b", "main")
        identify(self.me, ME)
        write(self.me, "scriptorium.toml", TOML)
        write(self.me, "manuscript.qmd", "---\ntitle: T\n---\n\nThe text.\n")
        write(self.me, "doc.txt", DOC)
        write(self.me, "a.txt", "alpha\n")
        write(self.me, "b.txt", "bravo\n")
        write(self.me, "c.txt", "charlie\n")
        write(self.me, ".gitignore", "ignored/\n*.log\n")
        commit_all(self.me, "first")
        self.bare = tmp_path / "remote.git"
        self.bare.mkdir()
        g(self.bare, "init", "-q", "--bare", "-b", "main")
        g(self.me, "remote", "add", "origin", str(self.bare))
        g(self.me, "push", "-q", "-u", "origin", "main")
        self.they = tmp_path / "they"
        g(tmp_path, "clone", "-q", str(self.bare), str(self.they))
        identify(self.they, THEY)
        self.reviews = self.me / "reviews"

    def they_push(self, msg: str, **files) -> str:
        for rel, content in files.items():
            rel = rel.replace("__", "/")
            if content is None:
                (self.they / rel).unlink()
            else:
                write(self.they, rel, content)
        sha = commit_all(self.they, msg)
        g(self.they, "push", "-q", "origin", "main")
        return sha

    def me_save(self, msg: str, **files) -> str:
        for rel, content in files.items():
            rel = rel.replace("__", "/")
            if content is None:
                (self.me / rel).unlink()
            else:
                write(self.me, rel, content)
        return commit_all(self.me, msg)

    def pull(self) -> dict:
        return S.pull(self.me, self.reviews)


@pytest.fixture
def w(tmp_path) -> World:
    return World(tmp_path)


def head(repo) -> str:
    return g(repo, "rev-parse", "HEAD")


def parents(repo, rev="HEAD") -> list[str]:
    return g(repo, "rev-list", "--parents", "-n1", rev).split()[1:]


def merging(repo) -> bool:
    return bool(g(repo, "rev-parse", "-q", "--verify", "MERGE_HEAD", check=False))


def disk(repo) -> dict[str, bytes]:
    files = {}
    for root, ds, fs in os.walk(repo):
        if ".git" in ds:
            ds.remove(".git")
        for f in fs:
            p = Path(root) / f
            files[p.relative_to(repo).as_posix()] = p.read_bytes()
    return files


def snap(repo) -> dict:
    """Everything a pull must leave alone when it changes nothing, or put back when it is cancelled."""
    return {"head": head(repo), "symref": g(repo, "symbolic-ref", "-q", "HEAD", check=False),
            "staged": g(repo, "ls-files", "-s", "-z"), "porcelain": g(repo, "status", "--porcelain", "-z"),
            "disk": disk(repo), "merging": merging(repo),
            "refs": {r: s for r, s in (ln.rsplit(" ", 1) for ln in g(
                repo, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads", "refs/tags").splitlines())}}


def checkpoints(repo, kind="sync") -> list[dict]:
    return [c for c in history.checkpoints(repo) if c["kind"] == kind]


def message(fn, *args, **kw) -> str:
    with pytest.raises(HistoryError) as e:
        fn(*args, **kw)
    return str(e.value.code)


def conflict_over_doc(w: World, mine="Methods by me.", theirs="Methods by them.") -> dict:
    """Both change the second paragraph; they push; I have saved mine. Returns the pull result."""
    w.they_push("theirs", **{"doc.txt": DOC.replace("Methods paragraph two.", theirs)})
    w.me_save("mine", **{"doc.txt": DOC.replace("Methods paragraph two.", mine)})
    return w.pull()


# ---------------------------------------------------------------------------
# Rounds of the ledger for the tests
# ---------------------------------------------------------------------------

def comment(n: int, **kw) -> dict:
    c = {"id": f"JS1.{n:02d}", "seq": n, "page": n, "comment": f"Comment {n}.", "quote": f"quote {n}",
         "status": "open", "kind": None, "response": "", "source_ref": str(n),
         "anchor": {"file": "manuscript.qmd", "line": 5}, "updated": "2026-12-01"}
    c.update(kw)
    return c


def round_data(*comments, **kw) -> dict:
    d = {"schema": 2,
         "round": {"prefix": "JS1", "initials": "JS", "reviewer": "Jane Doe", "round": 1, "source": "pdf",
                   "send_id": None, "received": "2026-12-01", "pdf": "jd1.pdf", "pages": 3, "pdf_sha256": "ab" * 32},
         "comments": list(comments)}
    d.update(kw)
    return d


def dump_lines(data: dict) -> str:
    """One comment per line: changes to neighbouring comments then conflict in git, as they do in a real file."""
    head_ = json.dumps({k: v for k, v in data.items() if k != "comments"}, ensure_ascii=False)[:-1]
    rows = ",\n".join(json.dumps(c, ensure_ascii=False) for c in data["comments"])
    return f'{head_},\n"comments": [\n{rows}\n]}}\n'


def seed_round(w: World, data: dict, reviews="reviews") -> Path:
    rd = w.me / reviews / "JS1"
    rd.mkdir(parents=True)
    (rd / "comments.json").write_text(dump_lines(data), encoding="utf-8")
    with S._in(w.me):
        ledger.write_view(rd, data)
    commit_all(w.me, "ledger")
    g(w.me, "push", "-q", "origin", "main")
    g(w.they, "pull", "-q", "origin", "main")
    return rd


def set_status(repo, data: dict, cid: str, status: str, updated: str, response: str = "") -> dict:
    d = copy.deepcopy(data)
    for c in d["comments"]:
        if c["id"] == cid:
            c.update(status=status, updated=updated, response=response)
    return d


def save_round(repo, data: dict) -> None:
    write(repo, "reviews/JS1/comments.json", dump_lines(data))
    with S._in(Path(repo)):
        ledger.write_view(Path(repo) / "reviews" / "JS1", data)


def comments_by_id(repo) -> dict:
    d = json.loads(read(repo, "reviews/JS1/comments.json"))
    return {c["id"]: c for c in d["comments"]}


# ===========================================================================
# pull: the plain cases
# ===========================================================================

def test_nothing_incoming_is_current_and_changes_nothing(w):
    before = snap(w.me)
    assert w.pull() == {"state": "current"}
    assert snap(w.me) == before
    assert checkpoints(w.me) == []


def test_my_own_unpushed_versions_are_not_incoming(w):
    w.me_save("mine", **{"a.txt": "alpha two\n"})
    assert w.pull() == {"state": "current"}


def test_fast_forward_brings_their_version_in_without_a_merge_version(w):
    sha = w.they_push("theirs", **{"a.txt": "alpha by Jane\n"})
    r = w.pull()
    assert r == {"state": "merged", "versions": 1, "files": ["a.txt"]}
    assert head(w.me) == sha and len(parents(w.me)) == 1
    assert read(w.me, "a.txt") == "alpha by Jane\n"
    assert not merging(w.me)


def test_two_incoming_versions_are_counted(w):
    w.they_push("one", **{"a.txt": "one\n"})
    w.they_push("two", **{"b.txt": "two\n"})
    r = w.pull()
    assert (r["state"], r["versions"], r["files"]) == ("merged", 2, ["a.txt", "b.txt"])


def test_both_changed_different_files_makes_a_merge_version(w):
    mine = w.me_save("mine", **{"a.txt": "alpha by John\n"})
    theirs = w.they_push("theirs", **{"b.txt": "bravo by Jane\n"})
    r = w.pull()
    assert r["state"] == "merged" and r["versions"] == 1
    assert sorted(r["files"]) == ["b.txt"]
    assert parents(w.me) == [mine, theirs]
    assert g(w.me, "log", "-1", "--format=%an <%ae>") == f"{ME[0]} <{ME[1]}>"
    assert read(w.me, "a.txt") == "alpha by John\n" and read(w.me, "b.txt") == "bravo by Jane\n"
    assert "Get the latest" in g(w.me, "log", "-1", "--format=%s")
    assert "#" not in g(w.me, "log", "-1", "--format=%B"), "no comment lines left in the message"


def test_same_file_different_paragraphs_merges_cleanly(w):
    w.they_push("theirs", **{"doc.txt": DOC.replace("Intro paragraph one.", "Intro by Jane.")})
    w.me_save("mine", **{"doc.txt": DOC.replace("End paragraph four.", "End by John.")})
    r = w.pull()
    assert r["state"] == "merged"
    assert read(w.me, "doc.txt") == DOC.replace("Intro paragraph one.", "Intro by Jane.").replace(
        "End paragraph four.", "End by John.")
    assert S.conflicts(w.me) == []


def test_unrelated_unsaved_work_is_kept(w):
    w.they_push("theirs", **{"b.txt": "bravo by Jane\n"})
    write(w.me, "c.txt", "charlie, unsaved\n")
    write(w.me, "notes.txt", "a new file\n")
    assert w.pull()["state"] == "merged"
    assert read(w.me, "c.txt") == "charlie, unsaved\n" and read(w.me, "notes.txt") == "a new file\n"


def test_the_pull_is_recorded_so_it_can_be_taken_back(w):
    old = disk(w.me)
    w.they_push("theirs", **{"a.txt": "alpha by Jane\n", "new__file.txt": "added\n"})
    write(w.me, "c.txt", "charlie, unsaved\n")
    old["c.txt"] = b"charlie, unsaved\n"
    assert w.pull()["state"] == "merged"
    cps = checkpoints(w.me)
    assert len(cps) == 1 and cps[0]["label"] == "Before getting the latest"
    assert history.text_at(w.me, cps[0]["id"], "a.txt") == "alpha\n"
    r = history.restore(w.me, cps[0]["id"])
    assert sorted(r["restored"] + r["deleted"]) == ["a.txt", "new/file.txt"]
    assert disk(w.me) == old


def test_refs_scriptorium_is_never_fetched(w):
    w.they_push("theirs", **{"a.txt": "alpha by Jane\n"})
    cp = history.checkpoint(w.they, kind="manual", label="theirs")
    g(w.they, "push", "-q", "origin", f"{history.REF_PREFIX}{cp['id']}:{history.REF_PREFIX}{cp['id']}")
    assert w.pull()["state"] == "merged"
    assert [r for r in g(w.me, "for-each-ref", "--format=%(refname)", "refs/scriptorium").splitlines()
            if r.endswith(cp["id"])] == []
    assert g(w.bare, "for-each-ref", "--format=%(refname)", "refs/scriptorium") != "", "planted on the remote"


@pytest.mark.parametrize("refspec,incoming", [("+refs/scriptorium/*:refs/scriptorium/*", False), ("+refs/*:refs/remotes/mirror/*", True)])
def test_refs_scriptorium_stays_out_even_with_a_wildcard_fetch_line(w, refspec, incoming):
    cp = f"{history.REF_PREFIX}20260101T000000-000001"
    g(w.they, "update-ref", cp, "HEAD")
    g(w.they, "push", "-q", "origin", f"{cp}:{cp}")
    assert cp in g(w.bare, "for-each-ref", "--format=%(refname)")
    g(w.me, "config", "--replace-all", "remote.origin.fetch", refspec)
    if not incoming:  # (a literal +refs/*:refs/* is refused by git itself in a paper with a branch checked out)
        g(w.me, "config", "--add", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*")
    if incoming:
        w.they_push("theirs", **{"a.txt": "alpha by Jane\n"})
        g(w.me, "config", "--add", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*")
    config_before = g(w.me, "config", "--local", "--list")
    r = w.pull()
    assert r["state"] == ("merged" if incoming else "current")
    V.remote(w.me, fetch=True)
    S.status(w.me, fetch=True)
    assert not [x for x in g(w.me, "for-each-ref", "--format=%(refname)").splitlines() if x.endswith("000001")]
    assert g(w.me, "config", "--local", "--list") == config_before, "nothing written to config"


# ===========================================================================
# pull: refusing without changing anything
# ===========================================================================

def test_unsaved_change_to_an_incoming_file_needs_a_version_first(w):
    w.they_push("theirs", **{"a.txt": "alpha by Jane\n", "b.txt": "bravo by Jane\n"})
    write(w.me, "a.txt", "alpha, unsaved\n")
    before = snap(w.me)
    r = w.pull()
    assert r == {"state": "needs_version", "files": ["a.txt"]}
    assert snap(w.me) == before
    assert checkpoints(w.me) == []


def test_an_untracked_file_that_incoming_adds_needs_a_version_first(w):
    w.they_push("theirs", **{"new__intro.txt": "theirs\n"})
    write(w.me, "new/intro.txt", "mine, not saved\n")
    before = snap(w.me)
    assert w.pull() == {"state": "needs_version", "files": ["new/intro.txt"]}
    assert snap(w.me) == before and checkpoints(w.me) == []


def test_a_staged_only_change_to_an_incoming_file_needs_a_version_first(w):
    w.they_push("theirs", **{"a.txt": "alpha by Jane\n"})
    write(w.me, "a.txt", "alpha, staged\n")
    g(w.me, "add", "a.txt")
    before = snap(w.me)
    assert w.pull() == {"state": "needs_version", "files": ["a.txt"]}
    assert snap(w.me) == before


def test_a_merge_version_cannot_be_made_over_files_staged_for_the_next_version(w):
    w.they_push("theirs", **{"b.txt": "bravo by Jane\n"})
    w.me_save("mine", **{"a.txt": "alpha two\n"})
    write(w.me, "notes.txt", "a new file\n")
    g(w.me, "add", "notes.txt")
    before = snap(w.me)
    assert w.pull() == {"state": "needs_version", "files": ["notes.txt"]}
    assert snap(w.me) == before and checkpoints(w.me) == []


def test_staged_files_do_not_stop_a_fast_forward(w):
    w.they_push("theirs", **{"b.txt": "bravo by Jane\n"})
    write(w.me, "notes.txt", "a new file\n")
    g(w.me, "add", "notes.txt")
    assert w.pull()["state"] == "merged"
    assert g(w.me, "diff", "--cached", "--name-only") == "notes.txt"


def test_after_saving_the_version_the_pull_goes_through(w):
    w.they_push("theirs", **{"a.txt": "alpha by Jane\n"})
    write(w.me, "a.txt", "alpha, unsaved\n")
    assert w.pull()["state"] == "needs_version"
    V.save(w.me, "keep mine", ["a.txt"])
    r = w.pull()
    assert r["state"] == "conflicts" and [c["path"] for c in r["files"]] == ["a.txt"]


def test_missing_identity_stops_before_anything_changes(w):
    w.they_push("theirs", **{"a.txt": "alpha by Jane\n"})
    g(w.me, "config", "--unset", "user.name")
    g(w.me, "config", "--unset", "user.email")
    before = snap(w.me)
    m = message(w.pull)
    assert "name and email" in m and "Scriptorium" in m
    assert snap(w.me) == before and checkpoints(w.me) == []


def test_no_remote(w):
    g(w.me, "remote", "remove", "origin")
    assert "no remote" in message(w.pull).lower()


def test_no_upstream_branch_is_connected(w):
    g(w.me, "config", "--unset", "branch.main.merge")
    before = snap(w.me)
    m = message(w.pull)
    assert "not connected" in m and "Push" in m
    assert snap(w.me) == before


def test_the_remote_lost_the_branch(w):
    g(w.me, "checkout", "-q", "-b", "side")
    g(w.me, "config", "branch.side.remote", "origin")
    g(w.me, "config", "branch.side.merge", "refs/heads/side")
    assert "no branch side" in message(w.pull)


def test_detached_head(w):
    g(w.me, "checkout", "-q", "--detach")
    before = snap(w.me)
    m = message(w.pull)
    assert "not on a branch" in m
    assert snap(w.me) == before


def test_a_pull_while_a_merge_is_under_way(w):
    assert conflict_over_doc(w)["state"] == "conflicts"
    m = message(w.pull)
    assert "already under way" in m
    assert merging(w.me)


def test_a_rebase_under_way_is_refused(w):
    gitdir = Path(g(w.me, "rev-parse", "--absolute-git-dir"))
    (gitdir / "rebase-merge").mkdir()
    assert "rebase" in message(w.pull).lower()


def test_fetch_failure_says_what_git_said(w):
    # Take the remote offline without deleting read-only Git objects on Windows.
    w.bare.rename(w.root / "offline.git")
    before = snap(w.me)
    m = message(w.pull)
    assert "Could not reach the remote" in m
    assert snap(w.me) == before


# ===========================================================================
# Conflicts
# ===========================================================================

def test_the_same_line_is_a_conflict_left_mid_merge(w):
    r = conflict_over_doc(w)
    assert r["state"] == "conflicts" and len(r["files"]) == 1
    f = r["files"][0]
    assert merging(w.me)
    assert (f["path"], f["kind"]) == ("doc.txt", "text")
    assert f["base"] == DOC
    assert f["ours"] == DOC.replace("Methods paragraph two.", "Methods by me.")
    assert f["theirs"] == DOC.replace("Methods paragraph two.", "Methods by them.")
    assert "<<<<<<<" in f["merged"] and ">>>>>>>" in f["merged"] and "Methods by me." in f["merged"]
    assert S.conflicts(w.me) == r["files"]
    assert V.remote(w.me)["ok"]


def test_resolve_by_text_then_finish(w):
    conflict_over_doc(w)
    mine, theirs = head(w.me), g(w.me, "rev-parse", "MERGE_HEAD")
    text = DOC.replace("Methods paragraph two.", "Methods by us both.")
    assert S.resolve(w.me, "doc.txt", text=text) == []
    assert merging(w.me), "still a merge until it is finished"
    r = S.finish(w.me)
    assert r["state"] == "merged" and r["versions"] == 1 and "doc.txt" in r["files"]
    assert parents(w.me) == [mine, theirs] and not merging(w.me)
    assert read(w.me, "doc.txt") == text
    assert g(w.me, "status", "--porcelain") == ""
    assert "#" not in g(w.me, "log", "-1", "--format=%B")


def test_resolve_by_side_ours(w):
    conflict_over_doc(w)
    assert S.resolve(w.me, "doc.txt", side="ours") == []
    S.finish(w.me)
    assert read(w.me, "doc.txt") == DOC.replace("Methods paragraph two.", "Methods by me.")


def test_resolve_by_side_theirs(w):
    conflict_over_doc(w)
    assert S.resolve(w.me, "doc.txt", side="theirs") == []
    S.finish(w.me)
    assert read(w.me, "doc.txt") == DOC.replace("Methods paragraph two.", "Methods by them.")


def test_text_with_conflict_markers_is_refused(w):
    r = conflict_over_doc(w)
    merged = r["files"][0]["merged"]
    m = message(S.resolve, w.me, "doc.txt", text=merged)
    assert "conflict markers" in m
    assert [c["path"] for c in S.conflicts(w.me)] == ["doc.txt"]
    assert read(w.me, "doc.txt") == merged, "the file on disk was not touched"
    # a line of equals signs alone is a heading underline, not a marker
    assert S.resolve(w.me, "doc.txt", text="Title\n=====\n\nbody\n") == []


def test_resolve_needs_exactly_one_of_text_and_side(w):
    conflict_over_doc(w)
    assert message(S.resolve, w.me, "doc.txt")
    assert message(S.resolve, w.me, "doc.txt", text="x", side="ours")
    assert message(S.resolve, w.me, "doc.txt", side="mine")
    assert "not in conflict" in message(S.resolve, w.me, "a.txt", side="ours")


def test_finish_with_files_left_names_them(w):
    conflict_over_doc(w)
    m = message(S.finish, w.me)
    assert "doc.txt" in m and "1 file" in m
    assert merging(w.me)


def test_finish_and_abort_with_nothing_under_way(w):
    assert "No merge" in message(S.finish, w.me)
    assert "No merge" in message(S.abort, w.me)
    assert "No merge" in message(S.resolve, w.me, "a.txt", side="ours")
    assert S.conflicts(w.me) == []


def test_abort_puts_back_the_working_tree_index_and_head(w):
    w.they_push("theirs", **{"doc.txt": DOC.replace("Methods paragraph two.", "Methods by them."),
                             "b.txt": "bravo by Jane\n"})
    w.me_save("mine", **{"doc.txt": DOC.replace("Methods paragraph two.", "Methods by me.")})
    write(w.me, "c.txt", "charlie, unsaved and unrelated\n")
    write(w.me, "notes.txt", "a new file\n")
    before = snap(w.me)
    r = w.pull()
    assert r["state"] == "conflicts" and merging(w.me)
    S.resolve(w.me, "doc.txt", side="theirs")
    assert snap(w.me) != before
    assert S.abort(w.me) == {"state": "aborted"}
    assert snap(w.me) == before
    assert len(checkpoints(w.me)) == 1, "the checkpoint stays"
    # and it can be tried again
    assert w.pull()["state"] == "conflicts"


def test_modify_delete_is_kind_deleted(w):
    w.they_push("theirs", **{"b.txt": None})
    w.me_save("mine", **{"b.txt": "bravo, improved\n"})
    r = w.pull()
    assert r["state"] == "conflicts"
    f = r["files"][0]
    assert (f["path"], f["kind"]) == ("b.txt", "deleted")
    assert (f["base"], f["ours"], f["theirs"]) == ("bravo\n", "bravo, improved\n", None)
    assert f["merged"] == "bravo, improved\n"
    assert S.resolve(w.me, "b.txt", side="theirs") == []
    S.finish(w.me)
    assert not (w.me / "b.txt").exists()
    assert "b.txt" not in g(w.me, "ls-files")


def test_modify_delete_kept_by_choosing_ours(w):
    w.they_push("theirs", **{"b.txt": None})
    w.me_save("mine", **{"b.txt": "bravo, improved\n"})
    w.pull()
    assert S.resolve(w.me, "b.txt", side="ours") == []
    S.finish(w.me)
    assert read(w.me, "b.txt") == "bravo, improved\n"


def test_deleted_by_me_changed_by_them(w):
    w.they_push("theirs", **{"b.txt": "bravo, improved\n"})
    w.me_save("mine", **{"b.txt": None})
    r = w.pull()
    f = r["files"][0]
    assert (f["kind"], f["ours"], f["theirs"]) == ("deleted", None, "bravo, improved\n")
    assert S.resolve(w.me, "b.txt", text="bravo, by hand\n") == []
    S.finish(w.me)
    assert read(w.me, "b.txt") == "bravo, by hand\n"


def test_binary_conflict(w):
    one, two, three = b"\x89PNG\0one", b"\x89PNG\0two", b"\x89PNG\0three"
    w.me_save("figure", **{"fig.png": one})
    g(w.me, "push", "-q", "origin", "main")
    g(w.they, "pull", "-q", "origin", "main")
    w.they_push("theirs", **{"fig.png": two})
    w.me_save("mine", **{"fig.png": three})
    r = w.pull()
    assert r["state"] == "conflicts"
    f = r["files"][0]
    assert f == {"path": "fig.png", "kind": "binary", "base": None, "ours": None, "theirs": None, "merged": None}
    assert "not a text file" in message(S.resolve, w.me, "fig.png", text="text")
    assert S.resolve(w.me, "fig.png", side="theirs") == []
    S.finish(w.me)
    assert (w.me / "fig.png").read_bytes() == two


def test_two_files_in_conflict_are_settled_one_at_a_time(w):
    w.they_push("theirs", **{"doc.txt": DOC.replace("Methods paragraph two.", "by them"), "a.txt": "alpha them\n"})
    w.me_save("mine", **{"doc.txt": DOC.replace("Methods paragraph two.", "by me"), "a.txt": "alpha me\n"})
    r = w.pull()
    assert [c["path"] for c in r["files"]] == ["a.txt", "doc.txt"]
    left = S.resolve(w.me, "a.txt", side="theirs")
    assert [c["path"] for c in left] == ["doc.txt"]
    assert "doc.txt" in message(S.finish, w.me)
    S.resolve(w.me, "doc.txt", side="ours")
    assert S.finish(w.me)["state"] == "merged"
    assert (read(w.me, "a.txt"), "by me" in read(w.me, "doc.txt")) == ("alpha them\n", True)


def test_file_names_with_spaces_and_non_ascii_letters(w):
    name = "notes sur l'étude é.txt"
    w.me_save("add", **{name: "un\n\ndeux\n\ntrois\n"})
    g(w.me, "push", "-q", "origin", "main")
    g(w.they, "pull", "-q", "origin", "main")
    w.they_push("theirs", **{name: "un\n\ndeux, par Jane\n\ntrois\n", "dossier é__figure ü.txt": "new\n"})
    write(w.me, "dossier é/figure ü.txt", "mine\n")
    st = S.status(w.me, fetch=True)
    assert st["incoming_files"] == sorted([name, "dossier é/figure ü.txt"], key=lambda s: s.encode())
    assert st["overlap"] == ["dossier é/figure ü.txt"]
    assert w.pull() == {"state": "needs_version", "files": ["dossier é/figure ü.txt"]}
    (w.me / "dossier é" / "figure ü.txt").unlink()
    (w.me / "dossier é").rmdir()
    w.me_save("mine", **{name: "un\n\ndeux, par John\n\ntrois\n"})
    r = w.pull()
    assert r["state"] == "conflicts" and [c["path"] for c in r["files"]] == [name]
    assert r["files"][0]["ours"] == "un\n\ndeux, par John\n\ntrois\n"
    assert S.resolve(w.me, name, text="un\n\ndeux, par nous\n\ntrois\n") == []
    assert S.finish(w.me)["state"] == "merged"
    assert read(w.me, name) == "un\n\ndeux, par nous\n\ntrois\n"
    assert read(w.me, "dossier é/figure ü.txt") == "new\n"


# ===========================================================================
# The ledger
# ===========================================================================

def three_comments() -> dict:
    return round_data(comment(1), comment(2), comment(3))


def test_two_coauthors_respond_to_different_comments_in_one_round(w):
    base = three_comments()
    seed_round(w, base)
    theirs = set_status(w.they, base, "JS1.02", "declined", "2026-12-03", "Not changing this.")
    save_round(w.they, theirs)
    commit_all(w.they, "their answers")
    g(w.they, "push", "-q", "origin", "main")
    mine = set_status(w.me, base, "JS1.01", "applied", "2026-12-02", "Fixed.")
    save_round(w.me, mine)
    commit_all(w.me, "my answers")
    r = w.pull()
    assert r["state"] == "merged", r
    assert S.conflicts(w.me) == [] and not merging(w.me)
    got = comments_by_id(w.me)
    assert (got["JS1.01"]["status"], got["JS1.01"]["response"]) == ("applied", "Fixed.")
    assert (got["JS1.02"]["status"], got["JS1.02"]["response"]) == ("declined", "Not changing this.")
    assert got["JS1.03"]["status"] == "open"
    view = read(w.me, "reviews/JS1/comments.md")
    assert "**applied**" in view and "**declined**" in view and "<<<<<<<" not in view
    assert g(w.me, "status", "--porcelain") == ""
    assert "reviews/JS1/comments.json" in r["files"] or r["versions"] == 1


def test_both_changed_the_same_comment_the_later_update_wins(w):
    base = three_comments()
    seed_round(w, base)
    save_round(w.they, set_status(w.they, base, "JS1.02", "declined", "2026-12-05", "No."))
    commit_all(w.they, "theirs")
    g(w.they, "push", "-q", "origin", "main")
    save_round(w.me, set_status(w.me, base, "JS1.02", "applied", "2026-12-02", "Yes."))
    commit_all(w.me, "mine")
    assert w.pull()["state"] == "merged"
    c = comments_by_id(w.me)["JS1.02"]
    assert (c["status"], c["response"], c["updated"]) == ("declined", "No.", "2026-12-05")
    assert "**declined**" in read(w.me, "reviews/JS1/comments.md")


def test_both_changed_the_same_comment_mine_is_later(w):
    base = three_comments()
    seed_round(w, base)
    save_round(w.they, set_status(w.they, base, "JS1.02", "declined", "2026-12-02", "No."))
    commit_all(w.they, "theirs")
    g(w.they, "push", "-q", "origin", "main")
    save_round(w.me, set_status(w.me, base, "JS1.02", "applied", "2026-12-05", "Yes."))
    commit_all(w.me, "mine")
    assert w.pull()["state"] == "merged"
    c = comments_by_id(w.me)["JS1.02"]
    assert (c["status"], c["response"], c["updated"]) == ("applied", "Yes.", "2026-12-05")


def test_a_tie_in_updated_goes_to_theirs(w):
    base = three_comments()
    seed_round(w, base)
    save_round(w.they, set_status(w.they, base, "JS1.02", "declined", "2026-12-04", "No."))
    commit_all(w.they, "theirs")
    g(w.they, "push", "-q", "origin", "main")
    save_round(w.me, set_status(w.me, base, "JS1.02", "applied", "2026-12-04", "Yes."))
    commit_all(w.me, "mine")
    assert w.pull()["state"] == "merged"
    assert comments_by_id(w.me)["JS1.02"]["status"] == "declined"


def test_a_ledger_conflict_beside_a_text_conflict_leaves_only_the_text(w):
    base = three_comments()
    seed_round(w, base)
    save_round(w.they, set_status(w.they, base, "JS1.02", "declined", "2026-12-05", "No."))
    write(w.they, "doc.txt", DOC.replace("Methods paragraph two.", "by them"))
    commit_all(w.they, "theirs")
    g(w.they, "push", "-q", "origin", "main")
    save_round(w.me, set_status(w.me, base, "JS1.02", "applied", "2026-12-02", "Yes."))
    write(w.me, "doc.txt", DOC.replace("Methods paragraph two.", "by me"))
    commit_all(w.me, "mine")
    r = w.pull()
    assert r["state"] == "conflicts" and [c["path"] for c in r["files"]] == ["doc.txt"]
    assert "<<<<<<<" not in read(w.me, "reviews/JS1/comments.json")
    assert "<<<<<<<" not in read(w.me, "reviews/JS1/comments.md")
    assert comments_by_id(w.me)["JS1.02"]["status"] == "declined"
    S.resolve(w.me, "doc.txt", side="ours")
    assert S.finish(w.me)["state"] == "merged"


def test_cancelling_after_a_ledger_merge_restores_the_ledger(w):
    base = three_comments()
    seed_round(w, base)
    save_round(w.they, set_status(w.they, base, "JS1.02", "declined", "2026-12-05", "No."))
    write(w.they, "doc.txt", DOC.replace("Methods paragraph two.", "by them"))
    commit_all(w.they, "theirs")
    g(w.they, "push", "-q", "origin", "main")
    save_round(w.me, set_status(w.me, base, "JS1.02", "applied", "2026-12-02", "Yes."))
    write(w.me, "doc.txt", DOC.replace("Methods paragraph two.", "by me"))
    commit_all(w.me, "mine")
    before = snap(w.me)
    assert w.pull()["state"] == "conflicts"
    S.abort(w.me)
    assert snap(w.me) == before


def test_a_tracked_issue_file_changed_on_both_sides(w):
    issue = {"schema": 1, "number": 42, "status": "open", "response": "", "posted": None, "kind": None,
             "group": None, "links": {}, "flags": [], "proposal": None, "changes": [], "resolved_in": None,
             "updated": "2026-12-01"}
    ours_ = {**issue, "status": "applied", "response": "Fixed.", "updated": "2026-12-02"}
    theirs_ = {**issue, "status": "declined", "response": "No.", "updated": "2026-12-03"}
    one_line = lambda d: json.dumps(d, sort_keys=True) + "\n"  # noqa: E731
    w.me_save("issue", **{"reviews__issues__42.json": one_line(issue)})
    g(w.me, "push", "-q", "origin", "main")
    g(w.they, "pull", "-q", "origin", "main")
    w.they_push("theirs", **{"reviews__issues__42.json": one_line(theirs_)})
    w.me_save("mine", **{"reviews__issues__42.json": one_line(ours_)})
    r = w.pull()
    assert r["state"] == "merged", r
    got = json.loads(read(w.me, "reviews/issues/42.json"))
    assert (got["status"], got["response"], got["updated"]) == ("declined", "No.", "2026-12-03")
    assert S.conflicts(w.me) == []


def test_invalid_ledger_json_goes_to_the_conflict_view_as_text(w):
    base = three_comments()
    seed_round(w, base)
    write(w.they, "reviews/JS1/comments.json", "{ this is not json, theirs\n")
    commit_all(w.they, "broken")
    g(w.they, "push", "-q", "origin", "main")
    save_round(w.me, set_status(w.me, base, "JS1.02", "applied", "2026-12-02", "Yes."))
    commit_all(w.me, "mine")
    r = w.pull()
    assert r["state"] == "conflicts"
    assert [(c["path"], c["kind"]) for c in r["files"]] == [("reviews/JS1/comments.json", "text")]
    assert r["files"][0]["theirs"] == "{ this is not json, theirs\n"
    # the view is never shown, and not decided by hand
    assert all(not c["path"].endswith("comments.md") for c in S.conflicts(w.me))
    assert "not valid JSON" in message(S.resolve, w.me, "reviews/JS1/comments.json", text="{ nope")
    fixed = set_status(w.me, base, "JS1.02", "applied", "2026-12-02", "Yes.")
    S.resolve(w.me, "reviews/JS1/comments.json", text=json.dumps(fixed, indent=1))
    assert S.conflicts(w.me) == []
    assert "<<<<<<<" not in read(w.me, "reviews/JS1/comments.md")
    assert "**applied**" in read(w.me, "reviews/JS1/comments.md")
    assert S.finish(w.me)["state"] == "merged"
    assert g(w.me, "status", "--porcelain") == ""


def test_sends_json_is_not_auto_merged(w):
    one = lambda d: json.dumps(d) + "\n"  # noqa: E731
    w.me_save("sends", **{"reviews__sends.json": one({"sends": []})})
    g(w.me, "push", "-q", "origin", "main")
    g(w.they, "pull", "-q", "origin", "main")
    w.they_push("theirs", **{"reviews__sends.json": one({"sends": [{"id": "theirs"}]})})
    w.me_save("mine", **{"reviews__sends.json": one({"sends": [{"id": "mine"}]})})
    r = w.pull()
    assert r["state"] == "conflicts" and [c["path"] for c in r["files"]] == ["reviews/sends.json"]


# ===========================================================================
# merge_ledger, pure
# ===========================================================================

def test_merge_ledger_keeps_a_comment_only_one_side_has_and_orders_them():
    ours = round_data(comment(1), comment(2))
    theirs = round_data(comment(1), comment(3), comment(4))
    m = S.merge_ledger(None, ours, theirs)
    assert [c["id"] for c in m["comments"]] == ["JS1.01", "JS1.02", "JS1.03", "JS1.04"]


def test_merge_ledger_with_no_base_takes_the_later_side_by_field():
    ours = round_data(comment(1, status="applied", response="mine", updated="2026-12-02"))
    theirs = round_data(comment(1, status="declined", response="theirs", updated="2026-12-04"))
    c = S.merge_ledger(None, ours, theirs)["comments"][0]
    assert (c["status"], c["response"], c["updated"]) == ("declined", "theirs", "2026-12-04")
    c = S.merge_ledger(None, theirs, ours)["comments"][0]
    assert (c["status"], c["response"], c["updated"]) == ("declined", "theirs", "2026-12-04")


def test_merge_ledger_ties_go_to_theirs():
    ours = round_data(comment(1, status="applied", updated="2026-12-02"))
    theirs = round_data(comment(1, status="declined", updated="2026-12-02"))
    assert S.merge_ledger(None, ours, theirs)["comments"][0]["status"] == "declined"


def test_merge_ledger_keeps_what_only_one_side_changed_whatever_the_dates():
    base = round_data(comment(1))
    ours = round_data(comment(1, response="my words", updated="2026-12-02"))
    theirs = round_data(comment(1, status="declined", updated="2026-12-09"))
    c = S.merge_ledger(base, ours, theirs)["comments"][0]
    assert (c["status"], c["response"], c["updated"]) == ("declined", "my words", "2026-12-09")


def test_merge_ledger_round_fields_and_extra_keys():
    ours = round_data(comment(1))
    ours["round"]["received"] = "2026-12-02"
    theirs = round_data(comment(1))
    theirs["round"]["reviewer"] = "Jane D."
    theirs["extra"] = 1
    m = S.merge_ledger(round_data(comment(1)), ours, theirs)
    assert (m["round"]["received"], m["round"]["reviewer"], m["extra"]) == ("2026-12-02", "Jane D.", 1)
    assert m["schema"] == 2


def test_merge_ledger_is_pure_and_total():
    base, ours, theirs = round_data(comment(1)), round_data(comment(1, status="applied")), round_data(comment(2))
    snapshot = copy.deepcopy((base, ours, theirs))
    S.merge_ledger(base, ours, theirs)
    assert (base, ours, theirs) == snapshot
    assert S.merge_ledger(None, {}, {}) == {}
    assert S.merge_ledger(None, {"comments": []}, theirs)["comments"] == theirs["comments"]
    assert S.merge_ledger("junk", ours, {"comments": "junk"})["comments"][0]["id"] == "JS1.01"
    assert S.merge_ledger(None, [], theirs) == theirs
    odd = {"comments": [{"no": "id"}, 3, None]}
    assert S.merge_ledger(None, odd, odd)["comments"] == odd["comments"]


def test_merge_ledger_one_issue_record():
    base = {"number": 42, "status": "open", "response": "", "updated": "2026-12-01"}
    ours = {**base, "response": "mine", "updated": "2026-12-03"}
    theirs = {**base, "status": "declined", "updated": "2026-12-02"}
    assert S.merge_ledger(base, ours, theirs) == {"number": 42, "status": "declined", "response": "mine",
                                                 "updated": "2026-12-03", "posted": None}
    both = S.merge_ledger(base, {**base, "status": "applied", "updated": "2026-12-03"},
                          {**base, "status": "declined", "updated": "2026-12-02"})
    assert both["status"] == "applied"


# ===========================================================================
# status
# ===========================================================================

def test_status_without_fetch_does_not_look_at_the_remote(w):
    w.they_push("theirs", **{"a.txt": "alpha by Jane\n"})
    tracking = g(w.me, "rev-parse", "refs/remotes/origin/main")
    st = S.status(w.me)
    assert g(w.me, "rev-parse", "refs/remotes/origin/main") == tracking
    assert st["ok"] and st["fetched"] is False and st["behind"] == 0
    assert (st["state"], st["incoming"], st["incoming_files"], st["overlap"]) == ("idle", [], [], [])
    assert st["identity"] == {"name": ME[0], "email": ME[1]}


def test_status_with_fetch_lists_what_is_incoming_newest_first(w):
    first = w.they_push("first", **{"a.txt": "alpha by Jane\n"})
    second = w.they_push("second", **{"b.txt": "bravo by Jane\n", "new__c.txt": "new\n"})
    st = S.status(w.me, fetch=True)
    assert st["ok"] and st["fetched"] is True and st["behind"] == 2
    assert [c["sha"] for c in st["incoming"]] == [second, first]
    assert [c["subject"] for c in st["incoming"]] == ["second", "first"]
    assert set(st["incoming"][0]) == {"sha", "short", "subject", "time", "author"}
    assert st["incoming_files"] == ["a.txt", "b.txt", "new/c.txt"]
    assert st["overlap"] == []
    # asking again, without fetching, says the same
    assert S.status(w.me)["incoming_files"] == st["incoming_files"]


def test_status_incoming_is_at_most_thirty(w):
    for i in range(32):
        w.they_push(f"v{i}", **{"a.txt": f"alpha {i}\n"})
    st = S.status(w.me, fetch=True)
    assert len(st["incoming"]) == 30 and st["incoming"][0]["subject"] == "v31"
    assert st["incoming_files"] == ["a.txt"]


def test_status_overlap_is_incoming_files_changed_or_present_here(w):
    w.they_push("theirs", **{"a.txt": "alpha by Jane\n", "b.txt": "bravo by Jane\n", "new__d.txt": "new\n"})
    write(w.me, "a.txt", "alpha, unsaved\n")
    write(w.me, "new/d.txt", "mine\n")
    write(w.me, "c.txt", "charlie, unsaved\n")
    st = S.status(w.me, fetch=True)
    assert st["incoming_files"] == ["a.txt", "b.txt", "new/d.txt"]
    assert st["overlap"] == ["a.txt", "new/d.txt"]


def test_status_state_merging_and_identity_missing(w):
    conflict_over_doc(w)
    g(w.me, "config", "--unset", "user.name")
    st = S.status(w.me)
    assert st["state"] == "merging" and st["identity"] is None and st["ok"]
    S.abort(w.me)
    assert S.status(w.me)["state"] == "idle"


def test_status_never_raises(tmp_path):
    st = S.status(tmp_path / "nowhere", fetch=True)
    assert st["ok"] is False and st["why"] and st["state"] == "idle" and st["incoming"] == []
    loose = tmp_path / "loose"
    loose.mkdir()
    assert S.status(loose)["ok"] is False


def test_status_with_no_remote_and_no_upstream(w):
    g(w.me, "remote", "remove", "origin")
    st = S.status(w.me, fetch=True)
    assert st["ok"] and st["remote"] is None and st["incoming"] == []
    g(w.me, "remote", "add", "origin", str(w.bare))
    st = S.status(w.me)
    assert st["ok"] and st["upstream"] is None and st["incoming"] == []


def test_status_on_a_detached_head(w):
    g(w.me, "checkout", "-q", "--detach")
    st = S.status(w.me, fetch=True)
    assert st["ok"] and st["branch"] is None and st["state"] == "idle"


# ===========================================================================
# set_identity
# ===========================================================================

def test_set_identity_writes_this_papers_config_only(w, tmp_path):
    g(w.me, "config", "--unset", "user.name")
    g(w.me, "config", "--unset", "user.email")
    r = S.set_identity(w.me, "  Maria Garcia ", "mgarcia@example.org")
    assert r == {"name": "Maria Garcia", "email": "mgarcia@example.org"}
    assert g(w.me, "config", "--local", "user.name") == "Maria Garcia"
    assert g(w.me, "config", "--local", "user.email") == "mgarcia@example.org"
    assert not (tmp_path / "home" / ".gitconfig").exists()
    assert not (tmp_path / "home" / ".config" / "git").exists()
    assert S.status(w.me)["identity"] == r
    w.they_push("theirs", **{"a.txt": "alpha by Jane\n"})
    w.me_save("mine", **{"b.txt": "bravo\nmine\n"})
    w.pull()
    assert g(w.me, "log", "-1", "--format=%an <%ae>") == "Maria Garcia <mgarcia@example.org>"


@pytest.mark.parametrize("name,email", [("", "a@b.org"), ("Jo\nSmith", "a@b.org"), ("John", ""), ("John", "nobody"),
                                        ("John", "a b@c.org"), ("John <x>", "a@b.org")])
def test_set_identity_refuses_nonsense(w, name, email):
    before = g(w.me, "config", "--local", "--list")
    assert message(S.set_identity, w.me, name, email)
    assert g(w.me, "config", "--local", "--list") == before


# ===========================================================================
# versions.py: credentials, the reworded error
# ===========================================================================

def test_fetch_and_push_pass_the_credential_arguments(w, monkeypatch):
    cred = ["-c", "credential.https://github.com.helper=!gh auth git-credential"]
    monkeypatch.setattr(V, "_credential_args", lambda: cred)
    calls = []
    real = V._call

    def spy(repo, *args, **kw):
        calls.append(args)
        return real(repo, *args, **kw)

    monkeypatch.setattr(V, "_call", spy)
    V.remote(w.me, fetch=True)
    w.me_save("mine", **{"a.txt": "alpha two\n"})
    V.push(w.me)
    g(w.they, "pull", "-q", "origin", "main")
    w.they_push("theirs", **{"b.txt": "bravo by Jane\n"})
    S.pull(w.me, w.reviews)
    net = [a for a in calls if "fetch" in a or "push" in a]
    assert len(net) == 3
    for a in net:
        assert a[:2] == V.NET_CONFIG and any(a[i:i + 2] == tuple(cred) for i in range(len(a) - 1)), a


def test_a_broken_or_missing_github_module_gives_no_arguments(monkeypatch):
    import sys
    import types

    import scriptorium

    monkeypatch.undo()  # the real helper, whatever github.py is or is not doing now
    broken = types.SimpleNamespace(git_credential_args=lambda: 1 / 0)
    monkeypatch.setitem(sys.modules, "scriptorium.github", broken)
    monkeypatch.setattr(scriptorium, "github", broken, raising=False)
    assert V._credential_args() == [] and S._credential_args() == []
    monkeypatch.setattr(broken, "git_credential_args", lambda: ["-c", "a=b"])
    assert V._credential_args() == ["-c", "a=b"] and S._credential_args() == ["-c", "a=b"]
    monkeypatch.setitem(sys.modules, "scriptorium.github", None)
    monkeypatch.delattr(scriptorium, "github", raising=False)
    assert V._credential_args() == []


def test_every_git_call_whose_words_are_matched_runs_in_the_english_locale(w, monkeypatch):
    """git's own words decide `kind` (offline, signed-out, no-access), the "refused push" advice and the unknown
    identity: a coauthor whose system speaks another language must not get `other` for them. Every git process
    started through `versions._call` (fetch, push, commit, merge) is given LC_ALL=C, over whatever the system has."""
    for k, v in (("LC_ALL", "de_DE.UTF-8"), ("LANG", "de_DE.UTF-8"), ("LANGUAGE", "de")):
        monkeypatch.setenv(k, v)
    seen: list[tuple[list[str], dict]] = []
    real = subprocess.Popen

    def spy(args, *a, **kw):
        if args and args[0] == "git" and ("start_new_session" in kw or "creationflags" in kw):   # versions._call's own
            seen.append((list(args), kw.get("env") or {}))
        return real(args, *a, **kw)

    monkeypatch.setattr(subprocess, "Popen", spy)
    write(w.me, "a.txt", "alpha two\n")
    V.save(w.me, "mine", ["a.txt"])                                   # commit
    V.remote(w.me, fetch=True)                                        # fetch
    V.push(w.me)                                                      # push
    g(w.they, "pull", "-q", "origin", "main")
    w.they_push("theirs", **{"b.txt": "bravo by Jane\n"})
    assert S.pull(w.me, w.reviews)["state"] == "merged"               # fetch, merge, (commit)
    w.they_push("theirs again", **{"doc.txt": DOC.replace("Methods paragraph two.", "Methods by them.")})
    w.me_save("mine again", **{"doc.txt": DOC.replace("Methods paragraph two.", "Methods by me.")})
    assert S.pull(w.me, w.reviews)["state"] == "conflicts"            # merge that stops
    S.resolve(w.me, "doc.txt", text=DOC.replace("Methods paragraph two.", "Both."))
    S.finish(w.me)                                                    # commit --no-edit
    verbs = {next(x for x in args[1:] if x in ("commit", "fetch", "push", "merge")) for args, _ in seen
             if any(x in ("commit", "fetch", "push", "merge") for x in args[1:])}
    assert verbs == {"commit", "fetch", "push", "merge"}
    assert all(env.get("LC_ALL") == "C" for _, env in seen), [a for a, env in seen if env.get("LC_ALL") != "C"]


def test_the_unknown_identity_is_still_told_in_a_system_that_is_not_english(w, monkeypatch):
    """The words `tell me who you are` come from git: only in English does the match work."""
    monkeypatch.setenv("LC_ALL", "de_DE.UTF-8")
    g(w.me, "config", "--unset", "user.name")
    g(w.me, "config", "--unset", "user.email")
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", os.devnull)
    monkeypatch.setenv("GIT_CONFIG_NOSYSTEM", "1")
    write(w.me, "a.txt", "alpha three\n")
    for k in ("GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL", "EMAIL"):
        monkeypatch.delenv(k, raising=False)
    m = message(V.save, w.me, "no one", ["a.txt"])
    assert m == V.IDENTITY_HELP or "git config user.name" in m


def test_a_rejected_push_points_to_get_the_latest(w):
    w.they_push("theirs", **{"b.txt": "bravo by Jane\n"})
    w.me_save("mine", **{"a.txt": "alpha two\n"})
    m = message(V.push, w.me)
    assert "Get the Latest" in m and "git pull" not in m
    assert S.pull(w.me, w.reviews)["state"] == "merged"
    assert V.push(w.me)["ahead"] == 0


def test_saving_a_version_is_refused_while_the_merge_is_under_way(w):
    conflict_over_doc(w)
    assert "merge is under way" in message(V.save, w.me, "too soon")


# ===========================================================================
# `author` on incoming versions, and `kind` on what is not success
# ===========================================================================

def test_incoming_versions_carry_their_author(w):
    w.they_push("theirs", **{"a.txt": "alpha by Jane\n"})
    st = S.status(w.me, fetch=True)
    assert [(v["subject"], v["author"]) for v in st["incoming"]] == [("theirs", "Jane Doe")]
    assert st["kind"] is None


@pytest.mark.parametrize("text, kind", [
    ("fatal: Authentication failed for 'https://github.com/x/y.git/'", "signed-out"),
    ("fatal: could not read Username for 'https://github.com': terminal prompts disabled", "signed-out"),
    ("remote: Invalid username or password.", "signed-out"),
    ("remote: Repository not found.\nfatal: repository 'https://github.com/x/y.git/' not found", "no-access"),
    ("ERROR: Permission denied (publickey).", "no-access"),
    ("fatal: unable to access 'https://github.com/x/y.git/': The requested URL returned error: 403", "no-access"),
    ("fatal: unable to access 'https://github.com/x/y.git/': Could not resolve host: github.com", "offline"),
    ("fatal: unable to access 'x': Failed to connect to github.com port 443: Connection refused", "offline"),
    ("something nobody planned", "other"), ("", "other")])
def test_the_kind_of_what_git_said(text, kind):
    assert S.kind_of(text) == kind


def pull_kind(w):
    with pytest.raises(HistoryError) as e:
        w.pull()
    return e.value.kind


def test_every_failure_of_getting_the_latest_has_its_kind(w):
    w.they_push("theirs", **{"a.txt": "alpha by Jane\n"})
    g(w.me, "remote", "set-url", "origin", "https://127.0.0.1:9/x.git")
    assert pull_kind(w) == "offline"
    g(w.me, "remote", "set-url", "origin", str(w.root / "gone.git"))
    assert pull_kind(w) == "no-access"                                   # git: not a repository (GitHub: not found)
    g(w.me, "remote", "set-url", "origin", str(w.bare))
    g(w.me, "config", "--unset", "branch.main.merge")
    assert pull_kind(w) == "no-remote"
    g(w.me, "config", "branch.main.merge", "refs/heads/main")
    g(w.me, "remote", "remove", "origin")
    assert pull_kind(w) == "no-remote"
    g(w.me, "remote", "add", "origin", str(w.bare))
    g(w.me, "fetch", "-q", "origin")
    g(w.me, "branch", "-q", "--set-upstream-to=origin/main", "main")
    g(w.me, "config", "--unset", "user.name")
    g(w.me, "config", "--unset", "user.email")
    assert pull_kind(w) == "identity"
    identify(w.me)
    g(w.me, "checkout", "-q", "--detach")
    assert pull_kind(w) == "other"


def test_a_merge_under_way_is_unfinished_in_every_call(w):
    conflict_over_doc(w)
    assert pull_kind(w) == "unfinished"
    with pytest.raises(HistoryError) as e:
        S.finish(w.me)
    assert e.value.kind == "unfinished"
    st = S.status(w.me)
    assert (st["state"], st["kind"]) == ("merging", "unfinished")


def test_status_says_why_it_is_not_success(w, tmp_path):
    assert S.status(w.me)["kind"] is None
    g(w.me, "remote", "set-url", "origin", "https://127.0.0.1:9/x.git")
    st = S.status(w.me, fetch=True)
    assert st["fetch_error"] and st["kind"] == "offline"
    g(w.me, "remote", "set-url", "origin", str(w.root / "gone.git"))
    assert S.status(w.me, fetch=True)["kind"] == "no-access"
    g(w.me, "remote", "remove", "origin")
    assert S.status(w.me)["kind"] == "no-remote"
    assert S.status(tmp_path / "nowhere")["kind"] == "other"


def test_set_identity_and_resolve_errors_are_other(w):
    with pytest.raises(HistoryError) as e:
        S.set_identity(w.me, "", "a@b.org")
    assert e.value.kind == "other"
    with pytest.raises(HistoryError) as e:
        S.abort(w.me)
    assert e.value.kind == "other"


# ===========================================================================
# Tracked issue files through a merge (`posted`, pin 16)
# ===========================================================================

def tracked(**kw) -> dict:
    return {"schema": 1, "number": 1, "status": "open", "response": "", "kind": None, "group": None, "links": {},
            "flags": [], "proposal": None, "changes": [], "resolved_in": None, "updated": "2026-12-01", **kw}


def put_tracked(repo, number: int, data: dict) -> None:
    write(repo, f"reviews/issues/{number}.json", json.dumps(data, indent=1) + "\n")


def test_both_changed_one_issues_file_merges_without_a_conflict_and_keeps_posted(w):
    base = tracked()
    put_tracked(w.me, 1, base)
    commit_all(w.me, "issue file")
    g(w.me, "push", "-q", "origin", "main")
    g(w.they, "pull", "-q", "origin", "main")
    put_tracked(w.they, 1, tracked(status="applied", response="Done.", updated="2026-12-03",
                                   posted={"comment_id": 55, "sha1": "abc"}))
    commit_all(w.they, "they answered")
    g(w.they, "push", "-q", "origin", "main")
    put_tracked(w.me, 1, tracked(kind="wording", flags=["checked"], updated="2026-12-04"))
    commit_all(w.me, "I tagged it")
    r = w.pull()
    assert r["state"] == "merged", r
    got = json.loads(read(w.me, "reviews/issues/1.json"))
    assert got["posted"] == {"comment_id": 55, "sha1": "abc"}
    assert (got["status"], got["response"], got["kind"], got["flags"]) == ("applied", "Done.", "wording", ["checked"])
    assert not merging(w.me)


def test_both_posted_keeps_the_higher_comment_id():
    assert S._merge_posted({"comment_id": 7, "sha1": "a"}, {"comment_id": 9, "sha1": "b"}) == {"comment_id": 9, "sha1": "b"}
    assert S._merge_posted({"comment_id": 9, "sha1": "b"}, {"comment_id": 7, "sha1": "a"}) == {"comment_id": 9, "sha1": "b"}
    assert S._merge_posted(None, {"comment_id": 7, "sha1": "a"}) == {"comment_id": 7, "sha1": "a"}
    assert S._merge_posted({"comment_id": 7, "sha1": "a"}, None) == {"comment_id": 7, "sha1": "a"}
    assert S._merge_posted(None, None) is None
    merged = S.merge_ledger(tracked(), tracked(posted={"comment_id": 3, "sha1": "x"}, updated="2026-12-05"),
                            tracked(posted={"comment_id": 4, "sha1": "y"}, updated="2026-12-02"))
    assert merged["posted"] == {"comment_id": 4, "sha1": "y"}          # the higher id, whoever is later


def test_a_merged_round_comes_out_with_the_view_a_fresh_regeneration_gives(w):
    data = round_data(comment(1), comment(2))
    seed_round(w, data)
    theirs = set_status(w.they, copy.deepcopy(data), "JS1.01", "applied", "2026-12-03", "Done.")
    save_round(w.they, theirs)
    commit_all(w.they, "theirs")
    g(w.they, "push", "-q", "origin", "main")
    mine = set_status(w.me, copy.deepcopy(data), "JS1.02", "declined", "2026-12-04", "No.")
    save_round(w.me, mine)
    commit_all(w.me, "mine")
    assert w.pull()["state"] == "merged"
    rd = w.me / "reviews" / "JS1"
    merged = json.loads((rd / "comments.json").read_text(encoding="utf-8"))
    on_disk = (rd / "comments.md").read_text(encoding="utf-8")
    with S._in(w.me):
        ledger.write_view(rd, merged)
    assert (rd / "comments.md").read_text(encoding="utf-8") == on_disk
    assert g(w.me, "status", "--porcelain") == ""


def test_a_merged_tracked_file_keeps_posted_null_when_neither_side_posted():
    merged = S.merge_ledger(tracked(), tracked(kind="wording", updated="2026-12-03"), tracked(flags=["x"], updated="2026-12-04"))
    assert "posted" in merged and merged["posted"] is None
    assert (merged["kind"], merged["flags"]) == ("wording", ["x"])

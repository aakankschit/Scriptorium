"""The amendments to docs/collaboration-contract.md made after the first wave: `github.logout`,
`account()`'s `id` and `email`, `author` on incoming versions, `kind` on sync failures
(section 3.1), pins 16 and 17 of section 3.2a ("never twice"; 17 is the app's and is not
tested here), and the `ledger.set` row of section 4 (the ledger-side notes) with `issues.push`.

Written blind, from the contract alone, as test_issues_contract.py and test_sync_contract.py
were, and it borrows their fixtures and helpers. Everything runs on the stand-in for `gh`
(tests/fakegh.py) and on bare repositories under tmp_path.

How the unreachable was reached, and what was not:
- `ledger.set` is a backend call (server.py). The module-level function the existing tests use,
  `ledger.set_fields`, is called with `post=` here; if that is not the place the ledger-side
  notes are made, the notes tests fail with a TypeError (a contract gap, reported).
- `issues.push` is `push_status(post=True)`.
- Not reachable: the app calling `issues.push` straight after `ledger.set`; `kind` values
  `offline`, `signed-out` and `no-access` of a `sync.*` call (git talks to a bare repository
  on disk, never through the stand-in); `kind` of a push refused because the remote is ahead
  (versions.py is not in the contract's `kind` list).
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import threading
from pathlib import Path

import pytest

pytestmark = pytest.mark.skipif(not shutil.which("git"), reason="needs git")

from test_issues_contract import (  # noqa: E402,F401  (fixtures and helpers of the earlier workers)
    SLUG, cache_of, decide, draft, gh, git, hermetic, issues, ledger, loaded, new_draft, one, pending_of,
    read_local, reviews, round_dir, snapshot, store, submitted, three_drafts, write_local, write_tracked)
from test_sync_contract import (  # noqa: E402,F401
    INTRO, MINE, THEIRS, RESULTS, by_id, commit, configure, g, line_edit, merging, pair, paths_of, put, read,
    start_conflict)

from scriptorium import github, sync  # noqa: E402


# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------

def comments_on(gh, number: int) -> list[dict]:
    return [c for c in gh.comments() if c.get("issue_number") == number]


def tracked_of(paper: Path, number: int) -> dict:
    return json.loads((round_dir(paper) / f"{number}.json").read_text(encoding="utf-8"))


def local_note(paper: Path, number: int) -> dict:
    return read_local(paper).get(str(number)) or {}


def closes(gh, since: int = 0) -> list[dict]:
    return [c for c in gh.matching("PATCH", rf"repos/{SLUG}/issues/\d+", since)
            if ((c.get("request") or {}).get("body") or {}).get("state") == "closed"]


def prepare(gh, how: str, *, status="applied", response="First answer.") -> None:
    """Issue 1 of three is brought to one of three starting points:
    open        open on GitHub, nothing posted
    unposted    closed on GitHub by someone else (completed), nothing posted by this computer
    posted      closed by this computer: `status` and `response` posted"""
    submitted(gh)
    if how == "unposted":
        with gh.fake.edit() as s:
            i = next(i for i in s["repos"][SLUG]["issues"] if i["number"] == 1)
            i["state"], i["state_reason"] = "closed", "completed"
    issues.sync(gh.paper, reviews(gh.paper))
    if how == "posted":
        decide(gh, "ISSUE.1", status, response)
        issues.push_status(gh.paper, reviews(gh.paper), "ISSUE.1", post=True)
        assert gh.issue(1)["state"] == "closed" and len(comments_on(gh, 1)) == 1
        assert local_note(gh.paper, 1).get("pending") is None


def set_it(gh, cid="ISSUE.1", *, note=None, **kw):
    """A person's change through the module-level entry (`ledger.set_fields`); `note` is the note
    `ledger.set` would have made, written to local.json by hand (the contract gives its shape)."""
    c = ledger.set_fields(reviews(gh.paper), cid, **kw)
    if note:
        number = cid.split(".")[1]
        local = read_local(gh.paper)
        local[number] = {"current": None, **local.get(number, {}), "pending": note, "pending_why": None}
        write_local(gh.paper, local)
    return c


def server_set(gh, cid="ISSUE.1", *, post, **kw):
    """`ledger.set` at module level (pin 19): set_fields, then note_issue_status for an ISSUE id."""
    c = ledger.set_fields(reviews(gh.paper), cid, **kw)
    ledger.note_issue_status(reviews(gh.paper), cid, kw.get("status"), post)
    return c


def kind_of(call):
    """The `kind` of a failed `sync.*` call, whether it is raised (an attribute) or returned (a key)."""
    try:
        r = call()
    except SystemExit as e:
        return getattr(e, "kind", None), "raised"
    return (r.get("kind") if isinstance(r, dict) else None), "returned"


def commit_as(repo: Path, name: str, email: str, msg: str, files: dict, *, committer: tuple | None = None) -> str:
    for rel, text in files.items():
        put(repo, rel, text)
    env = {**os.environ, "GIT_AUTHOR_NAME": name, "GIT_AUTHOR_EMAIL": email,
           "GIT_COMMITTER_NAME": (committer or (name, email))[0], "GIT_COMMITTER_EMAIL": (committer or (name, email))[1]}
    subprocess.run(["git", "add", "-A"], cwd=repo, check=True, capture_output=True, env=env)
    subprocess.run(["git", "commit", "-q", "-m", msg], cwd=repo, check=True, capture_output=True, env=env)
    return g(repo, "rev-parse", "HEAD")


# ---------------------------------------------------------------------------
# account(): id and email
# ---------------------------------------------------------------------------

def test_account_signed_in_carries_the_id_and_the_public_email(gh):
    a = github.account()
    assert a["signed_in"] is True and a["login"] == "jsmith"
    assert {"installed", "signed_in", "login", "name", "why", "id", "email"} <= set(a)
    assert a["id"] == 1001 and isinstance(a["id"], int)
    assert a["email"] is None, "the public email is often null"
    with gh.fake.edit() as s:
        s["email"] = "jsmith@example.org"
    assert github.account()["email"] == "jsmith@example.org"


def test_account_signed_out_has_null_id_and_email(gh):
    with gh.fake.edit() as s:
        s["signed_in"] = False
    a = github.account()
    assert a["signed_in"] is False and a["login"] is None
    assert "id" in a and "email" in a and a["id"] is None and a["email"] is None


def test_account_signed_out_by_the_network_has_null_id_and_email(gh):
    gh.set_control("signed-out")
    a = github.account()
    assert a["signed_in"] is False
    assert "id" in a and "email" in a and a["id"] is None and a["email"] is None


def test_account_offline_still_says_signed_in_with_a_why_and_has_no_id_or_email(gh):
    with gh.fake.edit() as s:
        s["email"] = "jsmith@example.org"
    gh.set_control("offline")
    a = github.account()                                        # never raises
    assert a["signed_in"] is True and isinstance(a["why"], str) and a["why"]
    assert "id" in a and "email" in a, "the keys are always there"
    assert a["id"] is None and a["email"] is None, "carried 'when signed in and reachable' only"


# ---------------------------------------------------------------------------
# logout()
# ---------------------------------------------------------------------------

def logout_calls(gh) -> list[list[str]]:
    return [c["argv"] for c in gh.calls() if c["argv"][:2] == ["auth", "logout"]]


def test_logout_with_one_stored_account_signs_out_and_returns_the_account(gh):
    r = github.logout()
    assert r["signed_in"] is False and r["login"] is None and r["id"] is None and r["email"] is None
    assert gh.fake.state["signed_in"] is False
    assert github.account()["signed_in"] is False
    calls = logout_calls(gh)
    assert calls, "gh auth logout was run"
    argv = calls[0]
    assert argv[argv.index("--hostname") + 1] == "github.com"
    if "--user" in argv:
        assert argv[argv.index("--user") + 1] == "jsmith"


def test_logout_with_two_stored_accounts_signs_out_only_the_shown_one(gh):
    with gh.fake.edit() as s:
        s["others"] = ["jdoe"]
    r = github.logout()
    argv = logout_calls(gh)
    assert len(argv) == 1 and argv[0][argv[0].index("--user") + 1] == "jsmith"
    assert "--hostname" in argv[0] and argv[0][argv[0].index("--hostname") + 1] == "github.com"
    assert r["signed_in"] is True and r["login"] == "jdoe", "gh made the other account active; that is what is returned"
    assert github.account()["login"] == "jdoe"
    github.logout()
    assert github.account()["signed_in"] is False



def test_logout_when_gh_refuses_raises_and_keeps_the_sign_in(gh):
    gh.fake.control(fail_logout="gh could not remove the token from the keychain")
    with pytest.raises(SystemExit) as e:
        github.logout()
    assert isinstance(e.value.code, str) and e.value.code.strip()
    assert gh.fake.state["signed_in"] is True and github.account()["signed_in"] is True


def test_logout_offline_does_not_claim_what_did_not_happen(gh):
    gh.set_control("offline")
    try:
        r = github.logout()
    except SystemExit as e:
        assert isinstance(e.code, str) and e.code.strip()
        assert gh.fake.state["signed_in"] is True
        return
    assert r["signed_in"] is (gh.fake.state["signed_in"] is True)


def test_logout_when_not_signed_in_is_not_a_crash(gh):
    with gh.fake.edit() as s:
        s["signed_in"] = False
    try:
        r = github.logout()
    except SystemExit:
        return
    assert r["signed_in"] is False


# ---------------------------------------------------------------------------
# sync.status(): author on incoming versions
# ---------------------------------------------------------------------------

def test_every_incoming_version_carries_its_authors_name(pair):
    commit_as(pair.theirs, "John Smith", "jsmith@example.org", "First of theirs",
              {"sections/_results.qmd": line_edit(RESULTS, "line 12", "line twelve")})
    commit_as(pair.theirs, "Jane Doe", "jdoe@example.org", "Second of theirs",
              {"sections/_results.qmd": line_edit(RESULTS, "line 11", "line eleven")},
              committer=("Maria Garcia", "mgarcia@example.org"))
    commit_as(pair.theirs, "Maria Garcia", "mgarcia@example.org", "Third of theirs", {"sections/_x.qmd": "x\n"})
    g(pair.theirs, "push", "-q", "origin", "main")
    s = sync.status(pair.mine, fetch=True)
    assert [c["subject"] for c in s["incoming"]] == ["Third of theirs", "Second of theirs", "First of theirs"]
    assert [c["author"] for c in s["incoming"]] == ["Maria Garcia", "Jane Doe", "John Smith"], \
        "the author's name, not the committer's, newest first"
    assert all(isinstance(c["author"], str) for c in s["incoming"])


def test_incoming_is_empty_and_so_has_no_author_when_nothing_is_incoming(pair):
    assert sync.status(pair.mine, fetch=True)["incoming"] == []


# ---------------------------------------------------------------------------
# kind of a sync failure
# ---------------------------------------------------------------------------

KINDS = {"offline", "signed-out", "no-remote", "no-access", "identity", "unfinished", "other"}


def test_status_of_a_paper_with_no_remote_is_a_failure_of_kind_no_remote(tmp_path, paper):
    configure(paper)
    s = sync.status(paper, fetch=True)
    # versions.remote says ok True with `remote` None here; whether that counts as "not success" is
    # unclear in the contract (reported). A paper that cannot be fetched from must say why, by kind.
    assert s["remote"] is None
    assert s.get("kind") == "no-remote", s


def test_pull_of_a_paper_with_no_remote_fails_with_kind_no_remote(paper):
    configure(paper)
    kind, how = kind_of(lambda: sync.pull(paper, paper / "reviews"))
    assert kind == "no-remote", f"pull {how}"


def test_pull_while_a_merge_is_unfinished_fails_with_kind_unfinished(pair):
    assert start_conflict(pair)["state"] == "conflicts"
    kind, how = kind_of(lambda: sync.pull(pair.mine, pair.reviews))
    assert kind == "unfinished", f"pull {how}"
    assert merging(pair.mine), "the merge under way is left as it was"


def test_finish_with_conflicts_remaining_fails_with_kind_unfinished(pair):
    start_conflict(pair)
    kind, how = kind_of(lambda: sync.finish(pair.mine))
    assert kind == "unfinished", f"finish {how}"


def test_pull_that_needs_a_merge_version_with_no_git_name_fails_with_kind_identity(pair, monkeypatch):
    commit(pair.theirs, "Theirs", {"sections/_results.qmd": line_edit(RESULTS, "line 12", "line twelve")}, push=True)
    commit(pair.mine, "Mine", {"sections/_results.qmd": line_edit(RESULTS, "line 1.", "line one.")})
    for k in ("GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"):
        monkeypatch.delenv(k, raising=False)
    g(pair.mine, "config", "--unset", "user.name")
    g(pair.mine, "config", "--unset", "user.email")
    g(pair.mine, "config", "user.useConfigOnly", "true")
    assert sync.status(pair.mine)["identity"] is None
    head = g(pair.mine, "rev-parse", "HEAD")
    kind, how = kind_of(lambda: sync.pull(pair.mine, pair.reviews))
    assert kind == "identity", f"pull {how}"
    assert g(pair.mine, "rev-parse", "HEAD") == head


def test_a_failure_of_any_kind_names_one_of_the_seven(pair):
    start_conflict(pair)
    kind, _ = kind_of(lambda: sync.pull(pair.mine, pair.reviews))
    assert kind in KINDS


def test_a_success_carries_no_kind(pair):
    commit(pair.theirs, "Theirs", {"sections/_results.qmd": line_edit(RESULTS, "line 12", "line twelve")}, push=True)
    for r in (sync.status(pair.mine, fetch=True), sync.pull(pair.mine, pair.reviews), sync.pull(pair.mine, pair.reviews)):
        assert not r.get("kind"), r


# ---------------------------------------------------------------------------
# ledger.set: the ledger-side notes (never calls GitHub)
# ---------------------------------------------------------------------------

# starting point, new status, response ("" | "same" | "new"), post -> note after the call
# "disagree": the status closes an open issue, or opens a closed one
# "agree": it closes a closed issue or leaves an open one open
NOTE_ROWS = []
for _post in (False, True):
    for _resp in ("", "new"):
        NOTE_ROWS += [
            ("open", "declined", _resp, _post, "retry" if _post else "held"),      # disagrees
            ("open", "applied", _resp, _post, "retry" if _post else "held"),
            ("open", "partial", _resp, _post, None),                               # agrees
            ("open", "deferred", _resp, _post, None),
            ("unposted", "partial", _resp, _post, "retry" if _post else "held"),   # reopens
        ]
    NOTE_ROWS += [
        ("unposted", "applied", "", _post, None),                  # agrees, nothing to say
        ("unposted", "applied", "new", _post, "held"),             # agrees, GitHub lacks the response: held whatever post says
        ("unposted", "declined", "new", _post, "held"),
        ("posted", "applied", "same", _post, None),                # agrees, GitHub has exactly this
        ("posted", "applied", "", _post, None),
        ("posted", "applied", "new", _post, "held"),               # differs from the one last posted
        ("posted", "answered", "same", _post, None),
        ("posted", "partial", "same", _post, "retry" if _post else "held"),
        ("posted", "partial", "new", _post, "retry" if _post else "held"),
    ]


@pytest.mark.parametrize("how, status, resp, post, want", NOTE_ROWS)
def test_ledger_set_notes_only_what_github_lacks_and_never_calls_github(gh, how, status, resp, post, want):
    prepare(gh, how)
    response = {"": "", "same": "First answer.", "new": "A different answer."}[resp]
    mark = len(gh.calls())
    c = server_set(gh, status=status, response=response, post=post)
    assert len(gh.calls()) == mark, "ledger.set itself never calls GitHub"
    assert c["id"] == "ISSUE.1" and c["status"] == status and c["response"] == response
    note = local_note(gh.paper, 1)
    assert note.get("pending") == want, note
    assert not note.get("pending_why"), "a retry note starts with no why; a cleared one has none"
    assert one(loaded(gh.paper), "ISSUE.1")["issue"]["pending"] == want
    settled = {"open": "open", "unposted": "applied", "posted": "applied"}[how]
    if (status, response) == (settled, "") and how != "posted":
        assert not (round_dir(gh.paper) / "1.json").exists(), "all defaults: no tracked file"
    else:
        want_status = "open" if (status == settled and how != "posted") else status   # settled status is not written
        assert tracked_of(gh.paper, 1)["status"] == want_status and tracked_of(gh.paper, 1)["response"] == response


@pytest.mark.parametrize("post", [False, True])
@pytest.mark.parametrize("before", ["held", "retry"])
def test_a_status_that_agrees_clears_an_earlier_note_and_its_why(gh, before, post):
    prepare(gh, "open")
    server_set(gh, status="declined", response="", post=(before == "retry"))
    note = local_note(gh.paper, 1)
    assert note["pending"] == before
    if before == "retry":
        note = {**read_local(gh.paper)["1"], "pending_why": "GitHub could not be reached."}
        write_local(gh.paper, {**read_local(gh.paper), "1": note})
    server_set(gh, status="partial", response="Words.", post=post)
    assert local_note(gh.paper, 1).get("pending") is None
    assert not local_note(gh.paper, 1).get("pending_why")


@pytest.mark.parametrize("post", [False, True])
def test_a_retry_note_has_no_why_even_after_an_earlier_failure(gh, post):
    prepare(gh, "open")
    server_set(gh, status="declined", response="", post=True)
    write_local(gh.paper, {"1": {**local_note(gh.paper, 1), "pending": "retry", "pending_why": "Offline since noon."}})
    server_set(gh, status="applied", response="", post=post)
    note = local_note(gh.paper, 1)
    assert note["pending"] == ("retry" if post else "held") and not note.get("pending_why")


def test_the_note_of_one_issue_is_left_alone_by_a_change_to_another(gh):
    prepare(gh, "open")
    server_set(gh, "ISSUE.2", status="declined", response="No.", post=False)
    server_set(gh, "ISSUE.1", status="partial", response="Thinking.", post=True)
    assert local_note(gh.paper, 2).get("pending") == "held"
    assert local_note(gh.paper, 1).get("pending") is None


def test_a_response_alone_on_an_open_comment_sets_no_note_whatever_post_says(gh):
    prepare(gh, "open")
    server_set(gh, response="Working on it.", post=True)
    assert local_note(gh.paper, 1).get("pending") is None
    server_set(gh, response="Still working.", post=False)
    assert local_note(gh.paper, 1).get("pending") is None


def test_a_response_never_posts_by_typing_alone(gh):
    prepare(gh, "unposted")
    mark = len(gh.calls())
    server_set(gh, status="applied", response="Typed, not posted.", post=True)
    assert gh.writes(mark) == [] and comments_on(gh, 1) == []
    assert local_note(gh.paper, 1)["pending"] == "held"


# ---------------------------------------------------------------------------
# issues.push (push_status, post=True): a held or retry change, the response once
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("post_on_set", [False, True])
def test_push_posts_a_held_or_retry_status_change(gh, post_on_set):
    prepare(gh, "open")
    set_it(gh, status="declined", response="We keep this wording.", note=("retry" if post_on_set else "held"))
    assert local_note(gh.paper, 1)["pending"] == ("retry" if post_on_set else "held")
    mark = len(gh.calls())
    r = issues.push_status(gh.paper, reviews(gh.paper), "ISSUE.1", post=True)
    i = gh.issue(1)
    assert (i["state"], i["state_reason"]) == ("closed", "not_planned")
    cs = comments_on(gh, 1)
    assert len(cs) == 1 and cs[0]["body"] == "We keep this wording."
    assert len(closes(gh, mark)) == 1
    assert local_note(gh.paper, 1).get("pending") is None
    assert r["issue"]["pending"] is None and r["issue"]["state"] == "closed"
    assert tracked_of(gh.paper, 1)["posted"]["comment_id"] == cs[0]["id"]
    assert one(loaded(gh.paper), "ISSUE.1")["status"] == "declined"


def test_push_posts_the_held_response_of_an_issue_already_closed_on_github(gh):
    prepare(gh, "unposted")
    set_it(gh, status="applied", response="Fixed in Methods.", note="held")
    assert local_note(gh.paper, 1)["pending"] == "held"
    r = issues.push_status(gh.paper, reviews(gh.paper), "ISSUE.1", post=True)
    cs = comments_on(gh, 1)
    assert len(cs) == 1 and cs[0]["body"] == "Fixed in Methods."
    assert gh.issue(1)["state"] == "closed" and gh.issue(1)["state_reason"] == "completed"
    assert local_note(gh.paper, 1).get("pending") is None and r["issue"]["pending"] is None
    assert tracked_of(gh.paper, 1)["posted"]["comment_id"] == cs[0]["id"]


def test_the_response_is_posted_once_then_edited_and_never_repeated(gh):
    prepare(gh, "open")
    set_it(gh, status="applied", response="First answer.")
    issues.push_status(gh.paper, reviews(gh.paper), "ISSUE.1", post=True)
    first = comments_on(gh, 1)
    assert len(first) == 1 and first[0]["body"] == "First answer."
    cid = tracked_of(gh.paper, 1)["posted"]["comment_id"]
    assert cid == first[0]["id"]

    # the same words again, a different closing status: nothing to say, nothing sent to the comment
    mark = len(gh.calls())
    set_it(gh, status="declined", response="First answer.")
    issues.push_status(gh.paper, reviews(gh.paper), "ISSUE.1", post=True)
    assert gh.matching("POST", rf"repos/{SLUG}/issues/1/comments", mark) == []
    assert gh.matching("PATCH", rf"repos/{SLUG}/issues/comments/\d+", mark) == []
    assert len(comments_on(gh, 1)) == 1

    # new words on a later change: the comment is edited, in place
    mark = len(gh.calls())
    set_it(gh, status="partial", response="First answer.")            # reopens
    issues.push_status(gh.paper, reviews(gh.paper), "ISSUE.1", post=True)
    assert gh.issue(1)["state"] == "open" and len(comments_on(gh, 1)) == 1
    set_it(gh, status="applied", response="Second answer.")
    issues.push_status(gh.paper, reviews(gh.paper), "ISSUE.1", post=True)
    cs = comments_on(gh, 1)
    assert [c["body"] for c in cs] == ["Second answer."] and cs[0]["id"] == cid
    assert gh.matching("POST", rf"repos/{SLUG}/issues/1/comments", mark) == []
    assert len(gh.matching("PATCH", rf"repos/{SLUG}/issues/comments/{cid}", mark)) == 1
    assert tracked_of(gh.paper, 1)["posted"]["comment_id"] == cid

    # and again
    set_it(gh, status="applied", response="Third answer.")
    issues.push_status(gh.paper, reviews(gh.paper), "ISSUE.1", post=True)
    assert [c["body"] for c in comments_on(gh, 1)] == ["Third answer."]


def test_push_with_an_empty_response_after_a_posted_one_does_not_blank_or_repeat_it(gh):
    prepare(gh, "posted")
    set_it(gh, status="declined", response="")
    issues.push_status(gh.paper, reviews(gh.paper), "ISSUE.1", post=True)
    assert len(comments_on(gh, 1)) == 1 and comments_on(gh, 1)[0]["body"] == "First answer."


def test_a_retry_that_succeeds_later_posts_the_response_exactly_once(gh):
    prepare(gh, "open")
    set_it(gh, status="applied", response="Done, thank you.")
    gh.set_control("offline")
    r = issues.push_status(gh.paper, reviews(gh.paper), "ISSUE.1", post=True)
    assert r["issue"]["pending"] == "retry" and comments_on(gh, 1) == []
    gh.set_control(None)
    issues.push_status(gh.paper, reviews(gh.paper), "ISSUE.1", post=True)
    issues.push_status(gh.paper, reviews(gh.paper), "ISSUE.1", post=True)
    assert [c["body"] for c in comments_on(gh, 1)] == ["Done, thank you."]
    assert gh.issue(1)["state"] == "closed"


# ---------------------------------------------------------------------------
# sync's retry leaves "held" alone
# ---------------------------------------------------------------------------

def test_sync_retries_only_retry_notes_and_leaves_every_held_one_untouched(gh):
    prepare(gh, "open")
    set_it(gh, "ISSUE.1", status="applied", response="Done.", note="retry")          # retry
    set_it(gh, "ISSUE.2", status="declined", response="No.", note="held")          # held: closes
    set_it(gh, "ISSUE.3", status="applied", response="Yes.", note="held")          # held: closes
    with gh.fake.edit() as s:                                                      # 3 is closed on GitHub, response unposted
        i = next(i for i in s["repos"][SLUG]["issues"] if i["number"] == 3)
        i["state"], i["state_reason"] = "closed", "completed"
    before_tracked = {n: (round_dir(gh.paper) / f"{n}.json").read_bytes() for n in (2, 3)}
    assert local_note(gh.paper, 3).get("pending") == "held"
    r = issues.sync(gh.paper, reviews(gh.paper))
    assert r["why"] is None and r["pushed"] == [1]
    assert gh.issue(1)["state"] == "closed" and comments_on(gh, 1)[0]["body"] == "Done."
    assert gh.issue(2)["state"] == "open" and comments_on(gh, 2) == []
    assert comments_on(gh, 3) == []
    assert (local_note(gh.paper, 2).get("pending"), local_note(gh.paper, 3).get("pending")) == ("held", "held")
    assert {n: (round_dir(gh.paper) / f"{n}.json").read_bytes() for n in (2, 3)} == before_tracked
    again = issues.sync(gh.paper, reviews(gh.paper))
    assert again["pushed"] == [] and comments_on(gh, 3) == [] and gh.issue(2)["state"] == "open"


def test_sync_that_fails_offline_leaves_a_retry_as_it_was_and_a_later_sync_sends_it_once(gh):
    prepare(gh, "open")
    set_it(gh, status="applied", response="Done.", note="retry")
    gh.set_control("offline")
    r = issues.sync(gh.paper, reviews(gh.paper))
    assert r["why"] and r["pushed"] == []
    assert local_note(gh.paper, 1)["pending"] == "retry"
    gh.set_control(None)
    assert issues.sync(gh.paper, reviews(gh.paper))["pushed"] == [1]
    assert issues.sync(gh.paper, reviews(gh.paper))["pushed"] == []
    assert len(comments_on(gh, 1)) == 1 and len(closes(gh)) == 1


# ---------------------------------------------------------------------------
# Pin 16: never twice
# ---------------------------------------------------------------------------

def run_together(*fns) -> list:
    gate = threading.Barrier(len(fns))
    out: list = [None] * len(fns)

    def runner(n, fn):
        gate.wait()
        try:
            out[n] = fn()
        except BaseException as e:           # noqa: BLE001 (reported by the test)
            out[n] = e

    threads = [threading.Thread(target=runner, args=(n, fn)) for n, fn in enumerate(fns)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(120)
    assert not any(t.is_alive() for t in threads), "a push hung"
    return out


@pytest.mark.parametrize("copies", [2, 3])
def test_two_pushes_of_one_issue_started_together_post_and_close_once(gh, copies):
    prepare(gh, "open")
    set_it(gh, status="applied", response="Done, thank you.", note="retry")
    gh.fake.control(delay=0.4)
    mark = len(gh.calls())
    results = run_together(*[lambda: issues.push_status(gh.paper, reviews(gh.paper), "ISSUE.1", post=True)] * copies)
    gh.fake.control(delay=None)
    for r in results:
        assert isinstance(r, dict) and r["id"] == "ISSUE.1" and "issue" in r, r
    cs = comments_on(gh, 1)
    assert [c["body"] for c in cs] == ["Done, thank you."], "one response comment"
    assert len(gh.matching("POST", rf"repos/{SLUG}/issues/1/comments", mark)) == 1
    assert len(closes(gh, mark)) == 1, "one close"
    assert gh.issue(1)["state"] == "closed"
    assert local_note(gh.paper, 1).get("pending") is None
    assert tracked_of(gh.paper, 1)["posted"]["comment_id"] == cs[0]["id"]


def test_a_push_and_the_retry_inside_sync_started_together_post_and_close_once(gh):
    prepare(gh, "open")
    set_it(gh, status="applied", response="Done, thank you.", note="retry")
    gh.fake.control(delay=0.4)
    mark = len(gh.calls())
    results = run_together(lambda: issues.push_status(gh.paper, reviews(gh.paper), "ISSUE.1", post=True),
                           lambda: issues.sync(gh.paper, reviews(gh.paper)))
    gh.fake.control(delay=None)
    assert not any(isinstance(r, BaseException) for r in results), results
    assert [c["body"] for c in comments_on(gh, 1)] == ["Done, thank you."]
    assert len(gh.matching("POST", rf"repos/{SLUG}/issues/1/comments", mark)) == 1
    assert len(closes(gh, mark)) == 1
    assert local_note(gh.paper, 1).get("pending") is None


def test_a_second_push_that_arrives_during_the_first_makes_no_call_of_its_own(gh):
    prepare(gh, "open")
    set_it(gh, status="applied", response="Done, thank you.", note="retry")
    gh.fake.control(delay=0.5)
    first_done = threading.Event()
    out = {}

    def first():
        out["a"] = issues.push_status(gh.paper, reviews(gh.paper), "ISSUE.1", post=True)
        first_done.set()

    t = threading.Thread(target=first)
    t.start()
    deadline = 5.0
    import time
    start = time.time()
    while not gh.calls()[-1:] and time.time() - start < deadline:
        time.sleep(0.02)
    time.sleep(0.1)                                           # the first is under way, in a delayed call
    assert not first_done.is_set()
    mark = len(gh.calls())
    r = issues.push_status(gh.paper, reviews(gh.paper), "ISSUE.1", post=True)
    arrived_during = not first_done.is_set()
    made = len(gh.calls()) - mark
    t.join(60)
    gh.fake.control(delay=None)
    assert r["id"] == "ISSUE.1" and "issue" in r
    if arrived_during:
        assert made == 0, "a push that arrives while one is running does not call GitHub"
    assert len(comments_on(gh, 1)) == 1 and len(closes(gh)) == 1


def test_a_lost_answer_is_not_posted_twice_when_the_retry_comes(gh):
    prepare(gh, "open")
    set_it(gh, status="applied", response="Done, thank you.")
    gh.fake.control(lose_reply=1)                      # the first write is applied there, and its answer is lost
    r = issues.push_status(gh.paper, reviews(gh.paper), "ISSUE.1", post=True)
    assert r["issue"]["pending"] == "retry"
    gh.fake.control(lose_reply=None)
    issues.push_status(gh.paper, reviews(gh.paper), "ISSUE.1", post=True)
    cs = comments_on(gh, 1)
    assert [c["body"] for c in cs] == ["Done, thank you."], "adopted, not repeated"
    assert gh.issue(1)["state"] == "closed"
    assert tracked_of(gh.paper, 1)["posted"]["comment_id"] == cs[0]["id"]
    assert local_note(gh.paper, 1).get("pending") is None


def test_a_lost_answer_is_not_posted_twice_when_sync_retries_it(gh):
    prepare(gh, "open")
    set_it(gh, status="applied", response="Done, thank you.")
    gh.fake.control(lose_reply=1)
    issues.push_status(gh.paper, reviews(gh.paper), "ISSUE.1", post=True)
    gh.fake.control(lose_reply=None)
    issues.sync(gh.paper, reviews(gh.paper))
    issues.sync(gh.paper, reviews(gh.paper))
    assert [c["body"] for c in comments_on(gh, 1)] == ["Done, thank you."]
    assert gh.issue(1)["state"] == "closed"


# -- adoption ---------------------------------------------------------------

def test_an_identical_comment_by_the_signed_in_account_is_adopted_when_no_id_is_recorded(gh):
    prepare(gh, "unposted")
    cid = gh.fake.add_comment(SLUG, 1, body="Fixed in Methods.", author="jsmith")
    set_it(gh, status="applied", response="Fixed in Methods.")
    assert tracked_of(gh.paper, 1).get("posted") in (None,)
    mark = len(gh.calls())
    issues.push_status(gh.paper, reviews(gh.paper), "ISSUE.1", post=True)
    assert [(c["id"], c["body"]) for c in comments_on(gh, 1)] == [(cid, "Fixed in Methods.")]
    assert gh.matching("POST", rf"repos/{SLUG}/issues/1/comments", mark) == []
    assert tracked_of(gh.paper, 1)["posted"]["comment_id"] == cid
    assert local_note(gh.paper, 1).get("pending") is None
    # the adopted comment is the one later edited
    set_it(gh, status="applied", response="Fixed in Methods and the SI.")
    issues.push_status(gh.paper, reviews(gh.paper), "ISSUE.1", post=True)
    assert [(c["id"], c["body"]) for c in comments_on(gh, 1)] == [(cid, "Fixed in Methods and the SI.")]


def test_adoption_works_for_a_comment_that_arrived_with_the_open_issue(gh):
    prepare(gh, "open")
    cid = gh.fake.add_comment(SLUG, 1, body="Done, thank you.", author="jsmith")
    set_it(gh, status="applied", response="Done, thank you.")
    issues.push_status(gh.paper, reviews(gh.paper), "ISSUE.1", post=True)
    assert [c["id"] for c in comments_on(gh, 1)] == [cid]
    assert gh.issue(1)["state"] == "closed"
    assert tracked_of(gh.paper, 1)["posted"]["comment_id"] == cid


@pytest.mark.parametrize("author, body, on_issue", [
    ("jdoe", "Fixed in Methods.", 1),                    # the same words, someone else
    ("jsmith", "Fixed in the Methods.", 1),              # other words
    ("jsmith", "Fixed in Methods.", 2),                  # the same words, on another issue
])
def test_a_comment_that_is_not_ours_or_not_identical_is_not_adopted(gh, author, body, on_issue):
    prepare(gh, "unposted")
    other = gh.fake.add_comment(SLUG, on_issue, body=body, author=author)
    set_it(gh, status="applied", response="Fixed in Methods.")
    issues.push_status(gh.paper, reviews(gh.paper), "ISSUE.1", post=True)
    mine = [c for c in comments_on(gh, 1) if c["id"] != other]
    assert [c["body"] for c in mine] == ["Fixed in Methods."], "a new comment was made"
    assert tracked_of(gh.paper, 1)["posted"]["comment_id"] == mine[0]["id"]
    assert tracked_of(gh.paper, 1)["posted"]["comment_id"] != other


def test_a_recorded_comment_id_is_used_without_looking_for_another(gh):
    prepare(gh, "posted")
    cid = tracked_of(gh.paper, 1)["posted"]["comment_id"]
    gh.fake.add_comment(SLUG, 1, body="A new answer.", author="jsmith")            # a lookalike of the next response
    set_it(gh, status="applied", response="A new answer.")
    mark = len(gh.calls())
    issues.push_status(gh.paper, reviews(gh.paper), "ISSUE.1", post=True)
    assert len(gh.matching("PATCH", rf"repos/{SLUG}/issues/comments/{cid}", mark)) == 1, "the recorded one is edited"
    assert gh.matching("POST", rf"repos/{SLUG}/issues/1/comments", mark) == []
    assert tracked_of(gh.paper, 1)["posted"]["comment_id"] == cid


# ---------------------------------------------------------------------------
# `posted` survives merge_ledger when both sides changed the tracked file
# ---------------------------------------------------------------------------

def tracked(**kw) -> dict:
    return {"schema": 1, "number": 42, "status": "open", "response": "", "posted": None, "kind": None,
            "group": None, "links": {}, "flags": [], "proposal": None, "changes": [], "resolved_in": None,
            "updated": "2026-11-30", **kw}


def sha(text: str) -> str:
    return hashlib.sha1(text.encode("utf-8")).hexdigest()


@pytest.mark.parametrize("base_mode", ["base", "none"])
@pytest.mark.parametrize("posting_side_is_later", [True, False])
def test_the_side_that_posted_keeps_its_posted_when_the_other_changed_the_file_too(base_mode, posting_side_is_later):
    base = tracked() if base_mode == "base" else None
    posted = {"comment_id": 5001, "sha1": sha("Done.")}
    poster = tracked(status="applied", response="Done.", posted=posted,
                     updated="2026-12-05" if posting_side_is_later else "2026-12-01")
    other = tracked(status="declined", response="No.", posted=None, updated="2026-12-01" if posting_side_is_later else "2026-12-05")
    for ours, theirs in ((poster, other), (other, poster)):
        m = sync.merge_ledger(base, ours, theirs)
        assert m["posted"] == posted, "the side that posted wins for `posted`, whichever side or date"
        assert m["number"] == 42


def test_posted_survives_when_the_other_side_only_changed_the_status():
    base = tracked(status="partial", response="Base.")
    posted = {"comment_id": 7, "sha1": sha("Ours.")}
    ours = tracked(status="applied", response="Ours.", posted=posted, updated="2026-12-02")
    theirs = tracked(status="declined", response="Base.", updated="2026-12-09")
    for a, b in ((ours, theirs), (theirs, ours)):
        assert sync.merge_ledger(base, a, b)["posted"] == posted


def test_when_both_posted_the_higher_comment_id_wins_whatever_the_dates():
    low = {"comment_id": 9000, "sha1": sha("Low.")}
    high = {"comment_id": 9001, "sha1": sha("High.")}
    for base in (tracked(), None):
        for low_updated, high_updated in (("2026-12-09", "2026-12-01"), ("2026-12-01", "2026-12-09"),
                                          ("2026-12-05", "2026-12-05")):
            a = tracked(status="applied", response="Low.", posted=low, updated=low_updated)
            b = tracked(status="declined", response="High.", posted=high, updated=high_updated)
            for ours, theirs in ((a, b), (b, a)):
                assert sync.merge_ledger(base, ours, theirs)["posted"] == high


def test_the_comment_id_is_compared_as_a_number_not_as_text():
    nine = {"comment_id": 999, "sha1": sha("Nine.")}
    ten = {"comment_id": 1000, "sha1": sha("Ten.")}
    a = tracked(status="applied", response="Nine.", posted=nine, updated="2026-12-09")
    b = tracked(status="declined", response="Ten.", posted=ten, updated="2026-12-01")
    assert sync.merge_ledger(tracked(), a, b)["posted"] == ten
    assert sync.merge_ledger(tracked(), b, a)["posted"] == ten


def test_merge_does_not_invent_a_posted_when_neither_side_posted():
    a = tracked(status="applied", updated="2026-12-05")
    b = tracked(status="declined", updated="2026-12-02")
    assert sync.merge_ledger(tracked(), a, b)["posted"] is None


def test_posted_with_the_same_id_on_both_sides_keeps_that_id():
    a = tracked(status="applied", response="One.", posted={"comment_id": 12, "sha1": sha("One.")}, updated="2026-12-05")
    b = tracked(status="declined", response="Two.", posted={"comment_id": 12, "sha1": sha("Two.")}, updated="2026-12-02")
    assert sync.merge_ledger(tracked(), a, b)["posted"]["comment_id"] == 12


def issue_file(**kw) -> str:
    return json.dumps(tracked(**kw), indent=1) + "\n"


def test_a_real_pull_over_a_both_sides_changed_tracked_file_keeps_the_posted_one(pair):
    commit(pair.mine, "An issue", {"reviews/issues/42.json": issue_file(status="partial", response="Base.")}, push=True)
    g(pair.theirs, "pull", "-q", "origin", "main")
    posted = {"comment_id": 5001, "sha1": sha("Theirs.")}
    commit(pair.theirs, "Theirs posted", {"reviews/issues/42.json": issue_file(
        status="declined", response="Theirs.", posted=posted, updated="2026-12-02")}, push=True)
    commit(pair.mine, "Mine changed", {"reviews/issues/42.json": issue_file(
        status="applied", response="Ours.", updated="2026-12-05")})
    r = sync.pull(pair.mine, pair.reviews)
    assert r["state"] == "merged", r
    d = json.loads(read(pair.mine, "reviews/issues/42.json"))
    assert d["posted"] == posted, "theirs posted, ours did not: posted is theirs"
    assert (d["status"], d["response"]) == ("applied", "Ours.")
    assert not merging(pair.mine)


def test_a_real_pull_where_both_posted_keeps_the_higher_comment_id(pair):
    commit(pair.mine, "An issue", {"reviews/issues/42.json": issue_file(status="partial", response="Base.")}, push=True)
    g(pair.theirs, "pull", "-q", "origin", "main")
    theirs_posted = {"comment_id": 5001, "sha1": sha("Theirs.")}
    mine_posted = {"comment_id": 5002, "sha1": sha("Ours.")}
    commit(pair.theirs, "Theirs posted", {"reviews/issues/42.json": issue_file(
        status="declined", response="Theirs.", posted=theirs_posted, updated="2026-12-09")}, push=True)
    commit(pair.mine, "Mine posted", {"reviews/issues/42.json": issue_file(
        status="applied", response="Ours.", posted=mine_posted, updated="2026-12-05")})
    assert sync.pull(pair.mine, pair.reviews)["state"] == "merged"
    assert json.loads(read(pair.mine, "reviews/issues/42.json"))["posted"] == mine_posted


# ---------------------------------------------------------------------------
# Pin 18: the cache is not in the paper
# ---------------------------------------------------------------------------

def cache_file(paper: Path) -> Path:
    return ledger.issues_cache_file(reviews(paper))


def test_the_cache_file_is_outside_the_paper_under_the_config_folder(gh, tmp_path):
    from scriptorium import config
    submitted(gh)
    f = cache_file(gh.paper).resolve()
    assert f.name == "issues-cache.json" and f.parent.parent.name == "papers"
    assert f.parent.parent.parent.resolve() == Path(config.config_dir()).resolve()
    assert gh.paper.resolve() not in f.parents
    assert f.exists() and json.loads(f.read_text(encoding="utf-8"))["issues"]
    assert not (store(gh.paper) / "cache.json").exists()


def test_the_config_dir_variable_moves_the_cache(gh, tmp_path, monkeypatch):
    submitted(gh)
    old = cache_file(gh.paper)
    monkeypatch.setenv("SCRIPTORIUM_CONFIG_DIR", str(tmp_path / "elsewhere"))
    new = cache_file(gh.paper)
    assert new != old and (tmp_path / "elsewhere").resolve() in new.resolve().parents
    assert new.name == old.name and new.parent.name == old.parent.name, "the same key under another config folder"


def test_two_papers_get_two_cache_files(gh, tmp_path):
    other = tmp_path / "other-paper"
    shutil.copytree(gh.paper, other)
    assert cache_file(gh.paper) != cache_file(other)
    assert cache_file(gh.paper) == cache_file(gh.paper)


def test_a_cache_left_in_the_work_folder_is_moved_on_first_read(gh):
    submitted(gh)
    data = cache_file(gh.paper).read_text(encoding="utf-8")
    cache_file(gh.paper).unlink()
    old = store(gh.paper) / "cache.json"
    old.parent.mkdir(parents=True, exist_ok=True)
    old.write_text(data, encoding="utf-8", newline="\n")
    got = loaded(gh.paper)                                   # the first read
    assert {c["id"] for c in got["comments"]} == {"ISSUE.1", "ISSUE.2", "ISSUE.3"}
    assert not old.exists(), "gone from the work folder"
    assert cache_file(gh.paper).exists() and json.loads(cache_file(gh.paper).read_text(encoding="utf-8"))["issues"]
    assert issues.sync(gh.paper, reviews(gh.paper))["why"] is None
    assert not old.exists()


def test_a_work_folder_cache_does_not_overwrite_a_newer_one_outside(gh):
    submitted(gh)
    outside = cache_file(gh.paper).read_text(encoding="utf-8")
    old = store(gh.paper) / "cache.json"
    old.write_text(json.dumps({"schema": 1, "slug": SLUG, "synced": None, "issues": {}}), encoding="utf-8")
    loaded(gh.paper)
    assert not old.exists()
    assert {c["id"] for c in loaded(gh.paper)["comments"]} == {"ISSUE.1", "ISSUE.2", "ISSUE.3"}, outside[:0]


def test_after_a_sync_no_file_in_the_paper_holds_an_issues_comment_text(gh):
    paper = gh.paper
    submitted(gh)
    gh.fake.add_comment(SLUG, 1, body="A reply with ZEBRA-REPLY in it.", author="jdoe")
    d = draft(key="555555555555", comment="A stranger says ZEBRA-COMMENT.")
    gh.fake.add_issue(SLUG, title="Stranger", body=issues.render_body(d, SLUG, link=False), author="mgarcia",
                      association="NONE")
    issues.sync(paper, reviews(paper))
    tracked_before = {p.name for p in (reviews(paper)).rglob("*.json")}
    hits = []
    for dirpath, dirs, names in os.walk(paper):
        dirs[:] = [x for x in dirs if x != ".git"]
        for n in names:
            raw = (Path(dirpath) / n).read_bytes()
            if b"ZEBRA-" in raw or b"Comment number" in raw or b"First comment." in raw or b"Second comment." in raw:
                hits.append(Path(dirpath, n).relative_to(paper).as_posix())
    assert hits == [], f"issue text found in the paper folder: {hits}"
    assert tracked_before == set(), "sync never writes a tracked file"
    assert "ZEBRA-REPLY" in cache_file(paper).read_text(encoding="utf-8")


def test_a_tracked_file_a_person_wrote_is_the_only_issue_text_left_in_the_paper(gh):
    paper = gh.paper
    submitted(gh)
    issues.sync(paper, reviews(paper))
    set_it(gh, status="partial", response="MY-OWN-WORDS")
    found = []
    for dirpath, dirs, names in os.walk(paper):
        dirs[:] = [x for x in dirs if x != ".git"]
        for n in names:
            if b"MY-OWN-WORDS" in (Path(dirpath) / n).read_bytes():
                found.append(Path(dirpath, n).relative_to(paper).as_posix())
    assert found == ["reviews/issues/1.json"]


# ---------------------------------------------------------------------------
# Pins 19 and 20
# ---------------------------------------------------------------------------

def test_a_response_only_edit_on_a_settled_closed_comment_with_an_unposted_response_is_held(gh):
    prepare(gh, "unposted")                                   # closed on GitHub, settled as applied
    mark = len(gh.calls())
    server_set(gh, post=True, response="A new answer.")       # no status
    assert local_note(gh.paper, 1).get("pending") == "held"
    assert len(gh.calls()) == mark


def test_a_response_only_edit_equal_to_the_posted_one_leaves_the_note_as_it_is(gh):
    prepare(gh, "posted")
    server_set(gh, post=False, response="First answer.")
    assert local_note(gh.paper, 1).get("pending") is None


def test_a_response_only_edit_that_is_not_closing_leaves_an_existing_note_alone(gh):
    prepare(gh, "open")
    set_it(gh, status="declined", response="", note="held")
    ledger.set_fields(reviews(gh.paper), "ISSUE.1", status="partial")        # now agrees with the open issue
    ledger.note_issue_status(reviews(gh.paper), "ISSUE.1", "partial", False)
    assert local_note(gh.paper, 1).get("pending") is None
    set_it(gh, note="held")
    server_set(gh, post=True, response="Just words.")
    assert local_note(gh.paper, 1).get("pending") == "held"


def test_pushing_a_held_response_on_an_issue_a_coauthor_closed_never_reopens_it(gh):
    prepare(gh, "unposted")
    ledger.set_fields(reviews(gh.paper), "ISSUE.1", response="Thanks, noted in the text.")
    ledger.note_issue_status(reviews(gh.paper), "ISSUE.1", None, False)
    assert local_note(gh.paper, 1).get("pending") == "held"
    assert tracked_of(gh.paper, 1)["status"] == "open", "no status was recorded here"
    mark = len(gh.calls())
    issues.push_status(gh.paper, reviews(gh.paper), "ISSUE.1", post=True)
    reopening = [c for c in gh.matching("PATCH", rf"repos/{SLUG}/issues/\d+", mark)
                 if ((c.get("request") or {}).get("body") or {}).get("state") == "open"]
    assert reopening == [], "no call that reopens the issue"
    assert gh.issue(1)["state"] == "closed"
    assert [c["body"] for c in comments_on(gh, 1)] == ["Thanks, noted in the text."]
    assert local_note(gh.paper, 1).get("pending") is None


def test_posted_is_the_sha1_of_the_stripped_response(gh):
    prepare(gh, "open")
    set_it(gh, status="applied", response="  Done, thanks.\n")
    issues.push_status(gh.paper, reviews(gh.paper), "ISSUE.1", post=True)
    p = tracked_of(gh.paper, 1)["posted"]
    assert isinstance(p["comment_id"], int) and p["sha1"] == sha("Done, thanks.")
    assert set(p) == {"comment_id", "sha1"}

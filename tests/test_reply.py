"""The reply to a round, kept in a Google Doc (`scriptorium.reply`), and the
server methods the desktop app reaches it through. Google is the stand-in of
fakegoogle.py; the last tests run a real `scriptorium serve` on top of it."""

from __future__ import annotations

import json
import os
import shutil
import sys
import threading
from pathlib import Path

import pytest

pytest.importorskip("googleapiclient", reason="needs the [google] extra")

from fakegoogle import doc_text  # noqa: E402
from scriptorium import gdocs, reply, respond, review, server  # noqa: E402
from test_gdocs import google, signed_in, wj_round, word  # noqa: E402, F401  (fixtures)
from test_respond import round_dir, set_  # noqa: E402
from test_sends import edit_and_commit  # noqa: E402
from test_server import Client, ledger  # noqa: E402, F401  (a fixture: a round of three comments)

WRAPPER = Path(__file__).with_name("serve_fake_google.py")


def text_of(g, state) -> str:
    return doc_text(g.files[state["doc"]["id"]])


def test_update_makes_the_doc_only_when_asked_then_replaces_its_text(paper, ledger, signed_in, word):
    g, rv = signed_in, paper / "reviews"
    with pytest.raises(SystemExit, match="no Google Doc for WJ1 yet"):
        reply.update("WJ1", rv)
    assert not g.calls, "nothing reaches Google until the Doc is asked for"

    s = reply.update("WJ1", rv, create=True)
    doc = g.files[s["doc"]["id"]]
    folder = g.files[json.loads((rv / "sends.json").read_text())["drive"]["folder"]]
    assert doc["mimeType"] == gdocs.GDOC and doc["parents"] == [folder["id"]]
    assert doc["name"] == "Responses to Willem Jespers, round 1 – T" and folder["name"] == "T (Scriptorium)"
    assert s["doc"]["url"] == g.link(doc)
    text = text_of(g, s)
    assert "| WJ1.03 |" in text and "Removed." in text and "*No response yet.*" in text
    assert (s["stale"], s["total"], s["unanswered"], s["open"]) == (False, 3, ["WJ1.01", "WJ1.02"], ["WJ1.01", "WJ1.02"])
    assert s["published"] and s["shared"] == [] and s["diff"] is None
    assert s["base"] is None, "this round records no version read, so no diff can be built for it"
    assert not (ledger / "response.md").exists(), "only the Doc: the reply files are `respond`'s to write"

    set_("WJ1.01", "--status", "applied", "--response", "Defined in Methods.")
    assert reply.state("WJ1", rv)["stale"] is True, "the ledger has moved on from the Doc"
    s2 = reply.update("WJ1", rv)
    assert s2["doc"] == s["doc"], "the same Doc, at the same link"
    assert "Defined in Methods." in text_of(g, s2)
    assert (s2["stale"], s2["unanswered"], s2["open"]) == (False, ["WJ1.02"], ["WJ1.02"])
    assert (g.uploads("POST"), g.uploads("PATCH")) == (1, 1), "made once, then replaced in place"
    assert reply.state("WJ1", rv)["stale"] is False


def test_states_lists_every_round_and_the_people_with_an_address(paper, ledger, signed_in, word):
    out = reply.states(paper / "reviews")
    assert [(r["prefix"], r["reviewer"], r["initials"], r["doc"], r["stale"]) for r in out["rounds"]] == [
        ("WJ1", "Willem Jespers", "WJ", None, False)]
    assert out["people"] == [{"initials": "WJ", "name": "Willem Jespers", "email": "wj@example.org"}]
    assert not signed_in.calls, "the state is read from the ledger; Google is not asked"


def test_a_doc_that_has_gone_from_drive_is_not_made_again_unasked(paper, ledger, signed_in, word):
    g, rv = signed_in, paper / "reviews"
    s = reply.update("WJ1", rv, create=True)
    assert reply.share("WJ1", rv, ["wj@example.org"])["shared"][0]["who"] == "WJ"
    g.files[s["doc"]["id"]]["trashed"] = True
    with pytest.raises(reply.Gone, match="no longer in your Drive") as e:
        reply.update("WJ1", rv)
    assert e.value.kind == "gone" and g.uploads("POST") == 1
    with pytest.raises(reply.Gone, match="no longer in your Drive"):
        reply.html("WJ1", rv)   # a Doc in the bin is not shown as if it were still there
    again = reply.update("WJ1", rv, create=True)
    assert again["doc"]["id"] != s["doc"]["id"] and not g.files[again["doc"]["id"]]["trashed"]
    assert again["shared"] == [], "the new Doc is shared with nobody yet"


def test_share_takes_addresses_and_records_whom(paper, ledger, signed_in, word):
    g, rv = signed_in, paper / "reviews"
    with pytest.raises(SystemExit, match="no Google Doc for WJ1 yet"):
        reply.share("WJ1", rv, ["wj@example.org"])
    s = reply.update("WJ1", rv, create=True)
    for bad, why in ((["wj@example.org", "not-an-address"], "'not-an-address' is not an email address"),
                     ([], "at least one email address")):
        with pytest.raises(SystemExit, match=why):
            reply.share("WJ1", rv, bad)
    with pytest.raises(SystemExit, match="access is one of"):
        reply.share("WJ1", rv, ["wj@example.org"], role="owner")
    assert not g.perms, "refused before anyone was given access"

    s = reply.share("WJ1", rv, ["wj@example.org", " Reader@Example.org "], role="reader", message="Here are my answers.")
    assert [(p["file"], p["emailAddress"], p["role"], p["message"], p["notify"]) for p in g.perms] == [
        (s["doc"]["id"], "wj@example.org", "reader", "Here are my answers.", "true"),
        (s["doc"]["id"], "Reader@Example.org", "reader", "Here are my answers.", "true")]
    assert {x["who"]: (x["email"], x["role"]) for x in s["shared"]} == {
        "WJ": ("wj@example.org", "reader"), "reader@example.org": ("Reader@Example.org", "reader")}

    s = reply.share("WJ1", rv, ["WJ@example.org"], notify=False)   # the same person again, now a commenter
    assert g.perms[-1]["notify"] == "false" and g.perms[-1]["message"] is None
    assert {x["who"]: x["role"] for x in s["shared"]} == {"WJ": "commenter", "reader@example.org": "reader"}
    assert "Responses to your comments" in (reply.share("WJ1", rv, ["x@example.org"]) and g.perms[-1]["message"])

    who = reply.access("WJ1", rv)
    assert who[0] == {"email": "lead@example.org", "name": "Lead Author", "role": "owner", "type": "user"}
    assert {p["email"] for p in who[1:]} == {"wj@example.org", "Reader@Example.org", "WJ@example.org", "x@example.org"}


def test_the_doc_is_read_back_as_a_page(paper, ledger, signed_in, word):
    rv = paper / "reviews"
    with pytest.raises(SystemExit, match="no Google Doc for WJ1 yet"):
        reply.html("WJ1", rv)
    s = reply.update("WJ1", rv, create=True)
    page = reply.html("WJ1", rv)
    assert page["url"] == s["doc"]["url"] and "<body" in page["html"] and "Removed." in page["html"]


def theirs(cid: str, content: str, quoted: str = "", when: str = "2026-11-09T09:00:00.000Z", **more) -> dict:
    """A comment as someone made it in Google Docs, on the words they had selected."""
    return {"id": cid, "author": {"displayName": "Willem Jespers", "me": False}, "content": content,
            "createdTime": when, "resolved": False, "deleted": False,
            "quotedFileContent": {"mimeType": "text/html", "value": quoted}, "replies": [], **more}


def test_comments_in_the_doc_are_read_with_the_row_each_is_about(paper, ledger, signed_in, word):
    g, rv = signed_in, paper / "reviews"
    with pytest.raises(SystemExit, match="no Google Doc for WJ1 yet"):
        reply.threads("WJ1", rv)
    s = reply.update("WJ1", rv, create=True)
    assert [r["id"] for r in s["rows"]] == ["WJ1.01", "WJ1.02", "WJ1.03"], "the Doc's rows, in its order"
    assert s["rows"][0].keys() == {"id", "also", "page", "section", "now"}
    assert reply.threads("WJ1", rv) == []

    g.files[s["doc"]["id"]]["comments"] = [
        theirs("k2", "Is it gone from the SI too?", "Removed.", "2026-11-09T10:00:00.000Z",
               replies=[{"id": "r1", "author": {"displayName": "Lead Author", "me": True}, "content": "Yes, both.",
                         "createdTime": "2026-11-09T11:00:00.000Z", "deleted": False},
                        {"id": "r2", "author": {"displayName": "Lead Author", "me": True}, "content": "",
                         "createdTime": "2026-11-09T11:01:00.000Z", "deleted": True}]),
        theirs("k1", "Thanks for these.", when="2026-11-09T08:00:00.000Z"),
        theirs("k3", "Still open, I see.", "open", "2026-11-09T12:00:00.000Z"),
        theirs("k4", "This row first, please.", "WJ1.02 4 Introduction", "2026-11-09T13:00:00.000Z", resolved=True),
        theirs("k5", "Deleted since.", "Removed.", "2026-11-09T14:00:00.000Z", deleted=True),
        theirs("k6", "The &amp; is Google&#39;s.", "No response yet.", "2026-11-09T15:00:00.000Z"),
    ]
    got = reply.threads("WJ1", rv)
    assert [(c["id"], c["about"]) for c in got] == [
        ("k1", None),          # on no words: about the whole reply
        ("k2", "WJ1.03"),      # the one row whose response is "Removed."
        ("k3", None),          # "open" is in two rows: it cannot be told which
        ("k4", "WJ1.02"),      # words from several cells of a row: its ID settles it
        ("k6", None),          # two rows have no response yet
    ], "oldest first, without the deleted one"
    k2 = got[1]
    assert (k2["author"], k2["mine"], k2["quoted"], k2["resolved"]) == ("Willem Jespers", False, "Removed.", False)
    assert k2["replies"] == [{"id": "r1", "author": "Lead Author", "mine": True, "content": "Yes, both.",
                              "created": "2026-11-09T11:00:00.000Z", "action": None}]
    assert got[3]["resolved"] is True and got[0]["quoted"] is None


def test_a_comment_is_added_to_the_doc_about_a_row_or_the_whole_reply(paper, ledger, signed_in, word):
    g, rv = signed_in, paper / "reviews"
    s = reply.update("WJ1", rv, create=True)
    held = lambda: g.files[s["doc"]["id"]].get("comments", [])  # noqa: E731

    with pytest.raises(SystemExit, match="the comment has no words"):
        reply.comment("WJ1", rv, "   ")
    with pytest.raises(SystemExit, match="XX1.01 has no row in the reply to WJ1"):
        reply.comment("WJ1", rv, "About nothing here.", on="XX1.01")
    assert held() == []

    c = reply.comment("WJ1", rv, " Shall I cite the 2024 paper here? ", on="WJ1.02")
    assert (c["about"], c["mine"], c["author"], c["resolved"]) == ("WJ1.02", True, "Lead Author", False)
    # Google has no place in the text for it, so its words say which row it is about
    assert held()[0]["content"] == "WJ1.02: Shall I cite the 2024 paper here?"
    assert held()[0]["quotedFileContent"] == {"mimeType": "text/plain", "value": "WJ1.02"}

    whole = reply.comment("WJ1", rv, "Two rows are still to come.")
    assert whole["about"] is None and held()[1]["content"] == "Two rows are still to come."
    assert "quotedFileContent" not in held()[1]
    assert [c["id"] for c in reply.threads("WJ1", rv)] == [c["id"], whole["id"]]

    # the Doc's text is replaced; its comments stay, and are still about their rows
    set_("WJ1.02", "--response", "Cited.")
    reply.update("WJ1", rv)
    assert [(t["id"], t["about"]) for t in reply.threads("WJ1", rv)] == [(c["id"], "WJ1.02"), (whole["id"], None)]


def test_a_comment_is_answered_resolved_and_opened_again(paper, ledger, signed_in, word):
    g, rv = signed_in, paper / "reviews"
    s = reply.update("WJ1", rv, create=True)
    g.files[s["doc"]["id"]]["comments"] = [theirs("k1", "Is it gone from the SI too?", "Removed.")]

    with pytest.raises(SystemExit, match="the reply has no words"):
        reply.answer("WJ1", rv, "k1", "  ")
    with pytest.raises(SystemExit, match="can resolve or reopen a comment, not 'delete'"):
        reply.answer("WJ1", rv, "k1", "x", action="delete")
    with pytest.raises(SystemExit, match="Comment not found"):
        reply.answer("WJ1", rv, "nope", "Hello?")

    t = reply.answer("WJ1", rv, "k1", "Yes, from both.")
    assert (t["about"], t["resolved"]) == ("WJ1.03", False)
    assert [(r["content"], r["mine"], r["action"]) for r in t["replies"]] == [("Yes, from both.", True, None)]

    t = reply.answer("WJ1", rv, "k1", action="resolve")
    assert t["resolved"] is True and [(r["content"], r["action"]) for r in t["replies"]][-1] == ("", "resolve")
    t = reply.answer("WJ1", rv, "k1", "On second thoughts, one mention is left.", action="reopen")
    assert t["resolved"] is False and t["replies"][-1]["action"] == "reopen" and len(t["replies"]) == 3

    g.files[s["doc"]["id"]]["trashed"] = True
    for call in (lambda: reply.threads("WJ1", rv), lambda: reply.comment("WJ1", rv, "Anyone?"),
                 lambda: reply.answer("WJ1", rv, "k1", "Anyone?")):
        with pytest.raises(reply.Gone):
            call()


def test_trouble_with_google_is_named_by_kind(paper, ledger, google, word, tmp_path):
    rv = paper / "reviews"
    with pytest.raises(gdocs.SignInNeeded, match="not signed in to Google") as e:
        reply.update("WJ1", rv, create=True)
    assert e.value.kind == "sign-in"

    google.token = "at-1"
    gdocs.save_store({"client_id": "cid", "client_secret": "secret", "auth_uri": gdocs.AUTH_URI,
                      "token_uri": gdocs.TOKEN_URI, "credentials": __import__("fakegoogle").credentials()})
    reply.update("WJ1", rv, create=True)
    google.control_file = tmp_path / "control.json"
    for fail, error, message, kind in (("expired", gdocs.SignInNeeded, "sign-in has expired", "sign-in"),
                                       ("offline", gdocs.Unreachable, "could not reach Google", "offline")):
        google.control_file.write_text(json.dumps({"fail": fail}))
        for call in (lambda: reply.update("WJ1", rv), lambda: reply.html("WJ1", rv),
                     lambda: reply.share("WJ1", rv, ["wj@example.org"]), lambda: reply.access("WJ1", rv)):
            with pytest.raises(error, match=message) as e:
                call()
            assert e.value.kind == kind
    google.control_file.write_text("{}")
    assert reply.update("WJ1", rv)["stale"] is False
    assert reply.state("WJ1", rv)["shared"] == [], "a share that failed is not recorded"


def test_google_is_called_without_the_lock_held(paper, ledger, signed_in, word, monkeypatch):
    lock, held, rv = threading.Lock(), [], paper / "reviews"
    real = signed_in.handle
    monkeypatch.setattr(signed_in, "handle", lambda *a, **k: (held.append(lock.locked()), real(*a, **k))[1])
    reply.update("WJ1", rv, create=True, lock=lock)
    reply.share("WJ1", rv, ["wj@example.org"], lock=lock)
    assert len(held) >= 4 and not any(held), "the ledger is free while Google is answering"
    assert not lock.locked()


def test_an_answer_written_during_an_update_is_not_lost(paper, ledger, signed_in, word, monkeypatch):
    """The Doc's record is written into the ledger as it is at the end, not as it was read at the start."""
    rv, real = paper / "reviews", signed_in.handle

    def handle(method, url, headers, body):
        if method == "PUT":   # while the table is going up, another answer is recorded
            set_("WJ1.02", "--response", "Written meanwhile.")
        return real(method, url, headers, body)
    monkeypatch.setattr(signed_in, "handle", handle)
    s = reply.update("WJ1", rv, create=True)
    data = json.loads((ledger / "comments.json").read_text())
    assert next(c for c in data["comments"] if c["id"] == "WJ1.02")["response"] == "Written meanwhile."
    assert data["round"]["publish"]["doc"]["id"] == s["doc"]["id"]
    assert s["stale"] is True, "and the Doc is known to be behind that answer"


def test_a_command_line_publish_leaves_the_doc_current_and_its_diff_linked(paper, diffs, signed_in, word):
    g, rv = signed_in, paper / "reviews"
    wj_round(paper)
    assert gdocs.main(["publish", "WJ1"]) == 0
    s = reply.state("WJ1", rv)
    assert s["stale"] is False and s["diff"]["url"].startswith("https://drive.google.com/file/d/")
    assert s["diff"]["uploaded"] is True and s["diff"]["behind"] is None
    set_("WJ1.01", "--response", "The top-100 window, now defined in Methods.")
    assert reply.state("WJ1", rv)["stale"] is True
    s2 = reply.update("WJ1", rv)
    text = text_of(g, s2)
    assert s2["doc"] == s["doc"] and "now defined in Methods" in text
    assert f"[the diff PDF]({s['diff']['url']})" in text and "diff p. 1" in text, "the diff a publish uploaded stays linked"
    assert g.uploads("PATCH") == 1, "only the table went up again, not the diff PDF"


def test_the_diff_is_built_beside_the_paper_and_goes_up_with_the_table(paper, diffs, signed_in, word, tmp_path):
    """The order the app works in: the Doc first, the diff later, then edits that leave the diff behind."""
    g, rv = signed_in, paper / "reviews"
    wj_round(paper)
    rd = round_dir(paper, "WJ1")
    first = reply.update("WJ1", rv, create=True)
    assert first["diff"] is None and first["base"], "no diff yet, and the version read is known"
    assert "sections/_intro.qmd:" in text_of(g, first), "without a diff, Now at can only name source lines"
    reply.share("WJ1", rv, ["wj@example.org"], role="reader")

    edit_and_commit(paper, "recovery window widens", "top-100 recovery window widens")
    copy = tmp_path / "copy"   # where the app renders: a copy of the paper, so the paper's own outputs stay as they are
    shutil.copytree(paper, copy, ignore=shutil.ignore_patterns(".git", ".scriptorium", "*.tex", "_output"))
    before = {f: (paper / f).stat().st_mtime_ns for f in ("manuscript.tex", "SI.tex") if (paper / f).exists()}
    builds = len(diffs)
    s = reply.diff("WJ1", rv, render_in=copy)
    assert len(diffs) == builds + 2 and (rd / "diff.pdf").exists(), "the manuscript and the SI were diffed"
    assert (copy / "manuscript.tex").exists(), "the text was rendered in the copy"
    assert before == {f: (paper / f).stat().st_mtime_ns for f in before}, "and not in the paper"
    assert s["diff"]["path"] == str((rd / "diff.pdf").resolve()) and s["diff"]["built"]
    assert (s["diff"]["behind"], s["diff"]["uploaded"], s["diff"]["url"]) == (None, False, None)
    assert s["stale"] is True, "the Doc is behind: it does not link the diff yet"

    s = reply.update("WJ1", rv)
    pdf = g.files[json.loads((rd / "comments.json").read_text())["round"]["publish"]["diff"]["id"]]
    assert pdf["mimeType"] == gdocs.PDF and pdf["content"].startswith(b"%PDF") and pdf["name"] == "T – diff for WJ1.pdf"
    assert s["diff"]["url"] == g.link(pdf) and s["diff"]["uploaded"] is True and s["stale"] is False
    text = text_of(g, s)
    assert f"[the diff PDF]({g.link(pdf)})" in text and "diff p. 1" in text, "the table links the diff and cites its pages"
    assert [(p["file"], p["emailAddress"], p["role"], p["notify"]) for p in g.perms if p["file"] == pdf["id"]] == [
        (pdf["id"], "wj@example.org", "reader", "false")], "whoever has the Doc is given the diff it links, with no second email"

    # a status changes: the diff's margin colours are old; the text changes: the diff itself is
    set_("WJ1.01", "--status", "partial")
    assert reply.state("WJ1", rv)["diff"]["behind"] == "status"
    again = reply.diff("WJ1", rv, render_in=copy)
    assert len(diffs) == builds + 2 and again["diff"]["behind"] is None, "nothing was rendered again: only the IDs were marked afresh"
    assert again["diff"]["uploaded"] is False and again["stale"] is True
    posts, patches = g.uploads("POST"), g.uploads("PATCH")
    assert reply.update("WJ1", rv)["diff"]["uploaded"] is True
    assert (g.uploads("POST"), g.uploads("PATCH")) == (posts, patches + 2), "the same PDF and Doc, both replaced in place"
    (paper / "sections" / "_intro.qmd").write_text((paper / "sections" / "_intro.qmd").read_text() + "\nOne more sentence.\n")
    assert reply.state("WJ1", rv)["diff"]["behind"] == "text"


def test_a_diff_keeps_the_answers_written_while_it_was_building(paper, diffs, signed_in, word, monkeypatch):
    rv = paper / "reviews"
    wj_round(paper)
    edit_and_commit(paper, "recovery window widens", "top-100 recovery window widens")
    real, lock, held = review.plain_diff, threading.Lock(), []

    def slow(*a, **k):   # while LaTeX runs, the ledger is free and an answer is recorded
        held.append(lock.locked())
        set_("WJ1.01", "--response", "Written while the diff was building.")
        return real(*a, **k)
    monkeypatch.setattr(review, "plain_diff", slow)
    s = reply.diff("WJ1", rv, lock=lock)
    assert held == [False] and not lock.locked()
    data = json.loads((round_dir(paper, "WJ1") / "comments.json").read_text())
    assert data["comments"][0]["response"] == "Written while the diff was building."
    assert data["comments"][0]["diff"]["page"] == 1 and s["diff"]["behind"] is None


def test_a_round_that_records_no_version_read_has_no_diff(paper, ledger, signed_in, word):
    with pytest.raises(SystemExit, match="does not record which version its reviewer read"):
        reply.diff("WJ1", paper / "reviews")


# ---------------------------------------------------------------------------
# Through the server, as the desktop app does
# ---------------------------------------------------------------------------

needs_pandoc = pytest.mark.skipif(not respond.pandoc_cmd(), reason="needs Quarto or pandoc")


def serve(paper: Path, home: Path) -> Client:
    c = Client(paper, command=[sys.executable, str(WRAPPER), "serve"],
               env={**os.environ, "SCRIPTORIUM_FAKE_GOOGLE": str(home)})
    c.home = home
    return c


@pytest.fixture
def fake(paper, ledger, tmp_path):
    c = serve(paper, tmp_path / "google")
    yield c
    if c.proc.poll() is None:
        c.close()


def held(c: Client) -> dict:
    return json.loads((c.home / "state.json").read_text())


@needs_pandoc
def test_the_server_keeps_a_rounds_doc_current_and_shares_it(fake):
    assert fake.result("google.status") == {"installed": True, "client": True, "signed_in": True,
                                            "account": "lead@example.org"}
    first = fake.result("reply.rounds")
    assert first["rounds"][0]["doc"] is None and first["people"][0]["email"] == "wj@example.org"
    assert fake.call("reply.update", round="WJ1")["error"]["message"] == "error: there is no Google Doc for WJ1 yet"

    s = fake.result("reply.update", round="WJ1", create=True)
    text = held(fake)["files"][s["doc"]["id"]]["text"]
    assert "Responses to Willem Jespers, round 1" in text and "Removed." in text and "No response yet." in text

    fake.result("ledger.set", id="WJ1.01", response="Now defined in Methods.")
    assert fake.result("reply.rounds")["rounds"][0]["stale"] is True
    s2 = fake.result("reply.update", round="WJ1")
    assert s2["doc"] == s["doc"] and s2["stale"] is False
    assert "Now defined in Methods." in held(fake)["files"][s["doc"]["id"]]["text"]
    assert "Now defined in Methods." in fake.result("reply.html", round="WJ1")["html"]

    shared = fake.result("reply.share", round="WJ1", emails=["wj@example.org"], role="commenter", message="For you.")
    assert shared["shared"] == [{"who": "WJ", "email": "wj@example.org", "role": "commenter",
                                 "date": shared["shared"][0]["date"]}]
    assert [(p["emailAddress"], p["message"]) for p in held(fake)["perms"]] == [("wj@example.org", "For you.")]
    assert [p["role"] for p in fake.result("reply.access", round="WJ1")] == ["owner", "commenter"]
    assert fake.call("reply.share", round="WJ1", emails=["nobody"])["error"]["message"].endswith("is not an email address")


@needs_pandoc
def test_the_server_reads_and_answers_the_comments_in_a_doc(fake):
    s = fake.result("reply.update", round="WJ1", create=True)
    fid = s["doc"]["id"]
    assert fake.result("reply.threads", round="WJ1") == []
    # someone comments in Google Docs, on words of the third row
    (fake.home / "control.json").write_text(json.dumps({"comments": {fid: [theirs("k1", "From the SI too?", "Removed.")]}}))
    [t] = fake.result("reply.threads", round="WJ1")
    assert (t["id"], t["about"], t["author"], t["mine"]) == ("k1", "WJ1.03", "Willem Jespers", False)

    t = fake.result("reply.answer", round="WJ1", thread="k1", text="Yes, both.", action="resolve")
    assert t["resolved"] is True and t["replies"][0]["content"] == "Yes, both."
    mine = fake.result("reply.comment", round="WJ1", text="Is this the row you meant?", on="WJ1.01")
    assert mine["about"] == "WJ1.01"
    said = held(fake)["files"][fid]["comments"]
    assert [c["content"] for c in said] == ["From the SI too?", "WJ1.01: Is this the row you meant?"]
    assert said[0]["resolved"] is True and said[0]["replies"][0]["action"] == "resolve"
    assert fake.call("reply.comment", round="WJ1", text="")["error"]["message"] == "error: the comment has no words"
    assert fake.call("reply.answer", round="WJ1", text="x")["error"]["message"] == "error: thread is needed"


@needs_pandoc
def test_the_server_names_the_kind_of_trouble(fake):
    fake.result("reply.update", round="WJ1", create=True)
    for fail, kind in (("expired", "sign-in"), ("offline", "offline")):
        (fake.home / "control.json").write_text(json.dumps({"fail": fail}))
        err = fake.call("reply.update", round="WJ1")["error"]
        assert (err["code"], err["data"]) == (server.COMMAND_ERROR, kind), err
    (fake.home / "control.json").write_text("{}")
    assert fake.result("reply.update", round="WJ1")["stale"] is False
    assert "data" not in fake.call("reply.update", round="XX9")["error"], "ordinary errors carry no kind"


@needs_pandoc
def test_signing_in_through_the_server(paper, ledger, tmp_path):
    home = tmp_path / "google"
    home.mkdir()
    (home / "control.json").write_text(json.dumps({"signed_in": False}))
    c = serve(paper, home)
    try:
        assert c.result("google.status") == {"installed": True, "client": True, "signed_in": False, "account": None}
        assert c.call("reply.update", round="WJ1", create=True)["error"]["data"] == "sign-in"
        assert c.result("google.login", timeout=20) == {"installed": True, "client": True, "signed_in": True,
                                                         "account": "lead@example.org"}
        assert c.result("reply.update", round="WJ1", create=True)["doc"]["id"]
    finally:
        c.close()

"""`scriptorium serve`: the JSON-RPC server the desktop app talks to. Each test
starts the real server as a subprocess on the small `paper` fixture."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest

from scriptorium import server


class Client:
    def __init__(self, paper: Path, command: list[str] | None = None, env: dict | None = None) -> None:
        command = command or [sys.executable, "-m", "scriptorium", "serve"]
        self.proc = subprocess.Popen([*command, "--paper", str(paper)], env=env,
                                     stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, encoding="utf-8")
        self.next_id = 0
        self.ready = self.read()

    def read(self) -> dict:
        line = self.proc.stdout.readline()
        assert line, f"the server stopped: {self.proc.stderr.read()}"
        return json.loads(line)

    def raw(self, line: str) -> dict:
        self.proc.stdin.write(line + "\n")
        self.proc.stdin.flush()
        return self.read()

    def call(self, method: str, **params) -> dict:
        self.next_id += 1
        reply = self.raw(json.dumps({"jsonrpc": "2.0", "id": self.next_id, "method": method, "params": params}))
        assert reply["id"] == self.next_id
        return reply

    def result(self, method: str, **params):
        reply = self.call(method, **params)
        assert "result" in reply, reply
        return reply["result"]

    def close(self) -> int:
        self.proc.stdin.close()
        return self.proc.wait(timeout=10)


@pytest.fixture
def client(paper):
    c = Client(paper)
    yield c
    if c.proc.poll() is None:
        c.close()


def test_ready_names_the_paper_folder(client, paper):
    assert client.ready["method"] == "ready"
    assert Path(client.ready["params"]["cwd"]) == paper.resolve()


def test_paper_open_lists_documents_in_include_order(client, paper):
    info = client.result("paper.open")
    assert Path(info["repo"]) == paper.resolve()
    assert info["title"] == "T"
    assert [d["path"] for d in info["documents"]] == ["manuscript.qmd", "SI.qmd"]
    assert [d["title"] for d in info["documents"]] == ["Manuscript", "Supporting Information"]
    main, si = info["documents"]
    assert main["files"] == [
        {"path": "manuscript.qmd", "depth": 0, "include_line": None},
        {"path": "sections/_intro.qmd", "depth": 1, "include_line": 5},
    ]
    assert [f["path"] for f in si["files"]] == ["SI.qmd", "sections/si/_extra.qmd"]
    assert info["others"] == ["_quarto.yml", "scriptorium.toml"]
    assert info["reviews_dir"] == "reviews"


def test_paper_open_follows_nested_includes_once(client, paper):
    (paper / "sections" / "_intro.qmd").write_text("# Intro\n\n{{< include _deep.qmd >}}\n\n{{< include _deep.qmd >}}\n")
    (paper / "sections" / "_deep.qmd").write_text("Deep text here.\n")
    (paper / "sections" / "_loose.qmd").write_text("Not included anywhere.\n")
    info = client.result("paper.open")
    assert info["documents"][0]["files"][1:] == [
        {"path": "sections/_intro.qmd", "depth": 1, "include_line": 5},
        {"path": "sections/_deep.qmd", "depth": 2, "include_line": 3},
    ]
    assert "sections/_loose.qmd" in info["others"]


def test_started_from_a_subfolder_it_serves_the_whole_paper(paper):
    c = Client(paper / "sections")
    try:
        assert Path(c.ready["params"]["cwd"]) == paper.resolve()
        assert c.result("paper.open")["documents"][0]["path"] == "manuscript.qmd"
    finally:
        c.close()


def test_bad_requests_get_errors_and_the_server_carries_on(client):
    assert client.raw("not json")["error"]["code"] == server.PARSE_ERROR
    assert client.raw('{"id": 7}')["error"]["code"] == server.INVALID_REQUEST
    assert client.call("no.such.method")["error"]["code"] == server.METHOD_NOT_FOUND
    assert client.raw('{"id": 8, "method": "ping", "params": [1]}')["error"]["code"] == server.INVALID_REQUEST
    assert client.result("ping")["version"]


def test_a_command_that_exits_answers_with_its_message(client, paper):
    reply = client.call("ledger.set", status="done")   # (which comment?)
    assert reply["error"]["code"] == server.COMMAND_ERROR
    assert reply["error"]["message"] == "error: id is needed"
    reply = client.call("fig.list", file="../somewhere-else.qmd")
    assert reply["error"]["code"] == server.COMMAND_ERROR
    assert "../somewhere-else.qmd is not a file of this paper" in reply["error"]["message"]
    assert client.result("paper.open")["documents"]


def test_a_missing_journal_does_not_cost_the_paper_its_other_settings(paper, tmp_path, monkeypatch):
    """The ledger and the reply read the settings through project.settings()."""
    from scriptorium import project
    monkeypatch.setenv("SCRIPTORIUM_CONFIG_DIR", str(tmp_path / "settings"))
    monkeypatch.chdir(paper)
    toml = paper / "scriptorium.toml"
    toml.write_text('journal = "someones-own"\n' + toml.read_text())
    cfg = project.settings()
    assert cfg["root"] == "manuscript.qmd" and cfg["reviews_dir"] == "reviews"
    assert cfg["coauthors"]["XY"]["name"] == "Xavier Young"
    assert "someones-own" in cfg["journal_problem"]


def test_a_paper_whose_journal_is_not_on_this_computer_still_opens(paper, tmp_path, monkeypatch):
    """A coauthor opens a paper that names a journal of its author's own."""
    monkeypatch.setenv("SCRIPTORIUM_CONFIG_DIR", str(tmp_path / "settings"))
    toml = paper / "scriptorium.toml"
    settings = toml.read_text()
    toml.write_text('journal = "someones-own"\n' + settings)
    c = Client(paper)
    try:
        opened = c.result("paper.open")
        assert [d["path"] for d in opened["documents"]] == ["manuscript.qmd", "SI.qmd"]
        assert opened["config"]["journal"] == "someones-own" and opened["reviews_dir"] == "reviews"
        wrong = opened["journal_problem"]
        assert wrong.startswith("this paper names the journal `someones-own` (in scriptorium.toml), which is not on "
                                "this computer")
        # the app's reader is told what to press in the window, not what to type in a terminal
        assert wrong.endswith("Add it in Journals… (at the foot of the PDF tab's format menu), or choose another "
                              "journal there") and "scriptorium journal" not in wrong
        assert "journal_problem" not in opened["config"] and "journal_profile" not in opened["config"]

        found = c.result("doctor")["items"]
        assert [i for i in found if "someones-own" in i["text"]] == [{"level": "fix", "text": wrong, "group": "paper"}]
        assert len(found) > 3, "and the other checks are made all the same"
        assert c.result("format.list")[-1]["problem"] == wrong, "the same words everywhere"
        assert c.result("journal.list")["paper"]["problem"] == wrong

        # what has no use for the journal's sizes works as ever
        assert c.result("ledger.rounds") == []
        assert [cell["label"] for cell in c.result("fig.list", file="sections/_intro.qmd")] == []
        assert c.result("env.current", check=False)["source"] in ("auto", "setting")
        assert c.result("env.list")["groups"]

        # a figure is not drawn at sizes that would be a guess ...
        unsized = c.call("fig.run", file="sections/_intro.qmd", label="fig-x")["error"]
        assert unsized["code"] == server.COMMAND_ERROR and unsized["message"].startswith(f"error: {wrong}")
        assert "figure sizes come from that journal" in unsized["message"] and "was not drawn" in unsized["message"]
        # ... but a paper with sizes of its own draws at those (here there is no such cell to draw)
        toml.write_text(toml.read_text() + "\n[journal_profile]\nfigure.single_column_cm = 8.3\n")
        sized = c.call("fig.run", file="sections/_intro.qmd", label="fig-x")["error"]
        assert "someones-own" not in sized["message"] and "fig-x" in sized["message"]

        toml.write_text(settings)
        assert c.result("paper.open")["journal_problem"] is None
        assert not [i for i in c.result("doctor")["items"] if "journal" in i["text"] and i["level"] == "fix"]
    finally:
        c.close()


def test_prints_from_reused_code_stay_off_the_protocol_stream(client, paper):
    # a configured SI that does not exist makes sends.documents print a warning
    (paper / "scriptorium.toml").write_text('root = "manuscript.qmd"\nsi = "missing.qmd"\n')
    info = client.result("paper.open")
    assert [d["path"] for d in info["documents"]] == ["manuscript.qmd"]
    assert client.close() == 0
    assert "no such file" in client.proc.stderr.read()


def test_shutdown_ends_the_server(client):
    assert client.result("shutdown") is True
    assert client.proc.wait(timeout=10) == 0


# ---------------------------------------------------------------------------
# The review ledger
# ---------------------------------------------------------------------------

SENTENCE = "Adaptive selection recovers more top compounds than legacy selection."
WIDENS = "The advantage grows as the recovery window widens."


def comment(seq: int, line: int, text: str, **fields) -> dict:
    return {"id": f"JS1.{seq:02d}", "seq": seq, "page": 1, "type": "Highlight", "source_ref": None,
            "author": "John Smith", "created": "2026-10-04T08:41", "comment": f"Comment {seq}",
            "quote": text[:20], "quote_kind": "highlight", "context": text, "replies": [],
            "rect": None, "crop": None, "crop_size": None,
            "anchor": {"file": "sections/_intro.qmd", "line": line, "text": text, "score": 100.0, "method": "fuzzy",
                       "candidates": []},
            "current": {"file": "sections/_intro.qmd", "line": line, "state": "same", "checked": "2026-10-05"},
            "kind": None, "status": "open", "response": "", "links": {}, "group": None, "proposal": None,
            "resolved_in": None, "flags": [], **fields}


@pytest.fixture
def ledger(paper) -> Path:
    """A round of three comments on the paper's introduction: two open, one applied
    to a sentence that has since been deleted."""
    rd = paper / "reviews" / "2026-10-02_smith"
    (rd / "crops").mkdir(parents=True)
    (rd / "crops" / "JS1.01.png").write_bytes(b"png")
    data = {"schema": 2,
            "round": {"prefix": "JS1", "reviewer": "John Smith", "round": 1, "received": "2026-10-02",
                      "source": "pdf", "send_id": None, "pdf": "annotated.pdf", "pages": 3, "pdf_sha256": "0" * 64},
            "comments": [comment(1, 3, SENTENCE, crop="crops/JS1.01.png", crop_size=[1440, 276]),
                         comment(2, 4, WIDENS),
                         comment(3, 9, "A limitations paragraph that was later removed entirely.", status="applied",
                                 response="Removed.")]}
    (rd / "comments.json").write_text(json.dumps(data))
    return rd


def test_ledger_rounds_counts_open_comments(client, ledger):
    assert client.result("ledger.rounds") == [{
        "prefix": "JS1", "reviewer": "John Smith", "round": 1, "received": "2026-10-02", "source": "pdf",
        "folder": "2026-10-02_smith", "total": 3, "counts": {"open": 2, "applied": 1}, "open": 2}]


def test_no_reviews_folder_means_no_rounds(client):
    assert client.result("ledger.rounds") == []
    assert client.result("ledger.comments") == []
    assert client.result("ledger.relocate") == {}


def test_ledger_comments_carry_round_place_and_crop(client, ledger):
    first, second, third = client.result("ledger.comments")
    assert (first["id"], first["round"], first["reviewer"], first["open"]) == ("JS1.01", "JS1", "John Smith", True)
    assert first["where"] == {"file": "sections/_intro.qmd", "line": 3, "state": "same"}
    assert first["anchor"] == {"file": "sections/_intro.qmd", "line": 3, "text": SENTENCE}
    assert first["crop"] == "reviews/2026-10-02_smith/crops/JS1.01.png"
    assert second["crop"] is None
    assert (third["status"], third["open"], third["response"]) == ("applied", False, "Removed.")
    assert "candidates" not in first["anchor"] and "rect" not in first
    assert client.result("ledger.comments", round="JS1")[0]["id"] == "JS1.01"
    assert client.result("ledger.comments", round="JD2") == []


def test_relocate_follows_unsaved_text_and_writes_nothing(client, ledger, paper):
    before = (ledger / "comments.json").read_bytes()
    on_disk = client.result("ledger.relocate")
    assert on_disk["JS1.01"] == {"file": "sections/_intro.qmd", "line": 3, "state": "same"}
    assert on_disk["JS1.02"] == {"file": "sections/_intro.qmd", "line": 4, "state": "same"}
    assert on_disk["JS1.03"]["state"] == "gone"

    # in the editor, not saved: two new lines above, the second sentence reworded, the first cut
    draft = "# Introduction {#sec-intro}\n\nA new opening sentence.\n\nThe advantage grows as the top-N window widens.\n"
    live = client.result("ledger.relocate", buffers={r"sections\_intro.qmd": draft})
    assert live["JS1.02"] == {"file": "sections/_intro.qmd", "line": 5, "state": "edited"}
    assert live["JS1.01"]["state"] == "gone"

    # a sentence moved to another file is found there
    moved = client.result("ledger.relocate", buffers={"sections/_intro.qmd": "# Introduction\n",
                                                      "sections/si/_extra.qmd": f"# Extra\n\n{SENTENCE}\n"})
    assert moved["JS1.01"] == {"file": "sections/si/_extra.qmd", "line": 3, "state": "moved"}

    assert (ledger / "comments.json").read_bytes() == before
    assert (paper / "sections" / "_intro.qmd").read_text() == \
        "# Introduction {#sec-intro}\n\nAdaptive selection recovers more top compounds than legacy selection.\n" \
        "The advantage grows as the recovery window widens.\n"


def test_ledger_set_saves_the_round_and_its_view(client, ledger):
    done = client.result("ledger.set", id="JS1.02", status="applied", response="Reworded as suggested.")
    assert (done["status"], done["open"], done["response"]) == ("applied", False, "Reworded as suggested.")
    saved = json.loads((ledger / "comments.json").read_text())["comments"][1]
    assert (saved["status"], saved["response"]) == ("applied", "Reworded as suggested.")
    assert saved["updated"]
    view = (ledger / "comments.md").read_text(encoding="utf-8")
    assert "| JS1.02 |" in view and "**applied**" in view and "Reworded as suggested." in view
    assert client.result("ledger.rounds")[0]["open"] == 1

    # a response can be emptied, and a status reopened
    again = client.result("ledger.set", id="js1.02", status="open", response="")
    assert (again["status"], again["response"], again["open"]) == ("open", "", True)


def test_ledger_set_refuses_what_the_cli_refuses(client, ledger):
    before = (ledger / "comments.json").read_bytes()
    bad = client.call("ledger.set", id="JS1.02", status="finished")
    assert bad["error"]["code"] == server.COMMAND_ERROR and "status must be one of" in bad["error"]["message"]
    assert "no comment JS9.99" in client.call("ledger.set", id="JS9.99", status="applied")["error"]["message"]
    assert "id is needed" in client.call("ledger.set", status="applied")["error"]["message"]
    assert (ledger / "comments.json").read_bytes() == before


def test_ledger_anchor_pins_a_comment_to_a_line(client, ledger):
    pinned = client.result("ledger.anchor", id="JS1.03", file=r"sections\_intro.qmd", line=4)
    assert pinned["where"] == {"file": "sections/_intro.qmd", "line": 4, "state": "same"}
    assert pinned["anchor"]["text"] == WIDENS
    assert "does not exist" in client.call("ledger.anchor", id="JS1.03", file="sections/_intro.qmd", line=99)["error"]["message"]


def test_ledger_locate_writes_the_new_places(client, ledger, paper):
    (paper / "sections" / "_intro.qmd").write_text(f"# Introduction\n\nA new opening sentence.\n{SENTENCE}\n{WIDENS}\n")
    moved = client.result("ledger.locate")
    assert {m["id"]: (m["to"]["line"], m["state"]) for m in moved} == {"JS1.01": (4, "moved"), "JS1.02": (5, "moved")}
    comments = {c["id"]: c for c in client.result("ledger.comments")}
    assert comments["JS1.01"]["where"]["line"] == 4
    assert comments["JS1.03"]["where"]["state"] == "same"   # closed: left alone
    assert [m["id"] for m in client.result("ledger.locate", all=True)] == ["JS1.03"]
    assert {c["id"]: c for c in client.result("ledger.comments")}["JS1.03"]["where"]["state"] == "gone"


def test_the_cli_set_and_anchor_still_print_what_they_did(ledger, paper):
    run = lambda *args: subprocess.run([sys.executable, "-m", "scriptorium", "ledger", *args], cwd=paper,  # noqa: E731
                                       capture_output=True, encoding="utf-8")
    assert run("set", "JS1.01", "--status", "declined", "--kind", "wording").stdout.strip() == "JS1.01: declined · wording"
    assert run("anchor", "JS1.03", "--file", "sections/_intro.qmd", "--line", "3").stdout.strip() == \
        "JS1.03 → sections/_intro.qmd:3"
    assert "0 anchor(s) changed" in subprocess.run([sys.executable, "-m", "scriptorium", "locate"], cwd=paper,
                                                   capture_output=True, text=True).stdout
    bad = run("set", "JS1.01", "--proposal", "{not json")
    assert bad.returncode != 0 and "--proposal takes JSON" in bad.stderr


def test_what_the_server_starts_cannot_read_the_requests_or_write_into_the_replies():
    """A program a method starts inherits descriptors 0 and 1: they are no longer the protocol's."""
    script = (
        "import subprocess, sys\n"
        "from scriptorium import server\n"
        "requests, replies = server.own_streams()\n"
        # a child that reads all it can and writes to both of its outputs, with nothing redirected
        "subprocess.run([sys.executable, '-c', \"import sys; got = sys.stdin.read(); "
        "sys.stdout.write('the child wrote this'); sys.stderr.write('the child read ' + repr(got))\"])\n"
        "replies.write('answer to ' + requests.readline())\n"
        "replies.flush()\n"
    )
    r = subprocess.run([sys.executable, "-c", script], input="a request\nanother\n", capture_output=True, text=True,
                       timeout=60)
    assert r.returncode == 0, r.stderr
    assert r.stdout == "answer to a request\n", "the request was still there to answer, and only the answer is in the replies"
    assert "the child read ''" in r.stderr and "the child wrote this" in r.stderr, "the child's words went to the log"


# ---------------------------------------------------------------------------
# GitHub, the comments that come as issues, and versions between coauthors
# (the stand-in for gh answers; GitHub itself is never asked)
# ---------------------------------------------------------------------------

from test_issues import ghpaper  # noqa: E402,F401  (a fixture: the paper, on the stand-in's GitHub)

SLUG = "jsmith/paper"


def gh_draft(**kw) -> dict:
    d = {"file": "sections/_intro.qmd", "line": 3, "end_line": 3, "comment": "Say what legacy selection means.",
         "quote": "Adaptive selection recovers more top compounds than legacy selection.",
         "context": "Adaptive selection recovers more top compounds than legacy selection.", "suggestion": None,
         "assignees": ["jdoe"]}
    d.update(kw)
    return d


@pytest.fixture
def gh_client(ghpaper):
    paper, fake = ghpaper
    c = Client(paper)
    yield c, paper, fake
    if c.proc.poll() is None:
        c.close()


def submit_via_server(c: Client, n: int = 2) -> list[dict]:
    keys = [c.result("issues.draft_save", draft=gh_draft(line=3 + i % 2, comment=f"Comment {i}."))["key"]
            for i in range(n)]
    done = c.result("issues.submit", keys=keys, confirmation=c.result("issues.preview", keys=keys)["confirmation"])
    assert done["failed"] is None and len(done["created"]) == n
    return done["created"]


def test_github_status_names_the_account_and_the_repository(gh_client):
    c, paper, fake = gh_client
    s = c.result("github.status")
    assert s["account"]["login"] == "jsmith" and s["repo_why"] is None
    assert (s["repo"]["slug"], s["repo"]["private"], s["repo"]["has_issues"]) == (SLUG, True, True)


def test_github_status_says_why_there_is_no_repository(gh_client):
    c, paper, fake = gh_client
    subprocess.run(["git", "remote", "remove", "origin"], cwd=paper, check=True)
    s = c.result("github.status")
    assert s["repo"] is None and "not on GitHub" in s["repo_why"] and s["account"]["signed_in"] is True


def test_github_status_when_signed_out_or_offline_still_answers(gh_client):
    c, paper, fake = gh_client
    fake.control(fail="signed-out")
    s = c.result("github.status")
    assert s["account"]["signed_in"] is False and s["repo"] is None and "Sign in" in s["repo_why"]
    fake.control(fail="offline")
    s = c.result("github.status")
    assert s["repo"] is None and "could not be reached" in s["repo_why"]


def test_github_people_gives_the_assignable_the_coauthors_and_who_is_signed_in(gh_client):
    c, paper, fake = gh_client
    c.result("github.link_coauthor", initials="JD", login="jdoe")
    p = c.result("github.people")
    assert p["me"] == "jsmith"
    assert {a["login"]: a["name"] for a in p["assignable"]} == {"jsmith": "John Smith", "jdoe": "Jane Doe", "mgarcia": None}
    by = {x["initials"]: x for x in p["coauthors"]}
    assert by["JD"] == {"initials": "JD", "name": "Jane Doe", "email": None, "github": "jdoe"}
    assert by["XY"]["github"] is None and by["JS"]["email"] == "js@example.org"
    c.result("github.link_coauthor", initials="XY", login="mgarcia")
    assert {a["login"]: a["name"] for a in c.result("github.people")["assignable"]}["mgarcia"] == "Xavier Young"
    fake.control(fail="offline")
    off = c.result("github.people")
    assert off["assignable"] == [] and len(off["coauthors"]) == len(p["coauthors"])


def test_link_coauthor_writes_the_login_into_the_settings_file_and_nothing_else(gh_client):
    c, paper, fake = gh_client
    toml = paper / "scriptorium.toml"
    before = toml.read_text(encoding="utf-8")
    got = c.result("github.link_coauthor", initials="xy", login="@xyoung")
    assert got == {"initials": "XY", "name": "Xavier Young", "email": None, "github": "xyoung"}
    assert toml.read_text(encoding="utf-8") == before.replace('name = "Xavier Young"\n', 'name = "Xavier Young"\ngithub = "xyoung"\n')
    c.result("github.link_coauthor", initials="JD", login="jdoe")            # found only in _authors.yml
    assert toml.read_text(encoding="utf-8").endswith('\n[coauthors.JD]\ngithub = "jdoe"\n')
    assert c.result("github.link_coauthor", initials="JD", login=None)["github"] is None
    assert c.result("github.link_coauthor", initials="XY", login="")["github"] is None
    assert toml.read_text(encoding="utf-8").rstrip() == before.rstrip()         # (a blank line may be left behind)


def test_link_coauthor_refuses_what_it_cannot_write(gh_client):
    c, paper, fake = gh_client
    assert "no coauthor has the initials ZZ" in c.call("github.link_coauthor", initials="ZZ", login="x")["error"]["message"]
    assert "not a GitHub login" in c.call("github.link_coauthor", initials="XY", login="not a login")["error"]["message"]
    assert "initials is needed" in c.call("github.link_coauthor", login="x")["error"]["message"]
    assert "a string" in c.call("github.link_coauthor", initials="XY", login=5)["error"]["message"]
    assert "[coauthors.XY]\nname" in (paper / "scriptorium.toml").read_text(encoding="utf-8")


def test_drafts_are_saved_listed_changed_and_deleted(gh_client):
    c, paper, fake = gh_client
    assert c.result("issues.drafts") == []
    d = c.result("issues.draft_save", draft=gh_draft())
    assert len(d["key"]) == 12 and d["sha"] and d["created"]
    c.result("issues.draft_save", draft={**d, "comment": "Reworded."})
    assert [x["comment"] for x in c.result("issues.drafts")] == ["Reworded."]
    assert c.result("issues.draft_delete", key=d["key"]) == {}
    assert c.result("issues.drafts") == []
    assert "Write the comment" in c.call("issues.draft_save", draft=gh_draft(comment=" "))["error"]["message"]
    assert "draft is needed" in c.call("issues.draft_save")["error"]["message"]


def test_preview_then_submit_makes_the_issues_and_the_round(gh_client):
    c, paper, fake = gh_client
    keys = [c.result("issues.draft_save", draft=gh_draft(assignees=["jdoe", "ghost"]))["key"]]
    p = c.result("issues.preview", keys=keys)
    assert (p["slug"], p["count"], p["unassignable"], p["problems"]) == (SLUG, 1, ["ghost"], [])
    assert [(x["login"], x["name"], x["count"]) for x in p["people"]] == [("jdoe", "Jane Doe", 1)]
    assert fake.requests("POST") == []
    done = c.result("issues.submit", keys=keys, confirmation=p["confirmation"])
    assert done["created"][0]["number"] == 1 and done["created"][0]["dropped"] == ["ghost"]
    rounds = c.result("ledger.rounds")
    assert [(r["prefix"], r["total"], r["open"], r["source"], r["folder"]) for r in rounds] == [("ISSUE", 1, 1, "github", "issues")]
    card = c.result("ledger.comments", round="ISSUE")[0]
    assert card["id"] == "ISSUE.1" and card["issue"]["number"] == 1 and card["issue"]["trusted"] is True
    assert card["issue"]["assignees"] == ["jdoe"] and card["issue"]["state"] == "open" and card["round"] == "ISSUE"
    assert card["where"] == {"file": "sections/_intro.qmd", "line": 3, "state": None}
    assert card["anchor"]["file"] == "sections/_intro.qmd" and card["reviewer"] == "GitHub issues"


def test_assign_returns_the_comment_and_who_github_left_off(gh_client):
    c, paper, fake = gh_client
    submit_via_server(c)
    got = c.result("issues.assign", id="ISSUE.1", logins=["jdoe", "ghost"])
    assert got["id"] == "ISSUE.1" and got["issue"]["assignees"] == ["jdoe"]
    assert got["dropped"] == ["ghost"] and got["dropped_why"] and "cannot be assigned" in got["dropped_why"]
    got = c.result("issues.assign", id="ISSUE.1", logins=["jdoe"])
    assert got["dropped"] == [] and got["dropped_why"] is None


def test_submit_without_push_access_says_who_was_left_off(gh_client):
    c, paper, fake = gh_client
    fake.state = {**fake.state, "repos": {SLUG: {**fake.state["repos"][SLUG], "can_push": False}}}
    keys = [c.result("issues.draft_save", draft=gh_draft(assignees=["jdoe"]))["key"]]
    preview = c.result("issues.preview", keys=keys)
    assert preview["can_push"] is False
    made = c.result("issues.submit", keys=keys, confirmation=preview["confirmation"])["created"][0]
    assert made["assignees"] == [] and made["dropped"] == ["jdoe"] and "cannot assign" in made["dropped_why"]


def test_submit_refuses_with_a_sentence_and_nothing_is_created(gh_client):
    c, paper, fake = gh_client
    key = c.result("issues.draft_save", draft=gh_draft())["key"]
    fake.state = {**fake.state, "repos": {SLUG: {**fake.state["repos"][SLUG], "has_issues": False}}}
    assert "Issues are turned off" in c.call("issues.submit", keys=[key], confirmation="disabled")["error"]["message"]
    assert "Issues are turned off" in c.result("issues.preview", keys=[key])["problems"][0]
    assert fake.requests("POST", f"repos/{SLUG}/issues") == [] and len(c.result("issues.drafts")) == 1
    assert "keys is needed" in c.call("issues.submit")["error"]["message"]


def test_other_comments_have_no_issue(gh_client):
    c, paper, fake = gh_client
    submit_via_server(c)
    ledger_dir = paper / "reviews" / "JS1"
    from scriptorium import ledger as L
    ledger_dir.mkdir()
    L.save(ledger_dir, {"schema": 2, "round": {"prefix": "JS1", "initials": "JS", "reviewer": "John Smith", "round": 1,
                                               "source": "pdf", "send_id": None, "received": "2026-11-30", "pdf": "a.pdf",
                                               "pages": 1, "pdf_sha256": "0" * 64},
                        "comments": [{"id": "JS1.01", "seq": 1, "page": 1, "type": "Text", "source_ref": 1, "author": "John Smith",
                                      "created": None, "comment": "x", "quote": "q", "quote_kind": "highlight", "context": "q",
                                      "replies": [], "rect": None, "crop": None, "crop_size": None, "anchor": None, "current": None,
                                      "kind": None, "status": "open", "response": "", "links": {}, "group": None,
                                      "proposal": None, "resolved_in": None, "flags": []}]})
    cards = {x["id"]: x for x in c.result("ledger.comments")}
    assert cards["JS1.01"]["issue"] is None and cards["ISSUE.1"]["issue"]["number"] == 1
    assert [r["prefix"] for r in c.result("ledger.rounds")] == ["JS1", "ISSUE"]      # by folder: JS1, issues


def test_ledger_set_holds_a_status_that_disagrees_with_the_issue_unless_told_to_post(gh_client):
    c, paper, fake = gh_client
    submit_via_server(c)
    mark = len(fake.requests())
    held = c.result("ledger.set", id="ISSUE.1", status="declined", response="We keep it.")
    assert (held["status"], held["issue"]["pending"], held["issue"]["state"]) == ("declined", "held", "open")
    assert len(fake.requests()) == mark                                      # nothing was sent
    again = c.result("ledger.set", id="ISSUE.1", response="We keep it, because.", post=False)
    assert again["issue"]["pending"] == "held"                               # a response alone changes nothing pending
    posted = c.result("issues.push", id="ISSUE.1")
    assert (posted["issue"]["state"], posted["issue"]["pending"], posted["status"]) == ("closed", None, "declined")
    assert posted["issue"]["state_reason"] == "not_planned"
    assert "We keep it, because." in json.dumps(fake.state["repos"][SLUG]["comments"])


def test_ledger_set_with_post_never_calls_github_and_push_posts_once(gh_client):
    c, paper, fake = gh_client
    submit_via_server(c)
    mark = len(fake.calls())
    done = c.result("ledger.set", id="ISSUE.2", status="applied", response="Done.", post=True)
    assert len(fake.calls()) == mark                                         # not one call to gh
    assert (done["status"], done["issue"]["state"], done["issue"]["pending"], done["issue"]["pending_why"]) == \
        ("applied", "open", "retry", None)
    got = c.result("issues.push", id="ISSUE.2")
    assert (got["issue"]["state"], got["issue"]["state_reason"], got["issue"]["pending"]) == ("closed", "completed", None)
    after = len(fake.requests("POST", f"repos/{SLUG}/issues/2/comments")), len(fake.requests("PATCH", f"repos/{SLUG}/issues/2"))
    again = c.result("issues.push", id="ISSUE.2")                            # a second push posts nothing twice
    assert again["issue"]["pending"] is None
    assert (len(fake.requests("POST", f"repos/{SLUG}/issues/2/comments")), len(fake.requests("PATCH", f"repos/{SLUG}/issues/2"))) == after
    assert after == (1, 1)
    back = c.result("ledger.set", id="ISSUE.2", status="partial", post=True)
    assert back["issue"]["pending"] == "retry" and back["issue"]["state"] == "closed"
    assert c.result("issues.push", id="ISSUE.2")["issue"]["state"] == "open"


def test_ledger_set_returns_at_once_while_github_is_slow(gh_client):
    import time
    c, paper, fake = gh_client
    submit_via_server(c)
    fake.control(delay=3)
    t = time.time()
    card = c.result("ledger.set", id="ISSUE.1", status="declined", post=True)
    assert time.time() - t < 2 and card["issue"]["pending"] == "retry"


def test_a_push_that_fails_leaves_retry_with_its_why_and_a_held_one_can_be_pushed(gh_client):
    c, paper, fake = gh_client
    submit_via_server(c)
    c.result("ledger.set", id="ISSUE.1", status="declined", response="No.")          # held
    fake.control(fail="offline")
    card = c.result("issues.push", id="ISSUE.1")
    assert card["issue"]["pending"] == "retry" and "could not be reached" in card["issue"]["pending_why"]
    fake.control(fail=None)
    assert c.result("issues.push", id="ISSUE.1")["issue"]["pending"] is None
    assert [x["body"] for x in fake.state["repos"][SLUG]["comments"] if x.get("issue_number") == 1].count("No.") == 1   # (a refused try is in requests(); it made no comment)


def test_ledger_set_that_agrees_with_the_issue_sends_nothing_and_drops_a_held_change(gh_client):
    c, paper, fake = gh_client
    submit_via_server(c)
    c.result("ledger.set", id="ISSUE.1", status="declined")                  # held
    mark = len(fake.requests())
    back = c.result("ledger.set", id="ISSUE.1", status="open")               # agrees with the open issue again
    assert back["issue"]["pending"] is None and back["status"] == "open" and len(fake.requests()) == mark
    other = c.result("ledger.set", id="ISSUE.2", kind="typo", response="Noted.")
    assert other["issue"]["pending"] is None and other["kind"] == "typo"


def test_ledger_set_post_must_be_true_or_false(gh_client):
    c, paper, fake = gh_client
    submit_via_server(c)
    assert "post is true or false" in c.call("ledger.set", id="ISSUE.1", status="declined", post="yes")["error"]["message"]


def test_a_retry_note_is_sent_by_the_next_refresh(gh_client):
    c, paper, fake = gh_client
    submit_via_server(c)
    card = c.result("ledger.set", id="ISSUE.1", status="declined", response="No.", post=True)
    assert card["issue"]["pending"] == "retry"
    s = c.result("issues.sync")
    assert s["pushed"] == [1] and s["why"] is None
    assert c.result("ledger.comments", round="ISSUE")[0]["issue"]["pending"] is None


def test_sync_reply_and_assign_answer_with_the_comment(gh_client):
    c, paper, fake = gh_client
    submit_via_server(c)
    fake.add_comment(SLUG, 1, body="I agree.", author="jdoe")
    s = c.result("issues.sync")
    assert s["why"] is None and s["total"] == 2 and s["synced"]
    card = c.result("ledger.comments", round="ISSUE")[0]
    assert [(r["author"], r["text"]) for r in card["replies"]] == [("jdoe", "I agree.")]
    card = c.result("issues.reply", id="ISSUE.1", text="Thanks.")
    assert [r["text"] for r in card["replies"]] == ["I agree.", "Thanks."]
    card = c.result("issues.assign", id="ISSUE.1", logins=["mgarcia"])
    assert card["issue"]["assignees"] == ["mgarcia"] and card["id"] == "ISSUE.1"


def test_sync_offline_answers_with_why_and_the_other_calls_with_sentences(gh_client):
    c, paper, fake = gh_client
    submit_via_server(c)
    fake.control(fail="offline")
    s = c.result("issues.sync")
    assert "could not be reached" in s["why"] and s["new"] == []
    assert "could not be reached" in c.call("issues.reply", id="ISSUE.1", text="x")["error"]["message"]
    assert "could not be reached" in c.call("issues.assign", id="ISSUE.1", logins=["jdoe"])["error"]["message"]
    fake.control(fail="signed-out")
    assert "not signed in" in c.result("issues.sync")["why"]
    assert "Sign in to GitHub" in c.call("issues.reply", id="ISSUE.1", text="x")["error"]["message"]
    assert "id is needed" in c.call("issues.push")["error"]["message"]
    assert "not a comment from a GitHub issue" in c.call("issues.reply", id="JS1.01", text="x")["error"]["message"]


def test_a_response_typed_after_the_issue_is_closed_is_held_for_posting(gh_client):
    c, paper, fake = gh_client
    submit_via_server(c)
    c.result("ledger.set", id="ISSUE.1", status="applied", post=True)
    assert c.result("issues.push", id="ISSUE.1")["issue"]["state"] == "closed"
    mark = len(fake.calls())
    card = c.result("ledger.set", id="ISSUE.1", response="Fixed in the intro.")           # status agrees with the issue
    assert card["issue"]["pending"] == "held" and len(fake.calls()) == mark
    assert c.result("ledger.set", id="ISSUE.1", response="Fixed in the intro.", post=True)["issue"]["pending"] == "held"
    c.result("issues.sync")                                                                  # a refresh leaves "held" alone
    assert c.result("ledger.comments", round="ISSUE")[0]["issue"]["pending"] == "held"
    assert len(fake.requests("POST", f"repos/{SLUG}/issues/1/comments")) == 0
    done = c.result("issues.push", id="ISSUE.1")
    assert done["issue"]["pending"] is None and len(fake.requests("POST", f"repos/{SLUG}/issues/1/comments")) == 1
    assert c.result("ledger.set", id="ISSUE.1", kind="typo")["issue"]["pending"] is None  # same response as posted: no note
    edited = c.result("ledger.set", id="ISSUE.1", response="Fixed in the intro and abstract.")
    assert edited["issue"]["pending"] == "held"
    c.result("issues.push", id="ISSUE.1")
    assert len(fake.requests("POST", f"repos/{SLUG}/issues/1/comments")) == 1             # the earlier comment was edited
    assert len([r for r in fake.requests("PATCH") if "/issues/comments/" in r["path"]]) == 1
    emptied = c.result("ledger.set", id="ISSUE.1", response="")
    assert emptied["issue"]["pending"] is None                   # a response-only edit leaves the note as it was (pin 19)


def test_a_slow_github_call_does_not_hold_up_the_paper(gh_client):
    c, paper, fake = gh_client
    submit_via_server(c)
    fake.control(delay=1.5)
    c.next_id += 1
    sid = c.next_id
    c.proc.stdin.write(json.dumps({"jsonrpc": "2.0", "id": sid, "method": "issues.sync", "params": {}}) + "\n")
    c.proc.stdin.flush()
    c.next_id += 1
    c.proc.stdin.write(json.dumps({"jsonrpc": "2.0", "id": c.next_id, "method": "ping"}) + "\n")
    c.proc.stdin.flush()
    first = c.read()
    assert first["id"] == c.next_id                     # ping answered while the refresh waits on GitHub
    assert c.read()["id"] == sid


def test_getting_the_latest_through_the_server(gh_client):
    c, paper, fake = gh_client
    st = c.result("sync.status", fetch=True)
    assert st["state"] == "idle" and st["incoming"] == [] and st["overlap"] == []
    assert c.result("sync.pull") == {"state": "current"}
    assert c.result("sync.conflicts") == []
    assert "No merge is under way" in c.call("sync.abort")["error"]["message"]
    assert c.call("sync.finish")["error"]["message"]
    ident = c.result("sync.identity", name="Jane Doe", email="jdoe@example.org")
    assert ident == {"name": "Jane Doe", "email": "jdoe@example.org"}
    assert "Give your email" in c.call("sync.identity", name="Jane Doe", email="nope")["error"]["message"]
    assert "name is needed" in c.call("sync.identity", email="a@b.org")["error"]["message"]


def test_sync_failures_carry_their_kind_as_the_errors_data(gh_client):
    c, paper, fake = gh_client
    err = c.call("sync.abort")["error"]
    assert err["data"] == "other" and "No merge is under way" in err["message"]
    assert c.call("sync.identity", name="", email="a@b.org")["error"]["data"] == "other"
    assert c.call("sync.resolve", path="a.qmd", side="middle")["error"]["data"] == "other"
    subprocess.run(["git", "remote", "remove", "origin"], cwd=paper, check=True)
    err = c.call("sync.pull")["error"]
    assert err["data"] == "no-remote" and "no remote" in err["message"].lower()
    st = c.result("sync.status")
    assert st["kind"] == "no-remote" and st["incoming"] == []
    assert c.call("ledger.set", status="done")["error"].get("data") is None      # other calls have no kind


def test_the_remote_being_ahead_is_kind_behind_on_a_push(gh_client, tmp_path):
    c, paper, fake = gh_client
    real = subprocess.run(["git", "remote", "get-url", "origin"], cwd=paper, capture_output=True, text=True).stdout.strip()
    other = tmp_path / "coauthor2"
    subprocess.run(["git", "clone", "-q", real, str(other)], check=True)
    for k, v in (("user.name", "Jane Doe"), ("user.email", "jdoe@example.org"), ("commit.gpgsign", "false")):
        subprocess.run(["git", "config", k, v], cwd=other, check=True)
    (other / "sections" / "_intro.qmd").write_text("# Introduction {#sec-intro}\n\nTheirs.\n", encoding="utf-8")
    subprocess.run(["git", "commit", "-qam", "Theirs"], cwd=other, check=True)
    subprocess.run(["git", "push", "-q", "origin", "main"], cwd=other, check=True)
    (paper / "sections" / "_intro.qmd").write_text("# Introduction {#sec-intro}\n\nMine.\n", encoding="utf-8")
    subprocess.run(["git", "-c", "user.name=John Smith", "-c", "user.email=js@example.org", "commit", "-qam", "Mine"],
                   cwd=paper, check=True)
    err = c.call("versions.push")["error"]
    assert err["data"] == "behind" and "refused the push" in err["message"]


def test_resolve_wants_text_or_a_side_and_nothing_else(gh_client):
    c, paper, fake = gh_client
    for params in ({"path": "a.qmd"}, {"path": "a.qmd", "text": "x", "side": "ours"}, {"path": "a.qmd", "side": "middle"},
                   {"path": "a.qmd", "text": 5}):
        assert "give the resolved text" in c.call("sync.resolve", **params)["error"]["message"]
    assert "path is needed" in c.call("sync.resolve", text="x")["error"]["message"]


def test_getting_the_latest_brings_in_a_coauthors_version(gh_client, tmp_path):
    c, paper, fake = gh_client
    other = tmp_path / "coauthor"
    real = subprocess.run(["git", "remote", "get-url", "origin"], cwd=paper, capture_output=True, text=True).stdout.strip()
    subprocess.run(["git", "clone", "-q", real, str(other)], check=True)
    for k, v in (("user.name", "Jane Doe"), ("user.email", "jdoe@example.org"), ("commit.gpgsign", "false")):
        subprocess.run(["git", "config", k, v], cwd=other, check=True)
    (other / "sections" / "_intro.qmd").write_text("# Introduction {#sec-intro}\n\nA coauthor wrote this.\n", encoding="utf-8")
    subprocess.run(["git", "commit", "-qam", "Coauthor's version"], cwd=other, check=True)
    subprocess.run(["git", "push", "-q", "origin", "main"], cwd=other, check=True)
    st = c.result("sync.status", fetch=True)
    assert [x["subject"] for x in st["incoming"]] == ["Coauthor's version"] and st["incoming_files"] == ["sections/_intro.qmd"]
    assert c.result("sync.pull") == {"state": "merged", "versions": 1, "files": ["sections/_intro.qmd"]}
    assert "A coauthor wrote this." in (paper / "sections" / "_intro.qmd").read_text(encoding="utf-8")
    assert c.result("sync.status")["incoming"] == []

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
                                     stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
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
    (paper / "scriptorium.toml").write_text('journal = "no-such-journal"\n')
    reply = client.call("paper.open")
    assert reply["error"]["code"] == server.COMMAND_ERROR
    assert "no journal profile" in reply["error"]["message"]
    (paper / "scriptorium.toml").write_text('root = "manuscript.qmd"\n')
    assert client.result("paper.open")["documents"]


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
    return {"id": f"WJ1.{seq:02d}", "seq": seq, "page": 1, "type": "Highlight", "source_ref": None,
            "author": "Willem Jespers", "created": "2026-10-04T08:41", "comment": f"Comment {seq}",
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
    rd = paper / "reviews" / "2026-10-02_jespers"
    (rd / "crops").mkdir(parents=True)
    (rd / "crops" / "WJ1.01.png").write_bytes(b"png")
    data = {"schema": 2,
            "round": {"prefix": "WJ1", "reviewer": "Willem Jespers", "round": 1, "received": "2026-10-02",
                      "source": "pdf", "send_id": None, "pdf": "annotated.pdf", "pages": 3, "pdf_sha256": "0" * 64},
            "comments": [comment(1, 3, SENTENCE, crop="crops/WJ1.01.png", crop_size=[1440, 276]),
                         comment(2, 4, WIDENS),
                         comment(3, 9, "A limitations paragraph that was later removed entirely.", status="applied",
                                 response="Removed.")]}
    (rd / "comments.json").write_text(json.dumps(data))
    return rd


def test_ledger_rounds_counts_open_comments(client, ledger):
    assert client.result("ledger.rounds") == [{
        "prefix": "WJ1", "reviewer": "Willem Jespers", "round": 1, "received": "2026-10-02", "source": "pdf",
        "folder": "2026-10-02_jespers", "total": 3, "counts": {"open": 2, "applied": 1}, "open": 2}]


def test_no_reviews_folder_means_no_rounds(client):
    assert client.result("ledger.rounds") == []
    assert client.result("ledger.comments") == []
    assert client.result("ledger.relocate") == {}


def test_ledger_comments_carry_round_place_and_crop(client, ledger):
    first, second, third = client.result("ledger.comments")
    assert (first["id"], first["round"], first["reviewer"], first["open"]) == ("WJ1.01", "WJ1", "Willem Jespers", True)
    assert first["where"] == {"file": "sections/_intro.qmd", "line": 3, "state": "same"}
    assert first["anchor"] == {"file": "sections/_intro.qmd", "line": 3, "text": SENTENCE}
    assert first["crop"] == "reviews/2026-10-02_jespers/crops/WJ1.01.png"
    assert second["crop"] is None
    assert (third["status"], third["open"], third["response"]) == ("applied", False, "Removed.")
    assert "candidates" not in first["anchor"] and "rect" not in first
    assert client.result("ledger.comments", round="WJ1")[0]["id"] == "WJ1.01"
    assert client.result("ledger.comments", round="DM2") == []


def test_relocate_follows_unsaved_text_and_writes_nothing(client, ledger, paper):
    before = (ledger / "comments.json").read_bytes()
    on_disk = client.result("ledger.relocate")
    assert on_disk["WJ1.01"] == {"file": "sections/_intro.qmd", "line": 3, "state": "same"}
    assert on_disk["WJ1.02"] == {"file": "sections/_intro.qmd", "line": 4, "state": "same"}
    assert on_disk["WJ1.03"]["state"] == "gone"

    # in the editor, not saved: two new lines above, the second sentence reworded, the first cut
    draft = "# Introduction {#sec-intro}\n\nA new opening sentence.\n\nThe advantage grows as the top-N window widens.\n"
    live = client.result("ledger.relocate", buffers={"sections/_intro.qmd": draft})
    assert live["WJ1.02"] == {"file": "sections/_intro.qmd", "line": 5, "state": "edited"}
    assert live["WJ1.01"]["state"] == "gone"

    # a sentence moved to another file is found there
    moved = client.result("ledger.relocate", buffers={"sections/_intro.qmd": "# Introduction\n",
                                                      "sections/si/_extra.qmd": f"# Extra\n\n{SENTENCE}\n"})
    assert moved["WJ1.01"] == {"file": "sections/si/_extra.qmd", "line": 3, "state": "moved"}

    assert (ledger / "comments.json").read_bytes() == before
    assert (paper / "sections" / "_intro.qmd").read_text() == \
        "# Introduction {#sec-intro}\n\nAdaptive selection recovers more top compounds than legacy selection.\n" \
        "The advantage grows as the recovery window widens.\n"


def test_ledger_set_saves_the_round_and_its_view(client, ledger):
    done = client.result("ledger.set", id="WJ1.02", status="applied", response="Reworded as suggested.")
    assert (done["status"], done["open"], done["response"]) == ("applied", False, "Reworded as suggested.")
    saved = json.loads((ledger / "comments.json").read_text())["comments"][1]
    assert (saved["status"], saved["response"]) == ("applied", "Reworded as suggested.")
    assert saved["updated"]
    view = (ledger / "comments.md").read_text()
    assert "| WJ1.02 |" in view and "**applied**" in view and "Reworded as suggested." in view
    assert client.result("ledger.rounds")[0]["open"] == 1

    # a response can be emptied, and a status reopened
    again = client.result("ledger.set", id="wj1.02", status="open", response="")
    assert (again["status"], again["response"], again["open"]) == ("open", "", True)


def test_ledger_set_refuses_what_the_cli_refuses(client, ledger):
    before = (ledger / "comments.json").read_bytes()
    bad = client.call("ledger.set", id="WJ1.02", status="finished")
    assert bad["error"]["code"] == server.COMMAND_ERROR and "status must be one of" in bad["error"]["message"]
    assert "no comment WJ9.99" in client.call("ledger.set", id="WJ9.99", status="applied")["error"]["message"]
    assert "id is needed" in client.call("ledger.set", status="applied")["error"]["message"]
    assert (ledger / "comments.json").read_bytes() == before


def test_ledger_anchor_pins_a_comment_to_a_line(client, ledger):
    pinned = client.result("ledger.anchor", id="WJ1.03", file="sections/_intro.qmd", line=4)
    assert pinned["where"] == {"file": "sections/_intro.qmd", "line": 4, "state": "same"}
    assert pinned["anchor"]["text"] == WIDENS
    assert "does not exist" in client.call("ledger.anchor", id="WJ1.03", file="sections/_intro.qmd", line=99)["error"]["message"]


def test_ledger_locate_writes_the_new_places(client, ledger, paper):
    (paper / "sections" / "_intro.qmd").write_text(f"# Introduction\n\nA new opening sentence.\n{SENTENCE}\n{WIDENS}\n")
    moved = client.result("ledger.locate")
    assert {m["id"]: (m["to"]["line"], m["state"]) for m in moved} == {"WJ1.01": (4, "moved"), "WJ1.02": (5, "moved")}
    comments = {c["id"]: c for c in client.result("ledger.comments")}
    assert comments["WJ1.01"]["where"]["line"] == 4
    assert comments["WJ1.03"]["where"]["state"] == "same"   # closed: left alone
    assert [m["id"] for m in client.result("ledger.locate", all=True)] == ["WJ1.03"]
    assert {c["id"]: c for c in client.result("ledger.comments")}["WJ1.03"]["where"]["state"] == "gone"


def test_the_cli_set_and_anchor_still_print_what_they_did(ledger, paper):
    run = lambda *args: subprocess.run([sys.executable, "-m", "scriptorium", "ledger", *args], cwd=paper,  # noqa: E731
                                       capture_output=True, text=True)
    assert run("set", "WJ1.01", "--status", "declined", "--kind", "wording").stdout.strip() == "WJ1.01: declined · wording"
    assert run("anchor", "WJ1.03", "--file", "sections/_intro.qmd", "--line", "3").stdout.strip() == \
        "WJ1.03 → sections/_intro.qmd:3"
    assert "0 anchor(s) changed" in subprocess.run([sys.executable, "-m", "scriptorium", "locate"], cwd=paper,
                                                   capture_output=True, text=True).stdout
    bad = run("set", "WJ1.01", "--proposal", "{not json")
    assert bad.returncode != 0 and "--proposal takes JSON" in bad.stderr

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
    def __init__(self, paper: Path) -> None:
        self.proc = subprocess.Popen([sys.executable, "-m", "scriptorium", "serve", "--paper", str(paper)],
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

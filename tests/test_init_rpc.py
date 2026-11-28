"""Opening and setting up existing folders through the desktop app's RPCs."""

import tomllib

import pytest

from scriptorium import kit, server
from test_server import Client


@pytest.fixture
def client(tmp_path):
    c = Client(tmp_path)
    try:
        yield c
    finally:
        c.close()


def test_paper_open_reports_if_a_folder_is_empty(client, tmp_path):
    assert client.result("paper.open")["empty"] is True
    (tmp_path / ".DS_Store").touch()
    assert client.result("paper.open")["empty"] is True
    (tmp_path / "notes.qmd").write_text("# Notes\n")
    assert client.result("paper.open")["empty"] is False


def test_paper_init_writes_settings_and_preserves_existing_sources(client, tmp_path):
    source = tmp_path / "manuscript.qmd"
    source.write_bytes(b"# My manuscript\r\n")
    assert client.result("paper.open")["has_config"] is False
    made = client.result("paper.init", journal="rsc", data_dirs=["data", "output tables"], python="python3")
    assert made == {"config": "scriptorium.toml", "figlib_created": True, "figlib": "code/figlib.py", "journal": "rsc"}
    config = tmp_path / made["config"]
    original = config.read_bytes()
    settings = tomllib.loads(original.decode())
    assert settings["root"] == source.name
    assert settings["journal"] == "rsc"
    assert settings["journal_profile"]["figure"]
    assert settings["figures"]["data_dirs"] == ["data", "output tables"]
    assert settings["python"] == "python3"
    assert client.result("paper.open")["has_config"] is True
    lib = tmp_path / made["figlib"]
    assert lib.is_file()
    lib.write_text("# My figure helpers\n")

    refused = client.call("paper.init", data_dirs=["before force"])["error"]
    assert refused["code"] == server.COMMAND_ERROR
    assert "scriptorium.toml already exists" in refused["message"]
    assert config.read_bytes() == original
    assert client.result("paper.init", force=True, data_dirs=["new tables"])["figlib_created"] is False
    assert tomllib.loads(config.read_text())["figures"]["data_dirs"] == ["new tables"]
    assert lib.read_text() == "# My figure helpers\n"
    assert source.read_bytes() == b"# My manuscript\r\n"


def test_paper_init_resolves_personal_journals(tmp_path, monkeypatch):
    monkeypatch.setenv("SCRIPTORIUM_CONFIG_DIR", str(tmp_path / "settings"))
    personal = tmp_path / "settings" / "journals"
    personal.mkdir(parents=True)
    (personal / "my-journal.toml").write_text(
        'extends = "rsc"\nname = "My Journal"\n[format]\nkind = "rsc"\n'
    )
    paper = tmp_path / "paper"
    paper.mkdir()
    c = Client(paper)
    try:
        journal = next(row for row in c.result("journal.list")["journals"] if row["key"] == "my-journal")
        assert journal["origin"] == "personal"
        assert c.result("paper.init", journal=journal["key"])["journal"] == "my-journal"
        settings = tomllib.loads((paper / "scriptorium.toml").read_text())
        assert settings["journal_profile"]["name"] == "My Journal"
        assert settings["journal_profile"]["figure"] == journal["figure"]
    finally:
        c.close()


def test_init_paper_finds_the_root_and_a_local_profile_relative_to_the_folder(tmp_path):
    paper = tmp_path / "paper"
    paper.mkdir()
    (paper / "article.qmd").write_text("{{< include _intro.qmd >}}\n")
    (paper / "local.toml").write_text('extends = "rsc"\nname = "Local Journal"\n')
    assert kit.init_paper(paper, journal="local.toml", style_guide="STYLE.md")["journal"] == "local.toml"
    settings = tomllib.loads((paper / "scriptorium.toml").read_text())
    assert settings["root"] == "article.qmd"
    assert settings["style_guide"] == "STYLE.md"
    assert settings["journal_profile"]["name"] == "Local Journal"

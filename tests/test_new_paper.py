"""What the desktop app's New Paper window asks of `scriptorium new`: what can be
asked for (--describe), the files a set of answers would make (--tree), and a Python
other than the .venv uv builds (--python). Needs Copier; no network, no uv sync."""

from __future__ import annotations

import json
import tomllib
from pathlib import Path

import pytest

from standins import ENV_PYTHON
from scriptorium import config, scaffold

BUNDLED = config.PACKAGE_DATA


@pytest.fixture
def somewhere(tmp_path, monkeypatch) -> Path:
    """A folder that is no git repository, with a git identity of the test's own."""
    home = tmp_path / "home"
    home.mkdir()
    (home / "gitconfig").write_text("[user]\n\tname = Ada Author\n\temail = ada@example.org\n")
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(home / "gitconfig"))
    monkeypatch.setenv("GIT_CONFIG_NOSYSTEM", "1")
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("SCRIPTORIUM_CONDA", str(tmp_path / "no-conda"))
    # no journal that whoever is at this computer has added is offered as a template
    monkeypatch.setenv("SCRIPTORIUM_CONFIG_DIR", str(home / "config"))
    monkeypatch.delenv("SCRIPTORIUM_TEMPLATE", raising=False)
    work = tmp_path / "work"
    work.mkdir()
    monkeypatch.chdir(work)
    return work


def new(*args: str) -> int:
    return scaffold.main(["new", *args, "--template", str(BUNDLED)])


def test_describe_says_what_a_new_paper_can_be_asked(somewhere, capsys):
    assert new("--describe") == 0
    out = json.loads(capsys.readouterr().out)
    by_id = {t["id"]: t for t in out["templates"]}
    assert out["templates"][0]["id"] == "generic" and {"rsc", "acs"} <= set(by_id)
    assert by_id["rsc"]["name"] == "Royal Society of Chemistry"
    # a default that is worked out from other answers (the running head, the slug) is not a default to show
    assert out["defaults"]["include_si"] is True and out["defaults"]["python_version"] == "3.13"
    assert "slug" not in out["defaults"] and "short_title" not in out["defaults"] and "csl" not in out["defaults"]
    assert out["identity"] == {"author_name": "Ada Author", "author_email": "ada@example.org"}
    assert out["layout_keys"] == ["journal", "include_si", "use_lfs"]
    assert set(out["tools"]) == {"uv", "git", "git_lfs"}
    assert out["help"]["author_orcid"].startswith("Your ORCID")
    assert list(somewhere.iterdir()) == []


def test_tree_lists_the_files_and_writes_nothing(somewhere, capsys):
    assert new("my-paper", "--tree") == 0
    files = json.loads(capsys.readouterr().out)   # the JSON and nothing else
    assert {"manuscript.qmd", "SI.qmd", "sections/_introduction.qmd", "sections/_results.qmd", "code/figlib.py",
            "data/processed/summary.csv", "scriptorium.toml", "pyproject.toml", ".gitattributes", "_quarto.yml"} <= set(files)
    assert files == sorted(files) and not any(f.endswith(".jinja") for f in files)
    assert not (somewhere / "my-paper").exists()

    # the layout follows the answers it depends on
    assert new("my-paper", "--tree", "-d", "include_si=false", "-d", "use_lfs=false", "-d", "journal=rsc") == 0
    lean = json.loads(capsys.readouterr().out)
    assert "SI.qmd" not in lean and ".gitattributes" not in lean and "royal-society-of-chemistry.csl" in lean
    assert set(files) - set(lean) == {"SI.qmd", "sections/si/_si-methods.qmd", "tex/si.tex", ".gitattributes"}
    assert not (somewhere / "my-paper").exists()


def test_a_conda_environment_is_written_down_and_uv_left_alone(somewhere, capsys):
    assert new("conda-paper", "--defaults", "--no-git", "-q", "--python", "conda:paper-env") == 0
    out = capsys.readouterr().out
    assert 'python = "conda:paper-env" in scriptorium.toml' in out and "skipped `uv sync`" in out
    text = (somewhere / "conda-paper" / "scriptorium.toml").read_text()
    assert tomllib.loads(text)["python"] == "conda:paper-env"
    assert scaffold.UV_COMMENT not in text and "`scriptorium env use` names another" in text
    assert not (somewhere / "conda-paper" / ".venv").exists()
    assert config.load(somewhere / "conda-paper")["python_setting"] == "conda:paper-env"


def test_python_can_be_left_for_later(somewhere, capsys):
    assert new("later-paper", "--defaults", "--no-git", "-q", "--python", "") == 0
    assert "chosen automatically until you name one" in capsys.readouterr().out
    cfg = config.load(somewhere / "later-paper")
    assert "python" not in tomllib.loads((somewhere / "later-paper" / "scriptorium.toml").read_text())
    # with nothing named, the paper's own .venv is the choice once uv has built it
    assert (cfg["python_source"], cfg["python"]) == ("auto", str(somewhere.resolve() / "later-paper" / ".venv" / ENV_PYTHON))


def test_without_python_the_template_stands(somewhere, capsys):
    assert new("uv-paper", "--defaults", "--no-git", "--no-sync", "-q") == 0
    text = (somewhere / "uv-paper" / "scriptorium.toml").read_text()
    assert tomllib.loads(text)["python"] == "uv" and scaffold.UV_COMMENT in text
    assert new("uv-paper-2", "--defaults", "--no-git", "--no-sync", "-q", "--python", "uv") == 0
    assert (somewhere / "uv-paper-2" / "scriptorium.toml").read_text() == text.replace("uv-paper", "uv-paper-2")


def test_new_needs_a_folder_and_refuses_one_with_things_in_it(somewhere, capsys):
    assert new("--defaults") == 2
    assert "give the folder" in capsys.readouterr().err
    (somewhere / "taken").mkdir()
    (somewhere / "taken" / "notes.txt").write_text("mine\n")
    assert new("taken", "--defaults", "--no-git", "--no-sync") == 1
    assert "exists and is not empty" in capsys.readouterr().out
    assert [p.name for p in (somewhere / "taken").iterdir()] == ["notes.txt"]


def test_a_folder_holding_only_the_finders_ds_store_counts_as_empty(somewhere, capsys):
    """The Finder writes .DS_Store into a folder it has shown. The app's check passes such a
    folder, and so does `new`; the paper's .gitignore keeps the file out of its commits."""
    (somewhere / "from-finder").mkdir()
    (somewhere / "from-finder" / ".DS_Store").write_bytes(b"\x00\x00\x00\x01Bud1")
    assert new("from-finder", "--defaults", "--no-git", "--no-sync", "-q") == 0
    assert "not empty" not in capsys.readouterr().out
    assert (somewhere / "from-finder" / "manuscript.qmd").is_file()
    assert ".DS_Store" in (somewhere / "from-finder" / ".gitignore").read_text().splitlines()


def test_a_paper_can_be_made_for_a_journal_of_the_authors_own(somewhere, tmp_path, monkeypatch, capsys):
    """The template knows the journals that ship. One the author added is offered too:
    the paper is made for its publisher, then made the journal's before anything is committed."""
    from scriptorium import journals
    monkeypatch.setenv("SCRIPTORIUM_CONFIG_DIR", str(tmp_path / "config"))
    key = journals.add(rsc="Chemical Science")["key"]
    capsys.readouterr()

    assert new("--describe") == 0
    mine = [t for t in json.loads(capsys.readouterr().out)["templates"] if t.get("origin") == "personal"]
    assert [(t["id"], t["name"], t["family"]) for t in mine] == [(key, "Chemical Science", "rsc")]

    assert new("mine", "--tree", "-d", f"journal={key}") == 0
    assert "royal-society-of-chemistry.csl" in json.loads(capsys.readouterr().out)   # its publisher's layout
    assert new("mine", "--defaults", "--no-git", "--no-sync", "-q", "-d", f"journal={key}") == 0
    assert f'journal = "{key}" in scriptorium.toml, one of your own journals' in capsys.readouterr().out
    assert tomllib.loads((somewhere / "mine" / "scriptorium.toml").read_text())["journal"] == key
    assert config.load(somewhere / "mine")["journal"] == key
    # a name that is no journal at all is still refused by the template
    with pytest.raises(Exception):
        new("nothing", "--defaults", "--no-git", "--no-sync", "-q", "-d", "journal=no-such-journal")


def test_report_collects_all_setup_failures(somewhere, monkeypatch, capsys):
    import subprocess

    import sys
    popen = subprocess.Popen

    def failing(cmd, **kwargs):
        if cmd[:2] in (("uv", "sync"), ("git", "commit"), ("git", "lfs")):
            cmd = [sys.executable, "-c", "raise SystemExit('injected error')"]
        return popen(cmd, **kwargs)

    monkeypatch.setattr(subprocess, "Popen", failing)
    assert new("created", "--defaults", "-q", "--report-json") == 0
    report = json.loads(capsys.readouterr().out.splitlines()[-1])
    assert report["path"] == str((somewhere / "created").resolve())
    assert (somewhere / "created/manuscript.qmd").exists()
    assert [p["step"] for p in report["problems"]] == ["uv-sync", "git-lfs", "git-commit"]
    assert all("injected error" in p["message"] for p in report["problems"])


def test_new_sets_repo_local_identity_from_answers(somewhere, monkeypatch, capsys):
    import subprocess

    monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(somewhere / "absent"))
    for key in ("GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"):
        monkeypatch.delenv(key, raising=False)
    assert new("created", "--defaults", "--no-sync", "-q", "--report-json", "-d", "use_lfs=false",
               "-d", "author_name=Ada Author", "-d", "author_email=ada@example.org") == 0
    assert json.loads(capsys.readouterr().out.splitlines()[-1])["problems"] == []
    def git(*args):
        return subprocess.check_output(["git", *args], cwd=somewhere / "created", text=True).strip()
    assert git("config", "--local", "user.name") == "Ada Author"
    assert git("config", "--local", "user.email") == "ada@example.org"
    assert git("log", "-1", "--format=%an <%ae>") == "Ada Author <ada@example.org>"

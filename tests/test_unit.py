"""Fast tests that need no Quarto, LaTeX or git."""

from __future__ import annotations

import os
from pathlib import Path

import pytest

from scriptorium import cli, config, project


@pytest.fixture
def paper(tmp_path: Path, monkeypatch) -> Path:
    (tmp_path / "sections").mkdir()
    (tmp_path / "manuscript.qmd").write_text(
        "---\ntitle: T\n---\n\n{{< include sections/_a.qmd >}}\n\n{{< include sections/_b.qmd >}}\n")
    (tmp_path / "sections" / "_a.qmd").write_text("# A\n\n{{< include _nested.qmd >}}\n")
    (tmp_path / "sections" / "_nested.qmd").write_text("Nested.\n")
    (tmp_path / "sections" / "_b.qmd").write_text("# B\n\n{{< include _a.qmd >}}\n")  # repeat: listed once
    (tmp_path / "SI.qmd").write_text("# SI\n")
    (tmp_path / "_quarto.yml").write_text("project:\n  output-dir: _output\n")
    monkeypatch.chdir(tmp_path)
    return tmp_path


def test_hoist_moves_parent_options_in_front():
    front, rest = cli.hoist(["AR1", "--reviews-dir", "r", "--base", "x", "--root=m.qmd"], cli.REVIEW_GLOBALS)
    assert front == ["--reviews-dir", "r", "--root=m.qmd"]
    assert rest == ["AR1", "--base", "x"]


def test_hoist_leaves_a_dangling_option_for_argparse_to_report():
    assert cli.hoist(["list", "--reviews-dir"], cli.LEDGER_GLOBALS) == ([], ["list", "--reviews-dir"])


def test_unknown_command_exits_2(capsys):
    assert cli.main(["nonsense"]) == 2
    assert "unknown command" in capsys.readouterr().err


def test_source_files_in_document_order_then_other_documents(paper):
    got = [p.as_posix() for p in project.source_files()]
    assert got == ["manuscript.qmd", "sections/_a.qmd", "sections/_nested.qmd", "sections/_b.qmd", "SI.qmd"]


def test_main_document_is_absolute_and_excludes_the_si(paper):
    files = project.main_document(Path("manuscript.qmd"))
    assert all(p.is_absolute() for p in files)
    assert [p.name for p in files] == ["manuscript.qmd", "_a.qmd", "_nested.qmd", "_b.qmd"]
    assert [p.name for p in project.included(Path("manuscript.qmd"))] == ["_a.qmd", "_nested.qmd", "_b.qmd"]


def test_output_dir(paper):
    assert project.output_dir(paper) == paper / "_output"
    (paper / "_quarto.yml").write_text("project:\n  type: default\n")
    assert project.output_dir(paper) == paper


def test_new_config_and_working_folder(paper):
    (paper / "scriptorium.toml").write_text('journal = "rsc"\n[figures]\ndata_dirs = ["data"]\n')
    cfg = config.load()
    assert cfg["work_dir"] == ".scriptorium"
    assert cfg["figures"]["data_dirs"] == ["data"] and cfg["figures"]["dir"] == "figures"
    assert cfg["journal_profile"]["figure"]["dpi"] == 600


def test_legacy_manuscript_kit_config_keeps_its_working_folder(paper):
    (paper / "manuscript-kit.toml").write_text('reviews_dir = "rev"\n')
    cfg = config.load()
    assert cfg["work_dir"] == ".manuscript-kit" and cfg["reviews_dir"] == "rev"
    (paper / "scriptorium.toml").write_text("")
    assert config.load()["work_dir"] == ".scriptorium"


def test_find_repo_walks_up_from_a_section(paper):
    (paper / "scriptorium.toml").write_text("")
    os.chdir(paper / "sections")
    assert config.find_repo() == paper


def test_profiles_ship_with_the_package():
    names = sorted(p.stem for p in config.PROFILES.glob("*.toml"))
    assert names == ["acs", "bmc", "generic", "rsc", "springer"]
    assert (config.PACKAGE_DATA / "figlib.py").exists()

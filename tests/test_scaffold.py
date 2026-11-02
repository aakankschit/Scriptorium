"""The paper template: what `scriptorium new` writes, and how `scriptorium update`
merges later template changes. Needs git and Copier; no Quarto, LaTeX or network
(--no-sync skips building the paper's environment)."""

from __future__ import annotations

import re
import shutil
import subprocess
import tomllib
from pathlib import Path

import pytest
import yaml

from scriptorium import config, doctor, project, scaffold

REPO = Path(__file__).resolve().parents[1]
BUNDLED = config.PACKAGE_DATA
needs_git = pytest.mark.skipif(not shutil.which("git"), reason="needs git")


@pytest.fixture
def git_identity(monkeypatch):
    for k, v in (("GIT_AUTHOR_NAME", "Test Author"), ("GIT_AUTHOR_EMAIL", "t@example.org"),
                 ("GIT_COMMITTER_NAME", "Test Author"), ("GIT_COMMITTER_EMAIL", "t@example.org")):
        monkeypatch.setenv(k, v)
    monkeypatch.delenv("SCRIPTORIUM_TEMPLATE", raising=False)


def new(dst: Path, *args: str, template: str | Path = BUNDLED, git: bool = False) -> int:
    argv = ["new", str(dst), "--defaults", "--no-sync", "-q", "--template", str(template), *args]
    return scaffold.main(argv + ([] if git else ["--no-git"]))


def text_files(root: Path):
    for p in sorted(root.rglob("*")):
        if p.is_file() and ".git" not in p.parts:
            try:
                yield p, p.read_text()
            except UnicodeDecodeError:
                continue


@pytest.mark.parametrize("journal,include_si,use_lfs", [
    ("generic", True, True), ("rsc", False, True), ("acs", True, False)])
def test_template_renders_a_complete_paper(tmp_path, monkeypatch, journal, include_si, use_lfs):
    dst = tmp_path / "My Paper"
    assert new(dst, "-d", f"journal={journal}", "-d", f"include_si={include_si}", "-d", f"use_lfs={use_lfs}",
               "-d", "title=Adaptive selection: a test", "-d", "author_name=José Q. Author",
               "-d", "affiliation=Dept, Univ") == 0

    for p, text in text_files(dst):
        assert "[[ " not in text and "[%" not in text, f"template tag left in {p.relative_to(dst)}"
    root = dst / "manuscript.qmd"
    assert "{{< include sections/_results.qmd >}}" in root.read_text()
    includes = project.main_document(root)
    assert all(p.exists() for p in includes) and len(includes) == 7

    toml = tomllib.loads((dst / "scriptorium.toml").read_text())
    assert toml["journal"] == journal
    assert toml["journal_profile"] == config.profile(journal), "profile copied in whole"
    assert toml["figures"]["data_dirs"] == ["data/processed"]
    monkeypatch.chdir(dst)
    assert config.load()["python"] == str(dst / ".venv" / "bin" / "python")

    csl = config.profile(journal).get("csl")
    quarto = yaml.safe_load((dst / "_quarto.yml").read_text())
    assert quarto.get("csl") == csl
    assert sorted(p.name for p in dst.glob("*.csl")) == ([csl] if csl else [])
    if csl:
        assert (dst / csl).read_bytes() == (BUNDLED / "csl" / csl).read_bytes()
    assert quarto["metadata-files"] == ["_authors.yml"] and quarto["execute"]["cache"] is True

    assert (dst / "code" / "figlib.py").read_bytes() == (BUNDLED / "figlib.py").read_bytes()
    assert (dst / ".gitattributes").exists() == use_lfs
    for p in ("SI.qmd", "tex/si.tex", "sections/si/_si-methods.qmd"):
        assert (dst / p).exists() == include_si, p

    authors = yaml.safe_load((dst / "_authors.yml").read_text())
    assert authors["author"][0]["name"] == "José Q. Author"
    assert [a.get("attributes", {}).get("corresponding") for a in authors["author"]] == [True]
    assert tomllib.loads((dst / "pyproject.toml").read_text())["project"]["name"] == "my-paper"
    answers = yaml.safe_load((dst / ".copier-answers.yml").read_text())
    assert answers["journal"] == journal and answers["slug"] == "my-paper"
    assert (dst / "CLAUDE.md").read_text().startswith("@AGENTS.md")

    rep = doctor.Report()
    doctor.check_quarto(dst, rep)
    doctor.check_cells(dst, root, rep)
    assert rep.problems == []


def test_a_second_author_becomes_corresponding(tmp_path):
    dst = tmp_path / "p"
    assert new(dst, "-d", "pi_name=Pat Senior", "-d", "pi_email=pat@example.org") == 0
    authors = yaml.safe_load((dst / "_authors.yml").read_text())["author"]
    assert [a["name"] for a in authors][1] == "Pat Senior"
    assert [bool(a.get("attributes", {}).get("corresponding")) for a in authors] == [False, True]


def test_new_refuses_a_folder_with_files(tmp_path, capsys):
    (tmp_path / "x.txt").write_text("hi")
    assert new(tmp_path) == 1
    assert "not empty" in capsys.readouterr().out


def test_both_copier_entry_points_share_one_template():
    root = (REPO / "copier.yml").read_text()
    bundled = (BUNDLED / "copier.yml").read_text()
    assert "!include src/scriptorium/data/questions.yml" in root and "!include questions.yml" in bundled
    sub = re.search(r"^_subdirectory:\s*(\S+)", root, re.M).group(1)
    assert (REPO / sub).resolve() == (BUNDLED / "template").resolve()
    prefix = re.search(r"default:\s*(\S+)", root.split("data_prefix:")[1]).group(1)
    assert (REPO / prefix).resolve() == BUNDLED.resolve()


def make_template_repo(tmp_path: Path) -> Path:
    """A git repository laid out like Scriptorium's, holding the current template."""
    tpl = tmp_path / "tpl"
    shutil.copytree(BUNDLED, tpl / "src" / "scriptorium" / "data",
                    ignore=shutil.ignore_patterns("__pycache__", ".DS_Store"))
    shutil.copy(REPO / "copier.yml", tpl / "copier.yml")
    for cmd in (["init", "-q", "-b", "main"], ["add", "-A"], ["commit", "-q", "-m", "v1"]):
        subprocess.run(["git", *cmd], cwd=tpl, check=True, capture_output=True)
    return tpl


def git(cwd: Path, *args: str) -> str:
    return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True).stdout.strip()


@needs_git
def test_update_merges_template_changes_and_keeps_yours(tmp_path, monkeypatch, git_identity):
    tpl = make_template_repo(tmp_path)
    paper = tmp_path / "paper"
    assert new(paper, template=tpl, git=True) == 0
    answers = yaml.safe_load((paper / ".copier-answers.yml").read_text())
    assert answers["_commit"] == git(tpl, "describe", "--tags", "--always")
    assert git(paper, "status", "--porcelain") == "", "new commits everything it writes"
    assert doctor.secret_findings(paper) == [] and doctor.large_files(paper, 1) == []

    # Your edits: prose, and a note at the end of AGENTS.md.
    intro = paper / "sections" / "_introduction.qmd"
    intro.write_text(intro.read_text() + "My first real sentence.\n")
    agents = paper / "AGENTS.md"
    agents.write_text(agents.read_text() + "\n## Paper notes\n\nUse SI units.\n")
    git(paper, "commit", "-qam", "my edits")

    # Template changes: AGENTS.md near the top, a new file, and prose (never merged).
    t = tpl / "src" / "scriptorium" / "data" / "template"
    a = t / "AGENTS.md.jinja"
    a.write_text(a.read_text().replace("## Layout", "A line added in template v2.\n\n## Layout", 1))
    (t / "NEW.md").write_text("new in v2\n")
    ti = t / "sections" / "_introduction.qmd"
    ti.write_text(ti.read_text() + "Template prose that must not land.\n")
    git(tpl, "add", "-A")
    git(tpl, "commit", "-qm", "v2")

    monkeypatch.chdir(paper)
    assert scaffold.main(["update", "--defaults", "-q"]) == 0
    text = agents.read_text()
    assert "A line added in template v2." in text and "Use SI units." in text
    assert (paper / "NEW.md").read_text() == "new in v2\n"
    assert "My first real sentence." in intro.read_text()
    assert "Template prose" not in intro.read_text()
    answers = yaml.safe_load((paper / ".copier-answers.yml").read_text())
    assert answers["_commit"] == git(tpl, "describe", "--tags", "--always")


@needs_git
def test_uncommitted_template_changes_are_left_out(tmp_path, git_identity, capsys):
    tpl = make_template_repo(tmp_path)
    readme = tpl / "src" / "scriptorium" / "data" / "template" / "README.md.jinja"
    readme.write_text(readme.read_text() + "Uncommitted line.\n")
    paper = tmp_path / "paper"
    assert new(paper, template=tpl) == 0
    assert "uncommitted template changes" in capsys.readouterr().out
    assert "Uncommitted line." not in (paper / "README.md").read_text()
    answers = yaml.safe_load((paper / ".copier-answers.yml").read_text())
    assert answers["_commit"] == git(tpl, "describe", "--tags", "--always"), "a commit the template really has"


@needs_git
def test_update_explains_a_paper_made_from_the_bundled_copy(tmp_path, monkeypatch, git_identity, capsys):
    paper = tmp_path / "paper"
    assert new(paper, git=True) == 0
    monkeypatch.chdir(paper)
    assert scaffold.main(["update", "--defaults"]) == 1
    assert "not a git repository" in capsys.readouterr().out


def test_parse_data_reads_booleans():
    assert scaffold.parse_data(["a=yes", "b=False", "c=x=y"]) == {"a": True, "b": False, "c": "x=y"}
    with pytest.raises(SystemExit):
        scaffold.parse_data(["novalue"])

"""The paper template: what `scriptorium new` writes, and how `scriptorium update`
merges later template changes. Needs git and Copier; no Quarto, LaTeX or network
(--no-sync skips building the paper's environment)."""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import tomllib
from pathlib import Path

import pytest
import yaml

from scriptorium import config, doctor, project, scaffold
from standins import ENV_PYTHON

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
                yield p, p.read_text(encoding="utf-8")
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
    assert toml["python"] == "uv"
    assert toml["journal_profile"] == {k: v for k, v in config.profile(journal).items() if k != "guidelines"}, \
        "the profile's sizes copied in whole"
    assert "guidelines" not in toml, "what a publisher asks of a submission is read from Scriptorium's profile"
    assert toml["figures"]["data_dirs"] == ["data/processed"]
    monkeypatch.chdir(dst)
    assert config.load()["python"] == str(dst.resolve() / ".venv" / ENV_PYTHON)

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

    authors = yaml.safe_load((dst / "_authors.yml").read_text(encoding="utf-8"))
    assert authors["author"][0]["name"] == "José Q. Author"
    assert [a.get("attributes", {}).get("corresponding") for a in authors["author"]] == [True]
    assert tomllib.loads((dst / "pyproject.toml").read_text())["project"]["name"] == "my-paper"
    answers = yaml.safe_load((dst / ".copier-answers.yml").read_text(encoding="utf-8"))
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
def test_uncommitted_template_changes_are_in_a_new_paper(tmp_path, monkeypatch, git_identity, capsys):
    """Someone trying a template change before committing it gets the paper it makes:
    here a journal the committed template does not know yet."""
    tpl = make_template_repo(tmp_path)
    data = tpl / "src" / "scriptorium" / "data"
    readme = data / "template" / "README.md.jinja"
    readme.write_text(readme.read_text() + "Uncommitted line.\n")
    questions = data / "questions.yml"
    questions.write_text(questions.read_text().replace(
        "    American Chemical Society: acs\n", "    American Chemical Society: acs\n    Journal of Tests: jtest\n", 1))
    shutil.copy(data / "profiles" / "generic.toml", data / "profiles" / "jtest.toml")
    head = git(tpl, "describe", "--tags", "--always")

    # what the New Paper window is told, and the tree, follow the working files too
    assert scaffold.main(["new", "--describe", "--template", str(tpl)]) == 0
    assert "jtest" in [t["id"] for t in json.loads(capsys.readouterr().out)["templates"]]
    paper = tmp_path / "paper"
    assert new(paper, "-d", "journal=jtest", template=tpl, git=True) == 0
    out = capsys.readouterr().out
    assert "has changes that are not committed yet, and this paper was made with them" in out
    assert "Uncommitted line." in (paper / "README.md").read_text()
    assert tomllib.loads((paper / "scriptorium.toml").read_text())["journal"] == "jtest"
    answers = yaml.safe_load((paper / ".copier-answers.yml").read_text())
    assert answers["_commit"] == head, "the commit the changes sit on: one the template really has"
    assert git(tpl, "log", "--oneline").count("\n") == 0 and git(tpl, "stash", "list") == "", "the checkout is as it was"
    assert "Uncommitted line." in readme.read_text()

    assert "set `_commit` in .copier-answers.yml to the commit they go in as" in out

    # The changes are committed, and the template moves on. The paper's journal is one the commit it is
    # recorded at does not have, so update says what to do, and after that one line it merges.
    git(tpl, "add", "-A")
    git(tpl, "commit", "-qm", "a journal, and a line in the README")
    went_in_as = git(tpl, "describe", "--tags", "--always")
    agents = data / "template" / "AGENTS.md.jinja"
    agents.write_text(agents.read_text().replace("## Layout", "A line added later.\n\n## Layout", 1))
    git(tpl, "commit", "-qam", "later")
    monkeypatch.chdir(paper)
    assert scaffold.main(["update", "--defaults", "-q"]) == 1
    told = capsys.readouterr().out
    assert "Invalid choice for 'journal'" in told and "set `_commit` in .copier-answers.yml to the commit those changes went in as" in told
    scaffold.record_commit(paper / ".copier-answers.yml", went_in_as)
    git(paper, "commit", "-qam", "the template commit this paper was made from")
    assert scaffold.main(["update", "--defaults", "-q"]) == 0, capsys.readouterr().out
    assert "A line added later." in (paper / "AGENTS.md").read_text()
    assert (paper / "README.md").read_text().count("Uncommitted line.") == 1
    assert "<<<<<<<" not in (paper / "README.md").read_text() + (paper / "AGENTS.md").read_text()


@needs_git
def test_a_paper_from_uncommitted_changes_that_needs_nothing_of_them_updates_as_it_is(tmp_path, monkeypatch, git_identity, capsys):
    tpl = make_template_repo(tmp_path)
    readme = tpl / "src" / "scriptorium" / "data" / "template" / "README.md.jinja"
    readme.write_text(readme.read_text() + "Uncommitted line.\n")
    paper = tmp_path / "paper"
    assert new(paper, template=tpl, git=True) == 0
    git(tpl, "commit", "-qam", "a line in the README")
    agents = tpl / "src" / "scriptorium" / "data" / "template" / "AGENTS.md.jinja"
    agents.write_text(agents.read_text().replace("## Layout", "A line added later.\n\n## Layout", 1))
    git(tpl, "commit", "-qam", "later")
    monkeypatch.chdir(paper)
    assert scaffold.main(["update", "--defaults", "-q"]) == 0, capsys.readouterr().out
    assert "A line added later." in (paper / "AGENTS.md").read_text()
    assert (paper / "README.md").read_text().count("Uncommitted line.") == 1


@needs_git
def test_a_clean_template_checkout_is_pinned_to_its_commit(tmp_path, git_identity, capsys):
    tpl = make_template_repo(tmp_path)
    paper = tmp_path / "paper"
    assert new(paper, template=tpl) == 0
    assert "not committed yet" not in capsys.readouterr().out
    answers = yaml.safe_load((paper / ".copier-answers.yml").read_text())
    assert answers["_commit"] == git(tpl, "describe", "--tags", "--always")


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


@needs_git
def test_record_commit_keeps_numeric_shas_as_strings(tmp_path, monkeypatch, git_identity):
    answers_file = tmp_path / "answers.yml"
    for sha in ("6495072", "0123456", "1234e56", "abc1234"):
        answers_file.write_text("_commit: oldref\n_src_path: /tmp/tpl\n")
        scaffold.record_commit(answers_file, sha)
        loaded = yaml.safe_load(answers_file.read_text())
        assert loaded["_commit"] == sha
        assert isinstance(loaded["_commit"], str)

    tpl = make_template_repo(tmp_path)
    readme = tpl / "src" / "scriptorium" / "data" / "template" / "README.md.jinja"
    readme.write_text(readme.read_text() + "Uncommitted line.\n")
    paper = tmp_path / "paper"
    monkeypatch.setattr(scaffold, "new_ref", lambda src, ref: ("HEAD", "6495072"))
    assert new(paper, template=tpl, git=True) == 0
    answers = yaml.safe_load((paper / ".copier-answers.yml").read_text())
    assert answers["_commit"] == "6495072"
    assert isinstance(answers["_commit"], str)


@needs_git
@pytest.mark.parametrize("autocrlf", ["true", "false"])
def test_template_update_rpc_previews_dirty_paper_and_saves_version(tmp_path, monkeypatch, git_identity, autocrlf):
    from scriptorium import server

    monkeypatch.setenv("GIT_CONFIG_COUNT", "1")
    monkeypatch.setenv("GIT_CONFIG_KEY_0", "core.autocrlf")
    monkeypatch.setenv("GIT_CONFIG_VALUE_0", autocrlf)
    tpl = make_template_repo(tmp_path)
    paper = tmp_path / "paper"
    assert new(paper, template=tpl, git=True) == 0
    agents = paper / "AGENTS.md"
    agents.write_text(agents.read_text().replace("## Layout", "## My layout"))
    modified = agents.read_bytes()
    t = tpl / "src/scriptorium/data/template"
    upstream = t / "AGENTS.md.jinja"
    upstream.write_text(upstream.read_text().replace("## Layout", "## Template layout"))
    (t / "NEW.md").write_text("Added by template\n")
    git(tpl, "add", "-A")
    git(tpl, "commit", "-qm", "v2")
    monkeypatch.chdir(paper)
    plan = server.template_preview({"original": True})
    assert "NEW.md" in plan["files"] and "AGENTS.md" in plan["conflicts"]
    assert agents.read_bytes() == modified and not (paper / "NEW.md").exists()
    (paper / "my-notes.md").write_text("A new edit\n")
    with pytest.raises(SystemExit, match="changed since"):
        server.template_apply(plan)
    edited = "An unsaved note from the editor.\n"
    params = {"original": True, "buffers": {"my-notes.md": edited}}
    plan = server.template_preview(params)
    assert (paper / "my-notes.md").read_text() == "A new edit\n"
    with pytest.raises(SystemExit, match="changed since"):
        server.template_apply(plan)  # the previewed buffer has not been saved yet
    plan = server.template_preview(params)
    (paper / "my-notes.md").write_text(edited, newline="\r\n")
    result = server.template_apply(plan)
    with pytest.raises(SystemExit, match="Preview the template update"):
        server.template_apply(plan)
    assert "AGENTS.md" in result["conflicts"] and (paper / "NEW.md").is_file()
    assert git(paper, "show", "HEAD:my-notes.md") == edited.strip()
    assert git(paper, "show", "HEAD:AGENTS.md") == modified.decode().replace("\r\n", "\n").strip()


@pytest.mark.parametrize("legacy", [None, "wheel", "missing"])
def test_shipped_template_update(tmp_path, monkeypatch, git_identity, legacy):
    from scriptorium import server

    paper = tmp_path / "paper"
    assert scaffold.main(["new", str(paper), "--defaults", "--no-sync", "--vcs-ref", "v0.2.0"]) == 0
    record = paper / scaffold.ANSWERS
    assert scaffold.read_answers(paper)["_src_path"] == scaffold.SHIPPED_SOURCE
    if legacy == "missing":
        record.unlink()
    elif legacy:
        record.write_text(record.read_text().replace(scaffold.SHIPPED_SOURCE, "/old/site-packages/scriptorium/data"))
    settings = paper / "scriptorium.toml"
    settings.write_text(settings.read_text() + "\n# My paper setting\n")
    lib = paper / "code/figlib.py"
    lib.write_text(lib.read_text().replace("_CFG_PATH.read_text()", "_CFG_PATH.read_text(errors='replace')"))
    monkeypatch.chdir(paper)
    if legacy:
        choice = server.template_preview({})
        assert choice["suggested"] == (None if legacy == "missing" else "v0.2.0")
    plan = server.template_preview({"starting_version": "v0.2.0"} if legacy else {})
    assert "code/figlib.py" in plan["conflicts"]
    assert 'python = "uv"' not in settings.read_text()
    result = server.template_apply(plan)
    assert "code/figlib.py" in result["conflicts"]
    assert 'python = "uv"' in settings.read_text() and "# My paper setting" in settings.read_text()
    assert scaffold.read_answers(paper)["_commit"] == "v" + scaffold.__version__
    assert scaffold.read_answers(paper)["_src_path"] == scaffold.SHIPPED_SOURCE

"""Doctor's setup and repository checks. The LFS storage check needs git-lfs."""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest

from scriptorium import cli, config, doctor

pytestmark = pytest.mark.skipif(not shutil.which("git"), reason="needs git")
LFS_RULES = "figures/**/*.png filter=lfs diff=lfs merge=lfs -text\ndata/**/*.parquet filter=lfs diff=lfs merge=lfs -text\n"
FAKE_KEY = "zk_live_" + "4f9a2b7c1d3e5f60"


def git(repo: Path, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["git", *args], cwd=repo, check=True, capture_output=True, text=True)


@pytest.fixture
def repo(tmp_path, monkeypatch) -> Path:
    for k, v in (("GIT_AUTHOR_NAME", "T"), ("GIT_AUTHOR_EMAIL", "t@example.org"),
                 ("GIT_COMMITTER_NAME", "T"), ("GIT_COMMITTER_EMAIL", "t@example.org")):
        monkeypatch.setenv(k, v)
    git(tmp_path, "init", "-q")
    (tmp_path / ".gitignore").write_text(".env\n")
    (tmp_path / "README.md").write_text("paper\n")
    git(tmp_path, "add", "-A")
    git(tmp_path, "commit", "-qm", "init")
    return tmp_path


def test_a_key_in_an_unignored_tool_config_is_caught_without_printing_it(repo):
    (repo / ".codex").mkdir()
    (repo / ".codex" / "config.toml").write_text(f'[mcp.zotero]\napi_key = "{FAKE_KEY}"\n')
    found = doctor.secret_findings(repo)
    assert any(f.startswith(".codex/ is not in .gitignore") for f in found)
    assert any(f.startswith(".codex/config.toml:2 looks like a credential") for f in found)
    assert not any(FAKE_KEY in f for f in found)
    (repo / ".gitignore").write_text(".env\n.codex/\n")
    assert doctor.secret_findings(repo) == []


def test_a_committed_env_file_is_reported_as_committed(repo):
    (repo / ".env").write_text(f"TOKEN={FAKE_KEY}\n")
    git(repo, "add", "-f", ".env")
    git(repo, "commit", "-qm", "oops")
    found = doctor.secret_findings(repo)
    assert any(f.startswith(".env is committed") and "rotate" in f for f in found)


def test_prefixed_key_names_are_caught(repo):
    (repo / "settings.json").write_text('{\n  "env": {"ZOTERO_API_KEY": "%s"}\n}\n' % FAKE_KEY)
    (repo / "ci.yml").write_text(f"GITHUB_TOKEN: {FAKE_KEY}\n")
    found = doctor.secret_findings(repo)
    assert any(f.startswith("settings.json:2 looks like a credential (ZOTERO_API_KEY") for f in found)
    assert any(f.startswith("ci.yml:1 looks like a credential (GITHUB_TOKEN") for f in found)


def test_ordinary_config_values_are_not_mistaken_for_secrets(repo):
    (repo / "scriptorium.toml").write_text('journal = "rsc"\npython = ".venv/bin/python"\n'
                                           'token_budget = 12\nsecret_santa_count = "abcdefghijklmnopqrs"\n')
    assert doctor.secret_findings(repo) == []


def test_large_files_outside_lfs_rules_are_flagged(repo):
    (repo / ".gitattributes").write_text(LFS_RULES)
    (repo / "data").mkdir()
    with open(repo / "data" / "big.csv", "wb") as f:
        f.truncate(2_100_000)
    with open(repo / "data" / "big.parquet", "wb") as f:
        f.truncate(2_100_000)
    (repo / "data" / "small.csv").write_text("a,b\n1,2\n")
    got = doctor.large_files(repo, limit_mb=1)
    assert [p for p, _ in got] == ["data/big.csv"]
    (repo / ".gitignore").write_text(".env\ndata/big.csv\n")
    assert doctor.large_files(repo, limit_mb=1) == []


@pytest.mark.skipif(subprocess.run(["git", "lfs", "version"], capture_output=True).returncode != 0,
                    reason="needs git-lfs")
def test_files_committed_before_their_lfs_rule_are_found(repo, capsys):
    git(repo, "lfs", "install", "--local")
    (repo / "figures").mkdir()
    (repo / "figures" / "old.png").write_bytes(b"\x89PNG old")
    git(repo, "add", "-A")
    git(repo, "commit", "-qm", "png before LFS")
    (repo / ".gitattributes").write_text(LFS_RULES)
    (repo / "figures" / "new.png").write_bytes(b"\x89PNG new")
    # Only the new files: old.png, untouched since its commit, stays a plain blob
    # (as in a repository that adopts LFS later).
    git(repo, "add", ".gitattributes", "figures/new.png")
    git(repo, "commit", "-qm", "LFS rules, then a png")
    rep = doctor.Report()
    doctor.check_lfs(repo, rep)
    assert len(rep.problems) == 1 and "1 file(s) match the LFS rules" in rep.problems[0]
    assert "figures/old.png" in rep.problems[0] and "--renormalize" in rep.problems[0]
    assert doctor.lfs_stored(repo) == {"figures/new.png"}


def test_resolve_python(tmp_path):
    assert config.resolve_python(tmp_path, ".venv/bin/python") == str(tmp_path / ".venv/bin/python")
    outside = tmp_path.parent / "system" / "python3"
    assert config.resolve_python(tmp_path, outside.as_posix()) == str(outside)
    assert config.resolve_python(tmp_path, "python3") == "python3"
    assert config.resolve_python(tmp_path, "~/env/bin/python") == str(Path.home() / "env/bin/python")


@pytest.mark.parametrize("installed", [True, False], ids=["found", "missing"])
def test_paper_render_tools(tmp_path, monkeypatch, installed):
    monkeypatch.setattr(doctor, "sys", SimpleNamespace(platform="darwin"))
    (tmp_path / "scriptorium.toml").write_text('root = "manuscript.qmd"\n')
    (tmp_path / "manuscript.qmd").write_text("A paper.\n")
    cfg = config.load(tmp_path)
    monkeypatch.setattr(doctor.shutil, "which", lambda tool: "/bin/quarto" if installed and tool == "quarto" else None)
    tex = {"PATH": "/tinytex/bin"}
    monkeypatch.setattr(doctor.texdiff, "tex_env", lambda: tex)

    def which(tool, env):
        assert env is tex
        return f"/tinytex/bin/{tool}" if installed else None

    monkeypatch.setattr(doctor.texdiff, "which", which)
    rep = doctor.run_checks(cfg, doctor.Report(quiet=True), python=False)
    findings = [(i["level"], i["text"]) for i in rep.items if i["group"] == "paper"][1:]
    if installed:
        assert findings == [("ok", "quarto found: your own (/bin/quarto)"),
                            ("ok", "lualatex found for PDF rendering: your own (/tinytex/bin/lualatex)"),
                            ("ok", "latexdiff found for scriptorium diff: your own (/tinytex/bin/latexdiff)")]
    else:
        assert [level for level, _ in findings] == ["fix"] * 3
        quarto, lua, diff = (msg for _, msg in findings)
        assert "https://quarto.org/docs/get-started/" in quarto and "`brew install --cask quarto`" in quarto
        assert "`quarto install tinytex --update-path`" in lua and "TeX Live" in lua
        assert "`~/Library/TinyTeX/bin/universal-darwin/tlmgr install latexdiff`" in diff


@pytest.mark.parametrize("missing, help_text, acp_level", [
    ((), "Available commands:\n  acp     Run as a server\n", "ok"),
    (("pdfimages", "claude", "codex", "ollama"), "Available flags:\n  --acp     Enable something\n", "note"),
    (("quarto", "lualatex", "latexdiff", "uv", "git", "git-lfs", "agy"), "", "note"),
])
def test_doctor_system_runs_outside_a_paper(tmp_path, monkeypatch, capsys, missing, help_text, acp_level):
    monkeypatch.chdir(tmp_path)
    (tmp_path / "scriptorium.toml").write_text("invalid TOML, which must not be read")

    def which(tool, path=None):
        return None if tool in missing else f"/test/bin/{tool}"

    def run(args, **kwargs):
        assert args == ["/test/bin/agy", "--help"] and kwargs["timeout"] == 10
        return subprocess.CompletedProcess(args, 0, "", help_text)

    monkeypatch.setattr(doctor.shutil, "which", which)
    monkeypatch.setattr(doctor.subprocess, "run", run)
    rep = doctor.run_system_checks(doctor.Report(quiet=True))
    assert {i["group"] for i in rep.items} == {"system"}
    assert len(rep.items) == 11
    assert [i["text"].split()[0] for i in rep.items if i["level"] == "fix"] == [
        name for name in ("quarto", "lualatex", "latexdiff", "uv", "git", "git-lfs") if name in missing
    ]
    for name in ("poppler", "claude", "codex", "ollama"):
        assert next(i["level"] for i in rep.items if i["text"].startswith(name + " ")) == (
            "note" if name in missing or (name == "poppler" and "pdfimages" in missing) else "ok"
        )
    assert next(i["level"] for i in rep.items if i["text"].startswith("agy ")) == acp_level
    assert cli.main(["doctor", "--system"]) == int(bool(rep.problems))
    lines = capsys.readouterr().out.splitlines()
    assert lines[0] == "scriptorium doctor: system tools"
    assert lines[-1] == ("6 thing(s) to fix" if rep.problems else "all good")
    assert config.resolve_python(tmp_path, None) is None

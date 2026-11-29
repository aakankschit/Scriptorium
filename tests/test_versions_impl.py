"""versions.py beyond the contract's tests: a failing or hanging commit hook leaves the
author's index as it was, and versions.diff_pdf is registered and refuses a bad rev
cleanly. Needs git."""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest

from scriptorium import versions
from scriptorium.history import HistoryError

pytestmark = pytest.mark.skipif(not shutil.which("git"), reason="needs git")


def g(repo: Path, *args: str) -> str:
    return subprocess.run(["git", *args], cwd=repo, capture_output=True, text=True, check=True).stdout.strip()


@pytest.fixture
def paper(tmp_path, monkeypatch) -> Path:
    empty = tmp_path / "gitconfig"
    empty.write_text("")
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(empty))
    monkeypatch.setenv("GIT_CONFIG_NOSYSTEM", "1")
    monkeypatch.delenv("SCRIPTORIUM_REVIEWS_DIR", raising=False)
    repo = tmp_path / "paper"
    repo.mkdir()
    g(repo, "init", "-q", "-b", "main")
    g(repo, "config", "user.name", "Lead Author")
    g(repo, "config", "user.email", "lead@example.org")
    g(repo, "config", "commit.gpgsign", "false")
    (repo / "a.qmd").write_text("alpha\n")
    g(repo, "add", "a.qmd")
    g(repo, "commit", "-q", "-m", "first")
    return repo


def hook(repo: Path, body: str) -> None:
    p = repo / ".git" / "hooks" / "pre-commit"
    p.write_text("#!/bin/sh\n" + body + "\n", newline="\n")
    p.chmod(0o755)


def test_a_failing_hook_leaves_head_and_the_index_as_they_were(paper):
    (paper / "a.qmd").write_text("alpha two\n")
    g(paper, "add", "a.qmd")                       # staged by the author, not chosen
    (paper / "new.qmd").write_text("new\n")        # untracked, chosen
    hook(paper, 'echo "the hook says no" >&2; exit 1')
    head, index = g(paper, "rev-parse", "HEAD"), g(paper, "ls-files", "-s")
    with pytest.raises(HistoryError) as e:
        versions.save(paper, "two", ["new.qmd"])
    assert "the hook says no" in str(e.value.code)
    assert g(paper, "rev-parse", "HEAD") == head and g(paper, "ls-files", "-s") == index


def test_a_hook_that_hangs_is_stopped(paper, monkeypatch):
    monkeypatch.setattr(versions, "COMMIT_TIMEOUT", 2)
    (paper / "new.qmd").write_text("new\n")
    hook(paper, "sleep 60")
    head, index = g(paper, "rev-parse", "HEAD"), g(paper, "ls-files", "-s")
    with pytest.raises(HistoryError):
        versions.save(paper, "two", ["new.qmd"])
    assert g(paper, "rev-parse", "HEAD") == head and g(paper, "ls-files", "-s") == index
    assert not (paper / ".git" / "index.lock").exists()


def test_diff_pdf_is_registered_and_refuses_a_bad_rev(paper, monkeypatch):
    from scriptorium import server
    monkeypatch.chdir(paper)
    fn, slow = server.METHODS["versions.diff_pdf"]
    assert slow and fn in server.UNLOCKED
    with pytest.raises(SystemExit) as e:
        fn({"rev": "no-such-version"})
    assert "no-such-version" in str(e.value.code)

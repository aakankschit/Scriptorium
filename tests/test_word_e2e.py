"""End to end, with Quarto's own Word output: `send --formats docx` renders the
fixture paper as Word and stamps it, a coauthor's comments and tracked changes
go into that file (tests/wordkit.py, splitting Quarto's runs the way Word
does), and `intake` anchors each to its source line. Needs git, Quarto, a
Jupyter kernel and LaTeX (the PDF is always made)."""

from __future__ import annotations

import json
import shutil
import subprocess
import tempfile
from pathlib import Path

import pytest

import wordkit
from conftest import CLI, FIXTURE
from scriptorium import wordfile

pytestmark = pytest.mark.e2e


def run(argv, cwd, env):
    r = subprocess.run([str(x) for x in argv], cwd=cwd, capture_output=True, text=True, timeout=900, env=env)
    assert r.returncode == 0, f"{' '.join(map(str, argv))} failed:\n{r.stdout[-3000:]}\n{r.stderr[-3000:]}"
    return r.stdout


def test_word_round(kernel_python, e2e_env):
    paper = Path(tempfile.mkdtemp(prefix="scriptorium-word-")) / "paper"
    shutil.copytree(FIXTURE, paper)
    run([*CLI, "init", "--journal", "rsc", "--data-dir", "data", "--python", kernel_python], paper, e2e_env)
    for cmd in (["git", "init", "-q"], ["git", "config", "user.email", "t@example.org"],
                ["git", "config", "user.name", "Test"], ["git", "add", "-A"], ["git", "commit", "-qm", "draft 1"]):
        run(cmd, paper, e2e_env)
    run([*CLI, "send", "--to", "AR", "--formats", "docx"], paper, e2e_env)
    s = json.loads((paper / "reviews" / "sends.json").read_text())["sends"][0]
    docx = paper / "reviews" / s["dir"] / s["documents"]["manuscript"]["docx"]
    assert wordfile.read_stamp(docx)["build"] == s["short"]
    shown = wordkit.text(docx)
    assert "A warmup phase scores a small random sample" in shown, shown[:2000]

    out = paper / "ada.docx"
    (wordkit.Reviewer(docx, author="Ada Reviewer")
     .comment("random sample", "How random?")
     .comment("compared in", "Which panel?")              # its sentence ends in a cross-reference (Figure 1)
     .comment("Recovery rises", "For both, or only the adaptive one?")
     .replace("exhaustively", "in full")
     .save(out))
    log = run([*CLI, "intake", out, "--reviewer", "Ada Reviewer"], paper, e2e_env)
    assert f"stamped build {s['short']}" in log, log
    data = json.loads(next((paper / "reviews").glob("*/comments.json")).read_text())
    got = {c["comment"]: (c["anchor"]["file"], c["anchor"]["line"], c["flags"]) for c in data["comments"]}
    assert got["How random?"][:2] == ("sections/_methods.qmd", 6), got
    assert got["Which panel?"][:2] == ("sections/_methods.qmd", 8), got
    assert got["For both, or only the adaptive one?"][:2] == ("sections/_results.qmd", 12), got
    (sug,) = [c for c in data["comments"] if c["type"] == "Suggestion"]
    assert (sug["anchor"]["file"], sug["anchor"]["line"]) == ("sections/_methods.qmd", 3)
    assert sug["suggestion"]["new"].startswith("Each library was scored in full so that")
    assert not [c["id"] for c in data["comments"] if "needs_review" in c["flags"]], got
    run([*CLI, "respond", data["round"]["prefix"], "--no-diff"], paper, e2e_env)
    assert (paper / "reviews" / next((paper / "reviews").glob("*/comments.json")).parent.name / "response.docx").exists()

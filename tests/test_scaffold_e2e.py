"""End to end: `scriptorium new` makes a paper that passes doctor and renders.

Scaffolds a paper with its own environment (`uv sync`; needs the packages in uv's
cache or a network), then checks `scriptorium doctor` is clean and that the
manuscript and SI render, with the example figure drawn by its cell. Needs git,
uv, Quarto and LaTeX with latexdiff; skips without them.
"""

from __future__ import annotations

import os
import shutil
import subprocess

from scriptorium.pdf import Document
import pytest

from conftest import CLI
from scriptorium import config, texdiff

pytestmark = pytest.mark.e2e


@pytest.fixture
def tools():
    missing = [t for t in ("git", "uv", "quarto") if not shutil.which(t)]
    tex = texdiff.tex_env()
    missing += [t for t in ("latexdiff", "lualatex") if not texdiff.which(t, tex)]
    if missing:
        pytest.skip(f"needs {', '.join(missing)}")


def test_new_paper_passes_doctor_and_renders(tmp_path, tools):
    env = {k: v for k, v in os.environ.items() if k not in ("VIRTUAL_ENV", "QUARTO_PYTHON", "SCRIPTORIUM_TEMPLATE")}
    env.update(GIT_AUTHOR_NAME="Test Author", GIT_AUTHOR_EMAIL="t@example.org",
               GIT_COMMITTER_NAME="Test Author", GIT_COMMITTER_EMAIL="t@example.org")
    paper = tmp_path / "demo-paper"

    def run(argv, cwd, timeout=900):
        r = subprocess.run(argv, cwd=cwd, env=env, capture_output=True, text=True, timeout=timeout)
        assert r.returncode == 0, f"{' '.join(map(str, argv))} failed:\n{r.stdout[-3000:]}\n{r.stderr[-3000:]}"
        return r

    run([*CLI, "new", paper, "--defaults", "--template", config.PACKAGE_DATA,
         "-d", "title=A demonstration paper", "-d", "journal=rsc"], tmp_path)
    assert (paper / ".venv").is_dir() and (paper / "uv.lock").exists()
    assert subprocess.run(["git", "status", "--porcelain"], cwd=paper, capture_output=True,
                          text=True).stdout == "", "new commits everything, uv.lock included"

    doc = run([*CLI, "doctor"], paper)
    assert "all good" in doc.stdout, doc.stdout

    run(["uv", "run", "quarto", "render", "manuscript.qmd", "--to", "pdf"], paper)
    for ext in ("pdf", "png", "tiff"):
        assert (paper / "figures" / f"fig-example.{ext}").exists(), f"export() wrote the {ext}"
    text = "".join(p.text for p in Document(paper / "_output" / "manuscript.pdf"))
    assert "A demonstration paper" in text
    assert "Figure 1. An example figure drawn by a code cell." in " ".join(text.split())
    assert "3 Results" in text and "(Figure 1)" in text, "numbered sections and a resolved cross-reference"
    fonts = {span["font"].split("+")[-1] for p in Document(paper / "_output" / "manuscript.pdf") for span in p.spans}
    assert "TeXGyreTermes-Regular" in fonts and "TeXGyreHeros-Bold" in fonts, fonts

    run(["uv", "run", "quarto", "render", "SI.qmd", "--to", "pdf"], paper)
    si = "".join(p.text for p in Document(paper / "_output" / "SI.pdf"))
    assert "S1 Additional methods" in si

    # The figure files are LFS objects once committed (git-lfs permitting).
    if subprocess.run(["git", "lfs", "version"], capture_output=True).returncode == 0:
        run(["git", "add", "figures"], paper)
        run(["git", "commit", "-qm", "figures"], paper)
        lfs = run(["git", "lfs", "ls-files", "-n"], paper).stdout.split()
        assert {"figures/fig-example.pdf", "figures/fig-example.png", "figures/fig-example.tiff"} <= set(lfs)
        assert "all good" in run([*CLI, "doctor"], paper).stdout

"""End to end: send versions of a scaffolded paper (manuscript and SI) to two
coauthors, edit both documents, send again, and check each coauthor's diff and
`scriptorium status`. Needs git, uv (the paper's environment; packages from uv's
cache or a network), Quarto and LaTeX with latexdiff; skips without them."""

from __future__ import annotations

import json
import os
import shutil
import subprocess

import pymupdf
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


def colours(doc, pages) -> dict:
    """Blue (added) and red (deleted) text spans on the given 1-based pages."""
    out = {"blue": 0, "red": 0}
    for pno in range(pages[0], pages[1] + 1):
        for b in doc[pno - 1].get_text("dict")["blocks"]:
            for ln in b.get("lines", []):
                for s in ln["spans"]:
                    c = s["color"]
                    r, g, bl = c >> 16 & 255, c >> 8 & 255, c & 255
                    if s["text"].strip() and bl > 150 and r < 90 and g < 90:
                        out["blue"] += 1
                    if s["text"].strip() and r > 150 and g < 90 and bl < 90:
                        out["red"] += 1
    return out


def test_send_twice_and_diff_each_coauthor(tmp_path, tools):
    env = {k: v for k, v in os.environ.items() if k not in ("VIRTUAL_ENV", "QUARTO_PYTHON", "SCRIPTORIUM_TEMPLATE")}
    env.update(GIT_AUTHOR_NAME="Ada Lead", GIT_AUTHOR_EMAIL="ada@example.org",
               GIT_COMMITTER_NAME="Ada Lead", GIT_COMMITTER_EMAIL="ada@example.org")
    paper = tmp_path / "demo-paper"

    def run(argv, cwd=paper, timeout=900):
        r = subprocess.run([str(a) for a in argv], cwd=cwd, env=env, capture_output=True, text=True, timeout=timeout)
        assert r.returncode == 0, f"{' '.join(map(str, argv))} failed:\n{r.stdout[-3000:]}\n{r.stderr[-3000:]}"
        return r.stdout

    def git(*args):
        return run(["git", *args]).strip()

    run([*CLI, "new", paper, "--defaults", "--template", config.PACKAGE_DATA, "-d", "title=A demonstration paper",
         "-d", "author_name=Ada Lead", "-d", "pi_name=David Mobley", "-d", "journal=rsc"], tmp_path)
    authors = paper / "_authors.yml"
    authors.write_text(authors.read_text().replace(
        "\naffiliations:", "  - name: Willem Jespers\n    affiliations:\n      - ref: aff1\n\naffiliations:", 1))
    git("commit", "-qam", "add a coauthor")

    out = run([*CLI, "send", "--to", "WJ,DM", "-m", "first full draft"])
    reg = json.loads((paper / "reviews" / "sends.json").read_text())["sends"]
    s1 = reg[0]
    assert s1["names"] == {"WJ": "Willem Jespers", "DM": "David Mobley"}, out
    copy = pymupdf.open(paper / "reviews" / s1["dir"] / s1["pdf"])
    ms, si = s1["documents"]["manuscript"]["pages"], s1["documents"]["SI"]["pages"]
    assert ms[0] == 1 and si[0] == ms[1] + 1 and si[1] == copy.page_count, "one PDF: manuscript, then SI"
    assert "S1 Additional methods" in "".join(copy[p - 1].get_text() for p in range(si[0], si[1] + 1))
    stamp = f"scriptorium build {s1['short']}"
    assert stamp in copy[0].get_text() and stamp in copy[-1].get_text()
    fonts = {f[3].split("+")[-1] for p in copy for f in p.get_fonts()}
    assert "TeXGyreTermes-Regular" in fonts, f"the paper's own preamble survives the stamp: {fonts}"
    assert "rendering wrote files the commit does not have (figures/fig-example.pdf" in out, out
    assert git("tag", "-l") == f"sent/{s1['id']}"
    assert git("status", "--porcelain").splitlines() == [f"?? figures/fig-example.{x}" for x in ("pdf", "png", "tiff")]
    git("add", "figures")
    git("commit", "-qm", "figure exports")

    intro, si_methods = paper / "sections" / "_introduction.qmd", paper / "sections" / "si" / "_si-methods.qmd"
    intro.write_text(intro.read_text() + "\nThis sentence is new in the second version.\n")
    si_methods.write_text(si_methods.read_text() + "\nThe SI gained this sentence too.\n")
    git("commit", "-qam", "second version")

    out = run([*CLI, "send", "--to", "WJ"])
    s2 = json.loads((paper / "reviews" / "sends.json").read_text())["sends"][1]
    assert s2["diffs"]["WJ"]["since"] == s1["id"], out
    diff = pymupdf.open(paper / "reviews" / s2["dir"] / s2["diffs"]["WJ"]["pdf"])
    text = " ".join(" ".join(p.get_text() for p in diff).split())
    assert "This sentence is new in the second version." in text and "The SI gained this sentence too." in text
    n_ms = len(pymupdf.open(paper / "reviews" / s2["dir"] / s2["pdf"])) - (si[1] - si[0] + 1)
    assert colours(diff, [1, n_ms])["blue"] > 0, "the manuscript's addition is marked"
    assert colours(diff, [n_ms + 1, diff.page_count])["blue"] > 0, "the SI's addition is marked"
    assert f"Changes since {s1['id']}" in diff[0].get_text()
    assert [t[1] for t in diff.get_toc() if t[0] == 1] == ["Manuscript", "Supporting Information"]

    status = run([*CLI, "status"])
    assert "first full draft" in status and "diffs for WJ" in status
    assert any(line.split()[:1] == ["DM"] and "not back" in line and line.rstrip().endswith("-")
               for line in status.splitlines()), status

    out = run([*CLI, "diff", "--for", "DM"])
    assert "kept when it was sent" in out and (paper / "_output" / "diff-for-DM.pdf").exists(), out
    assert "all good" in run([*CLI, "doctor"]), "sending leaves the paper in order"

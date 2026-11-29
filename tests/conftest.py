"""Shared fixtures. `paper` is a small git paper, and `fake_tex` and `diffs` stand
in for Quarto (PDF and Word) and latexdiff, for the bookkeeping tests. The end-to-end tests use
the real tools: git, Quarto, LaTeX with latexdiff, and a Python for Quarto's
Jupyter kernel with matplotlib, pandas and jupyter-cache. Point
SCRIPTORIUM_TEST_PYTHON at that interpreter; without it, the one `quarto check`
reports is tried. Anything missing skips the end-to-end tests, never fails them."""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pymupdf
import pytest

import wordkit
from scriptorium import texdiff
from scriptorium.project import walk_includes

TESTS = Path(__file__).resolve().parent
FIXTURE = TESTS / "fixture-paper"
# Zotero, for every test, is nowhere: port 9 refuses. The real Zotero of this computer
# (port 23119) is never asked; a test that wants one points this at tests/fakezotero.py.
NO_ZOTERO = "http://127.0.0.1:9"
os.environ["SCRIPTORIUM_ZOTERO"] = NO_ZOTERO
CLI = [sys.executable, "-m", "scriptorium"]
KERNEL_IMPORTS = "import matplotlib, pandas, jupyter_cache, nbclient, yaml, tomllib"


def _kernel_python() -> str | None:
    cands = [os.environ.get("SCRIPTORIUM_TEST_PYTHON")]
    if not cands[0] and shutil.which("quarto"):
        r = subprocess.run(["quarto", "check", "jupyter"], capture_output=True, text=True, timeout=120)
        m = re.search(r"Path:\s*(\S+)", r.stdout + r.stderr)
        cands.append(m.group(1) if m else None)
    for py in filter(None, cands):
        if subprocess.run([py, "-c", KERNEL_IMPORTS], capture_output=True).returncode == 0:
            return py
    return None


@pytest.fixture(autouse=True)
def no_zotero(monkeypatch) -> None:
    """Every test starts with Zotero nowhere (subprocess servers inherit it), whatever
    an earlier test pointed it at."""
    monkeypatch.setenv("SCRIPTORIUM_ZOTERO", NO_ZOTERO)


@pytest.fixture(autouse=True)
def git_line_endings(monkeypatch) -> None:
    if os.name == "nt":
        # The same Git snapshots, independent of Git for Windows' install options.
        monkeypatch.setenv("GIT_CONFIG_COUNT", "1")
        monkeypatch.setenv("GIT_CONFIG_KEY_0", "core.autocrlf")
        monkeypatch.setenv("GIT_CONFIG_VALUE_0", "false")


@pytest.fixture(scope="session")
def kernel_python() -> str:
    from scriptorium import texdiff
    missing = [t for t in ("git", "quarto") if not shutil.which(t)]
    tex = texdiff.tex_env()
    missing += [t for t in ("latexdiff", "lualatex") if not texdiff.which(t, tex)]
    if missing:
        pytest.skip(f"end-to-end test needs {', '.join(missing)}")
    py = _kernel_python()
    if not py:
        pytest.skip("no Jupyter kernel Python with matplotlib, pandas and jupyter-cache "
                    "(set SCRIPTORIUM_TEST_PYTHON)")
    return py


@pytest.fixture
def e2e_env(kernel_python: str) -> dict:
    """The environment every end-to-end subprocess runs in: Quarto uses the kernel
    Python, whatever the shell's default python3 is."""
    return {**os.environ, "QUARTO_PYTHON": kernel_python}


# ---------------------------------------------------------------------------
# A small paper, with Quarto and latexdiff stood in for
# ---------------------------------------------------------------------------

AUTHORS = """\
author:
  - name: Lead Author
  - name: Willem Jespers
    email: wj@example.org
  - name: David L. Mobley
  - name: Pat Coauthor
"""
INTRO = "# Introduction {#sec-intro}\n\nAdaptive selection recovers more top compounds than legacy selection.\n" \
        "The advantage grows as the recovery window widens.\n"


def git(repo: Path, *args: str) -> str:
    return subprocess.run(["git", *args], cwd=repo, check=True, capture_output=True, text=True).stdout.strip()


@pytest.fixture
def paper(tmp_path, monkeypatch) -> Path:
    for k, v in (("GIT_AUTHOR_NAME", "Lead Author"), ("GIT_AUTHOR_EMAIL", "lead@example.org"),
                 ("GIT_COMMITTER_NAME", "Lead Author"), ("GIT_COMMITTER_EMAIL", "lead@example.org")):
        monkeypatch.setenv(k, v)
    monkeypatch.delenv("SCRIPTORIUM_REVIEWS_DIR", raising=False)
    repo = tmp_path / "my-paper"
    (repo / "sections" / "si").mkdir(parents=True)
    (repo / "_quarto.yml").write_text("project:\n  output-dir: _output\nmetadata-files:\n  - _authors.yml\n",
                                     encoding="utf-8", newline="\n")
    (repo / "_authors.yml").write_text(AUTHORS, encoding="utf-8", newline="\n")
    (repo / "scriptorium.toml").write_text('root = "manuscript.qmd"\nreviews_dir = "reviews"\n\n'
                                           '[coauthors.XY]\nname = "Xavier Young"\n', encoding="utf-8", newline="\n")
    (repo / "manuscript.qmd").write_text("---\ntitle: T\n---\n\n{{< include sections/_intro.qmd >}}\n",
                                        encoding="utf-8", newline="\n")
    (repo / "sections" / "_intro.qmd").write_text(INTRO, encoding="utf-8", newline="\n")
    (repo / "SI.qmd").write_text("---\ntitle: SI\n---\n\n{{< include sections/si/_extra.qmd >}}\n",
                                encoding="utf-8", newline="\n")
    (repo / "sections" / "si" / "_extra.qmd").write_text("# Extra methods\n\nThe warmup scores a random sample.\n",
                                                       encoding="utf-8", newline="\n")
    (repo / ".gitignore").write_text("_output/\n.scriptorium/\n/*.tex\n", encoding="utf-8", newline="\n")
    git(repo, "init", "-q", "-b", "main")
    git(repo, "add", "-A")
    git(repo, "commit", "-qm", "draft 1")
    monkeypatch.chdir(repo)
    return repo


def prose(doc: Path) -> list[str]:
    lines = []
    for f in walk_includes(doc, resolve=True):
        text = re.sub(r"^---\n.*?\n---\n", "", f.read_text(), flags=re.S)
        lines += [ln for ln in text.splitlines() if ln.strip() and not ln.startswith("{{<")]
    return lines


def paragraphs(doc: Path) -> list[str]:
    """A document's paragraphs as Word shows them: the title, then each source
    paragraph with its lines joined (headings without # or {#id})."""
    files = walk_includes(doc, resolve=True)
    out = []
    for f in files:
        text = f.read_text()
        fm = re.match(r"^---\n(.*?)\n---\n", text, re.S)
        if fm and f == files[0]:
            t = re.search(r"^title:\s*(.+)$", fm.group(1), re.M)
            out += [t.group(1).strip()] if t else []
        text = re.sub(r"^---\n.*?\n---\n", "", text, flags=re.S)
        for block in re.split(r"\n\s*\n", text):
            lines = [ln.lstrip("# ") if ln.startswith("#") else ln for ln in block.splitlines()
                     if ln.strip() and not ln.startswith("{{<")]
            if lines:
                out.append(re.sub(r"\s*\{#[^}]*\}", "", " ".join(lines)))
    return out


@pytest.fixture
def fake_tex(monkeypatch) -> list[dict]:
    """Quarto and latexdiff stand-ins. A render writes <stem>.tex (the document's
    prose) and a one-page PDF of it; a diff records its old and new .tex."""
    builds: list[dict] = []

    def render(repo, root, extra=(), python=None):
        repo, root = Path(repo), Path(root)
        lines = prose(root)
        tex = repo / f"{root.stem}.tex"
        tex.write_text("\\begin{document}\n" + "\n".join(lines) + "\n\\end{document}\n",
                       encoding="utf-8", newline="\n")
        out = repo / "_output"
        out.mkdir(exist_ok=True)
        doc = pymupdf.open()
        page = doc.new_page()
        page.insert_textbox(pymupdf.Rect(72, 72, 540, 760), "\n".join(lines), fontsize=11, fontname="helv")
        doc.set_toc([[1, lines[0].lstrip("# ").split(" {")[0], 1]])
        doc.save(out / f"{root.stem}.pdf")
        return tex, "lualatex"

    def build(old, new, compile_dir, out_dir, engine="lualatex", stamp=None, lineno=True, name="diff"):
        builds.append({"old": Path(old).read_text(), "new": Path(new).read_text(), "old_path": Path(old),
                       "stamp": stamp, "name": name})
        doc = pymupdf.open()
        doc.new_page().insert_text((72, 72), f"diff {name}: {stamp}", fontsize=9)
        Path(out_dir).mkdir(parents=True, exist_ok=True)
        doc.save(Path(out_dir) / f"{name}.pdf")
        return {"added": 2, "deleted": 1, "tex_errors": []}

    def render_docx(repo, root, python=None):
        out = Path(repo) / "_output" / f"{Path(root).stem}.docx"
        out.parent.mkdir(exist_ok=True)
        return wordkit.make(out, paragraphs(Path(repo) / Path(root).relative_to(repo)))

    monkeypatch.setattr(texdiff, "render", render)
    monkeypatch.setattr(texdiff, "render_docx", render_docx)
    monkeypatch.setattr(texdiff, "build", build)
    monkeypatch.setattr(texdiff, "which", lambda tool, env: f"/usr/bin/{tool}")
    return builds


@pytest.fixture
def diffs(fake_tex, monkeypatch) -> list[dict]:
    """A diff stand-in whose PDF is the new text, line by line, added lines in blue."""
    built: list[dict] = []

    def build(old, new, compile_dir, out_dir, engine="lualatex", stamp=None, lineno=True, name="diff"):
        before = set(Path(old).read_text().splitlines())
        lines = [ln for ln in Path(new).read_text().splitlines() if not ln.startswith("\\")]
        doc = pymupdf.open()
        page = doc.new_page()
        page.insert_text((72, 40), f"{stamp}", fontsize=6)
        for i, ln in enumerate(lines):
            page.insert_text((72, 90 + 16 * i), ln, fontsize=10, color=(0, 0, 0) if ln in before else (0, 0, 1))
        Path(out_dir).mkdir(parents=True, exist_ok=True)
        doc.save(Path(out_dir) / f"{name}.pdf")
        built.append({"name": name, "stamp": stamp})
        return {"added": sum(ln not in before for ln in lines), "deleted": 0, "tex_errors": []}

    monkeypatch.setattr(texdiff, "build", build)
    return built

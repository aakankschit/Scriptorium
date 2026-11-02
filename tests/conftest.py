"""Shared fixtures. The end-to-end tests need git, Quarto, LaTeX with latexdiff, and a
Python for Quarto's Jupyter kernel with matplotlib, pandas and jupyter-cache. Point
SCRIPTORIUM_TEST_PYTHON at that interpreter; without it, the one `quarto check`
reports is tried. Anything missing skips the end-to-end tests, never fails them."""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

TESTS = Path(__file__).resolve().parent
FIXTURE = TESTS / "fixture-paper"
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

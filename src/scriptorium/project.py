"""The manuscript's files: the root document, the partials it includes, and where
Quarto writes its output. Standard library only.

Every command that needs "the sources in document order" comes here, so there is
one include-walk instead of one per script.
"""

from __future__ import annotations

import hashlib
import os
import re
from pathlib import Path

INCLUDE_RE = re.compile(r"\{\{<\s*include\s+([^\s>]+)\s*>\}\}")


def settings(start: Path | None = None) -> dict:
    """The paper's config, or {} when it cannot be read. A paper that names a journal
    this computer lacks keeps everything else it sets (its root, its coauthors, where
    its reviews are): only the journal's own values are missing."""
    try:
        from . import config
        return config.load(start, strict=False)
    except (ImportError, SystemExit, OSError, ValueError):
        return {}


def find_root(explicit: str | None = None, *, repo: Path | None = None) -> Path | None:
    """The root .qmd, relative to the given folder or cwd: the explicit one, the config's
    `root`, `manuscript.qmd`, or the one with includes."""
    if explicit:
        return Path(explicit)
    folder = repo if repo is not None else Path(".")
    configured = settings(repo).get("root")
    if configured and (folder / configured).exists():
        return Path(configured)
    if (folder / "manuscript.qmd").exists():
        return Path("manuscript.qmd")
    for p in sorted(folder.glob("*.qmd")):
        if not p.name.startswith("_") and INCLUDE_RE.search(p.read_text(errors="ignore", encoding="utf-8")):
            return p.relative_to(folder)
    return None


def walk_includes(root: Path, resolve: bool = False, order: list[Path] | None = None) -> list[Path]:
    """`root` and every file it includes, depth first, each once. With `resolve` the
    paths are absolute; otherwise they stay relative (normalised), as the ledger
    stores them."""
    order = [] if order is None else order

    def walk(p: Path) -> None:
        p = p.resolve() if resolve else Path(os.path.normpath(p))
        if p in order or not p.exists():
            return
        order.append(p)
        for m in INCLUDE_RE.finditer(p.read_text(errors="ignore", encoding="utf-8")):
            walk(p.parent / m.group(1))

    walk(root)
    return order


def source_files(root: Path | None = None, others: bool = True) -> list[Path]:
    """Every source file in document order: the root with its includes expanded,
    then (with `others`) the other top-level documents (an SI, say)."""
    root = root or find_root()
    order: list[Path] = []
    if root:
        walk_includes(root, order=order)
    for p in sorted(Path(".").glob("*.qmd")) if others else ():
        if not p.name.startswith("_"):
            walk_includes(p, order=order)
    return order


def main_document(root: Path) -> list[Path]:
    """The root and the files it includes, absolute, in order (not the SI or other documents)."""
    return walk_includes(root, resolve=True)


def included(root: Path) -> list[Path]:
    """Only the files the root includes, absolute."""
    return main_document(root)[1:]


def source_hash() -> str:
    """Fingerprint of the root document's text, to tell whether a diff PDF is current."""
    h = hashlib.sha256()
    for f in source_files(others=False):
        h.update(f.as_posix().encode() + b"\0" + f.read_bytes())
    return h.hexdigest()[:16]


def output_dir(repo: Path) -> Path:
    """Quarto's `output-dir`, or the repository itself."""
    q = repo / "_quarto.yml"
    m = re.search(r"^\s*output-dir:\s*(\S+)", q.read_text(encoding="utf-8"), re.M) if q.exists() else None
    return repo / m.group(1) if m else repo

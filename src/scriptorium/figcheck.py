#!/usr/bin/env python3
"""Check a rendered manuscript's figures. Run from the repository root after
`quarto render`.

    python3 figcheck.py [--pdf _output/manuscript.pdf] [--tex manuscript.tex] [--json]

Errors (exit 1):
  - unresolved cross-references (`?@fig-x`) in the PDF or the .tex
  - images the .tex includes that do not exist

Warnings:
  - figures renumbered since the last check (a moved or added figure shifts every
    "Fig. N" a reviewer or the text quotes)
  - exported figures whose width matches neither journal column, or whose dpi is
    below the journal's
  - exports older than the .qmd that draws them (the figure may be stale)
  - figure cells that never call export(), so no submission file is written
  - raster images in the PDF (exported or placed by hand) printing below the
    journal's dpi

State for the renumbering check lives in .scriptorium/figures.json.
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
from pathlib import Path

from . import cells as qmdcells
from . import config as kitconfig
from .project import find_root, main_document, output_dir


def main(argv: list[str] | None = None, prog: str | None = None) -> int:
    ap = argparse.ArgumentParser(prog=prog, description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--pdf")
    ap.add_argument("--tex")
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args(argv)

    cfg = kitconfig.load()
    repo = Path(cfg["repo"])
    root = repo / (cfg.get("root") or find_root() or "manuscript.qmd")
    pdf = Path(a.pdf) if a.pdf else output_dir(repo) / f"{root.stem}.pdf"
    tex = Path(a.tex) if a.tex else repo / f"{root.stem}.tex"
    errors: list[str] = []
    warns: list[str] = []
    info: list[str] = []

    # 1. unresolved cross-references
    if pdf.exists() and shutil.which("pdftotext"):
        text = subprocess.run(["pdftotext", "-layout", str(pdf), "-"], capture_output=True, text=True).stdout
        bad = sorted(set(re.findall(r"\?@[\w-]+", text)))
        if bad:
            errors.append(f"unresolved cross-references in {pdf.name}: {', '.join(bad)}")
        numbers = re.findall(r"^\s*Figure\s+(\d+)[.:]", text, re.M)
        info.append(f"{len(set(numbers))} numbered figure captions in {pdf.name}")
    elif not pdf.exists():
        warns.append(f"no PDF at {pdf}; render first (or pass --pdf)")
    if tex.exists():
        t = tex.read_text(errors="ignore", encoding="utf-8")
        bad = sorted(set(re.findall(r"\?@[\w-]+", t)))
        if bad:
            errors.append(f"unresolved cross-references in {tex.name}: {', '.join(bad)}")
        # 2. missing images
        for m in re.finditer(r"\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}", t):
            p = m.group(1)
            if not any((base / p).exists() or (base / f"{p}.pdf").exists() or (base / f"{p}.png").exists()
                       for base in (repo, tex.parent)):
                errors.append(f"image not found: {p}")

    # 3. renumbering, from the labels in document order
    files = main_document(root)
    order: list[str] = []
    where: dict[str, str] = {}
    for f in files:
        for lab, n in qmdcells.figure_labels(f):
            if lab not in where:
                order.append(lab)
                where[lab] = f"{f}:{n}"
    now = {lab: i + 1 for i, lab in enumerate(order)}
    state = repo / cfg["work_dir"] / "figures.json"
    if state.exists():
        before = json.loads(state.read_text(encoding="utf-8"))
        moved = [f"{lab}: Fig. {before[lab]} -> Fig. {now[lab]}" for lab in order
                 if lab in before and before[lab] != now[lab]]
        added = [lab for lab in order if lab not in before]
        gone = [lab for lab in before if lab not in now]
        if moved:
            warns.append("figures renumbered since the last check: " + "; ".join(moved))
        if added:
            info.append("new figures: " + ", ".join(added))
        if gone:
            warns.append("figures removed: " + ", ".join(gone))
    state.parent.mkdir(exist_ok=True)
    state.write_text(json.dumps(now, indent=1), encoding="utf-8")
    info.append(f"{len(order)} figure labels in the main document")

    # 4. exports: size, dpi, staleness
    prof = (cfg.get("journal_profile") or {}).get("figure", {})
    widths = [w for w in (prof.get("single_column_cm"), prof.get("double_column_cm")) if w]
    min_dpi = prof.get("dpi")
    labels_in_cells: dict[str, qmdcells.Cell] = {}
    for f in files:
        for c in qmdcells.cells(f):
            if c.label and c.label.startswith("fig-"):
                labels_in_cells[c.label] = c
    exports = repo / cfg["work_dir"] / "exports"
    for side in sorted(exports.glob("*.json")) if exports.exists() else []:
        meta = json.loads(side.read_text(encoding="utf-8"))
        lab = meta["label"]
        if widths and not any(abs(meta["width_cm"] - w) <= 0.3 for w in widths):
            warns.append(f"{lab}: {meta['width_cm']} cm wide; journal columns are {widths} cm")
        if min_dpi and meta.get("dpi", 0) < min_dpi:
            warns.append(f"{lab}: exported at {meta['dpi']} dpi; the journal asks for {min_dpi}")
        cell = labels_in_cells.get(lab)
        if cell and Path(cell.file).stat().st_mtime > side.stat().st_mtime:
            warns.append(f"{lab}: {Path(cell.file).name} changed after the last export; re-render")
    # 5. every raster image in the PDF, exported or hand-placed, at its printed resolution
    if pdf.exists() and shutil.which("pdfimages") and min_dpi:
        rows = subprocess.run(["pdfimages", "-list", str(pdf)], capture_output=True, text=True).stdout.splitlines()
        low: dict[int, int] = {}
        for row in rows[2:]:
            f = row.split()
            if len(f) >= 14 and f[2] == "image":
                try:
                    page, ppi = int(f[0]), min(int(f[12]), int(f[13]))
                except ValueError:
                    continue
                if ppi < min_dpi:
                    low[page] = min(ppi, low.get(page, ppi))
        for page, ppi in sorted(low.items()):
            warns.append(f"page {page}: a raster image prints at {ppi} ppi; the journal asks for {min_dpi} "
                         "(re-export it larger, or as vector PDF)")
    for lab, cell in labels_in_cells.items():
        if "export(" not in cell.source:
            warns.append(f"{lab} ({Path(cell.file).name}:{cell.start}): cell never calls export(), "
                         "so no submission file is written")

    if a.json:
        print(json.dumps({"errors": errors, "warnings": warns, "info": info}, indent=1))
    else:
        for e in errors:
            print(f"ERROR  {e}")
        for w in warns:
            print(f"WARN   {w}")
        for i in info:
            print(f"       {i}")
        if not errors and not warns:
            print("figures OK")
    return 1 if errors else 0

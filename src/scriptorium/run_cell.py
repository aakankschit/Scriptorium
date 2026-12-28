#!/usr/bin/env python3
"""Run one figure cell of a .qmd file on its own and write what it draws to PNG.

    scriptorium fig run sections/_results.qmd fig-recovery-topn
    scriptorium fig list sections/_results.qmd

The quick loop for editing a figure in place: change the cell, run this, look at
the PNG, without rendering the whole paper. The cell runs after the setup cells
(the ones that import figlib) of the root document and of its own file, under the paper's Python (the
`python` key of scriptorium.toml, else the one chosen automatically: `scriptorium env`
says which), from the repository root, with a non-interactive backend. `export()` writes to
.scriptorium/preview/ during a preview, so figures/ is left alone.

Prints one JSON line: the PNG paths, the seconds the cell took, and whether
that exceeds `max_cell_seconds`.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

from . import cells as qmdcells
from . import config as kitconfig
from . import pyenv
from .project import INCLUDE_RE

DRIVER = r'''
import json, os, sys, time, traceback
os.environ["SCRIPTORIUM_PREVIEW"] = os.environ["MK_PREVIEW"] = "1"
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
spec = json.loads(sys.argv[1])
g = {"__name__": "__main__", "display": lambda *a, **k: None}
try:
    for name, src in spec["setup"]:
        exec(compile(src, name, "exec"), g)
    plt.close("all")
    t0 = time.perf_counter()
    exec(compile(spec["target"], spec["name"], "exec"), g)
    dt = time.perf_counter() - t0
except Exception:
    traceback.print_exc()
    sys.exit(3)
paths = []
for i, num in enumerate(plt.get_fignums()):
    out = spec["out"] if i == 0 else spec["out"].replace(".png", f"-{i + 1}.png")
    plt.figure(num).savefig(out, dpi=spec["dpi"], **({"bbox_inches": "tight"} if spec["tight"] else {}))
    paths.append(out)
print("MK_RESULT " + json.dumps({"seconds": round(dt, 2), "figures": paths}))
'''


# The driver's own line in a cell's traceback: `exec(compile(...))` in a temporary file.
DRIVER_FRAME = re.compile(r'  File "[^"\n]*", line \d+, in <module>\n    exec\(compile\(spec\[[^\n]*\n(?: +[~^]+\n)?')


def paper_frames(tail: str) -> str:
    """A failed cell's traceback without the driver's own frame, so that every line of
    it points into the paper. (The command line prints the traceback whole, as it always has.)"""
    return DRIVER_FRAME.sub("", tail)


def setup_cells(repo: Path, cfg: dict, qmd: Path) -> list[tuple[str, str]]:
    """The setup cells that run before a figure cell: the root document's, then the
    file's own, each once, as (name, source)."""
    if cfg.get("root"):
        root = repo / cfg["root"]
    elif (repo / "manuscript.qmd").exists():
        root = repo / "manuscript.qmd"
    else:
        root = next((p for p in sorted(repo.glob("*.qmd"))
                     if not p.name.startswith("_") and INCLUDE_RE.search(p.read_text(errors="ignore", encoding="utf-8"))), None)
    setup: list[tuple[str, str]] = []
    for f in ([root] if root else []) + [qmd]:
        if f.exists():
            for c in qmdcells.cells(f):
                if c.is_setup and c.lang == "python" and c.source not in [s for _, s in setup]:
                    setup.append((f"{f.name}:{c.start}", c.source))
    return setup


def run(qmd: str | Path, label: str, *, cfg: dict | None = None, cwd: str | Path | None = None,
        out: str | Path | None = None, dpi: int = 150, tight: bool = False) -> dict:
    """Run the cell labelled `label` in `qmd` and save what it draws.

    `cwd` is the paper's folder (default: the one the settings were found in). The
    cell runs there, in a process of its own, so the caller's working folder is left
    alone: the server runs cells on a thread while other work goes on.

    Returns what `scriptorium fig run` prints: {"seconds", "figures", "label", "slow",
    "limit_seconds"} and any "warnings"; or, when the cell does not finish,
    {"label", "error"} with the process's "exit" code and "tail", the end of what it
    wrote (the traceback). Raises LookupError when the file has no such cell."""
    cfg = cfg or kitconfig.load(Path(cwd) if cwd else None)
    repo = Path(cwd or cfg["repo"])
    qmd = Path(qmd) if Path(qmd).is_absolute() else repo / qmd
    # a cell is found by its own label or by the id of the figure div around it
    target = next((c for c in qmdcells.cells(qmd) if label in (c.options.get("label"), c.div)), None)
    if target is None:
        raise LookupError(f"no cell labelled {label} in {qmd.name}")

    out = Path(out) if out else repo / cfg["work_dir"] / "preview" / f"{label}.png"
    (out if out.is_absolute() else repo / out).parent.mkdir(parents=True, exist_ok=True)
    spec = {"setup": setup_cells(repo, cfg, qmd), "target": target.source, "name": f"{qmd.name}:{target.start}",
            "out": str(out), "dpi": dpi, "tight": tight}
    python = cfg.get("python") or sys.executable
    limit = float(cfg["figures"].get("max_cell_seconds", 10))
    # the cell runs with its environment in use, as Quarto's kernel does (texdiff.quarto_env)
    env = pyenv.activate(dict(os.environ), python)
    output = {"text": True}
    if sys.platform == "win32":
        env["PYTHONIOENCODING"] = "utf-8"
        output = {"encoding": "utf-8", "errors": "replace"}
    with tempfile.NamedTemporaryFile("w", suffix=".py", delete=False) as fh:
        fh.write(DRIVER)
    try:
        # stdin is nothing: under `scriptorium serve` it is the app's requests, which a cell
        # calling input() or breakpoint() would otherwise read. Such a cell fails with EOFError.
        r = subprocess.run([python, fh.name, json.dumps(spec)], cwd=repo, capture_output=True,
                           stdin=subprocess.DEVNULL, timeout=max(60, limit * 6), env=env, **output)
    except subprocess.TimeoutExpired:
        return {"label": label, "error": f"timed out after {max(60, limit * 6):.0f} s"}
    except OSError as e:
        # the interpreter itself could not be started (it is missing, or not a program)
        return {"label": label, "error": "cell failed", "exit": 127, "tail": f"{python}: {e.strerror or e}\n"}
    finally:
        os.unlink(fh.name)
    line = next((ln for ln in r.stdout.splitlines() if ln.startswith("MK_RESULT ")), None)
    if r.returncode != 0 or not line:
        return {"label": label, "error": "cell failed", "exit": r.returncode, "tail": r.stderr[-4000:] or r.stdout[-2000:]}
    res = json.loads(line[len("MK_RESULT "):])
    res.update({"label": label, "slow": res["seconds"] > limit, "limit_seconds": limit})
    warn = [ln for ln in r.stderr.splitlines() if "Warning" in ln]
    if warn:
        res["warnings"] = warn[-5:]
    return res


def main(argv: list[str] | None = None, prog: str | None = None) -> int:
    ap = argparse.ArgumentParser(prog=prog, description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("qmd", help="the .qmd file holding the cell")
    ap.add_argument("label", nargs="?", help="the cell's label or its figure div's id")
    ap.add_argument("--list", action="store_true", help="list the file's cells")
    ap.add_argument("--out", help="PNG path (default .scriptorium/preview/<label>.png)")
    ap.add_argument("--dpi", type=int, default=150)
    ap.add_argument("--tight", action="store_true",
                    help="save the preview with bbox_inches='tight', to compare with an original saved that way")
    a = ap.parse_args(argv)

    cfg = kitconfig.load()
    qmd = Path(a.qmd).resolve()
    if a.list or not a.label:
        for c in qmdcells.cells(qmd):
            kind = "setup" if c.is_setup else (c.label or "(unlabelled)")
            print(f"{qmd.name}:{c.start}-{c.end}  {c.lang:<6} {kind}")
        return 0
    try:
        res = run(qmd, a.label, cfg=cfg, out=a.out, dpi=a.dpi, tight=a.tight)
    except LookupError:
        print(f"error: no cell labelled {a.label} in {a.qmd} (try --list)", file=sys.stderr)
        return 2
    if "error" in res:
        # the traceback goes to stderr, and stdout keeps its one JSON line
        sys.stderr.write(res.pop("tail", ""))
        print(json.dumps(res))
        return 3 if "exit" in res else 4
    print(json.dumps(res))
    return 0


def show(
    qmd: str | Path,
    label: str | None = None,
    *,
    include_setup: bool = True,
    cwd: str | Path | None = None,
) -> dict:
    """Return ONLY the executable code cells of a `.qmd` file (never prose), with 1-based line numbers."""
    cfg = kitconfig.load(Path(cwd) if cwd else None, strict=False)
    repo = Path(cwd or cfg["repo"]).resolve()
    qmd_path = Path(qmd) if Path(qmd).is_absolute() else repo / qmd
    qmd_resolved = qmd_path.resolve()
    if not qmd_resolved.is_file():
        raise FileNotFoundError(f"no such file: {qmd}")
    try:
        rel = qmd_resolved.relative_to(repo).as_posix()
    except ValueError:
        rel = qmd_resolved.name

    file_lines = qmd_resolved.read_text(encoding="utf-8", errors="ignore").splitlines()
    all_cells = qmdcells.cells(qmd_resolved)

    selected: list[qmdcells.Cell]
    if label:
        if label == "setup":
            selected = [c for c in all_cells if c.is_setup]
        else:
            target = next((c for c in all_cells if label in (c.options.get("label"), c.div)), None)
            if target is None:
                raise LookupError(f"no cell labelled {label} in {rel}")
            selected = []
            if include_setup:
                for c in all_cells:
                    if c.is_setup and c is not target:
                        selected.append(c)
            selected.append(target)
    else:
        selected = list(all_cells)

    cell_line_count = 0
    out_cells = []
    for c in selected:
        raw_lines = file_lines[c.start - 1 : c.end]
        cell_line_count += len(raw_lines)
        numbered = "\n".join(f"L{c.start + idx}: {ln}" for idx, ln in enumerate(raw_lines))
        out_cells.append({
            "start": c.start,
            "end": c.end,
            "lang": c.lang,
            "label": "setup" if c.is_setup else (c.label or None),
            "div": c.div,
            "is_setup": c.is_setup,
            "options": c.options,
            "raw": "\n".join(raw_lines),
            "numbered": numbered,
        })

    return {
        "file": rel,
        "total_lines": len(file_lines),
        "omitted_lines": max(0, len(file_lines) - cell_line_count),
        "cells": out_cells,
    }


def show_main(argv: list[str] | None = None, prog: str = "scriptorium fig show") -> int:
    ap = argparse.ArgumentParser(
        prog=prog,
        description="Print only the executable code cells of a .qmd file with line numbers (omitting prose).",
    )
    ap.add_argument("qmd", help="the .qmd file to inspect")
    ap.add_argument("label", nargs="?", help="optional cell label (or figure div id, or 'setup')")
    ap.add_argument("--no-setup", action="store_true", help="when showing one label, omit the file's setup cell")
    ap.add_argument("--json", action="store_true", help="output JSON")
    a = ap.parse_args(argv)

    try:
        data = show(a.qmd, a.label, include_setup=not a.no_setup)
    except FileNotFoundError as e:
        print(f"error: {e}", file=sys.stderr)
        return 2
    except LookupError as e:
        print(f"error: {e} (try `scriptorium fig list {a.qmd}`)", file=sys.stderr)
        return 2

    if a.json:
        print(json.dumps(data, indent=2))
        return 0

    if not data["cells"]:
        print(f"{data['file']}: no executable code cells ({data['total_lines']} prose lines omitted).")
        return 0

    for idx, c in enumerate(data["cells"]):
        if idx:
            print()
        tag = c["label"] or "(unlabelled)"
        print(f"=== {data['file']}:{c['start']}-{c['end']} [{c['lang']}] {tag} ===")
        print(c["numbered"])
    print(f"\n# omitted {data['omitted_lines']} non-code lines from {data['file']}")
    return 0

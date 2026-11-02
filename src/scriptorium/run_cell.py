#!/usr/bin/env python3
"""Run one figure cell of a .qmd file on its own and write what it draws to PNG.

    scriptorium fig run sections/_results.qmd fig-recovery-topn
    scriptorium fig list sections/_results.qmd

The quick loop for editing a figure in place: change the cell, run this, look at
the PNG, without rendering the whole paper. The cell runs after the setup cells
(the ones that import figlib) of the root document and of its own file, under the paper's Python (the
`python` key of scriptorium.toml, else this interpreter), from the repository
root, with a non-interactive backend. `export()` writes to
.scriptorium/preview/ during a preview, so figures/ is left alone.

Prints one JSON line: the PNG paths, the seconds the cell took, and whether
that exceeds `max_cell_seconds`.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

from . import cells as qmdcells
from . import config as kitconfig
from .project import find_root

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
    repo = Path(cfg["repo"])
    qmd = Path(a.qmd).resolve()
    found = qmdcells.cells(qmd)
    if a.list or not a.label:
        for c in found:
            kind = "setup" if c.is_setup else (c.label or "(unlabelled)")
            print(f"{qmd.name}:{c.start}-{c.end}  {c.lang:<6} {kind}")
        return 0

    # a cell is found by its own label or by the id of the figure div around it
    target = next((c for c in found if a.label in (c.options.get("label"), c.div)), None)
    if target is None:
        print(f"error: no cell labelled {a.label} in {a.qmd} (try --list)", file=sys.stderr)
        return 2
    os.chdir(repo)
    root = Path(cfg["root"]) if cfg.get("root") else find_root()
    setup = []
    for f in ([repo / root] if root else []) + [qmd]:
        if f.exists():
            for c in qmdcells.cells(f):
                if c.is_setup and c.lang == "python" and c.source not in [s for _, s in setup]:
                    setup.append((f"{f.name}:{c.start}", c.source))

    out = Path(a.out) if a.out else repo / cfg["work_dir"] / "preview" / f"{a.label}.png"
    out.parent.mkdir(parents=True, exist_ok=True)
    spec = {"setup": setup, "target": target.source, "name": f"{qmd.name}:{target.start}",
            "out": str(out), "dpi": a.dpi, "tight": a.tight}
    python = cfg.get("python") or sys.executable
    limit = float(cfg["figures"].get("max_cell_seconds", 10))
    with tempfile.NamedTemporaryFile("w", suffix=".py", delete=False) as fh:
        fh.write(DRIVER)
    try:
        r = subprocess.run([python, fh.name, json.dumps(spec)], cwd=repo, capture_output=True,
                           text=True, timeout=max(60, limit * 6))
    except subprocess.TimeoutExpired:
        print(json.dumps({"label": a.label, "error": f"timed out after {max(60, limit * 6):.0f} s"}))
        return 4
    finally:
        os.unlink(fh.name)
    line = next((ln for ln in r.stdout.splitlines() if ln.startswith("MK_RESULT ")), None)
    if r.returncode != 0 or not line:
        sys.stderr.write(r.stderr[-4000:] or r.stdout[-2000:])
        print(json.dumps({"label": a.label, "error": "cell failed", "exit": r.returncode}))
        return 3
    res = json.loads(line[len("MK_RESULT "):])
    res.update({"label": a.label, "slow": res["seconds"] > limit, "limit_seconds": limit})
    warn = [ln for ln in r.stderr.splitlines() if "Warning" in ln]
    if warn:
        res["warnings"] = warn[-5:]
    print(json.dumps(res))
    return 0

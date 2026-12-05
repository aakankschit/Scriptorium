"""Set an existing manuscript repository up for Scriptorium, and preview it.
(`scriptorium new` scaffolds a fresh one; `scriptorium send` is in sends.py.)

    scriptorium init --journal rsc [--data-dir outputs] [--python PATH] [--force]
    scriptorium preview [--to html|pdf] [extra quarto preview args]

`init` writes scriptorium.toml (with the journal profile copied in, so the
paper does not depend on Scriptorium to build) and copies the figure helpers to
code/figlib.py if the paper has none. It changes nothing else; it prints the
_quarto.yml and .gitignore lines to add.

`preview` runs `quarto preview` on the root document and re-renders whenever a
file it includes is saved. Quarto's own preview watches only the root file, so
edits inside sections/*.qmd (prose or figure code) otherwise never show.
"""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import time
from pathlib import Path

from . import config as kitconfig
from . import pyenv
from . import texdiff
from .project import find_root, included

TEMPLATE = kitconfig.PACKAGE_DATA / "figlib.py"

SETUP_CELL = '''```{python}
#| include: false
import sys, pathlib
_here = pathlib.Path.cwd()
_repo = next((p for p in (_here, *_here.parents) if (p / "scriptorium.toml").exists()), _here)
sys.path.insert(0, str(_repo / "code"))
from figlib import *
```'''


FIGURE_BLOCK = '''::: {#fig-example}
```{python}
#| output: false
df = load("summary_table")
fig, ax = plt.subplots(figsize=size("single"))
...
export(fig, "fig-example")
```

![](figures/fig-example)

**Bold lead sentence.**
Caption, one sentence per line.
:::'''


def toml_value(v) -> str:
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, (int, float)):
        return repr(v)
    if isinstance(v, list):
        return "[" + ", ".join(toml_value(x) for x in v) + "]"
    return '"' + str(v).replace("\\", "\\\\").replace('"', '\\"') + '"'


def toml_dump(d: dict, prefix: str = "") -> str:
    lines, tables = [], []
    for k, v in d.items():
        if isinstance(v, dict):
            tables.append((k, v))
        elif v is not None:
            lines.append(f"{k} = {toml_value(v)}")
    out = "\n".join(lines)
    for k, v in tables:
        name = f"{prefix}{k}"
        out += f"\n\n[{name}]\n" + toml_dump(v, prefix=f"{name}.")
    return out.strip("\n")


class _ConfigExists(SystemExit):
    def __init__(self, path: Path):
        self.path = path
        super().__init__(f"{path.name} already exists; pass force=True to rewrite it")


def init_paper(
    repo: Path,
    journal: str | None = None,
    data_dirs: list[str] | None = None,
    python: str | None = None,
    style_guide: str | None = None,
    force: bool = False,
) -> dict:
    """Write the paper's settings and install its figure helpers if needed."""
    existing = kitconfig.config_path(repo)
    if existing.exists() and not force:
        raise _ConfigExists(existing)
    root = find_root(repo=repo)
    # The profile loader resolves shipped journals, personal keys and paths relative to the paper.
    profile = kitconfig.profile(journal, repo)
    cfg = {
        "root": str(root) if root else None,
        "reviews_dir": "reviews",
        # Unless one is named, no interpreter is written down: the paper then follows its own
        # environment as it comes and goes (pyenv.automatic), where a path found today (the
        # one `quarto check` reports is the system's, often without Jupyter) would pin it.
        "python": python,
        "journal": journal,
        "style_guide": style_guide,
        "figures": {"dir": "figures", "formats": ["pdf", "png"], "data_dirs": data_dirs or [],
                    "lib": "code/figlib.py", "max_cell_seconds": 10},
        "journal_profile": profile,
    }
    cfg_path = repo / kitconfig.CONFIG_NAME
    lib = repo / cfg["figures"]["lib"]
    figlib_created = not lib.exists()
    if figlib_created:
        lib.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(TEMPLATE, lib)
    try:
        with cfg_path.open("w" if force else "x", encoding="utf-8") as f:
            f.write("# Scriptorium settings for this paper. See scriptorium/config.py for every key.\n\n"
                    + toml_dump(cfg) + "\n")
    except FileExistsError as e:
        raise _ConfigExists(cfg_path) from e
    return {"config": cfg_path.name, "figlib_created": figlib_created, "figlib": lib.relative_to(repo).as_posix(),
            "journal": journal}


def cmd_init(a) -> int:
    repo = Path.cwd()
    try:
        made = init_paper(repo, journal=a.journal, data_dirs=a.data_dir, python=a.python, style_guide=a.style_guide,
                          force=a.force)
    except _ConfigExists as e:
        print(f"{e.path.name} exists; pass --force to rewrite it")
        return 1
    chosen = pyenv.describe(kitconfig.load(repo))
    how = "" if a.python else f", chosen automatically: {chosen['why']}; `scriptorium env use` names another"
    print(f"wrote {made['config']} (python: {chosen['python']}{how})")
    if made["figlib_created"]:
        print(f"copied the figure helpers to {made['figlib']}")
    else:
        print(f"kept the existing {made['figlib']}")
    print("\nAdd to _quarto.yml (and remove any `freeze:`, which ignores edits to included files):\n"
          "  execute:\n    cache: true\n"
          "and, under each format, the image type an extension-less `figures/<label>` resolves to:\n"
          "  format:\n    pdf:\n      default-image-extension: pdf\n    html:\n      default-image-extension: png\n")
    print(f"Add to .gitignore:\n  {kitconfig.WORK_DIR}/\n  .jupyter_cache/\n  **/*.quarto_ipynb\n  __pycache__/\n")
    print("Start each section partial that draws figures with this cell:\n\n" + SETUP_CELL)
    print("\nThen each figure is:\n\n" + FIGURE_BLOCK)
    return 0


def cmd_preview(a, extra: list[str]) -> int:
    cfg = kitconfig.load()
    repo = Path(cfg["repo"])
    root = (repo / (cfg.get("root") or find_root() or "manuscript.qmd")).resolve()
    cmd = [texdiff.quarto_command(), "preview", root.relative_to(repo).as_posix()] + (["--to", a.to] if a.to else []) + extra + texdiff.quarto_tex_args()
    print("running: " + " ".join(cmd))
    print(f"forwarding saves of the files {root.name} includes; Ctrl-C to stop")
    child = subprocess.Popen(cmd, cwd=repo, env=texdiff.quarto_env(cfg.get("python")))
    seen: dict[Path, float] = {}
    last_scan = 0.0
    files: list[Path] = []
    try:
        while child.poll() is None:
            now = time.time()
            if now - last_scan > 5:
                files, last_scan = included(root), now
            changed = []
            for f in files:
                try:
                    m = f.stat().st_mtime
                except OSError:
                    continue
                if f in seen and m > seen[f]:
                    changed.append(f)
                seen[f] = m
            if changed:
                os.utime(root)
                print(f"[scriptorium] {', '.join(c.name for c in changed)} saved: re-rendering", flush=True)
            time.sleep(0.5)
    except KeyboardInterrupt:
        pass
    finally:
        if child.poll() is None:
            child.terminate()
    return child.returncode or 0


def main(argv: list[str] | None = None, prog: str | None = None) -> int:
    ap = argparse.ArgumentParser(prog=prog, description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("init")
    p.add_argument("--journal", help="a publisher's profile or a journal: " + ", ".join(kitconfig.profile_names()))
    p.add_argument("--data-dir", action="append", help="a folder of summary tables (repeatable)")
    p.add_argument("--python", help="the interpreter for the paper's code cells: a path, uv, or conda:NAME "
                                    "(default: chosen automatically; `scriptorium env` says which)")
    p.add_argument("--style-guide", help="path to the writing style guide the drafter follows")
    p.add_argument("--force", action="store_true")
    p.set_defaults(fn=cmd_init)
    p = sub.add_parser("preview", help="quarto preview that also re-renders when an included file is saved")
    p.add_argument("--to", help="html (fastest) or pdf; default: the first format in _quarto.yml")
    p.set_defaults(fn=None)
    a, extra = ap.parse_known_args(argv)
    if a.cmd == "preview":
        return cmd_preview(a, extra)
    if extra:
        ap.error(f"unrecognized arguments: {' '.join(extra)}")
    return a.fn(a)

"""Set an existing manuscript repository up for Scriptorium, preview it, and build
the stamped copy sent to coauthors. (`scriptorium new` scaffolds a fresh one.)

    scriptorium init --journal rsc [--data-dir outputs] [--python PATH] [--force]
    scriptorium preview [--to html|pdf] [extra quarto preview args]
    scriptorium send [--allow-dirty]

`init` writes scriptorium.toml (with the journal profile copied in, so the
paper does not depend on Scriptorium to build) and copies the figure helpers to
code/figlib.py if the paper has none. It changes nothing else; it prints the
_quarto.yml and .gitignore lines to add.

`preview` runs `quarto preview` on the root document and re-renders whenever a
file it includes is saved. Quarto's own preview watches only the root file, so
edits inside sections/*.qmd (prose or figure code) otherwise never show.

`send` renders the PDF to send a reviewer with the commit stamped in
the corner of every page, and keeps a copy under reviews/sent/ with its .tex.
When the annotated copy comes back, `scriptorium intake` reads the stamp and
anchors every comment against exactly the text the reviewer read, and
`scriptorium diff` marks every change since, against that same .tex.
"""

from __future__ import annotations

import argparse
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

from . import config as kitconfig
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


def quarto_python() -> str | None:
    try:
        r = subprocess.run(["quarto", "check", "jupyter"], capture_output=True, text=True, timeout=120)
    except (OSError, subprocess.TimeoutExpired):
        return None
    m = re.search(r"Path:\s*(\S+)", r.stdout + r.stderr)
    return m.group(1) if m else None


def cmd_init(a) -> int:
    repo = Path.cwd()
    cfg_path = kitconfig.config_path(repo)
    if cfg_path.exists() and not a.force:
        print(f"{cfg_path.name} exists; pass --force to rewrite it")
        return 1
    root = find_root()
    python = a.python or quarto_python() or sys.executable
    profile = kitconfig.profile(a.journal) if a.journal else {}
    cfg = {
        "root": str(root) if root else None,
        "reviews_dir": "reviews",
        "python": python,
        "journal": a.journal,
        "style_guide": a.style_guide,
        "figures": {"dir": "figures", "formats": ["pdf", "png"], "data_dirs": a.data_dir or [],
                    "lib": "code/figlib.py", "max_cell_seconds": 10},
        "journal_profile": profile,
    }
    cfg_path = repo / kitconfig.CONFIG_NAME
    cfg_path.write_text("# Scriptorium settings for this paper. See scriptorium/config.py for every key.\n\n"
                        + toml_dump(cfg) + "\n")
    print(f"wrote {cfg_path.name} (python: {python})")
    lib = repo / cfg["figures"]["lib"]
    if lib.exists():
        print(f"kept the existing {lib.relative_to(repo)}")
    else:
        lib.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(TEMPLATE, lib)
        print(f"copied the figure helpers to {lib.relative_to(repo)}")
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
    cmd = ["quarto", "preview", str(root.relative_to(repo))] + (["--to", a.to] if a.to else []) + extra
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


STAMP_TEX = texdiff.STAMP.replace("TEXT", "scriptorium build BUILD DAY")


def cmd_review_build(a) -> int:
    cfg = kitconfig.load()
    repo = Path(cfg["repo"])
    root = repo / (cfg.get("root") or find_root() or "manuscript.qmd")

    def git(*args: str) -> str:
        r = subprocess.run(["git", *args], cwd=repo, capture_output=True, text=True)
        if r.returncode != 0:
            raise SystemExit(f"git {' '.join(args)} failed: {r.stderr.strip()}")
        return r.stdout.strip()

    sha = git("rev-parse", "--short=10", "HEAD")
    dirty = bool(git("status", "--porcelain", "--untracked-files=no", "--", ".",
                     f":(exclude){cfg.get('reviews_dir', 'reviews')}"))  # ledger edits are not text edits
    if dirty and not a.allow_dirty:
        print("uncommitted changes: commit first, so the copy you send can be matched to its text exactly "
              "when it comes back (or pass --allow-dirty).")
        return 1
    tag = sha + ("+dirty" if dirty else "")
    day = time.strftime("%Y-%m-%d")
    header = repo / cfg["work_dir"] / "stamp.tex"
    header.parent.mkdir(exist_ok=True)
    header.write_text(STAMP_TEX.replace("BUILD", tag).replace("DAY", day))
    print(f"rendering {root.relative_to(repo)} with the stamp {tag} ...")
    tex, _ = texdiff.render(repo, root, ["-H", str(header)], python=cfg.get("python"))
    pdf = texdiff.output_dir(repo) / f"{root.stem}.pdf"
    sent = repo / cfg.get("reviews_dir", "reviews") / "sent"
    sent.mkdir(parents=True, exist_ok=True)
    dest = sent / f"{day}_{sha}.pdf"
    shutil.copy2(pdf, dest)
    # The .tex is the baseline `scriptorium diff` marks changes against. Kept, not
    # re-rendered later: a newer Quarto or template reflows text into false changes.
    shutil.copy2(tex, dest.with_suffix(".tex"))
    print(f"stamped review copy: {dest.relative_to(repo)} (build {tag})")
    print("render again without the stamp before submission; the stamp is only in this copy")
    return 0


def main(argv: list[str] | None = None, prog: str | None = None) -> int:
    ap = argparse.ArgumentParser(prog=prog, description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("init")
    p.add_argument("--journal", help="profile name: " + ", ".join(sorted(x.stem for x in kitconfig.PROFILES.glob("*.toml"))))
    p.add_argument("--data-dir", action="append", help="a folder of summary tables (repeatable)")
    p.add_argument("--python", help="the interpreter Quarto's kernel uses (default: from `quarto check`)")
    p.add_argument("--style-guide", help="path to the writing style guide the drafter follows")
    p.add_argument("--force", action="store_true")
    p.set_defaults(fn=cmd_init)
    p = sub.add_parser("send", aliases=["review-build"], help="render the stamped PDF to send a reviewer")
    p.add_argument("--allow-dirty", action="store_true", help="stamp even with uncommitted changes")
    p.set_defaults(fn=cmd_review_build)
    p = sub.add_parser("preview", help="quarto preview that also re-renders when an included file is saved")
    p.add_argument("--to", help="html (fastest) or pdf; default: the first format in _quarto.yml")
    p.set_defaults(fn=None)
    a, extra = ap.parse_known_args(argv)
    if a.cmd == "preview":
        return cmd_preview(a, extra)
    if extra:
        ap.error(f"unrecognized arguments: {' '.join(extra)}")
    return a.fn(a)

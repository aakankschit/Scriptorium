"""Per-paper settings, read from `scriptorium.toml` at the repository root.
Standard library only (Python 3.11+ for tomllib).

A paper set up by manuscript-kit has `manuscript-kit.toml` instead; it is read the
same way, and its working folder stays `.manuscript-kit/` so the paper's own copy
of figlib and the tools keep agreeing.

Every key is optional; a repository without the file gets the defaults below,
which match the layout `scriptorium new` scaffolds.

    root = "manuscript.qmd"          # the root document (default: found by its includes)
    si = "SI.qmd"                    # the Supporting Information (default: SI.qmd if it exists; "" for none)
    reviews_dir = "reviews"
    python = ".venv/bin/python"      # the interpreter Quarto's Jupyter kernel uses (relative: to the repo)
    journal = "rsc"                  # a profile in scriptorium's data/profiles/ folder
    style_guide = "~/path/guide.md"  # the writing guide the drafter agent follows

    [figures]
    dir = "figures"                  # where export() writes
    formats = ["pdf", "png"]         # always written; the journal's submission format is added
    data_dirs = ["outputs"]          # where load() looks for summary tables
    lib = "code/figlib.py"           # the paper's copy of the figure helpers
    max_cell_seconds = 10            # a figure cell slower than this is flagged

    [coauthors.WJ]                   # people you send versions to, by the initials comment IDs use
    name = "Willem Jespers"          # (the authors in _authors.yml are found without this)
    email = "w.jespers@example.org"

    [journal_profile]                # written by `scriptorium init`; overrides the named profile
    ...
"""

from __future__ import annotations

import copy
import tomllib
from pathlib import Path

CONFIG_NAME = "scriptorium.toml"
LEGACY_CONFIG_NAME = "manuscript-kit.toml"
CONFIG_NAMES = (CONFIG_NAME, LEGACY_CONFIG_NAME)
WORK_DIR = ".scriptorium"
LEGACY_WORK_DIR = ".manuscript-kit"

PACKAGE_DATA = Path(__file__).resolve().parent / "data"
PROFILES = PACKAGE_DATA / "profiles"

DEFAULTS: dict = {
    "root": None,
    "si": None,
    "reviews_dir": "reviews",
    "python": None,
    "journal": None,
    "style_guide": None,
    "figures": {
        "dir": "figures",
        "formats": ["pdf", "png"],
        "data_dirs": [],
        "lib": "code/figlib.py",
        "max_cell_seconds": 10,
    },
    "coauthors": {},
}


def find_repo(start: Path | None = None) -> Path:
    """The nearest folder at or above `start` holding a config or a Quarto project."""
    here = (start or Path.cwd()).resolve()
    for p in (here, *here.parents):
        if any((p / n).exists() for n in CONFIG_NAMES):
            return p
    for p in (here, *here.parents):
        if (p / "_quarto.yml").exists():
            return p
    return here


def config_path(repo: Path) -> Path:
    """The paper's config file: scriptorium.toml, else a legacy manuscript-kit.toml,
    else where scriptorium.toml would go."""
    for n in CONFIG_NAMES:
        if (repo / n).exists():
            return repo / n
    return repo / CONFIG_NAME


def work_dir_name(repo: Path) -> str:
    """`.scriptorium`, or `.manuscript-kit` for a paper still on the legacy config."""
    legacy = (repo / LEGACY_CONFIG_NAME).exists() and not (repo / CONFIG_NAME).exists()
    return LEGACY_WORK_DIR if legacy else WORK_DIR


def profile(name: str | None) -> dict:
    if not name:
        return {}
    path = Path(name) if name.endswith(".toml") else PROFILES / f"{name}.toml"
    if not path.exists():
        raise SystemExit(f"error: no journal profile {name!r} (looked for {path})")
    return tomllib.loads(path.read_text())


def merge(base: dict, over: dict) -> dict:
    out = copy.deepcopy(base)
    for k, v in over.items():
        out[k] = merge(out[k], v) if isinstance(v, dict) and isinstance(out.get(k), dict) else v
    return out


def resolve_python(repo: Path, python: str | None) -> str | None:
    """A configured interpreter path, made absolute: `~` expanded, and a relative
    path such as `.venv/bin/python` taken from the repository root. A bare command
    name (`python3`) is left for PATH lookup."""
    if not python:
        return None
    p = Path(python).expanduser()
    if p.is_absolute() or len(p.parts) == 1:
        return str(p)
    return str(repo / p)


def load(start: Path | None = None) -> dict:
    """Defaults, overlaid with the repository's file, with the journal profile resolved
    into `journal_profile` (the named profile, overlaid with any local table)."""
    repo = find_repo(start)
    cfg = copy.deepcopy(DEFAULTS)
    path = config_path(repo)
    if path.exists():
        cfg = merge(cfg, tomllib.loads(path.read_text()))
    cfg["journal_profile"] = merge(profile(cfg.get("journal")), cfg.get("journal_profile") or {})
    cfg["python"] = resolve_python(repo, cfg.get("python"))
    cfg["repo"] = str(repo)
    cfg["work_dir"] = work_dir_name(repo)
    return cfg


def main(argv: list[str] | None = None) -> int:
    import json
    print(json.dumps(load(), indent=1))
    return 0

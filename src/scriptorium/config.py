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
    python = ".venv/bin/python"      # the interpreter that runs the paper's code cells: a path (relative: to
                                     # the repo), "uv" (the paper's .venv), "conda:NAME" or "conda:/its/folder".
                                     # Default: chosen automatically (see pyenv.automatic)
    journal = "jctc"                 # a journal (scriptorium's data/journals/), a publisher's profile
                                     # (data/profiles/: acs, rsc, generic), or the path of a .toml of your own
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
import os
import tomllib
from pathlib import Path

CONFIG_NAME = "scriptorium.toml"
LEGACY_CONFIG_NAME = "manuscript-kit.toml"
CONFIG_NAMES = (CONFIG_NAME, LEGACY_CONFIG_NAME)
WORK_DIR = ".scriptorium"
LEGACY_WORK_DIR = ".manuscript-kit"

PACKAGE_DATA = Path(__file__).resolve().parent / "data"
PROFILES = PACKAGE_DATA / "profiles"   # a publisher's figure sizes, dpi and citation style
JOURNALS = PACKAGE_DATA / "journals"   # a journal: its publisher's profile, and how it is typeset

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


def settings_dir() -> Path:
    """The author's own settings folder, where the Google sign-in is kept too
    (gdocs.config_dir): never in a paper. $SCRIPTORIUM_CONFIG_DIR names another, which
    is how the tests stay out of the real one."""
    if os.environ.get("SCRIPTORIUM_CONFIG_DIR"):
        return Path(os.environ["SCRIPTORIUM_CONFIG_DIR"])
    return Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config") / "scriptorium"


def personal_journals_dir() -> Path:
    """Where the author's own journals are kept, for every paper on this computer:
    one <name>.toml each (`scriptorium journal add` writes them)."""
    return settings_dir() / "journals"


def profile_names() -> list[str]:
    """Every profile that ships with Scriptorium: the publishers', then the journals'."""
    return [p.stem for folder in (PROFILES, JOURNALS) for p in sorted(folder.glob("*.toml"))]


def profile_path(name: str, base: Path | None = None) -> Path:
    """Where a profile is defined: the path of a .toml (from `base`, else the current
    folder), else the publisher's profile or the journal of that name: one that
    ships, else one of the author's own (personal_journals_dir)."""
    if name.endswith(".toml"):
        p = Path(name).expanduser()
        return p if p.is_absolute() else (base or Path.cwd()) / p
    for folder in (PROFILES, JOURNALS, personal_journals_dir()):
        if (folder / f"{name}.toml").exists():
            return folder / f"{name}.toml"
    return PROFILES / f"{name}.toml"


def profile(name: str | None, base: Path | None = None) -> dict:
    """The profile called `name`, with whatever it `extends` filled in underneath it:
    a journal says only what it adds to its publisher's profile. `extends` names
    another profile, or a .toml beside the file that says it. A file that cannot be
    read, is not TOML, or names what it extends with anything but a string is an
    error (SystemExit), as a profile that is not there is."""
    if not name:
        return {}
    if not isinstance(name, str):
        raise SystemExit(f"error: `journal` names a journal by its key or a .toml file's path, in quotes; not {name!r}")
    seen: list[Path] = []

    def read(n: str, base: Path | None) -> dict:
        path = profile_path(n, base)
        if not path.exists():
            hint = "" if n.endswith(".toml") else (
                f". The publishers' profiles and the journals that ship are: {', '.join(profile_names())}; a "
                f"journal of your own is a file in {personal_journals_dir()} (`scriptorium journal add`)")
            raise SystemExit(f"error: no journal profile {n!r} (looked for {path}){hint}")
        if path.resolve() in seen:
            raise SystemExit(f"error: journal profiles extend each other in a circle: {path.name}")
        seen.append(path.resolve())
        try:
            own = tomllib.loads(path.read_text())
        except (tomllib.TOMLDecodeError, UnicodeDecodeError) as e:
            raise SystemExit(f"error: {path} is not valid TOML ({e})") from e
        except OSError as e:
            raise SystemExit(f"error: {path} cannot be read ({e})") from e
        parent = own.pop("extends", None)
        if parent is not None and not isinstance(parent, str):
            raise SystemExit(f"error: `extends` in {path} names what it builds on (a publisher's profile, a journal's "
                             f"key or a .toml file) in quotes; not {parent!r}")
        return merge(read(parent, path.parent), own) if parent else own

    return read(name, base)


# How a paper whose journal is not on this computer is put right: as the command line
# says it, and as the desktop app's window does (`scriptorium serve` answers with the second).
MISSING_JOURNAL_FIX = "Add it here (`scriptorium journal add`), or choose another (`scriptorium journal use`)"
MISSING_JOURNAL_FIX_IN_APP = ("Add it in Journals… (at the foot of the PDF tab's format menu), or choose another "
                              "journal there")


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


def load(start: Path | None = None, strict: bool = True) -> dict:
    """Defaults, overlaid with the repository's file, with the journal profile resolved
    into `journal_profile` (the named profile, overlaid with any local table). A
    journal that cannot be read is an error, unless `strict` is false: then the
    paper's own table stands alone and `journal_problem` says what is wrong (a paper
    may name a journal of its author's own, which a coauthor's computer lacks)."""
    repo = find_repo(start)
    cfg = copy.deepcopy(DEFAULTS)
    path = config_path(repo)
    if path.exists():
        cfg = merge(cfg, tomllib.loads(path.read_text()))
    try:
        named = profile(cfg.get("journal"), repo)
    except SystemExit as e:
        if strict:
            raise
        named = {}
        cfg["journal_problem"] = str(e).removeprefix("error: ")
    cfg["journal_profile"] = merge(named, cfg.get("journal_profile") or {})
    # `python` is always the interpreter's path, so that every caller runs the same one.
    # How it was written and why it was chosen are kept beside it, for the app to show.
    from . import pyenv
    choice = pyenv.resolve(repo, cfg.get("python"))
    cfg.update(python=choice["python"], python_setting=choice["setting"], python_source=choice["source"],
               python_why=choice["why"])
    cfg["repo"] = str(repo)
    cfg["work_dir"] = work_dir_name(repo)
    return cfg


def main(argv: list[str] | None = None) -> int:
    import json
    print(json.dumps(load(), indent=1))
    return 0

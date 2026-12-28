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

    [coauthors.JS]                   # people you send versions to, by the initials comment IDs use
    name = "John Smith"          # (the authors in _authors.yml are found without this)
    email = "js@example.org"
    github = "jsmith"            # their GitHub login: issues are assigned to it (the app writes this for you;
                                 # a coauthor found only in _authors.yml gets a [coauthors.X] table with just this)

    [journal_profile]                # written by `scriptorium init`; overrides the named profile
    ...

    [zotero]                         # references from the Zotero app on this computer (refs.py)
    library = "group:123456"         # "user" for My Library; searched first, and where Refresh looks first
    collection = "ABCD2345"          # optional: Refresh adds this collection's items
    exporter = "better-bibtex"       # or "zotero"; written the first time references are taken from Zotero
"""

from __future__ import annotations

import copy
import json
import os
import sys
import re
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
BUILTIN_DATA = Path(__file__).resolve().parent / "builtin"
BUILTIN_AGENTS = BUILTIN_DATA / "agents"
BUILTIN_RULES = BUILTIN_DATA / "rules"

DEFAULTS: dict = {
    "root": None,
    "si": None,
    "reviews_dir": "reviews",
    "python": None,
    "journal": None,
    "style_guide": None,
    "agent": None,
    "agents_dir": "agents",
    "rules_dir": "rules",
    "figures": {
        "dir": "figures",
        "formats": ["pdf", "png"],
        "data_dirs": [],
        "lib": "code/figlib.py",
        "max_cell_seconds": 10,
    },
    "coauthors": {},
    # references from the Zotero app on this computer (refs.py): the library searched
    # first ("user" or "group:<id>"), a collection Refresh adds, and how entries are exported
    "zotero": {"library": None, "collection": None, "exporter": None},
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


def config_dir() -> Path:
    """The author's own settings folder, where the Google sign-in is kept too
    (gdocs.config_dir): never in a paper. $SCRIPTORIUM_CONFIG_DIR names another, which
    is how the tests stay out of the real one."""
    if os.environ.get("SCRIPTORIUM_CONFIG_DIR"):
        return Path(os.environ["SCRIPTORIUM_CONFIG_DIR"])
    base = os.environ.get("XDG_CONFIG_HOME")
    if not base and sys.platform == "win32":
        base = os.environ.get("APPDATA")
    return Path(base or Path.home() / ".config") / "scriptorium"


def settings_dir() -> Path:
    return config_dir()


def personal_journals_dir() -> Path:
    """Where the author's own journals are kept, for every paper on this computer:
    one <name>.toml each (`scriptorium journal add` writes them)."""
    return settings_dir() / "journals"


def personal_agents_dir() -> Path:
    """Where the author's own writing agents live, shared across every paper on this computer."""
    return settings_dir() / "agents"


def personal_rules_dir() -> Path:
    """Where the author's own reusable writing rulesets live, shared across every paper."""
    return settings_dir() / "rules"


def paper_agents_dir(repo: Path, cfg: dict | None = None) -> Path:
    """Where per-paper custom agents live inside `repo` (default: `agents/`)."""
    rel = (cfg or {}).get("agents_dir") or "agents"
    p = Path(str(rel)).expanduser()
    return p if p.is_absolute() else repo / p


def paper_rules_dir(repo: Path, cfg: dict | None = None) -> Path:
    """Where per-paper custom rulesets live inside `repo` (default: `rules/`)."""
    rel = (cfg or {}).get("rules_dir") or "rules"
    p = Path(str(rel)).expanduser()
    return p if p.is_absolute() else repo / p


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
            own = tomllib.loads(path.read_text(encoding="utf-8"))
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
        cfg = merge(cfg, tomllib.loads(path.read_text(encoding="utf-8")))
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


# ---------------------------------------------------------------------------
# Writing one table of the settings file
# ---------------------------------------------------------------------------

_KEY_PART = r"""(?:[A-Za-z0-9_-]+|"(?:[^"\\]|\\.)*"|'[^']*')"""
_DOTTED = _KEY_PART + r"(?:\s*\.\s*" + _KEY_PART + r")*"
TABLE_LINE = re.compile(r"^\s*\[\s*(" + _DOTTED + r")\s*\]\s*(?:#.*)?$")
KEY_VALUE_LINE = re.compile(r"^(\s*(" + _DOTTED + r")\s*=\s*)")
BARE_NAME = re.compile(r"[A-Za-z0-9_-]+")


def _key_parts(dotted: str) -> list[str]:
    """A dotted TOML key (`a."b c".d`), each part without its quotes."""
    parts = []
    for m in re.finditer(_KEY_PART, dotted):
        p = m.group()
        parts.append(json.loads(p) if p.startswith('"') else p[1:-1] if p.startswith("'") else p)
    return parts


def _comment_at(line: str, i: int) -> int | None:
    """Where the comment of a one-line TOML statement starts, looking from `i` (None: it has none)."""
    while i < len(line):
        if line.startswith(('"""', "'''"), i):
            end = line.find(line[i:i + 3], i + 3)
            i = len(line) if end < 0 else end + 3
            continue
        ch = line[i]
        if ch == "#":
            return i
        if ch in "\"'":
            i += 1
            while i < len(line) and line[i] != ch:
                i += 2 if ch == '"' and line[i] == "\\" else 1
        i += 1
    return None


def _lookup(data: dict, path: list[str]):
    """The value at `path` in parsed TOML (None when it is not there); an in-between value that is not a table
    is refused, as the table cannot be written under it."""
    node = data
    for i, part in enumerate(path):
        if not isinstance(node, dict):
            raise SystemExit(f"error: `{'.'.join(path[:i])}` in the settings file is not a table; change it by hand")
        node = node.get(part)
        if node is None:
            return None
    return node


def _pruned(data: dict, path: list[str]) -> dict:
    """`data` without the table at `path`, and without the parents that leaves empty (so that adding a table
    under a parent that was not there compares equal)."""
    out = copy.deepcopy(data)
    chain = [out]
    for part in path[:-1]:
        nxt = chain[-1].get(part)
        if not isinstance(nxt, dict):
            return out
        chain.append(nxt)
    chain[-1].pop(path[-1], None)
    for parent, part in zip(reversed(chain[:-1]), reversed(path[:-1])):
        if not parent.get(part):
            parent.pop(part, None)
    return out


def edit_table(text: str, table: str, values: dict[str, str | None]) -> str:
    """`text` (a settings file) with the table `[table]` (or `[a.b]`, a table inside a table, as
    `coauthors.JS`) holding each key of `values`:
    a string is written `key = "value"`, None takes the key out. Every other line stays
    byte for byte as it was, comments included; a table that is not there yet is added
    at the end, and one left with no keys loses its header too. The standard library
    reads TOML but cannot write it, so this is an edit of the text (as
    pyenv.edit_python_key's is), checked by reading both versions: anything but those
    keys differing is refused. Text that is not TOML is refused before anything."""
    try:
        before = tomllib.loads(text)
    except tomllib.TOMLDecodeError as e:
        raise SystemExit(f"error: the settings file does not parse ({e}); fix it first") from e
    path = table.split(".")
    if not all(BARE_NAME.fullmatch(part) for part in path):
        raise SystemExit(f"error: {table!r} is not a table name this can write")
    for k, v in values.items():
        if not isinstance(k, str) or not BARE_NAME.fullmatch(k):
            raise SystemExit(f"error: {k!r} is not a key name this can write")
        if v is not None and not isinstance(v, str):
            raise SystemExit(f"error: the value of {k} is a string, or nothing to take it out")
    old = _lookup(before, path)
    if old is not None and not isinstance(old, dict):
        raise SystemExit(f"error: `{table}` in the settings file is not a table; change it by hand")
    from .pyenv import _scan   # the same reading of multi-line strings and arrays as edit_python_key's

    eol = "\r\n" if "\r\n" in text else "\n"
    lines = re.findall(r"[^\n]*\n|[^\n]+$", text)
    headers: list[tuple[int, list[str] | None]] = []    # (line, the table's name; None for [[...]])
    keys: list[tuple[int, int, list[str], int]] = []    # (first line, last line, key, the header above or -1)
    state: list = [None, 0]
    current, i = -1, 0
    while i < len(lines):
        body = lines[i].rstrip("\r\n")
        if state == [None, 0]:
            if body.lstrip().startswith("["):
                m = TABLE_LINE.match(body) if not body.lstrip().startswith("[[") else None
                headers.append((i, _key_parts(m.group(1)) if m else None))
                current = i
            else:
                km = KEY_VALUE_LINE.match(body)
                if km:
                    end = i
                    _scan(body, state)
                    while state != [None, 0] and end + 1 < len(lines):
                        end += 1
                        _scan(lines[end].rstrip("\r\n"), state)
                    keys.append((i, end, _key_parts(km.group(2)), current))
                    i = end + 1
                    continue
        _scan(body, state)
        i += 1

    def quoted(v: str) -> str:
        return json.dumps(v, ensure_ascii=False).replace("\x7f", "\\u007f")

    own = next((h for h, parts in headers if parts == path), None)
    old = old or {}
    replace: dict[int, str] = {}     # line -> its new text ("" takes it out)
    insert: list[str] = []           # new key lines, for the end of the table
    if own is None:
        insert = [f"{k} = {quoted(v)}{eol}" for k, v in values.items() if v is not None]
        if not insert:
            return text
        base = list(lines)
        while base and not base[-1].strip():
            base.pop()
        if base and not base[-1].endswith("\n"):
            base[-1] += eol
        out = "".join(base) + (eol if base else "") + f"[{table}]{eol}" + "".join(insert)
    else:
        mine = [(s, e, parts) for s, e, parts, h in keys if h == own]
        removed = False
        for k, v in values.items():
            at = next(((s, e) for s, e, parts in mine if parts == [k]), None)
            if at is None:
                if v is not None:
                    insert.append(f"{k} = {quoted(v)}{eol}")
                continue
            s, e = at
            if v is None:
                for n in range(s, e + 1):
                    replace[n] = ""
                removed = True
            elif old.get(k) != v:
                first = lines[s].rstrip("\r\n")
                prefix = KEY_VALUE_LINE.match(first).group(1)
                ending = lines[e][len(lines[e].rstrip("\r\n")):] or eol
                comment = _comment_at(first, len(prefix)) if s == e else None
                tail = first[len(first[:comment].rstrip()):] if comment is not None else ""
                replace[s] = prefix + quoted(v) + tail + ending
                for n in range(s + 1, e + 1):
                    replace[n] = ""
        left = [x for x in mine if replace.get(x[0]) != ""]
        if removed and not left and not insert:
            replace[own] = ""
        after_line = max([e for s, e, _ in left] or [own])
        out_lines = []
        for n, line in enumerate(lines):
            out_lines.append(replace.get(n, line))
            if n == after_line and insert:
                if not out_lines[-1].endswith("\n"):
                    out_lines[-1] += eol
                out_lines += insert
        out = "".join(out_lines)
    if out == text:
        return text
    want = dict(old)
    for k, v in values.items():
        if v is None:
            want.pop(k, None)
        else:
            want[k] = v
    try:
        after = tomllib.loads(out)
    except tomllib.TOMLDecodeError:
        after = None
    if after is None or (_lookup(after, path) or {}) != want or _pruned(after, path) != _pruned(before, path):
        raise SystemExit(f"error: could not change [{table}] in the settings file without touching something else; "
                         "change it by hand")
    return out


def main(argv: list[str] | None = None) -> int:
    print(json.dumps(load(), indent=1))
    return 0

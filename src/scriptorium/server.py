"""`scriptorium serve`: the package over JSON-RPC 2.0, for the desktop app.

One JSON object per line on stdin, one per line on stdout:

    -> {"jsonrpc": "2.0", "id": 1, "method": "paper.open"}
    <- {"jsonrpc": "2.0", "id": 1, "result": {...}}

The server works in the paper's folder for its whole life, so the code the CLI
runs from that folder (the ledger, the include walk) is reused unchanged. Its own
stdout carries only the protocol: anything the reused code prints goes to stderr.
A handler that ends in `SystemExit`, as the CLI's error paths do, answers with an
error instead of ending the server.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import threading
import traceback
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Callable

from . import __version__
from . import config as kitconfig
from . import ledger as L
from . import pyenv
from . import sends
from ._fs import rel_posix
from .project import INCLUDE_RE

PARSE_ERROR = -32700
INVALID_REQUEST = -32600
METHOD_NOT_FOUND = -32601
INTERNAL_ERROR = -32603
COMMAND_ERROR = -32000   # the reused code gave up with a message (SystemExit)

# Folders that never hold the paper's own sources.
SKIP_DIRS = {"_output", "_site", "_book", "_freeze", "_extensions", "node_modules", "__pycache__"}
# Top-level files worth opening beside the sources.
SUPPORT_FILES = ("_quarto.yml", "references.bib", kitconfig.CONFIG_NAME, kitconfig.LEGACY_CONFIG_NAME)

METHODS: dict[str, tuple[Callable[[dict], Any], bool]] = {}
UNLOCKED: set[Callable[[dict], Any]] = set()   # slow methods that do not take their turn at the paper
# The reused code shares one working folder and one ledger: one handler at a time works on them.
WORK_LOCK = threading.Lock()


def method(name: str, slow: bool = False, locked: bool = True):
    """Register a handler. A `slow` one runs on the thread pool, so it does not hold
    up the quick ones behind it. One that is not `locked` does not wait its turn at
    the paper either: it writes nothing, or it takes WORK_LOCK itself, only around its
    own writes (a call to Google, around its reads and writes of the ledger; env.set,
    around its write of the settings file)."""
    def register(fn: Callable[[dict], Any]):
        METHODS[name] = (fn, slow)
        if slow and not locked:
            UNLOCKED.add(fn)
        return fn
    return register


# ---------------------------------------------------------------------------
# The paper
# ---------------------------------------------------------------------------

def include_tree(doc: Path, repo: Path) -> list[dict]:
    """`doc` and every file it includes, depth first, each once: its path from the
    repository, how deep it is nested, and the line of the include that pulls it in."""
    out: list[dict] = []
    seen: set[Path] = set()

    def walk(p: Path, depth: int, line: int | None) -> None:
        p = p.resolve()
        if p in seen or not p.exists():
            return
        seen.add(p)
        try:
            rel = p.relative_to(repo).as_posix()
        except ValueError:
            return   # an include from outside the repository: not ours to edit
        out.append({"path": rel, "depth": depth, "include_line": line})
        for n, text in enumerate(p.read_text(errors="ignore", encoding="utf-8").splitlines(), 1):
            for m in INCLUDE_RE.finditer(text):
                walk(p.parent / m.group(1), depth + 1, n)

    walk(doc, 0, None)
    return out


def other_sources(repo: Path, listed: set[str]) -> list[str]:
    """Sources the documents do not include: .qmd files up to one folder down, and
    the support files at the top."""
    found: list[str] = []
    for pattern in ("*.qmd", "*/*.qmd"):
        for p in sorted(repo.glob(pattern)):
            rel = p.relative_to(repo)
            if any(part.startswith(".") or part in SKIP_DIRS for part in rel.parts):
                continue
            if rel.as_posix() not in listed:
                found.append(rel.as_posix())
    found += [n for n in SUPPORT_FILES if (repo / n).exists()]
    return found


def plugin_dir() -> str | None:
    """The Claude Code plugin's folder, when this package runs from a checkout that has
    it beside the sources. The app loads it for a chat if the author's settings do not."""
    plugin = Path(__file__).resolve().parents[2] / "plugin"
    return str(plugin) if (plugin / ".claude-plugin" / "plugin.json").exists() else None


def settings() -> dict:
    """The paper's settings, as every method here reads them: a journal that cannot be
    read (a paper may name one of its author's own, which a coauthor's computer lacks)
    does not stop a method that has no use for the journal's sizes. `journal_problem`
    is then in the settings, and paper.open, doctor and the list of formats say what is
    wrong."""
    return kitconfig.load(strict=False)


@method("ping")
def ping(_: dict) -> dict:
    return {"version": __version__, "cwd": os.getcwd()}


@method("paper.open")
def paper_open(_: dict) -> dict:
    """The paper as the app shows it: its documents (the manuscript, then the SI),
    each with the files it includes in order, the other sources, and the settings.
    `journal_problem` is null, or what is wrong with the journal the paper names (it
    is not on this computer): the paper opens all the same."""
    from . import doctor as checks
    cfg = settings()
    repo = Path(cfg["repo"]).resolve()
    root = sends.root_document(cfg, repo)
    docs = []
    listed: set[str] = set()
    for doc in sends.documents(cfg, repo, root):
        files = include_tree(doc, repo)
        if not files:
            continue
        listed.update(f["path"] for f in files)
        docs.append({"path": files[0]["path"], "title": sends.title_of(doc, root), "files": files})
    return {
        "version": __version__,
        "repo": str(repo),
        "name": repo.name,
        "title": sends.paper_title(repo, root) if root.exists() else repo.name,
        "work_dir": cfg["work_dir"],
        "documents": docs,
        "others": other_sources(repo, listed),
        "python": cfg.get("python"),
        # the paper's Python as far as its files say, with nothing run: `env.current` checks it
        "env": pyenv.describe(cfg),
        "reviews_dir": cfg.get("reviews_dir") or "reviews",
        "plugin_dir": plugin_dir(),
        "has_config": kitconfig.config_path(repo).exists(),
        "empty": not any(p.name != ".DS_Store" for p in repo.iterdir()),
        "journal_problem": checks.journal_problem(cfg),
        "config": {k: v for k, v in cfg.items() if k not in ("journal_profile", "journal_problem")},
    }


@method("paper.init")
def paper_init(p: dict) -> dict:
    """Write Scriptorium's settings and figure helpers into the open paper."""
    from . import kit
    return kit.init_paper(Path(settings()["repo"]), journal=p.get("journal") or None,
                          data_dirs=list(p.get("data_dirs") or []), python=p.get("python") or None,
                          force=bool(p.get("force")))


# ---------------------------------------------------------------------------
# The paper's Python, its figure cells, and its checks
# ---------------------------------------------------------------------------

@method("env.current", slow=True, locked=False)
def env_current(p: dict) -> dict:
    """The paper's Python, with what it has of what the paper needs. The interpreter is
    run once to find out, unless `check` is false."""
    return pyenv.describe(settings(), check=p.get("check") is not False)


@method("env.list", slow=True, locked=False)
def env_list(_: dict) -> dict:
    """The environments on this computer to choose from, in groups."""
    return pyenv.environments(settings())


@method("env.set", slow=True, locked=False)
def env_set(p: dict) -> dict:
    """Write the choice of Python into the paper's settings: `python` is `uv`,
    `conda:NAME`, an interpreter's path, or empty for the automatic choice. Returns
    the Python now in use, checked. Only the writing waits its turn at the paper: the
    check runs the interpreter (up to 30 seconds), and is made as env.current makes it,
    without holding up the requests behind it."""
    value = p.get("python")
    if value is not None and not isinstance(value, str):
        raise SystemExit("error: python is a string, or nothing for the automatic choice")
    with WORK_LOCK:
        pyenv.set_python(Path(settings()["repo"]), value)
    return pyenv.describe(settings(), check=True)


def _cell_view(c) -> dict:
    return {"start": c.start, "end": c.end, "lang": c.lang, "label": c.label, "setup": c.is_setup}


def _source(p: dict) -> Path:
    """The file a request names, which must be one of the paper's."""
    repo = Path(settings()["repo"]).resolve()
    file = (repo / _one(p, "file", str)).resolve()
    if not file.is_relative_to(repo) or not file.is_file():
        raise SystemExit(f"error: {p['file']} is not a file of this paper")
    return file


@method("fig.list")
def fig_list(p: dict) -> list[dict]:
    """The code cells of `file`, in order: the lines of their fences, their label, and
    whether they are a setup cell."""
    from . import cells
    return [_cell_view(c) for c in cells.cells(_source(p))]


@method("fig.run", slow=True, locked=False)
def fig_run(p: dict) -> dict:
    """Run the cell labelled `label` in `file`, as `scriptorium fig run` does (`dpi`
    as its --dpi). The answer has `images`, the pictures' paths from the paper's
    folder; a cell that fails answers too, with `error` and the end of its traceback
    in `tail`. A figure is not drawn at sizes that would be a guess: when the paper
    has no figure sizes of its own and the journal they would come from cannot be
    read, the answer is that error."""
    from . import doctor as checks
    from . import run_cell
    cfg = settings()
    wrong = checks.journal_problem(cfg)
    if wrong and not (cfg.get("journal_profile") or {}).get("figure"):
        raise SystemExit(f"error: {wrong}. This paper's figure sizes come from that journal (it has none of its own "
                         f"in {kitconfig.CONFIG_NAME}), so the figure was not drawn: at the default sizes it would "
                         "be the wrong width")
    repo = Path(cfg["repo"]).resolve()
    label = _one(p, "label", str)
    try:
        res = run_cell.run(_source(p), label, cfg=cfg, cwd=repo, dpi=int(p.get("dpi") or 150))
    except LookupError as e:
        raise SystemExit(f"error: {e}") from e
    res["python"] = cfg.get("python")
    if res.get("tail"):
        res["tail"] = run_cell.paper_frames(res["tail"])
    res["images"] = [Path(f).resolve().relative_to(repo).as_posix() for f in res.get("figures", [])
                     if Path(f).resolve().is_relative_to(repo)]
    return res


@method("doctor", slow=True, locked=False)
def doctor(_: dict) -> dict:
    """The paper's setup, checked as `scriptorium doctor` does: every finding, with
    what it is about. The Python is left out: `env.current` is the app's view of it.
    `cells` says whether the paper has Python cells yet; until it does, what is said
    about figure cells is advice for later."""
    from . import doctor as checks
    cfg = settings()
    rep = checks.run_checks(cfg, checks.Report(quiet=True), python=False)
    return {"items": rep.items, "cells": pyenv.needs(cfg)["cells"]}


# ---------------------------------------------------------------------------
# Journal formats
# ---------------------------------------------------------------------------

@method("format.list", slow=True, locked=False)
def format_list(_: dict) -> list[dict]:
    """What the paper can be rendered in: its own preprint PDF, then each journal in
    each layout it has, with the paper's journal marked (`own`, or `family` for a
    journal of the publisher it names), the layout a bundle is built in (`sends`), and
    the TeX files a format lacks on this computer (`missing`; `available` is false
    then). When present, `fetch_template` is the name accepted by journal.template.fetch."""
    from . import formats
    return formats.formats(settings())


@method("format.prepare", slow=True, locked=False)
def format_prepare(p: dict) -> dict:
    """Make `folder`, the app's own copy of the paper, ready to be rendered as `format`
    (an id from format.list; `layout` picks a journal's other layout). The answer's
    `documents` say what to run: `quarto render <path> <args...>` in that folder gives
    the PDF at `output`. Everything it writes is under the folder's `_extensions/`."""
    from . import formats
    return formats.prepare(_one(p, "folder", str), _one(p, "format", str), settings(), layout=p.get("layout"))


@method("export.run", slow=True, locked=False)
def export_run(p: dict) -> dict:
    """Build the bundle `journal` is sent (minutes: the cells run) in `out`, a folder
    outside the paper; `layout` is the one the journal is sent unless given, and
    `zip` false leaves out the .zip. A bundle that does not compile on its own
    answers with an error that quotes the LaTeX log."""
    from . import formats
    return formats.export(p.get("journal"), _one(p, "out", str), layout=p.get("layout"),
                          cfg=settings(), zip=p.get("zip") is not False)


# ---------------------------------------------------------------------------
# Journals of the author's own
# ---------------------------------------------------------------------------

@method("journal.list", slow=True, locked=False)
def journal_list(_: dict) -> dict:
    """Every journal there is: `journals`, each with its `key`, names, `origin`
    (shipped, personal, or the paper's own file), `source`, whether it is the paper's
    (`own`), how it is typeset, whether it can be on this computer (`available`, with
    `missing` TeX files) and what is wrong with a definition that cannot be used
    (`problem`); `folder`, the author's own folder of journals; and `paper`, what the
    paper's settings name. When present, `fetch_template` is the name accepted by journal.template.fetch."""
    from . import journals
    return journals.listing()


@method("journal.acs", slow=True, locked=False)
def journal_acs(_: dict) -> dict:
    """Every ACS journal the installed achemso class knows, to add one from: its
    `code`, `name` (abbreviated, as achemso has it), whether its sections are
    `numbered`, the manuscript `types` it takes, and its `key` when it is a journal
    already. Without achemso: none, and `problem` says so."""
    from . import journals
    return journals.acs()


@method("journal.template.fetch", slow=True, locked=False)
def journal_template_fetch(p: dict) -> dict:
    """Download and keep a publisher's template after the author requests it."""
    from . import formats
    return formats.fetch_template(_one(p, "name", str))


@method("journal.add", slow=True, locked=False)
def journal_add(p: dict) -> dict:
    """Add a journal to the author's own folder, from exactly one of: `acs` (an achemso
    code), `rsc` or `springer` (a journal name), `file` (a .toml written by hand), `extension` (a
    folder holding a Quarto format extension; or `org/name` on GitHub, which is
    downloaded with `quarto add` only when `fetch` is true). `to` names the format to
    render when an extension gives a choice. `reference_style` selects the Springer class option.
    `key`, `name` and `short_name` say what it is called; `replace` true takes the place of one already there. The answer is
    its `key`, its file (`source`), the `journal` as journal.list gives it, and
    `notes` worth showing."""
    from . import journals
    words = {k: p.get(k) for k in ("acs", "rsc", "springer", "reference_style", "file", "extension", "to", "key", "name", "short_name")}
    if any(v is not None and not isinstance(v, str) for v in words.values()):
        raise SystemExit("error: " + ", ".join(words) + " are strings")
    return journals.add(**words, fetch=p.get("fetch") is True, replace=p.get("replace") is True)


@method("journal.remove", slow=True, locked=False)
def journal_remove(p: dict) -> dict:
    """Take the journal `key` out of the author's own folder (a journal that ships, or
    the paper's own file, is refused). The answer lists what was `removed`."""
    from . import journals
    return journals.remove(_one(p, "key", str))


@method("journal.use", slow=True)
def journal_use(p: dict) -> dict:
    """Make `journal` the paper's own: one line of its settings file, and nothing else
    there. `journal` is a key from journal.list, a publisher's profile, a .toml of
    the paper's, or empty for none. The paper's figure cells read their sizes from
    the paper's own settings, so they follow only when `figure_sizes` is true; either
    way `figure` says the paper's sizes, the journal's, and where they differ
    (`kept`), and `notes` say it in words."""
    from . import journals
    value = p.get("journal")
    if value is not None and not isinstance(value, str):
        raise SystemExit("error: journal is a string, or nothing for none")
    return journals.use(value, figure_sizes=p.get("figure_sizes") is True)


# ---------------------------------------------------------------------------
# References, and the Zotero app on this computer
# ---------------------------------------------------------------------------

@method("refs.list")
def refs_list(_: dict) -> dict:
    """The paper's references as its .bib files have them: `files`, `target` (where
    references are added), `entries`, `duplicates`, `problems`, and `link`, the Zotero
    library and collection the paper is linked to. Zotero is not asked."""
    from . import refs
    cfg = settings()
    return {**refs.index(cfg), "link": refs.link_of(cfg)}


@method("zotero.status", slow=True, locked=False)
def zotero_status(_: dict) -> dict:
    """Whether Zotero can be read (`state`: ok, closed, off, old, error, with a
    `message` to show), its version, Better BibTeX's, its libraries; the paper's
    `link`, and its `exporter` (what it would be when the paper has none yet)."""
    from . import refs, zotero
    cfg = settings()
    st = zotero.Zotero().status()
    own = refs.link_of(cfg)
    exporter = own["exporter"] or (None if st["state"] != "ok" else
                                   "better-bibtex" if st["better_bibtex"] else "zotero")
    return {**st, "link": own, "exporter": exporter}


@method("zotero.search", slow=True, locked=False)
def zotero_search(p: dict) -> list[dict]:
    """Zotero's items for `q` (every word in the title, creators, year or citation key),
    from each library in turn, the linked one first (or only `library`); at most `limit`
    (25). Each has `library_name`, and `in_paper`: its key is one of the paper's."""
    from . import refs, zotero
    q = _one(p, "q", str)
    library = p.get("library")
    if library is not None and not isinstance(library, str):
        raise SystemExit("error: library is \"user\" or \"group:<id>\", or nothing for all")
    limit = p.get("limit", 25)
    if not isinstance(limit, int) or isinstance(limit, bool) or limit < 1:
        raise SystemExit("error: limit is a whole number above 0")
    cfg = settings()
    zot = zotero.Zotero()
    rows = zot.search(q, library or None, limit, first=refs.link_of(cfg)["library"])
    if not rows:
        return []
    names = {lib["id"]: lib["name"] for lib in zot.libraries()}
    mine = {e["key"].lower() for e in refs.index(cfg)["entries"]}
    return [{**it, "library_name": names.get(it["library"], it["library"]),
             "in_paper": bool(it["key"]) and it["key"].lower() in mine} for it in rows]


@method("zotero.collections", slow=True, locked=False)
def zotero_collections(p: dict) -> list[dict]:
    """Every collection of `library`: its `key`, `name`, `parent` (a key, or null at the
    top) and how many `items` it holds."""
    from . import zotero
    return zotero.Zotero().collections(_one(p, "library", str))


@method("refs.add", slow=True, locked=False)
def refs_add(p: dict) -> dict:
    """Add `items` from Zotero to the paper's .bib: each a citation key, "<library>/<item>"
    or {library, item}. The answer says what was `added`, what was `present` already,
    the `conflicts` (the file has another work under that key: its entry stays) and what
    `failed`, with `keys`, the key to cite for each item asked for (null when it was not
    added). Zotero is asked without holding up the paper; only the file's read, merge and
    write wait their turn."""
    from . import refs
    return refs.add(settings(), _one(p, "items", list), lock=WORK_LOCK)


@method("refs.refresh", slow=True, locked=False)
def refs_refresh(_: dict) -> dict:
    """Bring the paper's .bib up to date with Zotero: `updated`, `added` (the linked
    collection's), how many `unchanged`, the keys Zotero has not (`unknown`), `conflicts`,
    `failed`, and `skipped`, why part of it was not done. Nothing is deleted."""
    from . import refs
    return refs.refresh(settings(), lock=WORK_LOCK)


@method("zotero.link", slow=True, locked=False)
def zotero_link(p: dict) -> dict:
    """Link the paper to `library` ("user" or "group:<id>"; null unlinks) and optionally
    its `collection`, once Zotero has said both are there. Returns the link as it now is."""
    from . import refs
    library, collection = p.get("library"), p.get("collection")
    if library is not None and not isinstance(library, str) or collection is not None and not isinstance(collection, str):
        raise SystemExit("error: library and collection are strings, or null")
    return refs.link(settings(), library or None, collection or None, lock=WORK_LOCK)


# ---------------------------------------------------------------------------
# The review ledger
# ---------------------------------------------------------------------------

# What a comment card shows. The rest of a ledger entry (the PDF rectangle, the
# other lines the anchor could have been) stays in the ledger.
COMMENT_FIELDS = ("id", "seq", "page", "type", "author", "created", "comment", "quote", "quote_kind", "context",
                  "replies", "crop_size", "kind", "status", "response", "links", "group", "proposal",
                  "suggestion", "resolved_in", "flags", "updated", "document", "changes", "issue",
                  "original_section", "original_url")


def reviews_dir() -> Path:
    cfg = settings()
    return sends.reviews_path(cfg, Path(cfg["repo"]))


def comment_view(rd: Path, data: dict, c: dict) -> dict:
    """A ledger entry as the app shows it: with its round, where it is now, and
    its crop's path from the paper's folder. `issue` is what GitHub says of a comment that
    came from an issue (null for every other comment)."""
    repo = Path.cwd()
    out = {k: c.get(k) for k in COMMENT_FIELDS}
    anchor = c.get("anchor")
    file, line = L.where(c)
    crop = rd / c["crop"] if c.get("crop") else None
    out.update({
        "round": data["round"]["prefix"],
        "reviewer": data["round"].get("reviewer") or c.get("author") or "",
        "open": c["status"] not in L.CLOSED,
        "anchor": {k: anchor.get(k) for k in ("file", "line", "text")} if anchor else None,
        "where": {"file": file, "line": line, "state": (c.get("current") or {}).get("state")} if file else None,
        "crop": crop.resolve().relative_to(repo.resolve()).as_posix() if crop and crop.exists() else None,
    })
    return out


@method("ledger.rounds")
def ledger_rounds(_: dict) -> list[dict]:
    """Each round of comments, oldest first, with how many comments have each status."""
    out = []
    base = reviews_dir()
    for rd in L.rounds(base):
        data = L.load(rd)
        r = data["round"]
        counts: dict[str, int] = {}
        for c in data["comments"]:
            counts[c["status"]] = counts.get(c["status"], 0) + 1
        out.append({
            "prefix": r["prefix"], "reviewer": r.get("reviewer") or "", "round": r.get("round"),
            "received": r.get("received"), "source": r.get("source"), "folder": rd.name,
            "total": len(data["comments"]), "counts": counts,
            "open": sum(n for status, n in counts.items() if status not in L.CLOSED),
        })
    return out


@method("ledger.comments")
def ledger_comments(p: dict) -> list[dict]:
    """Every comment (of one round, with `round`), in the ledger's order."""
    return [comment_view(rd, data, c) for rd, data, c in L.all_comments(reviews_dir(), p.get("round"))]


@method("ledger.relocate", slow=True, locked=False)
def ledger_relocate(p: dict) -> dict:
    """Where each anchored sentence sits now, as `{id: {file, line, state}}`. `buffers`
    maps a file to text that is not saved yet, which is read instead of the file, so
    the answer follows the editor. Nothing is written."""
    from . import review
    buffers = _buffers(p)

    def reader(path: Path) -> str | None:
        text = buffers.get(rel_posix(path))
        if text is not None:
            return text
        try:
            return path.read_text(errors="ignore", encoding="utf-8")
        except OSError:
            return None

    index = review.build_index(L.source_files(), reader)
    return {c["id"]: review.relocate(c["anchor"], index)
            for _, _, c in L.all_comments(reviews_dir()) if c.get("anchor")}


def _one(p: dict, key: str, kind: type):
    value = p.get(key)
    if not isinstance(value, kind):
        raise SystemExit(f"error: {key} is needed")
    return value


def review_sources(p: dict) -> tuple[list[Path], Path, Path | None]:
    paths = _one(p, "paths", list)
    if not paths or not all(isinstance(x, str) and x.strip() for x in paths):
        raise SystemExit("error: paths must be a non-empty list of file paths")
    cfg = settings()
    root = Path(cfg["repo"]) / cfg["root"] if cfg.get("root") else None
    return [Path(x).expanduser() for x in paths], reviews_dir(), root


@method("review.inspect", slow=True, locked=False)
def review_inspect(p: dict) -> dict:
    """Preview an intake without writing to the paper."""
    from . import review
    return review.inspect_sources(*review_sources(p))


@method("review.intake", slow=True)
def review_intake(p: dict) -> dict:
    """Copy returned review files into a ledger round and anchor their comments."""
    from . import review
    rnd = p.get("round")
    if rnd is not None and (type(rnd) is not int or rnd < 1):
        raise SystemExit("error: round must be a positive integer")
    force = p.get("force", False)
    if not isinstance(force, bool):
        raise SystemExit("error: force must be a boolean")
    fields = {key: _one(p, key, str) for key in ("from_", "reviewer", "initials") if p.get(key) is not None}
    return review.intake_sources(*review_sources(p), round_num=rnd, force=force, **fields)


@method("ledger.set")
def ledger_set(p: dict) -> dict:
    """Change a comment's status, response, kind, group or flags. Returns the comment.
    This never calls GitHub (it runs on the reader thread). For a comment from a GitHub issue, a new
    status that disagrees with the issue's open or closed is only noted here: held back (`post` false) or
    to be sent (`post` true, noted "retry"); the app then calls `issues.push`, and `issues.sync` retries."""
    cid = _one(p, "id", str)
    post = p.get("post", False)
    if not isinstance(post, bool):
        raise SystemExit("error: post is true or false")
    L.set_fields(reviews_dir(), cid, status=p.get("status"), kind=p.get("kind"), response=p.get("response"),
                 group=p["group"] if "group" in p else L.UNSET, resolved_in=p.get("resolved_in"),
                 flag=p.get("flag") or (), unflag=p.get("unflag") or ())
    if cid.upper().startswith(f"{L.ISSUE_PREFIX}."):
        L.note_issue_status(reviews_dir(), cid, p.get("status"), post)
    return comment_view(*L.locate_id(reviews_dir(), cid))


@method("ledger.anchor")
def ledger_anchor(p: dict) -> dict:
    """Pin a comment to a source line. Returns the comment."""
    cid = _one(p, "id", str)
    L.set_anchor(reviews_dir(), cid, _one(p, "file", str), _one(p, "line", int))
    return comment_view(*L.locate_id(reviews_dir(), cid))


@method("ledger.locate", slow=True)
def ledger_locate(p: dict) -> list[dict]:
    """Write every anchor's present place into the ledger. Returns those that changed."""
    from . import review
    return review.locate(reviews_dir(), None, p.get("round"), bool(p.get("all")))


# ---------------------------------------------------------------------------
# Versions sent to coauthors
# ---------------------------------------------------------------------------

@method("sends.status", slow=True, locked=False)
def sends_status(_: dict) -> dict:
    cfg = settings()
    repo = Path(cfg["repo"])
    status = sends.gather(cfg, repo, sends.reviews_path(cfg, repo), sends.root_document(cfg, repo))
    people = []
    for ini, person in status["people"].items():
        last = sends.last_send_to(status["sends"], ini)
        cells = status["grid"][ini]
        earlier = [{"id": sid, "rounds": cell["rounds"]} for sid, cell in cells.items()
                   if cell["rounds"] and (not last or sid != last["id"])]
        latest = None
        if last:
            latest = {k: last.get(k) for k in ("id", "date", "tag", "short", "dirty", "note")}
        people.append({
            "initials": ini, "name": person.get("name") or (last or {}).get("names", {}).get(ini) or ini,
            "email": person.get("email", ""), "last": latest,
            "rounds": cells.get(last["id"], {}).get("rounds", []) if last else [], "earlier": earlier,
            "unmatched": [r for r in status["unmatched"] if r["initials"] == ini],
        })
    return {"people": people}


@method("sends.add_coauthor", slow=True)
def sends_add_coauthor(p: dict) -> dict:
    import re
    import tomllib
    from .refs import write
    ini = _one(p, "initials", str).strip().upper()
    name = _one(p, "name", str).strip()
    email = _one(p, "email", str).strip()
    if not sends.INITIALS.fullmatch(ini) or not name or not re.fullmatch(r"[^@\s]+@[^@\s]+", email):
        raise SystemExit("Enter a name, one to four letters for initials, and an email address.")
    cfg = settings()
    repo = Path(cfg["repo"])
    if ini in sends.coauthors(cfg, repo, sends.root_document(cfg, repo)):
        raise SystemExit(f"{ini} already belongs to a coauthor. Choose different initials.")
    path = kitconfig.config_path(repo)
    old = path.read_bytes() if path.exists() else b""
    extra = f"\n[coauthors.{ini}]\nname = {json.dumps(name, ensure_ascii=False)}\nemail = {json.dumps(email, ensure_ascii=False)}\n"
    content = old + extra.encode("utf-8")
    try:
        tomllib.loads(content.decode())
    except tomllib.TOMLDecodeError as exc:
        raise SystemExit(f"Could not add {ini} to {path.name}. Check its coauthors table.") from exc
    write(path, content.decode("utf-8"))
    return {"initials": ini, "name": name, "email": email}


def _send_request(p: dict, dry_run: bool) -> dict:
    from contextlib import nullcontext
    from . import formats as paper_formats, gdocs, texpackages
    recipients = _one(p, "recipients", list)
    if not recipients or not all(isinstance(r, dict) and isinstance(r.get("initials"), str)
                                and sends.INITIALS.fullmatch(r["initials"]) and isinstance(r.get("diff"), bool)
                                for r in recipients):
        raise SystemExit("Choose coauthors and their diff options.")
    formats = _one(p, "formats", list)
    if not formats or not all(f in sends.FORMATS for f in formats):
        raise SystemExit("Choose PDF, Word or Google Doc.")
    if "gdoc" in formats and not gdocs.status()["signed_in"]:
        raise SystemExit("Sign in for Google Docs, then preview again.")
    args = argparse.Namespace(to=[r["initials"] for r in recipients], formats=formats, note=_one(p, "note", str),
                              share=_one(p, "share", bool), allow_dirty=dry_run or _one(p, "allow_dirty", bool),
                              reviews_dir=None, root=None, dry_run=dry_run, no_diff=False, no_commit=False)
    messages = []

    def report(message, *, flush=False):
        messages.append(message)
        if flush and (notify := texpackages.progress.get()):
            notify(message.strip())

    token = None if dry_run else _one(p, "token", str)
    with nullcontext() if dry_run else paper_formats.workspace(settings(), copy_sources=True) as shadow:
        result = sends.send_version(args, omit_diff=[r["initials"] for r in recipients if not r["diff"]], report=report,
                                    preview_token=token, render_in=shadow)
    if isinstance(result, int):
        raise SystemExit("\n".join(messages))
    return result


@method("sends.preview", slow=True)
def sends_preview(p: dict) -> dict:
    return _send_request(p, True)


@method("sends.run", slow=True)
def sends_run(p: dict) -> dict:
    return _send_request(p, False)


# ---------------------------------------------------------------------------
# The reply to a round, kept in a Google Doc
# ---------------------------------------------------------------------------

@method("google.status")
def google_status(_: dict) -> dict:
    """Whether Google's libraries are there and someone is signed in. Google is not asked."""
    from . import gdocs
    return gdocs.status()


@method("google.login", slow=True, locked=False)
def google_login(p: dict) -> dict:
    """Sign in to Google in the browser, and wait for the answer (five minutes at
    most). `client` is the OAuth client file, needed the first time only."""
    from . import gdocs
    gdocs.need_google()
    client = gdocs.saved_client(p.get("client"))
    if not client:
        raise SystemExit("error: the first sign-in needs the OAuth client file from Google Cloud Console "
                         "(`scriptorium google -h` says how to make one)")
    gdocs.login(client, timeout=float(p.get("timeout") or 300))
    return gdocs.status()


@method("reply.rounds", slow=True, locked=False)
def reply_rounds(_: dict) -> dict:
    """Each round's reply: its Google Doc, whether the Doc is behind the ledger, who
    it is shared with, which comments have no answer; and the people with an address."""
    from . import reply
    return reply.states(reviews_dir())


@method("reply.update", slow=True, locked=False)
def reply_update(p: dict) -> dict:
    """Put the round's response table in its Google Doc; with `create`, make the Doc."""
    from . import reply
    return reply.update(_one(p, "round", str), reviews_dir(), create=bool(p.get("create")), lock=WORK_LOCK)


@method("reply.diff", slow=True, locked=False)
def reply_diff(p: dict) -> dict:
    """Build the round's diff PDF (minutes, the first time). `render_in` is a copy of
    the paper to render the text in, so the paper's own outputs are not rewritten."""
    from . import reply
    return reply.diff(_one(p, "round", str), reviews_dir(), render_in=Path(p["render_in"]) if p.get("render_in") else None,
                      rebuild=bool(p.get("rebuild")), lock=WORK_LOCK)


@method("reply.share", slow=True, locked=False)
def reply_share(p: dict) -> dict:
    """Share the round's Doc with `emails`, as `role`; Google emails them unless `notify` is false."""
    from . import reply
    return reply.share(_one(p, "round", str), reviews_dir(), _one(p, "emails", list),
                       role=p.get("role") or "commenter", message=p.get("message"),
                       notify=p.get("notify") is not False, lock=WORK_LOCK)


@method("review.gdocs")
def review_gdocs(_: dict) -> list[dict]:
    paper = Path.cwd()
    cfg = settings()
    people = sends.coauthors(cfg, paper, sends.root_document(cfg, paper, None))
    return [{"send": send["id"], "initials": ini, "name": (people.get(ini) or {}).get("name") or ini,
             "documents": list(rec["docs"])}
            for send in reversed(sends.load_registry(reviews_dir())["sends"])
            for ini, rec in (send.get("gdocs") or {}).items() if rec.get("docs")]


@method("review.intake_gdocs", slow=True, locked=False)
def review_intake_gdocs(p: dict) -> dict:
    from . import review
    return review.intake_gdocs(reviews_dir(), _one(p, "send", str), _one(p, "initials", str), lock=WORK_LOCK)


@method("reply.export", slow=True)
def reply_export(p: dict) -> dict:
    from . import respond
    try:
        target, out = respond.respond(_one(p, "round", str), reviews_dir(), diff=False)
    except PermissionError as e:
        raise SystemExit("Close the response files in other apps, check write access to the review folder, "
                         "then export again.") from e
    groups = [out]
    if "combined" in out:
        groups.append(out["combined"])
    files = [str(group[k].resolve()) for group in groups for k in ("docx", "md", "replied") if group.get(k)]
    problems = []
    if out.get("missing"):
        problems.append("These comments could not be found in the annotated PDF: " + ", ".join(out["missing"]))
    if any(not group.get("docx") for group in groups):
        problems.append("Word export failed. Check Quarto in Setup, then export again."
                        if respond.pandoc_cmd() else respond.WORD_NEEDS_QUARTO)
    if target.kind == "round" and target.rounds[0][1]["round"].get("source", "pdf") == "pdf" and not out["replied"]:
        problems.append("The original annotated PDF is missing. Restore it to the round folder to export the reply PDF.")
    return {"files": files, "problems": problems}


@method("template.preview", slow=True)
def template_preview(p: dict) -> dict:
    from . import template_update
    return template_update.preview(Path.cwd(), _buffers(p), p.get("starting_version"), p.get("original") is True)


@method("template.apply", slow=True)
def template_apply(p: dict) -> dict:
    from . import template_update
    return template_update.apply(Path.cwd(), _one(p, "token", str))


@method("reply.html", slow=True, locked=False)
def reply_html(p: dict) -> dict:
    """The round's Doc as Google has it, as a web page."""
    from . import reply
    return reply.html(_one(p, "round", str), reviews_dir())


@method("reply.access", slow=True, locked=False)
def reply_access(p: dict) -> list[dict]:
    """Who can open the round's Doc, as Google has it."""
    from . import reply
    return reply.access(_one(p, "round", str), reviews_dir())


@method("reply.threads", slow=True, locked=False)
def reply_threads(p: dict) -> list[dict]:
    """The comments made in the round's Doc, as Google has them, each with the row it is about."""
    from . import reply
    return reply.threads(_one(p, "round", str), reviews_dir())


@method("reply.comment", slow=True, locked=False)
def reply_comment(p: dict) -> dict:
    """Add a comment to the round's Doc, about the row for comment `on` or about the whole reply."""
    from . import reply
    return reply.comment(_one(p, "round", str), reviews_dir(), _one(p, "text", str), p.get("on"))


@method("reply.answer", slow=True, locked=False)
def reply_answer(p: dict) -> dict:
    """Reply to a comment in the round's Doc; `action` resolves it or opens it again."""
    from . import reply
    return reply.answer(_one(p, "round", str), reviews_dir(), _one(p, "thread", str), p.get("text"), p.get("action"))


# ---------------------------------------------------------------------------
# History: checkpoints of the paper, and what was changed for each comment
# ---------------------------------------------------------------------------
#
# None of the reading waits its turn at the paper: a checkpoint before a message
# to the assistant must not queue behind a diff that takes minutes to build.
# `history` keeps its own lock around its private index. What writes the paper's
# files or the ledger takes WORK_LOCK like everything else that does.

def _protected() -> tuple[str, ...]:
    """The reviews folder, as a path from the paper: history never rolls the ledger back."""
    from . import changes
    rel = changes._relative(reviews_dir(), Path.cwd())
    return (rel,) if rel else ()


def _buffers(p: dict) -> dict[str, str]:
    return {rel_posix(k): v for k, v in (p.get("buffers") or {}).items()}


@method("history.status", slow=True, locked=False)
def history_status(_: dict) -> dict:
    """Whether history works here, the branch, the last commit, and the files changed since it."""
    from . import history
    return history.status(Path.cwd())


@method("history.checkpoint", slow=True, locked=False)
def history_checkpoint(p: dict) -> dict:
    """Record the paper as it is on disk. Nothing of the author's git state changes."""
    from . import history
    return history.checkpoint(Path.cwd(), kind=_one(p, "kind", str), label=p.get("label") or "", meta=p.get("meta") or {})


@method("history.list", slow=True, locked=False)
def history_list(p: dict) -> list[dict]:
    """The checkpoints, newest first."""
    from . import history
    return history.checkpoints(Path.cwd(), p.get("limit") or 200)


@method("history.turns", slow=True, locked=False)
def history_turns(p: dict) -> list[dict]:
    """The assistant's turns that have a checkpoint, newest first, each with the files it changed."""
    from . import history
    repo, skip = Path.cwd(), _protected()
    out = history.turns(repo, p.get("limit") or 50)
    for t in out:
        t["files"] = history.changed(repo, t["before"], t["after"], skip=skip) if t.get("after") else []
    return out


@method("history.changed", slow=True, locked=False)
def history_changed(p: dict) -> list[dict]:
    """The files that differ from `a` to `b` (the paper now, without `b`), the reviews folder left out."""
    from . import history
    return history.changed(Path.cwd(), _one(p, "a", str), p.get("b"), skip=_protected())


@method("history.text", slow=True, locked=False)
def history_text(p: dict) -> dict:
    """A file's text as it was at `rev`: `{text}`, null when it was not there."""
    from . import history
    return {"text": history.text_at(Path.cwd(), _one(p, "rev", str), _one(p, "path", str))}


@method("history.undo", slow=True)
def history_undo(p: dict) -> dict:
    """Take back what changed between two checkpoints, file by file; a file the author
    changed since is left and reported. With `turn`, the changes that turn recorded
    for a comment are dropped too. `dry_run` only says what would happen."""
    from . import changes, history
    out = history.undo(Path.cwd(), _one(p, "before", str), _one(p, "after", str), paths=p.get("paths"),
                       protect=_protected(), dry_run=bool(p.get("dry_run")))
    if p.get("turn") and not p.get("dry_run") and out["reverted"]:
        # what the turn recorded for a comment goes with the files that went back, and stays for the others
        out["forgotten"] = changes.forget(reviews_dir(), turn=p["turn"], files=out["reverted"])
    return out


@method("history.restore", slow=True)
def history_restore(p: dict) -> dict:
    """Put files back as they were at `rev` (all that differ, or `paths`), after a checkpoint of now."""
    from . import history
    return history.restore(Path.cwd(), _one(p, "rev", str), paths=p.get("paths"), protect=_protected(),
                           dry_run=bool(p.get("dry_run")))


# Versions: commits the author saves, the timeline, the remote. Saving and naming
# wait their turn at the paper; the rest only reads, or (push) changes no file.

@method("versions.save", slow=True)
def versions_save(p: dict) -> dict:
    """Save a version: commit the files in `paths` (every changed file, without it) with
    `message`; `name` also names it. What the author staged for other files stays staged."""
    from . import versions
    paths = p.get("paths")
    if paths is not None and not isinstance(paths, list):
        raise SystemExit("error: paths must be a list")
    return versions.save(Path.cwd(), _one(p, "message", str), None if paths is None else list(paths),
                         name=p.get("name") or None)


@method("versions.name", slow=True)
def versions_name(p: dict) -> dict:
    """Name the version `rev` (the tag version/<name>)."""
    from . import versions
    return versions.name(Path.cwd(), _one(p, "rev", str), _one(p, "name", str))


@method("versions.timeline", slow=True, locked=False)
def versions_timeline(p: dict) -> list[dict]:
    """The paper's history, newest first: versions, the assistant's turns, restores and sends."""
    from . import versions
    return versions.timeline(Path.cwd(), p.get("limit") or 100, path=p.get("path") or None,
                             reviews_dir=reviews_dir(), skip=_protected())


@method("versions.remote", slow=True, locked=False)
def versions_remote(p: dict) -> dict:
    """The remote, and the versions not pushed to it; `fetch` asks the remote first."""
    from . import versions
    return versions.remote(Path.cwd(), fetch=bool(p.get("fetch")))


@method("versions.push", slow=True, locked=False)
def versions_push(_: dict) -> dict:
    """Push the branch and its named versions. No file of the paper changes."""
    from . import versions
    return versions.push(Path.cwd())


@method("versions.targets", slow=True, locked=False)
def versions_targets(_: dict) -> list[dict]:
    """What the paper can be compared with: the last version, before the last turn, what each coauthor read."""
    from . import versions
    return versions.targets(Path.cwd(), reviews_dir=reviews_dir(), skip=_protected())


@method("versions.diff_pdf", slow=True, locked=False)
def versions_diff_pdf(p: dict) -> dict:
    """Build the diff PDF since `rev` (minutes, the first time), as `scriptorium diff --since`
    does. `render_in` is a copy of the paper to render the text in."""
    from . import versions
    return versions.diff_pdf(_one(p, "rev", str), reviews_dir(),
                             render_in=Path(p["render_in"]) if p.get("render_in") else None,
                             rebuild=bool(p.get("rebuild")), lock=WORK_LOCK)


@method("changes.begin", slow=True, locked=False)
def changes_begin(_: dict) -> dict:
    """Called when a paper is opened: from here on, what changes can be tied to a comment."""
    from . import changes, history
    repo = Path.cwd()
    ok = history.available(repo)
    if ok["ok"]:
        changes.ensure_baseline(repo)
        history.prune(repo)
    return ok


@method("changes.states", slow=True, locked=False)
def changes_states(p: dict) -> dict:
    """For each comment with a recorded change: does it stand, and which comment's change replaced it."""
    from . import changes
    return changes.states(reviews_dir(), _buffers(p))


@method("changes.locate", slow=True, locked=False)
def changes_locate(p: dict) -> dict:
    """Check the clicked record against the exact editor buffer, including unsaved typing."""
    from . import changes
    cid, rid = _one(p, "comment", str), _one(p, "record", str)
    file, text = _one(p, "file", str), _one(p, "text", str)
    comment = L.locate_id(reviews_dir(), cid)[2]
    for record in comment.get("changes") or []:
        if record.get("id") == rid and record.get("file") == file:
            location = changes.state(record, text)
            return {**changes.editor_position(location, text), "state": location["state"]}
    raise SystemExit("This edit is no longer linked to the comment. Refresh the review and try again.")


@method("changes.overlaps", slow=True, locked=False)
def changes_overlaps(p: dict) -> list[dict]:
    """The passages more than one comment has to do with, in document order."""
    from . import changes
    return changes.overlaps(reviews_dir(), p.get("round"), _buffers(p))


@method("changes.touching", slow=True, locked=False)
def changes_touching(p: dict) -> list[dict]:
    """The comments whose standing changes an edit of `file` from `before` to `after` would rewrite."""
    from . import changes
    return changes.touching(reviews_dir(), _one(p, "file", str), _one(p, "before", str), _one(p, "after", str),
                            but=p.get("comment"))


@method("changes.candidates", slow=True, locked=False)
def changes_candidates(p: dict) -> list[dict]:
    """The changes since the baseline that are not tied to a comment; `comment` marks those near it."""
    from . import changes
    return changes.candidates(Path.cwd(), reviews_dir(), p.get("comment"), _buffers(p))


@method("changes.attribute", slow=True)
def changes_attribute(p: dict) -> dict:
    """Tie the candidates with `keys` to `comment`. Returns the comment and how many are left."""
    from . import changes
    cid = _one(p, "comment", str)
    out = changes.attribute(Path.cwd(), reviews_dir(), cid, _one(p, "keys", list), by=p.get("by") or "hand")
    return {"comment": comment_view(*L.locate_id(reviews_dir(), cid)), "added": len(out["added"]), "left": out["left"]}


@method("changes.dismiss", slow=True)
def changes_dismiss(_: dict) -> dict:
    """The changes not tied to a comment are left that way: they are not offered again."""
    from . import changes
    return {"baseline": changes.set_baseline(Path.cwd())}


@method("changes.record_turn", slow=True)
def changes_record_turn(p: dict) -> dict:
    """Record what the text changed between two checkpoints as made for `comment`."""
    from . import changes
    cid = _one(p, "comment", str)
    added = changes.record_turn(Path.cwd(), reviews_dir(), cid, _one(p, "before", str), _one(p, "after", str),
                                by=p.get("by") or "assistant", turn=_one(p, "turn", str))
    return {"comment": comment_view(*L.locate_id(reviews_dir(), cid)), "added": len(added)}


@method("changes.forget", slow=True)
def changes_forget(p: dict) -> dict:
    """Drop one recorded change (`comment` and `record`), or all a `turn` recorded."""
    from . import changes
    return {"dropped": changes.forget(reviews_dir(), cid=p.get("comment"), record=p.get("record"), turn=p.get("turn"))}


@method("changes.turn_touched", slow=True, locked=False)
def changes_turn_touched(p: dict) -> list[dict]:
    """The comments whose standing changes a finished turn rewrote (`before`, `after`: its checkpoints)."""
    from . import changes
    return changes.turn_touched(Path.cwd(), reviews_dir(), _one(p, "before", str), _one(p, "after", str),
                                but=p.get("comment"), skip=_protected())


@method("changes.layers", slow=True, locked=False)
def changes_layers(p: dict) -> list[dict]:
    """A passage a comment changed, layer by layer: before any change, then after each, oldest first."""
    from . import changes
    return changes.layers(reviews_dir(), _one(p, "comment", str), p.get("record"), _buffers(p))


@method("changes.note", slow=True, locked=False)
def changes_note(p: dict) -> dict:
    """A sentence for the response to `comment` when its change was replaced: `{note}`, empty when it stands."""
    from . import changes
    cid = _one(p, "comment", str)
    return {"note": changes.note(cid, changes.states(reviews_dir(), _buffers(p)).get(cid))}


# ---------------------------------------------------------------------------
# GitHub, the comments that come as issues, and versions between coauthors
# ---------------------------------------------------------------------------
#
# What waits on GitHub is slow and holds up nothing: it takes WORK_LOCK only around what it
# writes. Errors arrive as their sentences (GitHubError and HistoryError are SystemExits).

def _paper_repo() -> Path:
    return Path(settings()["repo"])


def _coauthors() -> dict[str, dict]:
    cfg = settings()
    repo = Path(cfg["repo"])
    return sends.coauthors(cfg, repo, sends.root_document(cfg, repo))


@method("github.status", slow=True, locked=False)
def github_status(_: dict) -> dict:
    """Who is signed in to GitHub, and the paper's repository: `{account, repo, repo_why}`. `repo` is null,
    with `repo_why`, when the paper is not on GitHub, the person is signed out or GitHub cannot be reached."""
    from . import github
    account = github.account()
    repo_path = _paper_repo()
    facts = why = None
    if github.slug(repo_path) and not account["signed_in"]:
        why = "Sign in to GitHub to see this paper's repository."
    else:
        try:
            facts = github.repo_facts(repo_path)
        except github.GitHubError as e:
            why = str(e)
    return {"account": account, "repo": facts, "repo_why": why}


@method("github.people", slow=True, locked=False)
def github_people(_: dict) -> dict:
    """`{me, assignable, coauthors}`: the signed-in login, the people an issue in the paper's repository can
    be assigned to (a name only where a coauthor is linked to that login), and each coauthor with the
    GitHub login linked to them. Without GitHub (offline, signed out) `assignable` is empty."""
    from . import github
    coauthors = [{"initials": ini, "name": v.get("name") or ini, "email": v.get("email") or None,
                  "github": v.get("github")} for ini, v in _coauthors().items()]
    names = {c["github"].lower(): c["name"] for c in coauthors if c["github"]}
    try:
        assignable = [{"login": a["login"], "name": a.get("name") or names.get(a["login"].lower())}
                      for a in github.assignable(_paper_repo())]
    except github.GitHubError:
        assignable = []
    return {"me": github.account()["login"], "assignable": assignable, "coauthors": coauthors}


@method("github.link_coauthor")
def github_link_coauthor(p: dict) -> dict:
    """Write `github = "login"` in the coauthor's `[coauthors.X]` table of the paper's settings (the table is
    made for a coauthor found only in _authors.yml); a null or empty `login` takes it out. Returns the coauthor."""
    from . import github
    from .issues import LOGIN
    from .refs import write
    ini = _one(p, "initials", str).strip().upper()
    login = p.get("login")
    if login is not None and not isinstance(login, str):
        raise SystemExit("error: login is a string, or nothing to unlink")
    login = (login or "").strip().lstrip("@") or None
    if login is not None and not LOGIN.match(login):
        raise github.GitHubError(f"{login!r} is not a GitHub login. It is letters, digits and hyphens, as on github.com.")
    people = _coauthors()
    if ini not in people:
        raise SystemExit(f"error: no coauthor has the initials {ini}. Add them under Review first.")
    repo = _paper_repo()
    path = kitconfig.config_path(repo)
    old = path.read_text(encoding="utf-8") if path.exists() else ""
    write(path, kitconfig.edit_table(old, f"coauthors.{ini}", {"github": login}))
    person = _coauthors()[ini]
    return {"initials": ini, "name": person.get("name") or ini, "email": person.get("email") or None,
            "github": person.get("github")}


@method("issues.drafts")
def issues_drafts(_: dict) -> list[dict]:
    """The comments written and not yet sent."""
    from . import issues
    return issues.drafts(_paper_repo())


@method("issues.draft_save")
def issues_draft_save(p: dict) -> dict:
    """Make or change a draft (by its `key`). Returns it, with the key, time and version it was made against."""
    from . import issues
    return issues.save_draft(_paper_repo(), _one(p, "draft", dict))


@method("issues.draft_delete")
def issues_draft_delete(p: dict) -> dict:
    from . import issues
    issues.delete_draft(_paper_repo(), _one(p, "key", str))
    return {}


@method("issues.preview", slow=True, locked=False)
def issues_preview(p: dict) -> dict:
    """What submitting these drafts would do, and who GitHub would email. Nothing is sent."""
    from . import issues
    return issues.preview(_paper_repo(), _one(p, "keys", list))


@method("issues.submit", slow=True, locked=False)
def issues_submit(p: dict) -> dict:
    """Make one issue per draft (stopping at the first that fails)."""
    from . import issues
    return issues.submit(_paper_repo(), _one(p, "keys", list), lock=WORK_LOCK,
                         confirmation=_one(p, "confirmation", str))


@method("issues.sync", slow=True, locked=False)
def issues_sync(_: dict) -> dict:
    """Read the issues and their replies from GitHub; send the changes that were waiting to be."""
    from . import issues
    return issues.sync(_paper_repo(), reviews_dir(), lock=WORK_LOCK)


@method("issues.reply", slow=True, locked=False)
def issues_reply(p: dict) -> dict:
    """Post a reply on the issue behind comment `id`. Returns the comment."""
    from . import issues
    cid = _one(p, "id", str)
    issues.reply(_paper_repo(), cid, _one(p, "text", str), reviews_dir=reviews_dir(), lock=WORK_LOCK)
    return comment_view(*L.locate_id(reviews_dir(), cid))


@method("issues.assign", slow=True, locked=False)
def issues_assign(p: dict) -> dict:
    """Replace the assignees of the issue behind comment `id`. Returns the comment, with `dropped` (logins GitHub did
    not assign) and `dropped_why` (a clause saying why, or null)."""
    from . import issues
    cid = _one(p, "id", str)
    r = issues.assign(_paper_repo(), cid, _one(p, "logins", list), reviews_dir=reviews_dir(), lock=WORK_LOCK)
    return {**comment_view(*L.locate_id(reviews_dir(), cid)), "dropped": r["dropped"], "dropped_why": r["dropped_why"]}


@method("issues.push", slow=True, locked=False)
def issues_push(p: dict) -> dict:
    """Post the status change of comment `id` that was held back or did not get through. Returns the comment.
    (Unlike `ledger.set` with `post`, this does not hold up the paper while GitHub answers.)"""
    from . import issues
    cid = _one(p, "id", str)
    issues.push_status(_paper_repo(), reviews_dir(), cid, post=True, lock=WORK_LOCK)
    return comment_view(*L.locate_id(reviews_dir(), cid))


@method("sync.status", slow=True, locked=False)
def sync_status(p: dict) -> dict:
    """The remote's versions as `versions.remote` has them, and what getting them would bring."""
    from . import sync
    return sync.status(Path.cwd(), fetch=bool(p.get("fetch")))


@method("sync.pull", slow=True)
def sync_pull(_: dict) -> dict:
    """Get the coauthors' versions: `current`, `needs_version`, `conflicts` or `merged`."""
    from . import sync
    return sync.pull(Path.cwd(), reviews_dir())


@method("sync.conflicts")
def sync_conflicts(_: dict) -> list[dict]:
    from . import sync
    return sync.conflicts(Path.cwd())


@method("sync.resolve")
def sync_resolve(p: dict) -> list[dict]:
    """Settle one conflicting file with `text` (what it should say) or `side` ("ours" or "theirs")."""
    from . import sync
    text, side = p.get("text"), p.get("side")
    if (text is None) == (side is None) or (text is not None and not isinstance(text, str)) \
            or (side is not None and side not in ("ours", "theirs")):
        raise SystemExit('error: give the resolved text, or side "ours" or "theirs"')
    return sync.resolve(Path.cwd(), _one(p, "path", str), text=text, side=side)


@method("sync.finish")
def sync_finish(_: dict) -> dict:
    from . import sync
    return sync.finish(Path.cwd())


@method("sync.abort")
def sync_abort(_: dict) -> dict:
    from . import sync
    return sync.abort(Path.cwd())


@method("sync.identity")
def sync_identity(p: dict) -> dict:
    """Set the name and email versions of this paper are saved under (this paper's settings only)."""
    from . import sync
    return sync.set_identity(Path.cwd(), _one(p, "name", str), _one(p, "email", str))


# ---------------------------------------------------------------------------
# Writing agents and rulesets
# ---------------------------------------------------------------------------

@method("agent.list", slow=True, locked=False)
def agent_list(_: dict) -> dict:
    """Every writing agent and ruleset visible for this paper (paper > personal > shipped),
    with origins, overrides, and any validation problems."""
    from . import agents
    return agents.list_agents()


@method("agent.compile", slow=True, locked=False)
def agent_compile(p: dict) -> dict:
    """Compile an agent's standing instructions, rulesets, paper style guide, context,
    and access guardrails for this paper."""
    from . import agents
    key = p.get("key")
    if key is None:
        key = agents.DEFAULT_AGENT
    elif not isinstance(key, str) or not key.strip():
        raise SystemExit("error: key must be a non-empty string")
    return agents.compile_agent(key.strip(), compact=p.get("compact") is True)


@method("agent.save", slow=True, locked=False)
def agent_save(p: dict) -> dict:
    """Create, duplicate, or update a custom agent in personal or paper scope."""
    from . import agents
    key = _one(p, "key", str)
    scope = p.get("scope", "personal")
    if not isinstance(scope, str):
        raise SystemExit("error: scope must be a string")
    from_key = p.get("from_key")
    if from_key is not None and not isinstance(from_key, str):
        raise SystemExit("error: from_key must be a string")
    content = p.get("content")
    if content is not None and not isinstance(content, str):
        raise SystemExit("error: content must be a string")
    return agents.create_agent(
        key,
        scope=scope,
        from_key=from_key,
        content=content,
        replace=p.get("replace") is True,
    )


@method("agent.remove", slow=True, locked=False)
def agent_remove(p: dict) -> dict:
    """Delete a custom agent from personal or paper scope."""
    from . import agents
    key = _one(p, "key", str)
    scope = p.get("scope", "personal")
    if not isinstance(scope, str):
        raise SystemExit("error: scope must be a string")
    return agents.remove_agent(key, scope=scope)


@method("agent.rule.save", slow=True, locked=False)
def agent_rule_save(p: dict) -> dict:
    """Create or update a custom ruleset in personal or paper scope."""
    from . import agents
    key = _one(p, "key", str)
    scope = p.get("scope", "personal")
    if not isinstance(scope, str):
        raise SystemExit("error: scope must be a string")
    content = p.get("content")
    if content is not None and not isinstance(content, str):
        raise SystemExit("error: content must be a string")
    return agents.save_rule(key, content=content, scope=scope, replace=p.get("replace") is True)


@method("agent.rule.remove", slow=True, locked=False)
def agent_rule_remove(p: dict) -> dict:
    """Delete a custom ruleset from personal or paper scope."""
    from . import agents
    key = _one(p, "key", str)
    scope = p.get("scope", "personal")
    if not isinstance(scope, str):
        raise SystemExit("error: scope must be a string")
    return agents.remove_rule(key, scope=scope)


@method("agent.validate", slow=True, locked=False)
def agent_validate(_: dict) -> dict:
    """Validate every agent and ruleset visible for this paper."""
    from . import agents
    return agents.validate_all()


@method("check.run", slow=True, locked=False)
def check_run(p: dict) -> dict:
    """Run deterministic writing checks (citations, one_sentence_per_line, ai_tells, todos)
    on `files` (or all paper `.qmd` sources if omitted)."""
    from . import checks
    files = p.get("files")
    if files is not None and (not isinstance(files, list) or any(not isinstance(f, str) for f in files)):
        raise SystemExit("error: files must be a list of paths")
    want = p.get("checks")
    if want is not None and (not isinstance(want, list) or any(not isinstance(c, str) for c in want)):
        raise SystemExit("error: checks must be a list of check names")
    agent = p.get("agent")
    if agent is not None and not isinstance(agent, str):
        raise SystemExit("error: agent must be a string")
    return checks.run_checks(files, checks=want, agent=agent)


# ---------------------------------------------------------------------------
# The protocol
# ---------------------------------------------------------------------------

class Server:
    def __init__(self, out) -> None:
        self.out = out
        self.write_lock = threading.Lock()
        self.pool = ThreadPoolExecutor(max_workers=4, thread_name_prefix="scriptorium")

    def send(self, message: dict) -> None:
        line = json.dumps({"jsonrpc": "2.0", **message}, ensure_ascii=False, default=str)
        # The reader is at the app's window, not a terminal: the one fix that is said as commands to
        # type is said as what to press. (Neither wording has a character JSON writes differently.)
        line = line.replace(kitconfig.MISSING_JOURNAL_FIX, kitconfig.MISSING_JOURNAL_FIX_IN_APP)
        with self.write_lock:
            self.out.write(line + "\n")
            self.out.flush()

    def error(self, rid, code: int, message: str, data: str | None = None) -> None:
        err: dict = {"code": code, "message": message}
        if data:
            err["data"] = data
        self.send({"id": rid, "error": err})

    def run(self, rid, fn: Callable[[dict], Any], params: dict, slow: bool) -> None:
        from . import texpackages
        token = texpackages.progress.set(lambda message: self.send(
            {"method": "progress", "params": {"id": rid, "message": message}}))
        try:
            if slow and fn in UNLOCKED:
                result = fn(params)
            else:
                with WORK_LOCK:
                    result = fn(params)
        except SystemExit as e:
            code = e.code
            message = code if isinstance(code, str) else f"the command stopped (exit {code})"
            # `kind` names trouble the app handles itself: "sign-in", "offline", "gone"
            # (a failed `sync.*` call always carries one: offline, signed-out, no-remote, no-access, identity,
            # unfinished or other; `versions.push` says "behind" when the remote has versions to get first)
            kind = getattr(e, "kind", None) or ("other" if getattr(fn, "__name__", "").startswith("sync_") else None)
            self.error(rid, COMMAND_ERROR, message, kind)
        except Exception as e:   # noqa: BLE001  (one bad request must not end the server)
            self.error(rid, INTERNAL_ERROR, f"{type(e).__name__}: {e}", traceback.format_exc()[-4000:])
        else:
            if rid is not None:
                self.send({"id": rid, "result": result})
        finally:
            texpackages.progress.reset(token)

    def handle(self, line: str) -> bool:
        """Answer one request line. False once the client asks to shut down."""
        try:
            req = json.loads(line)
        except ValueError as e:
            self.error(None, PARSE_ERROR, f"not JSON: {e}")
            return True
        if not isinstance(req, dict) or not isinstance(req.get("method"), str):
            self.error(req.get("id") if isinstance(req, dict) else None, INVALID_REQUEST, "a request needs a method")
            return True
        rid, name, params = req.get("id"), req["method"], req.get("params") or {}
        if name == "shutdown":
            self.send({"id": rid, "result": True})
            return False
        if not isinstance(params, dict):
            self.error(rid, INVALID_REQUEST, "params must be an object")
            return True
        entry = METHODS.get(name)
        if entry is None:
            self.error(rid, METHOD_NOT_FOUND, f"no method {name!r}")
            return True
        fn, slow = entry
        if slow:
            self.pool.submit(self.run, rid, fn, params, True)
        else:
            self.run(rid, fn, params, False)
        return True

    def serve(self, lines) -> None:
        for line in lines:
            if line.strip() and not self.handle(line):
                break
        self.pool.shutdown(wait=True)


def own_streams():
    """The protocol's two streams, kept to this process: (requests, replies).

    Whatever a method starts (git, Quarto, LaTeX, a figure cell) inherits file
    descriptors 0 and 1. Left as they are, such a program could read the app's
    requests, which would then never be answered, or write into the replies. So the
    requests and the replies are moved to descriptors of their own, which no child
    inherits, and what a child finds is nothing to read on 0 and the log (stderr) on 1.
    Both streams are UTF-8, as the app writes and reads them."""
    try:
        if sys.stdin.fileno() != 0 or sys.stdout.fileno() != 1:
            raise ValueError("not the process's own streams")
        sys.stdout.flush()
        requests = os.fdopen(os.dup(0), "r", encoding="utf-8")
        replies = os.fdopen(os.dup(1), "w", encoding="utf-8")
    except (AttributeError, OSError, ValueError):   # streams put in their place (by a test): used as they are
        return sys.stdin, sys.stdout
    null = os.open(os.devnull, os.O_RDONLY)
    os.dup2(null, 0)
    os.close(null)
    os.dup2(2, 1)
    return requests, replies


def main(argv: list[str] | None = None, prog: str | None = None) -> int:
    ap = argparse.ArgumentParser(prog=prog, description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--paper", default=".", help="the paper's folder (default: the current folder)")
    a = ap.parse_args(argv)
    paper = Path(a.paper).expanduser().resolve()
    if not paper.is_dir():
        print(f"error: {paper} is not a folder", file=sys.stderr)
        return 2
    os.chdir(kitconfig.find_repo(paper))
    requests, out = own_streams()
    sys.stdout = sys.stderr   # prints from the reused code must not reach the protocol stream
    server = Server(out)
    server.send({"method": "ready", "params": {"version": __version__, "cwd": os.getcwd()}})
    try:
        server.serve(requests)
    except KeyboardInterrupt:
        return 130
    return 0

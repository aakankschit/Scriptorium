"""The paper's references, and taking them from the Zotero app on this computer.

A paper cites from a `.bib` (`bibliography:` in _quarto.yml), which its author also
edits by hand. Taking references from Zotero must therefore never cost that file
anything: an entry is only ever appended, or replaced from its `@` to its closing
bracket, and everything between entries (comments, @string, loose notes) stays byte
for byte. Two entries are never taken for the same work because their keys match:
the DOI decides, else the title; a key the file already uses for another work is
reported as a conflict and the file keeps its own entry.

The first half works on text only (no files, no Zotero), so it can be checked on its
own. `formats.bib_pieces` is the one reader of a .bib in this package; everything here
reads through it. The second half reads and writes the paper's files and asks Zotero
(zotero.py), which it only ever reads.
"""

from __future__ import annotations

import contextlib
import os
import re
import stat
import tempfile
import tomllib
from pathlib import Path
from typing import TYPE_CHECKING

from rapidfuzz import fuzz

from . import config as kitconfig
from .formats import BIB_ENTRY, _fields, bib_pieces, without_private_fields

if TYPE_CHECKING:
    from .zotero import Zotero

# ---------------------------------------------------------------------------
# Keys in the text (Pandoc's syntax)
# ---------------------------------------------------------------------------

BARE_KEY = re.compile(r"[A-Za-z0-9_](?:[A-Za-z0-9_]|[:.#$%&\-+?<>~/](?=[A-Za-z0-9_]))*")


def fits_bare(key: str) -> bool:
    """Whether Pandoc reads `@key` as the whole key: letters, digits and `_`, with
    inner punctuation (`smith:2020:J.Chem`) only where a letter or digit follows it."""
    return bool(BARE_KEY.fullmatch(key))


def cite(key: str) -> str:
    """How the text cites `key`: `@key`, or `@{key}` when the key does not fit bare."""
    if not key:
        raise SystemExit("error: an empty key cannot be cited")
    if "{" in key or "}" in key:
        raise SystemExit(f"error: the key {key!r} has a brace in it, which no citation can name")
    return "@" + key if fits_bare(key) else "@{" + key + "}"


# ---------------------------------------------------------------------------
# Comparing two entries
# ---------------------------------------------------------------------------

DOI_PREFIX = re.compile(r"^(?:https?://(?:dx\.)?doi\.org/|doi:)", re.I)
LATEX_ESCAPED = re.compile(r"\\([&%$#_{}])")      # a character that is itself: \&, \_ ...
LATEX_ACCENT = re.compile(r"\\[^A-Za-z\s]")        # an accent (\' \" \^ ...): the letter stays without it
LATEX_COMMAND = re.compile(r"\\[A-Za-z]+\*?\s*")   # \emph, \textit ...: dropped, their argument stays


def _entry_piece(entry: str) -> dict | None:
    """The first entry in `entry`, as bib_pieces reads it."""
    return next((p for p in bib_pieces(entry) if p["kind"] == "entry"), None)


def _value(raw: str) -> str:
    """A field's value without the braces or quotes around it."""
    v = raw.strip()
    if len(v) >= 2 and ((v[0] == "{" and v[-1] == "}") or (v[0] == '"' and v[-1] == '"')):
        v = v[1:-1]
    return v.strip()


def field_map(entry: str) -> dict[str, str]:
    """An entry's fields, by lowercased name (the first of a name that repeats), each
    value without its surrounding braces or quotes. Read with bib_pieces and _fields."""
    p = _entry_piece(entry)
    if not p:
        return {}
    text = p["text"]
    m = BIB_ENTRY.match(text)
    body = text[m.end():-1] if p["closed"] else text[m.end():]
    out: dict[str, str] = {}
    for f in _fields(body)[1:]:
        if "=" not in f:
            continue
        name, raw = f.split("=", 1)
        name = name.strip().lower()
        if name and name not in out:
            out[name] = _value(raw)
    return out


def normal_doi(value: str | None) -> str | None:
    """A DOI as it is compared: without braces, quotes, a resolver's address or
    `doi:` in front, `\\_` as `_`, lowercased. None when nothing is left."""
    v = (value or "").strip()
    while v and (v[0] + v[-1] in ("{}", '""')):
        v = v[1:-1].strip()
    v = DOI_PREFIX.sub("", v).replace("\\_", "_").strip().lower()
    return v or None


def doi_of(entry: str) -> str | None:
    """The entry's DOI, normalised (normal_doi); None when it has none."""
    return normal_doi(field_map(entry).get("doi"))


def _plain(value: str) -> str:
    """LaTeX reduced to its text: escaped symbols as themselves, commands dropped
    (their argument stays, as text), braces gone."""
    v = LATEX_ESCAPED.sub(lambda m: " " if m.group(1) in "{}" else m.group(1), value)
    v = LATEX_ACCENT.sub("", v)
    v = LATEX_COMMAND.sub("", v)
    return v.replace("{", "").replace("}", "")


def _normal_title(value: str | None) -> str | None:
    if not value:
        return None
    t = re.sub(r"[\W_]+", " ", _plain(value).lower()).strip()
    return t or None


def title_of(entry: str) -> str | None:
    """The entry's title as titles are compared: no braces or LaTeX, lowercased, every
    run of anything but letters and digits one space. None when there is none."""
    return _normal_title(field_map(entry).get("title"))


def same_work(a: str, b: str) -> bool | None:
    """Whether two entries are the same work: by DOI when both have one, else by
    title (equal, or nearly: a ratio of 90 or more), else None: there is no telling.
    The keys play no part."""
    da, db = doi_of(a), doi_of(b)
    if da and db:
        return da == db
    ta, tb = title_of(a), title_of(b)
    if ta and tb:
        return ta == tb or fuzz.ratio(ta, tb) >= 90
    return None


# ---------------------------------------------------------------------------
# Reading
# ---------------------------------------------------------------------------

def located(text: str) -> list[tuple[dict, int, int]]:
    """bib_pieces with where each piece stands in the text: (piece, start, end)."""
    out, pos = [], 0
    for p in bib_pieces(text):
        start = text.find(p["text"], pos)
        end = start + len(p["text"])
        if start < 0 or text[start:end] != p["text"]:   # bib_pieces gives slices of the text, in order
            raise AssertionError("a piece of the .bib is not where it was read")
        out.append((p, start, end))
        pos = end
    return out


def _readable(value: str | None) -> str:
    """A field as a person reads it: no braces, escaped symbols unescaped, dashes."""
    v = (value or "").replace("{", "").replace("}", "")
    v = re.sub(r"\\([&_%$#])", r"\1", v)
    v = v.replace("---", "\u2014").replace("--", "\u2013")
    return re.sub(r"\s+", " ", v).strip()


def _split_top(value: str, sep: re.Pattern) -> list[str]:
    """`value` cut where `sep` matches outside braces."""
    parts, depth, start, i = [], 0, 0, 0
    while i < len(value):
        c = value[i]
        if c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
        elif depth == 0:
            m = sep.match(value, i)
            if m and m.end() > i:
                parts.append(value[start:i])
                start = i = m.end()
                continue
        i += 1
    parts.append(value[start:])
    return [p.strip() for p in parts if p.strip()]


AND = re.compile(r"\s+and\s+", re.I)
COMMA = re.compile(r",")
SPACE = re.compile(r"\s+")


def _family(name: str) -> str:
    """A name's family name: before the comma, else the last word; one wholly in braces whole."""
    n = name.strip()
    if n.startswith("{") and n.endswith("}") and _split_top(n, SPACE) == [n]:
        return _readable(n)
    before_comma = _split_top(n, COMMA)
    if "," in n and len(before_comma) > 1:
        return _readable(before_comma[0])
    words = _split_top(n, SPACE)
    return _readable(words[-1] if words else n)


def _authors(value: str | None) -> str:
    names = [_family(n) for n in _split_top(value or "", AND)]
    names = [n for n in names if n]
    if not names:
        return ""
    if len(names) == 1:
        return names[0]
    if len(names) == 2:
        return f"{names[0]} and {names[1]}"
    return f"{names[0]} et al."


def entries(text: str) -> list[dict]:
    """Each entry of a .bib (not @string, @preamble or @comment), in file order, as a
    person reads it: {key, type, title, authors, year, container, doi, line}. An entry
    that is never closed is listed too."""
    out = []
    for p, start, _ in located(text):
        if p["kind"] != "entry":
            continue
        f = field_map(p["text"])
        year = re.search(r"\d{4}", f.get("year") or "") or re.search(r"\d{4}", f.get("date") or "")
        container = next((f[n] for n in ("journal", "journaltitle", "booktitle", "publisher", "howpublished")
                          if f.get(n)), "")
        out.append({
            "key": p["key"], "type": p["type"], "title": _readable(f.get("title")),
            "authors": _authors(f.get("author") or f.get("editor")),
            "year": year.group() if year else "", "container": _readable(container),
            "doi": normal_doi(f.get("doi")) or "", "line": text.count("\n", 0, start) + 1,
        })
    return out


# ---------------------------------------------------------------------------
# Adding and refreshing
# ---------------------------------------------------------------------------

def single_entry(s: str) -> dict | None:
    """The one closed entry that `s` is, surrounding whitespace aside; None when it is
    anything else (several, loose text, not closed, @string ...)."""
    pieces = bib_pieces(s.strip())
    if len(pieces) != 1:
        return None
    p = pieces[0]
    return p if p["kind"] == "entry" and p["closed"] and p["key"] else None


def _no_unclosed(text: str) -> list[tuple[dict, int, int]]:
    """The text's pieces, after making sure every entry in it is closed: one that is not
    would swallow whatever came after it."""
    pieces = located(text)
    for p, _, _ in pieces:
        if not p["closed"]:
            what = f"the entry {p['key']}" if p["kind"] == "entry" else f"an @{p['kind']}"
            raise SystemExit(f"error: {what} in the .bib is never closed (a closing brace is missing); "
                             "close it first: nothing was changed")
    return pieces


def _checked_new(new) -> list[tuple[str, str]]:
    """Each new entry stripped, with its key; every one is checked before any is used."""
    out = []
    for i, s in enumerate(list(new)):
        p = single_entry(s) if isinstance(s, str) else None
        if p is None:
            raise SystemExit(f"error: new entry {i + 1} is not exactly one closed BibTeX entry: nothing was added")
        out.append((s.strip(), p["key"]))
    return out


def _append(text: str, entries_: list[str]) -> str:
    base = text.rstrip()
    return (base + "\n\n" if base else "") + "\n\n".join(entries_) + "\n"


def _merge_new(text: str, pieces: list[tuple[dict, int, int]], new: list[tuple[str, str]]) -> tuple[str, dict]:
    have = {}
    for p, _, _ in pieces:
        if p["kind"] == "entry":
            have.setdefault(p["key"].lower(), (p["key"], p["text"]))
    report: dict = {"added": [], "present": [], "conflicts": []}
    added = []
    for entry, key in new:
        known = have.get(key.lower())
        if known is None:
            have[key.lower()] = (key, entry)
            added.append(entry)
            report["added"].append(key)
        elif same_work(known[1], entry) is False:
            report["conflicts"].append(key)
        else:
            report["present"].append(known[0])
    return (_append(text, added) if added else text), report


def merge_add(text: str, new: list[str]) -> tuple[str, dict]:
    """`text` (a .bib) with the entries of `new` appended that it has no key for, and
    what became of each: {added, present, conflicts}. A key it has (in any case) for
    the same work, or one that cannot be told apart, is `present` (as the file spells
    it); for another work it is a conflict. Nothing already there changes."""
    pieces = _no_unclosed(text)
    return _merge_new(text, pieces, _checked_new(new))


def _same_but_private(a: str, b: str) -> bool:
    """Whether two entries differ only in the fields a reference manager keeps for itself
    (formats.without_private_fields: file, abstract, dates of filing ...): at least one
    has such a field, and with them left out both read as the same header, key and
    fields. Leaving them out lays the fields out anew, so between fields whitespace is not
    compared then; two entries without such fields are compared as they stand."""
    forms, dropped = [], False
    for entry in (a, b):
        text, gone = without_private_fields(entry.strip())
        dropped = dropped or bool(gone)
        m = BIB_ENTRY.match(text)
        if not m or not text.endswith(("}", ")")):
            return False
        key, *fields = _fields(text[m.end():-1])
        forms.append((m.group(1), key.strip(), tuple(f.strip() for f in fields if f.strip())))
    return dropped and forms[0] == forms[1]


def merge_refresh(text: str, fresh: dict[str, str], extra: list[str] | tuple[str, ...] = ()) -> tuple[str, dict]:
    """`text` with each entry whose key is in `fresh` replaced by the fresh text (unless
    that is another work: a conflict), then `extra` added as merge_add adds. An entry is
    unchanged when the texts are equal, or differ only in fields a reference manager
    keeps for itself (a PDF's path differs on every computer). Only the bytes of a
    replaced entry change. Returns the text and {updated, unchanged,
    untouched, added, conflicts}."""
    pieces = _no_unclosed(text)
    more = _checked_new(extra)
    by_key = {k.lower(): v for k, v in dict(fresh).items()}
    report: dict = {"updated": [], "unchanged": [], "untouched": [], "added": [], "conflicts": []}
    out, pos = [], 0
    for p, start, end in pieces:
        if p["kind"] != "entry":
            continue
        new = by_key.get(p["key"].lower())
        if new is None:
            report["untouched"].append(p["key"])
            continue
        new = new.strip()
        if same_work(p["text"], new) is False:
            report["conflicts"].append(p["key"])
        elif p["text"].strip() == new or _same_but_private(p["text"], new):
            report["unchanged"].append(p["key"])
        else:
            out += [text[pos:start], new]
            pos = end
            report["updated"].append(p["key"])
    updated = "".join(out) + text[pos:] if report["updated"] else text
    after, added = _merge_new(updated, located(updated) if report["updated"] else pieces, more)
    report["added"] = added["added"]
    # conflicts in file order, as the file spells them, each once; one with an entry of
    # `extra` added just before it (the file did not have it) comes last, as that entry spells it
    where: dict[str, tuple[int, str]] = {}
    for p, _, _ in pieces:
        if p["kind"] == "entry":
            where.setdefault(p["key"].lower(), (len(where), p["key"]))
    ranked = [where[k.lower()] for k in report["conflicts"]]
    ranked += [where.get(k.lower(), (len(where), k)) for k in added["conflicts"]]
    report["conflicts"] = []
    for _, k in sorted(ranked, key=lambda r: r[0]):
        if k.lower() not in {c.lower() for c in report["conflicts"]}:
            report["conflicts"].append(k)
    return (after if report["updated"] or report["added"] else text), report


# ---------------------------------------------------------------------------
# The paper's .bib files
# ---------------------------------------------------------------------------

NO_BIBLIOGRAPHY = ("error: this paper names no bibliography that is there to add to: name one in _quarto.yml "
                   "(`bibliography: references.bib`) and make the file")
EXPORTERS = ("better-bibtex", "zotero")
ITEM = re.compile(r"[A-Za-z0-9]{8}")                       # Zotero's own key of an item
THING = re.compile(r"(user|group:\d+)/([A-Za-z0-9]{8})")   # "<library>/<item>": anything else is a citation key


def _repo(cfg: dict) -> Path:
    return Path(cfg["repo"]).resolve()


def _rel(repo: Path, p: Path) -> str:
    try:
        return p.resolve().relative_to(repo).as_posix()
    except ValueError:
        return str(p)


def _read(path: Path) -> str:
    """A file's text, exactly (line endings and all). One that is not UTF-8 is not
    guessed at: it would be written back changed."""
    try:
        return path.read_bytes().decode("utf-8")
    except UnicodeDecodeError as e:
        raise SystemExit(f"error: {path.name} is not UTF-8 text ({e}); nothing was changed") from e


def bib_files(cfg: dict) -> list[Path]:
    """Every .bib the paper's documents cite from (the manuscript's, then the SI's), each once."""
    from . import formats, sends
    repo = _repo(cfg)
    out: list[Path] = []
    for doc in sends.documents(cfg, repo, sends.root_document(cfg, repo)):
        for p in formats.bibliography_files(repo, doc):
            if p not in out:
                out.append(p)
    return out


def target(cfg: dict) -> Path | None:
    """The .bib references from Zotero are added to: the first the paper cites from."""
    files = bib_files(cfg)
    return files[0] if files else None


def index(cfg: dict) -> dict:
    """The paper's references as its files have them: {files, target, entries (each
    with its `file`), duplicates (keys in more than one entry), problems}. Only the
    files are read: Zotero is not asked."""
    repo = _repo(cfg)
    files = bib_files(cfg)
    found: list[dict] = []
    problems: list[str] = []
    if not files:
        problems.append("This paper names no bibliography: add `bibliography: references.bib` to _quarto.yml "
                        "(and make the file).")
    for f in files:
        rel = _rel(repo, f)
        try:
            text = _read(f)
        except SystemExit as e:
            problems.append(str(e.code).removeprefix("error: "))
            continue
        found += [{**e, "file": rel} for e in entries(text)]
        for p in bib_pieces(text):
            if not p["closed"]:
                what = f"the entry {p['key']}" if p["kind"] == "entry" else f"an @{p['kind']}"
                problems.append(f"{rel}: {what} is never closed (a closing brace is missing), so nothing after it "
                                "is read, and no reference can be added to the file until it is closed.")
    seen: dict[str, list[str]] = {}
    for e in found:
        seen.setdefault(e["key"].lower(), []).append(e["key"])
    return {"files": [_rel(repo, f) for f in files], "target": _rel(repo, files[0]) if files else None,
            "entries": found, "duplicates": [ks[0] for ks in seen.values() if len(ks) > 1], "problems": problems}


def write(path: Path, text: str) -> bool:
    """Write `text` to `path` (UTF-8) whole or not at all: through a temporary file in
    the same folder, put in its place with os.replace. The file keeps its permission
    bits. False, and nothing touched, when the file already holds exactly that text."""
    path = Path(path)
    path = path.resolve() if path.exists() else path   # through a link, to the file it names
    data = text.encode("utf-8")
    try:
        if path.read_bytes() == data:
            return False
        mode = stat.S_IMODE(path.stat().st_mode)
    except FileNotFoundError:
        mode = 0o644
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.", suffix=".tmp")
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
            fh.flush()
            os.fsync(fh.fileno())
        if os.name != "nt":
            os.chmod(tmp, mode)
        os.replace(tmp, path)
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(tmp)
        raise
    return True


# ---------------------------------------------------------------------------
# The paper's link to Zotero ([zotero] in its settings)
# ---------------------------------------------------------------------------

def link_of(cfg: dict) -> dict:
    """The paper's [zotero] settings: {library, collection, exporter}, each None when not set."""
    z = cfg.get("zotero") if isinstance(cfg.get("zotero"), dict) else {}
    return {k: z.get(k) if isinstance(z.get(k), str) and z.get(k) else None
            for k in ("library", "collection", "exporter")}


def _new_settings(repo: Path, values: dict, exporter: str | None = None) -> tuple[Path, str | None]:
    """The settings file and its new text with [zotero] given `values`, and `exporter`
    unless the file names one already; None when nothing changes. Nothing is written."""
    path = kitconfig.config_path(repo)
    text = _read(path) if path.exists() else None
    base = text or ""
    values = dict(values)
    if exporter:
        try:
            have = tomllib.loads(base).get("zotero")
        except tomllib.TOMLDecodeError as e:
            raise SystemExit(f"error: {path.name} does not parse ({e}); fix it first") from e
        if not (isinstance(have, dict) and have.get("exporter")):
            values["exporter"] = exporter
    new = kitconfig.edit_table(base, "zotero", values)
    if text is None and new:
        new = "# Scriptorium's settings for this paper.\n\n" + new
    return path, (new if new != base else None)


def _set_exporter(cfg: dict) -> str | None:
    value = link_of(cfg)["exporter"]
    if value is not None and value not in EXPORTERS:
        raise SystemExit(f"error: [zotero] exporter in {kitconfig.CONFIG_NAME} is better-bibtex or zotero, "
                         f"not {value!r}")
    return value


def _lock(lock):
    return lock if lock is not None else contextlib.nullcontext()


def _store(tgt: Path, text: str, settings: tuple[Path, str | None]) -> None:
    """Write the .bib, then the settings, both worked out before either is written."""
    write(tgt, text)
    if settings[1] is not None:
        write(settings[0], settings[1])


# ---------------------------------------------------------------------------
# Taking references from Zotero
# ---------------------------------------------------------------------------

def _wanted(wanted) -> list[tuple[str, str | None, str]]:
    """Each wanted thing as ("item", library, item) or ("key", None, citation key); all checked first."""
    from .zotero import LIBRARY
    if not isinstance(wanted, list):
        raise SystemExit("error: items is a list of citation keys, \"<library>/<item>\" strings or "
                         "{library, item} objects")
    out = []
    for w in wanted:
        if isinstance(w, dict):
            lib, item = w.get("library"), w.get("item")
            if not (isinstance(lib, str) and LIBRARY.fullmatch(lib) and isinstance(item, str)
                    and ITEM.fullmatch(item.strip())):
                raise SystemExit(f"error: {w!r} is not {{library, item}} with a library (user or group:<id>) and "
                                 "an item key")
            out.append(("item", lib, item.strip()))
        elif isinstance(w, str) and w.strip():
            m = THING.fullmatch(w.strip())
            out.append(("item", m.group(1), m.group(2)) if m else ("key", None, w.strip()))
        else:
            raise SystemExit(f"error: {w!r} is not a citation key, \"<library>/<item>\" or {{library, item}}")
    return out


def _why_conflict(key: str) -> str:
    return f"the paper's .bib already has a different work under the key {key}"


def add(cfg: dict, wanted: list, zot: Zotero | None = None, lock=None) -> dict:
    """Take references from Zotero into the paper's .bib (target). Each wanted thing is
    a citation key (looked for in the order of the paper's libraries), "<library>/<item>"
    or {library, item}. Each is exported, then appended unless the file has its key:
    for the same work it is `present`, for another a conflict, and the file's entry
    stays. The key given back is always the exported entry's. Zotero is asked without
    `lock` held; the file is read, merged and written with it."""
    from .zotero import Zotero
    things = _wanted(wanted)
    tgt = target(cfg)
    if tgt is None:
        raise SystemExit(NO_BIBLIOGRAPHY)
    _no_unclosed(_read(tgt))   # before Zotero is asked: nothing could be added
    repo = _repo(cfg)
    chosen = _set_exporter(cfg)
    zot = zot or Zotero()
    bbt = zot.better_bibtex()
    exporter = chosen or ("better-bibtex" if bbt else "zotero")
    note = None
    if exporter == "better-bibtex" and not bbt:
        exporter = "zotero"
        note = ("Better BibTeX is not answering in Zotero, so these references were exported with Zotero's own "
                "BibTeX this time")

    keys_asked = list(dict.fromkeys(v for kind, _, v in things if kind == "key"))
    found = zot.find(keys_asked, zot.order(link_of(cfg)["library"])) if keys_asked else {}
    items: list[dict | None] = []
    failed: list[dict] = []
    for (kind, lib, v), w in zip(things, wanted):
        it = (found.get(v) or [None])[0] if kind == "key" else zot.item(lib, v)
        if it is None:
            failed.append({"wanted": dict(w) if isinstance(w, dict) else w,
                           "why": f"Zotero has no item with the citation key {v}" if kind == "key"
                           else f"Zotero has no item {lib}/{v}"})
        items.append(it)
    texts, bad = zot.export([it for it in items if it], exporter)
    why = {(b["library"], b["item"]): b["why"] for b in bad}
    news: list[str | None] = []
    for it, w in zip(items, wanted):
        text = texts.get((it["library"], it["item"])) if it else None
        if it and text is None:
            failed.append({"wanted": dict(w) if isinstance(w, dict) else w,
                           "why": why.get((it["library"], it["item"]), "it could not be exported")})
        news.append(text)

    with _lock(lock):
        current = _read(tgt)
        reports: list[dict | None] = []
        for n in news:   # one at a time, so that each wanted thing has its own outcome
            if n is None:
                reports.append(None)
                continue
            current, rep = merge_add(current, [n])
            reports.append(rep)
        _store(tgt, current, _new_settings(repo, {}, None if chosen else exporter))

    out: dict = {"file": _rel(repo, tgt), "added": [], "present": [], "conflicts": [], "failed": failed, "keys": [],
                 "exporter": exporter, "note": note}
    for rep in reports:
        if rep is None:
            out["keys"].append(None)
        elif rep["added"] or rep["present"]:
            key = (rep["added"] or rep["present"])[0]
            bucket = out["added"] if rep["added"] else out["present"]
            if key not in bucket:
                bucket.append(key)
            out["keys"].append(key)
        else:
            key = rep["conflicts"][0]
            if key not in [c["key"] for c in out["conflicts"]]:
                out["conflicts"].append({"key": key, "why": _why_conflict(key)})
            out["keys"].append(None)
    return out


def refresh(cfg: dict, zot: Zotero | None = None, lock=None) -> dict:
    """Bring the paper's .bib up to date with Zotero: each entry whose key Zotero has is
    replaced by Zotero's entry now (the first match, in the order of the paper's
    libraries, that is not another work), and the linked collection's items are added.
    Nothing is ever deleted; entries Zotero lacks stay as they are."""
    from .zotero import Zotero
    tgt = target(cfg)
    if tgt is None:
        raise SystemExit(NO_BIBLIOGRAPHY)
    repo = _repo(cfg)
    first: dict[str, str] = {}   # each key (lowercased) -> the file's first entry under it
    spelled: list[str] = []
    for p, _, _ in _no_unclosed(_read(tgt)):
        if p["kind"] == "entry" and p["key"].lower() not in first:
            first[p["key"].lower()] = p["text"]
            spelled.append(p["key"])
    chosen = _set_exporter(cfg)
    zot = zot or Zotero()
    bbt = zot.better_bibtex()
    exporter = chosen or ("better-bibtex" if bbt else "zotero")
    link = link_of(cfg)
    here = [lib["id"] for lib in zot.libraries()]
    skipped: list[str] = []
    if link["library"] and link["library"] not in here:
        skipped.append(f"The linked library {link['library']} is not in Zotero on this computer: the others were "
                       "looked in" + (", and the linked collection added nothing." if link["collection"] else "."))
    order = zot.order(link["library"])

    fresh: dict[str, str] = {}
    unknown: list[str] = []
    conflicts: list[dict] = []
    failed: list[dict] = []
    if exporter == "better-bibtex" and not bbt:
        skipped.append("Better BibTeX is not answering in Zotero, and this paper's references come from it: no entry "
                       "was refreshed.")
    elif spelled:
        # Each library's listing, in lookup order, for the keys not settled yet: a page of
        # 300 entries costs what one search for one key costs, so no key is searched for.
        pending = list(spelled)
        seen: set[str] = set()       # keys some library has
        different: set[str] = set()  # keys seen only as another work so far
        why: dict[str, tuple[str, str]] = {}   # key -> (library, why it gave no entry)
        for lib in order:
            if not pending:
                break
            listed = zot.entries_by_key(lib, pending)
            if not listed:
                continue
            seen.update(listed)
            if exporter == "better-bibtex":
                texts, bad = zot.bbt_export(lib, list(listed))
                for k, w in bad.items():
                    why.setdefault(k, (lib, w))
            else:
                texts = listed
            for k in [k for k in pending if k in texts]:
                if (single_entry(texts[k]) or {}).get("key") != k:
                    why.setdefault(k, (lib, "Zotero's entry for it does not have the key the paper uses"))
                elif same_work(first[k.lower()], texts[k]) is False:
                    different.add(k)
                else:
                    fresh[k] = texts[k]
                    pending.remove(k)
        unknown = [k for k in spelled if k not in seen]
        for k in pending:
            if k in different:
                conflicts.append({"key": k, "why": f"Zotero's item under the key {k} is a different work from the "
                                                   "paper's entry"})
            elif k in why:
                failed.append({"key": k, "library": why[k][0], "item": None, "why": why[k][1]})

    extra: list[str] = []
    if link["collection"] and not link["library"]:
        skipped.append(f"The collection {link['collection']} is set without its library ([zotero] library in "
                       f"{kitconfig.CONFIG_NAME}): it added nothing.")
    if link["collection"] and link["library"] in here:
        if link["collection"] not in {c["key"] for c in zot.collections(link["library"])}:
            skipped.append(f"The linked collection {link['collection']} is not in {link['library']} on this "
                           "computer: it added nothing.")
        else:
            items = zot.collection_items(link["library"], link["collection"])
            texts, bad = zot.export(items, exporter if exporter != "better-bibtex" or bbt else "zotero")
            extra = [texts[(it["library"], it["item"])] for it in items if (it["library"], it["item"]) in texts]
            failed += [{"key": next((it["key"] for it in items if it["item"] == b["item"]), None), **b} for b in bad]

    with _lock(lock):
        text, rep = merge_refresh(_read(tgt), fresh, extra)
        _store(tgt, text, _new_settings(repo, {}, None if chosen else exporter))
    for k in rep["conflicts"]:
        if k not in [c["key"] for c in conflicts]:
            conflicts.append({"key": k, "why": _why_conflict(k)})
    return {"file": _rel(repo, tgt), "updated": rep["updated"], "added": rep["added"],
            "unchanged": len(rep["unchanged"]), "unknown": unknown, "conflicts": conflicts, "failed": failed,
            "exporter": exporter, "skipped": " ".join(skipped) or None}


def link(cfg: dict, library: str | None, collection: str | None, zot: Zotero | None = None, lock=None) -> dict:
    """Link the paper to a Zotero library (searched first; where Refresh looks first) and,
    optionally, one of its collections (Refresh adds its items). Zotero is asked that
    both are there before anything is written; no library unlinks both."""
    from .zotero import LIBRARY, Zotero
    repo = _repo(cfg)
    collection = collection or None
    exporter = None
    if library is None:
        if collection:
            raise SystemExit("error: a collection is linked together with its library")
        values: dict = {"library": None, "collection": None}
    else:
        if not isinstance(library, str) or not LIBRARY.fullmatch(library):
            raise SystemExit(f"error: {library!r} is not a Zotero library (\"user\", or \"group:\" and the group's id)")
        if collection is not None and not isinstance(collection, str):
            raise SystemExit("error: collection is a collection's key, or nothing")
        zot = zot or Zotero()
        libraries = zot.libraries()
        if library not in [lib["id"] for lib in libraries]:
            raise SystemExit(f"error: Zotero on this computer has no library {library} (it has: "
                             + ", ".join(f"{lib['id']} ({lib['name']})" for lib in libraries) + ")")
        if collection and collection not in {c["key"] for c in zot.collections(library)}:
            raise SystemExit(f"error: Zotero has no collection {collection} in {library}")
        values = {"library": library, "collection": collection}
        if not _set_exporter(cfg):
            exporter = "better-bibtex" if zot.better_bibtex() else "zotero"
    with _lock(lock):
        path, new = _new_settings(repo, values, exporter)
        if new is not None:
            write(path, new)
        text = _read(path) if path.exists() else ""
    try:
        now = tomllib.loads(text).get("zotero")
    except tomllib.TOMLDecodeError as e:
        raise SystemExit(f"error: {path.name} does not parse ({e})") from e
    return link_of({"zotero": now if isinstance(now, dict) else {}})


# ---------------------------------------------------------------------------
# The command line
# ---------------------------------------------------------------------------

def _thing(w) -> str:
    return f"{w.get('library')}/{w.get('item')}" if isinstance(w, dict) else str(w)


def main(argv: list[str] | None = None, prog: str | None = None) -> int:
    """`scriptorium refs`: the paper's references, and Zotero's."""
    import argparse
    from .zotero import Zotero
    ap = argparse.ArgumentParser(prog=prog, description="The paper's references, and taking them from the Zotero "
                                 "app on this computer (it must be open, with \"Allow other applications on this "
                                 "computer to communicate with Zotero\" on in its Settings, under Advanced).")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("list", help="the entries of the paper's .bib files")
    sub.add_parser("status", help="whether Zotero can be read, and its libraries")
    s = sub.add_parser("search", help="search Zotero")
    s.add_argument("words", nargs="+")
    s.add_argument("--library", help="only this library (user, or group:<id>)")
    s.add_argument("--limit", type=int, default=25)
    a = sub.add_parser("add", help="add references from Zotero to the paper's .bib")
    a.add_argument("things", nargs="+", metavar="THING", help="a citation key, or <library>/<item>")
    sub.add_parser("refresh", help="bring the paper's .bib up to date with Zotero")
    li = sub.add_parser("link", help="the Zotero library (and collection) the paper is linked to")
    li.add_argument("--library", help="user, or group:<id>")
    li.add_argument("--collection", help="a collection's key, in that library")
    li.add_argument("--none", action="store_true", help="unlink the paper")
    args = ap.parse_args(argv)
    cfg = kitconfig.load(strict=False)

    if args.cmd == "list":
        info = index(cfg)
        for e in info["entries"]:
            print("  ".join(x for x in (e["key"], e["authors"], e["year"], e["title"]) if x)
                  + f"  ({e['file']}:{e['line']})")
        for k in info["duplicates"]:
            print(f"duplicate key: {k}")
        for p in info["problems"]:
            print(f"problem: {p}")
        return 0
    if args.cmd == "status":
        st = Zotero().status()
        print(f"Zotero: {st['state']}" + (f" (version {st['version']})" if st["version"] else ""))
        if st["message"]:
            print(st["message"])
        print(f"Better BibTeX: {st['better_bibtex'] or 'not answering'}")
        for lib in st["libraries"]:
            print(f"library: {lib['id']}  {lib['name']}")
        ln = link_of(cfg)
        print(f"linked: {ln['library'] or 'nothing'}" + (f", collection {ln['collection']}" if ln["collection"] else ""))
        print(f"exporter: {ln['exporter'] or 'not chosen yet'}")
        return 0 if st["state"] == "ok" else 1
    if args.cmd == "search":
        zot = Zotero()
        mine = {e["key"].lower() for e in index(cfg)["entries"]}
        for it in zot.search(" ".join(args.words), args.library, args.limit, first=link_of(cfg)["library"]):
            row = [it["key"] or "(no citation key)", it["creators"], it["year"], it["title"],
                   f"{it['library']}/{it['item']}"]
            print("  ".join(x for x in row if x)
                  + ("  (in this paper)" if it["key"] and it["key"].lower() in mine else ""))
        return 0
    if args.cmd == "add":
        res = add(cfg, list(args.things))
        for k in res["added"]:
            print(f"{k}  added to {res['file']}")
        for k in res["present"]:
            print(f"{k}  already in {res['file']}")
        for c in res["conflicts"]:
            print(f"{c['key']}  conflict: {c['why']}")
        for f in res["failed"]:
            print(f"{_thing(f['wanted'])}  failed: {f['why']}")
        if res["note"]:
            print(f"note: {res['note']}")
        return 1 if res["failed"] or res["conflicts"] else 0
    if args.cmd == "refresh":
        res = refresh(cfg)
        for k in res["updated"]:
            print(f"{k}  updated")
        for k in res["added"]:
            print(f"{k}  added")
        for c in res["conflicts"]:
            print(f"{c['key']}  conflict: {c['why']}")
        for f in res["failed"]:
            print(f"{f.get('key') or f['library'] + '/' + f['item']}  failed: {f['why']}")
        for k in res["unknown"]:
            print(f"{k}  not in Zotero (left as it is)")
        print(f"{res['unchanged']} unchanged, in {res['file']}")
        if res["skipped"]:
            print(f"note: {res['skipped']}")
        return 1 if res["failed"] or res["conflicts"] else 0
    # link
    if args.none and (args.library or args.collection):
        ap.error("--none unlinks: it takes no --library or --collection")
    if args.none:
        now = link(cfg, None, None)
    elif args.library:
        now = link(cfg, args.library, args.collection)
    elif args.collection:
        ap.error("--collection needs --library")
    else:
        now = link_of(cfg)
    print(f"library: {now['library'] or 'none'}")
    print(f"collection: {now['collection'] or 'none'}")
    print(f"exporter: {now['exporter'] or 'not chosen yet'}")
    return 0

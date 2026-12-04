"""Journals of the author's own: adding one, listing them, and choosing one for a paper.

    scriptorium journal [--json]                      the journals there are, and where each comes from
    scriptorium journal acs [--json]                  every ACS journal the installed achemso class knows
    scriptorium journal add --acs CODE                one of those, by achemso's code for it (ancac3)
    scriptorium journal add --rsc "Chemical Science"  an RSC journal, by its name
    scriptorium journal add --file nano.toml          a definition written by hand
    scriptorium journal add --extension FOLDER [--to elsevier-pdf]
                                                      a Quarto format extension that is on this computer
    scriptorium journal add --extension ORG/NAME --fetch
                                                      ... or one downloaded from GitHub with `quarto add`
    scriptorium journal remove KEY                    take one out of your own folder
    scriptorium journal use KEY [--figure-sizes]      make it this paper's journal

Scriptorium ships a few journals (formats.py); every other one is the author's. A
journal is a small .toml file: what it builds on (`extends`: a publisher's figure
sizes), its name, and a `[format]` table saying how it is typeset. The author's
journals live in one folder for all their papers, ~/.config/scriptorium/journals/
(config.personal_journals_dir), one <key>.toml each, and a paper names one by its
key: `journal = "ancac3"` in scriptorium.toml. `add` writes such a file:

  --acs        from the file the achemso class keeps for each ACS journal, which
               says its name, whether its sections are numbered and which kinds of
               manuscript it takes. Any journal achemso knows is one step.
  --rsc        an RSC journal: all of them are set in the same RSC-style layout
               (Scriptorium's own), so the definition records only the name.
  --file       a definition the author wrote, checked before it is kept.
  --extension  any other journal, through a Quarto format extension the author
               brings (a journal's own template, as Quarto packages them). The
               extension is copied beside the definition. With --fetch, and only
               then, `org/name` is downloaded from GitHub by `quarto add`.

A definition that cannot be used is never dropped from a listing: it is shown with
what is wrong, in words (formats.check_format).

`use` writes the one line `journal = "..."` into the paper's scriptorium.toml and
changes nothing else there. A paper keeps its own copy of the figure sizes (the
[journal_profile] table, which the paper's figure cells read), so these do not
follow the journal by themselves: `use` says where they differ, and with
--figure-sizes writes the new journal's sizes into that table as well.
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import tempfile
import tomllib
from datetime import date
from pathlib import Path

from . import config as kitconfig
from . import texpackages
from . import formats
from . import texdiff
from ._fs import is_link_or_junction, unlink_or_rmtree

KEY = re.compile(r"[a-z0-9][a-z0-9_-]*")
ON_GITHUB = re.compile(r"[A-Za-z0-9][\w.-]*/[\w.-]+(@[\w./-]+)?")
PUBLISHERS = {"acs": "American Chemical Society", "rsc": "Royal Society of Chemistry"}


# ---------------------------------------------------------------------------
# The paper, and the journals there are
# ---------------------------------------------------------------------------

def paper(start: Path | None = None) -> dict:
    """The paper's folder, its settings file and the `journal` written there, read
    without resolving that journal: a paper that names a journal this computer does
    not have (it was added on another one) must still be listed and put right."""
    repo = kitconfig.find_repo(start)
    path = kitconfig.config_path(repo)
    try:
        raw = tomllib.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
    except tomllib.TOMLDecodeError as e:
        raise SystemExit(f"error: {path.name} does not parse ({e})") from e
    journal = raw.get("journal") if isinstance(raw.get("journal"), str) and raw.get("journal") else None
    return {"repo": repo, "path": path, "raw": raw, "journal": journal,
            "problem": formats.missing_journal({"repo": str(repo), "journal": journal})}


def _typeset(d: dict) -> str:
    """How a journal is typeset, in a few words."""
    spec = d["profile"].get("format") if isinstance(d["profile"].get("format"), dict) else {}
    if d["kind"] == "achemso":
        return f"the achemso class, as its journal {spec.get('code')}"
    if d["kind"] == "springer":
        return "Springer Nature’s sn-jnl class"
    if d["kind"] == "rsc":
        return "Scriptorium's own RSC-style layout"
    if d["kind"] == "quarto":
        return f"the Quarto format {spec.get('to')}, from the extension {spec.get('extension')}"
    return ""


def listing(start: Path | None = None) -> dict:
    """Every journal there is: {journals: [...], folder, paper}. A journal is {key,
    name, short_name, publisher, kind, typeset, family, origin (shipped, personal or
    paper), source (its file), own (it is this paper's), layouts, sends, available,
    missing, problem, removable, figure}. `available` is whether it can be typeset
    on this computer; when it cannot, `problem` says what is wrong with the
    definition. An optional `fetch_template` names a downloadable template. `missing` lists the TeX
    files the layout it sends needs. `folder` is the author's own folder of journals and `paper`
    describes the paper's settings."""
    p = paper(start)
    cfg = {"repo": str(p["repo"]), "journal": p["journal"]}
    by_journal: dict[str, list[dict]] = {}
    for f in formats.formats(cfg):
        if f["journal"]:
            by_journal.setdefault(f["journal"], []).append(f)
    rows = []
    for key, d in formats.definitions(cfg).items():
        prof, mine = d["profile"], by_journal.get(key, [])
        sends = next((f for f in mine if f["sends"]), None)
        rows.append({
            "key": key,
            "name": prof.get("name") or key,
            "short_name": prof.get("short_name") or None,
            "publisher": prof.get("publisher") or None,
            "kind": d["kind"],
            "typeset": _typeset(d),
            "family": d["family"],
            "origin": d["origin"],
            "source": d["source"],
            "own": formats.journal_key(p["journal"] or "") == key,
            "layouts": [] if d["problem"] else [f["layout"] for f in mine],
            "sends": None if d["problem"] or not sends else sends["layout"],
            "available": not d["problem"] and any(f["available"] for f in mine),
            "missing": [] if d["problem"] or not sends else sends["missing"],
            "problem": d["problem"],
            **({"fetch_template": sends["fetch_template"]} if sends and sends.get("fetch_template") else {}),
            "removable": d["origin"] == "personal",
            "figure": prof.get("figure") if isinstance(prof.get("figure"), dict) else {},
            **({"shadows": d["shadows"]} if d.get("shadows") else {}),
        })
    return {"journals": rows, "folder": str(kitconfig.personal_journals_dir()),
            "paper": {"journal": p["journal"], "file": str(p["path"]), "problem": p["problem"]}}


def _acs_catalog() -> dict:
    cat = formats.acs_catalog()
    if not cat["journals"] and texpackages.owned():
        texpackages.install_file("achemso.cls", texdiff.tex_env())
        cat = formats.acs_catalog()
    return cat


def acs() -> dict:
    """Every ACS journal the installed achemso class knows: {achemso (its version),
    journals: [{code, name, numbered, sections, types, default_type, si, key,
    origin}], problem}. `key` is the journal's key when it is one already (it ships,
    or was added), with where from in `origin`; `name` is the abbreviated title, as
    achemso has it. Without achemso the list is empty and `problem` says so."""
    cat = _acs_catalog()
    have: dict[str, dict] = {}
    for key, d in formats.definitions(None, check_tex=False).items():
        spec = d["profile"].get("format")
        if isinstance(spec, dict) and spec.get("kind") == "achemso" and spec.get("code"):
            have.setdefault(str(spec["code"]), {"key": key, "origin": d["origin"]})
    rows = [{**j, **have.get(code, {"key": None, "origin": None})}
            for code, j in sorted(cat["journals"].items(), key=lambda item: item[1]["name"].lower())]
    return {"achemso": cat["version"], "folder": cat["folder"], "journals": rows,
            "problem": None if rows else NO_ACHEMSO}


NO_ACHEMSO = ("this computer's LaTeX has no achemso class, which is what knows the ACS journals. "
              f"{texpackages.SETUP} To add it to your own TeX Live, run `tlmgr install achemso`.")


# ---------------------------------------------------------------------------
# Adding and removing
# ---------------------------------------------------------------------------

def slug(text: str) -> str:
    """A key from a name: `Chemical Science` -> `chemical-science`."""
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")


def _free_key(key: str, replace: bool) -> Path:
    """Where the definition `key` goes, after checking that it may go there."""
    if not KEY.fullmatch(key):
        raise SystemExit(f"error: a journal's key is the name of its file: lower-case letters, digits and hyphens, "
                         f"not {key!r}")
    if key in kitconfig.profile_names():
        what = "journal" if (kitconfig.JOURNALS / f"{key}.toml").exists() else "publisher's profile"
        raise SystemExit(f"error: `{key}` is a {what} that ships with Scriptorium; give this journal another key")
    dest = kitconfig.personal_journals_dir() / f"{key}.toml"
    if dest.exists() and not replace:
        raise SystemExit(f"error: you already have a journal `{key}` ({dest}); remove it first, or replace it "
                         "(--replace)")
    return dest


def _value(v) -> str:
    return "true" if v is True else "false" if v is False else json.dumps(v, ensure_ascii=False)


def _definition_text(comment: list[str], top: dict, fmt: dict) -> str:
    lines = [f"# {c}" for c in comment]
    lines += [f"{k} = {_value(v)}" for k, v in top.items() if v is not None]
    lines += ["", "[format]"] + [f"{k} = {_value(v)}" for k, v in fmt.items() if v is not None]
    return "\n".join(lines) + "\n"


def fetch_extension(spec: str, scratch: Path) -> Path:
    """Download a Quarto extension from GitHub (`org/name`, as `quarto add` takes it)
    into `scratch`, an empty folder, and return that folder, which then holds
    `_extensions/`. Only ever at the author's own asking: it reaches the network."""
    if not shutil.which("quarto"):
        raise SystemExit("error: quarto was not found on the PATH (https://quarto.org)")
    scratch.mkdir(parents=True, exist_ok=True)
    r = subprocess.run([texdiff.quarto_command(), "add", spec, "--no-prompt"], cwd=scratch,
                       capture_output=True, text=True, timeout=600, stdin=subprocess.DEVNULL)
    if r.returncode != 0 or not (scratch / "_extensions").is_dir():
        log = re.sub(r"\x1b\[[0-9;?]*[A-Za-z]", "", r.stdout + r.stderr)
        raise SystemExit(f"error: `quarto add {spec}` brought no extension:\n{log[-1500:]}")
    return scratch


def _pick_extension(found: list[dict], to: str | None, where: str) -> tuple[dict, str]:
    """The extension and the format to render, from those a folder holds."""
    with_pdf = [e for e in found if "pdf" in e["formats"]]
    if to:
        hit = next((e for e in found if to in [f"{e['name']}-{b}" for b in e["formats"]]), None)
        if not hit:
            has = [f"{e['name']}-{b}" for e in found for b in e["formats"]]
            raise SystemExit(f"error: {where} has no format `{to}`; it has: {', '.join(has) or 'none'}")
        if not to.endswith("-pdf"):
            raise SystemExit(f"error: `{to}` is not a PDF format, and a journal is rendered to PDF"
                             + (f"; this extension's is `{hit['name']}-pdf`" if "pdf" in hit["formats"] else ""))
        return hit, to
    if not found:
        raise SystemExit(f"error: {where} holds no Quarto extension: neither an `_extension.yml` of its own nor an "
                         "`_extensions` folder with one inside")
    if not with_pdf:
        has = [f"{e['name']}-{b}" for e in found for b in e["formats"]]
        raise SystemExit(f"error: no extension in {where} gives a PDF format, which is what a journal is rendered "
                         f"in; it has: {', '.join(has) or 'no formats'}")
    if len(with_pdf) > 1:
        raise SystemExit(f"error: {where} holds {len(with_pdf)} extensions with a PDF format; say which with --to: "
                         + ", ".join(f"{e['name']}-pdf" for e in with_pdf))
    return with_pdf[0], f"{with_pdf[0]['name']}-pdf"


def add(*, acs: str | None = None, rsc: str | None = None, file: str | Path | None = None,
        springer: str | None = None, reference_style: str | None = None,
        extension: str | Path | None = None, to: str | None = None, fetch: bool = False, key: str | None = None,
        name: str | None = None, short_name: str | None = None, replace: bool = False,
        start: Path | None = None) -> dict:
    """Add a journal to the author's own folder, from one of: `acs`, an ACS journal's
    achemso code (or its abbreviated title); `rsc` or `springer`, a journal name; `file`, a
    definition written by hand; `extension`, a folder that holds a Quarto format
    extension (or `org/name` on GitHub, downloaded only when `fetch` says so), with
    `to` naming the format when the folder gives a choice. Returns {key, source,
    journal (as listing() gives it), notes}."""
    if sum(bool(source) for source in (acs, rsc, springer, file, extension)) != 1:
        raise SystemExit("error: add one journal, from one of: an ACS journal's achemso code (--acs), an RSC "
                         "journal's name (--rsc), a Springer Nature journal (--springer), a definition file (--file), "
                         "a Quarto extension (--extension)")
    notes: list[str] = []
    today = date.today().isoformat()

    if reference_style and not springer:
        raise SystemExit("error: --reference-style goes with --springer")
    if file:
        src = Path(file).expanduser().resolve()
        if not src.is_file():
            raise SystemExit(f"error: there is no file {src}")
        key = key or slug(src.stem)
        dest = _free_key(key, replace)
        earlier = dest.read_bytes() if dest.exists() else None
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(src.read_bytes())
        try:
            problem = formats.definitions(None)[key]["problem"]
            if problem:
                raise SystemExit(f"error: {src.name} cannot be used as a journal: {problem}")
        except BaseException:   # nothing that cannot be used is kept, whatever stopped the check
            if earlier is None:
                dest.unlink(missing_ok=True)
            else:
                dest.write_bytes(earlier)
            raise
    elif acs:
        cat = _acs_catalog()
        if not cat["journals"]:
            raise SystemExit(f"error: {NO_ACHEMSO}")
        asked = acs.strip()
        j = cat["journals"].get(asked) or next((x for x in cat["journals"].values()
                                                if x["name"].lower() == asked.lower()), None)
        if not j:
            raise SystemExit(f"error: achemso {cat['version']} has no journal {asked!r}; `scriptorium journal acs` "
                             f"lists the {len(cat['journals'])} it has, each with its code")
        shipped = next((k for k, d in formats.definitions(None, check_tex=False).items() if d["origin"] == "shipped"
                        and (d["profile"].get("format") or {}).get("code") == j["code"]), None)
        if shipped and not key:
            raise SystemExit(f"error: {j['name']} ships with Scriptorium as `{shipped}`; there is nothing to add "
                             f"(`scriptorium journal use {shipped}` makes it a paper's journal)")
        key = key or j["code"].lower()
        dest = _free_key(key, replace)
        comment = [f"{j['name']}: added by `scriptorium journal add --acs {j['code']}` on {today}, from the file",
                   f"achemso {cat['version']} keeps for the journal (achemso-{j['code']}.cfg). The figure sizes are",
                   "those of the `acs` profile, which follows the rules every ACS journal shares; the journal's",
                   "own part of ACS's author guidelines was not read (a [journal_guidelines] table with `read`,",
                   "`source` and `asks` records one that was)."]
        if not name:
            notes.append(f"achemso has the abbreviated title only ({j['name']}): the full name can be written "
                         f"into `name` in {dest}")
        if not j["sections"]:
            comment.append("achemso prints no section headings for this journal.")
            notes.append(f"achemso prints no section headings for {j['name']}: in its class layouts the paper's "
                         "headings are left out (the `template` layout keeps them)")
        if not j["si"]:
            notes.append(f"achemso has no Supporting Information layout for {j['name']}: the SI is set as a "
                         f"{j['default_type']}")
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(_definition_text(comment, {
            "extends": "acs", "name": name or j["name"], "short_name": short_name or j["name"],
            "publisher": PUBLISHERS["acs"], "checked": False,
        }, {"kind": "achemso", "code": j["code"], "manuscript_types": j["types"] or ["article"],
            "number_sections": j["numbered"]}), encoding="utf-8")
    elif springer:
        title = " ".join(springer.split())
        style = reference_style or "sn-basic"
        if style not in formats.SPRINGER_STYLES:
            raise SystemExit("error: choose a reference style from " + ", ".join(formats.SPRINGER_STYLES))
        key = key or slug(title)
        dest = _free_key(key, replace)
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(_definition_text(
            [f"Added with scriptorium journal add --springer on {today}. Check this journal's own guidelines."],
            {"extends": "springer", "publisher": "Springer Nature", "name": name or title,
             "short_name": short_name or title, "checked": False},
            {"kind": "springer", "reference_style": style}), encoding="utf-8")
    elif rsc:
        title = re.sub(r"\s+", " ", rsc).strip()
        key = key or slug(title)
        dest = _free_key(key, replace)
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(_definition_text([
            f"{title}: added by `scriptorium journal add --rsc` on {today}. Every RSC journal is set in the same",
            "RSC-style layout, which is Scriptorium's own and not RSC's template (RSC's guidelines say its",
            "template is optional); the figure sizes are those of the `rsc` profile, which follows the rules RSC's",
            "journals share. The journal's own part of the author guidelines was not read.",
        ], {"extends": "rsc", "name": name or title, "short_name": short_name or title,
            "publisher": PUBLISHERS["rsc"], "checked": False},
            {"kind": "rsc", "manuscript_types": ["article"], "number_sections": True}), encoding="utf-8")
        notes.append("the layout is Scriptorium's own RSC-style one, the same for every RSC journal. Its headings "
                     f"are numbered (`number_sections` in {dest}): RSC typesets an accepted article again in its "
                     f"house style, so that is yours to choose. {title}'s own part of the author guidelines was not "
                     "read")
    else:
        with tempfile.TemporaryDirectory(prefix="scriptorium-extension-") as tmp:
            src = Path(extension).expanduser()
            where = str(src)
            if not src.exists():
                if not ON_GITHUB.fullmatch(str(extension)):
                    raise SystemExit(f"error: {src} is not a folder on this computer")
                if not fetch:
                    raise SystemExit(f"error: {extension} is not a folder on this computer. If it is a Quarto "
                                     f"extension on GitHub (github.com/{str(extension).split('@')[0]}), it can be "
                                     "downloaded with `quarto add`: ask for that with --fetch. Nothing is "
                                     "downloaded unasked")
                src = fetch_extension(str(extension), Path(tmp) / "fetched")
                where = f"github.com/{str(extension).split('@')[0]}"
                notes.append(f"downloaded from GitHub ({where}) with `quarto add {extension}`")
            ext, to = _pick_extension(formats.extensions_in(src), to, where)
            key = key or slug(ext["name"])
            dest = _free_key(key, replace)
            kept = dest.with_suffix("")   # <key>/ beside <key>.toml: the extension, as Quarto lays one out
            unlink_or_rmtree(kept)
            shutil.copytree(ext["dir"], kept / "_extensions" / ext["id"], symlinks=False)
            title = name or ext["title"]
            dest.write_text(_definition_text([
                f"{title}: added by `scriptorium journal add --extension` on {today}, from {where}.",
                f"It is typeset by the Quarto extension {ext['id']}, a copy of which is in the folder {key}/ beside",
                "this file. The figure sizes are the `generic` profile's until the journal's are written here",
                "(figure.single_column_cm = 8.5, and so on).",
            ], {"extends": "generic", "name": title, "short_name": short_name or title, "checked": False},
                {"kind": "quarto", "extension": ext["id"], "to": to, "folder": key}), encoding="utf-8")
        notes += ["a Quarto extension runs code of its own (its filters) whenever the paper is rendered with it: "
                  "keep only extensions you trust",
                  f"the figure sizes are the `generic` profile's: write the journal's own into {dest}"]

    row = next(r for r in listing(start)["journals"] if r["key"] == key)
    if row["problem"]:
        notes.append(f"it cannot be used yet: {row['problem']}")
    return {"key": key, "source": str(dest), "journal": row, "notes": notes}


def remove(key: str, start: Path | None = None) -> dict:
    """Take a journal out of the author's own folder: its definition, and the Quarto
    extension kept with it. Returns {key, removed, notes}. `key` is a key, or the name
    a file put there by hand is listed under (`Nano`); never a path."""
    folder = kitconfig.personal_journals_dir()
    dest = folder / f"{key}.toml"
    listed = {p.stem for p in folder.glob("*.toml")} if folder.is_dir() else set()
    if not key or "/" in key or ".." in key or not (KEY.fullmatch(key) or key in listed) or not dest.is_file():
        d = formats.definitions({"repo": str(paper(start)["repo"]), "journal": paper(start)["journal"]},
                                check_tex=False).get(key)
        if d and d["origin"] == "shipped":
            raise SystemExit(f"error: `{key}` ships with Scriptorium and cannot be removed")
        if d and d["origin"] == "paper":
            raise SystemExit(f"error: `{key}` is this paper's own file ({d['source']}), not one of your folder's")
        raise SystemExit(f"error: you have no journal `{key}` in {folder}")
    removed = [str(dest)]
    dest.unlink()
    kept = dest.with_suffix("")
    if kept.is_dir() or is_link_or_junction(kept):
        unlink_or_rmtree(kept)
        removed.append(str(kept))
    p = paper(start)
    notes = ([f"this paper still names it (`journal = \"{key}\"` in {p['path'].name}): choose another with "
              "`scriptorium journal use`"] if formats.journal_key(p["journal"] or "") == key else [])
    return {"key": key, "removed": removed, "notes": notes}


# ---------------------------------------------------------------------------
# The paper's journal
# ---------------------------------------------------------------------------

def edit_key(text: str, key: str, value: str | None) -> str:
    """`text` (a scriptorium.toml) with its top-level `key` set to the string `value`,
    or taken out when `value` is empty. Only that one line changes: every other byte,
    comments and line endings included, stays as it was. This is pyenv.edit_python_key
    for any key (it reads TOML the same way, with pyenv's own scanner), and like it
    the result is checked by reading both versions: anything but the one key
    differing is refused."""
    from .pyenv import ANY_KEY, _scan
    try:
        before = tomllib.loads(text)
    except tomllib.TOMLDecodeError as e:
        raise SystemExit(f"error: the settings file does not parse ({e}); fix it before changing `{key}`") from e
    key_line = re.compile(rf"""^(\s*{re.escape(key)}\s*=\s*)("(?:[^"\\]|\\.)*"|'[^']*')(\s*(?:\#.*)?)$""")
    eol = "\r\n" if "\r\n" in text else "\n"
    lines = text.splitlines(keepends=True)
    state: list = [None, 0]
    key_at = last_end = first_table = None   # the key's line; the last top-level value's last line; the first [table]
    in_value = False
    for i, line in enumerate(lines):
        if state == [None, 0]:
            if line.lstrip().startswith("["):
                first_table = i
                break
            in_value = bool(ANY_KEY.match(line))
            if re.match(rf"\s*{re.escape(key)}\s*=", line):
                key_at = i
        _scan(line.rstrip("\r\n"), state)
        if in_value:
            last_end = i
    quoted = json.dumps(value, ensure_ascii=False) if value else None
    if key_at is not None:
        body = lines[key_at].rstrip("\r\n")
        m = key_line.match(body)
        if not m:
            raise SystemExit(f"error: the `{key}` line of the settings file is not a plain string; change it by hand")
        if quoted:
            lines[key_at] = m.group(1) + quoted + m.group(3) + lines[key_at][len(body):]
        else:
            del lines[key_at]
    elif quoted:
        new = f"{key} = {quoted}{eol}"
        if last_end is not None:
            at = last_end + 1          # with the other top-level keys, after the last of them
        else:
            # no key above the first table: before it, and before the comment lines sitting on it
            at = len(lines) if first_table is None else first_table
            while first_table is not None and at > 0 and lines[at - 1].lstrip().startswith("#"):
                at -= 1
            if at < len(lines):
                new += eol
        if at > 0 and not lines[at - 1].endswith(("\n", "\r")):
            lines[at - 1] += eol
        lines.insert(at, new)
    out = "".join(lines)
    want = {k: v for k, v in before.items() if k != key}
    if value:
        want[key] = value
    try:
        after = tomllib.loads(out)
    except tomllib.TOMLDecodeError:
        after = None
    if after != want:
        raise SystemExit(f"error: could not change `{key}` in the settings file without touching something else; "
                         "change it by hand")
    return out


TABLE = re.compile(r"^\s*\[\s*([^\[\]]+?)\s*\]\s*(?:#.*)?$")
SIZE_LINE = re.compile(r"^(\s*)((?:figure\s*\.\s*)?[A-Za-z0-9_]+)(\s*=\s*)([^#\r\n]*?)(\s*(?:#.*)?)$")


def edit_figure_sizes(text: str, sizes: dict) -> tuple[str, list[str]]:
    """`text` (a scriptorium.toml) with the figure sizes in its [journal_profile] table
    set to `sizes`, where the table has a line for them (`figure.dpi = 600` there, or
    `dpi = 600` under [journal_profile.figure]); a file with no such table is given
    one, at its end, and so is one whose table says nothing of figures. Nothing else
    changes. Returns the new text and the keys that were written; checked like edit_key,
    and a size that has no such line to write it on (the sizes are an inline table,
    `figure = {dpi = 600}`) is refused the same way."""
    before = tomllib.loads(text)
    eol = "\r\n" if "\r\n" in text else "\n"
    written: list[str] = []
    if "journal_profile" not in before:
        if not sizes:
            return text, written
        written = list(sizes)
        out = (text + ("" if not text or text.endswith(("\n", "\r")) else eol) + eol
               + "# The journal's figure sizes: the paper's figure cells read them from here." + eol
               + "[journal_profile]" + eol + "".join(f"figure.{k} = {_value(v)}{eol}" for k, v in sizes.items()))
        want = {**before, "journal_profile": {"figure": dict(sizes)}}
    else:
        lines = text.splitlines(keepends=True)
        table = ""
        for i, line in enumerate(lines):
            body = line.rstrip("\r\n")
            head = TABLE.match(body)
            if head:
                table = re.sub(r"\s*\.\s*", ".", head.group(1))
                continue
            m = SIZE_LINE.match(body) if table in ("journal_profile", "journal_profile.figure") else None
            if not m:
                continue
            name = re.sub(r"\s", "", m.group(2))
            if (table == "journal_profile") != name.startswith("figure."):
                continue
            k = name.removeprefix("figure.")
            if k in sizes and k not in written:
                lines[i] = m.group(1) + m.group(2) + m.group(3) + _value(sizes[k]) + m.group(5) + line[len(body):]
                written.append(k)
        out = "".join(lines)
        want = json.loads(json.dumps(before))
        for k in written:
            want["journal_profile"]["figure"][k] = sizes[k]
        if sizes and isinstance(before["journal_profile"], dict) and "figure" not in before["journal_profile"]:
            # the table is there and says nothing of figures: their sizes get a table of their own, at the end
            written = list(sizes)
            out += (("" if not out or out.endswith(("\n", "\r")) else eol) + eol
                    + "# The journal's figure sizes: the paper's figure cells read them from here." + eol
                    + "[journal_profile.figure]" + eol + "".join(f"{k} = {_value(v)}{eol}" for k, v in sizes.items()))
            want["journal_profile"]["figure"] = dict(sizes)
    try:
        after = tomllib.loads(out)
    except tomllib.TOMLDecodeError:
        after = None
    if after != want or set(written) != set(sizes):
        raise SystemExit("error: could not change the figure sizes in the settings file without touching something "
                         "else; change them by hand ([journal_profile])")
    return out, written


def use(journal: str | None, start: Path | None = None, figure_sizes: bool = False) -> dict:
    """Make `journal` the paper's own: write `journal = "..."` into its scriptorium.toml
    (the file is made if there is none; an empty name takes the line out), changing
    nothing else in it. `journal` is a key from listing(), a publisher's profile
    (acs), or the path of a .toml of the paper's.

    The paper's figure cells do not follow by themselves: they read the figure sizes
    from the paper's own [journal_profile] table (figlib.py), which this leaves
    alone unless `figure_sizes` asks for the new journal's to be written there too.
    Returns {journal, was, changed, file, is_journal, figure: {paper, journal, kept,
    written}, notes}: `paper` are the sizes the paper's cells draw at after this,
    `journal` the journal's own, `kept` where the paper's still differ from them,
    and `written` what was changed in the table, from what to what."""
    p = paper(start)
    repo, path = p["repo"], p["path"]
    value = (journal or "").strip() or None
    label = value
    if value and value.endswith(".toml"):
        f = Path(value).expanduser()
        f = (f if f.is_absolute() else repo / f).resolve()
        if not f.is_file():
            raise SystemExit(f"error: there is no file {f}")
        value = f.relative_to(repo.resolve()).as_posix() if f.is_relative_to(repo.resolve()) else str(f)
    elif value and not kitconfig.profile_path(value, repo).exists():
        known = [r["key"] for r in listing(start)["journals"]]
        raise SystemExit(f"error: there is no journal {value!r}; there are: {', '.join(known)} (and the publishers' "
                         f"profiles {', '.join(sorted(q.stem for q in kitconfig.PROFILES.glob('*.toml')))})")
    d = formats.definitions({"repo": str(repo), "journal": value}).get(formats.journal_key(value)) if value else None
    if d and d["problem"]:
        raise SystemExit(f"error: the journal {formats.journal_key(value)} cannot be used: {d['problem']} "
                         f"(it is defined in {d['source']})")
    if d:
        label = d["profile"].get("short_name") or d["profile"].get("name") or label

    own = p["raw"].get("journal_profile") if isinstance(p["raw"].get("journal_profile"), dict) else {}
    drawn = dict(own.get("figure")) if isinstance(own.get("figure"), dict) else {}
    figure = kitconfig.profile(value, repo).get("figure") if value else None
    theirs = dict(figure) if isinstance(figure, dict) else {}   # (a paper's own profile is not checked as a journal is)
    written: dict[str, dict] = {}
    if not path.exists():
        text, new = "", (f"# Scriptorium's settings for this paper.\njournal = {json.dumps(value)}\n" if value else "")
    else:
        text = path.read_bytes().decode("utf-8")
        new = edit_key(text, "journal", value)
    if figure_sizes and value and new:
        sizes = {k: v for k, v in theirs.items() if not drawn or (k in drawn and drawn[k] != v)}
        new, keys = edit_figure_sizes(new, sizes)
        written = {k: {"from": drawn.get(k), "to": theirs[k]} for k in keys}
        drawn.update({k: theirs[k] for k in keys})
    if new != text:
        path.write_bytes(new.encode("utf-8"))
    kept = {k: {"paper": v, "journal": theirs[k]} for k, v in drawn.items() if k in theirs and theirs[k] != v}

    notes = []
    if written:
        notes.append(f"{label}'s figure sizes were written into {path.name}: "
                     + ", ".join(f"{k} {v['from']} -> {v['to']}" if v["from"] is not None else f"{k} {v['to']}"
                                 for k, v in written.items())
                     + ". Figures already drawn keep their size until their cells run again.")
    if kept:
        notes.append(f"This paper keeps its own figure sizes in {path.name} ([journal_profile]), and its figure cells "
                     f"read them from there: they are as they were. {label}'s differ: "
                     + ", ".join(f"{k} {v['journal']} (the paper has {v['paper']})" for k, v in kept.items())
                     + ". Choosing the journal with its figure sizes (--figure-sizes) writes them into the file.")
    elif theirs and not drawn:
        notes.append(f"This paper has no figure sizes of its own in {path.name} ([journal_profile]), which is where "
                     f"its figure cells read them: they draw at the figure helpers' defaults, not at {label}'s. "
                     "Choosing the journal with its figure sizes (--figure-sizes) writes them into the file.")
    elif value and not written:
        notes.append(f"The paper's figure sizes are {label}'s already.")
    if value and not d:
        notes.append(f"`{value}` is a profile of figure sizes, not a journal with a layout of its own: it adds "
                     "nothing to `scriptorium formats`.")
    return {"journal": value, "was": p["journal"], "changed": new != text, "file": str(path), "is_journal": bool(d),
            "figure": {"paper": drawn, "journal": theirs, "kept": kept, "written": written}, "notes": notes}


# ---------------------------------------------------------------------------
# Command line
# ---------------------------------------------------------------------------

def _print_listing(got: dict) -> None:
    print("Journals (scriptorium journal use KEY makes one this paper's):\n")
    for r in got["journals"]:
        mark = "*" if r["own"] else " "
        name = r["name"] + (f" ({r['short_name']})" if r["short_name"] and r["short_name"] != r["name"] else "")
        print(f"{mark} {r['key']:<16} {name}" + (f", {r['publisher']}" if r["publisher"] else ""))
        where = {"shipped": "ships with Scriptorium", "personal": "yours", "paper": "this paper's own file"}[r["origin"]]
        if r["problem"]:
            print(f"  {'':<16} {where}: CANNOT BE USED: {r['problem']}\n  {'':<16} ({r['source']})")
        else:
            lacks = "" if r["available"] else f"; this computer's LaTeX lacks {', '.join(r['missing'])}"
            if r.get("fetch_template"):
                lacks += f". Run `scriptorium template {r['fetch_template']} --fetch`."
            print(f"  {'':<16} {where}: {r['typeset']}{lacks}")
    if got["paper"]["problem"]:
        print(f"\n{got['paper']['problem']}")
    elif any(r["own"] for r in got["journals"]):
        print("\n* this paper's journal")
    print(f"\nYour own journals are kept in {got['folder']} (scriptorium journal add ...).")


def main(argv: list[str] | None = None, prog: str | None = None) -> int:
    ap = argparse.ArgumentParser(prog=prog, description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--json", action="store_true", help="print JSON")
    sub = ap.add_subparsers(dest="cmd")
    sub.add_parser("list", help="the journals there are (the default)").add_argument("--json", action="store_true")
    sub.add_parser("acs", help="every ACS journal the installed achemso knows").add_argument("--json",
                                                                                           action="store_true")
    p = sub.add_parser("add", help="add a journal to your own folder")
    p.add_argument("--acs", metavar="CODE", help="an ACS journal, by achemso's code for it (see `journal acs`)")
    p.add_argument("--springer", metavar="NAME", help="a Springer Nature journal, by its name")
    p.add_argument("--reference-style", choices=formats.SPRINGER_STYLES, help="the Springer class style option")
    p.add_argument("--rsc", metavar="NAME", help="an RSC journal, by its name")
    p.add_argument("--file", metavar="TOML", help="a definition written by hand")
    p.add_argument("--extension", metavar="FOLDER", help="a folder holding a Quarto format extension, or org/name")
    p.add_argument("--to", help="with --extension: the format to render, when there is a choice (elsevier-pdf)")
    p.add_argument("--fetch", action="store_true",
                   help="with --extension org/name: download it from GitHub with `quarto add`")
    p.add_argument("--key", help="the name it goes by (default: from the journal)")
    p.add_argument("--name", help="its full name")
    p.add_argument("--short-name", help="its abbreviated title")
    p.add_argument("--replace", action="store_true", help="in place of the one you have under that key")
    p.add_argument("--json", action="store_true")
    p = sub.add_parser("remove", help="take a journal out of your own folder")
    p.add_argument("key")
    p.add_argument("--json", action="store_true")
    p = sub.add_parser("use", help="make a journal this paper's own")
    p.add_argument("journal", help='a key, a publisher\'s profile, a .toml of the paper\'s, or "" for none')
    p.add_argument("--figure-sizes", action="store_true",
                   help="write the journal's figure sizes into the paper's settings as well")
    p.add_argument("--json", action="store_true")
    a = ap.parse_args(argv)

    if a.cmd in (None, "list"):
        got = listing()
        print(json.dumps(got, indent=1)) if a.json else _print_listing(got)
        return 0
    if a.cmd == "acs":
        got = acs()
        if a.json:
            print(json.dumps(got, indent=1))
        elif got["problem"]:
            print(got["problem"])
        else:
            print(f"The {len(got['journals'])} ACS journals achemso {got['achemso']} knows "
                  "(scriptorium journal add --acs CODE):\n")
            for j in got["journals"]:
                more = [None if j["numbered"] else "sections not numbered", None if j["sections"] else "no headings",
                        None if j["types"] == ["article"] else "takes " + ", ".join(j["types"]),
                        f"you have it as `{j['key']}`" if j["key"] else None]
                print(f"  {j['code']:<8} {j['name']}" + "".join(f"; {m}" for m in more if m))
        return 1 if got["problem"] else 0
    if a.cmd == "add":
        got = add(acs=a.acs, rsc=a.rsc, springer=a.springer, reference_style=a.reference_style, file=a.file, extension=a.extension, to=a.to, fetch=a.fetch, key=a.key,
                  name=a.name, short_name=a.short_name, replace=a.replace)
        said = [f"added {got['journal']['name']} as `{got['key']}` ({got['source']})",
                f"  typeset with {got['journal']['typeset']}",
                f"  scriptorium journal use {got['key']}   makes it this paper's journal"]
    elif a.cmd == "remove":
        got = remove(a.key)
        said = [f"removed `{got['key']}`: " + ", ".join(got["removed"])]
    else:
        got = use(a.journal, figure_sizes=a.figure_sizes)
        said = [(f"this paper's journal is now {got['journal']}" if got["journal"] else "this paper names no journal now")
                + (f" (it was {got['was']})" if got["was"] and got["was"] != got["journal"] else "")
                + f": {Path(got['file']).name}"]
    if a.json:
        print(json.dumps(got, indent=1))
    else:
        print("\n".join(said + [f"  note: {n}" for n in got["notes"]]))
    return 0

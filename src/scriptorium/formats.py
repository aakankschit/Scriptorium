"""The paper set as a journal sets it, and the bundle of files a journal is sent.

    scriptorium formats [--json] [--journals]
    scriptorium render --format jctc [--layout journal|submission|template] [--tex] [--out DIR]
    scriptorium export --journal jctc --out DIR [--layout submission|journal|template] [--no-zip]
    scriptorium template [NAME [FOLDER-OR-ZIP | --fetch]]

A paper has its own PDF format, the preprint look in its `_quarto.yml`, which the
review tools depend on and which is never changed here. A journal format is a
second way to typeset the same sources: `quarto render --to <format>` with a
Quarto format that ships with Scriptorium (data/extensions/) and a small metadata
file saying which journal, which kind of manuscript and which layout. Nothing is
copied into the paper's repository and its `_quarto.yml` is not touched: the
extension is put into the folder Quarto renders in, which for the desktop app is
its own copy of the paper, and for the commands here a temporary one.

A journal is a file in data/journals/, or one of the author's own: in their
personal folder (~/.config/scriptorium/journals/, where `scriptorium journal add`
puts them: journals.py), or a file of the paper's, named as
`journal = "path/to/journal.toml"` in scriptorium.toml. It builds on a
publisher's profile with `extends` and adds a `[format]` table, whose `kind` says
how it is typeset (KINDS): with the achemso class, in Scriptorium's RSC-style
layout, with Springer Nature’s sn-jnl class, or by a Quarto format extension the author brings. A journal has a
`journal` layout, which looks like the printed page, a `submission` layout, the
plain manuscript, and for ACS a `template` layout, the plain `article` ACS's
current template is; a Quarto extension has the one layout it gives. `journals()`
lists the journals that can be used, for whoever offers a choice; `definitions()`
lists every one, with what is wrong with those that cannot.

Publisher templates can also be kept in the author’s settings folder. Nothing is
ever installed into the author's LaTeX, and a format that needs a package it
lacks says which, and stops. Nothing of a publisher's own is shipped either. The
RSC layout is Scriptorium's own, written from scratch; RSC's template, which is
RSC's copyright and says nowhere we could read that it may be passed on, is used
only for its head and foot artwork, and only when the author has downloaded it
and `scriptorium template rsc-article FOLDER-OR-ZIP` has kept a copy on this
computer (in ~/.config/scriptorium/templates/). The one file of someone else's that does ship
is the `rsc` BibTeX style, whole and unmodified under its LPPL licence
(data/extensions/scriptorium-rsc/rsc/).

A journal format reads the paper's front matter as the preprint does (authors and
affiliations from _authors.yml, `running-head`, `equal-note`, `keywords`), and one
key of its own: `graphical-abstract: figures/toc` names the graphic for the
table of contents.

`formats` lists what the paper can be rendered in. `render` writes one format's PDF
(or, with --tex, its LaTeX and the files that needs) to a folder the paper does not
track: .scriptorium/formats/<format>/ unless --out names another. `export` builds what
is uploaded to the journal, in a folder outside the repository: one .tex, the
figures it includes, the bibliography both as a .bib BibTeX reads without complaint
and as the .bbl it produced, the PDF those files give, the Supporting Information as
a PDF, and MANIFEST.txt saying what each file is, what was checked, what the
journal's author guidelines ask for (as a definition's [guidelines] and
[journal_guidelines] tables record them, with the day they were read) and what was
not checked. The bundle is proved before it is kept: its files are copied alone into
an empty folder and compiled there with pdflatex and bibtex. A bundle that does not
compile is an error. The .zip beside it holds every file, or for a publisher whose
system is given the LaTeX as an archive and the PDFs beside it (`zip = "latex"` in
its [guidelines]: ACS), the LaTeX file and what it reads.
"""

from __future__ import annotations

import argparse
import contextlib
import html
import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
import tomllib
import urllib.parse
import urllib.request
import zipfile
from datetime import datetime
from pathlib import Path

from . import __version__
from . import config as kitconfig
from . import texdiff, texpackages
from ._fs import is_link_or_junction, link_entry, unlink_or_rmtree
from .project import output_dir, walk_includes

EXTENSIONS = kitconfig.PACKAGE_DATA / "extensions"
SHARED = EXTENSIONS / "shared"   # the filters and the glyph table every journal format uses

PREPRINT = "preprint"
LAYOUTS = ("journal", "submission", "template")
MANIFEST = "MANIFEST.txt"
MANIFEST_HEAD = "Scriptorium submission bundle"

# How a kind of journal is typeset: the Quarto format (a folder in data/extensions/,
# used as `--to <extension>-pdf`), the TeX files it cannot do without (a layout may
# add its own), the layouts it has, the layout a bundle is built in (`sends`), and
# for each layout what the manuscript is typeset with, as a manifest says it.
KINDS: dict[str, dict] = {
    "achemso": {
        "extension": "scriptorium-acs",
        "needs": ("natbib.sty", "booktabs.sty", "caption.sty", "float.sty", "setspace.sty", "achemso.bst"),
        "layouts": {
            "journal": {"option": "twocolumn", "says": "two columns, single spaced",
                        "needs": ("achemso.cls", "xkeyval.sty"), "with": "the achemso class"},
            "submission": {"option": "traditional", "says": "one column, double spaced",
                           "needs": ("achemso.cls", "xkeyval.sty"), "with": "the achemso class"},
            # github.com/josephwright/acs-template (CC0), which ACS and achemso's author now
            # recommend over the class: plain `article`, with the achemso package for BibTeX
            "template": {"option": "article", "says": "one column, single spaced, as ACS's current template has it",
                         "needs": ("achemso.sty", "authblk.sty"),
                         "with": "the article class and the achemso package"},
        },
        "sends": "submission",
        "si_type": "suppinfo",
        "sets_toc": True,   # the graphic for the table of contents is in the LaTeX
        "unverified": [],
    },
    "springer": {
        "extension": "scriptorium-springer",
        "template": "sn-article",
        "needs": ("natbib.sty", "cuted.sty", "geometry.sty", "rotating.sty", "threeparttable.sty", "appendix.sty",
                  "hyperref.sty", "wrapfig.sty", "amsthm.sty", "fix-cm.sty"),
        "layouts": {
            "journal": {"says": "two columns, single spaced", "with": "Springer Nature's sn-jnl class"},
            "submission": {"says": "one column, double spaced, with line and page numbers",
                           "with": "Springer Nature's sn-jnl class", "needs": ("vruler.sty", "setspace.sty")},
        },
        "sends": "submission",
        "unverified": [],
    },
    "rsc": {
        "extension": "scriptorium-rsc",
        "needs": ("natbib.sty", "booktabs.sty", "caption.sty", "geometry.sty"),
        "layouts": {
            "journal": {"says": "two columns, in the manner of an RSC article",
                        "with": "Scriptorium's own RSC-style layout (not RSC's template)"},
            "submission": {"says": "one column, double spaced",
                           "with": "Scriptorium's own RSC-style layout (not RSC's template)"},
        },
        "sends": "journal",
        "artwork": "rsc-article",   # the publisher's template whose head and foot artwork is used when it is here
        # (RSC's guidelines say its template is optional and that an accepted article is typeset again in its
        # house style: the `rsc` profile's [guidelines], which a manifest quotes)
        "unverified": [],
    },
    # A Quarto format extension the author brings (quarto-journals/elsevier, say). The
    # layout is the extension's, and Scriptorium knows nothing of what it needs: the
    # bundle is made as well as it can be, and says what could not be proved.
    "quarto": {
        "extension": None,
        "needs": (),
        "layouts": {
            "journal": {"says": "as the Quarto format {to} sets it",
                        "with": "the Quarto format {to} (from the extension {extension}, which is not Scriptorium's)"},
        },
        "sends": "journal",
        "best_effort": True,
        "unverified": [
            "That this layout is what the journal asks for: it is the Quarto extension's, which Scriptorium did "
            "not write and has not checked.",
        ],
    },
}


def layout_words(kind: dict, layout: str, spec: dict) -> dict:
    """How one layout of a kind is described, with the journal's own names filled in
    (a Quarto extension's format is named in its definition)."""
    words = {"to": str(spec.get("to") or "?"), "extension": str(spec.get("extension") or "?")}
    return {k: v.format(**words) if isinstance(v, str) else v for k, v in kind["layouts"][layout].items()}

# The artwork taken from RSC's template, by the name each file has there, and the
# plain name its copy is given (no underscores: pandoc reads metadata as Markdown).
RSC_ARTWORK = {"journal_name": "journal-name", "RSC_LOGO_CMYK": "logo", "header_bar": "header-bar", "LF": "left-foot"}

# A publisher's own template: files an author may download, and Scriptorium does not
# pass on. `marker` is a line only the template's main .tex has, to know it by;
# `artwork` the pictures in its head_foot folder that are used.
TEMPLATES: dict[str, dict] = {
    "sn-article": {
        "name": "Springer Nature's LaTeX article template",
        "marker_file": "sn-jnl.cls",
        "used_for": "the document class and bibliography style for Springer Nature journals",
        "url": "https://cms-resources.apps.public.k8s.springernature.io/springer-cms/rest/v1/content/18782940/data/v12",
        "support": "https://www.springernature.com/gp/authors/campaigns/latex-author-support",
    },
    "rsc-article": {
        "name": "the Royal Society of Chemistry's LaTeX article template",
        "marker": "%%%TITLE, AUTHORS AND ABSTRACT%%%",
        "artwork": RSC_ARTWORK,
        "used_for": "its head and foot artwork (RSC's logo, the journal's name) on the RSC-style layout; optional",
        "get": ("Open https://www.overleaf.com/latex/templates/royal-society-of-chemistry-article-template/"
                "vffpnxpmxdfz (RSC's own page, https://www.rsc.org/publishing/publish-with-us/"
                "publish-a-journal-article/article-templates, leads to the same), choose \"Open as Template\" "
                "(a free Overleaf account), then Menu > Download > Source. Keep the whole download: the "
                "artwork is in its head_foot folder."),
    },
}

# The faces the RSC-style layout is set in, each by a font file of it: used where this
# computer's LaTeX has them (any full TeX Live does), left to the defaults where not.
RSC_FONTS = {"charter": "bchr8t.tfm", "times": "ptmr8t.tfm", "helvetica": "phvr8t.tfm", "courier": "pcrr8t.tfm"}

# The TeX Live package that holds a file, where its name does not say (checked on CTAN).
TEXLIVE = {"achemso.cls": "achemso", "achemso.bst": "achemso", "achemso.sty": "achemso", "authblk.sty": "preprint"}

# A file that goes into a bundle with the manuscript because not every LaTeX has it.
SHIPPED = {"rsc.bst": "the reference style (CTAN's rsc package by Joseph Wright, LPPL 1.3c, unmodified), here "
                      "because not every LaTeX has it",
           "scriptorium-rsc-doi.bst": "the RSC reference style adapted to print DOIs with literal URL characters"}

# Top-level entries a render writes, and the files it leaves beside a document.
RENDER_DIRS = {"_output", "_site", "_book", "_freeze"}
RENDER_SUFFIXES = (".tex", ".pdf", ".html", ".docx", ".quarto_ipynb", "_files", ".log", ".aux")
PROJECT_FILE = re.compile(r"^_quarto(-[\w.-]+)?\.ya?ml$|^_metadata\.ya?ml$")

# The server answers on several threads, and two `prepare`s of one folder would
# each delete what the other had just written.
PREPARING = threading.Lock()


# ---------------------------------------------------------------------------
# Journals
# ---------------------------------------------------------------------------

def journal_key(name: str) -> str:
    """The short name a journal goes by: `jctc`, or a .toml file's stem."""
    return Path(name).stem if name.endswith(".toml") else name


def achemso_dir() -> Path | None:
    """The folder of the installed achemso class, which holds a file for each journal
    it knows; None when this computer's LaTeX has no achemso."""
    env = texdiff.tex_env()
    kpsewhich = texdiff.which("kpsewhich", env)
    if not kpsewhich:
        return None
    r = subprocess.run([kpsewhich, "achemso.cls"], capture_output=True, text=True, env=env, stdin=subprocess.DEVNULL)
    found = r.stdout.strip()
    return Path(found).parent if r.returncode == 0 and found else None


ACS_PROVIDES = re.compile(r"\\ProvidesFile\{achemso-([A-Za-z0-9]+)\.cfg\}\s*\[\S+\s+v(\S+)\s+achemso configuration:"
                          r"\s*([^\]]+?)\s*\]")
ACS_TYPES = re.compile(r"\\def\\acs@type@list\{([^}]*)\}")
ACS_DEFAULT = re.compile(r"\\def\\acs@type@default\{([^}]*)\}")
_ACS: dict = {}   # achemso's folder once it is found, and what was read there (not found: asked again)


def acs_catalog() -> dict:
    """Every journal the installed achemso class knows, read from the file it keeps for
    each (achemso-<code>.cfg): {version, folder, journals: {code: {code, name,
    numbered, sections, types, default_type, si}}}. `name` is as achemso writes it
    (the abbreviated title); `types` are the kinds of manuscript the journal takes,
    its default first; `si` whether Supporting Information is one of them. Without
    achemso there are none."""
    if _ACS.get("folder") and _ACS["folder"].is_dir():
        return _ACS["catalog"]
    folder = achemso_dir()
    if folder is None:
        return {"version": None, "folder": None, "journals": {}}
    version, known = None, {}
    for cfg in sorted(folder.glob("achemso-*.cfg")):
        text = "\n".join(ln for ln in cfg.read_text(errors="replace", encoding="utf-8").splitlines() if not ln.lstrip().startswith("%"))
        m = ACS_PROVIDES.search(text)
        if not m or m.group(1) != cfg.stem[len("achemso-"):]:
            continue
        version = version or m.group(2)
        # what comes after a test of the manuscript type holds for that type alone
        always = text.split("\\ifx", 1)[0]
        types, default = ACS_TYPES.search(always), ACS_DEFAULT.search(always)
        listed = ([t.strip() for t in re.sub(r"%[^\n]*", "", types.group(1)).split(",") if t.strip()]
                  if types else ["article", "communication", "suppinfo"])
        first = default.group(1).strip() if default else "article"
        takes = [t for t in listed if t != "suppinfo"]
        takes = [first, *(t for t in takes if t != first)] if first in takes or not takes else takes
        known[m.group(1)] = {
            "code": m.group(1), "name": re.sub(r"\s+", " ", m.group(3)),
            "numbered": "\\SectionNumbersOff" not in always,
            "sections": "\\SectionsOff" not in always,   # (some letters journals set no headings at all)
            "types": takes, "default_type": takes[0], "si": "suppinfo" in listed,
        }
    _ACS.update(folder=folder, catalog={"version": version, "folder": str(folder), "journals": known})
    return _ACS["catalog"]


def _extension_yml(folder: Path) -> Path | None:
    return next((folder / n for n in ("_extension.yml", "_extension.yaml") if (folder / n).is_file()), None)


def _extension(folder: Path, org: str | None) -> dict:
    meta = _yaml(_extension_yml(folder))
    contributed = (meta.get("contributes") or {}).get("formats") or {}
    common = contributed.get("common") if isinstance(contributed.get("common"), dict) else {}
    return {"id": f"{org}/{folder.name}" if org else folder.name, "name": folder.name, "dir": folder,
            "title": str(meta.get("title") or folder.name),
            "formats": sorted(k for k in contributed if k != "common"),
            "settings": {base: {**common, **(own if isinstance(own, dict) else {})}
                         for base, own in contributed.items() if base != "common"}}


def extensions_in(folder: Path) -> list[dict]:
    """The Quarto extensions in `folder`: itself when it is one, else those under its
    `_extensions/`. Each is {id ("org/name"), name, dir, title, formats (the base
    formats it gives: pdf, html, ...), settings (what it sets for each)}."""
    folder = Path(folder).resolve()
    if _extension_yml(folder):
        return [_extension(folder, folder.parent.name if folder.parent.parent.name == "_extensions" else None)]
    found: list[dict] = []
    root = folder / "_extensions"
    for d in sorted(root.iterdir()) if root.is_dir() else []:
        if not d.is_dir():
            continue
        if _extension_yml(d):
            found.append(_extension(d, None))
        else:
            found += [_extension(e, d.name) for e in sorted(d.iterdir()) if e.is_dir() and _extension_yml(e)]
    return found


def extension_dir(spec: dict, source: Path, paper: Path | None) -> Path | None:
    """Where a `quarto` journal's extension is: kept beside its definition (in the
    folder its `folder` names), else in the paper's own `_extensions/`. None when it
    is in neither."""
    ext = str(spec.get("extension") or "")
    places = ([source.parent / str(spec["folder"]) / "_extensions" / ext] if spec.get("folder")
              else [paper / "_extensions" / ext] if paper else [])
    return next((d for d in places if ext and _extension_yml(d)), None)


def check_extension(spec: dict, source: Path, paper: Path | None) -> str | None:
    """What is wrong with a `quarto` journal's [format] table, or None."""
    ext, to = spec.get("extension"), spec.get("to")
    if not ext or not isinstance(ext, str):
        return ("a Quarto journal needs `extension` in its [format] table: the extension's folder under "
                "`_extensions` (quarto-journals/elsevier)")
    if not to or not isinstance(to, str):
        return "a Quarto journal needs `to` in its [format] table: the format to render (elsevier-pdf)"
    where = extension_dir(spec, source, paper)
    if where is None:
        place = (f"{source.parent / str(spec['folder']) / '_extensions' / ext}" if spec.get("folder")
                 else "the paper's own _extensions folder")
        return f"the Quarto extension {ext} is not in {place}"
    info = _extension(where, None)
    has = [f"{info['name']}-{base}" for base in info["formats"]]
    if to not in has:
        return f"the Quarto extension {ext} has no format `{to}`; it has: {', '.join(has) or 'none'}"
    if not to.endswith("-pdf"):
        pdf = f"{info['name']}-pdf"
        return (f"`{to}` is not a PDF format, and a journal is rendered to PDF"
                + (f"; this extension's is `{pdf}`" if pdf in has else ""))
    return None


def check_format(spec, source: Path, paper: Path | None, check_tex: bool = True) -> str | None:
    """Why a journal's [format] table cannot be used, in words its author can act on;
    None when it can."""
    if not isinstance(spec, dict):
        return ("it has no [format] table, which says how the journal is typeset: `kind = \"achemso\"` with a "
                "`code`, `kind = \"rsc\"`, `kind = \"springer\"` with a `reference_style`, or `kind = \"quarto\"` with an `extension` and the format `to` render")
    kind = spec.get("kind")
    if not isinstance(kind, str) or kind not in KINDS:   # (a list is no kind either, and cannot be looked up)
        return ((f"`kind = {json.dumps(kind, default=str)}` is not a way Scriptorium typesets a journal" if kind
                 else "its [format] table has no `kind`") + f"; there are: {', '.join(KINDS)}")
    if kind == "achemso":
        code = spec.get("code")
        if not code or not isinstance(code, str):
            return ("an achemso journal needs `code` in its [format] table: achemso's own name for the journal "
                    "(`jctcce` for J. Chem. Theory Comput.). `scriptorium journal acs` lists them")
        known = acs_catalog() if check_tex else {"journals": {}}
        if known["journals"] and code not in known["journals"]:
            return (f"achemso {known['version']} on this computer has no journal `{code}`; "
                    "`scriptorium journal acs` lists the ones it has")
    if kind == "springer":
        style = spec.get("reference_style")
        if not isinstance(style, str) or style not in SPRINGER_STYLES:
            return "reference_style must be one of " + ", ".join(SPRINGER_STYLES)
        if not isinstance(spec.get("numbered", False), bool):
            return "numbered must be true or false"
    if kind == "quarto":
        return check_extension(spec, source, paper)
    return None


# The values of a definition that are read as words, numbers or tables, and what each
# must be: one of another type is said as a problem, never tripped over further on.
SHAPES = {"name": "a string", "short_name": "a string", "publisher": "a string", "figure": "a table",
          "figure.single_column_cm": "a number", "figure.double_column_cm": "a number", "figure.dpi": "a number",
          "figure.font_size_pt": "a number", "figure.submission_format": "a string",
          "format.manuscript_types": "a list of strings",
          **{f"{table}.{key}": shape for table in ("guidelines", "journal_guidelines")
             for key, shape in (("read", "a string"), ("source", "a string"), ("asks", "a list of strings"))},
          "guidelines": "a table", "journal_guidelines": "a table", "journal_guidelines.unread": "a string",
          "journal_guidelines.keyword_range": "a pair of keyword counts",
          "journal_guidelines.abstract_max_words": "a number", "journal_guidelines.unchecked": "a list of strings",
          "guidelines.zip": "a string", "guidelines.zip_max_files": "a number",
          "guidelines.figures_as": "a list of strings"}
_SHAPE_TEST = {"a string": lambda v: isinstance(v, str), "a table": lambda v: isinstance(v, dict),
               "a number": lambda v: isinstance(v, (int, float)) and not isinstance(v, bool),
               "a pair of keyword counts": lambda v: (isinstance(v, list) and len(v) == 2
                                                      and all(type(x) is int for x in v) and 0 <= v[0] <= v[1]),
               "a list of strings": lambda v: isinstance(v, list) and all(isinstance(x, str) for x in v)}
WORDS = ("name", "short_name", "publisher")   # shown in every listing, even of a definition that cannot be used


def wrong_values(prof: dict) -> str | None:
    """What in a (resolved) definition is not of the type it is read as, in words
    ("`figure = 5` should be a table"); None when every value is."""
    wrong = []
    for name, shape in SHAPES.items():
        table, _, key = name.rpartition(".")
        holder = prof.get(table) if table else prof
        if isinstance(holder, dict) and key in holder and not _SHAPE_TEST[shape](holder[key]):
            wrong.append(f"`{name} = {json.dumps(holder[key], default=str, ensure_ascii=False)}` should be {shape}")
    return "; ".join(wrong) or None


def _shown(prof: dict) -> dict:
    """A definition's values without the words (name, ...) that are not strings, which
    a listing could not show."""
    return {k: v for k, v in prof.items() if k not in WORDS or isinstance(v, str)}


def _definition(key: str, origin: str, path: Path, paper: Path | None, check_tex: bool) -> dict | None:
    entry = {"key": key, "origin": origin, "source": str(path), "profile": {}, "family": None, "kind": None,
             "problem": None}
    try:
        raw = tomllib.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        entry["problem"] = f"the file is not there ({path})"
        return entry
    except OSError as e:
        entry["problem"] = f"the file cannot be read ({e})"
        return entry
    except (tomllib.TOMLDecodeError, UnicodeDecodeError) as e:
        entry["problem"] = f"the file is not valid TOML ({e})"
        return entry
    parent = raw.get("extends")
    entry["family"] = parent if isinstance(parent, str) else None
    entry["profile"] = _shown({k: v for k, v in raw.items() if k != "extends"})
    try:
        prof = kitconfig.profile(str(path))
    except SystemExit as e:
        said = str(e).removeprefix("error: ")
        entry["problem"] = (
            said if not isinstance(parent, str)
            else f"it builds on `{parent}` (`extends`), and there is no such profile: the publishers' are "
            f"{', '.join(p.stem for p in sorted(kitconfig.PROFILES.glob('*.toml')))}, and a journal can build on "
            "another journal by its key"
            if not kitconfig.profile_path(parent, path.parent).exists()
            else "what it builds on (`extends`) cannot be read: " + said)
        return entry
    # `checked` is the journal's own word: that its publisher's guidelines were read does not make its own read
    prof["checked"] = raw.get("checked") is True
    entry["profile"] = _shown(prof)
    spec = prof.get("format")
    if spec is None and origin == "paper":
        return None   # a paper's own profile of figure sizes, with no layout: not a journal format
    entry["kind"] = spec["kind"] if isinstance(spec, dict) and isinstance(spec.get("kind"), str) \
        and spec["kind"] in KINDS else None
    entry["problem"] = wrong_values(prof) or check_format(spec, path, paper, check_tex)
    return entry


def definitions(cfg: dict | None = None, check_tex: bool = True) -> dict[str, dict]:
    """Every journal definition there is, sound or not, by key: those that ship with
    Scriptorium, then the author's own (their personal folder), then the paper's own
    file when its `journal` names one. Each is {key, origin (shipped, personal or
    paper), source (the file), profile (resolved), family (what it extends), kind,
    problem}: `problem` says in words why one cannot be used, and is None for one
    that can. A personal file with the name of a shipped journal is not used, and
    the shipped one says so (`shadows`). `check_tex` false leaves out what only the
    installed LaTeX can tell (whether achemso knows a journal's code)."""
    paper = Path(cfg["repo"]) if cfg and cfg.get("repo") else None
    found = [(p.stem, "shipped", p) for p in sorted(kitconfig.JOURNALS.glob("*.toml"))]
    personal = kitconfig.personal_journals_dir()
    if personal.is_dir():
        found += [(p.stem, "personal", p) for p in sorted(personal.glob("*.toml"))]
    own = (cfg or {}).get("journal")
    if own and own.endswith(".toml"):
        found.append((journal_key(own), "paper", kitconfig.profile_path(own, paper)))
    out: dict[str, dict] = {}
    for key, origin, path in found:
        if origin == "personal" and key in out:
            out[key]["shadows"] = str(path)
            continue
        entry = _definition(key, origin, path, paper, check_tex)
        if entry:
            out[key] = entry
    return out


def missing_journal(cfg: dict | None) -> str | None:
    """What is wrong when the paper names a journal that is nowhere on this computer
    (one of its author's own, on a coauthor's computer; or a name misspelt), in
    words; None when it names none, or one that is here."""
    name = (cfg or {}).get("journal")
    if not name or not isinstance(name, str) or name.endswith(".toml"):
        return None   # (a file of the paper's that is not there is said by definitions())
    paper = Path(cfg["repo"]) if cfg.get("repo") else None
    if kitconfig.profile_path(name, paper).exists():
        return None
    return (f"this paper names the journal `{name}` (in {kitconfig.CONFIG_NAME}), which is not on this computer: it "
            f"is a journal of someone's own, or a name misspelt. {kitconfig.MISSING_JOURNAL_FIX}")


def journals(cfg: dict | None = None) -> dict[str, dict]:
    """Every journal that can be typeset, by key: those that ship with Scriptorium,
    the author's own from their personal folder, and the paper's own when its
    `journal` is a file with a [format] table. Each is its resolved profile, with
    `family` (what it extends), `source` (its file) and `origin` (shipped, personal
    or paper) added. A definition that cannot be used is not here: definitions()
    has it, with the reason."""
    return {key: {**d["profile"], "family": d["family"], "source": d["source"], "origin": d["origin"]}
            for key, d in definitions(cfg).items() if d["problem"] is None}


_TEX_HAS: set[str] = set()   # TeX files already found (what is missing is asked again: it may get installed)


def tex_missing(files: tuple[str, ...]) -> tuple[str, ...]:
    """Which of these TeX files the installed LaTeX does not have. Nothing is ever
    installed by this check."""
    todo = [f for f in files if f not in _TEX_HAS]
    if not todo:
        return ()
    env = texdiff.tex_env()
    kpsewhich = texdiff.which("kpsewhich", env)
    if not kpsewhich:
        return ("a LaTeX installation (kpsewhich was not found)",)
    for f in todo:
        r = subprocess.run([kpsewhich, f], capture_output=True, text=True, env=env, stdin=subprocess.DEVNULL)
        if r.returncode == 0 and r.stdout.strip():
            _TEX_HAS.add(f)
    return tuple(f for f in files if f not in _TEX_HAS)


def kind_missing(name: str, layout: str | None = None) -> list[str]:
    """The TeX files this computer's LaTeX lacks to typeset a kind of journal (in one
    layout, when it is named)."""
    kind = KINDS[name]
    needs = [*kind["needs"], *(kind["layouts"][layout].get("needs", ()) if layout else ())]
    return list(tex_missing(tuple(dict.fromkeys(needs))))


def formats(cfg: dict | None = None, check_tex: bool = True) -> list[dict]:
    """What the paper can be rendered in: its own preprint PDF, then each journal in
    each layout it has. `own` marks the journal scriptorium.toml names, `family` a
    journal of the publisher it names (`journal = "acs"`), `sends` the layout a bundle
    is built in, `origin` where the journal is defined (shipped, personal, paper), and
    `missing` the TeX files the format needs that this computer's LaTeX lacks. A
    journal whose definition cannot be used is listed once, not available, with the
    reason in `problem`; so is the paper's own journal when it is not on this
    computer at all (with no `origin` and no `source`: it is defined nowhere here)."""
    cfg = kitconfig.load(strict=False) if cfg is None else cfg
    mine = cfg.get("journal") or ""
    out = [{"id": PREPRINT, "label": "Preprint", "detail": "the paper's own PDF format, from its _quarto.yml",
            "journal": None, "layout": None, "own": False, "family": False, "available": True, "missing": []}]
    for key, d in definitions(cfg, check_tex).items():
        prof = d["profile"]
        entry = {
            "label": prof.get("short_name") or prof.get("name") or key,
            "journal": key,
            "journal_name": prof.get("name") or key,
            "short_name": prof.get("short_name"),
            "publisher": prof.get("publisher"),
            "kind": d["kind"],
            "own": journal_key(mine) == key,
            "family": bool(mine) and d["family"] == mine,
            "checked": bool(prof.get("checked")),
            "origin": d["origin"],
            "source": d["source"],
            "problem": d["problem"],
        }
        if d["problem"]:
            out.append({**entry, "id": f"{key}-journal", "detail": f"cannot be used: {d['problem']}",
                        "layout": "journal", "sends": True, "available": False, "missing": []})
            continue
        kind = KINDS[d["kind"]]
        template_missing = []
        if check_tex and d["kind"] == "springer":
            template_missing = [name for name, path in springer_files(prof["format"]["reference_style"]).items()
                                if path is None]
        if template_missing:
            entry["fetch_template"] = kind["template"]
        for layout in (name for name in LAYOUTS if name in kind["layouts"]):
            missing = kind_missing(d["kind"], layout) if check_tex else []
            if check_tex and d["kind"] == "springer" and prof["format"]["reference_style"] == "sn-apa":
                missing.extend(tex_missing(("apacite.sty",)))
            missing += template_missing
            repairable = texpackages.owned() and not template_missing and all(Path(f).suffix for f in missing)
            out.append({**entry, "id": f"{key}-{layout}",
                        "detail": f"{layout} layout: {layout_words(kind, layout, prof['format'])['says']}",
                        "layout": layout, "sends": layout == kind["sends"], "available": not missing or repairable,
                        "missing": missing})
    gone = missing_journal(cfg)
    if gone:
        key = journal_key(mine)
        out.append({"id": f"{key}-journal", "label": key, "detail": f"cannot be used: {gone}", "journal": key,
                    "journal_name": key, "short_name": None, "publisher": None, "kind": None, "layout": "journal",
                    "sends": True, "own": True, "family": False, "checked": False, "origin": None, "source": None,
                    "problem": gone, "available": False, "missing": []})
    return out


def find(cfg: dict, name: str, layout: str | None = None) -> dict:
    """The format called `name`: an id from the list (`jctc-submission`), or a journal
    (`jctc`), which means its `layout` (the journal layout unless one is given)."""
    name = (name or "").strip()
    known = formats(cfg)
    by_id = {f["id"]: f for f in known}
    if name in by_id and not (layout and by_id[name]["layout"] and by_id[name]["layout"] != layout):
        return by_id[name]
    if layout and layout not in LAYOUTS:
        raise SystemExit(f"error: no layout {layout!r}; there are: {', '.join(LAYOUTS)}")
    if f"{name}-{layout or 'journal'}" in by_id:
        return by_id[f"{name}-{layout or 'journal'}"]
    stem = name.rsplit("-", 1)[0] if name.rsplit("-", 1)[-1] in LAYOUTS else name
    if layout and f"{stem}-{layout}" in by_id:
        return by_id[f"{stem}-{layout}"]
    has = [f["layout"] for f in known if f["journal"] == stem]
    if layout and has:
        raise SystemExit(f"error: {stem} has no {layout} layout; it has: {', '.join(has)}")
    raise SystemExit(f"error: no format {name!r}; this paper can be rendered as: {', '.join(by_id)}")


def repair_format(cfg: dict, fmt: dict) -> dict:
    """Resolve the selected format's missing prerequisites in app-owned TeX."""
    if texpackages.owned() and fmt["missing"] and not (fmt.get("problem") or fmt.get("fetch_template")):
        for filename in fmt["missing"]:
            texpackages.install_file(filename, texdiff.tex_env())
        fmt = find(cfg, fmt["id"])
        if fmt["missing"] or fmt.get("problem"):
            raise SystemExit(cannot_render(fmt))
    return fmt


def cannot_render(fmt: dict) -> str:
    """What to say when a format cannot be typeset on this computer. What is lacking
    determines whether Setup or a publisher template is needed."""
    if fmt.get("problem"):
        return (f"error: the journal {fmt['journal']} cannot be used: {fmt['problem']}"
                + (f" (it is defined in {fmt['source']})" if fmt.get("source") else ""))
    if template := fmt.get("fetch_template"):
        return (f"error: {fmt['id']} needs {', '.join(fmt['missing'])}. "
                f"Get the Springer Nature template with `scriptorium template {template} --fetch`.")
    packages = " ".join(dict.fromkeys(TEXLIVE.get(f, Path(f).stem) for f in fmt["missing"]))
    return (f"error: {fmt['id']} needs {', '.join(fmt['missing'])}, which this computer's LaTeX does not have. "
            f"{texpackages.SETUP} To add the package to your own TeX Live, run "
            f"`tlmgr install {packages}`, then try again.")


# ---------------------------------------------------------------------------
# The paper's own files, as far as a format needs to know them
# ---------------------------------------------------------------------------

def _yaml(path: Path) -> dict:
    from . import sends   # here, not at the top: sends needs PyYAML, which only these readers use
    return sends.yaml_file(path)


def _front_matter(path: Path) -> dict:
    from . import sends
    return sends.front_matter(path)


def _listed(value) -> list:
    return [] if value is None else value if isinstance(value, list) else [value]


def paper_documents(cfg: dict) -> tuple[Path, list[tuple[Path, str]]]:
    """The repository, and each document a format renders with its role: the
    manuscript, then the Supporting Information when the paper has one."""
    from . import sends
    repo = Path(cfg["repo"]).resolve()
    root = sends.root_document(cfg, repo)
    if not root.exists():
        raise SystemExit(f"error: no manuscript to render ({root.name} is not in {repo})")
    docs = sends.documents(cfg, repo, root)
    return repo, [(d, "manuscript" if d == root else "si") for d in docs]


def author_notes(folder: Path, doc: Path) -> list[str]:
    """What a journal's title block will miss in the paper's author list."""
    files = _listed(_yaml(folder / "_quarto.yml").get("metadata-files"))
    authors: list = []
    for meta in [*(_yaml(folder / f) for f in files), _front_matter(doc)]:
        authors += _listed(meta.get("author") or meta.get("authors"))
    people = [a for a in authors if isinstance(a, dict)]
    notes = []
    if not any((a.get("attributes") or {}).get("corresponding") and a.get("email") for a in people):
        notes.append("no corresponding author with an email address: the journal's title block asks for one "
                     "(`attributes: corresponding: true` and `email:` for that author in _authors.yml)")
    bare = [str(a.get("name")) for a in people if not (a.get("affiliations") or a.get("affiliation"))]
    if bare:
        notes.append("no affiliation for " + ", ".join(bare))
    return notes


SECTION_REF = re.compile(r"(?<![\w.`])@[Ss]ec-[\w:-]*\w")


def section_references(doc: Path) -> int:
    """How many times the document refers to a section by number (`@sec-...`)."""
    return sum(len(SECTION_REF.findall(f.read_text(errors="ignore", encoding="utf-8"))) for f in walk_includes(doc, resolve=True))


def _bibliography_paths(folder: Path, doc: Path) -> list[Path]:
    """The .bib files the document cites from: the project's, then its own."""
    out: list[Path] = []
    for base, meta in ((folder, _yaml(folder / "_quarto.yml")), (doc.parent, _front_matter(doc))):
        for name in _listed(meta.get("bibliography")):
            p = base / str(name)
            if p.suffix == ".bib" and p.exists() and p not in out:
                out.append(p)
    return out


def bibliography_files(folder: Path, doc: Path) -> list[Path]:
    return list(dict.fromkeys(p.resolve() for p in _bibliography_paths(folder, doc)))


GLYPH = re.compile(r"^\s*\\newunicodechar\{[^}]+\}\{.*\}\s*(?:%.*)?$")


def glyph_lines(folder: Path, doc: Path) -> list[str]:
    """The characters the paper has taught its preprint build to set (the
    \\newunicodechar lines of the .tex files its PDF format includes in the
    header), so that prose which renders as a preprint renders for a journal."""
    lines: list[str] = []
    for base, meta in ((folder, _yaml(folder / "_quarto.yml")), (doc.parent, _front_matter(doc))):
        fmt = meta.get("format")
        pdf = fmt.get("pdf") if isinstance(fmt, dict) else None
        for item in _listed(pdf.get("include-in-header") if isinstance(pdf, dict) else None):
            name = item.get("file") if isinstance(item, dict) else item
            path = base / str(name) if name else None
            if not (path and path.suffix == ".tex" and path.is_file()):
                continue
            for ln in path.read_text(errors="ignore", encoding="utf-8").splitlines():
                if GLYPH.match(ln) and ln.strip() not in lines:
                    lines.append(ln.strip())
    return lines


# ---------------------------------------------------------------------------
# The bibliography, made safe for BibTeX
# ---------------------------------------------------------------------------

BIB_ENTRY = re.compile(r"@\s*([A-Za-z]+)\s*([{(])")
BIB_BRACKET = re.compile(r'[{})"]')
BIB_CROSSREF = re.compile(r"\bcrossref\s*=\s*[{\"]\s*([^}\"]+?)\s*[}\"]", re.I)
# What a reference manager keeps for itself: where the PDF is on this computer, notes,
# tags, dates of filing. No BibTeX style prints them and a journal has no use for them.
PRIVATE_FIELDS = {"file", "local-url", "owner", "timestamp", "date-added", "date-modified", "mendeley-groups",
                  "mendeley-tags", "groups", "annote", "annotation", "abstract", "keywords"}


def bib_pieces(text: str) -> list[dict]:
    """A .bib file as BibTeX reads it: entries (`@article{key, ...}`, @string,
    @preamble, @comment), and the loose text between them. BibTeX has no comment
    character: everything outside an entry is ignored, until an `@`, which it takes
    for the start of an entry wherever it stands (`% cite as [@key]` is an error).
    Each piece is {kind, key, text, closed}; kind is "text" for loose text."""
    out: list[dict] = []
    start = pos = 0
    n = len(text)
    while True:
        at = text.find("@", pos)
        m = BIB_ENTRY.match(text, at) if at >= 0 else None
        if at < 0:
            break
        if not m:
            pos = at + 1   # an @ that opens nothing: it stays in the loose text
            continue
        opener = m.end() - 1
        depth, end = (1, None) if m.group(2) == "{" else (0, None)
        quoted = False
        for b in BIB_BRACKET.finditer(text, opener + 1):
            c = b.group()
            if c == "{":
                depth += 1
            elif c == "}":
                depth -= 1
                if depth == 0 and m.group(2) == "{":
                    end = b.end()
                    break
            elif c == '"' and depth == 0:
                quoted = not quoted
            elif c == ")" and depth == 0 and not quoted and m.group(2) == "(":
                end = b.end()
                break
        if text[start:at].strip():
            out.append({"kind": "text", "key": None, "text": text[start:at], "closed": True})
        kind = m.group(1).lower()
        body = text[opener + 1:(end or n + 1) - 1]
        key = body.split(",", 1)[0].strip() if kind not in ("string", "preamble", "comment") else None
        out.append({"kind": kind if kind in ("string", "preamble", "comment") else "entry", "type": kind,
                    "key": key, "text": text[at:end or n], "closed": end is not None})
        start = pos = end or n
    if text[start:].strip():
        out.append({"kind": "text", "key": None, "text": text[start:], "closed": True})
    return out


def _fields(body: str) -> list[str]:
    """An entry's body cut at the commas between fields (not those inside a value)."""
    parts, depth, quoted, start = [], 0, False, 0
    for i, c in enumerate(body):
        if c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
        elif c == '"' and depth == 0:
            quoted = not quoted
        elif c == "," and depth == 0 and not quoted:
            parts.append(body[start:i])
            start = i + 1
    parts.append(body[start:])
    return parts


def without_private_fields(entry: str) -> tuple[str, list[str]]:
    """An entry without the fields a reference manager keeps for itself, and their
    names. An entry that has none comes back exactly as it was."""
    m = BIB_ENTRY.match(entry)
    if not m or not entry.rstrip().endswith(("}", ")")):
        return entry, []
    body = entry[m.end():entry.rstrip().rfind(entry.rstrip()[-1])]
    key, *fields = _fields(body)
    kept, dropped = [], []
    for f in fields:
        name = f.split("=", 1)[0].strip().lower()
        if not f.strip():
            continue
        if "=" in f and (name in PRIVATE_FIELDS or name.startswith("bdsk-")):
            dropped.append(name)
        else:
            kept.append(f.strip())
    if not dropped:
        return entry, []
    closer = entry.rstrip()[-1]
    return entry[:m.end()] + key.strip() + "".join(f",\n  {f}" for f in kept) + f"\n{closer}", dropped


# BibTeX copies identifiers literally into the style's URL and cross-reference macros.
LITERAL_FIELDS = {"url", "doi", "eprint", "file", "crossref"}
TEX_TOKEN = re.compile(r"""\\(?:[A-Za-z]+|.)|\$\$?|https?://[^\s{}"\\]+|[#&%_^]""", re.S)
LITERAL_ARGUMENTS = {r"\url", r"\href", r"\path", r"\nolinkurl", r"\doi", r"\cite", r"\ref",
                     r"\label", r"\ensuremath"}
MATH_TOKEN = re.compile(r"\\.|\$\$?", re.S)
MATH_CLOSE = {"$": "$", "$$": "$$", r"\(": r"\)", r"\[": r"\]"}
TEXT_ESCAPE = {c: "\\" + c for c in "#&%_"} | {"^": r"\textasciicircum{}"}


def _value_end(text: str, start: int) -> int:
    """Offset of a BibTeX value's closing brace or quote, respecting brace groups."""
    depth = 0
    close = "}" if text[start] == "{" else '"'
    for pos in range(start + 1, len(text)):
        c = text[pos]
        if depth == 0 and c == close:
            return pos
        if c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
    return len(text)


def _escape_prose(value: str, field: str) -> str:
    parts = []
    start = pos = 0
    while token := TEX_TOKEN.search(value, pos):
        word = token.group()
        pos = token.end()
        if word in MATH_CLOSE:
            for closing in MATH_TOKEN.finditer(value, pos):
                if closing.group() == MATH_CLOSE[word]:
                    pos = closing.end()
                    break
        elif word in LITERAL_ARGUMENTS:
            argument = re.match(r"\s*\{", value[pos:])
            if argument:
                pos = _value_end(value, pos + argument.end() - 1) + 1
        elif word == r"\verb":
            delim = pos + value.startswith("*", pos)
            if delim < len(value):
                end = value.find(value[delim], delim + 1)
                if end >= 0:
                    pos = end + 1
        elif word.startswith(("http://", "https://")):
            # These fields are emitted as prose. A bare URL needs a TeX URL command.
            if (field in {"note", "howpublished"} and not value.startswith("\\", pos)
                    and any(c in TEXT_ESCAPE for c in word)):
                url = word.rstrip(".,;:!?")
                while url.endswith(")") and url.count(")") > url.count("("):
                    url = url[:-1]
                parts.extend((value[start:token.start()], r"\url{" + url + "}"))
                start = pos = token.start() + len(url)
            else:
                # A URL in other prose is still ordinary text to TeX.
                parts.extend((value[start:token.start()], "".join(TEXT_ESCAPE.get(c, c) for c in word)))
                start = pos
        elif word in TEXT_ESCAPE:
            parts.extend((value[start:token.start()], TEXT_ESCAPE[word]))
            start = pos
    return "".join(parts) + value[start:]


def _escape_entry(entry: str) -> tuple[str, list[str], dict[str, str]]:
    """Edit just delimited string literals. Bare macros and concatenation are BibTeX syntax."""
    opener = BIB_ENTRY.match(entry).end()
    fields = _fields(entry[opener:-1])
    escaped = []
    values = {}
    for index, field in enumerate(fields[1:], 1):
        lhs, sep, rhs = field.partition("=")
        name = lhs.strip().lower()
        if not sep:
            continue
        values[name] = rhs.strip()
        if name in LITERAL_FIELDS:
            continue
        chunks = []
        start = 0
        while match := re.search('[{"]', rhs[start:]):
            begin = start + match.start()
            end = _value_end(rhs, begin)
            chunks.extend((rhs[start:begin + 1], _escape_prose(rhs[begin + 1:end], name), rhs[end:end + 1]))
            start = end + 1
        safe = "".join(chunks) + rhs[start:]
        if safe != rhs:
            escaped.append(name)
            fields[index] = lhs + sep + safe
    return entry[:opener] + ",".join(fields) + entry[-1], escaped, values


def clean_bib(text: str, cited: set[str] | None = None, private: bool = False, *,
              undated_misc: bool = False) -> tuple[str, dict]:
    """The .bib with only what BibTeX should read: its entries, @string and @preamble.
    Loose text and @comment go (BibTeX trips over an `@` in them). With `cited`, only
    the entries with those keys are kept (`*` for all), and any they cross-reference;
    with `private`, reference-manager fields are left out of each. Returns the new
    text and a report. In it, escaped maps each changed key to its fields, notes lists
    nonempty notes with entry type and DOI presence, and literal_doi flags DOIs
    that need verbatim typesetting when a style prints them."""
    pieces = bib_pieces(text)
    entries = [p for p in pieces if p["kind"] == "entry"]
    everything = cited is None or "*" in cited
    wanted = {k.lower() for k in cited or ()}
    if not everything:
        by_key = {p["key"].lower(): p for p in entries}
        todo = list(wanted)
        while todo:   # BibTeX needs the entry a kept one inherits from
            p = by_key.get(todo.pop())
            for m in BIB_CROSSREF.finditer(p["text"]) if p else ():
                parent = m.group(1).lower()
                if parent not in wanted:
                    wanted.add(parent)
                    todo.append(parent)
    out: list[str] = []
    report = {"entries": len(entries), "kept": 0, "loose": 0, "comments": 0, "unclosed": [], "fields": {},
              "keys": [], "escaped": {}, "notes": {}, "literal_doi": False}
    for p in pieces:
        if p["kind"] == "text":
            report["loose"] += 1
        elif p["kind"] == "comment":
            report["comments"] += 1
        elif p["kind"] in ("string", "preamble"):
            out.append(p["text"].strip())
        elif everything or p["key"].lower() in wanted:
            body = p["text"].strip()
            if not p["closed"]:
                report["unclosed"].append(p["key"])
            elif private:
                body, dropped = without_private_fields(body)
                for name in dropped:
                    report["fields"][name] = report["fields"].get(name, 0) + 1
            if p["closed"]:
                body, escaped, values = _escape_entry(body)
                # Basic Springer prints ???? and warns for undated software/web resources.
                # Mark the absence of a date explicitly, without inventing a publication year.
                if undated_misc and p["type"] == "misc" and not {"year", "date", "crossref"} & values.keys():
                    body = body[:-1].rstrip().rstrip(",") + ",\n  year = {n.d.}\n" + body[-1]
                    report.setdefault("undated", []).append(p["key"])
                if escaped:
                    report["escaped"][p["key"]] = escaped
                if any(c in values.get("doi", "") for c in TEXT_ESCAPE) or re.search(r"\\doi\s*\{", body):
                    report["literal_doi"] = True
                empty = {"", "{}", '""'}
                if values.get("note", "") not in empty:
                    report["notes"][p["key"]] = (p["type"], values.get("doi", "") not in empty)
            out.append(body)
            report["kept"] += 1
            report["keys"].append(p["key"])
    return "\n\n".join(out) + "\n", report


# ---------------------------------------------------------------------------
# Publishers' templates, kept on this computer
# ---------------------------------------------------------------------------


def templates_dir() -> Path:
    """Where publishers' templates are kept: in the author's own settings folder, beside
    the Google sign-in (gdocs.config_dir), never in a paper and never in Scriptorium."""
    return kitconfig.settings_dir() / "templates"


def template_main(name: str, folder: Path | None = None) -> Path | None:
    """Find the template by its class filename or the identifying line in its main .tex."""
    folder = templates_dir() / name if folder is None else folder
    if not folder.is_dir():
        return None
    if marker := TEMPLATES[name].get("marker_file"):
        return next((p for p in sorted(folder.rglob(marker)) if p.is_file()), None)
    for tex in sorted(folder.rglob("*.tex"), key=lambda p: (len(p.parts), p.name)):
        if TEMPLATES[name]["marker"] in tex.read_text(errors="replace", encoding="utf-8"):
            return tex
    return None


# Class option -> filename requested by the class (including its capitalisation).
SPRINGER_STYLES = {s: s for s in ("sn-basic", "sn-vancouver-num", "sn-vancouver-ay", "sn-mathphys-num",
                                   "sn-mathphys-ay", "sn-nature", "sn-chicago")}
SPRINGER_STYLES.update({"sn-apa": "sn-apacite", "sn-aps": "sn-APS"})


def springer_files(style: str) -> dict[str, Path | None]:
    """The two files to stage, first from installed TeX, then the kept template.
    The final package-data location lets a future distribution add them as data."""
    env = texdiff.tex_env()
    kpse = texdiff.which("kpsewhich", env)
    found = {}
    for name in ("sn-jnl.cls", SPRINGER_STYLES[style] + ".bst"):
        path = None
        if kpse:
            for filename in dict.fromkeys((name, name.lower())):
                result = subprocess.run([kpse, filename], capture_output=True, text=True, env=env)
                if result.returncode == 0 and result.stdout.strip():
                    path = Path(result.stdout.strip())
                    break
        if not path or not path.is_file():
            path = next((p for root in (templates_dir(), kitconfig.PACKAGE_DATA / "templates")
                         for sub in ("", "bst") for filename in (name, name.lower())
                         if (p := root / "sn-article" / sub / filename).is_file()), None)
        found[name] = path
    return found


def _publisher_download_links(spec: dict):
    """Template links on the publisher's support page if the recorded link moved."""
    original = urllib.parse.urlsplit(spec["url"])
    with urllib.request.urlopen(spec["support"], timeout=30) as response:
        page = response.read().decode("utf-8", errors="replace")
    anchors = r"""<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>(.*?)</a>"""
    for href, label in re.findall(anchors, page, re.I | re.S):
        url = urllib.parse.urljoin(spec["support"], html.unescape(href))
        link = urllib.parse.urlsplit(url)
        same_origin = (link.scheme, link.netloc) == (original.scheme, original.netloc)
        publisher = link.scheme == "https" and (link.hostname or "").endswith((".springernature.io", ".springernature.com"))
        if url != spec["url"] and (same_origin or publisher) and ("template" in label.lower() or url.endswith(".zip")):
            yield url


def fetch_template(name: str) -> dict:
    """Keep a publisher template only on an explicit CLI or RPC fetch request."""
    spec = TEMPLATES.get(name)
    if not spec or "url" not in spec:
        raise SystemExit(f"error: there is no template download configured for {name!r}")

    with tempfile.TemporaryDirectory(prefix="scriptorium-fetch-") as tmp:
        archive = Path(tmp) / "template.zip"

        def download(url: str) -> dict:
            with urllib.request.urlopen(url, timeout=60) as response, archive.open("wb") as dest:
                shutil.copyfileobj(response, dest)
            return {"name": name, "folder": str(keep_template(name, archive))}

        try:
            return download(spec["url"])
        except (OSError, SystemExit, zipfile.BadZipFile):
            pass
        try:
            for url in _publisher_download_links(spec):
                try:
                    return download(url)
                except (OSError, SystemExit, zipfile.BadZipFile):
                    continue
        except OSError:
            pass
    raise SystemExit(f"error: the template could not be downloaded. {template_help(name)}")


def template_help(name: str) -> str:
    """Where a template comes from, and how to hand it to Scriptorium."""
    spec = TEMPLATES[name]
    get = spec.get("get") or f"Download the article template from {spec['support']}."
    return (f"{get}\nThen: scriptorium template {name} FOLDER-OR-ZIP   "
            f"(a copy is kept in {templates_dir() / name})")


def template_artwork(name: str) -> dict[str, Path]:
    """The artwork that is used of a template kept on this computer, by the name each
    picture has there (without its extension); nothing when the template is not here."""
    main = template_main(name)
    folder = main.parent / "head_foot" if main else None
    if not (folder and folder.is_dir()) or "artwork" not in TEMPLATES[name]:
        return {}
    used = TEMPLATES[name]["artwork"]
    found: dict[str, Path] = {}
    for suffix in reversed(IMAGE_SUFFIXES):   # so that of two files of one name, the one pdfLaTeX prefers wins
        found.update({f.stem: f for f in sorted(folder.iterdir())
                      if f.is_file() and f.suffix == suffix and f.stem in used})
    return found


def keep_template(name: str, source: Path | str) -> Path:
    """Keep a copy of a template the author downloaded (the folder, or the .zip as it
    came) where Scriptorium looks for it, in place of any earlier copy. Returns the
    folder kept."""
    if name not in TEMPLATES:
        raise SystemExit(f"error: no template {name!r}; there are: {', '.join(TEMPLATES)}")
    source = Path(source).expanduser().resolve()
    dest = templates_dir() / name
    with tempfile.TemporaryDirectory(prefix="scriptorium-template-") as tmp:
        if source.is_file() and zipfile.is_zipfile(source):
            folder = Path(tmp) / "unzipped"
            with zipfile.ZipFile(source) as z:
                z.extractall(folder)
        elif source.is_dir():
            folder = source
        else:
            raise SystemExit(f"error: {source} is neither a folder nor a .zip")
        main = template_main(name, folder)
        if not main:
            if marker := TEMPLATES[name].get("marker_file"):
                raise SystemExit(f"error: {source} does not contain {marker}. {template_help(name)}")
            raise SystemExit(f"error: {source} does not hold {TEMPLATES[name]['name']}: no .tex in it has the "
                             f"line {TEMPLATES[name]['marker']}\n{template_help(name)}")
        if main.parent.resolve() == dest.resolve():
            return dest
        if dest.resolve().is_relative_to(main.parent.resolve()):
            raise SystemExit("error: choose the template folder itself, outside the settings folder")
        dest.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=dest.parent) as staging:
            copy = Path(staging) / "new"
            backup = Path(staging) / "previous"
            shutil.copytree(main.parent, copy)
            with PREPARING:
                if dest.exists():
                    dest.rename(backup)
                try:
                    copy.rename(dest)
                except OSError:
                    if backup.exists():
                        backup.rename(dest)
                    raise
    return dest


# ---------------------------------------------------------------------------
# prepare: the extension and its settings, in the folder Quarto renders in
# ---------------------------------------------------------------------------

def real_dir(path: Path) -> Path:
    """`path` as a folder of this copy's own. In the desktop app's copy of a paper a
    top-level folder is a link to the paper's: writing into it would write into the
    paper. Such a link is replaced by a folder that links to each thing inside."""
    if is_link_or_junction(path):
        target = path.resolve()
        unlink_or_rmtree(path)
        path.mkdir()
        if target.is_dir():
            for child in target.iterdir():
                link_entry(child, path / child.name)
    path.mkdir(parents=True, exist_ok=True)
    return path


def prepare(folder: Path | str, format: str, cfg: dict | None = None, layout: str | None = None,
            manuscript: str | None = None, *, for_pdf: bool = True) -> dict:
    """Make `folder` (a copy of the paper, or the paper) ready to be rendered in a
    format: put the Quarto extension into its `_extensions/`, with copies of the
    bibliography that BibTeX reads without complaint and one metadata file per
    document, and say what to run. Returns

        {format, journal, layout, to, folder, documents: [{path, role, args, tex_args,
         output, tex_output}], written, notes, missing}

    where `quarto render <path> <args...>` in `folder` gives the PDF at `output`
    (`tex_args` and `tex_output`: the LaTeX alone). `own` marks a document that is
    rendered in the paper's own format: every one for the preprint, none for a
    journal. For the preprint nothing is written. Everything written is under
    `_extensions/scriptorium/`, which holds its own .gitignore, so a paper prepared in
    place still has nothing new to commit."""
    cfg = kitconfig.load(strict=False) if cfg is None else cfg
    folder = Path(folder).expanduser().resolve()
    repo, docs = paper_documents(cfg)
    if not folder.is_dir():
        raise SystemExit(f"error: {folder} is not a folder")
    out_dir = output_dir(folder)
    documents = []
    for doc, role in docs:
        rel = doc.relative_to(repo)
        documents.append({"path": rel.as_posix(), "role": role, "own": True, "args": ["--to", "pdf", *texdiff.quarto_tex_args()],
                          "tex_args": ["--to", "latex"],
                          "output": (out_dir / rel.with_suffix(".pdf")).relative_to(folder).as_posix(),
                          "tex_output": (out_dir / rel.with_suffix(".tex")).relative_to(folder).as_posix()})
    result = {"format": PREPRINT, "journal": None, "layout": None, "to": "pdf",
              "folder": str(folder), "documents": documents, "written": [], "notes": [], "missing": []}
    if format.strip() == PREPRINT:
        from .headings import preprint_heading_note
        for entry in documents:
            note = preprint_heading_note(folder, folder / entry["path"], si=entry["role"] == "si")
            entry["notes"] = [note] if note else []
            result["notes"].extend(entry["notes"])
        return result
    fmt = find(cfg, format, layout)
    if for_pdf:
        fmt = repair_format(cfg, fmt)
    result.update(format=fmt["id"], journal=fmt["journal"], layout=fmt["layout"])
    if fmt.get("problem") or fmt.get("fetch_template"):
        raise SystemExit(cannot_render(fmt))

    prof = journals(cfg)[fmt["journal"]]
    spec = prof["format"]
    kind = KINDS[spec["kind"]]
    result["to"] = spec["to"] if spec["kind"] == "quarto" else f"{kind['extension']}-pdf"
    result["missing"] = list(fmt["missing"])
    types = list(spec.get("manuscript_types") or ["article"])
    if manuscript and manuscript not in types:
        raise SystemExit(f"error: {prof.get('short_name') or fmt['journal']} takes: {', '.join(types)}; "
                         f"not {manuscript!r}")

    with PREPARING:
        return _write_prepared(result, fmt, prof, folder, list(zip(documents, docs)), manuscript or types[0])


def put_extension(kind: str, ext: Path) -> None:
    """A kind's Quarto extension as a folder at `ext`: its own files, and the filters
    and glyph table every journal format shares."""
    shutil.copytree(EXTENSIONS / KINDS[kind]["extension"], ext)
    for f in sorted(SHARED.iterdir()):
        shutil.copyfile(f, ext / f.name)


def _achemso_meta(fmt: dict, prof: dict, role: str, manuscript: str, said: dict) -> dict:
    """What the ACS format is told for one document."""
    kind = KINDS["achemso"]
    ours = {"two-column": fmt["layout"] == "journal", "plain-cite": "cite"}
    if fmt["layout"] == "template":
        # ACS's template: letter paper with inch margins. Its Supporting Information is the
        # same article with figures, tables, pages and references numbered S1, S2, ...
        acs = {"article": True, **({"si": True} if role == "si" else {})}
        return {"scriptorium": ours, "scriptorium-acs": acs, "geometry": ["margin=1in"]}
    acs = {"journal": prof["format"]["code"], "manuscript": manuscript,
           "layout": kind["layouts"][fmt["layout"]]["option"]}
    if role == "si":
        # The Supporting Information is never set in two columns: it is where the long
        # tables are, and LaTeX cannot break a table across pages in two columns. Beside
        # the journal layout it is one column, single spaced. achemso prints the words
        # "Supporting Information" itself (`si`).
        acs.update(manuscript=kind["si_type"], layout=kind["layouts"]["submission"]["option"])
        ours.update({"two-column": False, "si": True})
        if fmt["layout"] == "journal":
            acs["single-spaced"] = True
    return {"scriptorium": ours, "scriptorium-acs": acs}


def _rsc_meta(fmt: dict, prof: dict, role: str, manuscript: str, said: dict) -> dict:
    """What the RSC-style format is told for one document. The page comes from the
    publisher's profile: the text is as wide as a two-column figure, and the gap
    between the columns is what two one-column figures leave of it. The Supporting
    Information is always one column (see _achemso_meta)."""
    figure = prof.get("figure") or {}
    single, double = figure.get("single_column_cm", 8.3), figure.get("double_column_cm", 17.1)
    columns = fmt["layout"] == "journal" and role != "si"
    ours: dict = {"two-column": columns, "plain-cite": "cite"}
    rsc: dict = {"style": said["style"], "fonts": said["fonts"]}
    if columns:
        ours["before-bibliography"] = "balance"   # even out the columns of the last page
        geometry = ["a4paper", f"textwidth={double:g}cm", f"columnsep={max(double - 2 * single, 0.3):.2g}cm",
                    "top=1.8cm", "bottom=2cm"]
        if said.get("artwork"):
            rsc["artwork"] = said["artwork"]
    else:
        geometry = ["a4paper", "margin=2.5cm"]
        if fmt["layout"] == "submission":
            rsc["double-spaced"] = True
    if role == "si":
        rsc["si"] = True
    elif said.get("has_si"):
        rsc["esi"] = True   # a dagger on the title, and the note it points to
    # Times for the mathematics, and for the text where there is no Charter; named here so
    # that pandoc's template loads it in place of Latin Modern
    return {"scriptorium": ours, "scriptorium-rsc": rsc, "geometry": geometry,
            **({"fontfamily": "mathptmx"} if said["fonts"].get("times") else {})}


def _springer_meta(fmt: dict, prof: dict, role: str, manuscript: str, said: dict) -> dict:
    spec = prof["format"]
    return {"scriptorium": {"two-column": role != "si" and fmt["layout"] == "journal", "plain-cite": "citep"},
            "scriptorium-springer": {"style": spec["reference_style"], "numbered": spec.get("numbered", False),
                                    "review": role != "si" and fmt["layout"] == "submission"}}


KIND_META = {"achemso": _achemso_meta, "rsc": _rsc_meta, "springer": _springer_meta}


# The entry functions in rsc.bst print note for misc (also its default.type), and
# for unpublished only in the branch where doi is empty. The remaining types omit it.
RSC_WITHOUT_NOTE = set("article book booklet conference inbook incollection inpress inproceedings manual "
                       "mastersthesis other patent phdthesis proceedings techreport control".split())


def _custom_style_notes(safe: str, keys: dict, style: str, style_file: Path | None) -> list[str]:
    """For an unfamiliar .bst, let BibTeX select the entries whose note it outputs.
    Substitute tags for their notes in a scratch database, keeping conditionals on
    the entry type and other fields, aliases, and string definitions intact."""
    env = texdiff.tex_env()
    bibtex = texdiff.which("bibtex", env)
    if not bibtex:
        return []
    tags = {key: f"scriptoriumnote{i}end" for i, key in enumerate(keys)}
    entries = []
    for piece in bib_pieces(safe):
        text = piece["text"]
        if piece["key"] in tags:
            opener = BIB_ENTRY.match(text).end()
            fields = _fields(text[opener:-1])
            for i, field in enumerate(fields[1:], 1):
                if field.partition("=")[0].strip().lower() == "note":
                    fields[i] = "note={" + tags[piece["key"]] + "}"
            text = text[:opener] + ",".join(fields) + text[-1]
        entries.append(text)
    with tempfile.TemporaryDirectory(prefix="scriptorium-bst-") as tmp:
        folder = Path(tmp)
        if style_file:
            shutil.copyfile(style_file, folder / "style.bst")
            style = "style"
        (folder / "refs.bib").write_text("\n".join(entries), encoding="utf-8")
        (folder / "probe.aux").write_text(f"\\citation{{*}}\n\\bibstyle{{{style}}}\n\\bibdata{{refs}}\n",
                                          encoding="utf-8")
        subprocess.run([bibtex, "probe"], cwd=folder, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL)
        bbl = folder / "probe.bbl"
        printed = bbl.read_text(errors="replace", encoding="utf-8").lower() if bbl.is_file() else ""
    return [key for key, tag in tags.items() if tag in printed]


def _prepared_bibs(folder: Path, here: Path, made: Path, copies: dict, style: str,
                   style_file: Path | None = None) -> tuple[list[str], list[str], bool]:
    paths, notes = [], []
    literal_doi = False
    for bib in bibliography_files(folder, here):
        if bib not in copies:
            dest = made / bib.name
            used = {path for path, _ in copies.values()}
            number = 1
            while dest in used or dest == bib:
                number += 1
                dest = made / f"{number}-{bib.name}"
            safe, report = clean_bib(bib.read_text(errors="replace", encoding="utf-8"), undated_misc=style == "sn-basic")
            dest.unlink(missing_ok=True)   # a previous preparation can be a link in a shadow
            dest.write_text(safe, encoding="utf-8")
            copies[bib] = dest, report
        dest, report = copies[bib]
        literal_doi |= report["literal_doi"]
        paths.append(Path(os.path.relpath(dest, here.parent)).as_posix())
        if not style or not report["notes"]:
            continue
        if style_file or style not in {"achemso", "rsc", "sn-basic", "plainnat"}:
            notes.extend(_custom_style_notes(dest.read_text(encoding="utf-8"), report["notes"], style, style_file))
            continue
        for key, (kind, has_doi) in report["notes"].items():
            if style == "rsc":
                prints = kind not in RSC_WITHOUT_NOTE and not (kind == "unpublished" and has_doi)
            else:
                # achemso and sn-basic call format.note; plainnat writes note directly.
                prints = style != "achemso" or kind != "control"
            if prints:
                notes.append(key)
    return paths, notes, literal_doi


# Read the identifier with hyperref's URL catcodes before TeX can interpret a
# percent sign as a comment. Some databases store the resolver URL itself.
DOI_HEADER = r"""
\makeatletter
\def\ScriptoriumDOI{\hyper@normalise\ScriptoriumDOIlink}
\def\ScriptoriumDOIlink#1{\in@{://}{#1}\ifin@\url@{#1}\else
  \hyper@linkurl{\Hurl{#1}}{https://doi.org/#1}\fi}
\AtBeginDocument{\let\doi\ScriptoriumDOI}
\makeatother
"""


def _rsc_doi_style(ext: Path, made: Path) -> Path:
    """rsc.bst emits a DOI as ordinary text (even in its hyperlink label). Keep
    its decisions about which DOIs to print, but give the literal to a URL reader."""
    source = (ext / "rsc" / "rsc.bst").read_text(encoding="utf-8")
    literal = r'bbl.doi "\ScriptoriumDOI{" doi * "}" * tie.or.space.connect'
    start = source.index("          link.doi\n")
    end = source.index("          output\n", start)
    source = source[:start] + "          " + literal + "\n" + source[end:]
    source = source.replace("bbl.doi doi tie.or.space.connect output", literal + " output")
    dest = made / "scriptorium-rsc-doi.bst"
    dest.write_text("%% Derived by Scriptorium from rsc.bst to typeset literal DOI characters.\n" + source,
                    encoding="utf-8")
    return dest


def _reference_note(doc: dict, cited: set[str] | None = None) -> str:
    keys = doc.get("reference_notes", [])
    if cited is not None and "*" not in cited:
        wanted = {key.lower() for key in cited}
        keys = [key for key in keys if key.lower() in wanted]
    if not keys:
        return ""
    qualifier = " if cited" if cited is None else ""
    return (f"{doc['path']}: this reference style prints the note field for {', '.join(keys)}{qualifier}. "
            "Remove the note field from the .bib to take it out of the reference list.")


def _known_citations(prep: dict, doc: dict, tex: Path) -> None:
    prior = _reference_note(doc)
    if prior and tex.is_file():
        prep["notes"].remove(prior)
        actual = _reference_note(doc, cited_keys(tex.read_text(errors="replace", encoding="utf-8")))
        if actual:
            prep["notes"].append(actual)


def _write_prepared(result: dict, fmt: dict, prof: dict, folder: Path, documents: list, manuscript: str) -> dict:
    """The writing half of `prepare`: the extension, the .bib copies and a metadata
    file for each document, all under `folder`/_extensions/scriptorium/."""
    spec = prof["format"]
    kind = KINDS[spec["kind"]]
    if spec["kind"] == "quarto":
        return _write_prepared_quarto(result, fmt, prof, folder, documents)
    ours = real_dir(real_dir(folder / "_extensions") / "scriptorium")
    ext = ours / kind["extension"]
    if not ext.resolve().is_relative_to(folder):   # a link we did not expect: never write through it
        raise SystemExit(f"error: {ext} leads outside {folder}; remove it and try again")
    unlink_or_rmtree(ext)
    put_extension(spec["kind"], ext)
    (ours / ".gitignore").write_text(IGNORE_OURS, encoding="utf-8")
    made = ext / "prepared"
    made.mkdir()
    copies = {}   # each .bib of the paper -> its copy made safe for BibTeX
    result["written"].append(ext.relative_to(folder).as_posix())
    said: dict = {"has_si": any(role == "si" for _, (_, role) in documents)}
    doc_dir = (folder / documents[0][0]["path"]).parent
    resources = {}
    if spec["kind"] == "springer":
        for filename, path in springer_files(spec["reference_style"]).items():
            if path is None:
                raise SystemExit(f"error: missing {filename}. Run `scriptorium template sn-article --fetch`.")
            shutil.copyfile(path, ext / filename)
            resources[filename] = (ext / filename).relative_to(folder).as_posix()
    if spec["kind"] == "rsc":
        # as LaTeX and BibTeX will ask for them: from the document's folder
        said["style"] = Path(os.path.relpath(ext / "rsc" / "rsc", doc_dir)).as_posix()
        lacking = tex_missing(tuple(RSC_FONTS.values()))
        said["fonts"] = {face: True for face, file in RSC_FONTS.items() if file not in lacking}
        found = template_artwork(kind["artwork"])
        if found:
            (made / "artwork").mkdir()
            said["artwork"] = {}
            for theirs, plain in RSC_ARTWORK.items():
                if theirs in found:
                    copy = made / "artwork" / (plain + found[theirs].suffix)
                    shutil.copyfile(found[theirs], copy)
                    said["artwork"][plain] = Path(os.path.relpath(copy, doc_dir)).as_posix()

    for entry, (doc, role) in documents:
        here = folder / entry["path"]
        meta = KIND_META[spec["kind"]](fmt, prof, role, manuscript, said)
        entry["own"] = False
        if resources:
            entry["template_files"] = resources
        style = spec["reference_style"] if resources else spec["kind"]
        bst = ext / (SPRINGER_STYLES[style] + ".bst") if resources else None
        bibs, entry["reference_notes"], literal_doi = _prepared_bibs(folder, here, made, copies, style, bst)
        if note := _reference_note(entry):
            result["notes"].append(note)
        meta["scriptorium"]["column-cm"] = (prof.get("figure") or {}).get("single_column_cm", 8.46)
        if bibs:
            meta["scriptorium"]["bibliography"] = [path.removesuffix(".bib") for path in bibs]
        meta["number-sections"] = bool(spec.get("number_sections", True))
        if role == "si":
            meta["scriptorium"]["document-role"] = "si"
        glyphs = glyph_lines(folder, here)
        if literal_doi:
            glyphs.append(DOI_HEADER)
            if spec["kind"] == "rsc":
                style = _rsc_doi_style(ext, made).with_suffix("")
                meta["scriptorium-rsc"]["style"] = Path(os.path.relpath(style, here.parent)).as_posix()
        if glyphs:
            meta["include-in-header"] = [{"text": "\n".join(glyphs) + "\n"}]
        name = fmt["id"] + ("" if role == "manuscript" else f"-{role}") + ".yml"
        # JSON is YAML: no quoting rules of our own to get wrong
        (made / name).write_text("# Written by `scriptorium` for one render; changes here are lost.\n"
                                 + json.dumps(meta, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
        common = ["--metadata-file", (made / name).relative_to(folder).as_posix()]
        entry["args"] = ["--to", f"{kind['extension']}-pdf", *common, *texdiff.quarto_tex_args()]
        entry["tex_args"] = ["--to", f"{kind['extension']}-latex", *common]
        if role == "manuscript":
            result["notes"] += author_notes(folder, here)
            front = _front_matter(here)
            rules = prof.get("journal_guidelines") or {}
            if limit := rules.get("abstract_max_words"):
                result["notes"].append(f"Abstract: {len(str(front.get('abstract', '')).split())} words "
                                       f"in the source (limit {limit}).")
            if bounds := rules.get("keyword_range"):
                result["notes"].append(f"Keywords: {len(_listed(front.get('keywords')))} "
                                       f"(requested range {bounds[0]} to {bounds[1]}).")
            if not front.get("graphical-abstract") and spec["kind"] != "springer":
                result["notes"].append("no `graphical-abstract:` in the manuscript's front matter, so there is no "
                                       "graphic for the table of contents")
        refs = section_references(here) if not meta["number-sections"] else 0
        if refs:
            result["notes"].append(f"{entry['path']}: {refs} reference{'s' if refs != 1 else ''} to a section "
                                   f"(@sec-...) {'are' if refs != 1 else 'is'} written by name (\"the Methods "
                                   f"section\"), because {prof.get('short_name') or fmt['journal']} does not "
                                   "number its sections")
    for _, report in copies.values():
        if report.get("undated"):
            result["notes"].append("The Basic Springer reference list uses n.d. for undated resources: "
                                   + ", ".join(report["undated"]))
    if result["missing"]:
        result["notes"].append("this computer's LaTeX lacks " + ", ".join(result["missing"])
                               + ": the render will fail until it is installed")
    return result


IGNORE_OURS = "# Written by Scriptorium when it renders a journal format. Safe to delete.\n*\n"


def _write_prepared_quarto(result: dict, fmt: dict, prof: dict, folder: Path, documents: list) -> dict:
    """`prepare` for a journal a Quarto extension typesets. The extension kept with the
    definition is copied into `folder`/_extensions/scriptorium/ (which ignores itself),
    unless the paper has the extension itself, which is then the one used. The format
    is the extension's, with copies of its BibTeX databases. Quarto must install
    nothing into the author's LaTeX (latex-auto-install), and for the bundle that it
    leaves the LaTeX it wrote (keep-tex)."""
    spec = prof["format"]
    name = str(spec["extension"]).split("/")[-1]
    root = real_dir(folder / "_extensions")
    ours = real_dir(root / "scriptorium")
    (ours / ".gitignore").write_text(IGNORE_OURS, encoding="utf-8")
    copy = ours / name
    if not copy.resolve().is_relative_to(folder):   # a link we did not expect: never write through it
        raise SystemExit(f"error: {copy} leads outside {folder}; remove it and try again")
    unlink_or_rmtree(copy)
    theirs = [d for d in [root / name, *sorted(root.glob(f"*/{name}"))]
              if d.parent != ours and _extension_yml(d)]
    kept = extension_dir(spec, Path(prof["source"]), None)
    if theirs:
        result["notes"].append(f"the paper has the Quarto extension {name} itself "
                               f"({theirs[0].relative_to(folder).as_posix()}), and that copy is the one used")
    elif kept:
        shutil.copytree(kept, copy, symlinks=False)
        result["written"].append(copy.relative_to(folder).as_posix())
    else:
        raise SystemExit(f"error: the Quarto extension {spec['extension']} is neither kept with the journal "
                         f"({prof['source']}) nor in {folder / '_extensions'}")
    made = real_dir(ours / "prepared")
    copies = {}
    result["written"].append(made.relative_to(folder).as_posix())
    ext = theirs[0] if theirs else copy
    settings = _extension(ext, None)["settings"].get("pdf") or {}
    bib_filter = None
    for entry, (doc, role) in documents:
        meta: dict = {"latex-auto-install": False}
        here = folder / entry["path"]
        options = {**settings, **_yaml(folder / "_quarto.yml"), **_front_matter(here)}
        style = Path(str(options.get("biblio-style", "plainnat") if options.get("cite-method") == "natbib"
                         else "")).stem
        style_file = next(ext.rglob(style + ".bst"), None) if style else None
        bibs, entry["reference_notes"], literal_doi = _prepared_bibs(folder, here, made, copies, style, style_file)
        if bibs:
            replacements = {}
            for source in _bibliography_paths(folder, here):
                dest = copies[source.resolve()][0]
                relative = Path(os.path.relpath(dest, here.parent)).as_posix()
                for spelling in (os.path.relpath(source, here.parent), source, source.resolve()):
                    replacements[Path(os.path.normpath(spelling)).as_posix()] = relative
            meta["scriptorium-bibtex-copies"] = replacements
            if bib_filter is None:
                bib_filter = made / "bibtex-copies.lua"
                bib_filter.unlink(missing_ok=True)
                shutil.copyfile(SHARED / bib_filter.name, bib_filter)
            meta["filters"] = [{"path": bib_filter.relative_to(folder).as_posix(), "at": "pre-ast"}]
        if note := _reference_note(entry):
            result["notes"].append(note)
        if settings.get("pdf-engine") == "pdflatex":
            # A Scriptorium paper is written for LuaLaTeX, with Greek letters and symbols typed in
            # its prose, and pdfLaTeX stops at each one it has no definition for: the table the
            # other journal formats use goes in, and the lines the paper has added to its own.
            meta["include-in-header"] = [{"text": (SHARED / "glyphs.tex").read_text(encoding="utf-8")
                                          + "".join(ln + "\n" for ln in glyph_lines(folder, folder / entry["path"]))}]
        if literal_doi and style in {"achemso", "sn-basic"}:
            meta.setdefault("include-in-header", []).append({"text": DOI_HEADER})
        name = fmt["id"] + ("" if role == "manuscript" else f"-{role}")
        for suffix, more in (("", {}), ("-tex", {"keep-tex": True})):
            (made / f"{name}{suffix}.yml").write_text(
                "# Written by `scriptorium` for one render; changes here are lost.\n"
                + json.dumps({**meta, **more}, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
        common = (made / f"{name}.yml").relative_to(folder).as_posix()
        entry["own"] = False
        entry["args"] = ["--to", spec["to"], "--metadata-file", common, *texdiff.quarto_tex_args()]
        entry["tex_args"] = ["--to", spec["to"], "--metadata-file", common.removesuffix(".yml") + "-tex.yml"]
    result["notes"].append(f"{prof.get('short_name') or fmt['journal']} is typeset by the Quarto extension "
                           f"{spec['extension']}, which is not Scriptorium's: what it reads of the paper's front "
                           "matter, and what LaTeX packages it needs, are the extension's to say")
    return result


# ---------------------------------------------------------------------------
# A copy of the paper to render in
# ---------------------------------------------------------------------------

def _is_render_output(rel: str, targets: list[str]) -> bool:
    return any(rel == Path(t).with_suffix("").as_posix() + suffix for t in targets for suffix in RENDER_SUFFIXES)


def mirror(repo: Path, shadow: Path, targets: list[str], copied: set[str]) -> None:
    """Fill `shadow` from the paper as the desktop app fills its own copy (app's
    shadow.ts): the documents to render and the project files are real copies, and
    the rest are links to the paper's files and folders, so includes, data and the
    paper's Python modules are found without being copied. Dot-files and earlier
    outputs are left out. The folders in `copied` are copied whole, because a render
    writes into them (a figure cell exports its figure)."""

    def walk(rel_dir: str) -> None:
        (shadow / rel_dir).mkdir(parents=True, exist_ok=True)
        for entry in sorted((repo / rel_dir).iterdir()):
            rel = f"{rel_dir}/{entry.name}" if rel_dir else entry.name
            if entry.name.startswith(".") or (not rel_dir and entry.name in RENDER_DIRS):
                continue
            if _is_render_output(rel, targets):
                continue
            dest = shadow / rel
            if rel in targets or (entry.is_file() and (rel in copied or PROJECT_FILE.match(entry.name))):
                shutil.copy2(entry, dest)
            elif entry.is_dir() and rel in copied:
                shutil.copytree(entry, dest)
            elif entry.is_dir() and any(t.startswith(rel + "/") for t in [*targets, *copied]):
                walk(rel)
            else:
                link_entry(entry.resolve(), dest)

    walk("")


@contextlib.contextmanager
def workspace(cfg: dict, keep: bool = False, *, copy_sources: bool = False):
    """A temporary copy of the paper to render in, so that neither the render nor the
    extension leaves anything in the repository. In the system's temporary folder,
    never the paper's work folder: under a folder whose name starts with a dot,
    Quarto drops everything the project's _quarto.yml sets. The cells run afresh
    there: Quarto's cache of their outputs is tied to the folder it was made in."""
    repo, docs = paper_documents(cfg)
    holder = Path(tempfile.mkdtemp(prefix="scriptorium-format-")).resolve()
    if any(part.startswith(".") for part in holder.parts[1:]):
        shutil.rmtree(holder, ignore_errors=True)
        raise SystemExit(f"error: the temporary folder ({holder.parent}) is under a folder whose name starts with "
                         "a dot, where Quarto ignores a project's settings; set TMPDIR to another place")
    shadow = holder / repo.name
    try:
        fig_dir = (cfg.get("figures") or {}).get("dir") or "figures"
        copied = {fig_dir}
        if copy_sources:
            # A send can run while the editor saves another change to the paper.
            from .project import walk_includes
            copied.update(p.relative_to(repo).as_posix() for d, _ in docs for p in walk_includes(d))
            copied.update(p.name for p in repo.iterdir() if p.suffix in {".bib", ".toml", ".yml", ".yaml", ".csl"})
        mirror(repo, shadow, [d.relative_to(repo).as_posix() for d, _ in docs], copied)
        yield shadow
    finally:
        if keep:
            print(f"  kept the folder it was rendered in: {shadow}")
        else:
            shutil.rmtree(holder, ignore_errors=True)


def run_quarto(folder: Path, doc: str, args: list[str], python: str | None) -> str:
    """`quarto render` one document in `folder`. Returns Quarto's log; a failed render
    is an error that shows the end of it."""
    if not shutil.which("quarto"):
        raise SystemExit("error: quarto was not found on the PATH (https://quarto.org)")
    env = texdiff.quarto_env(python)
    env["PYTHONDONTWRITEBYTECODE"] = "1"   # no __pycache__ through a link into the paper's code/
    r = subprocess.run([texdiff.quarto_command(), "render", doc, *args], cwd=folder, capture_output=True,
                       encoding="utf-8", errors="replace", env=env, stdin=subprocess.DEVNULL)
    log = re.sub(r"\x1b\[[0-9;?]*[A-Za-z]", "", r.stdout + r.stderr)
    if r.returncode != 0:
        raise SystemExit(f"error: quarto render {doc} {' '.join(args)} failed:\n{log[-3000:]}")
    return log


# ---------------------------------------------------------------------------
# One LaTeX file and the files it needs
# ---------------------------------------------------------------------------

GRAPHIC = re.compile(r"(\\includegraphics\s*(?:\[[^\]]*\])?\s*\{)(\\detokenize\{)?([^{}]+)(\}?\})")
BIBLIOGRAPHY = re.compile(r"\\bibliography\{([^}]*)\}")
CITED = re.compile(r"\\(?:no)?cite[A-Za-z]*\*?\s*(?:\[[^\]]*\]\s*)*\{([^}]*)\}")
FLOAT = re.compile(r"\\(begin|end)\{(figure|scheme|chart|graph|table|tocentry)\*?\}")
BIBSTYLE = re.compile(r"\\bibliographystyle\{([^}]*)\}")
IMAGE_SUFFIXES = (".pdf", ".png", ".jpg", ".jpeg", ".eps")   # the order pdfLaTeX looks for them in


def _in_comment(text: str, at: int) -> bool:
    line = text[text.rfind("\n", 0, at) + 1:at]
    return re.search(r"(?<!\\)%", line) is not None


def cited_keys(tex: str) -> set[str]:
    """Every key the LaTeX cites (`*` if it cites the whole database)."""
    keys: set[str] = set()
    for m in CITED.finditer(tex):
        if not _in_comment(tex, m.start()):
            keys.update(k.strip() for k in m.group(1).split(",") if k.strip())
    return keys


def graphic_labels(tex: str, prefix: str = "") -> dict[int, str]:
    """What each \\includegraphics is, by its position in the text: "Figure 2" for
    one in the second captioned figure, and so on."""
    labels: dict[int, str] = {}
    counts: dict[str, int] = {}
    stack: list[tuple[str, int]] = []
    floats = [(m.start(), m.group(1), m.group(2)) for m in FLOAT.finditer(tex) if not _in_comment(tex, m.start())]
    graphics = [m.start() for m in GRAPHIC.finditer(tex) if not _in_comment(tex, m.start())]
    events = sorted([(p, kind, env) for p, kind, env in floats] + [(p, "graphic", "") for p in graphics])
    for i, (pos, kind, env) in enumerate(events):
        if kind == "begin":
            close = next((p for p, k, e in events[i + 1:] if k == "end" and e == env), len(tex))
            if env != "tocentry" and "\\caption" in tex[pos:close]:
                counts[env] = counts.get(env, 0) + 1
            stack.append((env, counts.get(env, 0) if "\\caption" in tex[pos:close] else 0))
        elif kind == "end" and stack:
            stack.pop()
        elif kind == "graphic":
            env, number = stack[-1] if stack else ("", 0)
            if env == "tocentry":
                labels[pos] = "the graphic for the table of contents"
            elif env and number:
                labels[pos] = f"{env.capitalize()} {prefix}{number}"
            else:
                labels[pos] = "a graphic in the text"
    return labels


def collect(tex_path: Path, doc_dir: Path, dest: Path, *, si: bool = False,
            submission_format: str | None = None, template_files: dict | None = None) -> dict:
    """Write into `dest` the LaTeX at `tex_path` and everything it reads, side by side:
    its figures, its bibliography, and the style files and artwork of a publisher's
    template, under plain file names, with the LaTeX changed to ask for them by those
    names. The .bib is cut down to the entries the text cites and cleaned (clean_bib).
    Returns {tex, figures: [{name, source, label, also}], bibs: [{name, source,
    report}], support: [name], cited, missing_keys}. `support` is a style that came
    with the format and not with LaTeX (rsc.bst)."""
    tex = tex_path.read_text(errors="replace", encoding="utf-8")
    dest.mkdir(parents=True, exist_ok=True)
    names: dict[str, Path] = {}
    figures: list[dict] = []
    support: list[str] = []

    for name, source in (template_files or {}).items():
        shutil.copyfile(source, dest / name)
        support.append(name)

    def plain_name(source: Path) -> str:
        name = source.name
        if names.get(name, source) != source:
            name = f"{source.parent.name}-{source.name}"
        names[name] = source
        return name

    def style(m: re.Match) -> str:
        source = doc_dir / (m.group(1).strip() + ".bst")
        if _in_comment(tex, m.start()) or not source.is_file():
            return m.group(0)   # a style of the TeX distribution's
        shutil.copyfile(source, dest / source.name)
        support.append(source.name)
        return "\\bibliographystyle{" + source.stem + "}"

    tex = BIBSTYLE.sub(style, tex)

    def graphic(m: re.Match) -> str:
        if _in_comment(tex, m.start()):
            return m.group(0)
        asked = m.group(3).strip()
        # beside the document, or (what a code cell drew, which Quarto keeps with its output) beside the LaTeX
        source = next((p for folder in dict.fromkeys([doc_dir, tex_path.parent])
                       for p in [folder / asked, *(folder / (asked + s) for s in IMAGE_SUFFIXES)] if p.is_file()), None)
        if source is None:
            raise SystemExit(f"error: the LaTeX includes {asked}, and there is no such file in {doc_dir}")
        source = source.resolve()
        name = plain_name(source)
        if not any(f["name"] == name for f in figures):
            shutil.copyfile(source, dest / name)
            also = None
            for ext in {submission_format, "tif" if submission_format == "tiff" else None} - {None}:
                twin = source.with_suffix(f".{ext}")
                if twin.is_file() and twin != source:
                    (dest / f"figures-{submission_format}").mkdir(exist_ok=True)
                    also = f"figures-{submission_format}/{Path(name).with_suffix(twin.suffix).name}"
                    shutil.copyfile(twin, dest / also)
            label = labels.get(m.start(), "a graphic")
            if source.parent.name == "artwork" and source.parent.parent.name == "prepared":
                label = "artwork from the author's copy of the publisher's template (the page's head and foot)"
            figures.append({"name": name, "source": str(source), "label": label, "also": also})
        return f"{m.group(1)}{m.group(2) or ''}{name}{m.group(4)}"

    labels = graphic_labels(tex, "S" if si else "")   # positions, now that lines have gone
    tex = GRAPHIC.sub(graphic, tex)
    cited = cited_keys(tex)
    bibs: list[dict] = []
    found: set[str] = set()

    def bibliography(m: re.Match) -> str:
        if _in_comment(tex, m.start()):
            return m.group(0)
        plain = []
        for asked in (a.strip() for a in m.group(1).split(",") if a.strip()):
            source = doc_dir / (asked if asked.endswith(".bib") else asked + ".bib")
            if not source.is_file():
                raise SystemExit(f"error: the LaTeX reads its references from {asked}.bib, and there is no such "
                                 f"file in {doc_dir}")
            text, report = clean_bib(source.read_text(errors="replace", encoding="utf-8"), cited=cited, private=True)
            name = Path(asked).name.removesuffix(".bib") + ".bib"
            (dest / name).write_text(text, encoding="utf-8")
            found.update(k.lower() for k in report["keys"])
            bibs.append({"name": name, "source": str(source), "report": report})
            plain.append(name.removesuffix(".bib"))
        return "\\bibliography{" + ",".join(plain) + "}"

    tex = BIBLIOGRAPHY.sub(bibliography, tex)
    (dest / tex_path.name).write_text(tex, encoding="utf-8")
    missing = sorted(k for k in cited if k != "*" and k.lower() not in found) if bibs else sorted(cited - {"*"})
    return {"tex": tex_path.name, "figures": figures, "bibs": bibs, "support": support, "cited": sorted(cited),
            "missing_keys": missing}


# ---------------------------------------------------------------------------
# Compiling a folder of LaTeX on its own
# ---------------------------------------------------------------------------

TEX_ERROR = re.compile(r"^(?:\S+?:\d+: |! ).*", re.M)
UNDEFINED = re.compile(r"Warning: (Citation|Reference) [`'](.+?)' on page")
CLASS_WARNING = re.compile(r"^Class \S+ Warning: (.+(?:\n\(\w+\) .+)*)", re.M)


ENGINES = ("pdflatex", "lualatex", "xelatex")


def tex_tools(engine: str = "pdflatex") -> dict:
    """The LaTeX engine (pdflatex unless another is named) and bibtex, and the
    environment to run them in."""
    env = texdiff.tex_env()
    tools = {t: texdiff.which(t, env) for t in (engine, "bibtex")}
    lacking = [t for t, path in tools.items() if not path]
    if lacking:
        raise SystemExit(f"error: {' and '.join(lacking)} not found: a bundle is proved by compiling it, "
                         "which needs a LaTeX installation")
    version = subprocess.run([tools[engine], "--version"], capture_output=True, text=True, env=env,
                             stdin=subprocess.DEVNULL).stdout
    return {**tools, "env": env, "version": version.splitlines()[0].strip() if version else engine}


def pdf_engine(pdf: Path) -> str:
    """The LaTeX engine that made a PDF, as the PDF says of itself (pdflatex when it
    does not say)."""
    try:
        from pypdf import PdfReader
        meta = PdfReader(pdf).metadata or {}
        made_by = f"{meta.get('/Producer', '')} {meta.get('/Creator', '')}".lower()
    except Exception:   # an unreadable PDF tells nothing: the default engine is tried
        return "pdflatex"
    return "lualatex" if "luatex" in made_by else "xelatex" if "xetex" in made_by or "xdvipdfmx" in made_by \
        else "pdflatex"


def log_errors(log: str, limit: int = 12) -> list[str]:
    """The lines of a LaTeX log that say what went wrong: each error, the rest of
    its sentence, and the line of the source LaTeX stopped at (`l.123 ...`)."""
    lines = log.splitlines()
    out: list[str] = []
    for i, ln in enumerate(lines):
        if not TEX_ERROR.match(ln):
            continue
        out.append(ln)
        if i + 1 < len(lines) and lines[i + 1].startswith(" ") and lines[i + 1].strip():
            out.append(lines[i + 1])
        out += [x for x in lines[i + 1:i + 12] if re.match(r"l\.\d+ ", x)][:1]
        if len(out) >= limit:
            break
    return out[:limit]


def compile_alone(folder: Path, stem: str, bibtex: bool = True, engine: str = "pdflatex") -> dict:
    """Compile <stem>.tex with only what is in `folder`: pdflatex, bibtex, pdflatex,
    pdflatex (without `bibtex`: pdflatex twice, reading the .bbl that is there).
    Another `engine` (lualatex, xelatex) takes pdflatex's place, for LaTeX that was
    written for it. Returns {ok, steps, errors, undefined, warnings, bibtex, pages,
    engine}; `ok` is whether a PDF came out with no LaTeX error."""
    if engine not in ENGINES:
        raise SystemExit(f"error: no LaTeX engine {engine!r}; there are: {', '.join(ENGINES)}")
    tools = tex_tools(engine)

    def run(tool: str, *args: str) -> subprocess.CompletedProcess:
        return subprocess.run([tools[tool], *args], cwd=folder, capture_output=True, text=True, errors="replace",
                              env=tools["env"], timeout=900, stdin=subprocess.DEVNULL)

    latex = (engine, "-interaction=nonstopmode", "-halt-on-error", "-file-line-error", f"{stem}.tex")
    steps, failed, bib_out = [], None, ""
    for step in ([engine, "bibtex", engine, engine] if bibtex else [engine, engine]):
        steps.append(step)
        r = run(*latex) if step == engine else run("bibtex", stem)
        if step == "bibtex":
            bib_out = r.stdout
            # 1 is warnings; 2 and 3 are errors. A text that cites nothing is not one.
            if r.returncode > 1 and "I found no \\citation commands" not in bib_out:
                failed = "bibtex"
                break
        elif r.returncode != 0:
            failed = engine
            break
    log_path = folder / f"{stem}.log"
    log = log_path.read_text(errors="replace", encoding="utf-8") if log_path.exists() else ""
    pages = re.search(r"Output written on .*?\((\d+) pages?", log.replace("\n", ""))
    bib_lines = [ln.strip() for ln in bib_out.splitlines()]
    bib_report = {
        "errors": [ln for i, ln in enumerate(bib_lines) if "---line " in ln or ln.startswith("I couldn't open")
                   or "error message" in ln],
        "warnings": [ln[len("Warning--"):] for ln in bib_lines if ln.startswith("Warning--")],
    }
    errors = log_errors(log)
    if failed == "bibtex":
        errors = ["bibtex: " + ln for ln in bib_report["errors"]] or ["bibtex failed"]
    ok = failed is None and (folder / f"{stem}.pdf").exists() and not errors
    return {"ok": ok, "steps": steps, "errors": errors,
            # (the log is wrapped at 79 characters, which can cut a warning in two)
            "undefined": sorted({f"{kind.lower()} {key}" for kind, key in UNDEFINED.findall(log.replace("\n", ""))}),
            "warnings": [re.sub(r"\n\(\w+\)\s+", " ", w).strip() for w in CLASS_WARNING.findall(log)],
            "bibtex": bib_report, "pages": int(pages.group(1)) if pages else None, "engine": tools["version"]}


# ---------------------------------------------------------------------------
# render and export
# ---------------------------------------------------------------------------

def image_dpi(path: Path) -> int | None:
    """The resolution an image file says it has."""
    try:
        from PIL import Image
        with Image.open(path) as im:
            dpi = im.info.get("dpi")
        return round(float(dpi[0])) if dpi else None
    except Exception:   # noqa: BLE001  (a file Pillow cannot read just goes undescribed)
        return None


def shown(path: Path | str) -> str:
    """A path as the author would type it: from the current folder when it is under it."""
    try:
        return str(Path(path).relative_to(Path.cwd()))
    except ValueError:
        return str(path)


def _pages(n: int | None) -> str:
    """ " (7 pages)", for a description; nothing when the count is not known."""
    return "" if n is None else f" ({n} page{'' if n == 1 else 's'})"


def _copy_only(src: Path, dest: Path, names: list[str]) -> None:
    dest.mkdir(parents=True, exist_ok=True)
    for name in names:
        shutil.copyfile(src / name, dest / name)


def default_out(cfg: dict, format_id: str) -> Path:
    return Path(cfg["repo"]) / cfg.get("work_dir", kitconfig.WORK_DIR) / "formats" / format_id


def render(format: str, out: Path | str | None = None, *, layout: str | None = None, tex: bool = False,
           cfg: dict | None = None, keep: bool = False, say=print) -> dict:
    """Render the paper in a format, in a temporary copy, and put the result in `out`
    (.scriptorium/formats/<format>/ unless named): each document's PDF; or with `tex`,
    for each document a folder of its own holding its LaTeX and the figures and
    bibliography that reads. Returns {format, out, files, notes}."""
    cfg = kitconfig.load(strict=False) if cfg is None else cfg
    fmt = find(cfg, format, layout)
    if not tex:
        fmt = repair_format(cfg, fmt)
    if fmt.get("problem") or (fmt["missing"] and not tex):   # (the LaTeX can be written without the packages that compile it)
        raise SystemExit(cannot_render(fmt))
    out = Path(out).expanduser().resolve() if out else default_out(cfg, fmt["id"])
    files: list[str] = []
    with workspace(cfg, keep) as shadow:
        prep = prepare(shadow, fmt["id"], cfg, for_pdf=not tex)
        out.mkdir(parents=True, exist_ok=True)
        for doc in prep["documents"]:
            say(f"  rendering {doc['path']} as {fmt['id']} ...")
            args = doc["tex_args"] if tex else doc["args"]
            if not tex and doc.get("reference_notes"):
                args = [*args, "-M", "keep-tex:true"]
            run_quarto(shadow, doc["path"], args, cfg.get("python"))
            made = shadow / (doc["tex_output"] if tex else doc["output"])
            if not made.exists():
                raise SystemExit(f"error: quarto finished, but {made.name} was not written")
            kept_tex = shadow / doc["tex_output"]
            if not kept_tex.exists():
                kept_tex = (shadow / doc["path"]).with_suffix(".tex")
            _known_citations(prep, doc, kept_tex)
            if tex and not doc["own"]:
                # a folder each: the manuscript and the SI cite different entries of one .bib
                stem = Path(doc["path"]).stem
                got = collect(made, (shadow / doc["path"]).parent, out / stem, si=doc["role"] == "si",
                              template_files={k: shadow / v for k, v in doc.get("template_files", {}).items()})
                files += [f"{stem}/{name}" for name in (got["tex"], *(f["name"] for f in got["figures"]),
                                                        *(b["name"] for b in got["bibs"]), *got["support"])]
            else:
                shutil.copyfile(made, out / made.name)
                files.append(made.name)
    return {"format": fmt["id"], "out": str(out), "files": sorted(set(files)), "notes": prep["notes"]}


def _old_bundle_files(out: Path) -> list[str] | None:
    """The files an earlier export wrote into `out`, from its manifest; None when the
    folder is not one of ours."""
    manifest = out / MANIFEST
    if not manifest.is_file():
        return None
    text = manifest.read_text(errors="replace", encoding="utf-8")
    if not text.startswith(MANIFEST_HEAD):
        return None
    section = text.split("\nFiles\n", 1)[-1].split("\n\n", 1)[0]
    # a name, then at least two spaces, then what it is; only a file in the folder (a
    # manifest that was edited, or came from someone else, may name `../anything`)
    root = out.resolve()
    names = [m.group(1) for m in re.finditer(r"^  (\S.*?)\s{2,}\S", section, re.M)]
    return [n for n in names if (out / n).resolve().is_relative_to(root) and (out / n).resolve() != root
            and not (out / n).is_dir()] + [MANIFEST]


def _old_bundle_zip(archive: Path, folder: str) -> bool:
    """Whether `archive` is the .zip an earlier export made of the bundle `folder`:
    everything in it is in that folder, and it says whose it is: in its comment, as
    every export marks its .zip, or with the bundle's manifest among its files (as
    exports did before a .zip could hold the LaTeX alone)."""
    try:
        with zipfile.ZipFile(archive) as z:
            names = z.namelist()
            if not all(n.startswith(f"{folder}/") for n in names):
                return False
            if z.comment.decode("utf-8", "replace").startswith(MANIFEST_HEAD):
                return True
            return (f"{folder}/{MANIFEST}" in names
                    and z.read(f"{folder}/{MANIFEST}").decode("utf-8", "replace").startswith(MANIFEST_HEAD))
    except Exception:   # noqa: BLE001  (not a zip, or one that cannot be read: not ours to replace)
        return False


def _paper_version(repo: Path) -> str:
    def git(*args: str) -> str:
        r = subprocess.run(["git", *args], cwd=repo, capture_output=True, text=True, stdin=subprocess.DEVNULL)
        return r.stdout.strip() if r.returncode == 0 else ""
    head = git("rev-parse", "--short=10", "HEAD")
    if not head:
        return "not under version control"
    return f"commit {head}" + (", with changes that are not committed" if git("status", "--porcelain") else "")


def asked_for(prof: dict, short: str) -> tuple[list[tuple[str, list[str]]], list[str]]:
    """What a journal's author guidelines ask of a submission, as they were read, for a
    manifest: [(whose guidelines, read when and where; each thing asked)], the
    publisher's and then the journal's own; and what of them was not read. A
    definition says both in its [guidelines] (which a journal has from its
    publisher's profile) and [journal_guidelines] tables: `read` (the day), `source`
    and `asks`. One that was never read (`read` is not there) is said as not checked."""
    said, own = prof.get("guidelines") or {}, prof.get("journal_guidelines") or {}

    def head(whose: str, table: dict) -> str:
        return f"{whose}, as read on {table['read']}" + (f" ({table['source']})" if table.get("source") else "")

    asked, unread = [], []
    if said.get("read") and said.get("asks"):
        asked.append((head(f"{prof.get('publisher') or short}'s author guidelines", said), _listed(said["asks"])))
    if not said.get("read"):
        unread.append(f"{short}'s current author guidelines: which files it wants, in which formats, and its "
                      "limits on length. Scriptorium's figure sizes and formats for it are marked unchecked.")
    elif own.get("read"):
        if own.get("asks"):
            asked.append((head(f"{short}'s own part of them", own), _listed(own["asks"])))
    else:
        unread.append(f"{short}'s own part of the author guidelines (the kinds of manuscript it takes, its limits "
                      "on length, what it asks about data): "
                      + (own.get("unread") or "only its publisher's general rules were read"))
    if said.get("read"):
        unread.append(f"Whether the guidelines have changed since {said['read']}.")
    return asked, unread


def write_manifest(out: Path, info: dict) -> None:
    files, checks, unchecked = info["files"], info["checks"], info["unchecked"]
    width = max(len(name) for name, _ in files) + 2
    lines = [f"{MANIFEST_HEAD}: {info['journal_name']}", "",
             f"Paper     {info['title']}",
             f"Version   {info['version']}",
             f"Built     {info['built']} by scriptorium {__version__}",
             f"Typeset   {info['typeset']}",
             *([f"Zipped    {info['zipped']}"] if info.get("zipped") else []), "",
             "Files"]
    lines += [f"  {name.ljust(width)}{what}" for name, what in files]
    lines += ["", "Checked"]
    lines += [f"  {'ok  ' if ok else 'NO  '}{what}" for ok, what in checks]
    if info["problems"]:
        lines += ["", "To fix before this is sent"] + [f"  - {p}" for p in info["problems"]]
    if info["notes"]:
        lines += ["", "Worth knowing"] + [f"  - {n}" for n in info["notes"]]
    for whose, asks in info.get("asked") or []:
        lines += ["", f"Asked for in {whose}"] + [f"  - {a}" for a in asks]
    lines += ["", "Not checked"] + [f"  - {u}" for u in unchecked]
    (out / MANIFEST).write_text("\n".join(lines) + "\n", encoding="utf-8")


def prove(staged: dict, tmp: Path, say=print, best_effort: bool = False) -> dict:
    """Compile what will be the bundle, before any of it is kept. The manuscript's
    LaTeX, figures, .bib and whatever of a publisher's template it reads are copied
    alone into an empty folder and run through pdflatex and bibtex; then the same
    without the .bib but with the .bbl that made, as a system with no BibTeX would;
    then the Supporting Information. Returns {dir, built, from_bbl, si}; a manuscript or an SI that
    does not compile is an error carrying the lines of the LaTeX log that say why.
    With `best_effort` (a layout that is not Scriptorium's) a manuscript that does
    not compile is no error: `built` says so, and nothing more is tried."""
    main = staged["manuscript"]
    read = [main["tex"], *(f["name"] for f in main["figures"]), *main["support"]]
    proof = tmp / "proof"
    _copy_only(main["dir"], proof, [*read, *(b["name"] for b in main["bibs"])])
    say(f"  compiling {main['tex']} alone in an empty folder ...")
    # (named only when it is not the usual one)
    how = {"engine": main["engine"]} if main.get("engine", "pdflatex") != "pdflatex" else {}
    built = compile_alone(proof, main["stem"], bibtex=bool(main["bibs"]), **how)
    if not built["ok"]:
        if best_effort:
            return {"dir": proof, "built": built, "from_bbl": None, "si": None}
        raise SystemExit(f"error: the bundle's {main['tex']} does not compile on its own, so no bundle was "
                         "written. LaTeX says:\n  " + "\n  ".join(built["errors"] or ["(no log)"]))
    from_bbl = None
    bbl = proof / f"{main['stem']}.bbl"
    if bbl.exists():
        again = tmp / "proof-bbl"
        _copy_only(main["dir"], again, read)
        shutil.copyfile(bbl, again / bbl.name)
        from_bbl = compile_alone(again, main["stem"], bibtex=False, **how)
    si = staged.get("si")
    si_built = None
    if si and si.get("tex"):
        say(f"  compiling the Supporting Information ({si['tex']}) ...")
        si_built = compile_alone(si["dir"], si["stem"], bibtex=bool(si["bibs"]))
        if not si_built["ok"]:
            raise SystemExit(f"error: the Supporting Information ({si['tex']}) does not compile, so no bundle "
                             "was written. LaTeX says:\n  " + "\n  ".join(si_built["errors"] or ["(no log)"]))
    return {"dir": proof, "built": built, "from_bbl": from_bbl, "si": si_built}


def fill_bundle(out: Path, staged: dict, proved: dict, how: str) -> list[tuple[str, str]]:
    """Copy the proved files into `out`. Returns each file with what it is, in the
    order the manifest lists them. `how` says what the manuscript is typeset with."""
    main, proof, built = staged["manuscript"], proved["dir"], proved["built"]
    stem = main["stem"]
    files: list[tuple[str, str]] = []

    def put(src: Path, name: str, what: str) -> None:
        (out / name).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src, out / name)
        files.append((name, what))

    put(main["dir"] / main["tex"], main["tex"], f"the manuscript: one LaTeX file, {how}, which reads only the "
                                                "files listed here")
    if built["ok"] and (proof / f"{stem}.bbl").exists():
        put(proof / f"{stem}.bbl", f"{stem}.bbl", "its reference list as BibTeX wrote it from the .bib below, for a "
                                                  "system that does not run BibTeX")
    for b in main["bibs"]:
        r = b["report"]
        left = ", ".join(sorted(r["fields"]))
        put(main["dir"] / b["name"], b["name"],
            f"the {r['kept']} entr{'y' if r['kept'] == 1 else 'ies'} the manuscript cites, of the {r['entries']} "
            f"in the paper's {Path(b['source']).name}"
            + (f"; reference-manager fields left out: {left}" if left else ""))
    for name in main["support"]:
        put(main["dir"] / name, name, main.get("support_labels", {}).get(name)
            or SHIPPED.get(name, "a style file the LaTeX reads, which came with the format"))
    for f in main["figures"]:
        put(main["dir"] / f["name"], f["name"], f["label"])
    for f in main["figures"]:
        if f["also"]:
            dpi = image_dpi(main["dir"] / f["also"])
            put(main["dir"] / f["also"], f["also"], f"{f['label']} as {Path(f['also']).suffix[1:].upper()}"
                + (f" at {dpi} dpi" if dpi else "") + ", as the paper's figure cell exported it")
    for name, source, what in main.get("extras", []):
        put(source, name, what)
    if built["ok"]:
        put(proof / f"{stem}.pdf", f"{stem}.pdf", f"the PDF these files give{_pages(built['pages'])}")
    elif main.get("quarto_pdf"):
        put(main["quarto_pdf"], f"{stem}.pdf", "the PDF Quarto built from the paper in this format. It was NOT made "
                                                "from the files here alone: they did not compile on their own")
    si = staged.get("si")
    if si and si.get("pdf"):
        put(si["pdf"], f"{si['stem']}.pdf", "the Supporting Information, as Quarto built it in the same format")
    elif si:
        put(si["dir"] / f"{si['stem']}.pdf", f"{si['stem']}.pdf",
            f"the Supporting Information{_pages(proved['si']['pages'])}, typeset the same way")
    return files


def latex_package(staged: dict, files: list[tuple[str, str]]) -> list[str]:
    """Of a bundle's files, the manuscript's LaTeX and what it reads (its reference
    list, .bib, style files and graphics), in the bundle's order: what a system that
    typesets the manuscript is given, without the PDFs, the figures' other copies and
    the manifest."""
    main = staged["manuscript"]
    reads = {main["tex"], f"{main['stem']}.bbl", *(b["name"] for b in main["bibs"]), *main["support"],
             *(f["name"] for f in main["figures"])}
    return [name for name, _ in files if name in reads]


def verdict(staged: dict, proved: dict) -> tuple[list[tuple[bool, str]], list[str]]:
    """What the proof showed, for the manifest: each check with whether it passed, and
    what is left to fix before the bundle is sent."""
    main, built, again, si = staged["manuscript"], proved["built"], proved["from_bbl"], proved["si"]
    if not built["ok"]:   # (a layout that is not Scriptorium's: the bundle is kept, and says this of itself)
        said = (f"{main['tex']} did not compile on its own here ({', '.join(built['steps'])}; {built['engine']}), so "
                "these files are not proved to be all a journal's system needs: "
                + "; ".join(built["errors"] or ["no PDF came out"]))
        return [(False, said)], [said]
    checks = [(True, f"{main['tex']} compiles on its own: copied with the files it reads into an empty folder "
                     f"and run through {', '.join(built['steps'])} ({built['engine']}), with no LaTeX error")]
    if again is not None:
        # what the .bbl cannot resolve either is one problem, said once below
        extra = sorted(set(again["undefined"]) - set(built["undefined"]))
        fine = again["ok"] and not extra
        checks.append((fine, f"it compiles from {main['stem']}.bbl as well, without BibTeX and without the .bib"
                       if fine else f"from {main['stem']}.bbl alone, without BibTeX, it does not come out whole: "
                       + "; ".join(again["errors"] or extra)))
    checks.append((not built["undefined"], "every citation and cross-reference in the manuscript resolves"
                   if not built["undefined"] else "unresolved in the manuscript: " + ", ".join(built["undefined"])))
    bib = built["bibtex"]
    if main["bibs"]:
        clean = not bib["errors"] and not bib["warnings"]
        checks.append((clean, "BibTeX read the .bib without errors or warnings" if clean
                       else "BibTeX: " + "; ".join(bib["errors"] + bib["warnings"])))
    if si:
        checks.append((not si["undefined"], "the Supporting Information compiles and every reference in it resolves"
                       if not si["undefined"] else "unresolved in the Supporting Information: "
                       + ", ".join(si["undefined"])))
    problems = [what for ok, what in checks if not ok]
    unsaid = [k for k in main["missing_keys"] if not any(k in w for w in bib["warnings"])]
    if unsaid:
        problems.append("cited but in no .bib: " + ", ".join(unsaid))
    problems += [f"the class warns: {w}" for w in built["warnings"]]
    for b in main["bibs"]:
        problems += [f"{b['name']}: the entry {k} is never closed" for k in b["report"]["unclosed"]]
    return checks, problems


def figure_notes(main: dict, prof: dict) -> list[str]:
    """What the bundle's figures fall short of, by the journal's profile: a figure with
    no copy in the format the journal takes figures in, or one at a lower resolution.
    The copies are the paper's own exports (figlib's export()), which follow the
    journal the paper names, so a paper set up for another journal has none."""
    figure = prof.get("figure") or {}
    wanted, dpi = figure.get("submission_format"), figure.get("dpi")
    if not wanted:
        return []

    def kind(suffix: str) -> str:
        return {"tif": "tiff", "jpg": "jpeg"}.get(suffix.lstrip(".").lower(), suffix.lstrip(".").lower())

    # what the journal takes a figure in besides (a vector PDF, say): such a figure wants no copy
    taken = {kind(str(x)) for x in [wanted, *_listed((prof.get("guidelines") or {}).get("figures_as"))]}
    numbered = [f for f in main["figures"] if re.match(r"(Figure|Scheme|Chart|Graph) ", f["label"])]
    without = [f"{f['label']} ({f['name']})" for f in numbered
               if not f["also"] and kind(Path(f["name"]).suffix) not in taken]
    notes = []
    if without:
        others = sorted(x.upper() for x in taken - {kind(wanted)})
        notes.append(f"no {wanted.upper()} of {', '.join(without)}: the journal's profile asks for figures as "
                     f"{wanted.upper()}{' (or ' + ', '.join(others) + ')' if others else ''}, and a figure cell "
                     "exports one when scriptorium.toml names this journal or its publisher")
    low = [f"{f['label']} ({found} dpi)" for f in numbered if f["also"] and dpi
           and (found := image_dpi(main["dir"] / f["also"])) and found < dpi]
    if low:
        notes.append(f"below the {dpi} dpi the journal's profile asks for: {', '.join(low)}")
    return notes


def toc_entry(doc: Path, submission_format: str | None) -> list[tuple[str, Path, str]]:
    """The graphic for the table of contents as files of its own, for a journal that
    takes it beside the manuscript instead of in it: the one the front matter names
    (`graphical-abstract:`), in the figure format the journal asks for when the paper
    has it so, and as the paper draws it."""
    asked = str(_front_matter(doc).get("graphical-abstract") or "").strip()
    if not asked:
        return []
    base = doc.parent / asked
    stem = base.with_suffix("") if base.suffix.lower() in (*IMAGE_SUFFIXES, ".tiff", ".tif") else base
    wanted = [f".{submission_format}"] if submission_format else []
    found = [p for p in (Path(f"{stem}{x}") for x in dict.fromkeys([*wanted, ".tif", *IMAGE_SUFFIXES])) if p.is_file()]
    first = [p for p in found if p.suffix in wanted or p == base][:1] or found[:1]
    drawn = [p for p in found if p.suffix in (".pdf", ".png") and p not in first][:1]
    return [(f"toc-entry{p.suffix}", p, "the graphic for the table of contents, a file of its own: it is not in "
             "the LaTeX" + (f" ({image_dpi(p)} dpi)" if image_dpi(p) else "")) for p in [*first, *drawn]]


def extension_resources(folder: Path, spec: dict, stage: Path, support: list[str]) -> dict:
    """Copy into `stage` the files a Quarto extension puts beside a document it renders
    (its `format-resources`: a class, a reference style, a logo), which the LaTeX it
    wrote may read, and add their names to `support`. Returns how the manifest
    describes them."""
    name = str(spec["extension"]).split("/")[-1]
    found = [e for e in extensions_in(folder) if e["name"] == name]
    found.sort(key=lambda e: e["id"].startswith("scriptorium/"))   # the paper's own copy first, as Quarto was told
    labels: dict[str, str] = {}
    for ext in found[:1]:
        for res in _listed((ext["settings"].get("pdf") or {}).get("format-resources")):
            src = ext["dir"] / str(res)
            if src.is_file() and src.name not in support and not (stage / src.name).exists():
                shutil.copyfile(src, stage / src.name)
                support.append(src.name)
                labels[src.name] = f"from the Quarto extension {spec['extension']}: a file it puts beside the LaTeX"
    return {"support_labels": labels}


def export(journal: str | None, out: Path | str, *, layout: str | None = None, cfg: dict | None = None,
           zip: bool = True, keep: bool = False, say=print) -> dict:
    """Build the bundle a journal is sent, in `out`, a folder outside the repository
    (an earlier bundle there is replaced; anything else in it stops the export, and so
    does an <out>.zip beside it that an earlier export did not make), in
    the layout the journal is sent unless another is named. Returns {journal, format,
    folder, zip, files, checks, problems, notes}. Nothing is written unless the
    bundle's files compile on their own (prove)."""
    cfg = kitconfig.load(strict=False) if cfg is None else cfg
    repo, docs = paper_documents(cfg)
    known = journals(cfg)
    mine = journal_key(cfg.get("journal") or "")
    journal = journal or mine or None
    if journal not in known:
        # one that is defined and cannot be used, or the paper's own and not on this computer: say why
        broken = next((f for f in formats(cfg) if f["journal"] == journal and f.get("problem")), None) if journal else None
        if broken:
            raise SystemExit(cannot_render(broken))
        if not journal or journal == mine:
            raise SystemExit("error: which journal? Name one with --journal: " + ", ".join(known)
                             + " (or set `journal` in scriptorium.toml to one of them)")
        raise SystemExit(f"error: no journal {journal!r}; there are: {', '.join(known)}")
    out = Path(out).expanduser().resolve()
    # (by the files themselves too: a name spelt in other letter case is the same folder on macOS)
    if out == repo or out.is_relative_to(repo) or any(p.exists() and p.samefile(repo) for p in (out, *out.parents)):
        raise SystemExit(f"error: {out} is inside the paper's repository. A submission bundle is not part of "
                         "the paper: name a folder outside it")
    if out.exists() and not out.is_dir():
        raise SystemExit(f"error: {out} is a file; name a folder")
    old = _old_bundle_files(out) if out.is_dir() else []
    if old is None and any(out.iterdir()):
        raise SystemExit(f"error: {out} has other things in it and is not an earlier bundle; name a new or "
                         "empty folder")
    archive = out.with_name(out.name + ".zip") if zip else None
    if archive and (is_link_or_junction(archive)
                    or archive.exists() and not (archive.is_file() and _old_bundle_zip(archive, out.name))):
        raise SystemExit(f"error: {archive} is in the way: the bundle is zipped to that name, and it is not a .zip an "
                         "earlier export made. Move it, name another folder, or leave the .zip out (--no-zip)")
    prof = known[journal]
    spec, kind = prof["format"], KINDS[prof["format"]["kind"]]
    short = prof.get("short_name") or journal
    fmt = repair_format(cfg, find(cfg, journal, layout or kind["sends"]))
    if fmt["missing"] or fmt.get("problem"):
        raise SystemExit(cannot_render(fmt))
    tex_tools()   # no pdflatex or bibtex is found out now, not after the render
    wanted = (prof.get("figure") or {}).get("submission_format")
    best = bool(kind.get("best_effort"))   # a layout that is not Scriptorium's

    with workspace(cfg, keep) as shadow, tempfile.TemporaryDirectory(prefix="scriptorium-bundle-") as tmp:
        prep = prepare(shadow, fmt["id"], cfg)
        staged: dict[str, dict] = {}
        for doc in prep["documents"]:
            say(f"  writing the LaTeX of {doc['path']} ({fmt['id']}) ...")
            run_quarto(shadow, doc["path"], doc["tex_args"], cfg.get("python"))
            made = shadow / doc["tex_output"]
            theirs = shadow / doc["output"]   # (with a Quarto extension, the PDF is built in the same run)
            if best and not made.exists():
                made = (shadow / doc["path"]).with_suffix(".tex")
            _known_citations(prep, doc, made)
            if best and doc["role"] == "si":
                if not theirs.exists():
                    raise SystemExit(f"error: quarto finished, but {theirs.name} was not written")
                staged["si"] = {"pdf": Path(shutil.copyfile(theirs, Path(tmp) / f"quarto-{theirs.name}")),
                                "stem": Path(doc["path"]).stem}
                continue
            if not made.exists():
                raise SystemExit(f"error: quarto finished, but {made.name} was not written"
                                 + (": this format does not seem to be made with LaTeX, and a bundle is LaTeX"
                                    if best else ""))
            stage = Path(tmp) / f"stage-{doc['role']}"
            got = collect(made, (shadow / doc["path"]).parent, stage, si=doc["role"] == "si",
                          submission_format=wanted,
                          template_files={k: shadow / v for k, v in doc.get("template_files", {}).items()})
            staged[doc["role"]] = {**got, "dir": stage, "stem": Path(got["tex"]).stem}
            if doc.get("template_files"):
                staged[doc["role"]]["support_labels"] = {
                    name: "Springer Nature’s document class" if name.endswith(".cls") else "Springer Nature’s reference style"
                    for name in doc["template_files"]}
            if best and theirs.exists():
                kept = Path(shutil.copyfile(theirs, Path(tmp) / f"quarto-{theirs.name}"))
                staged[doc["role"]].update(quarto_pdf=kept, engine=pdf_engine(kept),
                                           **extension_resources(shadow, spec, stage, got["support"]))
            if doc["role"] == "manuscript" and not kind.get("sets_toc"):
                staged["manuscript"]["extras"] = [
                    (name, Path(shutil.copyfile(p, Path(tmp) / name)), what)
                    for name, p, what in toc_entry(shadow / doc["path"], wanted)]
        proved = prove(staged, Path(tmp), say, best_effort=best)
        notes = prep["notes"] + figure_notes(staged["manuscript"], prof)
        out.mkdir(parents=True, exist_ok=True)
        for name in old or []:
            (out / name).unlink(missing_ok=True)
        layout_says = layout_words(kind, fmt["layout"], spec)
        how = (f"class achemso (journal={spec['code']})" if layout_says.get("option") in ("twocolumn", "traditional")
               else f"typeset with {layout_says['with']}")
        files = fill_bundle(out, staged, proved, how)

    from . import sends
    checks, problems = verdict(staged, proved)
    said = prof.get("guidelines") or {}
    asked, unread = asked_for(prof, short)
    # what the .zip holds: everything, or (for a publisher whose system is given the LaTeX as an archive and
    # the PDFs beside it) the LaTeX file and what it reads
    reads = latex_package(staged, files)
    whole = [*(name for name, _ in files), MANIFEST]
    inside = reads if said.get("zip") == "latex" else whole
    zipped = None
    if archive:
        zipped = (f"{archive.name}: the LaTeX file and the {len(inside) - 1} "
                  f"file{'' if len(inside) == 2 else 's'} it reads, as the publisher takes a LaTeX manuscript; the "
                  "PDFs are uploaded beside it" if inside is reads
                  else f"{archive.name}: every file listed here ({len(inside)})")
        most = said.get("zip_max_files")
        if isinstance(most, int) and len(inside) > most:
            notes.append(f"the .zip holds {len(inside)} files, and the publisher's submission system takes a ZIP of "
                         f"up to {most}: the LaTeX file and what it reads are {len(reads)} of them")
    typeset = (f"achemso, journal={spec['code']}, layout={layout_says['option']} ({layout_says['says']})"
               if layout_says.get("option") in ("twocolumn", "traditional")
               else layout_says["with"] if best else f"{layout_says['with']}: {layout_says['says']}")
    write_manifest(out, {
        "journal_name": f"{prof.get('name') or journal} ({short})" if short != prof.get("name") else short,
        "title": sends.paper_title(repo, docs[0][0]),
        "version": _paper_version(repo),
        "built": datetime.now().strftime("%Y-%m-%d %H:%M"),
        "typeset": typeset, "zipped": zipped,
        "files": files + [(MANIFEST, "this file")], "checks": checks, "problems": problems, "notes": notes,
        "asked": asked,
        "unchecked": [
            *unread,
            f"Whether the journal's own system compiles this LaTeX. It compiled here with {layout_says['with']} "
            "and this computer's TeX distribution.",
            *kind["unverified"],
            *(prof.get("journal_guidelines") or {}).get("unchecked", []),
            *(["The Supporting Information as LaTeX: it is here as the PDF Quarto built."]
              if best and staged.get("si") else []),
            "The prose: TODO notes, placeholder keywords and the like are sent as they are.",
        ]})
    if archive:   # files the manifest lists, and nothing else the folder may hold; marked as an export's own
        with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as z:
            z.comment = MANIFEST_HEAD.encode()
            for name in inside:
                z.write(out / name, f"{out.name}/{name}")
    return {"journal": journal, "format": fmt["id"], "folder": str(out), "zip": str(archive) if archive else None,
            "files": [name for name, _ in files] + [MANIFEST],
            "checks": [{"ok": ok, "what": what} for ok, what in checks], "problems": problems, "notes": notes}


# ---------------------------------------------------------------------------
# Command line
# ---------------------------------------------------------------------------

def cmd_formats(a) -> int:
    cfg = kitconfig.load(strict=False)
    if a.journals:
        known = journals(cfg)
        if a.json:
            print(json.dumps(known, indent=1))
            return 0
        for key, prof in known.items():
            print(f"  {key:<8} {prof.get('name') or key} ({prof.get('short_name') or key}), {prof.get('publisher')}")
        return 0
    listed = formats(cfg)
    if a.json:
        print(json.dumps(listed, indent=1))
        return 0
    print("This paper can be rendered as (scriptorium render --format ID):\n")
    width = max(18, *(len(f["id"]) + 1 for f in listed))
    for f in listed:
        mark = "*" if f["own"] else " "
        if f.get("fetch_template"):
            print(f"{mark} {f['id'].ljust(width)} {f['label']}, {f['detail']} "
                  f"[needs {', '.join(f['missing'])}; run `scriptorium template {f['fetch_template']} --fetch`]")
            continue
        print(f"{mark} {f['id'].ljust(width)} {f['label'] + ', ' if f['journal'] else ''}{f['detail']}"
              + ("" if f["available"] or f.get("problem") else f"   [needs {', '.join(f['missing'])}]"))
    mine = cfg.get("journal")
    if any(f["own"] for f in listed):
        print(f"\n* the paper's journal (journal = \"{mine}\" in {kitconfig.CONFIG_NAME})")
    print("\n`scriptorium export --journal NAME --out DIR` builds the files a journal is sent.")
    return 0


def cmd_template(a) -> int:
    if a.fetch:
        if a.source or not a.name:
            raise SystemExit("error: use scriptorium template NAME --fetch")
        print("kept template in " + fetch_template(a.name)["folder"])
        return 0
    if a.source:
        kept = keep_template(a.name, a.source)
        print(f"kept {TEMPLATES[a.name]['name']} in {kept}")
        if "artwork" not in TEMPLATES[a.name]:
            return 0
        found = template_artwork(a.name)
        print("  its artwork will be used: " + (", ".join(sorted(found)) if found else "none was found in a "
                                                 "head_foot folder, so nothing changes"))
        return 0
    for name in [a.name] if a.name else TEMPLATES:
        if name not in TEMPLATES:
            raise SystemExit(f"error: no template {name!r}; there are: {', '.join(TEMPLATES)}")
        there = template_main(name)
        users = [key for key, prof in journals().items()
                 if any(KINDS[prof["format"]["kind"]].get(field) == name for field in ("artwork", "template"))]
        print(f"{name}: {TEMPLATES[name]['name']} (for: {', '.join(users)})")
        print(f"  used for {TEMPLATES[name]['used_for']}")
        print(f"  {'kept in ' + str(there.parent) if there else 'not on this computer'}")
        print("  It is the publisher's, and Scriptorium does not pass it on; it is yours to download:")
        print("  " + template_help(name).replace("\n", "\n  "))
    return 0


def cmd_render(a) -> int:
    res = render(a.format, a.out, layout=a.layout, tex=a.tex, keep=a.keep)
    print(f"{res['format']}: wrote {', '.join(res['files'])} to {shown(res['out'])}")
    for n in res["notes"]:
        print(f"  note: {n}")
    return 0


def cmd_export(a) -> int:
    res = export(a.journal, a.out, layout=a.layout, zip=not a.no_zip, keep=a.keep)
    print(f"{res['format']}: wrote {len(res['files'])} files to {shown(res['folder'])}"
          + (f"\n  and {shown(res['zip'])}" if res["zip"] else ""))
    for c in res["checks"]:
        print(f"  {'ok ' if c['ok'] else 'NO '} {c['what']}")
    for p in res["problems"]:
        print(f"  to fix: {p}")
    for n in res["notes"]:
        print(f"  note: {n}")
    print(f"  {MANIFEST} in the folder says what each file is")
    return 1 if res["problems"] else 0


def main(argv: list[str] | None = None, prog: str | None = None) -> int:
    ap = argparse.ArgumentParser(prog=prog, description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("formats", help="list the formats this paper can be rendered in")
    p.add_argument("--json", action="store_true")
    p.add_argument("--journals", action="store_true",
                   help="list the journals instead: key, name, short name and publisher")
    p.set_defaults(fn=cmd_formats)
    p = sub.add_parser("template", help="the publishers' templates whose artwork a format can use: where each "
                                        "comes from, and keeping a copy of one you downloaded")
    p.add_argument("name", nargs="?", help="a template: " + ", ".join(TEMPLATES))
    p.add_argument("source", nargs="?", help="the folder or .zip you downloaded, to keep a copy of")
    p.add_argument("--fetch", action="store_true", help="download and keep the publisher template")
    p.set_defaults(fn=cmd_template)
    p = sub.add_parser("render", help="render the paper in one format, outside its tracked files")
    p.add_argument("--format", required=True, help="an id from `scriptorium formats`, or a journal (jctc)")
    p.add_argument("--layout", choices=LAYOUTS, help="for a journal: journal (the default), submission, or template "
                                                     "(an ACS journal in ACS's plain-article template)")
    p.add_argument("--tex", action="store_true", help="the LaTeX and the files it reads, instead of the PDF")
    p.add_argument("--out", help="where to write (default: .scriptorium/formats/<format>/)")
    p.add_argument("--keep", action="store_true", help="keep the temporary copy it was rendered in")
    p.set_defaults(fn=cmd_render)
    p = sub.add_parser("export", help="build the bundle of files a journal is sent")
    p.add_argument("--journal", help="which journal (default: the paper's, when it is one of them)")
    p.add_argument("--out", required=True, help="the folder to write, outside the repository; <out>.zip is made too")
    p.add_argument("--layout", choices=LAYOUTS,
                   help="the layout to send (default: submission for an ACS journal, journal for an RSC one; "
                        "`scriptorium formats --json` marks it `sends`)")
    p.add_argument("--no-zip", action="store_true")
    p.add_argument("--keep", action="store_true", help="keep the temporary copy it was rendered in")
    p.set_defaults(fn=cmd_export)
    a = ap.parse_args(argv)
    return a.fn(a)

"""`scriptorium serve` with stand-ins for the journal formats, for the desktop app's tests:

    python tests/serve_fake_formats.py serve --paper FOLDER

It is the real server. Only what needs a journal's LaTeX class, or minutes, is replaced:

* the list of formats: the paper's own, a made-up journal in two layouts (the paper's
  journal), and another whose layouts this computer "cannot set";
* making a folder ready for a format: nothing is written, and Quarto is told to set the
  paper's ordinary PDF with a subtitle naming the format, so a test can see which one
  was rendered. The SI is marked as set in the paper's own format;
* building a bundle: a folder with a manifest and three small files, said to be
  checked; or what a bundle that does not compile comes to;
* the journals: listing them (one of the author's own is broken), achemso's list (four
  made-up entries), adding one in each of the five ways (nothing is downloaded: asked
  to fetch, it only writes down that it was), removing one, and choosing the paper's,
  where any journal but the one that ships has figure sizes that differ from the paper's.

The folder named by SCRIPTORIUM_FAKE_FORMATS holds what a test reads and writes:

    calls.json      every call in order: [{"what": "prepare", "format": ...}, ...]
    journals.json   the author's own journals and the paper's journal, as they stand
    control.json    {"export": "fails"}: the next bundle does not compile;
                    {"export": "problems"}: it is written, with something left to fix
"""

from __future__ import annotations

import functools
import json
import os
import sys
import threading
import zipfile
from pathlib import Path

from scriptorium import formats, server

HOLD = Path(os.environ["SCRIPTORIUM_FAKE_FORMATS"])
# The server answers slow methods on several threads at once, and every stand-in here reads and
# rewrites the same small files: one at a time.
ONE_AT_A_TIME = threading.RLock()


def in_turn(fn):
    @functools.wraps(fn)
    def run(*args, **kwargs):
        with ONE_AT_A_TIME:
            return fn(*args, **kwargs)
    return run


def record(what: str, **args) -> None:
    HOLD.mkdir(parents=True, exist_ok=True)
    log = HOLD / "calls.json"
    calls = json.loads(log.read_text()) if log.exists() else []
    log.write_text(json.dumps([*calls, {"what": what, **args}], indent=1))


def control() -> dict:
    path = HOLD / "control.json"
    return json.loads(path.read_text()) if path.exists() else {}


def journal(key: str, label: str, name: str, layout: str, says: str, **more) -> dict:
    return {"id": f"{key}-{layout}", "label": label, "detail": f"{layout} layout: {says}", "journal": key,
            "journal_name": name, "short_name": label, "publisher": "Society of Tests", "layout": layout,
            "kind": "test", "own": False, "family": False, "checked": True, "sends": layout == "submission",
            "available": True, "missing": [], **more}


FORMATS = [
    {"id": "preprint", "label": "Preprint", "detail": "the paper's own PDF format, from its _quarto.yml",
     "journal": None, "layout": None, "own": False, "family": False, "available": True, "missing": []},
    journal("other", "Other Lett.", "Other Letters", "journal", "two columns", available=False,
            missing=["otherclass.cls", "otherfont.sty"]),
    journal("other", "Other Lett.", "Other Letters", "submission", "one column", available=False,
            missing=["Other Letters is set with a class that is not on this computer yet."]),
    journal("jtest", "J. Tests", "Journal of Tests", "submission", "one column, double spaced", own=True),
    journal("jtest", "J. Tests", "Journal of Tests", "journal", "two columns, as printed", own=True),
]


@in_turn
def fake_formats(cfg: dict | None = None, check_tex: bool = True) -> list[dict]:
    record("list")
    return FORMATS


@in_turn
def fake_prepare(folder, format: str, cfg: dict | None = None, layout: str | None = None, manuscript: str | None = None) -> dict:
    record("prepare", folder=str(folder), format=format)
    fmt = next(f for f in fake_formats_now() if f["id"] == format)
    if not fmt["available"]:
        raise SystemExit(f"error: {fmt['label']} cannot be set here: {' '.join(fmt['missing'])}")
    documents = [{"path": "manuscript.qmd", "role": "manuscript", "own": False, "output": "_output/manuscript.pdf",
                  "args": ["--to", "pdf", "-M", f"subtitle:Set as {fmt['label']}, {fmt['layout']} layout"]},
                 {"path": "SI.qmd", "role": "si", "own": True, "output": "_output/SI.pdf", "args": ["--to", "pdf"]}]
    return {"format": format, "journal": fmt["journal"], "layout": fmt["layout"], "to": "pdf", "folder": str(folder),
            "documents": [] if format == "preprint" else documents, "written": [], "missing": [],
            "notes": ["A reference to a section reads “the Methods section”: this journal does not number sections."]}


@in_turn
def fake_export(journal: str | None, out, *, layout: str | None = None, cfg: dict | None = None, zip: bool = True,
                keep: bool = False, say=print) -> dict:
    record("export", journal=journal, out=str(out), layout=layout, zip=zip)
    how = control().get("export")
    say(f"rendering manuscript.qmd as {journal}, {layout or 'submission'} layout")
    if how == "fails":
        raise SystemExit("error: the bundle does not compile on its own, so nothing was written:\n"
                         "  manuscript.tex:42: Undefined control sequence \\figref\n"
                         "  manuscript.tex:57: Missing $ inserted")
    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)
    files = {"manuscript.tex": "\\documentclass{article}\\begin{document}A test.\\end{document}\n",
             "references.bib": "@article{smith2020, title={Adaptive selection}}\n", "manuscript.pdf": "%PDF-1.4 stand-in\n"}
    for name, text in files.items():
        (out / name).write_text(text)
    (out / "MANIFEST.txt").write_text(
        f"Scriptorium submission bundle: Journal of Tests (J. Tests)\n\nFiles\n"
        "  manuscript.tex   the manuscript: one LaTeX file\n  references.bib   the 1 entry the manuscript cites\n"
        "  manuscript.pdf   the PDF these files give (3 pages)\n  MANIFEST.txt     this file\n\n"
        "Checked\n  ok  manuscript.tex compiles on its own\n")
    say("compiling the bundle on its own")
    archive = None
    if zip:
        archive = out.with_suffix(".zip")
        with zipfile.ZipFile(archive, "w") as z:
            for name in [*files, "MANIFEST.txt"]:
                z.write(out / name, name)
    return {"journal": journal, "format": f"{journal}-{layout or 'submission'}", "folder": str(out),
            "zip": str(archive) if archive else None, "files": [*files, "MANIFEST.txt"],
            "checks": [{"ok": True, "what": "manuscript.tex compiles on its own"},
                       {"ok": how != "problems", "what": "every citation and cross-reference in the manuscript resolves"}],
            "problems": ["2 citations have no entry in references.bib: lee2021, kim2022"] if how == "problems" else [],
            "notes": ["The Supporting Information is set in the paper's own format: this journal has no layout for it."]}


# ---------------------------------------------------------------------------
# The journals themselves: listing them, adding one, removing one, choosing the paper's
# ---------------------------------------------------------------------------

ACS = [("orlef7", "Org. Lett."), ("cmatex", "Chem. Mater."), ("jctcce", "J. Chem. Theory Comput."), ("ancac3", "ACS Catal.")]
DIFFERENT_SIZES = {"single_column_cm": {"paper": 8.5, "journal": 8.25}, "dpi": {"paper": 300, "journal": 600}}


def kept() -> dict:
    """What the made-up computer holds: the author's own journals, and the paper's journal."""
    path = HOLD / "journals.json"
    if path.exists():
        return json.loads(path.read_text())
    return {"own": "jtest", "personal": [
        {"key": "broken", "name": "broken", "short_name": None, "publisher": None, "kind": None,
         "problem": "its definition has no [format] table, so it says nothing of how the journal is typeset"}]}


def keep(state: dict) -> None:
    HOLD.mkdir(parents=True, exist_ok=True)
    (HOLD / "journals.json").write_text(json.dumps(state, indent=1))


def row(key: str, name: str, short: str | None, publisher: str | None, kind: str | None, origin: str, own: str, **more) -> dict:
    base = {"key": key, "name": name, "short_name": short, "publisher": publisher, "kind": kind, "family": None,
            "typeset": {"achemso": "with ACS's achemso class", "rsc": "in the RSC's two-column layout",
                        "springer": "with Springer Nature’s LaTeX template", "quarto": "with a Quarto format you brought"}.get(kind),
            "origin": origin, "source": str(HOLD / "journals" / f"{key}.toml"), "own": key == own,
            "layouts": ["journal", "submission"] if kind else [], "sends": "submission" if kind else None,
            "available": bool(kind), "missing": [], "problem": None, "removable": origin == "personal",
            "figure": {"single_column_cm": 8.25, "dpi": 600}}
    return {**base, **(template_status() if kind == "springer" else {}), **more}


def template_status() -> dict:
    return {} if kept().get("template") else {"available": False, "missing": ["sn-jnl.cls", "sn-basic.bst"],
                                              "fetch_template": "sn-article"}


@in_turn
def template_fetch(p: dict) -> dict:
    record("journal.template.fetch", **p)
    if error := control().get("template_error"):
        raise SystemExit(error)
    keep({**kept(), "template": True})
    return {"name": p["name"], "folder": str(HOLD / "templates" / p["name"])}


def journal_rows() -> list[dict]:
    state = kept()
    rows = [row("jtest", "Journal of Tests", "J. Tests", "Society of Tests", "achemso", "shipped", state["own"]),
            row("other", "Other Letters", "Other Lett.", "Society of Tests", "achemso", "shipped", state["own"],
                available=False, missing=["otherclass.cls", "otherfont.sty"])]
    rows.append(row("jcheminf", "Journal of Cheminformatics", "J. Cheminform.", "BioMed Central", "springer",
                    "shipped", state["own"]))
    return rows + [row(j["key"], j["name"], j["short_name"], j["publisher"], j["kind"], "personal", state["own"],
                       problem=j.get("problem")) for j in state["personal"]]


@in_turn
def journal_list(_: dict) -> dict:
    record("journal.list")
    return {"journals": journal_rows(), "folder": str(HOLD / "journals"),
            "paper": {"journal": kept()["own"], "file": None, "problem": None}}


@in_turn
def journal_acs(_: dict) -> dict:
    record("journal.acs")
    here = {j["name"]: j["key"] for j in journal_rows()}
    return {"achemso": "3.14", "folder": str(HOLD / "journals"), "problem": None,
            "journals": [{"code": code, "name": name, "types": ["article"], "default_type": "article", "si": True,
                          "key": here.get(name) or ("jtest" if code == "jctcce" else None)} for code, name in ACS]}


@in_turn
def journal_add(p: dict) -> dict:
    record("journal.add", **p)
    state = kept()
    if p.get("acs"):
        name = dict(ACS)[p["acs"]]
        new = {"key": name.lower().replace(". ", "-").replace(".", "").replace(" ", "-"), "name": name,
               "short_name": name, "publisher": "American Chemical Society", "kind": "achemso"}
    elif p.get("rsc"):
        new = {"key": p["rsc"].lower().replace(" ", "-"), "name": p["rsc"], "short_name": p["rsc"],
               "publisher": "Royal Society of Chemistry", "kind": "rsc"}
    elif p.get("springer"):
        name = p["springer"]
        new = {"key": name.lower().replace(" ", "-"), "name": name, "short_name": None,
               "publisher": "Springer Nature", "kind": "springer"}
    elif p.get("file"):
        stem = Path(p["file"]).stem
        new = {"key": stem, "name": stem.replace("-", " ").title(), "short_name": None, "publisher": None, "kind": "achemso"}
    else:
        named = p["extension"]
        if not Path(named).expanduser().is_dir() and not p.get("fetch"):
            raise SystemExit(f"error: {named} is not a folder on this computer. Named as org/name it is downloaded "
                             "from GitHub with `quarto add`, which is done only when asked for (fetch)")
        stem = Path(named).name.split("@")[0]
        new = {"key": stem, "name": f"{stem.title()} (Quarto format)", "short_name": stem.title(), "publisher": None, "kind": "quarto"}
    if any(j["key"] == new["key"] for j in state["personal"]) and not p.get("replace"):
        raise SystemExit(f"error: there is already a journal {new['key']} of your own")
    state["personal"] = [j for j in state["personal"] if j["key"] != new["key"]] + [new]
    keep(state)
    added = next(j for j in journal_rows() if j["key"] == new["key"])
    return {"key": new["key"], "source": added["source"], "journal": added,
            "notes": ["Its figure sizes are its publisher's: check them against the journal's author guidelines."]}


@in_turn
def journal_remove(p: dict) -> dict:
    record("journal.remove", **p)
    state = kept()
    if not any(j["key"] == p["key"] for j in state["personal"]):
        raise SystemExit(f"error: {p['key']} is not one of your own journals")
    state["personal"] = [j for j in state["personal"] if j["key"] != p["key"]]
    keep(state)
    return {"key": p["key"], "removed": [str(HOLD / "journals" / f"{p['key']}.toml")], "notes": []}


@in_turn
def journal_use(p: dict) -> dict:
    record("journal.use", **p)
    state = kept()
    was, key = state["own"], p.get("journal")
    state["own"] = key
    keep(state)
    # the journal that ships has the paper's sizes; any other is drawn at different ones
    differ = {} if key == "jtest" else DIFFERENT_SIZES
    follow = p.get("figure_sizes") is True
    return {"journal": key, "was": was, "changed": key != was, "file": None, "is_journal": True,
            "figure": {"paper": {}, "journal": {}, "kept": {} if follow else differ,
                       "written": {k: {"from": v["paper"], "to": v["journal"]} for k, v in differ.items()} if follow else {}},
            "notes": []}


@in_turn
def fake_formats_now(cfg: dict | None = None, check_tex: bool = True) -> list[dict]:
    """The formats, with the author's own journals among them and the paper's journal marked."""
    record("list")
    state = kept()
    own = state["own"]
    listed = [{**f, "own": f["journal"] == own} if f["journal"] else f for f in FORMATS]
    listed += [journal("jcheminf", "J. Cheminform.", "Journal of Cheminformatics", layout, "one column",
                       kind="springer", **template_status()) for layout in ("journal", "submission")]
    for j in state["personal"]:
        if j["kind"]:
            listed += [journal(j["key"], j["short_name"] or j["name"], j["name"], layout, "one column", own=j["key"] == own,
                               kind=j["kind"], **(template_status() if j["kind"] == "springer" else {}))
                       for layout in ("journal", "submission")]
    return listed


formats.formats = fake_formats_now
formats.prepare = fake_prepare
formats.export = fake_export
for name, fn in (("journal.template.fetch", template_fetch), ("journal.list", journal_list), ("journal.acs", journal_acs), ("journal.add", journal_add),
                 ("journal.remove", journal_remove), ("journal.use", journal_use)):
    server.METHODS[name] = (fn, True)
    server.UNLOCKED.add(fn)

if __name__ == "__main__":
    args = sys.argv[1:]
    raise SystemExit(server.main(args[1:] if args[:1] == ["serve"] else args, prog="scriptorium serve"))

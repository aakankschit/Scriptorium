"""Journal formats: the journals that ship, the listing, what `prepare` writes, the
.bib made safe for BibTeX, and the bundle with Quarto and LaTeX stood in for.
test_formats_e2e.py renders and compiles for real."""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import tomllib
import zipfile
from pathlib import Path

import pytest
import yaml

from scriptorium import cli, config, doctor, formats, kit, respond, scaffold, server

import journal_standins
from conftest import git
from test_server import Client

BIB = """\
% Bibliography, exported from a reference manager.
% Cite as [@key]. Questions to someone@example.org.

@comment{jabref-meta: databaseType:bibtex;}

@string{jcim = "J. Chem. Inf. Model."}

@article{smith2020,
  author = {Smith, Ada and Jones, Bo},
  title = {A {Made-up} Title, with a comma},
  journal = jcim,
  year = {2020},
  file = {/Users/someone/Zotero/storage/ABCD/smith2020.pdf},
  abstract = {Has an @ sign, a comma, and {nested {braces}}.},
  note = "kept, with a quoted, comma"
}

@book(lee2019,
  author = {Lee, Cy},
  title = {In parentheses},
  year = 2019
)

@inproceedings{part2021,
  author = {Part, Dee},
  title = {A part of a whole},
  crossref = {whole2021}
}

@proceedings{whole2021,
  title = {The whole},
  year = {2021}
}

@article{unused2018,
  author = {Nobody, A.},
  title = {Never cited},
  year = {2018}
}
"""


@pytest.fixture(autouse=True)
def tex_is_there(monkeypatch, tmp_path):
    """The listing asks the installed LaTeX what it has, and looks in the author's settings
    folder for publishers' templates; these tests must not depend on either."""
    monkeypatch.setattr(formats, "tex_missing", lambda files: ())
    monkeypatch.setattr(formats, "achemso_dir", lambda: None)   # (test_journals.py has a made-up achemso)
    monkeypatch.setattr(formats, "_ACS", {})
    monkeypatch.setenv("SCRIPTORIUM_CONFIG_DIR", str(tmp_path / "settings"))


def set_journal(paper: Path, value: str) -> None:
    toml = paper / "scriptorium.toml"
    toml.write_text(f'journal = "{value}"\n' + toml.read_text())


def meta_of(path: Path) -> dict:
    return yaml.safe_load(path.read_text(encoding="utf-8"))


# ---------------------------------------------------------------------------
# Journals
# ---------------------------------------------------------------------------

def test_a_journal_builds_on_its_publishers_profile():
    acs = config.profile("acs")
    jctc, jcim = config.profile("jctc"), config.profile("jcim")
    for journal in (jctc, jcim):
        assert journal["figure"] == acs["figure"] and journal["graphical_abstract"] == acs["graphical_abstract"]
        assert journal["csl"] == acs["csl"] and journal["publisher"] == "American Chemical Society"
        assert "extends" not in journal and journal["format"]["kind"] == "achemso"
    assert jctc["format"]["code"] == "jctcce" and jctc["format"]["number_sections"] is True
    assert jcim["format"]["code"] == "jcisd8" and jcim["format"]["number_sections"] is False
    assert jctc["short_name"] == "J. Chem. Theory Comput." and jcim["name"].endswith("Information and Modeling")
    assert config.profile("acs") == acs, "a publisher's profile is still one"
    assert config.profile(None) == {}


def test_a_journal_of_the_authors_own(tmp_path):
    (tmp_path / "base.toml").write_text('name = "Base"\nfigure.dpi = 300\nfigure.single_column_cm = 8.0\n')
    (tmp_path / "mine.toml").write_text('extends = "base.toml"\nname = "Mine"\nfigure.dpi = 900\n'
                                        '[format]\nkind = "achemso"\ncode = "ancac3"\n')
    mine = config.profile("mine.toml", tmp_path)
    assert mine["name"] == "Mine" and mine["figure"] == {"dpi": 900, "single_column_cm": 8.0}
    (tmp_path / "nano.toml").write_text('extends = "acs"\nshort_name = "ACS Nano"\n[format]\nkind = "achemso"\n'
                                        'code = "ancac3"\n')
    assert config.profile(str(tmp_path / "nano.toml"))["figure"] == config.profile("acs")["figure"]
    with pytest.raises(SystemExit, match="no journal profile"):
        config.profile("nosuch")
    (tmp_path / "a.toml").write_text('extends = "b.toml"\n')
    (tmp_path / "b.toml").write_text('extends = "a.toml"\n')
    with pytest.raises(SystemExit, match="circle"):
        config.profile("a.toml", tmp_path)
    (tmp_path / "sub").mkdir()
    (tmp_path / "sub" / "c.toml").write_text('extends = "../sub/c.toml"\n')
    with pytest.raises(SystemExit, match="circle"):
        config.profile("sub/c.toml", tmp_path)   # (the same file, by another path)
    (tmp_path / "number.toml").write_text("extends = 1\n")
    with pytest.raises(SystemExit, match=r"`extends` in .*number.toml names what it builds on .* not 1"):
        config.profile("number.toml", tmp_path)
    (tmp_path / "broken.toml").write_text('extends = "acs\n')
    (tmp_path / "on-broken.toml").write_text('extends = "broken.toml"\n')
    for name in ("broken.toml", "on-broken.toml"):
        with pytest.raises(SystemExit, match=r"broken.toml is not valid TOML \("):
            config.profile(name, tmp_path)
    with pytest.raises(SystemExit, match="in quotes; not 3"):
        config.profile(3)


def test_every_shipped_journal_can_be_typeset(tmp_path):
    known = formats.journals()
    assert list(known) == ["dd", "jcheminf", "jcim", "jctc"]
    for key, prof in known.items():
        kind = formats.KINDS[prof["format"]["kind"]]
        assert prof["family"] in ("acs", "rsc", "bmc") and prof["name"] and prof["short_name"] and prof["publisher"], key
        assert set(kind["layouts"]) <= set(formats.LAYOUTS) and kind["sends"] in kind["layouts"]
        ext = tmp_path / key
        formats.put_extension(prof["format"]["kind"], ext)
        spec = yaml.safe_load((ext / "_extension.yml").read_text())["contributes"]["formats"]
        assert {"pdf", "latex"} <= set(spec), "a PDF, and the LaTeX alone for a bundle"
        common = spec["common"]
        named = [*common["template-partials"], *common["include-in-header"], *(f["path"] for f in common["filters"])]
        assert all((ext / n).is_file() for n in named), "the extension names only files it has"
        assert common["latex-auto-install"] is False, "nothing is installed into the author's LaTeX"


# ---------------------------------------------------------------------------
# The listing
# ---------------------------------------------------------------------------

def test_the_listing_marks_the_papers_journal(paper, monkeypatch):
    listed = formats.formats()
    assert [f["id"] for f in listed] == ["preprint", "dd-journal", "dd-submission", "jcheminf-journal", "jcheminf-submission",
                                         "jcim-journal", "jcim-submission",
                                         "jcim-template", "jctc-journal", "jctc-submission", "jctc-template"]
    assert not any(f["own"] or f["family"] for f in listed)
    assert all(f["available"] for f in listed if f["journal"] != "jcheminf")
    assert [f["id"] for f in listed if f.get("sends")] == ["dd-journal", "jcheminf-submission", "jcim-submission", "jctc-submission"]
    jctc = next(f for f in listed if f["id"] == "jctc-journal")
    assert jctc["label"] == "J. Chem. Theory Comput." and "two columns" in jctc["detail"]
    assert jctc["journal_name"] == "Journal of Chemical Theory and Computation"
    # `checked` says a journal's own part of the author guidelines was read: ACS's page had none for JCTC
    assert {f["journal"]: f["checked"] for f in listed if f["journal"]} == {"dd": True, "jcheminf": True, "jcim": True, "jctc": False}

    set_journal(paper, "acs")
    listed = formats.formats()
    assert [f["journal"] for f in listed if f["family"]] == ["jcim"] * 3 + ["jctc"] * 3
    assert not any(f["own"] for f in listed)

    monkeypatch.setattr(formats, "tex_missing", lambda files: ("achemso.cls",))
    lacking = formats.formats()
    assert lacking[0]["available"], "the preprint needs no journal class"
    assert all(not f["available"] and f["missing"] == ["achemso.cls"] for f in lacking if f.get("kind") == "achemso")


def test_the_authors_own_journal_is_listed_and_marked(paper):
    (paper / "nano.toml").write_text('extends = "acs"\nname = "ACS Nano"\nshort_name = "ACS Nano"\n'
                                     '[format]\nkind = "achemso"\ncode = "ancac3"\n')
    set_journal(paper, "nano.toml")
    listed = formats.formats()
    mine = [f for f in listed if f["own"]]
    assert [f["id"] for f in mine] == ["nano-journal", "nano-submission", "nano-template"]
    assert mine[0]["label"] == "ACS Nano"
    assert not any(f["family"] for f in listed)


def test_a_format_is_found_by_id_or_by_journal(paper):
    cfg = config.load()
    assert formats.find(cfg, "jctc")["id"] == "jctc-journal"
    assert formats.find(cfg, "jctc", "submission")["id"] == "jctc-submission"
    assert formats.find(cfg, "jcim-submission")["id"] == "jcim-submission"
    assert formats.find(cfg, "jcim-journal", "submission")["id"] == "jcim-submission"
    assert formats.find(cfg, "jctc", "template")["id"] == "jctc-template"
    assert formats.find(cfg, "dd")["id"] == "dd-journal" and formats.find(cfg, "dd-submission")["layout"] == "submission"
    assert formats.find(cfg, "preprint")["id"] == "preprint"
    with pytest.raises(SystemExit, match="dd has no template layout; it has: journal, submission"):
        formats.find(cfg, "dd", "template")
    with pytest.raises(SystemExit, match="no format 'nature'.*jctc-journal"):
        formats.find(cfg, "nature")
    with pytest.raises(SystemExit, match="no layout"):
        formats.find(cfg, "jctc", "poster")


# ---------------------------------------------------------------------------
# prepare
# ---------------------------------------------------------------------------

def with_bibliography(paper: Path) -> None:
    (paper / "references.bib").write_text(BIB)
    (paper / "_quarto.yml").write_text((paper / "_quarto.yml").read_text() + "bibliography: references.bib\n")
    git(paper, "add", "-A")
    git(paper, "commit", "-qm", "references")


def test_prepare_puts_the_extension_and_its_settings_in_the_folder(paper):
    with_bibliography(paper)
    res = formats.prepare(paper, "jctc")
    ext = paper / "_extensions" / "scriptorium" / "scriptorium-acs"
    assert (ext / "_extension.yml").is_file() and (ext / "partials" / "title.tex").is_file()
    assert res["format"] == "jctc-journal" and res["to"] == "scriptorium-acs-pdf" and res["journal"] == "jctc"
    assert res["written"] == ["_extensions/scriptorium/scriptorium-acs"]

    main, si = res["documents"]
    made = "_extensions/scriptorium/scriptorium-acs/prepared"
    assert (main["path"], main["role"], si["path"], si["role"]) == ("manuscript.qmd", "manuscript", "SI.qmd", "si")
    assert main["args"] == ["--to", "scriptorium-acs-pdf", "--metadata-file", f"{made}/jctc-journal.yml"]
    assert main["tex_args"] == ["--to", "scriptorium-acs-latex", "--metadata-file", f"{made}/jctc-journal.yml"]
    assert si["args"][-1] == f"{made}/jctc-journal-si.yml"
    assert main["output"] == "_output/manuscript.pdf" and si["tex_output"] == "_output/SI.tex"

    meta = meta_of(paper / main["args"][-1])
    assert meta["scriptorium-acs"] == {"journal": "jctcce", "manuscript": "article", "layout": "twocolumn"}
    assert meta["scriptorium"] == {"two-column": True, "plain-cite": "cite", "column-cm": 8.46,
                                   "bibliography": [f"{made}/references"]}
    assert meta["number-sections"] is True and not main["own"] and not si["own"]
    beside = meta_of(paper / si["args"][-1])
    assert beside["scriptorium-acs"] == {"journal": "jctcce", "manuscript": "suppinfo", "layout": "traditional",
                                         "single-spaced": True}, "the SI is never in two columns"
    assert beside["scriptorium"] == {"two-column": False, "si": True, "document-role": "si", "plain-cite": "cite",
                                     "column-cm": 8.46, "bibliography": [f"{made}/references"]}
    assert (ext / "early.lua").is_file() and (ext / "late.lua").is_file() and (ext / "glyphs.tex").is_file()

    safe = (paper / made / "references.bib").read_text()
    assert "[@key]" not in safe and "someone@example.org" not in safe and "@comment" not in safe
    assert [p["kind"] for p in formats.bib_pieces(safe)] == ["string"] + ["entry"] * 5
    assert "/Users/someone" in safe, "every entry, untouched, for the render"

    assert git(paper, "status", "--porcelain") == "", "what prepare writes ignores itself"
    assert any("corresponding author" in n for n in res["notes"])
    assert any("graphical-abstract" in n for n in res["notes"])


def test_prepare_for_the_submission_layout_and_an_unnumbered_journal(paper):
    (paper / "sections" / "_intro.qmd").write_text("# Introduction {#sec-intro}\n\nSee @sec-methods and "
                                                   "[@sec-intro; @Sec-methods], not user@sec-ond.org.\n")
    res = formats.prepare(paper, "jcim", layout="submission")
    meta = meta_of(paper / res["documents"][0]["args"][-1])
    assert res["format"] == "jcim-submission" and res["documents"][0]["args"][-1].endswith("jcim-submission.yml")
    assert meta["scriptorium-acs"]["layout"] == "traditional" and meta["scriptorium-acs"]["journal"] == "jcisd8"
    assert meta["number-sections"] is False and "bibliography" not in meta["scriptorium"]
    assert meta["scriptorium"]["two-column"] is False
    assert "single-spaced" not in meta_of(paper / res["documents"][1]["args"][-1])["scriptorium-acs"]
    assert any("3 references to a section" in n and "J. Chem. Inf. Model." in n for n in res["notes"])
    with pytest.raises(SystemExit, match="takes: article"):
        formats.prepare(paper, "jcim", manuscript="letter")


def test_prepare_carries_the_papers_own_glyphs(paper):
    (paper / "tex").mkdir()
    (paper / "tex" / "preprint.tex").write_text(
        "\\usepackage{newunicodechar}\n\\newunicodechar{α}{\\ensuremath{\\alpha}}\n"
        "  \\newunicodechar{℃}{\\textcelsius}  % added by the author\n\\setmainfont{TeX Gyre Termes}\n",
        encoding="utf-8")
    (paper / "_quarto.yml").write_text((paper / "_quarto.yml").read_text()
                                       + "format:\n  pdf:\n    include-in-header:\n      - tex/preprint.tex\n")
    res = formats.prepare(paper, "jctc")
    header = meta_of(paper / res["documents"][0]["args"][-1])["include-in-header"]
    assert header == [{"text": "\\newunicodechar{α}{\\ensuremath{\\alpha}}\n"
                               "\\newunicodechar{℃}{\\textcelsius}  % added by the author\n"}]


def filtered_headings(source: str, numbered: bool = False) -> list:
    pandoc = respond.pandoc_cmd()
    if not pandoc:
        pytest.skip("needs Quarto or pandoc")
    args = ["--number-sections"] if numbered else []
    result = subprocess.run([*pandoc, *args, "--lua-filter", str(formats.SHARED / "early.lua"), "-t", "json"],
                            input=source, text=True, capture_output=True, check=True)
    return [block["c"] for block in json.loads(result.stdout)["blocks"]]


def test_journal_heading_prefixes():
    source = """\
# 1 *Introduction* {#sec-intro}
## 1.1 Sampling
## 1.2. Analysis
### 2.3.4 Results
# 8. Methods
# 2026 update
## 3D structures
## 3 materials
# 1.1 mismatch
### 1..2 malformed
## 1.2no-space
## 1.2
"""
    headings = filtered_headings(source)
    assert headings[0] == [1, ["sec-intro", [], []], [{"t": "Emph", "c": [{"t": "Str", "c": "Introduction"}]}]]
    assert ["".join(word.get("c", " ") for word in words) for _, _, words in headings[1:]] == [
        "Sampling", "Analysis", "Results", "Methods", "2026 update", "3D structures", "3 materials",
        "1.1 mismatch", "1..2 malformed", "1.2no-space", "1.2",
    ]


def test_prepare_for_the_preprint_writes_nothing(paper):
    res = formats.prepare(paper, "preprint")
    assert res["written"] == [] and not (paper / "_extensions").exists()
    assert [d["args"] for d in res["documents"]] == [["--to", "pdf"], ["--to", "pdf"]]
    assert all(d["own"] for d in res["documents"])
    assert res["documents"][0]["output"] == "_output/manuscript.pdf"


@pytest.mark.parametrize(("role", "numbered"), [("si", True), ("si", False), ("manuscript", True)])
def test_s_labels_are_only_removed_from_automatically_numbered_si(role, numbered):
    headings = ["# S1 Methods", "## S1.1 SMILES strings", "## S1.2. S-adenosyl compounds", "# S2. Results",
                "# S3. Appendix {.unnumbered}", "# S2.3 Wrong level", "## S1.3no-space", "# SMILES strings"]
    source = f"---\nscriptorium:\n  document-role: {role}\n---\n" + "\n".join(headings)
    titles = ["".join(word.get("c", " ") for word in words) for _, _, words in filtered_headings(source, numbered)]
    expected = [line.split(" ", 1)[1].removesuffix(" {.unnumbered}") for line in headings]
    if role == "si" and numbered:
        expected[:4] = ["Methods", "SMILES strings", "S-adenosyl compounds", "Results"]
    assert titles == expected


def test_preprint_warns_only_for_a_numbered_document_with_typed_numbers(paper):
    q = paper / "_quarto.yml"
    q.write_text("number-sections: true\nformat:\n  pdf:\n    number-sections: false\n")
    intro = paper / "sections" / "_intro.qmd"
    intro.write_text("## 1.1 Manual prefix\n")
    assert formats.prepare(paper, "preprint")["notes"] == []

    q.write_text("number-sections: false\nformat:\n  pdf:\n    number-sections: true\n")
    prepared = formats.prepare(paper, "preprint")
    note, = prepared["notes"]
    assert "1.1 Manual prefix" in note and "Remove the typed section numbers" in note and "number-sections: false" in note
    assert [doc["notes"] for doc in prepared["documents"]] == [[note], []]
    report = doctor.run_checks(config.load(paper), doctor.Report(quiet=True), python=False)
    assert {"group": "paper", "level": "note", "text": note} in report.items

    root = paper / "manuscript.qmd"
    root.write_text(root.read_text().replace("title: T", "number-sections: false"))
    assert formats.prepare(paper, "preprint")["notes"] == []
    root.write_text("{{< include sections/_intro.qmd >}}\n")
    intro.write_text("# 2026 update\n## 3D structures\n# 1.1 Wrong depth\n## 1.2 Aside {.unnumbered}\n"
                     "```python\n## 1.3 A Python comment\n```\n<!--\n## 1.4 Hidden\n-->\n")
    assert formats.prepare(paper, "preprint")["notes"] == []


def test_preprint_warns_about_s_labels_only_in_the_configured_si(paper):
    (paper / "_quarto.yml").write_text("number-sections: true\n")
    (paper / "scriptorium.toml").write_text('root = "manuscript.qmd"\nsi = "appendix.qmd"\n')
    for name in ("manuscript.qmd", "appendix.qmd"):
        (paper / name).write_text("# SMILES strings\n## S-adenosyl compounds\n## S1.2. Reagents\n")
    prepared = formats.prepare(paper, "preprint")
    note, = prepared["notes"]
    assert "S1.2. Reagents" in note and "appendix.qmd" in note
    assert [doc["notes"] for doc in prepared["documents"]] == [[], [note]]
    (paper / "appendix.qmd").write_text("# SMILES strings\n## S-adenosyl compounds\n")
    assert formats.prepare(paper, "preprint")["notes"] == []


def test_prepare_never_writes_through_a_link_into_the_paper(paper, tmp_path):
    """The desktop app's copy of a paper links to the paper's own folders."""
    theirs = paper / "_extensions" / "quarto-journals" / "acs"
    theirs.mkdir(parents=True)
    (theirs / "_extension.yml").write_text("title: theirs\n")
    copy = tmp_path / "copy"
    copy.mkdir()
    for entry in paper.iterdir():
        if entry.name in ("manuscript.qmd", "SI.qmd", "_quarto.yml"):
            (copy / entry.name).write_bytes(entry.read_bytes())
        elif not entry.name.startswith("."):
            formats.link_entry(entry, copy / entry.name)

    for _ in range(2):   # and again, as before every render
        res = formats.prepare(copy, "jctc")
    assert (copy / "_extensions" / "scriptorium" / "scriptorium-acs" / "_extension.yml").is_file()
    assert not formats.is_link_or_junction(copy / "_extensions")
    assert (copy / "_extensions" / "quarto-journals" / "acs" / "_extension.yml").read_text() == "title: theirs\n"
    assert sorted(p.name for p in (paper / "_extensions").iterdir()) == ["quarto-journals"]
    assert (copy / res["documents"][0]["args"][-1]).is_file()


def test_prepare_refuses_what_it_does_not_know(paper, tmp_path):
    with pytest.raises(SystemExit, match="no format"):
        formats.prepare(paper, "angewandte")
    with pytest.raises(SystemExit, match="not a folder"):
        formats.prepare(tmp_path / "nowhere", "jctc")


# ---------------------------------------------------------------------------
# The .bib, made safe for BibTeX
# ---------------------------------------------------------------------------

def test_a_bib_is_read_as_bibtex_reads_it():
    pieces = formats.bib_pieces(BIB)
    assert [(p["kind"], p["key"]) for p in pieces] == [
        ("text", None), ("comment", None), ("string", None), ("entry", "smith2020"), ("entry", "lee2019"),
        ("entry", "part2021"), ("entry", "whole2021"), ("entry", "unused2018")]
    assert "[@key]" in pieces[0]["text"] and "someone@example.org" in pieces[0]["text"]
    smith = pieces[3]["text"]
    assert smith.startswith("@article{smith2020,") and smith.endswith('comma"\n}') and "nested {braces}" in smith
    assert pieces[4]["text"].endswith("year = 2019\n)") and all(p["closed"] for p in pieces)

    cut = formats.bib_pieces("@article{open2020,\n  title = {Never closed\n\n@article{next, title={x}}\n")
    assert [(p["key"], p["closed"]) for p in cut] == [("open2020", False)]


@pytest.mark.parametrize(("value", "expected"), [
    ('{Chemistry & {Cell_Biology}: PR #6, 95% ^}', r'{Chemistry \& {Cell\_Biology}: PR \#6, 95\% \textasciicircum{}}'),
    ('"A ) brace-free title & {nested {quotes}}"', r'"A ) brace-free title \& {nested {quotes}}"'),
    ('jan # "~1 & 2" # {_%}', r'jan # "~1 \& 2" # {\_\%}'),
    (r'{\#\&\%\_ \^o \$5 & ~}', r'{\#\&\%\_ \^o \$5 \& ~}'),
    (r'{$x_i^2$ $$a&b$$ \(x_1\) \[y^2\] \ensuremath{{x_y}^2} &}',
     r'{$x_i^2$ $$a&b$$ \(x_1\) \[y^2\] \ensuremath{{x_y}^2} \&}'),
    (r'"\href{https://a/b_c%20#d}{label & {value_1}}"', r'"\href{https://a/b_c%20#d}{label \& {value\_1}}"'),
    (r'{\verb|x&%#_|, \verb*+a_b+ &}', r'{\verb|x&%#_|, \verb*+a_b+ \&}'),
    (r'{See (https://example.org/a_b%20c#d).}', r'{See (\url{https://example.org/a_b%20c#d}).}'),
])
def test_bibtex_escapes_only_prose_in_delimited_values(value, expected):
    safe, report = formats.clean_bib('@misc(key, NoTe = ' + value + ')\n')
    assert safe == '@misc(key, NoTe = ' + expected + ')\n'
    assert report["escaped"] == {"key": ["note"]}
    assert formats.clean_bib(safe)[0] == safe


@pytest.mark.parametrize("command", ["url", "href", "path", "nolinkurl", "doi", "cite", "ref", "label"])
def test_bibtex_preserves_literal_command_arguments(command):
    entry = '@book{key, title = {\\' + command + '{path_#%&}{B & C}}}\n'
    assert formats.clean_bib(entry)[0] == entry.replace("B & C", r"B \& C")


def test_bibtex_preserves_literal_fields_and_nonentry_directives():
    text = ('@string{m = "A&B"}\n\n@preamble{"#1_%"}\n\n'
            '@misc( key,\n' + ',\n'.join('  ' + name + ' = "a_#&%b"'
                                        for name in ("UrL", "doi", "eprint", "file", "crossref")) +
            ',\n month = jan # "~1", title = {{Kept}  as written},\n)\n')
    safe, report = formats.clean_bib(text)
    assert safe == text and report["escaped"] == {}


def test_prepare_warns_when_the_style_prints_an_entry_note(paper):
    with_bibliography(paper)
    bib = paper / "references.bib"
    original = bib.read_text() + """
@misc{dataset, note = {file_1}}
@unpublished{draft, note = {private}}
@unpublished{final, note = {private}, doi = {10.123/a_b}}
"""
    bib.write_text(original)
    acs = formats.prepare(paper, "jcim")["notes"]
    rsc = formats.prepare(paper, "dd")["notes"]
    assert any("smith2020, dataset, draft, final if cited" in n for n in acs)
    assert any("dataset, draft if cited" in n for n in rsc)
    assert not any("smith2020" in n or "final" in n for n in rsc)
    assert bib.read_text() == original


def test_cleaning_keeps_entries_and_drops_what_trips_bibtex():
    text, report = formats.clean_bib(BIB)
    assert report["entries"] == 5 == report["kept"] and report["loose"] == 1 and report["comments"] == 1
    assert text.startswith('@string{jcim = "J. Chem. Inf. Model."}\n\n@article{smith2020,')
    assert "[@key]" not in text and "jabref" not in text
    assert "file = {/Users/someone" in text, "fields are left alone unless asked"
    assert formats.clean_bib(text)[0] == text, "cleaning a clean file changes nothing"


def test_the_bundles_bib_holds_what_is_cited_and_nothing_private():
    text, report = formats.clean_bib(BIB, cited={"SMITH2020", "part2021", "ghost1999"}, private=True)
    assert report["keys"] == ["smith2020", "part2021", "whole2021"], "and the entry a cited one inherits from"
    assert report["fields"] == {"file": 1, "abstract": 1}
    assert "/Users/someone" not in text and "abstract" not in text and "unused2018" not in text
    assert 'note = "kept, with a quoted, comma"' in text and "title = {A {Made-up} Title, with a comma}" in text
    assert "@string{jcim" in text
    everything, report = formats.clean_bib(BIB, cited={"*"}, private=True)
    assert report["kept"] == 5 and "unused2018" in everything

    lee = next(p["text"] for p in formats.bib_pieces(BIB) if p["key"] == "lee2019")
    assert formats.without_private_fields(lee) == (lee, []), "an entry with nothing private is not rewritten"
    bdsk = "@article{k,\n  title = {T},\n  bdsk-file-1 = {abc},\n  Owner = {me},\n}"
    assert formats.without_private_fields(bdsk) == ("@article{k,\n  title = {T}\n}", ["bdsk-file-1", "owner"])


# ---------------------------------------------------------------------------
# One LaTeX file and what it reads
# ---------------------------------------------------------------------------

TEX = r"""\documentclass[journal=jctcce]{achemso}
% \includegraphics{figures/not-this-one.pdf} and \cite{commented}
\begin{document}
\begin{tocentry}
\includegraphics[width=\linewidth]{figures/toc}
\end{tocentry}
Known \cite{smith2020,lee2019}, and \citet{part2021}, and \citep[p.~3]{ghost1999}.
\begin{figure}
\pandocbounded{\includegraphics[keepaspectratio]{figures/fig-a.pdf}}
\caption{One.}
\end{figure}
\begin{figure*}[tp]
\includegraphics{\detokenize{figures/static/fig a.png}}
\includegraphics{other/fig-a.pdf}
\caption{Two.}
\end{figure*}
\includegraphics{figures/fig-a.pdf}
\bibliography{bib/references}
\end{document}
"""


def tex_folder(tmp_path: Path) -> Path:
    doc = tmp_path / "doc"
    for name in ("figures/toc.pdf", "figures/fig-a.pdf", "figures/fig-a.tiff", "figures/static/fig a.png",
                 "other/fig-a.pdf"):
        (doc / name).parent.mkdir(parents=True, exist_ok=True)
        (doc / name).write_text(name)
    (doc / "bib").mkdir()
    (doc / "bib" / "references.bib").write_text(BIB)
    (doc / "manuscript.tex").write_text(TEX)
    return doc


def test_collect_puts_the_latex_and_what_it_reads_side_by_side(tmp_path):
    doc, dest = tex_folder(tmp_path), tmp_path / "out"
    got = formats.collect(doc / "manuscript.tex", doc, dest, submission_format="tiff")
    assert sorted(p.relative_to(dest).as_posix() for p in dest.rglob("*") if p.is_file()) == [
        "fig a.png", "fig-a.pdf", "figures-tiff/fig-a.tiff", "manuscript.tex", "other-fig-a.pdf", "references.bib",
        "toc.pdf"]
    assert [(f["name"], f["label"], f["also"]) for f in got["figures"]] == [
        ("toc.pdf", "the graphic for the table of contents", None),
        ("fig-a.pdf", "Figure 1", "figures-tiff/fig-a.tiff"),
        ("fig a.png", "Figure 2", None),
        ("other-fig-a.pdf", "Figure 2", None)]
    assert (dest / "other-fig-a.pdf").read_text() == "other/fig-a.pdf", "two files of one name stay two"

    tex = (dest / "manuscript.tex").read_text()
    assert r"\includegraphics[width=\linewidth]{toc.pdf}" in tex
    assert r"\pandocbounded{\includegraphics[keepaspectratio]{fig-a.pdf}}" in tex
    assert r"\includegraphics{\detokenize{fig a.png}}" in tex and r"\includegraphics{other-fig-a.pdf}" in tex
    assert r"\bibliography{references}" in tex and "figures/" not in tex.split("\n", 2)[2]
    assert r"% \includegraphics{figures/not-this-one.pdf}" in tex, "a comment is not read"

    assert got["cited"] == ["ghost1999", "lee2019", "part2021", "smith2020"] and got["missing_keys"] == ["ghost1999"]
    report = got["bibs"][0]["report"]
    assert report["keys"] == ["smith2020", "lee2019", "part2021", "whole2021"]
    assert "/Users/someone" not in (dest / "references.bib").read_text()


def test_collect_stops_at_a_file_that_is_not_there(tmp_path):
    doc = tex_folder(tmp_path)
    (doc / "figures" / "fig-a.pdf").unlink()
    with pytest.raises(SystemExit, match="includes figures/fig-a.pdf"):
        formats.collect(doc / "manuscript.tex", doc, tmp_path / "out")
    (doc / "figures" / "fig-a.pdf").write_text("x")
    (doc / "bib" / "references.bib").unlink()
    with pytest.raises(SystemExit, match="references from bib/references.bib"):
        formats.collect(doc / "manuscript.tex", doc, tmp_path / "out2")


def test_the_lines_of_a_log_that_say_what_went_wrong():
    log = ("(./manuscript.tex\nLaTeX2e <2025-11-01>\n"
           "./manuscript.tex:479: LaTeX Error: Unicode character ∮ (U+222E)\n"
           "               not set up for use with LaTeX.\n\n"
           "See the LaTeX manual or LaTeX Companion for explanation.\nType  H <return>  for immediate help.\n ...\n\n"
           "l.479 A contour integral ∮\n                          typed in prose.\n"
           "! Undefined control sequence.\nl.480 \\kcalmol\n")
    assert formats.log_errors(log) == [
        "./manuscript.tex:479: LaTeX Error: Unicode character ∮ (U+222E)",
        "               not set up for use with LaTeX.", "l.479 A contour integral ∮",
        "! Undefined control sequence.", "l.480 \\kcalmol"]
    assert formats.log_errors("This is pdfTeX\nOutput written on manuscript.pdf (7 pages).\n") == []


# ---------------------------------------------------------------------------
# The copy of the paper a format is rendered in
# ---------------------------------------------------------------------------

def test_the_working_copy_links_to_the_paper_and_copies_what_a_render_writes(paper):
    (paper / "figures" / "static").mkdir(parents=True)
    (paper / "figures" / "fig-a.pdf").write_text("figure")
    (paper / "data").mkdir()
    (paper / "data" / "table.csv").write_text("x\n1\n")
    for junk in ("manuscript.tex", "_output/manuscript.pdf", ".jupyter_cache/x", "manuscript_files/y"):
        (paper / junk).parent.mkdir(parents=True, exist_ok=True)
        (paper / junk).write_text("old")
    before = sorted(p.relative_to(paper).as_posix() for p in paper.rglob("*") if ".git/" not in p.as_posix())
    with formats.workspace(config.load()) as shadow:
        assert shadow.name == paper.name and not any(part.startswith(".") for part in shadow.parts[1:])
        assert not (shadow / "manuscript.qmd").is_symlink() and not (shadow / "_quarto.yml").is_symlink()
        if os.name != "nt":
            assert (shadow / "sections").is_symlink() and (shadow / "data").is_symlink()
        assert (shadow / "sections" / "_intro.qmd").read_bytes() == (paper / "sections" / "_intro.qmd").read_bytes()
        assert (shadow / "data" / "table.csv").read_text() == "x\n1\n"
        assert not formats.is_link_or_junction(shadow / "figures"), "a figure cell writes there"
        (shadow / "figures" / "fig-a.pdf").write_text("drawn again")
        assert sorted(p.name for p in shadow.iterdir() if p.name.startswith((".", "_output", "manuscript."))) == [
            "manuscript.qmd"], "no dot-files, no earlier outputs"
        kept = shadow
    assert not kept.exists()
    assert (paper / "figures" / "fig-a.pdf").read_text() == "figure"
    assert before == sorted(p.relative_to(paper).as_posix() for p in paper.rglob("*") if ".git/" not in p.as_posix())


# ---------------------------------------------------------------------------
# The bundle, with Quarto and LaTeX stood in for
# ---------------------------------------------------------------------------

@pytest.fixture
def stand_ins(paper, monkeypatch):
    """A paper with a figure and references; a Quarto that writes the LaTeX a journal
    format would; and a LaTeX that records which files it was given. `runs` is what
    each was asked to do."""
    with_bibliography(paper)
    (paper / "figures").mkdir()
    for name in ("fig-a.pdf", "fig-a.tiff", "toc.pdf", "fig-s1.pdf"):
        (paper / "figures" / name).write_bytes(b"%PDF " + name.encode())
    (paper / "manuscript.qmd").write_text("---\ntitle: A made-up paper\ngraphical-abstract: figures/toc\n---\n\n"
                                          "{{< include sections/_intro.qmd >}}\n")
    git(paper, "add", "-A")
    git(paper, "commit", "-qm", "figures")
    runs: dict = {"quarto": [], "latex": [], "fail": None, "undefined": []}

    def run_quarto(folder, doc, args, python):
        meta = yaml.safe_load((Path(folder) / args[args.index("--metadata-file") + 1]).read_text())
        acs = {**meta["scriptorium-acs"], "bibliography": meta["scriptorium"]["bibliography"]}
        runs["quarto"].append({"doc": doc, "args": list(args), "acs": acs, "folder": Path(folder)})
        si = acs.get("manuscript") == "suppinfo" or acs.get("si")
        body = ("\\begin{figure}\\includegraphics{figures/fig-s1.pdf}\\caption{S}\\end{figure}\n\\cite{lee2019}\n"
                if si else
                "\\begin{tocentry}\\includegraphics{figures/toc.pdf}\\end{tocentry}\n"
                "\\begin{figure}\\includegraphics{figures/fig-a.pdf}\\caption{A}\\end{figure}\n\\cite{smith2020}\n")
        klass = ("\\documentclass[letterpaper]{article}\n\\usepackage[biblabel=brackets]{achemso}" if acs.get("article")
                 else f"\\documentclass[journal={acs['journal']},manuscript={acs['manuscript']},"
                      f"layout={acs['layout']}]{{achemso}}")
        tex = f"{klass}\n\\begin{{document}}\n{body}\\bibliography{{{acs['bibliography'][0]}}}\n\\end{{document}}\n"
        out = Path(folder) / "_output" / Path(doc).with_suffix(".tex")
        out.parent.mkdir(exist_ok=True)
        out.write_text(tex)
        return "rendered"

    def compile_alone(folder, stem, bibtex=True):
        folder = Path(folder)
        runs["latex"].append({"stem": stem, "bibtex": bibtex, "files": sorted(p.name for p in folder.iterdir())})
        if runs["fail"] == stem:
            return {"ok": False, "steps": ["pdflatex"], "errors": ["./manuscript.tex:9: Undefined control sequence.",
                                                                    "l.9 \\kcalmol"],
                    "undefined": [], "warnings": [], "bibtex": {"errors": [], "warnings": []}, "pages": None,
                    "engine": "pdfTeX stand-in"}
        (folder / f"{stem}.pdf").write_bytes(b"%PDF made from " + ", ".join(runs["latex"][-1]["files"]).encode())
        if bibtex:
            (folder / f"{stem}.bbl").write_text("\\begin{thebibliography}{1}\\end{thebibliography}\n")
        return {"ok": True, "steps": ["pdflatex", "bibtex", "pdflatex", "pdflatex"] if bibtex else ["pdflatex"] * 2,
                "errors": [], "undefined": list(runs["undefined"]), "warnings": [],
                "bibtex": {"errors": [], "warnings": []}, "pages": 7, "engine": "pdfTeX stand-in"}

    monkeypatch.setattr(formats, "run_quarto", run_quarto)
    monkeypatch.setattr(formats, "compile_alone", compile_alone)
    monkeypatch.setattr(formats, "tex_tools", lambda: {"version": "pdfTeX stand-in"})
    return runs


def test_export_builds_a_bundle_that_was_compiled_alone(paper, stand_ins, tmp_path):
    out = tmp_path / "to-send" / "my-paper-jctc"
    res = formats.export("jctc", out, say=lambda *_: None)
    assert res["format"] == "jctc-submission" and res["problems"] == [] and all(c["ok"] for c in res["checks"])
    assert [(q["doc"], q["acs"]["manuscript"], q["acs"]["layout"], q["args"][1]) for q in stand_ins["quarto"]] == [
        ("manuscript.qmd", "article", "traditional", "scriptorium-acs-latex"),
        ("SI.qmd", "suppinfo", "traditional", "scriptorium-acs-latex")]
    assert not stand_ins["quarto"][0]["folder"].exists(), "the copy it was rendered in is gone"

    alone, from_bbl, si = stand_ins["latex"]
    assert alone == {"stem": "manuscript", "bibtex": True,
                     "files": ["fig-a.pdf", "manuscript.tex", "references.bib", "toc.pdf"]}
    assert from_bbl == {"stem": "manuscript", "bibtex": False,
                        "files": ["fig-a.pdf", "manuscript.bbl", "manuscript.tex", "toc.pdf"]}
    assert si["stem"] == "SI" and "fig-s1.pdf" in si["files"]

    expected = ["MANIFEST.txt", "SI.pdf", "fig-a.pdf", "figures-tiff/fig-a.tiff", "manuscript.bbl", "manuscript.pdf",
                "manuscript.tex", "references.bib", "toc.pdf"]
    assert sorted(p.relative_to(out).as_posix() for p in out.rglob("*") if p.is_file()) == expected
    assert sorted(res["files"]) == expected
    assert (out / "manuscript.pdf").read_bytes() == (b"%PDF made from fig-a.pdf, manuscript.tex, references.bib, "
                                                     b"toc.pdf")
    tex = (out / "manuscript.tex").read_text()
    assert "\\includegraphics{fig-a.pdf}" in tex and "\\bibliography{references}" in tex and "_extensions" not in tex
    bib = (out / "references.bib").read_text()
    assert "smith2020" in bib and "lee2019" not in bib and "/Users/someone" not in bib

    manifest = (out / "MANIFEST.txt").read_text()
    assert manifest.startswith("Scriptorium submission bundle: Journal of Chemical Theory and Computation "
                               "(J. Chem. Theory Comput.)\n")
    assert "Paper     A made-up paper\n" in manifest and "Version   commit " in manifest
    assert "Typeset   achemso, journal=jctcce, layout=traditional (one column, double spaced)" in manifest
    for line in ("  manuscript.tex           the manuscript: one LaTeX file",
                 "  references.bib           the 1 entry the manuscript cites, of the 5 in the paper's references.bib; "
                 "reference-manager fields left out: abstract, file",
                 "  toc.pdf                  the graphic for the table of contents",
                 "  fig-a.pdf                Figure 1",
                 "  figures-tiff/fig-a.tiff  Figure 1 as TIFF, as the paper's figure cell exported it",
                 "  manuscript.pdf           the PDF these files give (7 pages)",
                 "  SI.pdf                   the Supporting Information (7 pages)",
                 "  ok  manuscript.tex compiles on its own: copied with the files it reads into an empty folder",
                 "  ok  it compiles from manuscript.bbl as well",
                 "Zipped    my-paper-jctc.zip: the LaTeX file and the 4 files it reads, as the publisher takes a "
                 "LaTeX manuscript; the PDFs are uploaded beside it\n",
                 "Asked for in American Chemical Society's author guidelines, as read on 2026-11-12 "
                 "(https://researcher-resources.acs.org/publish/author_guidelines)\n"
                 "  - For a manuscript in LaTeX, two uploads: as the Manuscript File, a ZIP archive",
                 "  - A graphic for the table of contents with every manuscript: within 3.25 in. by 1.75 in., on the "
                 "manuscript's last page under the label \"For Table of Contents Only\".",
                 "Not checked\n  - J. Chem. Theory Comput.'s own part of the author guidelines (the kinds of "
                 "manuscript it takes, its limits on length, what it asks about data): on 2026-11-12 ACS's page for "
                 "the journal held the publisher's general rules",
                 "  - Whether the guidelines have changed since 2026-11-12.\n",
                 "  - Whether the journal's own system compiles this LaTeX."):
        assert line in manifest, line
    assert "To fix before this is sent" not in manifest and "current author guidelines" not in manifest
    assert manifest.index("\nChecked\n") < manifest.index("Asked for in") < manifest.index("Not checked")

    # ACS is given the LaTeX as a ZIP archive and the PDFs beside it: the .zip is the LaTeX and what it reads
    with zipfile.ZipFile(res["zip"]) as z:
        assert sorted(z.namelist()) == [f"my-paper-jctc/{name}" for name in (
            "fig-a.pdf", "manuscript.bbl", "manuscript.tex", "references.bib", "toc.pdf")]
        assert z.comment == b"Scriptorium submission bundle", "marked as an export's own, to be replaced by the next"
    assert res["zip"] == str(out) + ".zip"
    assert git(paper, "status", "--porcelain") == "", "nothing was written in the repository"


def test_an_earlier_bundle_is_replaced_and_the_authors_files_are_kept(paper, stand_ins, tmp_path):
    out = tmp_path / "bundle"
    formats.export("jctc", out, say=lambda *_: None)
    (out / "cover-letter.txt").write_text("Dear editor")
    (paper / "figures" / "fig-a.tiff").unlink()
    res = formats.export("jcim", out, layout="journal", zip=False, say=lambda *_: None)
    assert res["format"] == "jcim-journal" and res["zip"] is None
    assert (out / "cover-letter.txt").read_text() == "Dear editor"
    assert not (out / "figures-tiff" / "fig-a.tiff").exists(), "a file of the earlier bundle that is no longer made"
    assert "journal=jcisd8, layout=twocolumn" in (out / "MANIFEST.txt").read_text()

    # a manifest edited to name files outside the bundle: those are never removed
    victim, elsewhere = tmp_path / "victim.txt", tmp_path / "elsewhere.txt"
    for f in (victim, elsewhere):
        f.write_text("keep me")
    manifest = out / "MANIFEST.txt"
    manifest.write_text(manifest.read_text().replace(
        "\nFiles\n", f"\nFiles\n  ../victim.txt  edited in\n  {elsewhere}  and this\n  .  and the folder\n", 1))
    again = formats.export("jctc", out, layout="journal", say=lambda *_: None)
    assert victim.read_text() == elsewhere.read_text() == "keep me"
    assert (out / "cover-letter.txt").read_text() == "Dear editor"
    with zipfile.ZipFile(again["zip"]) as z:   # the first export's .zip is replaced as well
        assert "bundle/manuscript.tex" in z.namelist()
        assert "bundle/cover-letter.txt" not in z.namelist() and "bundle/MANIFEST.txt" not in z.namelist()
    assert "journal=jctcce, layout=twocolumn" in (out / "MANIFEST.txt").read_text()

    # a .zip of an export made before a .zip could hold the LaTeX alone (its manifest is inside) is replaced too,
    # and one that only says it is ours in a file's name is not
    with zipfile.ZipFile(again["zip"], "w") as z:
        z.writestr("bundle/MANIFEST.txt", "Scriptorium submission bundle: an old one\n")
        z.writestr("bundle/manuscript.tex", "old")
    assert formats.export("jctc", out, say=lambda *_: None)["zip"] == again["zip"]
    with zipfile.ZipFile(again["zip"], "w") as z:
        z.writestr("bundle/manuscript.tex", "someone's own")
    with pytest.raises(SystemExit, match=r"bundle.zip is in the way: .* not a .zip an earlier export made"):
        formats.export("jctc", out, say=lambda *_: None)


def test_a_bundle_that_does_not_compile_is_not_written(paper, stand_ins, tmp_path):
    out = tmp_path / "bundle"
    stand_ins["fail"] = "manuscript"
    with pytest.raises(SystemExit) as stop:
        formats.export("jctc", out, say=lambda *_: None)
    assert "does not compile on its own" in str(stop.value) and "l.9 \\kcalmol" in str(stop.value)
    assert not out.exists()
    stand_ins["fail"] = "SI"
    with pytest.raises(SystemExit, match="Supporting Information .* does not compile"):
        formats.export("jctc", out, say=lambda *_: None)
    assert not out.exists()


def test_what_does_not_resolve_is_said_in_the_manifest(paper, stand_ins, tmp_path):
    stand_ins["undefined"] = ["citation ghost1999"]
    res = formats.export("jctc", tmp_path / "bundle", say=lambda *_: None)
    assert res["problems"] == ["unresolved in the manuscript: citation ghost1999",
                               "unresolved in the Supporting Information: citation ghost1999"]
    manifest = (tmp_path / "bundle" / "MANIFEST.txt").read_text()
    assert "  NO  unresolved in the manuscript: citation ghost1999\n" in manifest
    assert "To fix before this is sent\n  - unresolved in the manuscript: citation ghost1999\n" in manifest
    assert "  ok  it compiles from manuscript.bbl as well" in manifest, "the same gap is said once"


def test_export_refuses_a_place_it_should_not_write(paper, stand_ins, tmp_path):
    with pytest.raises(SystemExit, match="inside the paper's repository"):
        formats.export("jctc", paper / "submission")
    with pytest.raises(SystemExit, match="inside the paper's repository"):
        formats.export("jctc", paper)
    other = tmp_path / "notes"
    other.mkdir()
    (other / "thesis.docx").write_text("mine")
    with pytest.raises(SystemExit, match="not an earlier bundle"):
        formats.export("jctc", other)
    assert sorted(p.name for p in other.iterdir()) == ["thesis.docx"]
    (tmp_path / "file").write_text("x")
    with pytest.raises(SystemExit, match="is a file"):
        formats.export("jctc", tmp_path / "file")
    # the .zip beside the folder: only an earlier bundle's is ever replaced
    (tmp_path / "submission.zip").write_text("the author's own")
    with zipfile.ZipFile(tmp_path / "other.zip", "w") as z:
        z.writestr("other/MANIFEST.txt", "a list of the author's own")
    for name in ("submission", "other"):
        with pytest.raises(SystemExit, match=rf"{name}.zip is in the way: .* not a .zip an earlier export made"):
            formats.export("jctc", tmp_path / name)
        assert not (tmp_path / name).exists()
    assert (tmp_path / "submission.zip").read_text() == "the author's own"
    with zipfile.ZipFile(tmp_path / "other.zip") as z:
        assert z.namelist() == ["other/MANIFEST.txt"]
    with pytest.raises(SystemExit, match="which journal.*jcim, jctc"):
        formats.export(None, tmp_path / "b")
    with pytest.raises(SystemExit, match="no journal 'nature'"):
        formats.export("nature", tmp_path / "b")
    assert stand_ins["quarto"] == [], "all of this before anything is rendered"


def test_export_knows_the_paper_however_its_folder_is_spelt(paper, stand_ins):
    spelt = paper.parent / paper.name.upper()
    if not spelt.exists():
        pytest.skip("this file system tells letter case apart, so the other spelling is another folder")
    for out in (spelt, spelt / "submission"):
        with pytest.raises(SystemExit, match="inside the paper's repository"):
            formats.export("jctc", out)
    assert not (paper / "submission").exists() and stand_ins["quarto"] == []


def test_a_missing_class_is_reported_not_installed(paper, stand_ins, tmp_path, monkeypatch):
    monkeypatch.setattr(formats, "tex_missing", lambda files: ("achemso.cls",))
    for act in (lambda: formats.export("jctc", tmp_path / "b"), lambda: formats.render("jctc")):
        with pytest.raises(SystemExit, match="needs achemso.cls.*Setup…"):
            act()
    assert any("achemso.cls" in n for n in formats.prepare(paper, "jctc")["notes"])
    assert stand_ins["quarto"] == []


def test_render_writes_outside_the_tracked_files(paper, stand_ins, monkeypatch):
    def run_quarto(folder, doc, args, python):
        out = Path(folder) / "_output" / Path(doc).with_suffix(".pdf" if args[1].endswith("pdf") else ".tex")
        out.parent.mkdir(exist_ok=True)
        out.write_text(f"{doc} as {args[1]}")
        stand_ins["quarto"].append(args[1])

    monkeypatch.setattr(formats, "run_quarto", run_quarto)
    res = formats.render("jcim", say=lambda *_: None)
    folder = paper / ".scriptorium" / "formats" / "jcim-journal"
    assert res == {"format": "jcim-journal", "out": str(folder), "files": ["SI.pdf", "manuscript.pdf"],
                   "notes": res["notes"]}
    assert (folder / "manuscript.pdf").read_text() == "manuscript.qmd as scriptorium-acs-pdf"
    assert git(paper, "status", "--porcelain") == ""
    assert formats.render("preprint", say=lambda *_: None)["files"] == ["SI.pdf", "manuscript.pdf"]
    assert stand_ins["quarto"][-1] == "pdf" and (paper / ".scriptorium/formats/preprint/manuscript.pdf").exists()


def test_the_commands(paper, stand_ins, tmp_path, capsys):
    assert formats.main(["formats", "--json"]) == 0
    listed = json.loads(capsys.readouterr().out)
    assert [f["id"] for f in listed][:2] == ["preprint", "dd-journal"]
    assert formats.main(["formats"]) == 0
    text = capsys.readouterr().out
    assert "jctc-submission J. Chem. Theory Comput., submission layout: one column, double spaced" in " ".join(text.split())

    out = tmp_path / "bundle"
    assert formats.main(["export", "--journal", "jctc", "--out", str(out)]) == 0
    said = capsys.readouterr().out
    assert "jctc-submission: wrote 9 files" in said and "MANIFEST.txt in the folder" in said
    stand_ins["undefined"] = ["reference fig-x"]
    assert formats.main(["export", "--journal", "jctc", "--out", str(out), "--no-zip"]) == 1
    assert "to fix: unresolved in the manuscript: reference fig-x" in capsys.readouterr().out
    os.chdir(paper / "sections")
    with pytest.raises(SystemExit):
        formats.main(["render"])


# ---------------------------------------------------------------------------
# The paper's settings, the command line and the server
# ---------------------------------------------------------------------------

def test_a_paper_can_name_a_journal_where_it_named_a_publisher(paper, stand_ins, tmp_path):
    set_journal(paper, "jctc")
    cfg = config.load()
    assert cfg["journal_profile"]["figure"] == config.profile("acs")["figure"], "what the figure helpers read"
    assert cfg["journal_profile"]["format"]["code"] == "jctcce" and "extends" not in cfg["journal_profile"]
    assert [f["id"] for f in formats.formats() if f["own"]] == ["jctc-journal", "jctc-submission", "jctc-template"]
    assert not any(f["family"] for f in formats.formats())
    assert formats.export(None, tmp_path / "bundle", say=lambda *_: None)["journal"] == "jctc"
    assert config.profile_names() == ["acs", "bmc", "generic", "rsc", "springer", "dd", "jcheminf", "jcim", "jctc"]


def test_init_copies_a_journals_whole_profile_into_the_paper(paper, capsys):
    assert kit.main(["init", "--journal", "jcim", "--force"]) == 0
    written = tomllib.loads((paper / "scriptorium.toml").read_text())
    assert written["journal"] == "jcim" and written["journal_profile"] == config.profile("jcim")
    assert written["journal_profile"]["figure"]["dpi"] == 600, "the paper's figures need no Scriptorium to be sized"
    assert config.load()["journal_profile"]["format"]["number_sections"] is False
    with pytest.raises(SystemExit) as stop:
        kit.main(["init", "-h"])
    assert stop.value.code == 0 and "jcim, jctc" in capsys.readouterr().out


def test_the_command_line_has_the_three_commands(paper, capsys):
    assert cli.main(["formats", "--json"]) == 0
    assert "jctc-submission" in [f["id"] for f in json.loads(capsys.readouterr().out)]
    for words in ("  formats ", "  render --format jctc", "  export --journal jctc --out DIR", "  template NAME PATH"):
        assert words in cli.USAGE
    assert cli.main(["formats", "--journals", "--json"]) == 0
    known = json.loads(capsys.readouterr().out)
    assert {key: (j["name"], j["short_name"], j["publisher"], j["family"]) for key, j in known.items()} == {
        "jcheminf": ("Journal of Cheminformatics", "J. Cheminform.", "BioMed Central", "bmc"),
        "dd": ("Digital Discovery", "Digital Discovery", "Royal Society of Chemistry", "rsc"),
        "jcim": ("Journal of Chemical Information and Modeling", "J. Chem. Inf. Model.", "American Chemical Society",
                 "acs"),
        "jctc": ("Journal of Chemical Theory and Computation", "J. Chem. Theory Comput.", "American Chemical Society",
                 "acs")}
    assert cli.main(["formats", "--journals"]) == 0
    assert "  dd       Digital Discovery (Digital Discovery), Royal Society of Chemistry" in capsys.readouterr().out
    assert cli.main(["template"]) == 0 and "rsc-article:" in capsys.readouterr().out
    with pytest.raises(SystemExit, match="inside the paper's repository"):
        cli.main(["export", "--journal", "jctc", "--out", str(paper / "inside")])


def test_the_app_can_list_prepare_and_export(paper, tmp_path):
    copy = tmp_path / "copy"
    shutil.copytree(paper, copy, ignore=shutil.ignore_patterns(".git"))
    c = Client(paper)
    try:
        listed = c.result("format.list")
        assert listed[0]["id"] == "preprint" and {"jctc-journal", "jcim-submission"} <= {f["id"] for f in listed}
        res = c.result("format.prepare", folder=str(copy), format="jcim", layout="submission")
        assert res["format"] == "jcim-submission" and res["to"] == "scriptorium-acs-pdf"
        assert (copy / res["documents"][0]["args"][-1]).is_file() and not (paper / "_extensions").exists()
        own = c.result("format.prepare", folder=str(copy), format="preprint")
        assert own["documents"][0]["args"] == ["--to", "pdf"]

        inside = c.call("export.run", journal="jctc", out=str(paper / "bundle"))
        assert inside["error"]["code"] == server.COMMAND_ERROR
        assert "inside the paper's repository" in inside["error"]["message"]
        assert "no format 'nature'" in c.call("format.prepare", folder=str(copy), format="nature")["error"]["message"]
        assert "out is needed" in c.call("export.run", journal="jctc")["error"]["message"]
        assert c.result("ping")["version"], "and the server carries on"
    finally:
        c.close()


# ---------------------------------------------------------------------------
# ACS's current template: the plain article class, as a third layout
# ---------------------------------------------------------------------------

def test_prepare_for_acss_template_layout(paper, monkeypatch):
    res = formats.prepare(paper, "jctc", layout="template")
    made = "_extensions/scriptorium/scriptorium-acs/prepared"
    main, si = res["documents"]
    assert res["format"] == "jctc-template" and res["to"] == "scriptorium-acs-pdf"
    assert main["args"] == ["--to", "scriptorium-acs-pdf", "--metadata-file", f"{made}/jctc-template.yml"]
    meta, beside = meta_of(paper / main["args"][-1]), meta_of(paper / si["args"][-1])
    assert meta["scriptorium-acs"] == {"article": True}, "no journal code and no class option: the class is article"
    assert meta["scriptorium"] == {"two-column": False, "plain-cite": "cite", "column-cm": 8.46}
    assert meta["geometry"] == ["margin=1in"] and meta["number-sections"] is True
    assert beside["scriptorium-acs"] == {"article": True, "si": True} and beside["geometry"] == ["margin=1in"]
    klass = (paper / "_extensions/scriptorium/scriptorium-acs/partials/doc-class.tex").read_text()
    for line in ("\\documentclass[letterpaper]{article}", "\\usepackage[biblabel=brackets]{achemso}",
                 "\\usepackage{authblk}"):
        assert line in klass, line
    unnumbered = formats.prepare(paper, "jcim", layout="template")
    assert meta_of(paper / unnumbered["documents"][0]["args"][-1])["number-sections"] is False

    # what it needs of LaTeX is not what the class's layouts need
    monkeypatch.setattr(formats, "tex_missing", lambda files: tuple(f for f in files if f == "authblk.sty"))
    listed = {f["id"]: f for f in formats.formats()}
    assert listed["jctc-template"]["missing"] == ["authblk.sty"] and listed["jctc-journal"]["available"]
    with pytest.raises(SystemExit, match="jctc-template needs authblk.sty.*Setup….*tlmgr install preprint"):
        formats.render("jctc", layout="template")
    monkeypatch.setattr(formats, "tex_missing", lambda files: tuple(f for f in files if f == "achemso.cls"))
    listed = {f["id"]: f for f in formats.formats()}
    assert listed["jctc-template"]["available"] and not listed["jctc-submission"]["available"]


def test_a_bundle_in_acss_template_layout_is_made_when_asked_for(paper, stand_ins, tmp_path):
    out = tmp_path / "bundle"
    res = formats.export("jctc", out, layout="template", zip=False, say=lambda *_: None)
    assert res["format"] == "jctc-template" and res["problems"] == []
    assert [q["acs"].get("article") for q in stand_ins["quarto"]] == [True, True]
    manifest = (out / "MANIFEST.txt").read_text()
    assert ("Typeset   the article class and the achemso package: one column, single spaced, as ACS's current "
            "template has it\n") in manifest
    assert "the manuscript: one LaTeX file, typeset with the article class and the achemso package, which reads" in manifest
    assert re.search(r"^  toc\.pdf +the graphic for the table of contents$", manifest, re.M)
    assert "\\documentclass[letterpaper]{article}" in (out / "manuscript.tex").read_text()
    assert formats.export("jctc", out, zip=False, say=lambda *_: None)["format"] == "jctc-submission", \
        "the class's manuscript is still what is sent unless the template is asked for"


# ---------------------------------------------------------------------------
# The RSC-style layout: Scriptorium's own, with nothing of RSC's in it
# ---------------------------------------------------------------------------

RSC_PACKAGE = formats.EXTENSIONS / "scriptorium-rsc" / "rsc"
RSC_STYLE = "_extensions/scriptorium/scriptorium-rsc/rsc/rsc"
ALL_FACES = {"charter": True, "times": True, "helvetica": True, "courier": True}


@pytest.fixture
def rsc_kept(tmp_path) -> Path:
    """A stand-in for RSC's template, kept where Scriptorium looks for it."""
    return formats.keep_template("rsc-article", journal_standins.rsc_template(tmp_path / "downloaded"))


def test_nothing_of_rscs_is_shipped_and_the_reference_style_is_whole(paper):
    shipped = [p for p in formats.EXTENSIONS.rglob("*") if p.is_file()]
    ours = [p for p in shipped if RSC_PACKAGE not in p.parents]
    marker = formats.TEMPLATES["rsc-article"]["marker"]
    assert not any(marker in p.read_text(errors="ignore") for p in shipped), "no line of RSC's template"
    assert not any(p.suffix in (".bst", ".sty", ".cls", ".png", ".jpg", ".pdf", ".eps") for p in ours), \
        "no artwork, and no style but the rsc package's"

    # CTAN's rsc package, whole: what the LPPL asks of a copy that is passed on
    assert sorted(p.name for p in RSC_PACKAGE.iterdir()) == ["LICENSE.md", "NOTICE.md", "README.md", "angew.bst",
                                                             "rsc.bst", "rsc.dtx", "rsc.pdf", "rsc.sty"]
    notice = (RSC_PACKAGE / "NOTICE.md").read_text()
    for said in ("Joseph Wright", "3.1f", "LaTeX Project Public License", "https://ctan.org/pkg/rsc", "unmodified"):
        assert said in notice, said
    # (a newer rsc.bst from CTAN means a new sum here and a new version in NOTICE.md)
    assert hashlib.sha256((RSC_PACKAGE / "rsc.bst").read_bytes()).hexdigest() == (
        "1ef18fdc813b75f05611b144288910ac0f3c65c74ccf6b461903567eabdede32"), "rsc.bst is passed on unmodified"

    listed = {f["id"]: f for f in formats.formats()}
    dd = listed["dd-journal"]
    assert dd["label"] == "Digital Discovery" and dd["publisher"] == "Royal Society of Chemistry"
    assert dd["available"] and dd["missing"] == [] and dd["sends"], "with no template of RSC's on this computer"
    assert "template" not in dd and formats.template_main("rsc-article") is None
    assert "double spaced" in listed["dd-submission"]["detail"] and not listed["dd-submission"]["sends"]


def test_prepare_for_the_rsc_style_layout(paper, monkeypatch):
    with_bibliography(paper)
    res = formats.prepare(paper, "dd")
    ext = paper / "_extensions" / "scriptorium" / "scriptorium-rsc"
    made = "_extensions/scriptorium/scriptorium-rsc/prepared"
    main, si = res["documents"]
    assert res["format"] == "dd-journal" and res["to"] == "scriptorium-rsc-pdf" and res["missing"] == []
    assert main["args"] == ["--to", "scriptorium-rsc-pdf", "--metadata-file", f"{made}/dd-journal.yml"]
    assert si["args"][-1] == f"{made}/dd-journal-si.yml" and not main["own"] and not si["own"]
    meta = meta_of(paper / main["args"][-1])
    assert meta["scriptorium"] == {"two-column": True, "plain-cite": "cite", "before-bibliography": "balance",
                                   "column-cm": 8.3, "bibliography": [f"{made}/references"]}
    assert meta["scriptorium-rsc"] == {"style": RSC_STYLE, "fonts": ALL_FACES, "esi": True}
    assert meta["geometry"] == ["a4paper", "textwidth=17.1cm", "columnsep=0.5cm", "top=1.8cm", "bottom=2cm"], \
        "the page, from the figure widths of the rsc profile"
    assert meta["fontfamily"] == "mathptmx" and meta["number-sections"] is True
    assert (ext / "rsc" / "rsc.bst").read_bytes() == (RSC_PACKAGE / "rsc.bst").read_bytes()
    assert sorted(p.name for p in (ext / "prepared").iterdir()) == ["dd-journal-si.yml", "dd-journal.yml",
                                                                    "references.bib"]
    beside = meta_of(paper / si["args"][-1])
    assert beside["scriptorium"] == {"two-column": False, "document-role": "si", "plain-cite": "cite", "column-cm": 8.3,
                                     "bibliography": [f"{made}/references"]}, "the SI is never in two columns"
    assert beside["scriptorium-rsc"] == {"style": RSC_STYLE, "fonts": ALL_FACES, "si": True}
    assert beside["geometry"] == ["a4paper", "margin=2.5cm"]
    assert git(paper, "status", "--porcelain") == ""

    review = formats.prepare(paper, "dd", layout="submission")
    meta = meta_of(paper / review["documents"][0]["args"][-1])
    assert review["format"] == "dd-submission" and meta["geometry"] == ["a4paper", "margin=2.5cm"]
    assert meta["scriptorium"]["two-column"] is False and "before-bibliography" not in meta["scriptorium"]
    assert meta["scriptorium-rsc"] == {"style": RSC_STYLE, "fonts": ALL_FACES, "double-spaced": True, "esi": True}

    # a small LaTeX without the faces: still typeset, in the faces it has
    monkeypatch.setattr(formats, "tex_missing", lambda files: tuple(f for f in files if f.endswith(".tfm")))
    small = formats.prepare(paper, "dd")
    meta = meta_of(paper / small["documents"][0]["args"][-1])
    assert small["missing"] == [] and meta["scriptorium-rsc"]["fonts"] == {} and "fontfamily" not in meta
    assert all(f["available"] for f in formats.formats() if f.get("kind") == "rsc")

    (paper / "SI.qmd").unlink()
    alone = formats.prepare(paper, "dd")
    assert [d["role"] for d in alone["documents"]] == ["manuscript"]
    assert "esi" not in meta_of(paper / alone["documents"][0]["args"][-1])["scriptorium-rsc"], "no note about an SI"


def test_a_downloaded_template_is_kept_from_a_folder_or_a_zip(tmp_path, capsys):
    folder = journal_standins.rsc_template(tmp_path / "downloaded")
    archive = journal_standins.zipped(folder, tmp_path / "download.zip")
    assert formats.template_main("rsc-article") is None and formats.template_artwork("rsc-article") == {}
    assert formats.main(["template"]) == 0
    said = capsys.readouterr().out
    assert "rsc-article: the Royal Society of Chemistry's LaTeX article template (for: dd)" in said
    assert "not on this computer" in said and "optional" in said and "Download > Source" in said

    kept = formats.keep_template("rsc-article", archive)
    assert kept == formats.templates_dir() / "rsc-article" == tmp_path / "settings" / "templates" / "rsc-article"
    assert sorted(p.name for p in kept.iterdir()) == ["article-template.tex", "head_foot", "standin.bib"]
    assert formats.template_main("rsc-article") == kept / "article-template.tex"
    assert sorted(formats.template_artwork("rsc-article")) == ["LF", "RSC_LOGO_CMYK", "header_bar", "journal_name"]
    (kept / "stale.txt").write_text("from an earlier copy")
    assert formats.main(["template", "rsc-article", str(folder)]) == 0
    assert not (kept / "stale.txt").exists(), "a new copy replaces the old"
    said = capsys.readouterr().out
    assert "kept the Royal Society of Chemistry's LaTeX article template in" in said
    assert "its artwork will be used: LF, RSC_LOGO_CMYK, header_bar, journal_name" in said

    (tmp_path / "other").mkdir()
    (tmp_path / "other" / "paper.tex").write_text("\\documentclass{article}")
    with pytest.raises(SystemExit, match="does not hold the Royal Society of Chemistry's LaTeX article template"):
        formats.keep_template("rsc-article", tmp_path / "other")
    with pytest.raises(SystemExit, match="neither a folder nor a .zip"):
        formats.keep_template("rsc-article", tmp_path / "nothing")
    with pytest.raises(SystemExit, match="no template 'acs'"):
        formats.keep_template("acs", folder)
    assert formats.template_main("rsc-article") is not None, "a refusal leaves the kept copy alone"


def test_the_authors_copy_of_rscs_template_gives_its_artwork_and_nothing_else(paper, rsc_kept, tmp_path):
    res = formats.prepare(paper, "dd")
    ext = paper / "_extensions" / "scriptorium" / "scriptorium-rsc"
    made = "_extensions/scriptorium/scriptorium-rsc/prepared"
    main, si = res["documents"]
    assert meta_of(paper / main["args"][-1])["scriptorium-rsc"]["artwork"] == {
        "journal-name": f"{made}/artwork/journal-name.png", "logo": f"{made}/artwork/logo.png",
        "header-bar": f"{made}/artwork/header-bar.png", "left-foot": f"{made}/artwork/left-foot.png"}
    assert sorted(p.name for p in (ext / "prepared" / "artwork").iterdir()) == [
        "header-bar.png", "journal-name.png", "left-foot.png", "logo.png"], "not the template's other pictures"
    assert (ext / "prepared" / "artwork" / "left-foot.png").read_bytes() == (rsc_kept / "head_foot" / "LF.png").read_bytes()
    assert not [p for p in ext.rglob("*") if p.name in ("article-template.tex", "standin.bib")], \
        "nothing else of the template"
    assert "artwork" not in meta_of(paper / si["args"][-1])["scriptorium-rsc"]
    review = formats.prepare(paper, "dd", layout="submission")
    assert "artwork" not in meta_of(paper / review["documents"][0]["args"][-1])["scriptorium-rsc"], \
        "a manuscript for review has no masthead"
    assert git(paper, "status", "--porcelain") == ""

    formats.keep_template("rsc-article", journal_standins.rsc_template(tmp_path / "bare", artwork=False))
    bare = formats.prepare(paper, "dd")
    assert "artwork" not in meta_of(paper / bare["documents"][0]["args"][-1])["scriptorium-rsc"]
    assert not (ext / "prepared" / "artwork").exists()


RSC_TEX = r"""\documentclass[twocolumn]{article}
\begin{document}
\twocolumn[{\includegraphics[height=30pt]{ext/prepared/artwork/journal-name.png}}]
\begin{figure}
\includegraphics{figures/fig-a.pdf}
\caption{One.}
\end{figure}
Cited \cite{smith2020}.
\balance
\bibliography{bib/references}
\bibliographystyle{ext/rsc/rsc}
\end{document}
"""


def test_collect_takes_the_shipped_style_and_the_authors_artwork_along(tmp_path):
    doc, dest = tex_folder(tmp_path), tmp_path / "out"
    formats.put_extension("rsc", doc / "ext")
    (doc / "ext" / "prepared" / "artwork").mkdir(parents=True)
    (doc / "ext" / "prepared" / "artwork" / "journal-name.png").write_text("art")
    (doc / "manuscript.tex").write_text(RSC_TEX)
    got = formats.collect(doc / "manuscript.tex", doc, dest, submission_format="tiff")
    assert got["support"] == ["rsc.bst"]
    assert [(f["name"], f["label"]) for f in got["figures"]] == [
        ("journal-name.png", "artwork from the author's copy of the publisher's template (the page's head and foot)"),
        ("fig-a.pdf", "Figure 1")]
    tex = (dest / "manuscript.tex").read_text()
    assert "{journal-name.png}" in tex and "\\bibliographystyle{rsc}" in tex and "\\bibliography{references}" in tex
    assert "ext/" not in tex
    assert (dest / "rsc.bst").read_bytes() == (RSC_PACKAGE / "rsc.bst").read_bytes()
    assert sorted(p.name for p in dest.iterdir()) == ["fig-a.pdf", "figures-tiff", "journal-name.png", "manuscript.tex",
                                                      "references.bib", "rsc.bst"], "the style, not its whole package"

    plain = tmp_path / "plain"
    (doc / "manuscript.tex").write_text("\\bibliographystyle{unsrtnat}\n\\cite{smith2020}\n\\bibliography{bib/references}\n")
    assert formats.collect(doc / "manuscript.tex", doc, plain)["support"] == [], "a style of TeX's own stays there"
    assert "\\bibliographystyle{unsrtnat}" in (plain / "manuscript.tex").read_text()


def test_an_rsc_bundle_carries_the_reference_style_and_says_what_was_not_checked(paper, stand_ins, tmp_path,
                                                                                 monkeypatch):
    from PIL import Image
    Image.new("RGB", (8, 4), "white").save(paper / "figures" / "toc.tiff", dpi=(600, 600))
    git(paper, "add", "-A")
    git(paper, "commit", "-qm", "a graphic for the table of contents")

    def run_quarto(folder, doc, args, python):
        folder = Path(folder)
        meta = yaml.safe_load((folder / args[args.index("--metadata-file") + 1]).read_text())
        rsc = meta["scriptorium-rsc"]
        stand_ins["quarto"].append((doc, args[1]))
        figure, key = ("fig-s1", "lee2019") if rsc.get("si") else ("fig-a", "smith2020")
        tex = ("\\documentclass{article}\n\\begin{document}\n"
               + "".join(f"\\includegraphics{{{path}}}\n" for path in rsc.get("artwork", {}).values())
               + f"\\begin{{figure}}\\includegraphics{{figures/{figure}.pdf}}\\caption{{A}}\\end{{figure}}\n"
               + f"\\cite{{{key}}}\n\\bibliography{{{meta['scriptorium']['bibliography'][0]}}}\n"
               + f"\\bibliographystyle{{{rsc['style']}}}\n\\end{{document}}\n")
        out = folder / "_output" / Path(doc).with_suffix(".tex")
        out.parent.mkdir(exist_ok=True)
        out.write_text(tex)

    monkeypatch.setattr(formats, "run_quarto", run_quarto)
    out = tmp_path / "to-send" / "my-paper-dd"
    res = formats.export("dd", out, say=lambda *_: None)
    assert res["format"] == "dd-journal" and res["problems"] == []
    assert stand_ins["quarto"] == [("manuscript.qmd", "scriptorium-rsc-latex"), ("SI.qmd", "scriptorium-rsc-latex")]
    alone, from_bbl, si = stand_ins["latex"]
    assert alone["files"] == ["fig-a.pdf", "manuscript.tex", "references.bib", "rsc.bst"]
    assert from_bbl["files"] == ["fig-a.pdf", "manuscript.bbl", "manuscript.tex", "rsc.bst"]
    assert si["stem"] == "SI" and {"fig-s1.pdf", "rsc.bst"} <= set(si["files"])
    assert sorted(res["files"]) == ["MANIFEST.txt", "SI.pdf", "fig-a.pdf", "figures-tiff/fig-a.tiff",
                                    "manuscript.bbl", "manuscript.pdf", "manuscript.tex", "references.bib",
                                    "rsc.bst", "toc-entry.pdf", "toc-entry.tiff"]
    assert (out / "rsc.bst").read_bytes() == (RSC_PACKAGE / "rsc.bst").read_bytes()
    assert (out / "toc-entry.tiff").read_bytes() == (paper / "figures" / "toc.tiff").read_bytes()
    tex = (out / "manuscript.tex").read_text()
    assert "\\bibliographystyle{rsc}" in tex and "_extensions" not in tex
    manifest = (out / "MANIFEST.txt").read_text()
    assert manifest.startswith("Scriptorium submission bundle: Digital Discovery\n")
    for words in ("Typeset   Scriptorium's own RSC-style layout (not RSC's template): two columns, in the manner of an "
                  "RSC article\n",
                  "the manuscript: one LaTeX file, typeset with Scriptorium's own RSC-style layout (not RSC's template)",
                  "the reference style (CTAN's rsc package by Joseph Wright, LPPL 1.3c, unmodified)",
                  "the graphic for the table of contents, a file of its own: it is not in the LaTeX (600 dpi)",
                  "the Supporting Information (7 pages), typeset the same way",
                  "Zipped    my-paper-dd.zip: every file listed here (11)\n",
                  "Asked for in Royal Society of Chemistry's author guidelines, as read on 2026-11-12 "
                  "(https://www.rsc.org/publishing/publish-with-us/publish-a-journal-article/digital-discovery)\n"
                  "  - At submission: the article as a Word, PDF or LaTeX file, and with LaTeX a PDF of it as well",
                  "  - RSC's article template is optional, and an accepted article is typeset again in RSC's house "
                  "style",
                  "Asked for in Digital Discovery's own part of them, as read on 2026-11-12 ",
                  "  - Code and data in a repository the reviewers can reach during review",
                  "Not checked\n  - Whether the guidelines have changed since 2026-11-12.\n"
                  "  - Whether the journal's own system compiles this LaTeX."):
        assert words in manifest, words
    assert "current author guidelines" not in manifest and "which were not read" not in manifest \
        and "own part of the author guidelines" not in manifest, "both were read"
    assert res["notes"] == [n for n in res["notes"] if "TIFF" not in n], "every figure has its TIFF"
    with zipfile.ZipFile(res["zip"]) as z:   # RSC takes everything in one ZIP (of up to 20 files)
        assert sorted(z.namelist()) == sorted(f"my-paper-dd/{name}" for name in res["files"])
        assert z.comment == b"Scriptorium submission bundle"
    assert git(paper, "status", "--porcelain") == ""

    # with the author's copy of RSC's template: its artwork goes along, by plain names
    formats.keep_template("rsc-article", journal_standins.rsc_template(tmp_path / "downloaded"))
    (paper / "figures" / "fig-a.tiff").unlink()
    again = formats.export("dd", out, zip=False, say=lambda *_: None)
    assert {"journal-name.png", "logo.png", "header-bar.png", "left-foot.png"} <= set(again["files"])
    manifest = (out / "MANIFEST.txt").read_text()
    assert re.search(r"^  left-foot\.png +artwork from the author's copy of the publisher's template", manifest, re.M)
    assert str(formats.templates_dir()) not in manifest + (out / "manuscript.tex").read_text(), \
        "nothing of this computer's folders is sent"
    # RSC takes a figure as PDF as well (it converts it), so a figure that is one wants no TIFF beside it
    assert not any("TIFF" in n for n in again["notes"]) and again["problems"] == []

    review = formats.export("dd", out, layout="submission", zip=False, say=lambda *_: None)
    assert review["format"] == "dd-submission" and "left-foot.png" not in review["files"]
    assert "(not RSC's template): one column, double spaced\n" in (out / "MANIFEST.txt").read_text()
    assert not (out / "left-foot.png").exists(), "a file of the earlier bundle that is no longer made"

    # a .zip of more files than the publisher's submission system takes is said, in the notes and the manifest
    folder = config.personal_journals_dir()
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "strict.toml").write_text('extends = "rsc"\nname = "Strict Letters"\n[format]\nkind = "rsc"\n'
                                        '[guidelines]\nzip_max_files = 4\n')
    strict = formats.export("strict", tmp_path / "to-send" / "strict", say=lambda *_: None)
    said = [n for n in strict["notes"] if "the .zip holds" in n]
    assert len(said) == 1 and re.fullmatch(
        r"the \.zip holds (\d+) files, and the publisher's submission system takes a ZIP of up to 4: the LaTeX file "
        r"and what it reads are (\d+) of them", said[0])
    manifest = (tmp_path / "to-send" / "strict" / "MANIFEST.txt").read_text()
    assert said[0] in manifest and "only its publisher's general rules were read" in manifest
    assert "strict's own part of the author guidelines" in manifest   # (it has no short name: its key)
    assert not any("the .zip holds" in n for n in res["notes"]), "Digital Discovery's bundle is within RSC's 20"


# ---------------------------------------------------------------------------
# A new paper for a journal
# ---------------------------------------------------------------------------

BUNDLED = config.PACKAGE_DATA


def test_the_questions_offer_exactly_the_journals_and_publishers_there_are():
    questions = yaml.safe_load((BUNDLED / "questions.yml").read_text())
    offered = list(questions["journal"]["choices"].values())
    known = formats.journals()
    assert offered[0] == "generic" and sorted(offered) == sorted(config.profile_names())
    assert [key for key in offered if key in known] == list(known), "every journal, by the key journals() gives it"
    for key, prof in known.items():
        label = next(label for label, value in questions["journal"]["choices"].items() if value == key)
        assert label == prof["name"] and prof["short_name"] and prof["publisher"]


@pytest.mark.parametrize("journal", ["jctc", "jcim", "dd", "jcheminf"])
def test_a_new_paper_can_be_made_for_a_journal(tmp_path, monkeypatch, journal):
    dst = tmp_path / "A Paper"
    assert scaffold.main(["new", str(dst), "--defaults", "--no-sync", "--no-git", "-q", "--template", str(BUNDLED),
                          "-d", f"journal={journal}", "-d", "title=A made-up paper",
                          "-d", "author_name=Mira K. Solberg", "-d", "affiliation=Example University"]) == 0
    prof = formats.journals()[journal]
    publisher = config.profile(prof["family"])
    written = tomllib.loads((dst / "scriptorium.toml").read_text())
    assert written["journal"] == journal
    assert written["journal_profile"] == {k: v for k, v in publisher.items() if k not in ("name", "guidelines")}, \
        "the publisher's figure sizes, for the paper's own figure helpers"
    assert "guidelines" not in written and "[guidelines]" not in (dst / "scriptorium.toml").read_text(), \
        "what the publisher asks of a submission stays in Scriptorium's profile"
    quarto = yaml.safe_load((dst / "_quarto.yml").read_text())
    if "csl" in publisher:
        assert quarto["csl"] == publisher["csl"] == prof["csl"] and (dst / prof["csl"]).is_file()
    else:
        assert "csl" not in quarto

    monkeypatch.chdir(dst)
    cfg = config.load()
    assert cfg["journal_profile"]["name"] == prof["name"] and cfg["journal_profile"]["format"] == prof["format"]
    assert cfg["journal_profile"]["figure"] == publisher["figure"]
    assert [f["journal"] for f in formats.formats(cfg) if f["own"]] == [journal] * len(
        formats.KINDS[prof["format"]["kind"]]["layouts"])
    assert f"for {prof['name']}." in (dst / "README.md").read_text()
    agents = (dst / "AGENTS.md").read_text()
    assert f"Target journal: {prof['name']}." in agents
    assert f"scriptorium export --journal {journal} --out DIR" in agents
    for p in dst.rglob("*"):
        if p.is_file() and p.suffix in (".md", ".toml", ".yml", ".qmd"):
            assert "[[ " not in p.read_text() and "[%" not in p.read_text(), f"template tag left in {p.name}"


def test_a_publishers_paper_is_set_up_as_before(tmp_path):
    dst = tmp_path / "paper"
    assert scaffold.main(["new", str(dst), "--defaults", "--no-sync", "--no-git", "-q", "--template", str(BUNDLED),
                          "-d", "journal=acs", "-d", "journal_name=Some ACS journal"]) == 0
    written = tomllib.loads((dst / "scriptorium.toml").read_text())
    assert written["journal_profile"] == {k: v for k, v in config.profile("acs").items() if k != "guidelines"}
    assert written["journal_profile"]["name"] and "guidelines" not in written
    assert "Target journal: Some ACS journal." in (dst / "AGENTS.md").read_text()
    assert "scriptorium export --journal JOURNAL --out DIR" in (dst / "AGENTS.md").read_text()


# ---------------------------------------------------------------------------
# What the publishers' author guidelines ask for (read on 2026-11-12)
# ---------------------------------------------------------------------------

def test_the_shipped_profiles_carry_the_publishers_own_numbers():
    acs, rsc = config.profile("acs"), config.profile("rsc")
    # ACS: one column up to 240 pt, two up to 504 pt; the table of contents graphic within 3.25 in. by 1.75 in.
    assert acs["figure"]["single_column_cm"] * 72 / 2.54 <= 240 < (acs["figure"]["single_column_cm"] + 0.02) * 72 / 2.54
    assert round(acs["figure"]["double_column_cm"] * 72 / 2.54) == 504
    assert (acs["graphical_abstract"]["width_cm"], acs["graphical_abstract"]["height_cm"]) == (8.25, 4.45)
    assert (rsc["figure"]["single_column_cm"], rsc["figure"]["double_column_cm"], rsc["figure"]["dpi"]) == (8.3, 17.1, 600)
    assert rsc["graphical_abstract"] == {"width_cm": 8.0, "height_cm": 4.0, "text_max_chars": 250}
    for prof in (acs, rsc):
        said = prof["guidelines"]
        assert re.fullmatch(r"\d{4}-\d\d-\d\d", said["read"]) and said["source"].startswith("https://")
        assert said["asks"] and all(isinstance(a, str) and a.endswith(".") for a in said["asks"])
    assert acs["guidelines"]["zip"] == "latex" and rsc["guidelines"]["zip_max_files"] == 20
    for key in config.profile_names():
        assert formats.wrong_values(config.profile(key)) is None, key


def test_what_was_asked_for_and_what_was_not_read():
    asked, unread = formats.asked_for(config.profile("jcim"), "J. Chem. Inf. Model.")
    assert [whose.split(",")[0] for whose, _ in asked] == ["American Chemical Society's author guidelines",
                                                           "J. Chem. Inf. Model.'s own part of them"]
    assert "coden=jcisd8" in asked[1][0] and any("Data Availability Statement" in a for a in asked[1][1])
    assert unread == ["Whether the guidelines have changed since 2026-11-12."]

    # the publisher's were read and the journal's own were not: said so, with the reason when one is given
    asked, unread = formats.asked_for(config.profile("jctc"), "J. Chem. Theory Comput.")
    assert len(asked) == 1 and "only the template's placeholders" in unread[0]
    added = {**config.profile("acs"), "publisher": "American Chemical Society"}
    asked, unread = formats.asked_for(added, "ACS Nano")
    assert len(asked) == 1 and unread[0] == (
        "ACS Nano's own part of the author guidelines (the kinds of manuscript it takes, its limits on length, "
        "what it asks about data): only its publisher's general rules were read")

    # nothing was read (a journal of the author's own, a Quarto format): as before
    asked, unread = formats.asked_for(config.profile("generic"), "Some Journal")
    assert asked == [] and len(unread) == 1 and unread[0].startswith("Some Journal's current author guidelines")
    # asks that were written down without a day they were read are not quoted as read
    asked, unread = formats.asked_for({"guidelines": {"asks": ["Everything."]}}, "X")
    assert asked == [] and unread[0].startswith("X's current author guidelines")


def test_a_journal_is_checked_only_by_its_own_word(paper):
    """A definition that builds on a publisher whose guidelines were read has the
    publisher's rules, and is not thereby checked itself."""
    folder = config.personal_journals_dir()
    folder.mkdir(parents=True)
    (folder / "nano.toml").write_text('extends = "acs"\nname = "ACS Nano"\n[format]\nkind = "achemso"\n'
                                      'code = "ancac3"\n')
    (folder / "odd.toml").write_text('extends = "rsc"\nname = "Odd"\n[format]\nkind = "rsc"\n'
                                     '[guidelines]\nasks = "all of it"\n[journal_guidelines]\nread = 2026\n')
    found = formats.definitions()
    assert config.profile("acs")["checked"] is True and found["nano"]["profile"]["checked"] is False
    assert found["nano"]["problem"] is None and found["nano"]["profile"]["guidelines"]["zip"] == "latex"
    assert found["odd"]["problem"] == ('`guidelines.asks = "all of it"` should be a list of strings; '
                                       "`journal_guidelines.read = 2026` should be a string")


def test_a_figure_in_a_format_the_journal_takes_wants_no_copy():
    def figure(name: str, also: str | None = None) -> dict:
        return {"label": "Figure 1", "name": name, "also": also}

    rsc, acs = config.profile("rsc"), config.profile("acs")
    assert formats.figure_notes({"figures": [figure("fig-a.pdf")]}, rsc) == []
    assert formats.figure_notes({"figures": [figure("fig-a.eps")]}, rsc) == []
    assert formats.figure_notes({"figures": [figure("fig-a.pdf")]}, acs) == []
    assert formats.figure_notes({"figures": [figure("fig-a.tif")]}, acs) == []
    assert formats.figure_notes({"figures": [figure("fig-a.png")]}, rsc) == [
        "no TIFF of Figure 1 (fig-a.png): the journal's profile asks for figures as TIFF (or EPS, PDF), and a figure "
        "cell exports one when scriptorium.toml names this journal or its publisher"]
    assert formats.figure_notes({"figures": [figure("fig-a.eps")]}, acs)[0].startswith(
        "no TIFF of Figure 1 (fig-a.eps): the journal's profile asks for figures as TIFF (or PDF), ")
    # a profile that names one format and nothing else it takes: as before
    plain = {"figure": {"submission_format": "tiff"}}
    assert formats.figure_notes({"figures": [figure("fig-a.pdf")]}, plain) == [
        "no TIFF of Figure 1 (fig-a.pdf): the journal's profile asks for figures as TIFF, and a figure cell exports "
        "one when scriptorium.toml names this journal or its publisher"]


def test_springer_resolves_each_resource_in_order(tmp_path, monkeypatch):
    from types import SimpleNamespace

    bundle = tmp_path / "package"
    fallback = journal_standins.springer_template(bundle / "templates" / "sn-article")
    monkeypatch.setattr(config, "PACKAGE_DATA", bundle)
    tex = tmp_path / "tex"
    tex.mkdir()
    monkeypatch.setattr(formats.texdiff, "which", lambda *args: "kpsewhich")

    def lookup(args, **kwargs):
        match = tex / args[-1]
        return SimpleNamespace(returncode=int(not match.exists()), stdout=str(match) if match.exists() else "")

    monkeypatch.setattr(formats.subprocess, "run", lookup)
    assert formats.springer_files("sn-basic") == {
        "sn-jnl.cls": fallback / "sn-jnl.cls", "sn-basic.bst": fallback / "bst" / "sn-basic.bst"}
    kept = formats.keep_template("sn-article", fallback)
    (tex / "sn-jnl.cls").touch()
    assert formats.springer_files("sn-basic") == {
        "sn-jnl.cls": tex / "sn-jnl.cls", "sn-basic.bst": kept / "bst" / "sn-basic.bst"}


def test_basic_springer_marks_undated_resources():
    database = "@misc{web, title={A tool},}\n@article{paper, title={An article}}\n@misc{dated, date={2022-03-01}}"
    safe, report = formats.clean_bib(database, undated_misc=True)
    assert report["undated"] == ["web"] and safe.count("year = {n.d.}") == 1
    assert "n.d." not in formats.clean_bib(database)[0]

"""End-to-end test of the journal formats: a scaffolded paper is rendered for JCTC,
JCIM and Digital Discovery with the real Quarto and LaTeX, in every layout, and
submission bundles are built and compiled on their own. Digital Discovery is set in
Scriptorium's own RSC-style layout, which needs no template; the optional artwork
from an author's copy of RSC's template is tried with a stand-in for one
(journal_standins.py), grey boxes under the template's file names.

    SCRIPTORIUM_TEST_PYTHON=<kernel python> uv run pytest tests/test_formats_e2e.py

Needs what the other end-to-end tests need (conftest.py), and a LaTeX that has
pdflatex, bibtex and the achemso bundle. Anything missing skips the tests.
"""

from __future__ import annotations

import re
import shutil
import zipfile
from pathlib import Path

import pymupdf
import pytest

from scriptorium import config, formats, journals, scaffold, texdiff

import journal_standins
from conftest import git

pytestmark = pytest.mark.e2e

AUTHORS = """\
author:
  - name: "Mira K. Solberg"
    email: "mira.solberg@example.org"
    affiliations:
      - ref: chem
      - ref: inst
    attributes:
      equal-contributor: true
  - name: "Jun-ho Baek"
    affiliations:
      - ref: inst
    attributes:
      equal-contributor: true
  - name: "Tomas R. Okafor"
    email: "t_okafor@example.org"
    affiliations:
      - ref: chem
    attributes:
      corresponding: true

affiliations:
  - id: chem
    name: "Department of Chemistry, Example University, Springfield, USA"
  - id: inst
    department: "Institute for Made-up Molecular Design"
    name: "Northfield Institute of Technology"
    city: "Northfield"
    country: "Norway"
"""

INTRODUCTION = """\
# 1 Introduction {#sec-introduction}

Make-on-demand libraries now list billions of molecules [@solberg2021; @baek2022].
Scoring every one of them is out of reach, an old problem [@okafor2019], with a noise σ of 0.5 kcal/mol.
Here, we test a made-up sampler on invented data (@sec-results), summarised in @tbl-libraries.

| Library | Products |
|:--------|---------:|
| Alpha   | 1.2 × 10⁶ |
| Beta    | 4.8 × 10⁷ |

: The invented libraries. {#tbl-libraries}
"""

WIDE_FIGURE = """
The recovery has the same shape in every library (@fig-wide).

::: {#fig-wide}
```{python}
#| output: false
df = load("summary")
fig, axes = plt.subplots(1, 3, figsize=size("double", aspect=0.3), sharey=True)
for ax in axes:
    for group, g in df.groupby("group"):
        ax.plot(g["x"], g["y"], label=f"Group {group}")
export(fig, "fig-wide")
```

![](figures/fig-wide)

**Recovery in three invented libraries.**
Drawn at the journal's double-column width.
:::
"""

ENTRIES = """
@article{solberg2021,
  author = {Solberg, Mira K. and Okafor, Tomas R.},
  title = {A Made-up Survey of Ultralarge Libraries},
  journal = {J. Chem. Inf. Model.},
  year = {2021}, volume = {61}, pages = {1--12},
  note = {PR #6 used pairwise_tukeyhsd & kept 95% coverage. See https://example.org/a_b%20c#d},
  file = {/Users/someone/Zotero/storage/ABCD1234/solberg2021.pdf}
}

@article{baek2022,
  author = {Baek, Jun-ho and Solberg, Mira K.},
  title = {Roulette-wheel Selection in Invented Chemical Spaces},
  journal = {J. Chem. Theory Comput.},
  year = {2022}, volume = {18}, pages = {100--111}
}

@book{okafor2019,
  author = {Okafor, Tomas R.},
  title = {Scoring Everything},
  publisher = {Example Press}, address = {Springfield}, year = {2019}
}

@article{uncited2020,
  author = {Nobody, A.},
  title = {Never Cited}, note = {Internal draft},
  journal = {J. Irrelevant Results}, year = {2020}, volume = {1}, pages = {1}
}
"""


@pytest.fixture(scope="module")
def journal_paper(kernel_python, tmp_path_factory) -> Path:
    """A paper from the template, with made-up authors, citations, a table, and a
    figure at each of the journal's widths, committed, so that `git status` shows
    whatever a render leaves behind."""
    tex = texdiff.tex_env()
    lacking = [t for t in ("pdflatex", "bibtex") if not texdiff.which(t, tex)]
    lacking += formats.tex_missing(formats.KINDS["achemso"]["needs"])
    if lacking:
        pytest.skip(f"the journal formats need {', '.join(lacking)}")
    paper = tmp_path_factory.mktemp("formats") / "made-up-paper"
    assert scaffold.main(["new", str(paper), "--defaults", "--no-sync", "--no-git", "-q", "-d", "journal=acs",
                          "-d", "use_lfs=false", "-d", "title=Adaptive sampling of made-up libraries",
                          "-d", "author_name=Mira K. Solberg", "-d", "author_email=mira.solberg@example.org",
                          "-d", "affiliation=Department of Chemistry, Example University"]) == 0
    (paper / "_authors.yml").write_text(AUTHORS)
    (paper / "sections" / "_introduction.qmd").write_text(INTRODUCTION)
    results = paper / "sections" / "_results.qmd"
    results.write_text(results.read_text().replace("# Results {#sec-results}", "# 3. Results {#sec-results}")
                       + WIDE_FIGURE)
    refs = paper / "references.bib"
    refs.write_text(refs.read_text() + ENTRIES)
    root = paper / "manuscript.qmd"
    root.write_text(root.read_text().replace("date: today\n",
                                             "date: today\ngraphical-abstract: figures/fig-example\n", 1))
    toml = paper / "scriptorium.toml"
    toml.write_text(toml.read_text().replace('python = "uv"', f'python = "{Path(kernel_python).as_posix()}"'))
    git(paper, "init", "-q", "-b", "main")
    for key, value in (("user.name", "Mira K. Solberg"), ("user.email", "mira.solberg@example.org")):
        git(paper, "config", key, value)
    git(paper, "add", "-A")
    git(paper, "commit", "-qm", "a made-up paper")
    return paper


def text_of(pdf: Path) -> str:
    with pymupdf.open(pdf) as doc:
        return "\n".join(page.get_text() for page in doc)


def quiet(*_):
    pass


def test_acs_prints_plain_text_in_reference_notes(journal_paper, tmp_path):
    paper = tmp_path / "paper"
    shutil.copytree(journal_paper, paper)
    intro = paper / "sections" / "_introduction.qmd"
    intro.write_text(intro.read_text() + "\nData and preprint [@data; @pre].\n")
    with (paper / "references.bib").open("a") as bib:
        bib.write("""
@misc{data, author={Fox, Mira}, year={2023}, title={Dataset},
  howpublished={See https://example.org/pub_b%20c#d}, url={https://example.org/url_b%20c#d}}
@unpublished{pre, author={Fox, Mira}, year={2024}, title={Preprint},
  doi={10.1234/id_b%20c#d}}
""")
    for journal in ("jcim", "dd"):
        out = tmp_path / journal
        result = formats.render(journal, out, layout="submission", cfg=config.load(paper), say=quiet)
        pdf = out / "manuscript.pdf"
        with pymupdf.open(pdf) as doc:
            links = {link.get("uri") for page in doc for link in page.get_links()}
        assert {"https://example.org/pub_b%20c#d", "https://example.org/url_b%20c#d",
                "https://doi.org/10.1234/id_b%20c#d"} <= links
        if journal == "jcim":
            assert "PR #6 used pairwise_tukeyhsd & kept 95% coverage" in " ".join(text_of(pdf).split())
            assert "https://example.org/a_b%20c#d" in links
            notes = [n for n in result["notes"] if "prints the note field" in n]
            assert len(notes) == 1 and "solberg2021." in notes[0] and "uncited2020" not in notes[0]


def test_both_journals_render(journal_paper, tmp_path):
    cfg = config.load(journal_paper)
    jctc = formats.render("jctc", tmp_path / "jctc", cfg=cfg, say=quiet)
    jcim = formats.render("jcim", tmp_path / "jcim", cfg=cfg, say=quiet)
    assert jctc["files"] == ["SI.pdf", "manuscript.pdf"] == jcim["files"]

    numbered, plain = text_of(tmp_path / "jctc" / "manuscript.pdf"), text_of(tmp_path / "jcim" / "manuscript.pdf")
    for text in (numbered, plain):
        assert "Mira K. Solberg" in text and "Jun-ho Baek" in text and "Tomas R. Okafor" in text
        assert "Institute for Made-up Molecular Design, Northfield Institute of Technology, Northfield" in text
        assert "Contributed equally to this work" in text
        assert "E-mail: t_okafor@example.org" in text and "mira.solberg@example.org" not in text
        assert "ABSTRACT:" in text, "the journal layout sets the abstract across the page"
        assert re.search(r"For\s+Table\s+of\s+Contents\s+Only", text) and "TOC Graphic" not in text
        assert "Figure 2" in text and "Table 1" in text
        assert re.search(r"\(3\)\s+Okafor", text), "the reference list, numbered as ACS numbers it"
        assert "Never Cited" not in text and "??" not in text
    assert re.search(r"^1\s+Introduction", numbered, re.M) and "(Section 3)" in numbered
    assert not re.search(r"^1\s+Introduction", plain, re.M), "J. Chem. Inf. Model. does not number sections"
    assert "(the Results section)" in plain and "Section 3" not in plain
    assert any("written by name" in n for n in jcim["notes"])

    with pymupdf.open(tmp_path / "jctc" / "manuscript.pdf") as doc:
        page = doc[0]
        columns = {round(b[0] / page.rect.width, 1) for b in page.get_text("blocks") if b[3] > page.rect.height / 2}
    assert len(columns) >= 2, "two columns of text below the title block"
    si = text_of(tmp_path / "jctc" / "SI.pdf")
    assert si.count("Supporting Information:") == 1 and "S-1" in si
    assert git(journal_paper, "status", "--porcelain") == "", "rendering wrote nothing in the paper"


def test_the_latex_alone(journal_paper, tmp_path):
    out = tmp_path / "tex"
    res = formats.render("jctc", out, tex=True, cfg=config.load(journal_paper), say=quiet)
    assert res["files"] == ["SI/SI.tex", "SI/references.bib", "manuscript/fig-example.pdf", "manuscript/fig-wide.pdf",
                            "manuscript/manuscript.tex", "manuscript/references.bib"]
    tex = (out / "manuscript" / "manuscript.tex").read_text()
    assert re.search(r"journal=jctcce,\s+manuscript=article,\s+layout=twocolumn", tex)
    assert "\\begin{figure*}" in tex and "{fig-wide.pdf}" in tex, "the wide figure spans both columns"
    assert "\\cite{solberg2021,baek2022}" in tex and "\\bibliography{references}" in tex
    assert "\\email{t_okafor@example.org}" in tex and "\\alsoaffiliation{Institute for Made-up" in tex
    assert "\\begin{tabular}" in tex and "\\begin{longtable}" not in tex, "no longtable in two columns"
    assert "manuscript=suppinfo" in (out / "SI" / "SI.tex").read_text()
    assert [p["key"] for p in formats.bib_pieces((out / "manuscript" / "references.bib").read_text())] == [
        "solberg2021", "baek2022", "okafor2019"], "each document's .bib holds what that document cites"
    built = formats.compile_alone(out / "manuscript", "manuscript")
    assert built["ok"] and not built["undefined"], built


def test_a_bundle_is_built_and_compiles_on_its_own(journal_paper, tmp_path):
    out = tmp_path / "submission" / "made-up-paper-jctc"
    res = formats.export("jctc", out, cfg=config.load(journal_paper), say=quiet)
    assert res["format"] == "jctc-submission" and res["problems"] == [], res["problems"]
    assert all(c["ok"] for c in res["checks"]) and len(res["checks"]) == 5
    assert sorted(p.relative_to(out).as_posix() for p in out.rglob("*") if p.is_file()) == sorted(res["files"]) == [
        "MANIFEST.txt", "SI.pdf", "fig-example.pdf", "fig-wide.pdf", "figures-tiff/fig-example.tiff",
        "figures-tiff/fig-wide.tiff", "manuscript.bbl", "manuscript.pdf", "manuscript.tex", "references.bib"]

    bib = (out / "references.bib").read_text()
    assert "[@key]" not in bib and "uncited2020" not in bib and "/Users/someone" not in bib
    assert [p["key"] for p in formats.bib_pieces(bib)] == ["solberg2021", "baek2022", "okafor2019"]
    assert (out / "manuscript.bbl").read_text().count("\\bibitem") == 3
    tex = (out / "manuscript.tex").read_text()
    assert re.search(r"journal=jctcce,\s+manuscript=article,\s+layout=traditional", tex)
    assert "_extensions" not in tex and "figures/" not in tex

    manifest = (out / "MANIFEST.txt").read_text()
    assert "Journal of Chemical Theory and Computation" in manifest and "To fix before this is sent" not in manifest
    notice = next(n for n in res["notes"] if "prints the note field" in n)
    assert "solberg2021." in notice and notice in manifest and "uncited2020" not in manifest
    assert "the 3 entries the manuscript cites, of the 4 in the paper's references.bib" in manifest
    assert "Figure 2 as TIFF at 600 dpi" in manifest and "pdfTeX" in manifest
    assert "Asked for in American Chemical Society's author guidelines, as read on 2026-11-12" in manifest
    assert "Zipped    made-up-paper-jctc.zip: the LaTeX file and the 4 files it reads" in manifest
    assert "Supporting Information" in text_of(out / "SI.pdf")
    pdf = text_of(out / "manuscript.pdf")
    assert re.search(r"^1\s+Introduction", pdf, re.M) and "??" not in pdf

    # The .zip is what ACS takes as the Manuscript File: the LaTeX and what it reads, and nothing else. The
    # proof, made again from it alone: unpacked into a folder of its own, it compiles.
    alone = tmp_path / "alone"
    with zipfile.ZipFile(res["zip"]) as z:
        assert sorted(z.namelist()) == [f"made-up-paper-jctc/{name}" for name in (
            "fig-example.pdf", "fig-wide.pdf", "manuscript.bbl", "manuscript.tex", "references.bib")]
        z.extractall(tmp_path / "unpacked")
    (tmp_path / "unpacked" / "made-up-paper-jctc").rename(alone)
    (alone / "manuscript.bbl").unlink()   # (BibTeX writes it again from the .bib)
    built = formats.compile_alone(alone, "manuscript")
    assert built["ok"] and built["errors"] == [] and built["undefined"] == [], built
    assert built["bibtex"] == {"errors": [], "warnings": []} and built["pages"] >= 4

    assert git(journal_paper, "status", "--porcelain") == "", "the export wrote nothing in the paper"
    assert not (journal_paper / "_extensions").exists()


def test_acss_template_layout_renders_and_bundles(journal_paper, tmp_path):
    lacking = formats.kind_missing("achemso", "template")
    if lacking:
        pytest.skip(f"ACS's template layout needs {', '.join(lacking)}")
    cfg = config.load(journal_paper)
    res = formats.render("jcim", tmp_path / "jcim", layout="template", cfg=cfg, say=quiet)
    assert res["format"] == "jcim-template" and res["files"] == ["SI.pdf", "manuscript.pdf"]
    text = text_of(tmp_path / "jcim" / "manuscript.pdf")
    flat = re.sub(r"\s+", " ", text)
    assert "Mira K. Solberg" in text and "Jun-ho Baek" in text and "Tomas R. Okafor*" in flat
    assert "Institute for Made-up Molecular Design, Northfield Institute of Technology, Northfield" in flat
    assert "Contributed equally to this work" in flat
    assert "*Email: t_okafor@example.org" in flat and "mira.solberg@example.org" not in text
    assert re.search(r"^Abstract$", text, re.M) and "ABSTRACT:" not in text, "the article class's own abstract"
    assert re.search(r"For\s+Table\s+of\s+Contents\s+Only", text) and "TOC Graphic" not in text
    assert "Figure 2" in text and "Table 1" in text
    assert re.search(r"\(3\)\s+Okafor", text), "the reference list, numbered as ACS numbers it"
    assert "Never Cited" not in text and "??" not in text
    assert not re.search(r"^1\s+Introduction", text, re.M) and "(the Results section)" in flat
    with pymupdf.open(tmp_path / "jcim" / "manuscript.pdf") as doc:
        assert round(doc[0].rect.width) == 612, "letter paper, as the template has it"
    si = text_of(tmp_path / "jcim" / "SI.pdf")
    assert "Supporting Information" in si and "S-1" in si

    out = tmp_path / "submission" / "made-up-paper-jctc-template"
    sent = formats.export("jctc", out, layout="template", cfg=cfg, zip=False, say=quiet)
    assert sent["format"] == "jctc-template" and sent["problems"] == [], sent["problems"]
    assert all(c["ok"] for c in sent["checks"]) and len(sent["checks"]) == 5
    tex = (out / "manuscript.tex").read_text()
    assert "\\documentclass[letterpaper]{article}" in tex and "\\usepackage[biblabel=brackets]{achemso}" in tex
    assert "]{achemso}\n\\usepackage{authblk}" in tex and "journal=jctcce" not in tex, "no class of ACS's"
    assert "\\author[1,2,$\\dagger$]{Mira K. Solberg}" in tex and "\\author[1]{Tomas R. Okafor*}" in tex
    assert "\\date{*Email: t\\_okafor@example.org}" in tex and "\\begin{tocentry}" in tex
    assert "_extensions" not in tex and "figures/" not in tex
    manifest = (out / "MANIFEST.txt").read_text()
    assert "Typeset   the article class and the achemso package" in manifest
    assert re.search(r"^1\s+Introduction", text_of(out / "manuscript.pdf"), re.M), "JCTC numbers its sections"
    assert git(journal_paper, "status", "--porcelain") == "", "nothing was written in the paper"


def test_digital_discovery_in_scriptoriums_own_rsc_style(journal_paper, tmp_path, monkeypatch):
    """With the LaTeX this computer has and no template of RSC's: nothing is installed,
    and the reference style comes with Scriptorium."""
    monkeypatch.setenv("SCRIPTORIUM_CONFIG_DIR", str(tmp_path / "settings"))
    lacking = formats.kind_missing("rsc", "journal")
    if lacking:
        pytest.skip(f"the RSC-style layout needs {', '.join(lacking)}")
    cfg = config.load(journal_paper)
    assert formats.template_main("rsc-article") is None
    assert all(f["available"] for f in formats.formats(cfg) if f.get("kind") == "rsc")

    res = formats.render("dd", tmp_path / "dd", cfg=cfg, say=quiet)
    assert res["format"] == "dd-journal" and res["files"] == ["SI.pdf", "manuscript.pdf"]
    text = text_of(tmp_path / "dd" / "manuscript.pdf")
    assert "Adaptive sampling of made-up libraries" in text
    assert re.search(r"Mira K. Solberg,\s*a,b‡\s*Jun-ho Baek,\s*b‡\s*and Tomas R. Okafor\s*∗a", text), text[:400]
    flat = re.sub(r"\s+", " ", text.replace("-\n", ""))   # as sentences, whatever the line breaks
    assert re.search(r"a Department of Chemistry, Example University, Springfield, USA\. E-?mail: t_okafor@example\.org",
                     flat), "the corresponding author's address, in the note of their affiliation"
    assert "b Institute for Made-up Molecular Design, Northfield Institute of Technology, Northfield, Norway." in flat
    assert "† Supplementary Information available." in flat
    assert "‡ These authors contributed equally to this work." in flat
    assert re.search(r"^1\s+Introduction", text, re.M) and "(Section 3)" in text
    assert "(Fig. 2)" in text and re.search(r"Fig\.\s+2\s+Recovery in three invented libraries", text), "RSC's Fig."
    assert "Never Cited" not in text and "??" not in text and "balance" not in text
    references = re.sub(r"\s+", " ", text.split("Notes and references")[-1])
    assert "T. R. Okafor, Scoring Everything, Example Press, Springfield, 2019" in references, "set by rsc.bst"
    with pymupdf.open(tmp_path / "dd" / "manuscript.pdf") as doc:
        page = doc[0]
        assert round(page.rect.width) == 595 and not page.get_images(), "A4, and no artwork of anyone's"
        columns = {round(b[0] / page.rect.width, 1) for b in page.get_text("blocks") if b[3] > page.rect.height * 0.6}
        journal_pages = len(doc)
    assert len(columns) >= 2, "two columns of text below the title block"
    assert "Supporting Information" in text_of(tmp_path / "dd" / "SI.pdf")

    review = formats.render("dd", tmp_path / "review", layout="submission", cfg=cfg, say=quiet)
    assert review["format"] == "dd-submission"
    plain = text_of(tmp_path / "review" / "manuscript.pdf")
    assert re.search(r"^Abstract$", plain, re.M) and "??" not in plain
    assert "E-mail: t_okafor@example.org" in re.sub(r"\s+", " ", plain)
    with pymupdf.open(tmp_path / "review" / "manuscript.pdf") as doc:
        assert len(doc) > journal_pages, "one column and double spaced takes more pages"

    out = tmp_path / "submission" / "made-up-paper-dd"
    sent = formats.export("dd", out, cfg=cfg, say=quiet)
    assert sent["format"] == "dd-journal" and sent["problems"] == [], sent["problems"]
    assert all(c["ok"] for c in sent["checks"]) and len(sent["checks"]) == 5
    assert set(sent["files"]) == {"manuscript.tex", "manuscript.bbl", "manuscript.pdf", "references.bib", "rsc.bst",
                                  "SI.pdf", "fig-example.pdf", "fig-wide.pdf", "figures-tiff/fig-example.tiff",
                                  "figures-tiff/fig-wide.tiff", "toc-entry.tiff", "toc-entry.pdf", "MANIFEST.txt"}
    tex = (out / "manuscript.tex").read_text()
    assert "\\documentclass[a4paper,twoside,twocolumn,10pt]{article}" in tex and "_extensions" not in tex
    assert "\\begin{figure*}" in tex and "\\balance\n\\bibliography{references}" in tex
    assert "\\cite{solberg2021,baek2022}" in tex and "\\bibliographystyle{rsc}" in tex
    assert str(tmp_path) not in tex and str(journal_paper) not in tex, "no folder of this computer is sent"
    assert (out / "rsc.bst").read_bytes() == (formats.EXTENSIONS / "scriptorium-rsc" / "rsc" / "rsc.bst").read_bytes()
    manifest = (out / "MANIFEST.txt").read_text()
    assert "LPPL 1.3c, unmodified" in manifest
    assert "Asked for in Royal Society of Chemistry's author guidelines, as read on 2026-11-12" in manifest
    assert "Asked for in Digital Discovery's own part of them, as read on 2026-11-12" in manifest
    assert "which were not read" not in manifest and "current author guidelines" not in manifest

    # The proof, made again here: only the bundle's sources, in a folder of their own.
    alone = tmp_path / "alone"
    alone.mkdir()
    for name in ("manuscript.tex", "references.bib", "rsc.bst", "fig-example.pdf", "fig-wide.pdf"):
        shutil.copyfile(out / name, alone / name)
    built = formats.compile_alone(alone, "manuscript")
    assert built["ok"] and built["errors"] == [] and built["undefined"] == [], built
    assert built["bibtex"] == {"errors": [], "warnings": []}
    assert git(journal_paper, "status", "--porcelain") == "", "nothing was written in the paper"


def test_an_authors_copy_of_rscs_template_heads_the_page_with_its_artwork(journal_paper, tmp_path, monkeypatch):
    """The stand-in for RSC's template (journal_standins.py) has grey boxes for artwork."""
    monkeypatch.setenv("SCRIPTORIUM_CONFIG_DIR", str(tmp_path / "settings"))
    lacking = formats.kind_missing("rsc", "journal")
    if lacking:
        pytest.skip(f"the RSC-style layout needs {', '.join(lacking)}")
    formats.keep_template("rsc-article", journal_standins.rsc_template(tmp_path / "downloaded"))
    out = tmp_path / "submission" / "made-up-paper-dd"
    sent = formats.export("dd", out, cfg=config.load(journal_paper), zip=False, say=quiet)
    assert sent["problems"] == [], sent["problems"]
    assert {"journal-name.png", "logo.png", "header-bar.png", "left-foot.png", "rsc.bst"} <= set(sent["files"])
    assert not {"DOI.png", "dates.png", "article-template.tex"} & set(sent["files"])
    tex = (out / "manuscript.tex").read_text()
    assert "{journal-name.png}" in tex and "{left-foot.png}" in tex and str(tmp_path) not in tex
    with pymupdf.open(out / "manuscript.pdf") as doc:
        assert len(doc[0].get_images()) == 4, "the journal's name, the logo and the bar above the title; the foot"
        assert len(doc[len(doc) - 1].get_images()) == 1 or len(doc) == 1, "the foot, on every page"
    text = text_of(out / "manuscript.pdf")
    assert "Adaptive sampling of made-up libraries" in text and "stand-in" not in text.lower()
    assert git(journal_paper, "status", "--porcelain") == "", "nothing was written in the paper"


BARE_AUTHORS = """\
author:
  - name: Lead Author
    affiliations:
      - ref: one
  - name: Second Person
    email: second_person@example.org
    attributes:
      corresponding: true
  - name: Third One
    attributes:
      equal-contributor: true

affiliations:
  - id: one
    name: "Example University, Springfield, USA"
"""


@pytest.mark.parametrize("affiliated", [True, False])
def test_authors_without_an_affiliation_are_still_printed(kernel_python, tmp_path, monkeypatch, affiliated):
    """A paper as bare as one can be: no cells, no references, no SI, and authors who
    have given no affiliation (some of them, or all)."""
    monkeypatch.setenv("SCRIPTORIUM_CONFIG_DIR", str(tmp_path / "settings"))
    lacking = [*formats.kind_missing("achemso", "template"), *formats.kind_missing("rsc", "journal")]
    if lacking:
        pytest.skip(f"the layouts need {', '.join(lacking)}")
    paper = tmp_path / "bare-paper"
    (paper / "sections").mkdir(parents=True)
    (paper / "_quarto.yml").write_text("project:\n  output-dir: _output\nmetadata-files:\n  - _authors.yml\n")
    (paper / "_authors.yml").write_text(BARE_AUTHORS if affiliated else BARE_AUTHORS.split("\naffiliations:")[0]
                                        .replace("    affiliations:\n      - ref: one\n", ""))
    (paper / "manuscript.qmd").write_text('---\ntitle: "A bare paper, 100% made up"\n---\n\n'
                                          "# Introduction\n\nOne paragraph, with nothing cited.\n")
    (paper / "scriptorium.toml").write_text(f'root = "manuscript.qmd"\nsi = ""\npython = "{kernel_python}"\n')
    cfg = config.load(paper)
    for name, layout, star in (("jctc", "template", "*"), ("dd", "journal", "∗")):
        res = formats.render(name, tmp_path / name, layout=layout, cfg=cfg, say=quiet)
        assert res["files"] == ["manuscript.pdf"]
        text = re.sub(r"\s+", " ", text_of(tmp_path / name / "manuscript.pdf"))
        assert all(who in text for who in ("Lead Author", "Second Person", "Third One")), text[:300]
        assert f"Second Person{star}" in text.replace(",", "") and "second_person@example.org" in text
        assert ("Example University, Springfield, USA" in text) == affiliated
        if name == "jctc":   # no number of somebody else's affiliation on an author who gave none
            assert f"Lead Author{'1' if affiliated else ''}, Second Person*, " in text and "Third One†" in text, text[:300]
    assert any("no affiliation for" in n for n in res["notes"])


def test_a_journal_of_the_authors_own_is_added_and_rendered(journal_paper, tmp_path, monkeypatch):
    """A journal brought as a Quarto format extension (a made-up one, journal_standins.py:
    nothing is downloaded), rendered by the real Quarto and bundled; and an ACS journal
    added by its achemso code."""
    monkeypatch.setenv("SCRIPTORIUM_CONFIG_DIR", str(tmp_path / "settings"))
    cfg = config.load(journal_paper)
    added = journals.add(extension=journal_standins.quarto_extension(tmp_path / "brought"), start=journal_paper)
    assert added["key"] == "jmadeup" and added["journal"]["available"] and added["journal"]["origin"] == "personal"

    res = formats.render("jmadeup", tmp_path / "jmadeup", cfg=cfg, say=quiet)
    assert res["format"] == "jmadeup-journal" and res["files"] == ["SI.pdf", "manuscript.pdf"]
    text = text_of(tmp_path / "jmadeup" / "manuscript.pdf")
    flat = re.sub(r"\s+", " ", text)
    assert "Adaptive sampling of made-up libraries" in flat and "Mira K. Solberg" in flat
    assert "of 0.5 kcal/mol" in flat and "??" not in text, "the Greek in the prose, and the references, under pdfLaTeX"
    assert "Supporting Information" in text_of(tmp_path / "jmadeup" / "SI.pdf")

    out = tmp_path / "submission" / "made-up-paper-jmadeup"
    sent = formats.export("jmadeup", out, cfg=cfg, zip=False, say=quiet)
    assert sent["format"] == "jmadeup-journal" and sent["problems"] == [], sent["problems"]
    assert all(c["ok"] for c in sent["checks"]), "the LaTeX Quarto kept compiles on its own, with the extension's class"
    assert {"manuscript.tex", "manuscript.bbl", "manuscript.pdf", "references.bib", "jmadeup.cls", "SI.pdf",
            "fig-example.pdf", "fig-wide.pdf", "MANIFEST.txt"} <= set(sent["files"])
    tex = (out / "manuscript.tex").read_text()
    assert re.search(r"\\documentclass(\[[^\]]*\])?\{jmadeup\}", tex) and "_extensions" not in tex
    assert "\\newunicodechar{σ}" in tex and str(tmp_path) not in tex
    manifest = (out / "MANIFEST.txt").read_text()
    assert "the Quarto format jmadeup-pdf (from the extension madeup/jmadeup, which is not Scriptorium's)" in manifest
    assert "the Supporting Information, as Quarto built it in the same format" in manifest
    assert git(journal_paper, "status", "--porcelain") == "" and not (journal_paper / "_extensions").exists()

    if "ancac3" not in formats.acs_catalog()["journals"]:
        return   # (an achemso that does not know ACS Nano: nothing more to try)
    nano = journals.add(acs="ancac3", start=journal_paper)
    assert nano["journal"]["name"] == "ACS Nano" and nano["journal"]["layouts"] == ["journal", "submission", "template"]
    formats.render("ancac3", tmp_path / "nano", layout="submission", cfg=cfg, say=quiet)
    text = text_of(tmp_path / "nano" / "manuscript.pdf")
    assert "Adaptive sampling of made-up libraries" in re.sub(r"\s+", " ", text) and "??" not in text
    assert not re.search(r"^1\s+Introduction", text, re.M), "achemso does not number ACS Nano's sections"


def test_springer_template_renders_and_travels_with_bundle(journal_paper, tmp_path, monkeypatch):
    import subprocess

    paper = tmp_path / "paper"
    shutil.copytree(journal_paper, paper)
    manuscript = paper / "manuscript.qmd"
    manuscript.write_text(manuscript.read_text().replace("abstract: |\n", "abstract: |\n  We counted $314159$ products.\n"))
    monkeypatch.chdir(paper)
    monkeypatch.setenv("SCRIPTORIUM_CONFIG_DIR", str(tmp_path / "settings"))
    env = texdiff.tex_env()
    bst = subprocess.check_output([texdiff.which("kpsewhich", env), "unsrtnat.bst"], env=env, text=True).strip()
    formats.keep_template("sn-article", journal_standins.springer_template(tmp_path / "publisher", Path(bst).read_bytes()))
    out = tmp_path / "bundle"
    result = formats.export("jcheminf", out, say=quiet)
    assert all(c["ok"] for c in result["checks"])
    assert (out / "sn-jnl.cls").is_file() and (out / "sn-basic.bst").is_file()
    tex = (out / "manuscript.tex").read_text()
    assert "Numbered,referee,lineno]{sn-jnl}" in tex and "\\author*[1]" in tex
    assert "\\equalcont{" in tex and "\\affil[2]" in tex
    for words in ("Mira K. Solberg", "Jun-ho Baek", "Tomas R. Okafor", "t_okafor@example.org"):
        assert words in text_of(out / "manuscript.pdf")
    assert formats.render("jcheminf-journal", tmp_path / "journal", say=quiet)["files"] == ["SI.pdf", "manuscript.pdf"]
    for pdf in (out / "manuscript.pdf", tmp_path / "journal" / "manuscript.pdf"):
        with pymupdf.open(pdf) as document:
            fonts = [span["font"] for block in document[0].get_text("dict")["blocks"]
                     for line in block.get("lines", []) for span in line["spans"] if "314159" in span["text"]]
        assert fonts and all("bold" not in font.lower() for font in fonts), fonts

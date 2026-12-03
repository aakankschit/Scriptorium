# Journal formats

The paper's own PDF is a preprint. The same sources can be set as a journal sets them, without changing `_quarto.yml` or adding anything to the repository:

```bash
scriptorium formats                                 # the paper's own PDF, and each journal in each of its layouts
scriptorium render --format jctc                    # two columns, as J. Chem. Theory Comput. prints -> .scriptorium/formats/jctc-journal/
scriptorium render --format jcim --layout submission   # the class's manuscript layout: one column, double spaced
scriptorium render --format dd                      # two columns in the manner of a Digital Discovery article
scriptorium export --journal jctc --out ~/Desktop/my-paper-jctc   # what you upload, and my-paper-jctc.zip
```

`export` writes one `.tex`, the figures it includes (and each also as the journal's figure format, when the figure cell exported one), the cited entries as a `.bib` that BibTeX reads cleanly and the `.bbl` it gives, the PDF built from exactly those files, the Supporting Information as its own PDF, and `MANIFEST.txt`. The manifest says what each file is, what was checked, what the journal's author guidelines ask of a submission (with the day they were read) and what was not checked. Before anything is kept the files are copied alone into an empty folder and compiled there; a bundle that does not compile is an error that quotes the LaTeX log. The folder is one outside the paper; an earlier bundle there is replaced, and anything else in it, or a `.zip` of that name that an export did not make, stops the export before it starts.

JCTC, JCIM, Digital Discovery and Journal of Cheminformatics ship with Scriptorium: `scriptorium new PATH -d journal=jctc` (or `jcim`, `dd`, `jcheminf`) starts a paper for one, and `scriptorium journal use jctc` moves an existing paper to it. Any other journal is one you add yourself (below). In the manuscript's front matter, `graphical-abstract: figures/toc` names the graphic for the table of contents.

- **JCTC and JCIM** are typeset with the `achemso` class from your own LaTeX, in three layouts: `journal` (two columns), `submission` (the class's manuscript, one column and double spaced, which `export` sends) and `template`. The `template` layout is ACS's current LaTeX template (public domain, by achemso's author with ACS Publications): the plain `article` class with the `achemso` package for the references. (The template says of itself that ACS does not typeset accepted articles from LaTeX, so it does not try to look like a published paper.) `export --journal jctc --layout template` sends that one instead. Any other journal `achemso` knows is one command: `scriptorium journal add --acs ancac3`.
- **Digital Discovery** is typeset with Scriptorium's own layout in the manner of an RSC article: two columns with the title, authors and abstract across the page, addresses and notes under the first column (`journal`, which `export` sends), or one column and double spaced (`submission`). It uses nothing of RSC's and needs nothing installed; the reference style, `rsc.bst` from CTAN's `rsc` package, comes with Scriptorium unmodified under its LPPL licence and goes into the bundle. RSC's own logo and journal name head the page only if you have RSC's article template on your computer: `scriptorium template` says where to download it, and `scriptorium template rsc-article ~/Downloads/the-download.zip` keeps a copy in `~/.config/scriptorium/templates/`. The layout is not RSC's template and was not checked against RSC's author guidelines, which the bundle's manifest says too.
- **Journal of Cheminformatics** uses Springer Nature’s `sn-jnl` class and Basic Springer references with citations in square brackets. The `submission` layout is the double-spaced, one-column manuscript with line and page numbers that `export` sends. The `journal` layout has two columns for reading. Supporting Information has one column and single spacing in either layout. The journal PDFs use BibTeX. A new paper keeps Quarto’s default citation style for its preprint.

  Scriptorium looks first in your LaTeX for the class and selected reference style. To download the publisher’s template, run `scriptorium template sn-article --fetch`. To keep a folder or ZIP you have downloaded yourself, run `scriptorium template sn-article PATH`. The journal stays in the list when the template is missing. An export includes the class and reference style with the editable sources so the journal can compile them.

In the bibliography copies used by BibTeX, Scriptorium escapes plain-text characters such as `&` in a journal name or `#`, `%`, `_` and `^` in a note. The paper keeps its original bibliography. When a DOI needs URL quoting, the RSC layout generates a style copy that reads it as a link. The Basic Springer style uses `n.d.` for undated miscellaneous resources and prints reference notes. ACS prints reference notes, and Digital Discovery prints them for some entry types, including `misc`. The render and the bundle manifest name the affected entries. To take a note out of the reference list, remove its `note` field from the paper’s `.bib`.

**What the publishers ask for.** The manifest records each publisher’s figure sizes, accepted formats and submission files. The ACS and RSC guidelines were read on 2026-11-12.

- **ACS** (the author guidelines every ACS journal shares, its page on LaTeX and its guidelines for the table of contents graphic): a one-column graphic is up to 240 pt wide and a two-column one up to 504 pt; a LaTeX manuscript is uploaded as a ZIP archive of the `.tex` and what it reads, with your own PDF beside it and the Supporting Information as a file of its own. So for an ACS journal the `.zip` holds the LaTeX file and what it reads, and nothing else; the PDFs are in the folder. The graphic for the table of contents is set on the last page under "For Table of Contents Only", as ACS asks.
- **RSC** (Digital Discovery's author guidelines): figures fit 8.3 cm or 17.1 cm; the template is optional, and an accepted article is typeset again in RSC's house style; a LaTeX manuscript goes with its PDF, in one ZIP of up to 20 files, so the `.zip` holds everything. The table of contents entry and separate figure files are asked for at revision.
- **BioMed Central** (Journal of Cheminformatics guidelines read on 2026-12-03) asks for editable sources. Figures fit 85 or 170 mm, up to 225 mm high with the legend, at about 300 dpi. PDF is preferred for vector figures. The Research article manifest gives the abstract and keyword counts and identifies the declarations, Scientific Contribution section and additional-file requirements for the author to check.

JCIM's and Digital Discovery's own parts of the guidelines were read too, and their manifests quote them (a data availability statement, limits on length). JCTC's could not be: on that day ACS's page for the journal carried the shared rules and no text of its own, and its manifest says so. A journal you add yourself has its publisher's rules only. Guidelines change, so check the date in the manifest against the journal's page before you submit.

Nothing is ever installed into your LaTeX. A format that needs a package you lack names it and the `tlmgr install` line, and stops; `render --tex` still writes the LaTeX.

## Journals of your own

```bash
scriptorium journal                                  # every journal: those that ship, yours, the paper's own file
scriptorium journal acs                              # every ACS journal your achemso class knows, with its code
scriptorium journal add --acs ancac3                 # ACS Nano, from achemso's own file for it
scriptorium journal add --rsc "Chemical Science"     # an RSC journal, by its name
scriptorium journal add --springer "Journal of Molecular Modeling" --reference-style sn-basic
scriptorium journal add --file nano.toml             # a definition you wrote
scriptorium journal add --extension ~/Downloads/elsevier          # a Quarto format extension you have
scriptorium journal add --extension quarto-journals/elsevier --fetch   # ... or one downloaded from GitHub
scriptorium journal use ancac3 [--figure-sizes]      # make it this paper's journal
scriptorium journal remove ancac3                    # take it out of your folder again
```

A journal is a small `.toml`: what it builds on (`extends = "acs"`: a publisher's figure sizes), its `name`, and a `[format]` table that says how it is typeset. Yours are kept in one folder for all your papers, `~/.config/scriptorium/journals/`, and a paper names one by its key (`journal = "ancac3"` in `scriptorium.toml`); a journal can also be a file in the paper itself (`journal = "nano.toml"`), which travels with it. Once added, a journal is in `scriptorium formats` with the others, and `render` and `export` take it by its key.

- **An ACS journal** (`--acs`): `achemso` keeps a file for every journal it knows, which says the journal's name, whether its sections are numbered and which kinds of manuscript it takes. `scriptorium journal acs` lists them (74 in achemso 3.14) and `add --acs CODE` writes the definition from that file: `kind = "achemso"`, `code = "ancac3"`. It gets all three ACS layouts.
- **An RSC journal** (`--rsc`): every RSC journal is set in the same RSC-style layout, so the definition records the name: `kind = "rsc"`.
- **A Springer Nature journal** (`--springer`) uses the same class and layouts. Choose the class option with `--reference-style` (for example, `sn-basic` or `sn-vancouver-num`). The personal definition takes its working widths from the class’s two-column page (76 and 160 mm) until you enter the journal’s own sizes. Set `numbered = true` in its `[format]` table if its Basic Springer references use numbers.
- **Any other journal** (`--extension`): through a Quarto format extension, which is how Quarto packages a journal's template (`kind = "quarto"`, with the `extension` and the format `to` render, such as `elsevier-pdf`). Give the folder that holds it; a copy is kept beside the definition and put into the render when it is needed. With `--fetch`, and only then, `org/name` is downloaded from GitHub by `quarto add`. An extension runs code of its own when the paper is rendered with it, so add only one you trust. The layout is the extension's, not Scriptorium's: `export` still gathers the LaTeX Quarto wrote, the files it reads, the `.bib` and the PDF, and compiles them on their own, but a bundle that does not compile that way is kept, with the PDF Quarto built, and its manifest says what could not be proved. Quarto is told to install nothing into your LaTeX here too.
- **A definition you wrote** (`--file`) is checked before it is kept.

A definition that cannot be used (no `code`, a `kind` Scriptorium does not know, an `extends` that is not there, a code your achemso does not have, an extension that has gone) is never dropped from a list: `scriptorium journal` and `scriptorium formats` show it with what is wrong, and `render` and `export` answer with the same words. So does a paper that names a journal this computer does not have, such as a coauthor's own: its other formats are listed as usual.

`journal use` writes the one line `journal = "..."` into the paper's `scriptorium.toml` and nothing else. The paper's figure cells read their figure sizes from the paper's own `[journal_profile]` table, so those do not follow by themselves: `use` says where they differ from the new journal's, and `--figure-sizes` writes the journal's into that table as well (sizes kept as an inline table, `figure = {…}`, are not rewritten: it says so, and they are changed by hand). Figures already drawn keep their size until their cells run again.

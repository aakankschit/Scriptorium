# Journal formats

The paper's own PDF is a preprint. The same sources can be set as a journal sets them, without changing `_quarto.yml` or adding anything to the repository:

```bash
scriptorium formats                                 # the paper's own PDF, and each journal in each of its layouts
scriptorium render --format jctc                    # two columns, as J. Chem. Theory Comput. prints -> .scriptorium/formats/jctc-journal/
scriptorium render --format jcim --layout submission   # the class's manuscript layout: one column, double spaced
scriptorium render --format dd                      # two columns in the manner of a Digital Discovery article
scriptorium export --journal jctc --out ~/Desktop/my-paper-jctc   # what you upload, and my-paper-jctc.zip
```

`export` writes one `.tex`, the figures it includes (and each also as the journal's figure format, when the figure cell exported one), the cited entries as a `.bib` that BibTeX reads cleanly and the `.bbl` it gives, the PDF built from those files, the Supporting Information PDF, and `MANIFEST.txt`.

The manifest says what each file is, what was checked, what the journal's author guidelines ask of a submission (with the day they were read), and what was not checked.

Before anything is kept, the files are copied alone into an empty folder and compiled there; a bundle that does not compile is an error that quotes the LaTeX log.

The output folder must be outside the paper. An earlier bundle there is replaced; anything else in it, or a `.zip` of that name that an export did not make, stops the export before it starts.

JCTC, JCIM, Digital Discovery, and Journal of Cheminformatics ship with Scriptorium: `scriptorium new PATH -d journal=jctc` (or `jcim`, `dd`, `jcheminf`) starts a paper for one, and `scriptorium journal use jctc` moves an existing paper to it.

Any other journal is one you add yourself (below). In the manuscript's front matter, `graphical-abstract: figures/toc` names the graphic for the table of contents.

## Built-in journals

Digital Discovery and JCTC number headings automatically. JCIM and Journal of Cheminformatics use unnumbered headings. When rendering any of these journals, Scriptorium removes typed section numbers such as `1.1` from subsection titles and uses the journal's style for `@sec-…` references.

In Supporting Information, layouts with automatic numbering also replace typed labels such as `S1.` or `S1.2` with the layout's own number. Unnumbered SI layouts keep these labels.

The preprint follows the paper's own PDF settings. If a heading has both a typed number and automatic numbering, the app's render notes and `scriptorium doctor` identify the clash. Remove the typed numbers or set `number-sections: false` for the paper's PDF.

### JCTC and JCIM

Typeset with the `achemso` class from your own LaTeX, in three layouts: `journal` (two columns), `submission` (the class's manuscript, one column and double spaced, which `export` sends), and `template`.

The `template` layout is ACS's current LaTeX template (public domain, by achemso's author with ACS Publications): the plain `article` class with the `achemso` package for references.

(The template notes that ACS does not typeset accepted articles from LaTeX, so it does not try to look like a published paper.) `export --journal jctc --layout template` sends that one instead.

Any other journal `achemso` knows is one command: `scriptorium journal add --acs ancac3`.

### Digital Discovery

Typeset with Scriptorium's own layout in the manner of an RSC article: two columns with the title, authors, and abstract across the page, addresses and notes under the first column (`journal`, which `export` sends), or one column and double spaced (`submission`).

It uses nothing of RSC's and needs nothing installed; the reference style, `rsc.bst` from CTAN's `rsc` package, comes with Scriptorium unmodified under its LPPL licence and goes into the bundle.

RSC's own logo and journal name head the page only if you have RSC's article template on your computer: `scriptorium template` says where to download it, and `scriptorium template rsc-article ~/Downloads/the-download.zip` keeps a copy in `~/.config/scriptorium/templates/`.

The layout is not RSC's template and was not checked against RSC's author guidelines, which the bundle's manifest says too.

### Journal of Cheminformatics

Uses Springer Nature’s `sn-jnl` class and Basic Springer references with citations in square brackets. The `submission` layout is the double-spaced, one-column manuscript with line and page numbers that `export` sends.

The `journal` layout has two columns for reading. Supporting Information has one column and single spacing in either layout.

The journal PDFs use BibTeX. A new paper keeps Quarto’s default citation style for its preprint.

Scriptorium looks first in your LaTeX for the class and selected reference style. To download the publisher’s template, run `scriptorium template sn-article --fetch`. To keep a folder or ZIP you have downloaded yourself, run `scriptorium template sn-article PATH`.

The journal stays in the list when the template is missing. An export includes the class and reference style with the editable sources so the journal can compile them.

### Bibliography notes and LaTeX packages

In the bibliography copies used by BibTeX, Scriptorium escapes plain-text characters such as `&` in a journal name or `#`, `%`, `_`, and `^` in a note. The paper keeps its original bibliography. When a DOI needs URL quoting, the RSC layout generates a style copy that reads it as a link.

The Basic Springer style uses `n.d.` for undated miscellaneous resources and prints reference notes. ACS prints reference notes, and Digital Discovery prints them for some entry types, including `misc`.

The render and the bundle manifest name the affected entries. To take a note out of the reference list, remove its `note` field from the paper’s `.bib`.

Nothing is ever installed into your LaTeX. A format that needs a package you lack names it and the `tlmgr install` line, and stops; `render --tex` still writes the LaTeX.

## What the publishers ask for

The manifest records each publisher’s figure sizes, accepted formats, and submission files. The ACS and RSC guidelines were read on 2026-11-12.

- **ACS** (shared author guidelines, LaTeX page, and table of contents graphic guidelines):
  - A one-column graphic is up to 240 pt wide and a two-column one up to 504 pt.
  - A LaTeX manuscript is uploaded as a ZIP archive of the `.tex` and what it reads, with your own PDF beside it and the Supporting Information as a file of its own. So for an ACS journal the `.zip` holds the LaTeX file and what it reads, and nothing else; the PDFs are in the folder.
  - The graphic for the table of contents is set on the last page under "For Table of Contents Only", as ACS asks.
- **RSC** (Digital Discovery's author guidelines):
  - Figures fit 8.3 cm or 17.1 cm. The template is optional, and an accepted article is typeset again in RSC's house style.
  - A LaTeX manuscript goes with its PDF in one ZIP of up to 20 files, so the `.zip` holds everything. The table of contents entry and separate figure files are asked for at revision.
- **BioMed Central** (Journal of Cheminformatics guidelines read on 2026-12-03):
  - Asks for editable sources. Figures fit 85 or 170 mm, up to 225 mm high with the legend, at about 300 dpi. PDF is preferred for vector figures.
  - The Research article manifest gives the abstract and keyword counts and identifies the declarations, Scientific Contribution section, and additional-file requirements for the author to check.

JCIM's and Digital Discovery's own parts of the guidelines were read too, and their manifests quote them (a data availability statement, limits on length). JCTC's could not be: on that day ACS's page for the journal carried the shared rules and no text of its own, and its manifest says so.

A journal you add yourself has its publisher's rules only. Guidelines change, so check the date in the manifest against the journal's page before you submit.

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

A journal is a small `.toml`: what it builds on (`extends = "acs"`: a publisher's figure sizes), its `name`, and a `[format]` table that says how it is typeset.
Yours are kept in `~/.config/scriptorium/journals/` for all your papers, and a paper names one by its key (`journal = "ancac3"` in `scriptorium.toml`).

A journal can also be a file in the paper itself (`journal = "nano.toml"`), which travels with it. Once added, a journal is in `scriptorium formats` with the others, and `render` and `export` take it by its key.

- **An ACS journal (`--acs`).** `achemso` keeps a file for every journal it knows, recording its name, section numbering, and manuscript types.
  `scriptorium journal acs` lists them (74 in achemso 3.14), and `add --acs CODE` writes `kind = "achemso"`, `code = "ancac3"` with all three ACS layouts.
- **An RSC journal (`--rsc`).** Every RSC journal is set in the same RSC-style layout, so the definition records the name: `kind = "rsc"`.
- **A Springer Nature journal (`--springer`).** Uses the same class and layouts. Choose the class option with `--reference-style` (for example, `sn-basic` or `sn-vancouver-num`).
  - The personal definition takes its working widths from the class’s two-column page (76 and 160 mm) until you enter the journal’s own sizes.
  - Set `numbered = true` in its `[format]` table if its Basic Springer references use numbers.
- **Any other journal (`--extension`).** Uses a Quarto format extension (`kind = "quarto"`, with the `extension` and the format `to` render, such as `elsevier-pdf`).
  - Give the folder that holds it; a copy is kept beside the definition and put into the render when needed. With `--fetch`, and only then, `org/name` is downloaded from GitHub by `quarto add`.
  - An extension runs code of its own when the paper is rendered, so add only one you trust. Quarto is told to install nothing into your LaTeX here too.
  - The layout is the extension's, not Scriptorium's: `export` still gathers the LaTeX Quarto wrote, the files it reads, the `.bib`, and the PDF, and compiles them on their own.
    If that standalone compile fails, the bundle is still kept with the PDF Quarto built, and its manifest says what could not be proved.
- **A definition you wrote (`--file`).** Checked before it is kept.

A definition that cannot be used (no `code`, an unknown `kind`, a missing `extends`, a code your achemso does not have, or a missing extension) is never dropped from a list.
`scriptorium journal` and `scriptorium formats` show it with what is wrong, and `render` and `export` answer with the same words.

So does a paper that names a journal this computer does not have, such as a coauthor's own: its other formats are listed as usual.

`journal use` writes the one line `journal = "..."` into `scriptorium.toml` and nothing else. Because figure cells read their sizes from `[journal_profile]`, `use` reports any mismatch and `--figure-sizes` rewrites that table too.

Inline tables (`figure = {…}`) are not rewritten and must be edited by hand. Already-drawn figures keep their size until their cells run again.

## In the desktop app

### Switching formats in the PDF tab

With the PDF showing, the button beside **Preview | PDF** names the current format and opens the formats the backend lists (`format.list`), grouped by journal:

1. The paper's own journal (named by `journal` in `scriptorium.toml`).
2. The paper's own format.
3. The other journals.

Each journal shows its layouts in plain words (**Journal layout**, **Submission layout**, and for some a **Template layout**), with what the backend says of each and which one the journal is sent. A format the installed LaTeX cannot set is greyed, with what it lacks.

- Choosing a format renders the PDF in it. The backend prepares the app's shadow copy (`format.prepare` puts a Quarto extension and metadata file under `_extensions/`; nothing goes in the paper, and `_quarto.yml` is untouched), and Quarto runs what the backend says to run.
- Open **Render notes** above the finished PDF to read the notes, including bibliography entries whose notes the reference style prints.
  The render log names the format and carries the backend's notes (such as a section reference reading "the Methods section" in a journal that does not number sections).
- Each format's PDF is kept by itself in the app's cache, so switching back shows its last render at once. The choice is remembered for the paper. A document a journal has no layout for is set in the paper's own format, and the log says so.

### Exporting a submission bundle

**File › Export Submission…** builds the submission bundle: the manuscript as one LaTeX file, its figures, the bibliography, the PDF those files give, the Supporting Information as a PDF, and a manifest.

1. Choose the journal (the paper's own first), the layout (the one sent unless you choose another), the output folder, and whether to make a `.zip` (for ACS the LaTeX file and what it reads, with PDFs left in the folder; for RSC everything, as the manifest says).
2. Pick a folder outside the paper's own: `<paper>-<journal>-submission` beside it is offered, and a folder inside the paper is refused. An earlier bundle in it is replaced; other files in it, or a `.zip` of its name that an export did not make, are refused.
3. The backend runs `export.run` (some minutes: it renders the paper, then compiles the bundle's own files twice to prove they are enough), showing progress as it goes. It cannot be stopped half way.

Afterwards the window shows where the bundle is, its manifest (what the journal's author guidelines ask for, the day they were read, and what was not checked), the backend's notes, and anything left to fix before it is sent.
**Show in Finder** on macOS or **Show in Explorer** on Windows reveals the `.zip` or folder.

A bundle that does not compile is not written: the window says so, with the lines of the LaTeX log the backend returns.

### Managing journals

Open **File › Journal Formats…** or use the journal controls in the PDF tab or Export Submission. The library lists the paper's journal first. Search by journal name, publisher, key or layout. The **export** label marks the layout used for a submission.

For each journal it shows its names and publisher, where it comes from (comes with Scriptorium, you added it, or a file of the paper's), and how it is typeset on this computer or why it cannot be (missing LaTeX files or definition errors).

- **Journal of Cheminformatics.** Comes with Scriptorium. If its template is missing, choose **Download template…**. After you agree, Scriptorium downloads the LaTeX template from Springer Nature’s website and keeps it in your Scriptorium settings folder for your papers.
- **Add a journal** (five ways, saved into your own folder of journals named by the window, and added to the format menu and export window):

| Way | How to add it |
|---|---|
| *An ACS journal* | Any journal the installed `achemso` class knows, found by typing part of its name (`org lett`, `chem mater`), not its code |
| *An RSC journal* | By its name |
| *A Springer Nature journal* | Enter its name and choose its reference style |
| *Import TOML* | Select one or more journal definition files |
| *Quarto extension* | Choose a trusted local extension folder or enter `org/name` on GitHub |

A single definition imports as soon as you choose it. When you choose several, review the filenames, uncheck any you want to skip and click **Import selected**. Each file is checked separately. A failed import leaves the successful ones available. Adding a format leaves the paper's journal unchanged until you choose **Use for this paper**.

- **GitHub formats (`org/name`).** Before downloading, the window says what will be fetched, from where, and with `quarto add`, and sends nothing to the backend until you press **Download and add it**.
- **Remove…** Removes one of your own journals after a second press. A journal that comes with Scriptorium cannot be removed.
- **Use for this paper.** Sets the `journal` line in `scriptorium.toml`.
  - If the paper's figure sizes differ from the journal's, the window shows both side by side: **Make the figures follow the journal** rewrites the sizes (redrawn at the next render), while **Keep the paper's sizes** leaves them.
  - If the paper sets no figure sizes (using the figure helpers' defaults), the window says so, shows the journal's sizes, and offers to write them into `scriptorium.toml`.
  - Sizes kept as an inline table (`figure = {…}`) are not rewritten: the window says to change them by hand.

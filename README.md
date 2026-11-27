<p align="center">
  <img src="docs/images/scriptorium.jpg" alt="Scriptorium" width="760">
</p>

# Scriptorium

A tool for the lead author of a scientific paper written in Quarto. It covers three jobs:

- **Figures next to the prose.** Each figure is a code cell in its section partial (`sections/_results.qmd`), drawn from a small summary table, sized to the journal's columns and exported for submission.
- **Versions sent to coauthors.** Every copy you send is rendered with its commit stamped on each page, kept with its `.tex`, tagged and recorded. Each coauthor's diff, manuscript and SI, is built against exactly the version they last read, and `scriptorium status` shows who has which version and whose comments are back.
- **Their comments, worked through.** An annotated PDF becomes a ledger of numbered comments (`WJ3.08`), each anchored to the source line it is about. You record a status and a reply for each one, and `scriptorium respond` gives the reply package: a table of every comment and your response (markdown and Word), a diff PDF with comment IDs in the margin, and their PDF with your replies threaded in. `scriptorium publish` puts the table in a Google Doc, updated in place each time.

It comes in three parts:

- **The desktop app** (macOS, Apple silicon): one window with the paper's files, an editor, a preview that follows what you write, figure cells run in place, review comments beside the text, the reply to a round, journal formats with the bundle a journal is sent, an assistant (Claude, ChatGPT, Gemini or a local model, on your own sign-in) that asks before each edit or makes it at once, as you choose, and whose every turn can be undone, and the paper's history: versions saved and pushed when you ask, any version compared and restored, and what was changed for each comment and whether a later change replaced it ([docs/history.md](docs/history.md)). [app/README.md](app/README.md) describes it.
- **The `scriptorium` command**: the Python package that does the work. The app runs it behind the window, and everything under [Use](#use) below is this command in a terminal.
- **The Claude Code plugin** in [`plugin/`](plugin/README.md): skills and agents for the judgment-heavy steps (triage, drafting replies, porting figures), a thin layer over the command.

Scriptorium grew out of the `manuscript-kit` Claude Code plugin. See [docs/plan.md](docs/plan.md) for the design and the roadmap.

## Install

The app needs the command, so install the command first.

### What you need

- [uv](https://docs.astral.sh/uv/) (it brings the Python, 3.11 or later), [Quarto](https://quarto.org), git and [Git LFS](https://git-lfs.com).
- A LaTeX install with LuaLaTeX, for PDFs (`quarto install tinytex` is enough to start), and `latexdiff` for diffs (TinyTeX: `tlmgr install latexdiff`).
- For the app: a Mac with Apple silicon, on macOS 13 or later. To build it yourself, [Node](https://nodejs.org) as well (built and tested with 25).
- poppler (`pdftotext`, `pdfimages`) is optional; `scriptorium fig check` uses it.

### 1. The command

```bash
uv tool install "scriptorium[google] @ git+https://github.com/aakankschit/Scriptorium"
scriptorium --help
```

The `[google]` part adds Google's client libraries, for the reply kept in a Google Doc; leave it off (`"scriptorium @ git+https://…"`) if you won't use that. The same line with `--reinstall` after `install` brings a later version; do it whenever you take a later app, since the two are released together.

### 2. The app

**Download it.** Take `Scriptorium-<version>-arm64.dmg` from the [latest release](https://github.com/aakankschit/Scriptorium/releases/latest), open it, and drag Scriptorium into Applications.

The app is not signed with an Apple developer certificate, so macOS refuses a downloaded copy the first time it is opened. Allow it once, either way:

- open it, dismiss the warning, then press **Open Anyway** under **System Settings › Privacy & Security**; or
- in Terminal: `xattr -dr com.apple.quarantine /Applications/Scriptorium.app`

The download is large (the app carries Claude Code's executable for its assistant pane, which is Anthropic's and under Anthropic's terms, not this repository's licence).

**Or build it**, which takes a few minutes and is not stopped by macOS:

```bash
git clone https://github.com/aakankschit/Scriptorium
cd Scriptorium/app
npm install
npm run dist:dmg        # -> dist/Scriptorium-<version>-arm64.dmg, to open and drag into Applications
```

`npm run dist` builds only the app, at `dist/mac-arm64/Scriptorium.app`. If you are working on Scriptorium itself, install the command from the checkout instead, so the app runs your working copy: `uv tool install -e '.[google]' --force` from the repository's root.

### First run

Open Scriptorium and choose **New Paper…** (a folder laid out for you, with an example figure) or **Open Paper…** (the folder of a paper you have). The status bar at the foot of the window says what the app found: the backend, the Python that runs the paper's cells, and anything about the paper's setup that needs attention. If instead the opening screen says it cannot find `scriptorium`, the command is not installed where the app looks (your shell's PATH): the message gives the line that installs it, and `scriptorium --help` in a new Terminal window shows whether it is there.

### With Claude Code

The plugin in `plugin/` adds skills and agents for the steps that need judgment (sending a round, taking comments in and triaging them, working through them with drafted rewrites, the reply, figures as cells) and a `/comments` pane:

```bash
claude plugin marketplace add aakankschit/Scriptorium     # or the path of a checkout
claude plugin install scriptorium@scriptorium
```

See [plugin/README.md](plugin/README.md).

## Start a paper

```bash
scriptorium new ~/papers/my-paper                   # asks for title, journal, authors; --defaults to skip
cd ~/papers/my-paper
scriptorium doctor                                  # env, caching, figure cells, Git LFS, secrets
uv run quarto render manuscript.qmd --to pdf        # -> _output/manuscript.pdf
```

`new` writes a Quarto paper laid out for review rounds:
- one `.qmd` partial per section, with an example figure drawn by a code cell;
- authors in `_authors.yml`, shared by the manuscript and the SI;
- figure exports, binary tables and review PDFs in Git LFS;
- the paper's own Python environment (`pyproject.toml`, built by `uv sync`);
- `AGENTS.md` (imported by `CLAUDE.md`) describing the conventions to coding agents.

It then makes the first commit. Use `uv run quarto render`, not a bare `quarto render`, so Quarto runs the cells with the paper's environment; `scriptorium` commands find that environment from `scriptorium.toml`.

When the template improves, `scriptorium update` merges the changes into a paper and keeps your edits (conflicts are marked inline, like a git merge). It merges from the template's git history, so it works for papers made by a Scriptorium installed from its git repository (a local checkout or a git URL). Your prose, data and figures are never touched by an update.

To bring an existing paper over instead, run `scriptorium init` in it.

## Use

Run commands from the paper's folder.

```bash
scriptorium init --journal rsc --data-dir data      # an existing paper: scriptorium.toml + code/figlib.py
scriptorium doctor                                  # env, caching, figure cells, Git LFS, secrets
scriptorium env                                     # the Python that runs the cells: what it is, what it lacks
scriptorium env list                                # the environments on this computer: venvs, conda's, PATH's
scriptorium env use conda:NAME                      # or uv, or a path; "" goes back to the automatic choice
scriptorium preview                                 # quarto preview that also re-renders on section saves

scriptorium fig run sections/_results.qmd fig-x     # preview one figure cell in about a second
scriptorium fig diff old.png .scriptorium/preview/fig-x.png
scriptorium fig check                               # after a render: refs, images, renumbering, sizes

scriptorium send --to WJ,DM -m "first full draft"  # stamp, tag and record a version (commit first)
scriptorium send --to WJ,DM --formats docx,gdoc --share   # also as Word, and a Google Doc each, shared
scriptorium status                                  # who has which version, whose comments are back
scriptorium diff --for WJ                           # every change since WJ last read it
scriptorium intake ~/Downloads/annotated.pdf --from WJ
scriptorium intake ~/Downloads/manuscript.docx ~/Downloads/SI.docx --from WJ   # Word comments and tracked changes
scriptorium intake --gdoc --from WJ                 # the comments on the Google Docs sent to WJ
scriptorium ledger list --open
scriptorium ledger set WJ1.03 --status applied --response "Now gives the unit."
scriptorium respond WJ1                             # response.md/.docx, diff.pdf with IDs, replied.pdf
scriptorium publish WJ1 --share                     # the table as a Google Doc, shared with WJ
scriptorium ledger letter WJ1                       # the same replies as a letter (letter.md)
```

### Sending versions

`scriptorium send --to WJ,DM` renders the manuscript and the SI from the current commit (it refuses uncommitted edits) and joins them into one PDF, stamped on every page with the commit it was built from. Everything it makes goes in `reviews/sent/<date>_<commit>/`:

- the PDF, named `<paper>-<date>.pdf` so each version is distinct in a coauthor's downloads folder;
- each document's `.tex`, which every later diff is built against;
- for each recipient who had an earlier version, `<paper>-<date>-diff-for-WJ.pdf`, with every change since *their* last version, manuscript and SI.

`--formats docx,gdoc` adds copies to comment on, for coauthors who would rather work in Word or Google Docs (the PDF is always made too):

- `docx`: `<paper>-<date>-manuscript.docx` (and `-SI.docx`), rendered by Quarto and stamped with the commit in the document's properties, which Word keeps through edits. Coauthors comment and track changes, and send the files back.
- `gdoc`: a Google Doc of each document for each coauthor, their own copy, in the paper's Drive folder, with their diff PDF beside it. `--share` shares each coauthor's Docs with them as a commenter (they can comment and suggest edits), with one email from Google listing the links. Every email is checked before anything is rendered. Needs `scriptorium google login` (see [Publishing to Google Docs](#publishing-to-google-docs)).

The send is recorded in `reviews/sends.json`, the commit is tagged `sent/<date>` with the recipients' names, and the record is committed. Nothing is emailed or uploaded. Add `--dry-run` to see what would be sent and diffed first.

Coauthors are known by the initials their comment IDs use. Their names come from `_authors.yml`; anyone else, such as a committee member, goes in `scriptorium.toml`:

```toml
[coauthors.XY]
name = "Xavier Young"
```

`scriptorium diff --for WJ` (or `--since 2026-11-05`, a tag or a commit) builds the same kind of diff on demand, into `_output/`. `scriptorium status` shows each coauthor against each send: not sent, sent and not back, or the round their comments became and how many are still open.

### Journal formats

The paper's own PDF is a preprint. The same sources can be set as a journal sets them, without changing `_quarto.yml` or adding anything to the repository:

```bash
scriptorium formats                                 # the paper's own PDF, and each journal in each of its layouts
scriptorium render --format jctc                    # two columns, as J. Chem. Theory Comput. prints -> .scriptorium/formats/jctc-journal/
scriptorium render --format jcim --layout submission   # the class's manuscript layout: one column, double spaced
scriptorium render --format dd                      # two columns in the manner of a Digital Discovery article
scriptorium export --journal jctc --out ~/Desktop/my-paper-jctc   # what you upload, and my-paper-jctc.zip
```

`export` writes one `.tex`, the figures it includes (and each also as the journal's figure format, when the figure cell exported one), the cited entries as a `.bib` that BibTeX reads cleanly and the `.bbl` it gives, the PDF built from exactly those files, the Supporting Information as its own PDF, and `MANIFEST.txt`. The manifest says what each file is, what was checked, what the journal's author guidelines ask of a submission (with the day they were read) and what was not checked. Before anything is kept the files are copied alone into an empty folder and compiled there; a bundle that does not compile is an error that quotes the LaTeX log. The folder is one outside the paper; an earlier bundle there is replaced, and anything else in it, or a `.zip` of that name that an export did not make, stops the export before it starts.

JCTC, JCIM and Digital Discovery ship with Scriptorium: `scriptorium new PATH -d journal=jctc` (or `jcim`, `dd`) starts a paper for one, and `scriptorium journal use jctc` moves an existing paper to it. Any other journal is one you add yourself (below). In the manuscript's front matter, `graphical-abstract: figures/toc` names the graphic for the table of contents.

- **JCTC and JCIM** are typeset with the `achemso` class from your own LaTeX, in three layouts: `journal` (two columns), `submission` (the class's manuscript, one column and double spaced, which `export` sends) and `template`. The `template` layout is ACS's current LaTeX template (public domain, by achemso's author with ACS Publications): the plain `article` class with the `achemso` package for the references. (The template says of itself that ACS does not typeset accepted articles from LaTeX, so it does not try to look like a published paper.) `export --journal jctc --layout template` sends that one instead. Any other journal `achemso` knows is one command: `scriptorium journal add --acs ancac3`.
- **Digital Discovery** is typeset with Scriptorium's own layout in the manner of an RSC article: two columns with the title, authors and abstract across the page, addresses and notes under the first column (`journal`, which `export` sends), or one column and double spaced (`submission`). It uses nothing of RSC's and needs nothing installed; the reference style, `rsc.bst` from CTAN's `rsc` package, comes with Scriptorium unmodified under its LPPL licence and goes into the bundle. RSC's own logo and journal name head the page only if you have RSC's article template on your computer: `scriptorium template` says where to download it, and `scriptorium template rsc-article ~/Downloads/the-download.zip` keeps a copy in `~/.config/scriptorium/templates/`. The layout is not RSC's template and was not checked against RSC's author guidelines, which the bundle's manifest says too.

**What the publishers ask for.** The figure sizes, the figure formats and what is uploaded are the publishers' own, as read on 2026-11-12:

- **ACS** (the author guidelines every ACS journal shares, its page on LaTeX and its guidelines for the table of contents graphic): a one-column graphic is up to 240 pt wide and a two-column one up to 504 pt; a LaTeX manuscript is uploaded as a ZIP archive of the `.tex` and what it reads, with your own PDF beside it and the Supporting Information as a file of its own. So for an ACS journal the `.zip` holds the LaTeX file and what it reads, and nothing else; the PDFs are in the folder. The graphic for the table of contents is set on the last page under "For Table of Contents Only", as ACS asks.
- **RSC** (Digital Discovery's author guidelines): figures fit 8.3 cm or 17.1 cm; the template is optional, and an accepted article is typeset again in RSC's house style; a LaTeX manuscript goes with its PDF, in one ZIP of up to 20 files, so the `.zip` holds everything. The table of contents entry and separate figure files are asked for at revision.

JCIM's and Digital Discovery's own parts of the guidelines were read too, and their manifests quote them (a data availability statement, limits on length). JCTC's could not be: on that day ACS's page for the journal carried the shared rules and no text of its own, and its manifest says so. A journal you add yourself has its publisher's rules only. Guidelines change, so check the date in the manifest against the journal's page before you submit.

Nothing is ever installed into your LaTeX. A format that needs a package you lack names it and the `tlmgr install` line, and stops; `render --tex` still writes the LaTeX.

#### Journals of your own

```bash
scriptorium journal                                  # every journal: those that ship, yours, the paper's own file
scriptorium journal acs                              # every ACS journal your achemso class knows, with its code
scriptorium journal add --acs ancac3                 # ACS Nano, from achemso's own file for it
scriptorium journal add --rsc "Chemical Science"     # an RSC journal, by its name
scriptorium journal add --file nano.toml             # a definition you wrote
scriptorium journal add --extension ~/Downloads/elsevier          # a Quarto format extension you have
scriptorium journal add --extension quarto-journals/elsevier --fetch   # ... or one downloaded from GitHub
scriptorium journal use ancac3 [--figure-sizes]      # make it this paper's journal
scriptorium journal remove ancac3                    # take it out of your folder again
```

A journal is a small `.toml`: what it builds on (`extends = "acs"`: a publisher's figure sizes), its `name`, and a `[format]` table that says how it is typeset. Yours are kept in one folder for all your papers, `~/.config/scriptorium/journals/`, and a paper names one by its key (`journal = "ancac3"` in `scriptorium.toml`); a journal can also be a file in the paper itself (`journal = "nano.toml"`), which travels with it. Once added, a journal is in `scriptorium formats` with the others, and `render` and `export` take it by its key.

- **An ACS journal** (`--acs`): `achemso` keeps a file for every journal it knows, which says the journal's name, whether its sections are numbered and which kinds of manuscript it takes. `scriptorium journal acs` lists them (74 in achemso 3.14) and `add --acs CODE` writes the definition from that file: `kind = "achemso"`, `code = "ancac3"`. It gets all three ACS layouts.
- **An RSC journal** (`--rsc`): every RSC journal is set in the same RSC-style layout, so the definition records the name: `kind = "rsc"`.
- **Any other journal** (`--extension`): through a Quarto format extension, which is how Quarto packages a journal's template (`kind = "quarto"`, with the `extension` and the format `to` render, such as `elsevier-pdf`). Give the folder that holds it; a copy is kept beside the definition and put into the render when it is needed. With `--fetch`, and only then, `org/name` is downloaded from GitHub by `quarto add`. An extension runs code of its own when the paper is rendered with it, so add only one you trust. The layout is the extension's, not Scriptorium's: `export` still gathers the LaTeX Quarto wrote, the files it reads, the `.bib` and the PDF, and compiles them on their own, but a bundle that does not compile that way is kept, with the PDF Quarto built, and its manifest says what could not be proved. Quarto is told to install nothing into your LaTeX here too.
- **A definition you wrote** (`--file`) is checked before it is kept.

A definition that cannot be used (no `code`, a `kind` Scriptorium does not know, an `extends` that is not there, a code your achemso does not have, an extension that has gone) is never dropped from a list: `scriptorium journal` and `scriptorium formats` show it with what is wrong, and `render` and `export` answer with the same words. So does a paper that names a journal this computer does not have, such as a coauthor's own: its other formats are listed as usual.

`journal use` writes the one line `journal = "..."` into the paper's `scriptorium.toml` and nothing else. The paper's figure cells read their figure sizes from the paper's own `[journal_profile]` table, so those do not follow by themselves: `use` says where they differ from the new journal's, and `--figure-sizes` writes the journal's into that table as well (sizes kept as an inline table, `figure = {…}`, are not rewritten: it says so, and they are changed by hand). Figures already drawn keep their size until their cells run again.

### Taking comments in

`scriptorium intake` makes a round of numbered comments (`WJ1.01`, ...) from whatever came back, each anchored to the source line it is about, at the commit the coauthor read:

- **An annotated PDF**: highlights with their notes, sticky notes, strike-outs, carets, reply threads; a crop of each.
- **Word files** sent back (`manuscript.docx SI.docx`): each comment with the words it marks and its replies, and the tracked changes grouped into one *suggestion* per sentence, the sentence as sent and as they would have it (`scriptorium ledger show WJ1.04` shows both).
- **Google Docs** (`--gdoc --from WJ`, or the Docs' links): their comments with replies, and their suggested edits (read from the Doc's Word export). Your own comments in their Doc are left out.

Word and Google copies have no pages, so the table's *p.* column is blank for them. Each comment is anchored within its own document (manuscript or SI). Rounds from before Phase 5 load as they are; `scriptorium ledger migrate` rewrites them in the current ledger format.

### Responding to comments

`scriptorium respond WJ1` writes the reply package into the round's folder:

- `response.md` and `response.docx` (landscape, ruled): one row per comment, in document order, with its ID, the page in the version they read, the section, their comment and the passage it is on, your response, its status, and where the change is now (`diff p. 5, l. 12`);
- `diff.pdf`: every change since the version they read, manuscript and SI, with each comment's ID in the right margin beside its passage, red while open and green once resolved;
- `replied.pdf` (for a PDF round): their own PDF, each comment numbered and your response threaded under it as a reply, signed with the paper's first author (`--author` to change it).

Run it again after changing replies: if the text has not changed since, the diff is reused and only the IDs' colours are redrawn, which takes a second. When several coauthors commented on the same version, it also writes `reviews/responses-<date>.md` (and `.docx`), one table of everyone's comments with one diff carrying all their IDs; `scriptorium respond 2026-11-05` writes just that.

### Publishing to Google Docs

`scriptorium publish WJ1` runs `respond`, then uploads the diff PDF and the table (converted to a Google Doc that links the diff) into a Drive folder made for the paper. The Doc's ID is kept in the ledger, so each later publish replaces its text in place: same link, earlier versions in Google's version history. The ledger stays the record; nothing is read back from the Doc. `--share` gives the reviewer access as a commenter (their email comes from `_authors.yml` or `[coauthors.WJ] email = ...`) and Google emails them the link; `--dry-run` shows what would be uploaded and shared.

It needs Scriptorium installed with its `[google]` part (Google's own `google-api-python-client` and `google-auth-oauthlib`), and a Google OAuth client of your own, made once:

1. In [Google Cloud Console](https://console.cloud.google.com), create a project and turn on the Google Drive API.
2. Set up the OAuth consent screen (External; add yourself as a test user).
3. Create an OAuth client of type **Desktop app** and download its JSON.
4. `scriptorium google login --client ~/Downloads/client_secret_....json`, then `scriptorium google check`.

Scriptorium asks only for the `drive.file` scope, so it can see and change the files it made and nothing else in your Drive. The sign-in is kept in `~/.config/scriptorium/google.json`, readable by you only, never in a paper. `google check` makes a throwaway Doc, replaces its text in place, reads it back and bins it: the one behaviour publishing relies on. While the consent screen is in Testing, Google ends the sign-in after 7 days; log in again, or set the app to In production (drive.file is one of the scopes Google classes as non-sensitive).

### Papers set up with manuscript-kit

They keep working as they are. A legacy `manuscript-kit.toml` is read like `scriptorium.toml`, its working folder stays `.manuscript-kit/`, and PDFs stamped `manuscript-kit build <sha>` are still recognised at intake. To move a paper over, rename the config to `scriptorium.toml`, add `.scriptorium/` to `.gitignore`, and change `manuscript-kit.toml` to `scriptorium.toml` in each section's setup cell.

## Develop

```bash
uv sync
uv run pytest -m "not e2e"                                     # seconds: no Quarto, LaTeX or network
SCRIPTORIUM_TEST_PYTHON=/path/to/kernel/python uv run pytest   # plus a review round, the figure tools and a fresh scaffold, end to end
```

The end-to-end tests skip themselves when Quarto, LaTeX, latexdiff, uv or a kernel Python with matplotlib, pandas and jupyter-cache is missing. The scaffold test builds a paper environment with `uv sync`, so it needs uv's cache or a network.

The paper template is `src/scriptorium/data/template/` (Copier, with `[[ ]]` and `[% %]` as its Jinja delimiters so Quarto's `{{< >}}` shortcodes pass through). Its questions are in `src/scriptorium/data/questions.yml`.

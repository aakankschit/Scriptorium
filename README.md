# Scriptorium

A tool for the lead author of a scientific paper written in Quarto. It covers three jobs:

- **Figures next to the prose.** Each figure is a code cell in its section partial (`sections/_results.qmd`), drawn from a small summary table, sized to the journal's columns and exported for submission.
- **Versions sent to coauthors.** Every copy you send is rendered with its commit stamped on each page, kept with its `.tex`, tagged and recorded. Each coauthor's diff, manuscript and SI, is built against exactly the version they last read, and `scriptorium status` shows who has which version and whose comments are back.
- **Their comments, worked through.** An annotated PDF becomes a ledger of numbered comments (`WJ3.08`), each anchored to the source line it is about. You record a status and a reply for each one, and `scriptorium respond` gives the reply package: a table of every comment and your response (markdown and Word), a diff PDF with comment IDs in the margin, and their PDF with your replies threaded in. `scriptorium publish` puts the table in a Google Doc, updated in place each time.

Scriptorium grew out of the `manuscript-kit` Claude Code plugin. The tools are now one Python package with a single `scriptorium` command; the Claude Code plugin in [`plugin/`](plugin/README.md), which handles the judgment-heavy steps (triage, drafting replies, porting figures), is a thin layer over it. See [docs/plan.md](docs/plan.md) for the design and the roadmap.

## Install

The `[google]` part adds Google's client libraries, for publishing to Google Docs; leave it off (`uv tool install ~/Desktop/Scriptorium`) if you won't. You need Python 3.11+, [uv](https://docs.astral.sh/uv/), Quarto, a LaTeX install with LuaLaTeX and `latexdiff` (TinyTeX: `tlmgr install latexdiff`), git, and [Git LFS](https://git-lfs.com). poppler (`pdftotext`, `pdfimages`) is optional; `scriptorium fig check` uses it.

```bash
uv tool install "$HOME/Desktop/Scriptorium[google]"   # or: uv tool install "scriptorium[google] @ git+https://github.com/<you>/Scriptorium"
scriptorium --help
```

### With Claude Code

The plugin in `plugin/` adds skills and agents for the steps that need judgment (sending a round, taking comments in and triaging them, working through them with drafted rewrites, the reply, figures as cells) and a `/comments` pane:

```bash
claude plugin marketplace add ~/Desktop/Scriptorium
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

# Scriptorium

A tool for the lead author of a scientific paper written in Quarto. It covers three jobs:

- **Figures next to the prose.** Each figure is a code cell in its section partial (`sections/_results.qmd`), drawn from a small summary table, sized to the journal's columns and exported for submission.
- **Versions sent to coauthors.** Every copy you send is rendered with its commit stamped on each page and kept with its `.tex`. Each coauthor's diff is built against exactly the version they read.
- **Their comments, worked through.** An annotated PDF becomes a ledger of numbered comments (`WJ3.08`), each anchored to the source line it is about. You record a status and a reply for each one, and get a reply package back: a diff PDF with comment IDs in the margin, a response letter, and their PDF with your replies threaded in.

Scriptorium grew out of the `manuscript-kit` Claude Code plugin. The tools are now one Python package with a single `scriptorium` command; the Claude Code plugin, which handles the judgment-heavy steps (triage, drafting replies, porting figures), becomes a thin layer over it. See [docs/plan.md](docs/plan.md) for the design and the roadmap.

## Install

You need Python 3.11+, [uv](https://docs.astral.sh/uv/), Quarto, a LaTeX install with LuaLaTeX and `latexdiff` (TinyTeX: `tlmgr install latexdiff`), git, and [Git LFS](https://git-lfs.com). poppler (`pdftotext`, `pdfimages`) is optional; `scriptorium fig check` uses it.

```bash
uv tool install ~/Desktop/Scriptorium      # or: uv tool install git+https://github.com/<you>/Scriptorium
scriptorium --help
```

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

scriptorium send                                    # the stamped PDF to send (commit first)
scriptorium intake ~/Downloads/annotated.pdf --reviewer "Ada Reviewer"
scriptorium ledger list --open
scriptorium ledger set AR1.03 --status applied --response "Now gives the unit."
scriptorium diff AR1                                # changes since the version she read, IDs in the margin
scriptorium ledger letter AR1                       # response.md
scriptorium reply-pdf AR1                           # her PDF with your replies threaded in
```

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

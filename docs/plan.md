# Scriptorium: a manuscript tool for a lead author

## Context

The manuscript-kit plugin (`~/Desktop/manuscript-kit`, 5 commits, v0.1.0) already does the hard part of review rounds:
- reads annotated PDFs into a ledger of numbered comments (`JS3.01`) tied to `.qmd` lines;
- builds latexdiff PDFs with comment IDs in the margin;
- writes response letters;
- runs figure code cells.

It is a loose set of scripts (`sys.path` imports, no package, no single entry point). It relies on a separate scaffolding skill (`~/.claude/skills/manuscript-init`), and that skill's template doesn't even pass the kit's own `doctor`.

TACTICS-ROCS-manuscript shows the friction:
- **Figures:** made by about 20 ad hoc scripts, with no cells and no record of which script made which figure.
- **Data:** large files sit in plain git, with no LFS.
- **Review rounds:** five different formats, and no tag when a version is sent, so "the version a coauthor read" is a bare or dirty SHA.
- **Coauthors:** no record of who has read what.
- **Duplication:** author metadata is repeated in `manuscript.qmd` and `SI.qmd`.
- **Diffs:** the diff covers the manuscript only, not the SI.

**Goal:** one installable tool, Scriptorium, for a single lead author:
1. `scriptorium new` scaffolds a Copier-based paper repo: per-section `.qmd` partials with figure code cells next to the prose, data in Git LFS, and a pinned Python env.
2. `scriptorium send` tags and snapshots each version sent to coauthors.
3. Coauthor feedback is taken in from annotated PDFs, Google Doc comments or Word comments.
4. Each coauthor gets a diff against the version *they* read, plus a markdown table of comments and responses, published one-way to a Google Doc.

The Claude Code plugin becomes a thin layer over the CLI for the judgment steps: anchoring uncertain comments, triage, drafting replies, porting figures.

## Decisions (settled)

- **Feedback channels:** annotated PDF, Google Doc comments, Word (.docx) comments.
- **Google Docs:** one-way publish of response tables, updated in place. The git ledger stays the source of truth.
- **Google auth:** Google API in the CLI with the user's own OAuth client, scope `drive.file` only. The token is kept in `~/.config/scriptorium/`, never in a repo.
- **Template:** Copier, for `copier update`. Custom Jinja delimiters `[[ ]]` / `[% %]` and `_templates_suffix: .jinja` leave Quarto's `{{< include >}}` untouched.
- **Shape:** Python package with a single CLI is the core; the Claude plugin calls the CLI.
- **Out of the core:** personal and lab tooling (Heptabase, Zotero group 5600018, Mobley style guide, dissertation-sync) stays in `~/.claude`.
- **Install:** `uv tool install scriptorium`, then later `pipx` / PyPI.

## Scriptorium repo layout

```
Scriptorium/
├── pyproject.toml              # package `scriptorium`, console script `scriptorium`; extras: [google]
├── copier.yml                  # Copier entry point for git sources (what `update` merges from);
│                               # includes src/scriptorium/data/questions.yml, _subdirectory → data/template
├── src/scriptorium/
│   ├── cli.py                  # single argparse entrypoint, subcommand groups
│   ├── config.py               # ← kitconfig.py (scriptorium.toml; walks up from cwd)
│   ├── project.py              # ONE include-walk/root-finder (replaces 5 copies)
│   ├── scaffold.py             # wraps copier: new / update
│   ├── doctor.py               # ← kit.py doctor + LFS, env, secrets, large-file checks
│   ├── figures/                # ← qmdcells.py, run_cell.py, figdiff.py, figcheck.py; figlib template
│   ├── review/
│   │   ├── intake.py           # ← review.py intake core (IDs, anchoring, carry-forward)
│   │   ├── sources/pdf.py      # ← review.py PDF annotation reader (PyMuPDF)
│   │   ├── sources/docx.py     # NEW: Word comments + tracked changes → RawComment
│   │   ├── sources/gdoc.py     # NEW: Drive comments (quotedFileContent) → RawComment
│   │   ├── ledger.py           # ← ledger.py (schema 1 → 2, see below)
│   │   ├── respond.py          # ← ledger.py letter + review.py reply-pdf + NEW table/docx
│   │   └── sends.py            # NEW: send registry, tags, per-coauthor baselines
│   ├── diff/texdiff.py         # ← texdiff.py + review.py diff, generalised (--since/--for)
│   ├── publish/gdocs.py        # NEW: OAuth login, upload-with-conversion, update in place, share
│   └── data/                   # package data, also the bundled Copier template (offline `new`)
│       ├── copier.yml, questions.yml   # bundled entry point + the questions both entry points share
│       ├── template/           # the paper repo template (below)
│       ├── profiles/*.toml     # ← profiles/ (rsc, acs, generic), dotted keys so the template can include them
│       ├── csl/                # RSC and ACS citation styles
│       └── figlib.py           # single source: `init` copies it, the template includes it
├── plugin/                     # Claude Code plugin (← manuscript-kit agents/, skills/, hooks/)
│   ├── .claude-plugin/plugin.json
│   ├── skills/  review-intake, review-walk, qmd-figure, send-round, respond
│   ├── agents/  comment-reader, triager, drafter, ledger-keeper, figure-porter, render-checker
│   └── hooks/   register.tsx (pane; reads config root/reviews_dir instead of hard-coded paths)
├── .claude-plugin/marketplace.json   # points at ./plugin
└── tests/                      # pytest; fixture-paper; markers quarto/latex/google
```

## Paper repo template (what `scriptorium new my-paper` produces)

```
my-paper/
├── scriptorium.toml        # journal profile, reviews_dir, python, coauthor overrides (initials, channel), gdrive folder
├── _quarto.yml             # execute: cache: true, echo/warning false; keep-tex; metadata-files: [_authors.yml];
│                           # default-image-extension; number-sections + @sec- refs (no hand numbering)
├── _authors.yml            # SINGLE author/affiliation source shared by manuscript + SI (Quarto author schema w/ email)
├── manuscript.qmd          # YAML (title, abstract) + {{< include sections/_*.qmd >}} only
├── SI.qmd                  # includes sections/si/_*.qmd
├── sections/               # _introduction, _methods, _results, _discussion, _conclusion, _backmatter
│   │                       # each partial with figures has a setup cell; _results has a worked figure-cell example
│   └── si/
├── code/
│   ├── figlib.py           # paper-owned copy (load / size / export, journal rcParams)
│   └── pipeline/           # heavy compute → data/processed (cells only plot)
├── data/
│   ├── processed/          # small tables the cells read (LFS for parquet/feather/h5)
│   └── raw/                # README + fetch script stub (Zenodo DOI) for anything too big for LFS
├── figures/                # cell exports (LFS); figures/static/ for BioRender etc. + licenses/
├── reviews/                # sent/ snapshots, sends.json, one dir per round (ledger)
├── tex/                    # preprint.tex (running head from metadata, not hard-coded), before-body.tex
├── pyproject.toml + uv.lock   # the PAPER's env (jupyter, jupyter-cache, matplotlib, pandas, pyarrow + science deps)
├── .gitattributes          # LFS patterns (data/**/*.parquet, figures/**/*.{png,pdf,tiff}, figures/static/**, reviews/**/*.pdf)
├── .gitignore              # _output (except the PDFs), caches, AND secrets: .mcp.json, .codex/, .claude/settings.local.json, .env
├── CLAUDE.md, AGENTS.md    # rendered from ONE shared template block, so they can't drift apart
├── STATUS.md, _outline.qmd
└── .copier-answers.yml
```

The template is derived from `~/.claude/skills/manuscript-init/template/`, with the personal defaults removed:
- PI and affiliation become Copier questions;
- RSC and docking comments are dropped from `tex/preprint.tex`;
- Zenodo, marimo and "Channel A" lines are dropped from the gitignore.

`kit.py init`'s edits are applied rather than printed, so a fresh scaffold passes `scriptorium doctor`.

**Copier questions:**
- title, short_title, slug
- journal (rsc / acs / generic): sets the CSL and figure widths, and wires up the currently unused profile `csl` key
- lead author name, email, ORCID, affiliation
- include_si
- python version
- use_lfs (default yes)

**Two environments.** The tool runs in its own uv-tool env. Figure cells run in the paper's `.venv`, using the config's `python` key and the `QUARTO_PYTHON` setting already in `texdiff.quarto_env`.

**What goes in LFS.**
- In LFS: figure exports, static art, parquet tables and review PDFs.
- Not in LFS: multi-GB raw data. It goes external with a fetch script, and `doctor` warns on any file over 50 MB that isn't in LFS.

## Review lifecycle

1. **`scriptorium send --to JS,JD [--formats pdf,docx,gdoc] [--share]`**
   - Refuses a dirty tree, ignoring `reviews/`. This reuses `kit.py review-build`.
   - Renders the stamped manuscript PDF and SI PDF, plus the `.tex`.
   - Optionally renders a stamped `.docx` (stamp in the document properties) and uploads it as a Google Doc.
   - Creates an annotated tag `sent/2026-11-01` that lists the recipients.
   - Writes `reviews/sent/<date>_<sha>/` and appends to `reviews/sends.json` (commit, tag, recipients, file sha256s, gdoc IDs).
   - For each recipient who has read an earlier version, also builds `diff-for-<initials>.pdf` against *their* last version.
   - Sharing on Drive happens only with an explicit `--share`.
   - Coauthors annotate the clean PDF, which avoids the diff-artifact comments seen in the JD2 round.
2. **`scriptorium intake <annotated.pdf | reply.docx | gdoc-url> --from JS`**
   - Each source adapter returns a `RawComment` with: quote, comment, author, created, replies, insert/delete hint, optional page and rect.
   - Everything then goes through the existing pipeline: IDs, fuzzy anchoring, carry-forward, duplicates, crops when a page exists.
   - The baseline comes from the PDF stamp, the docx property, or the gdoc ID recorded in `sends.json`.
3. **Triage and walk** (Claude plugin, unchanged): the triager, comment-reader, drafter and review-walk skill write to the ledger.
4. **`scriptorium respond JS3`**
   - Builds the diff against that round's baseline, with margin IDs, manuscript and SI.
   - Writes `response.md`, a **comment/response table**: `| ID | Their p. | Section | Comment (quote) | Response | Status | Now at |`. The existing narrative letter stays available.
   - Writes `response.docx` via `quarto pandoc`.
   - Writes `replied.pdf` for PDF rounds.
   - Also writes `reviews/responses-<send>.md`, combining every coauthor who reviewed the same send.
5. **`scriptorium publish JS3 --gdocs [--share]`**
   - Converts the HTML or docx into a Google Doc using Drive upload-with-conversion.
   - Stores the doc ID in the round, so later publishes update the same Doc in place.
   - Uploads the diff PDF next to the Doc and links it from the Doc.
6. **`scriptorium status`** shows a grid of coauthors × sends (sent / returned / open / closed), so it's clear who hasn't reviewed which version. The pane shows the same summary.

**Ledger schema 2** (with a migrator from schema 1):
- `page`, `rect` and `crop` become optional;
- `source: pdf | docx | gdoc` and `source_ref` (annotation xref, comment ID) are added;
- the round gets `send_id` (pointing into `sends.json`) and `publish{gdoc_id, url, published_at}`.

## CLI map (old → new)

| New | From |
|---|---|
| `new`, `update` | manuscript-init `init_manuscript.py` → Copier |
| `doctor`, `preview` | `kit.py doctor`, `kit.py preview` |
| `fig list\|run\|diff\|check` | `run_cell.py`, `figdiff.py`, `figcheck.py` |
| `send` | `kit.py review-build` + new send registry |
| `intake` | `review.py intake` + docx/gdoc adapters |
| `ledger summary\|list\|show\|set\|link\|anchor\|groups\|view\|locate` | `ledger.py`, `review.py locate` |
| `diff [--since REF \| --for JS \| --round JS3]` | `review.py diff` (no longer needs a round) |
| `respond` | `ledger.py letter` + `review.py reply-pdf` + table/docx |
| `publish`, `google login` | new |
| `status` | new |

## Phases

Each phase is one commit or PR, and I'll check in with you between phases.

1. **Package and port, no behaviour change.**
   - Copy the manuscript-kit scripts into `src/scriptorium/`. The first commit message cites `manuscript-kit@5e9d8e4`.
   - Add `pyproject.toml` and `cli.py`, and merge the five include-walk copies into `project.py`.
   - Fix the `tomllib`/`requires-python` mismatch: require 3.11 or newer.
   - Turn `tests/test_review.py` and `tests/test_figures.py` into pytest, with markers that skip when Quarto or LaTeX is missing.
   - Done when the existing end-to-end tests pass through the new CLI.
2. **Template.** *(done: branch `phase-2-template`)*
   - `copier.yml` plus `template/`, `scaffold.py` (`new`, `update`), and doctor checks for LFS, env, secrets and large files.
   - As built: the template lives in the package (`src/scriptorium/data/template/`) so it ships in the wheel; the root `copier.yml` points into it for git sources. Journal profiles, CSLs and figlib each have one source, pulled in by Jinja includes.
   - Done when a fresh scaffold passes doctor and renders a PDF that includes the example figure cell.
3. **Sends and per-coauthor diffs.** *(done: branch `phase-3-sends`)*
   - `sends.py`, tags, `diff --since/--for`, SI included in diffs, `status`.
   - As built: one review PDF per send (manuscript, then SI, bookmarked), stamped by PyMuPDF after rendering rather than through Quarto's `-H`, which replaced each paper's own `include-in-header`. The record is committed; the tag points at the text sent. "Same version" means the same text outside `reviews/`, since recording a send is itself a commit. Renders of clean commits are cached in `.scriptorium/tex/` as baselines. `intake --from JS` takes the name from `_authors.yml` or `[coauthors]`. `--formats docx,gdoc` and `--share` move to Phases 4 and 5, beside the intake and publish code they serve.
4. **Responses and Google publish.** *(done: branch `phase-4-respond`; `scriptorium google check` passed on a real account on 2026-11-08: a Doc made from Word, updated in place with the same ID and link, its text replaced)*
   - Comment/response table, combined send table, docx output.
   - `publish/gdocs.py` with `google login` and in-place updates.
   - As built: `respond ROUND` writes `response.md` (columns `ID | p. | Section | Comment | Response | Status | Now at`), `response.docx` (Quarto's pandoc; landscape, ruled, columns scaled to the page), `diff.pdf` and `replied.pdf`, signed with the first author. The narrative letter moved to `letter.md`. `diff` was split into a plain latexdiff build, cached in `.scriptorium/diff/` under the baseline `.tex`, the version and the text, and the margin IDs drawn on a copy, so `respond` after `diff`, or for a second reviewer of the same send, reuses the build and only recolours the IDs. When several rounds came back on one send, `reviews/responses-<send>.md/.docx/-diff.pdf` combine them; `respond <send>` writes just that. Google: `gdocs.py` (one flat module, like the rest) uses Google's client libraries (`google-api-python-client` for Drive, `google-auth-oauthlib`'s installed-app flow for sign-in, PKCE and a loopback redirect), installed as the optional `[google]` extra; without it, Google commands say how to install it and `publish --dry-run` still works. Uploads are resumable, so diff PDFs larger than Drive's 5 MB one-shot upload size go up too. Each paper gets its own Drive folder (with `drive.file`, Scriptorium cannot see folders it did not make); doc and PDF IDs live in `comments.json` (round) or `sends.json` (send). `publish` runs `respond` first; `--share` checks every email before uploading anything. `google check` is the spike from the risks list, packaged: make a Doc from Word, update it in place, read it back, bin it. `send --formats docx,gdoc` and `send --share` move to Phase 5, with the docx/gdoc intake they feed.
5. **Intake adapters.** *(done: branch `phase-5-intake`; Google side verified only against the stand-in so far)*
   - `sources/docx.py`: `word/comments.xml` with `commentRangeStart/End` gives the quote; `w:ins`/`w:del` become insert/delete comments.
   - `sources/gdoc.py`: Drive `comments.list` with `quotedFileContent`. Suggested edits through the Docs API come later, as a stretch goal.
   - Ledger schema 2 plus the migrator.
   - As built: `wordfile.py` (flat, like the rest) reads Word comments with their ranges, replies (`commentsExtended.xml` threads) and done state, and tracked changes (`w:ins`, `w:del`, moves). Tracked changes are grouped per author and sentence into one *Suggestion* comment carrying `suggestion: {old, new}`, not one comment per insertion or deletion: Word records every keystroke, and a coauthor means a sentence. `send --formats docx` renders each document with `quarto render --to docx` and stamps it in custom document properties (`scriptorium-build/-send/-document`); an unstamped file is matched by its name, else anchored against the working tree. `send --formats gdoc` uploads each document as a Google Doc for each coauthor (their own copy, like a PDF, so intake needs no guessing at Google display names), plus their diff PDF; `--share` makes them commenters with one email listing every link, and checks every email before rendering. `intake --gdoc --from JS` (or the Docs' links) reads comments from Drive's `comments.list` and places each in the Doc's Word export by its quoted text; suggested edits come from that export's tracked changes, so no Docs API is needed. Your own top-level comments in their Doc are skipped. Each Word or Google comment is anchored within its own document's source files. Intake is one pipeline for every source (`open_round`, `number`, `record`, `report`). Schema 2: rounds gain `source`, `send_id`, `files`; comments gain `source_ref` (and `document`, `suggestion`); `page`, `rect`, `crop` are null without pages. Schema 1 upgrades on load; `ledger migrate` writes it out with `send_id` from the registry. Not yet seen against real Google: whether Drive's Word export carries suggestions as tracked changes, and Drive's 10 MB export cap (an export-link fallback is in place, untested).
6. **Plugin.** *(done: branch `phase-6-plugin`)*
   - Point the skills, agents and pane at the `scriptorium` CLI. A SessionStart hook checks that the CLI is installed.
   - New skills: `send-round` and `respond`.
   - Then uninstall the old `manuscript-kit@manuscript-kit` plugin so the skills aren't duplicated.
   - As built: `plugin/` (marketplace at the repository root, `.claude-plugin/marketplace.json`). Every skill and agent calls the `scriptorium` command; none reaches into the package's files. Skills: `send-round` and `respond` (new), `review-intake` (PDF, Word and Google Docs), `review-walk` (suggested edits adopted with the source's markup put back), `qmd-figure`. The six agents keep their models; `comment-reader` and `triager` know Word and Google comments have no crop or page, and `triager` turns a suggestion into an exact proposal only when its change is plain text in the source line. The pane finds the paper by `scriptorium.toml` in the session's folder or above, reads its `root` and `reviews_dir`, shows a Word or Google comment's document and suggested edit, sets statuses with `scriptorium ledger set` in the paper's folder, and, where the CLI does not answer, says how to install it (the session-start check). 10 pane tests (`claude plugin test plugin`), terminal and desktop.
7. **Pilot on TACTICS-ROCS, on a branch.**
   - Add `scriptorium.toml` and `_authors.yml`.
   - Track figures and processed data in LFS **going forward only**: no `git lfs migrate`, no history rewrite.
   - Port 2–3 figures to cells with figure-porter.
   - Bring the older hand-written rounds in through ledger-keeper.
   - Run one send → intake → respond → publish cycle.
   - Needs your OK first: about three months of uncommitted review work has to be committed beforehand.

## Reuse (don't rewrite)

- **Anchoring and IDs:** `review.py` intake, `initials_of` (:576), ID assignment (:709), `baseline_tex` (:875), `DiffText` (:939), and `cmd_diff` (:1027).
- **Diff build:** `texdiff.render` (:116) and `texdiff.build` (:135), with the colour preamble (:34) and the lineno patch (:56).
- **Ledger:** `ledger.py` `write_view` (:211), `cmd_letter` (:452), `section_title` (:441), `source_hash` (:95), and the status and kind vocabularies (:35-39).
- **Figures:** `qmdcells.cells` (:41), `run_cell` DRIVER (:33), `figcheck.main` (:61), and `templates/figlib.py`.
- **Config:** `kitconfig.load` (:78) and `find_repo` (:50).
- **Template sources:** `~/.claude/skills/manuscript-init/template/` and `.../review-diff/scripts/diff-preamble.tex`. The review-diff skill is superseded; retire it after Phase 6.

## Risks and things to check early

- **Google Doc updates.** Check that Drive `files.update` with an HTML or docx media upload replaces a Google Doc's content in place. Fallback: the Docs API, clearing and re-inserting with `batchUpdate`. Do a 30-minute spike at the start of Phase 4.
- **Docx anchoring.** docx and gdoc text comes from the same `.qmd` through Pandoc, so fuzzy anchoring should beat PDF. Verify on fixtures that the `rapidfuzz` thresholds still hold.
- **Kit's no-freeze rule.** The kit forbids `freeze:`. Keep that rule; coauthors get PDFs and don't render.
- **LFS limits.** GitHub's free LFS tier is 1 GB storage and 1 GB of bandwidth a month. `doctor` reports the LFS total.
- **Personal skills.** Your writing skills (draft-section, paper-todo, style-lint, citation-check) write to `manuscript.qmd`, not `sections/`. They are outside this repo, so I'll flag it and not change them.
- **Secrets.** Your Zotero API key is in plaintext in `TACTICS-ROCS-manuscript/.codex/config.toml`, which is not gitignored. Add it to `.gitignore` (and consider rotating the key). The template ignores these paths by default.

## Verification

- `uv run pytest`: unit tests (adapters on generated docx and gdoc-JSON fixtures, the send registry, table rendering, the schema migrator) plus the ported end-to-end review and figure tests, which skip without Quarto or LaTeX.
- **Scaffold round trip:**
  1. `scriptorium new $SCRATCH/demo-paper --defaults`
  2. `cd` into it and `uv sync`
  3. `scriptorium doctor` (clean)
  4. `quarto render` (PDF includes the example cell figure)
  5. change the template, `scriptorium update`, and confirm the change merges in
- **Review round trip** in the scaffolded paper:
  1. `send --to AB`
  2. annotate the PDF with `tests/make_annotations.py`
  3. `intake --from AB`
  4. `ledger set`
  5. edit a section, `respond AB1`
  6. check `diff.pdf` shows blue/red changes and margin IDs, and `response.md` has the table columns
- **Google:** a manual test against a throwaway Drive folder: `google login`, `publish AB1 --gdocs`, republish, and confirm the same doc ID with updated content. Plus `intake <gdoc-url>` on a Doc with two test comments.
- **Plugin:** `claude plugin test plugin/` (the pane test), then in a session run `/comments` and `review-walk AB1.01` against the demo paper.

## Follow-ups (after the pilot)

Found while explaining the system, left until the pilot shows what matters:

- `respond` and `diff` use each comment's line as last saved; only intake and `scriptorium locate` refresh it. After edits without `locate`, *Now at* can be stale and a margin ID can sit beside the wrong sentence. Run `locate` first in both (the `respond` and `review-walk` skills already do).
- Pilot (TACTICS-ROCS, 2026-11-08): `scriptorium locate` skips closed comments unless given `--all`, so an applied comment's *Now at* is never refreshed; and *Now at* for an anchor whose sentence is `gone` shows the old (possibly deleted) file and line, where it should say removed (JS3.13, on the deleted Limitations section).
- Pilot: rounds from before Scriptorium have no exact baseline when the draft sent was never committed. JD2 records the last commit (3 August) as `sent`, a guess made at intake, and a diff from it would be headed "the version reviewed". Such rounds need their baseline marked approximate (and the legend to say "since <commit>"), or no diff.
- Google rounds: answer in the coauthor's own Doc, a reply under each comment (resolving the applied ones), the Google counterpart of `replied.pdf`. The comment IDs are already in the ledger (`source_ref`).
- Pilot, fixed: `/comments` drew no pane for a PDF round with page crops (every JD2 comment). The render hook unpacked the crop size as `const [w, h]`, and that `h` hid JSX's factory, so drawing the crop threw `h is not a function`. Renamed; the pane test now covers a comment with a crop (its fake paper moved from `/home/me/paper` to `/Users/me/paper`, as the engine treats `/home/...` on macOS as a network mount and won't draw an image from it).
- Pilot: below 110 columns (fullscreen) the pane is a short box above the prompt, so it shows the selected comment and cuts off the list under it. Ask for more `rows`, or put the list first when the pane is inline (`placement` on the Pane props).
- Pilot, fixed: after `f` sent a comment to Claude, the keyboard went back to the prompt, so the next `f` was typed to Claude as a message. The pane's hotkeys only work while it has the keyboard (ctrl+x tab, or a click; Esc gives it back). The pane now says so when it lacks the keyboard, and `f` no longer waits on Claude: a fix pressed while Claude works is queued and starts when Claude is free.

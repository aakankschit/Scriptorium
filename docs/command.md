# The `scriptorium` command

## Review and template windows

Open your paper in the desktop app to use these windows. The last column gives the equivalent commands if you prefer a terminal.

| In the desktop app | What you can do | Optional terminal route |
| --- | --- | --- |
| **Review › Send a Version…** | Prepare a stamped PDF and optional Word or Google Docs copies for selected coauthors. | `scriptorium send` |
| **Review › Who Has What** | See who received each version and whose review came back. | `scriptorium status` |
| **Review › Import Review…** | Import annotations from a PDF, comments and tracked changes from Word, or comments and suggestions from Google Docs. | `scriptorium intake` |
| **Review › Show Reply → Export reply…** | Write Word and Markdown response tables and add replies to the reviewer’s original PDF for PDF rounds. | `scriptorium respond ROUND --no-diff`, or `scriptorium reply-pdf ROUND` for the answered PDF alone |
| **Review › Build the Diff** | Compare the revised paper with the version the reviewer read. | `scriptorium respond ROUND` includes the diff with the reply package. |
| **File › Open from GitHub…** | Sign in to GitHub and copy a paper's repository to your computer. | `scriptorium github login`, `github repos`, `github clone` |
| **Review › Submit Comments as Issues…** | Send drafted comments to GitHub as issues. | none: the app only |
| **History › Get the Latest…** | Bring in the versions coauthors pushed. | `scriptorium history get-latest` |
| **File › Update Paper Template…** | Preview changes, save a backup version and see which files need a conflict resolved. | `scriptorium update` |

## Install the optional command

The desktop installer keeps its backend inside the app. For a separate `scriptorium` command in Terminal or PowerShell, install uv and run the commands below. [Install uv](https://docs.astral.sh/uv/getting-started/installation/)

```sh
uv tool install "scriptorium[google] @ git+https://github.com/aakankschit/Scriptorium.git"
uv tool update-shell
```

Open a new shell and run `scriptorium --help`.

Run `scriptorium doctor --system` from any folder to check Quarto, LuaLaTeX, `latexdiff`, uv, Git, Git LFS, and whether Poppler and the assistant CLIs are available. The check gives installation hints for your system.

## Agents and checks

These commands use the CLI from `main`. Run them in the unzipped [sample paper](demo/spectra.zip?raw=1) folder. The [Methods Reviewer](custom-agents.md) lives in `agents/methods-reviewer.md`.

```sh
scriptorium agent list
scriptorium agent rules
scriptorium agent show methods-reviewer
scriptorium agent prompt methods-reviewer --compact
scriptorium agent validate
scriptorium check manuscript.qmd --agent methods-reviewer --json
```

`agent prompt` prints the role’s instructions, rules and selected paper context. Review the text before passing it to an external assistant. `check` runs locally without calling a model. The sample role checks citation keys and unfinished TODO markers.

To start a role of your own, copy the critic into the paper and edit `agents/lab-critic.md`.

```sh
scriptorium agent new lab-critic --from critic --scope paper
scriptorium agent validate
```

Use `--scope personal` to make the copy available to all your papers on this computer. For scripts, add `--json` to `agent list`, `agent show`, `agent prompt` or `agent validate`.

## Start a paper

```sh
scriptorium new my-paper                            # asks for title, journal, authors; --defaults to skip
cd my-paper
scriptorium doctor                                  # env, caching, figure cells, Git LFS, secrets
uv run quarto render manuscript.qmd --to pdf        # -> _output/manuscript.pdf
```

`new` writes a Quarto paper laid out for review rounds:
- one `.qmd` partial per section, with an example figure drawn by a code cell;
- authors in `_authors.yml`, shared by the manuscript and the SI;
- figure exports, binary tables and review PDFs in Git LFS;
- the paper's own Python environment (`pyproject.toml`, built by `uv sync`);
- `AGENTS.md` (imported by `CLAUDE.md`) describing the conventions to coding agents.

It then makes the first commit. New papers default to `python = "uv"` in `scriptorium.toml`. This selects `.venv/bin/python` on macOS and `.venv\Scripts\python.exe` on Windows. Use `uv run quarto render` so Quarto runs the cells with the paper's environment.

**File › Update Paper Template…** uses the template history shipped with the app. For older papers, confirm the suggested starting version or choose one from the list, then preview the update. Applying saves a version of the paper before merging and lists files with overlapping edits.

In a terminal, run `scriptorium update`. For older papers, use `scriptorium update --starting-version v0.2.0`, replacing the example version with the one your paper started from.

To bring an existing paper over instead, run `scriptorium init` in it.

## Use

Run commands from the paper's folder.

```sh
scriptorium init --journal rsc --data-dir data      # an existing paper: scriptorium.toml + code/figlib.py
scriptorium doctor                                  # env, caching, figure cells, Git LFS, secrets
scriptorium env                                     # the Python that runs the cells: what it is, what it lacks
scriptorium env list                                # the environments on this computer: venvs, conda's, PATH's
scriptorium env use conda:NAME                      # or uv, or a path; "" goes back to the automatic choice
scriptorium preview                                 # quarto preview that also re-renders on section saves

scriptorium fig run sections/_results.qmd fig-x     # preview one figure cell in about a second
scriptorium fig diff old.png .scriptorium/preview/fig-x.png
scriptorium fig check                               # after a render: refs, images, renumbering, sizes

scriptorium send --to JS,JD -m "first full draft"  # stamp, tag and record a version (commit first)
scriptorium send --to JS,JD --formats docx,gdoc --share   # also as Word, and a Google Doc each, shared
scriptorium status                                  # who has which version, whose comments are back
scriptorium diff --for JS                           # every change since JS last read it
scriptorium intake "$HOME/Downloads/annotated.pdf" --from JS
scriptorium intake "$HOME/Downloads/manuscript.docx" "$HOME/Downloads/SI.docx" --from JS   # Word comments and tracked changes
scriptorium intake --gdoc --from JS                 # the comments on the Google Docs sent to JS
scriptorium ledger list --open
scriptorium ledger set JS1.03 --status applied --response "Now gives the unit."
scriptorium respond JS1                             # response.md/.docx, diff.pdf with IDs, replied.pdf
scriptorium reply-pdf JS1                           # just the answered PDF for a PDF round
scriptorium publish JS1 --share                     # the table as a Google Doc, shared with JS
scriptorium ledger letter JS1                       # the same replies as a letter (letter.md)
```

### GitHub and coauthors

```sh
scriptorium github status [--json]            # who is signed in to GitHub
scriptorium github login [--json]             # a one-time code to type on github.com; --json prints one JSON object per line
scriptorium github logout [--json]            # sign this account out (gh's own sign-in, so in Terminal too)
scriptorium github repos [--limit N] [--json] # the repositories you can open
scriptorium github clone OWNER/NAME FOLDER    # copy one to a folder that does not exist yet (or is empty)
scriptorium history get-latest [--json]       # bring in coauthors' versions; exit 1 when you must save a version or settle a conflict
scriptorium ledger set ISSUE.42 --status declined --response "Out of scope." --post
scriptorium ledger show ISSUE.42 [--json] [--include-untrusted]
scriptorium ledger list [--open] [--include-untrusted]
scriptorium history comment ISSUE.42 [--include-untrusted]
```

- `github logout` signs out only the account `github status` shows. If `gh` holds another account, you are then signed in as that one.
- Sign-in goes through GitHub's own `gh`, which keeps the token. Scriptorium never sees a password. Uses `$SCRIPTORIUM_GH` when it names a program, else `gh` on the PATH.
- A comment from a GitHub issue has the ID `ISSUE.42` (shown as `#42` in the app).
- `ledger set --post` sends a status change on an issue to GitHub now: it posts the response and closes the issue, or reopens a closed one. Without `--post`, the change is kept here and held back.
- `history get-latest` exits 1 when you must save a version or settle a conflict. It only names the files in conflict. Settle them in the app.
- `ledger show`, `ledger list` and `history comment` print one fixed line in place of the text of an issue from someone who is not a coauthor, and leave out the replies of every issue. `--include-untrusted` prints them, "for a person reading in Terminal". Never give it to an assistant: the app sets `SCRIPTORIUM_ASSISTANT` in everything an assistant runs, and the flag is refused there.
- Comments and conflicts are settled in the app. See [Working with coauthors on GitHub](collaboration.md).

Setting the paper as a journal sets it (`formats`, `render --format`, `export`, `journal`) has a page of its own: [Journal formats](journal-formats.md). History and versions (`scriptorium history status|versions|diff|save|push|undo|restore|comment`) are covered in [History and versions](history.md).

### Sending versions

Use **Review › Send a Version…** to preview and prepare copies, then **Review › Who Has What** to check delivery records.

![Who Has What showing the version sent to each coauthor](images/who-has-what.webp)

`scriptorium send --to JS,JD` renders the manuscript and the SI from the current commit (it refuses uncommitted edits) and joins them into one PDF, stamped on every page with the commit it was built from. Everything it makes goes in `reviews/sent/<date>_<commit>/`:

- the PDF, named `<paper>-<date>.pdf` so each version is distinct in a coauthor's downloads folder;
- each document's `.tex`, which every later diff is built against;
- for each recipient who had an earlier version, `<paper>-<date>-diff-for-JS.pdf`, with every change since *their* last version, manuscript and SI.

`--formats docx,gdoc` adds copies to comment on, for coauthors who would rather work in Word or Google Docs (the PDF is always made too):

- `docx`: `<paper>-<date>-manuscript.docx` (and `-SI.docx`), rendered by Quarto and stamped with the commit in the document's properties, which Word keeps through edits. Coauthors comment and track changes, and send the files back.
- `gdoc`: a Google Doc of each document for each coauthor, their own copy, in the paper's Drive folder, with their diff PDF beside it. `--share` shares each coauthor's Docs with them as a commenter (they can comment and suggest edits), with one email from Google listing the links. Every email is checked before anything is rendered. Needs `scriptorium google login` (see [Publishing to Google Docs](#publishing-to-google-docs)).

The send is recorded in `reviews/sends.json`, the commit is tagged `sent/<date>` with the recipients' names, and the record is committed. PDF and Word copies stay local. Choosing Google Docs uploads copies to Drive, and sharing can email the selected coauthors. Add `--dry-run` to see what would be sent and diffed first.

Coauthors are known by the initials their comment IDs use. Their names come from `_authors.yml`; anyone else, such as a committee member, goes in `scriptorium.toml`:

```toml
[coauthors.XY]
name = "Xavier Young"
```

`scriptorium diff --for JS` (or `--since 2026-11-05`, a tag or a commit) builds the same kind of diff on demand, into `_output/`. `scriptorium status` shows each coauthor against each send: not sent, sent and not back, or the round their comments became and how many are still open.

### Taking comments in

Choose **Review › Import Review…** and select PDF, Word or Google Docs. Opening it from a coauthor’s row in **Who Has What** selects that reviewer for you.

`scriptorium intake` makes a round of numbered comments (`JS1.01`, ...) from whatever came back, each anchored to the source line it is about, at the commit the coauthor read:

- **An annotated PDF**: highlights with their notes, sticky notes, strike-outs, carets, reply threads; a crop of each.
- **Word files** sent back (`manuscript.docx SI.docx`): each comment with the words it marks and its replies, and the tracked changes grouped into one *suggestion* per sentence, the sentence as sent and as they would have it (`scriptorium ledger show JS1.04` shows both).
- **Google Docs** (`--gdoc --from JS`, or the Docs' links): their comments with replies, and their suggested edits (read from the Doc's Word export). Your own comments in their Doc are left out.

Word and Google copies have no pages, so the table's *p.* column is blank for them. Each comment is anchored within its own document (manuscript or SI). Rounds from before Phase 5 load as they are; `scriptorium ledger migrate` rewrites them in the current ledger format.

### Responding to comments

Choose **Review › Show Reply**, enter your responses and select **Export reply…** to open or reveal the resulting local files.

![Export reply showing the response files for a review round](images/export-reply.webp)

`scriptorium respond JS1` writes the reply package into the round's folder:

- `response.md` and `response.docx` (landscape, ruled): one row per comment, in document order, with its ID, the page in the version they read, the section, their comment and the passage it is on, your response, its status, and where the change is now (`diff p. 5, l. 12`);
- `diff.pdf`: every change since the version they read, manuscript and SI, with each comment's ID in the right margin beside its passage, red while open and green once resolved;
- `replied.pdf` (for a PDF round): their own PDF, each comment numbered and your response threaded under it as a reply, signed with the paper's first author (`--author` to change it).

Run it again after changing replies: if the text has not changed since, the diff is reused and only the IDs' colours are redrawn, which takes a second. When several coauthors commented on the same version, it also writes `reviews/responses-<date>.md` (and `.docx`), one table of everyone's comments with one diff carrying all their IDs; `scriptorium respond 2026-11-05` writes just that.

### Publishing to Google Docs

`scriptorium publish JS1` runs `respond`, then uploads the diff PDF and the table (converted to a Google Doc that links the diff) into a Drive folder made for the paper. The Doc's ID is kept in the ledger, so each later publish replaces its text in place: same link, earlier versions in Google's version history. The ledger stays the record; nothing is read back from the Doc. `--share` gives the reviewer access as a commenter (their email comes from `_authors.yml` or `[coauthors.JS] email = ...`) and Google emails them the link; `--dry-run` shows what would be uploaded and shared.

It needs Scriptorium installed with its `[google]` part (Google's own `google-api-python-client` and `google-auth-oauthlib`), and a Google OAuth client of your own, made once:

1. In [Google Cloud Console](https://console.cloud.google.com), create a project and turn on the Google Drive API.
2. Set up the OAuth consent screen (External; add yourself as a test user).
3. Create an OAuth client of type **Desktop app** and download its JSON.
4. Run `scriptorium google login --client "$HOME/Downloads/client_secret_....json"`, using the name of the JSON file you downloaded, then run `scriptorium google check`.

Scriptorium uses the `drive.file` scope to work with the files it created. By default it keeps the sign-in in `~/.config/scriptorium/google.json` on macOS or `%APPDATA%\scriptorium\google.json` on Windows. `google check` makes a throwaway Doc, replaces its text in place, reads it back and bins it. While the consent screen is in Testing, Google ends the sign-in after 7 days. Sign in again or set the app to In production.

### Papers set up with manuscript-kit

They keep working as they are. A legacy `manuscript-kit.toml` is read like `scriptorium.toml`, its working folder stays `.manuscript-kit/`, and PDFs stamped `manuscript-kit build <sha>` are still recognised at intake. To move a paper over, rename the config to `scriptorium.toml`, add `.scriptorium/` to `.gitignore`, and change `manuscript-kit.toml` to `scriptorium.toml` in each section's setup cell.

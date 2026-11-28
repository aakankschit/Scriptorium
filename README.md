<p align="center">
  <img src="docs/images/scriptorium.jpg" alt="Scriptorium" width="760">
</p>

# Scriptorium

A desktop app for the lead author of a scientific paper written in [Quarto](https://quarto.org). It keeps the writing, the figures, the coauthors' comments and the journal's format in one window. For macOS on Apple silicon.

**[Documentation](docs/README.md)** · **[Install](#install)** · **[Assistant CLIs](#assistant-clis-optional)** · **[Desktop App](app/README.md)** · **[CLI Reference](docs/command.md)** · **[Latest Release](https://github.com/aakankschit/Scriptorium/releases/latest)**

## Features

### Writing, figures & references

- **Editor and live preview.** Files and outline, a `.qmd` editor, a preview that renders on every save and follows the cursor, and a PDF one shortcut away.
- **Figures beside the prose.** Run any Python figure cell in about a second without rendering the paper, using the paper's Python environment (uv, conda, or any interpreter) shown and managed from the status bar.
- **References from Zotero.** Type `@` or open the citation palette to search the paper's `.bib` and your local Zotero library, insert citations, and flag missing keys ([References guide](docs/references.md)).

### Review rounds & replies

- **Comments beside the text.** Import annotated PDFs or Word files straight from **Review › Import Review…** (or use `scriptorium intake` for PDF, Word, and Google Docs) to create numbered review comments anchored to their source lines, shown beside the editor with status and response controls.
- **Live reply and diff PDF.** Keep the comment/response table updated in a shared Google Doc and build a margin-annotated diff PDF against the exact commit each coauthor last read.
- **History and versions.** Line-level change bars, side-by-side comparison with any earlier version, explicit **Save a Version** and **Push Versions**, undoable assistant turns, and per-comment change tracking ([History and versions](docs/history.md)).

### Journal formats & assistants

- **Journal formats and submission export.** Render PDFs for JCTC, JCIM, Digital Discovery, or a journal you add, and export the submission bundle (LaTeX, figures, bibliography, PDF, Supporting Information) ([Journal formats](docs/journal-formats.md)).
- **Assistant in the window.** Work with Claude, ChatGPT, Gemini, or a local Ollama model on your own sign-in, choosing whether edits wait for approval or apply at once.
- **New Paper.** Create a paper folder from a template (or scaffold directly inside an existing empty folder with **New Paper in This Folder…**, or initialize an existing folder with **Set Up This Folder…**) with sections, an example figure, and its Python environment.

## Components

| Component | What it does | Guide |
|---|---|---|
| **Desktop app** | macOS (Apple silicon) window for writing, live preview, figure cells, importing and replying to reviews, initializing existing folders, journal export, and the assistant pane | [Desktop app](app/README.md) |
| **`scriptorium` CLI** | Python backend behind the app, plus terminal workflows for sending stamped versions to coauthors (`send`) and importing comments from PDF, Word, or Google Docs (`intake`) | [CLI guide](docs/command.md) |
| **Claude Code plugin** | Optional skills, agents, and `/comments` pane for triage, drafting replies, and porting figures | [Plugin guide](plugin/README.md) |

## Install

Requires **macOS 13 or later** on Apple silicon. For full instructions, updating, or building from source, see [Installing](docs/install.md).

1. **Install prerequisites** ([uv](https://docs.astral.sh/uv/getting-started/installation/), [Quarto](https://quarto.org/docs/get-started/), [Git LFS](https://git-lfs.com), and LaTeX):

   ```bash
   # Core tools: uv, Quarto, and Git LFS
   brew install uv git-lfs
   brew install --cask quarto
   git lfs install

   # LaTeX (LuaLaTeX) + latexdiff for PDFs and review diffs (skip if you already have TeX Live or MacTeX)
   quarto install tinytex --update-path
   tlmgr install latexdiff
   ```

   If `tlmgr` is not on your `PATH`, run `~/Library/TinyTeX/bin/universal-darwin/tlmgr install latexdiff`. Official installers and full setup details are in [Installing › Prerequisites](docs/install.md#1-prerequisites).

2. **Install the `scriptorium` command and check your setup:**

   ```bash
   uv tool install "scriptorium[google] @ git+https://github.com/aakankschit/Scriptorium"
   scriptorium doctor --system
   ```

   `scriptorium doctor --system` checks Quarto, LuaLaTeX/TinyTeX, `latexdiff`, git, Git LFS, and any installed assistant CLIs. Omit `[google]` (`"scriptorium @ git+https://…"`) if you won't sync replies to Google Docs.

3. **Download and open the app:**
   - Download `Scriptorium-<version>-arm64.dmg` from the [latest release](https://github.com/aakankschit/Scriptorium/releases/latest), open it, and drag **Scriptorium** into **Applications**.
   - Because the app is not signed with an Apple developer certificate, allow it once on first launch: either open it, dismiss the warning, and click **Open Anyway** under **System Settings › Privacy & Security**, or run `xattr -dr com.apple.quarantine /Applications/Scriptorium.app`.
   - Open Scriptorium and choose **New Paper…** or **Open Paper…**.

### Assistant CLIs (optional)

The assistant pane runs through each maker's own command-line agent on your own sign-in. Install only the one(s) you plan to use:

| Assistant | Official site | Install | Sign in & verify |
|---|---|---|---|
| **Claude** | [Claude Code](https://claude.com/product/claude-code) | `curl -fsSL https://claude.ai/install.sh \| bash`<br>or `brew install --cask claude-code` | `claude --version`<br>`claude` |
| **ChatGPT** | [OpenAI Codex](https://developers.openai.com/codex/cli) | `brew install --cask codex`<br>or `npm install -g @openai/codex` | `codex --version`<br>`codex login` |
| **Gemini** | [Antigravity CLI](https://antigravity.google/product/antigravity-cli) | `curl -fsSL https://antigravity.google/cli/install.sh \| bash`<br>or `brew install --cask antigravity-cli` | `agy --version`<br>`agy --help \| grep -w acp`<br>`agy` |
| **On this Mac** | [Ollama](https://ollama.com/download/mac) (+ Codex) | `brew install ollama`<br>(plus Codex above) | `ollama pull qwen3.5`<br>`ollama list` |

Scriptorium bundles Claude Code inside the app, so using an [Anthropic API key](https://console.anthropic.com/settings/keys) requires no separate CLI install; install `claude` above to use your Claude plan or the Terminal plugin. Run `scriptorium doctor --system` to check which CLIs are ready, or see [Installing › Assistants in the window](docs/install.md#4-assistants-in-the-window-agentic-clis) for full setup and troubleshooting.

## Documentation

Browse the [full documentation overview](docs/README.md), or go straight to a guide:

| Guide | What it covers |
|---|---|
| [Documentation overview](docs/README.md) | Workflow overview, architecture, and full page index |
| [Installing](docs/install.md) | Quarto, LaTeX, uv, Git LFS, CLI, app download/build, assistant CLIs, first run |
| [Desktop app](app/README.md) | Everything in the window, renders, building and testing the app |
| [`scriptorium` CLI](docs/command.md) | Starting a paper, sending versions, importing comments, responding, Google Docs, `doctor` |
| [References from Zotero](docs/references.md) | Inline `@` citations, citation palette, linking a Zotero library and Refresh |
| [History and versions](docs/history.md) | Versions, checkpoints, undoable assistant turns, change bars, and per-comment layers |
| [Journal formats](docs/journal-formats.md) | Built-in journals, submission bundles, adding your own journal |
| [Claude Code plugin](plugin/README.md) | Skills, agents, and the `/comments` pane |
| [Developing](docs/development.md) | Running tests and the paper template |
| [Design and roadmap](docs/plan.md) | Why Scriptorium is built this way and what is next |

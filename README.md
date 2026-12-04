<p align="center">
  <img src="docs/images/scriptorium.jpg" alt="Scriptorium" width="760">
</p>

# Scriptorium

A desktop app for the lead author of a scientific paper written in Quarto. It keeps the writing, the figures, the coauthors' comments and the journal's format in one window.

**[Download](https://github.com/aakankschit/Scriptorium/releases/latest)** · **[Documentation](docs/README.md)** · **[Install](#install)** · **[Assistant CLIs](#assistant-clis-optional)** · **[Desktop App](app/README.md)** · **[CLI Reference](docs/command.md)**

## Download

| System | Installer |
|---|---|
| **macOS** (Apple silicon, macOS 13 or later) | [`Scriptorium-<version>-arm64.dmg`](https://github.com/aakankschit/Scriptorium/releases/latest) |
| **Windows 10/11** (x64) | [`Scriptorium-<version>-x64-Setup.exe`](https://github.com/aakankschit/Scriptorium/releases/latest) |

The installers are listed under **Assets** on the latest release page. See [Install](#install) below for the prerequisites (the app needs Quarto, LaTeX, and the `scriptorium` command).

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

- **Journal formats and submission export.** Render PDFs for JCTC, JCIM, Digital Discovery, Journal of Cheminformatics, or a journal you add, and export the submission bundle (LaTeX, figures, bibliography, PDF, Supporting Information) ([Journal formats](docs/journal-formats.md)).
- **Assistant in the window.** Work with Claude, ChatGPT, Gemini, or a local Ollama model on your own sign-in, choosing whether edits wait for approval or apply at once.
- **New Paper.** Create a paper folder from a template (or scaffold directly inside an existing empty folder with **New Paper in This Folder…**, or initialize an existing folder with **Set Up This Folder…**) with sections, an example figure, and its Python environment.

## Components

| Component | What it does | Guide |
|---|---|---|
| **Desktop app** | Writing, live preview, figure cells, review replies, journal export and assistants on macOS and Windows | [Desktop app](app/README.md) |
| **`scriptorium` CLI** | Python backend behind the app, plus terminal workflows for sending stamped versions to coauthors (`send`) and importing comments from PDF, Word, or Google Docs (`intake`) | [CLI guide](docs/command.md) |
| **Claude Code plugin** | Optional skills, agents, and `/comments` pane for triage, drafting replies, and porting figures | [Plugin guide](plugin/README.md) |

## Install

The desktop app runs on **macOS 13 or later** on Apple silicon and **Windows 10/11 (x64)**.

1. Install Quarto, LuaLaTeX, `latexdiff`, uv, Git and Git LFS. [Prerequisites for macOS and Windows](docs/install.md#1-prerequisites)
2. Install the `scriptorium` command and check your setup in Terminal on macOS or PowerShell on Windows.

   ```sh
   uv tool install "scriptorium[google] @ git+https://github.com/aakankschit/Scriptorium"
   scriptorium doctor --system
   ```

   The `[google]` extra is for syncing replies to Google Docs. Omit it if you do not use that feature.

3. Download the app for your computer. [Latest release](https://github.com/aakankschit/Scriptorium/releases/latest)

   - **macOS.** Open `Scriptorium-<version>-arm64.dmg` and drag Scriptorium into **Applications**. If macOS blocks the first launch, choose **Open Anyway** under **System Settings › Privacy & Security**.
   - **Windows.** Run `Scriptorium-<version>-x64-Setup.exe`. If SmartScreen flags the unsigned installer, choose **More info › Run anyway**.

Open Scriptorium and choose **New Paper…** or **Open Paper…**. For updates and source builds, see [Installing](docs/install.md).

### Assistant CLIs (optional)

The assistant pane uses Claude Code, OpenAI Codex or Google Antigravity on your own sign-in. Local models use Ollama with Codex. The app includes Claude Code for use with an Anthropic API key. [Assistant setup for macOS and Windows](docs/install.md#4-assistants-in-the-window-agentic-clis)

## Documentation

Browse the [full documentation overview](docs/README.md), or go straight to a guide:

| Guide | What it covers |
|---|---|
| [Documentation overview](docs/README.md) | Workflow overview, architecture, and full page index |
| [Installing](docs/install.md) | Quarto, LaTeX, uv, Git LFS, CLI, app download/build, assistant CLIs, first run |
| [Desktop app](app/README.md) | Overview of the window and keyboard shortcuts |
| [`scriptorium` CLI](docs/command.md) | Starting a paper, sending versions, importing comments, responding, Google Docs, `doctor` |
| [References from Zotero](docs/references.md) | Inline `@` citations, citation palette, linking a Zotero library and Refresh |
| [Review comments and replies](docs/app-reviews.md) | Importing reviews, comment cards, Google Docs replies, and margin-annotated diffs |
| [History and versions](docs/history.md) | Versions, checkpoints, undoable assistant turns, change bars, and per-comment layers |
| [Journal formats](docs/journal-formats.md) | Built-in journals, submission bundles, adding your own journal |
| [The assistant](docs/app-assistant.md) | Claude, ChatGPT, Gemini, and local Ollama models in the window |
| [Claude Code plugin](plugin/README.md) | Skills, agents, and the `/comments` pane |
| [Developing](docs/development.md) | Building and testing the backend and desktop app, paper template, cutting a release |
| [Design and roadmap](docs/plan.md) | Why Scriptorium is built this way and what is next |

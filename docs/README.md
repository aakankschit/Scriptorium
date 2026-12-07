# Scriptorium documentation

A tool for the lead author of a scientific paper written in Quarto. It covers three jobs:

- **Figures next to the prose.** Each figure is a code cell in its section partial (`sections/_results.qmd`), drawn from a small summary table, sized to the journal's columns and exported for submission.
- **Versions sent to coauthors.** Every copy you send is rendered with its commit stamped on each page, kept with its `.tex`, tagged and recorded. Each coauthor's diff, manuscript and SI, is built against exactly the version they last read.
  `scriptorium status` shows who has which version and whose comments are back.
- **Their comments, worked through.** An annotated PDF becomes a ledger of numbered comments (`JS3.08`), each anchored to the source line it is about. You record a status and a reply for each one, and `scriptorium respond` gives the reply package:
  a table of every comment and your response (markdown and Word), a diff PDF with comment IDs in the margin, and their PDF with your replies threaded in. `scriptorium publish` puts the table in a Google Doc, updated in place each time.

It comes in three parts:

- **The desktop app** runs on macOS 13 or later on Apple silicon and Windows 10/11 (x64). The window brings together the paper's files, editor, preview, figure cells, review comments and replies, version history, journal exports and assistants. [Desktop app guide](../app/README.md)
- **The `scriptorium` command** is the Python backend. Run it yourself in Terminal on macOS or PowerShell on Windows. [Command guide](command.md)
- **The Claude Code plugin** in [`plugin/`](../plugin/README.md): skills and agents for the judgment-heavy steps (triage, drafting replies, porting figures), a thin layer over the command.

Scriptorium grew out of the `manuscript-kit` Claude Code plugin. See [plan.md](plan.md) for the design and the roadmap.

## Pages

| Page | What is in it |
|---|---|
| [Installing](install.md) | Bundled tools, first launch, tool overrides, assistant setup and source builds |
| [The app](../app/README.md) | Overview of the desktop app and keyboard shortcuts |
| [Starting a paper](app-papers.md) | New Paper window, templates, fields, and working in an existing folder |
| [How renders work](app-renders.md) | Preview, scroll sync, PDF tab, and the shadow render cache |
| [Python and figure cells](app-python.md) | The paper's Python environment, missing packages, and running figure cells |
| [Review comments and replies](app-reviews.md) | Importing reviews, comment cards, the Reply tab, Google Docs, and diffs |
| [The assistant](app-assistant.md) | Claude, ChatGPT, Gemini, and local Ollama models in the window |
| [The `scriptorium` command](command.md) | Starting a paper, sending versions, taking comments in, responding, publishing to Google Docs |
| [References from Zotero](references.md) | Citing from the editor, the citation palette, linking a library and Refresh |
| [Working with coauthors on GitHub](collaboration.md) | Signing in to GitHub, opening a paper from it, comments as issues, responding, getting coauthors' versions, conflicts |
| [History and versions](history.md) | Versions, checkpoints, undoable assistant turns, change bars, and per-comment layers |
| [Journal formats](journal-formats.md) | The PDF as a journal sets it, the bundle a journal is sent, journals of your own |
| [The Claude Code plugin](../plugin/README.md) | Skills, agents and the `/comments` pane |
| [Developing](development.md) | Backend and desktop app tests, building and running the app, paper template, cutting a release |
| [Design and roadmap](plan.md) | Why it is built this way, and what is next |

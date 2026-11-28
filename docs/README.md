# Scriptorium documentation

A tool for the lead author of a scientific paper written in Quarto. It covers three jobs:

- **Figures next to the prose.** Each figure is a code cell in its section partial (`sections/_results.qmd`), drawn from a small summary table, sized to the journal's columns and exported for submission.
- **Versions sent to coauthors.** Every copy you send is rendered with its commit stamped on each page, kept with its `.tex`, tagged and recorded. Each coauthor's diff, manuscript and SI, is built against exactly the version they last read, and `scriptorium status` shows who has which version and whose comments are back.
- **Their comments, worked through.** An annotated PDF becomes a ledger of numbered comments (`WJ3.08`), each anchored to the source line it is about. You record a status and a reply for each one, and `scriptorium respond` gives the reply package: a table of every comment and your response (markdown and Word), a diff PDF with comment IDs in the margin, and their PDF with your replies threaded in. `scriptorium publish` puts the table in a Google Doc, updated in place each time.

It comes in three parts:

- **The desktop app** (macOS, Apple silicon): one window with the paper's files, an editor, a preview that follows what you write, figure cells run in place, review comments beside the text, the reply to a round, [history and versions](history.md) with undoable assistant turns, journal formats with the bundle a journal is sent, and an assistant (Claude, ChatGPT, Gemini or a local model, on your own sign-in). [app/README.md](../app/README.md) describes it.
- **The `scriptorium` command**: the Python package that does the work. The app runs it behind the window, and everything in [The `scriptorium` command](command.md) is this command in a terminal.
- **The Claude Code plugin** in [`plugin/`](../plugin/README.md): skills and agents for the judgment-heavy steps (triage, drafting replies, porting figures), a thin layer over the command.

Scriptorium grew out of the `manuscript-kit` Claude Code plugin. See [plan.md](plan.md) for the design and the roadmap.

## Pages

| Page | What is in it |
|---|---|
| [Installing](install.md) | Quarto, LaTeX, every requirement, the command, the app (downloaded or built), assistant CLIs, the first run, the Claude Code plugin |
| [The app](../app/README.md) | Everything in the window, where renders are kept, building and testing the app |
| [The `scriptorium` command](command.md) | Starting a paper, sending versions, taking comments in, responding, publishing to Google Docs |
| [References from Zotero](references.md) | Citing from the editor, the citation palette, linking a library and Refresh |
| [History and versions](history.md) | Versions, checkpoints, undoable assistant turns, change bars, and per-comment layers |
| [Journal formats](journal-formats.md) | The PDF as a journal sets it, the bundle a journal is sent, journals of your own |
| [The Claude Code plugin](../plugin/README.md) | Skills, agents and the `/comments` pane |
| [Developing](development.md) | Tests and the paper template |
| [Design and roadmap](plan.md) | Why it is built this way, and what is next |

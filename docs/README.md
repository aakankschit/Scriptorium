# Scriptorium documentation

[Download Scriptorium](../README.md#download-and-install) · [Open the sample paper](demo/spectra.zip?raw=1) · [See the journal demo](../README.md#one-manuscript-three-journals)

Start with a Quarto manuscript and use the desktop app to write, run figure cells, collect feedback and prepare a submission. The writing and rendering tools work without an AI account.

## Work with an assistant

[Choose an assistant](app-assistant.md#choosing-an-assistant) for the conversation. In a [build from `main`](development.md#build-and-run), you can also choose a **custom agent** for the task. The v0.4.0 installers predate custom agents.

| I want to… | Start here |
| --- | --- |
| Connect Claude Code, ChatGPT through Codex, Gemini through Antigravity or a local Ollama model | [Assistant setup](install.md#assistants-in-the-window) |
| Choose a drafter, critic, review responder or coding agent | [Six built-in roles](custom-agents.md#choose-a-role) |
| See how a custom agent works on a real paper folder | [Try the Methods Reviewer](custom-agents.md#try-the-methods-reviewer) |
| Give coauthors the same instructions and writing rules | [Create a custom agent](custom-agents.md#create-your-own-agent) |
| Compare independent critiques or review proposed edits | [Parallel reviews](app-assistant.md#running-parallel-reviews) · [Approval modes](app-assistant.md#approval-modes) |
| Use the role with a different AI tool | [Copy or print the instructions](custom-agents.md#use-the-instructions-outside-scriptorium) |

## Write and submit a paper

| Guide | What you can do |
| --- | --- |
| [Installation](install.md) · [Desktop guide](../app/README.md) | Set up the app, find its tools and learn the shortcuts. |
| [Starting a paper](app-papers.md) | Create a paper from a template or open an existing folder. |
| [Preview and PDF](app-renders.md) | Follow edits in the preview and understand where generated files go. |
| [Python and figures](app-python.md) | Choose a Python environment and run one figure cell at a time. |
| [Zotero and citations](references.md) | Insert citations, link a library and find missing references. |
| [Reviews and replies](app-reviews.md) | Send drafts, import PDF, Word or Google Docs feedback and export responses. |
| [Working with coauthors on GitHub](collaboration.md) | Signing in to GitHub, opening a paper from it, comments as issues, responding, getting coauthors' versions, conflicts |
| [History and versions](history.md) | Compare versions, inspect changes and undo assistant edits. |
| [Journal formats](journal-formats.md) | Compare layouts, add journals and build a submission bundle. |

## Other ways to use Scriptorium

- [Command line](command.md) for running paper workflows, inspecting agent instructions and checking files.
- [Optional Claude Code plugin](../plugin/README.md) for review skills and the `/comments` pane inside Claude Code.
- [Development guide](development.md) for building, testing and releasing Scriptorium.
- [Design history](plan.md) for the original goals and roadmap.

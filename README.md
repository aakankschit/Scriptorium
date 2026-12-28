<h1 align="center"><img src="app/src/renderer/src/assets/icon.png" width="52" align="absmiddle" alt=""> Scriptorium</h1>

<div align="center">

**Write scientific papers in Quarto with your choice of assistant.**

[![Download for macOS 13 or later on Apple silicon](docs/images/download-macos.svg)][mac]
[![Download for Windows 10 or 11 on x64](docs/images/download-windows.svg)][win]

[Website](https://aakankschit.github.io/Scriptorium/) · [Install v0.4.0](#download-and-install) · [Custom agents](#custom-agents) · [Journal demo](#one-manuscript-three-journals) · [Sample paper (ZIP)][sample] · [Documentation](https://aakankschit.github.io/Scriptorium/guide/)

</div>

## Custom agents

Ask the **Manuscript Critic** to flag unsupported claims, let the **Scientific Drafter** propose edits, or create a role for your lab. Run the same agent with [Claude Code, ChatGPT, Gemini or a local Ollama model](docs/app-assistant.md#choosing-an-assistant).

**Development preview.** [Build from `main`](docs/development.md#build-and-run) to try custom agents. The v0.4.0 installers predate this feature.

<a href="docs/custom-agents.md">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/custom-agents-dark.webp">
    <img src="docs/images/custom-agents.webp" width="910" alt="The spectra manuscript beside the Agent menu. Six built-in roles appear above a custom, read-only Methods Reviewer saved with this paper.">
  </picture>
</a>

The [sample paper][sample] includes a [read-only Methods Reviewer](docs/examples/methods-reviewer.md). Open the `spectra` folder, choose **Agent › Methods Reviewer** in the assistant pane and try this question.

> Could another researcher reproduce Figure 1 from the Methods section? What would they need to ask me?

[Create a custom agent](docs/custom-agents.md#create-your-own-agent) · [Explore the six built-in roles](docs/custom-agents.md#choose-a-role) · [Use the instructions in another tool](docs/custom-agents.md#use-the-instructions-outside-scriptorium)

## One manuscript, three journals

Watch the same `manuscript.qmd` go from a preprint to two journal layouts and a double-spaced submission. Scriptorium keeps a separate PDF for each choice and leaves your source files unchanged.

[![The PDF changes from a preprint to Digital Discovery, JCIM and a JCTC submission while the Quarto source stays the same.](docs/demo/journal-layouts.gif)][video]

<div align="center">

[18-second demo (MP4)][video] · [Sample paper (ZIP)][sample] · [Journal formats](docs/journal-formats.md)

</div>

1. Unzip the [sample paper][sample]. In Scriptorium, choose **Open Paper…** and select the **spectra** folder.
2. Select **PDF** and click **Render PDF** to see the preprint.
3. Open **Own format** and choose **Journal layout** under **Digital Discovery**. The figure now fits in one column of a two-column page.
4. Use the same menu to compare the unnumbered headings in **J. Chem. Inf. Model.** with the double-spaced **Submission layout** in **J. Chem. Theory Comput.**

When you’re ready to submit, choose **File › Export Submission…** to package the LaTeX source, figures, bibliography and PDFs. The [journal guide](docs/journal-formats.md#in-the-desktop-app) explains what goes into the ZIP and how to add another journal.

## Download and install

- **Mac with Apple silicon (macOS 13 or later)** — [Download the DMG (521 MB)][mac], open it and drag **Scriptorium** to **Applications**.
- **Windows 10 or 11 (x64)** — [Download the installer (675 MB)][win], run the `.exe` and follow the prompts.

The free desktop app includes Quarto, LaTeX, Python, uv and Git. Allow about 2 GB plus space for your papers. On first launch, Scriptorium prepares LaTeX while you start writing. You can write, render and export without an AI account.

The installers are unsigned. If your computer shows a warning, see [first-launch help](docs/install.md#the-security-warning). [Latest release](https://github.com/aakankschit/Scriptorium/releases/latest) · [v0.4.0 checksums][sums]

## Writing and review

- **Start a paper.** Choose [New Paper…](docs/app-papers.md) for a template with an example figure, or open an existing paper folder.
- **Write alongside a live preview.** Run [Python figure cells](docs/app-python.md) and insert [Zotero citations](docs/references.md) from the editor.
- **Send a draft for review.** Share PDF, Word or Google Docs copies. **Review › Who Has What** shows which version each coauthor received and whose comments are back.
- **Work through revisions.** [Import comments](docs/app-reviews.md) next to the passages they refer to, compare [versions](docs/history.md) and export a response table.
- **Collaborate on GitHub.** Use the development build with its bundled GitHub CLI to [share comments as issues and bring in coauthors’ versions](docs/collaboration.md).

[Desktop guide](app/README.md) · [Assistant setup](docs/install.md#assistants-in-the-window) · [Command line](docs/command.md) · [Optional Claude Code plugin](plugin/README.md) · [All guides](docs/README.md)

## Copyright and license

Copyright © 2026 Aakankschit Nandkeolyar.

Scriptorium’s original code and documentation are available under the [MIT License](LICENSE). Bundled third-party components retain their own licenses. See the [third-party notices](app/resources/THIRD-PARTY-NOTICES) and the notices included with each installer.

[mac]: https://github.com/aakankschit/Scriptorium/releases/download/v0.4.0/Scriptorium-0.4.0-arm64.dmg
[win]: https://github.com/aakankschit/Scriptorium/releases/download/v0.4.0/Scriptorium-0.4.0-x64-Setup.exe
[sums]: https://github.com/aakankschit/Scriptorium/releases/download/v0.4.0/SHA256SUMS.txt
[video]: docs/demo/journal-layouts.mp4?raw=1
[sample]: docs/demo/spectra.zip?raw=1

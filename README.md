<h1 align="center"><img src="app/src/renderer/src/assets/icon.png" width="52" align="absmiddle" alt=""> Scriptorium</h1>

<div align="center">

**Write your paper in Quarto. Switch journal layouts without editing your manuscript.**

[![Download for macOS 13 or later on Apple silicon](docs/images/download-macos.svg)][mac]
[![Download for Windows 10 or 11 on x64](docs/images/download-windows.svg)][win]

Free desktop app · v0.4.0 · [Installation help](#download-and-install) · [Latest release](https://github.com/aakankschit/Scriptorium/releases/latest) · [Checksums][sums]

[![Scriptorium keeps manuscript.qmd open while the PDF changes from a preprint to Digital Discovery, JCIM and a double-spaced JCTC submission.](docs/demo/journal-layouts.gif)][video]

[18-second demo (MP4)][video] · [Sample paper (ZIP)][sample] · [Journal formats](docs/journal-formats.md)

</div>

## Download and install

- **Mac with Apple silicon (macOS 13 or later)** — [Download the DMG (521 MB)][mac], open it and drag **Scriptorium** to **Applications**.
- **Windows 10 or 11 (x64)** — [Download the installer (675 MB)][win], run the `.exe` and follow the prompts.

The installer includes Quarto, LaTeX, Python, uv and Git. Allow about 2 GB plus space for your papers. On first launch, Scriptorium prepares LaTeX while you start writing.

The installers are unsigned. If your computer shows a warning, check the [first-launch instructions for macOS and Windows](docs/install.md#the-security-warning).

## Try the same paper in three journals

1. Unzip the [sample paper][sample]. In Scriptorium, choose **Open Paper…** and select the **spectra** folder.
2. Select **PDF** and click **Render PDF** to see the preprint.
3. Open **Own format** and choose **Journal layout** under **Digital Discovery**. The figure now fits in one column of a two-column page.
4. Use the same menu to compare the unnumbered headings in **J. Chem. Inf. Model.** with the double-spaced **Submission layout** in **J. Chem. Theory Comput.**

Scriptorium keeps a separate PDF for each layout. Your `manuscript.qmd` and `_quarto.yml` stay the same. To [start your own paper](docs/app-papers.md), choose **New Paper…**.

When you’re ready to submit, choose **File › Export Submission…** to package the LaTeX source, figures, bibliography and PDFs. The [journal guide](docs/journal-formats.md#in-the-desktop-app) explains what goes into the ZIP and how to add another journal.

## Writing and review

- **Write alongside a live preview.** Run [Python figure cells](docs/app-python.md) and insert [Zotero citations](docs/references.md) from the editor.
- **Send a draft for review.** Share PDF, Word or Google Docs copies. **Review › Who Has What** shows which version each coauthor received and whose comments are back.
- **Work through revisions.** [Import comments](docs/app-reviews.md) next to the passages they refer to, compare [versions](docs/history.md) and export a response table.
- **Use an optional assistant.** [Connect Claude, ChatGPT, Gemini or a local Ollama model](docs/app-assistant.md).

[Desktop guide](app/README.md) · [Setup](docs/install.md) · [Command line](docs/command.md) · [Claude Code plugin](plugin/README.md) · [All guides](docs/README.md)

[mac]: https://github.com/aakankschit/Scriptorium/releases/download/v0.4.0/Scriptorium-0.4.0-arm64.dmg
[win]: https://github.com/aakankschit/Scriptorium/releases/download/v0.4.0/Scriptorium-0.4.0-x64-Setup.exe
[sums]: https://github.com/aakankschit/Scriptorium/releases/download/v0.4.0/SHA256SUMS.txt
[video]: docs/demo/journal-layouts.mp4?raw=1
[sample]: docs/demo/spectra.zip?raw=1

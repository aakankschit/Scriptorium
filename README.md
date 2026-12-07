<p align="center">
  <img src="docs/images/scriptorium.jpg" alt="Scriptorium" width="760">
</p>

# Scriptorium

A desktop app for the lead author of a scientific paper written in Quarto. It keeps the writing, the figures, the coauthors' comments and the journal's format in one window.

## Download and install

Everything Scriptorium needs comes in the installer: Quarto, LaTeX, Python, uv, Git and GitHub's `gh`. Nothing else to install.

| | macOS (Apple silicon, macOS 13 or later) | Windows 10/11 (x64) |
|---|---|---|
| Download | `Scriptorium-<version>-arm64.dmg`, about 521 MB | `Scriptorium-<version>-x64-Setup.exe`, about 675 MB |
| Space needed | about 2 GB, plus your papers | about 2 GB, plus your papers |

1. Download the installer for your computer from **Assets** on the [latest release](https://github.com/aakankschit/Scriptorium/releases/latest).
2. Install it.
   - **macOS:** open the DMG and drag **Scriptorium** to **Applications**.
   - **Windows:** run the Setup.exe.
3. Open Scriptorium and choose **New Paper…** or **Open Paper…**. The first launch prepares LaTeX once, with a progress bar.

### First launch: the security warning

Scriptorium is free software and is not signed with a paid Apple or Microsoft certificate, so your computer warns you the first time.

**macOS**

1. Open Scriptorium. When macOS says it cannot check the app, choose **Done**.
2. Open **System Settings › Privacy & Security**, scroll down and choose **Open Anyway**, then confirm.
3. If previews or PDFs still fail, quit Scriptorium, open **Terminal**, paste this line once and press Return, then open Scriptorium again:

   ```sh
   xattr -dr com.apple.quarantine /Applications/Scriptorium.app
   ```

**Windows**

If SmartScreen says it protected your PC, choose **More info › Run anyway**.

## Features

- Edit Quarto prose, run figure cells and insert Zotero references alongside a live preview. Render a journal PDF or export a submission with figures and supporting information.
- Choose **Review › Send a Version…** to prepare PDF, Word or Google Docs copies. **Review › Who Has What** shows which version each coauthor read and whose comments have arrived.
- Use **Review › Import Review…** for annotated PDFs, Word files or Google Docs. Write responses in **Review › Show Reply**, then choose **Export reply…** for the Word table and answered review PDF. Use **Review › Build the Diff** to compare versions.
- Choose **File › Update Paper Template…** to preview changes, save a backup version and merge the updated template into an existing paper.
- Work with Claude, ChatGPT, Gemini or a local Ollama model in the editor.
- Comment on a selection and send the comments to coauthors as GitHub issues assigned to them, then get their versions and settle conflicts. [Working with coauthors](docs/collaboration.md)

## Components

- The **desktop app** includes the editor, review windows and rendering tools. [Desktop guide](app/README.md)
- The optional **command-line tool** runs the same paper workflows from a terminal. [CLI reference](docs/command.md)
- The optional **Claude Code plugin** adds paper and review commands inside Claude Code. [Plugin guide](plugin/README.md)

[Installation and assistant setup](docs/install.md) · [Desktop app](app/README.md) · [CLI reference](docs/command.md) · [Claude Code plugin](plugin/README.md) · [All guides](docs/README.md)

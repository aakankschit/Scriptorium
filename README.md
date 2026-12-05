<p align="center">
  <img src="docs/images/scriptorium.jpg" alt="Scriptorium" width="760">
</p>

# Scriptorium

A desktop app for the lead author of a scientific paper written in Quarto. It keeps the writing, the figures, the coauthors' comments and the journal's format in one window.

## Download and install

1. Download the installer for your computer from **Assets** on the [releases page](https://github.com/aakankschit/Scriptorium/releases/latest).
2. On **macOS** (Apple silicon, macOS 13 or later), open the DMG and drag **Scriptorium** to Applications. If Gatekeeper blocks first launch of the ad-hoc build, look for **Open Anyway** in **System Settings › Privacy & Security**.
3. Open Scriptorium and choose **New Paper…** or **Open Paper…**. The bundled build includes the writing and rendering tools. It prepares LaTeX on first launch.

The Apple silicon download is about 599 MB. Allow about 2.1 GB installed (1.8 GB for the app and 0.32 GB for unpacked TeX), plus space for your papers and their environments.

If PDFs or the backend still fail after **Open Anyway**, quit Scriptorium and run the following command once for the copy you downloaded from the official release. Reopen Scriptorium afterward. This workaround still awaits a supervised test on a downloaded copy.

```sh
xattr -dr com.apple.quarantine /Applications/Scriptorium.app
```

**Windows 10/11 x64** is awaiting CI verification for the bundled installer. For a released Windows build, open the Setup.exe. If SmartScreen flags the unsigned installer, choose **More info › Run anyway**.

## Features

- Edit Quarto prose, run figure cells and insert Zotero references alongside a live preview. Render a journal PDF or export a submission with figures and supporting information.
- Choose **Review › Send a Version…** to prepare PDF, Word or Google Docs copies. **Review › Who Has What** shows which version each coauthor read and whose comments have arrived.
- Use **Review › Import Review…** for annotated PDFs, Word files or Google Docs. Write responses in **Review › Show Reply**, then choose **Export reply…** for the Word table and answered review PDF. Use **Review › Build the Diff** to compare versions.
- Choose **File › Update Paper Template…** to preview changes, save a backup version and merge the updated template into an existing paper.
- Work with Claude, ChatGPT, Gemini or a local Ollama model in the editor.

## Components

- The **desktop app** includes the editor, review windows and rendering tools. [Desktop guide](app/README.md)
- The optional **command-line tool** runs the same paper workflows from a terminal. [CLI reference](docs/command.md)
- The optional **Claude Code plugin** adds paper and review commands inside Claude Code. [Plugin guide](plugin/README.md)

[Installation and assistant setup](docs/install.md) · [Desktop app](app/README.md) · [CLI reference](docs/command.md) · [Claude Code plugin](plugin/README.md) · [All guides](docs/README.md)

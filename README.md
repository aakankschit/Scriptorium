<p align="center">
  <img src="docs/images/scriptorium.jpg" alt="Scriptorium" width="760">
</p>

# Scriptorium

A desktop app for the lead author of a scientific paper written in Quarto. It keeps the writing, the figures, the coauthors' comments and the journal's format in one window.

## Features

- Edit Quarto manuscripts with live HTML and PDF previews. Run Python figure cells beside the prose and insert references from Zotero.
- Save paper versions, import coauthor comments and generate a diff PDF against the version each reviewer read.
- Render journal layouts and export a submission with its figures, bibliography and supporting information.
- Work with Claude, ChatGPT, Gemini or a local Ollama model from the editor.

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

[Installation and assistant setup](docs/install.md) · [Desktop app](app/README.md) · [CLI reference](docs/command.md) · [Claude Code plugin](plugin/README.md) · [All guides](docs/README.md)

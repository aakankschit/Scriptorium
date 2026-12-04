# Installing Scriptorium

Download the installer from the [latest release page](https://github.com/aakankschit/Scriptorium/releases/latest) (`Scriptorium-<version>-arm64.dmg` for macOS on Apple silicon, `Scriptorium-<version>-x64-Setup.exe` for Windows 10/11 x64).

The app needs Quarto, LaTeX, and the `scriptorium` command, so install the prerequisites and the command before opening the app.

## What you need

- [Quarto](https://quarto.org/docs/get-started/) (required for previews, PDFs, Word exports and diffs).
- A LaTeX install with LuaLaTeX for PDFs (`quarto install tinytex --update-path` is enough to start) and `latexdiff` for diffs (`tlmgr install latexdiff`).
- [uv](https://docs.astral.sh/uv/getting-started/installation/) (it brings the Python, 3.11 or later), git and [Git LFS](https://git-lfs.com).
- The desktop app runs on macOS 13 or later on Apple silicon and Windows 10/11 (x64). To build it from source, install Node.js. Release builds use version 22. [Node.js](https://nodejs.org)
- Poppler (`pdftotext`, `pdfimages`) is optional and is used by `scriptorium fig check`.
- Install the command-line agents for the assistants you plan to use. [Assistants in the window](#4-assistants-in-the-window-agentic-clis)

## 1. Prerequisites

Run the commands in Terminal on macOS or PowerShell on Windows. Open a fresh shell after an installer updates `PATH`.

### Quarto

Download the installer for your system or use the package manager below. [Quarto downloads](https://quarto.org/docs/get-started/)

**macOS**

```bash
brew install --cask quarto
```

**Windows**

```powershell
winget install Posit.Quarto
```

Check the installation on either system.

```sh
quarto --version
quarto check
```

### LaTeX (LuaLaTeX and latexdiff)

If you already have a TeX distribution with LuaLaTeX and `latexdiff`, you can use it. To install TinyTeX through Quarto, run the first command and open a fresh shell before running the second.

```sh
quarto install tinytex --update-path
tlmgr install latexdiff
```

If the shell cannot find `tlmgr`, run it from TinyTeX's install folder.

**macOS**

```bash
~/Library/TinyTeX/bin/universal-darwin/tlmgr install latexdiff
```

**Windows (PowerShell)**

```powershell
& "$env:APPDATA\TinyTeX\bin\windows\tlmgr.bat" install latexdiff
```

Scriptorium also looks for LuaLaTeX and `latexdiff` in the usual TeX installation folders.

### uv, git and Git LFS

**macOS**

If Git is missing, run `xcode-select --install` first.

```bash
brew install uv git-lfs
git lfs install
brew install poppler  # optional, for scriptorium fig check
```

**Windows**

```powershell
winget install astral-sh.uv
winget install Git.Git
winget install GitHub.GitLFS
```

Open a fresh PowerShell window, then run the following.

```powershell
git lfs install
winget install oschwartz10612.Poppler  # optional, for scriptorium fig check
```

To install uv without a package manager, use the standalone installer. [uv installation guide](https://docs.astral.sh/uv/getting-started/installation/)

**macOS**

```bash
curl -LsSf https://astral.sh/uv/install.sh | sh
```

**Windows**

```powershell
powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"
```

## 2. The command

```sh
uv tool install "scriptorium[google] @ git+https://github.com/aakankschit/Scriptorium"
scriptorium doctor --system
```

The `[google]` extra adds Google's client libraries for replies kept in a Google Doc. Omit it if you do not use that feature. When you update the app, run the install command again with `--reinstall` after `install` to update its backend too.

## 3. The app

Download the installer for your system. [Latest release](https://github.com/aakankschit/Scriptorium/releases/latest)

- **macOS.** Open `Scriptorium-<version>-arm64.dmg` and drag Scriptorium into Applications. The app ships without an Apple developer certificate. If macOS blocks the first launch, dismiss the warning and choose **Open Anyway** under **System Settings › Privacy & Security**.
  You can also run `xattr -dr com.apple.quarantine /Applications/Scriptorium.app` in Terminal.
- **Windows.** Run the NSIS installer, `Scriptorium-<version>-x64-Setup.exe`. If SmartScreen warns about the unsigned installer, choose **More info › Run anyway**.

The download includes Anthropic's Claude Code executable, which is covered by Anthropic's terms.

**Build from source.** Clone the repository and install the app's dependencies with Node.js.

```sh
git clone https://github.com/aakankschit/Scriptorium
cd Scriptorium/app
npm install
```

On macOS, run `npm run dist:dmg` for the disk image or `npm run dist` for the unpacked app. On Windows, run `npm run dist:nsis` for the installer or `npm run dist:win` for the unpacked app. Build output goes into `app/dist/`.

To use the backend from your checkout, run `uv tool install -e '.[google]' --force` from the repository root. [Build and run the desktop app](development.md#build-and-run)

## 4. Assistants in the window (agentic CLIs)

Each assistant in Scriptorium's assistant pane runs through its maker's own command-line agent on your own sign-in. After setup, click **Check again** in the assistant picker or in *Sign-in and keys…*.

### Claude (Claude Code)

Scriptorium bundles Claude Code for use with a key entered under *Sign-in and keys…*. To use your **Claude plan** or the Claude Code plugin, install the CLI and run `claude` to sign in.

[Claude Code setup](https://code.claude.com/docs/en/setup) · [Anthropic API keys](https://console.anthropic.com/settings/keys) · [Scriptorium plugin](../plugin/README.md)

**macOS**

```bash
curl -fsSL https://claude.ai/install.sh | bash  # or brew install --cask claude-code
```

**Windows**

Scriptorium's Claude Code setup on Windows requires Git for Windows, which includes Git Bash. `winget install Git.Git` in the prerequisites installs it. [Git for Windows](https://git-scm.com/downloads/win)

```powershell
irm https://claude.ai/install.ps1 | iex
```

In a fresh shell, run `claude --version` to verify the installation, then `claude` to sign in.

### ChatGPT (OpenAI Codex CLI)

On macOS, install with `brew install --cask codex`. On Windows, install Node.js and run `npm install -g @openai/codex` in PowerShell. If PowerShell blocks `npm.ps1`, use `npm.cmd` in place of `npm`. The npm command works on macOS too. [Codex CLI installation](https://developers.openai.com/codex/cli)

```sh
codex --version
codex login
codex login status
```

### Gemini (Google Antigravity CLI)

**macOS**

```bash
curl -fsSL https://antigravity.google/cli/install.sh | bash  # or brew install --cask antigravity-cli
```

The installer script places `agy` in `~/.local/bin`. Make sure that folder is on your `PATH`.

**Windows**

Install Antigravity CLI and make sure `agy` is on your `PATH`. [Antigravity CLI](https://antigravity.google/product/antigravity-cli)

On either system, run `agy --version` to verify the installation and `agy` to sign in with your Google account. Check that `agy --help` lists `acp`, which Scriptorium uses to talk to the CLI. If it is missing, run `agy update`.

### Local models ("On this Mac": Ollama + Codex CLI)

In the assistant picker, local models appear as **On this Mac** on macOS and **On this PC** on Windows. Both need Codex CLI and Ollama.

- **macOS.** Install with `brew install ollama` and start it with `ollama serve`, or download and open the app. [Ollama for macOS](https://ollama.com/download/mac)
- **Windows.** Install with `winget install Ollama.Ollama` or download the installer, then open Ollama. [Ollama for Windows](https://ollama.com/download/windows)

With Ollama running, pull a model and check that it is listed.

```sh
ollama pull qwen3.5
ollama list
```

### Quick check

Run this from any folder to check Quarto, LuaLaTeX, `latexdiff`, uv, Git and Git LFS. Missing Poppler and assistant CLIs are reported as notes. The check gives installation hints for your system.

```sh
scriptorium doctor --system
```

## First run

Open Scriptorium and choose **New Paper…** to start with an example figure, or **Open Paper…** to open an existing paper's folder. The status bar shows the backend, the Python that runs the paper's cells, and anything in the paper's setup that needs attention.

If the app cannot find `scriptorium`, run `scriptorium --help` in a new Terminal or PowerShell window. Use the install command on the opening screen if the command is missing. If you have just changed `PATH`, reopen Scriptorium so it picks up the change.

## With Claude Code

With Claude Code installed, the plugin adds skills for sending a round, taking comments in, drafting replies and working on figure cells, plus a `/comments` pane. [Claude Code setup](#claude-claude-code)

```sh
claude plugin marketplace add aakankschit/Scriptorium     # or the path of a checkout
claude plugin install scriptorium@scriptorium
```

See the [plugin guide](../plugin/README.md).

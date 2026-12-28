# Installing Scriptorium

[Download the installer for your computer](../README.md#download-and-install) and follow the instructions for macOS or Windows. Allow about 2 GB for the app and LaTeX, plus space for your papers and their environments.

## What comes with the app

| Included tool | What it does |
|---|---|
| Scriptorium backend and CPython 3.13 | Run the editor’s paper, review and export commands |
| Quarto | Render previews and journal documents |
| TinyTeX, LuaLaTeX and latexdiff | Typeset PDFs and mark changes between versions |
| uv | Build a separate Python environment for each new paper |
| Git and Git LFS | Save versions and track figure files |
| GitHub CLI (`gh`) | Sign in to GitHub and copy a paper from it; it keeps the sign-in |

## First launch

- **Preparing LaTeX** shows progress while Scriptorium unpacks its TeX installation. You can edit and preview HTML during preparation. PDF renders and diffs wait for it to finish.
- On macOS the writable installation lives in `~/Library/Application Support/Scriptorium/TinyTeX`. The Windows build targets `%LOCALAPPDATA%\Scriptorium\TinyTeX`.
- **New Paper…** creates a paper with an example figure. The default Python 3.13 environment uses the included interpreter. Building the environment downloads the paper’s Python packages. Selecting another Python version may download that interpreter too.
- **Open Paper…** opens an existing paper. Its Python environment appears in the status bar.

### The security warning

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

## Use your own tools

Open **Scriptorium › Setup…** on macOS or **Help › Setup…** on Windows. Each row shows where its tool comes from.

![Setup showing the tools the app found, each marked Bundled](images/setup.webp)

- Choose **Use my own…** beside a tool and select its executable. For LaTeX, select the folder containing the TeX binaries.
- Choose **Use the bundled one** to clear an override. Reopen the paper to apply a tool change to its backend session.
- Scriptorium can install missing TeX packages into its own TinyTeX. With a custom installation, install packages there using its package manager.

<a id="4-assistants-in-the-window-agentic-clis"></a>

## Assistants in the window

Writing, rendering and exporting work without an assistant. Choose any of the four options below to add chat. If you want to [create custom agents](custom-agents.md) or run parallel reviews, use a [build from `main`](development.md#build-and-run). The v0.4.0 installers predate those features.

Each assistant in Scriptorium's assistant pane runs through its maker's own command-line agent on your own sign-in. After setup, click **Check again** in the assistant picker or in *Sign-in and keys…*.

### Claude (Claude Code)

Scriptorium bundles Claude Code for use with a key entered under *Sign-in and keys…*. To use your **Claude plan** or the Claude Code plugin, install the CLI and run `claude` to sign in.

[Claude Code setup](https://code.claude.com/docs/en/setup) · [Anthropic API keys](https://console.anthropic.com/settings/keys) · [Scriptorium plugin](../plugin/README.md)

**macOS**

```bash
curl -fsSL https://claude.ai/install.sh | bash  # or brew install --cask claude-code
```

**Windows**

The Windows build includes the Git Bash that Claude Code needs. For a standalone Claude Code installation, follow the maker’s setup instructions. [Git for Windows](https://git-scm.com/downloads/win)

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

### Optional Claude Code plugin

With the standalone Claude CLI installed, run these commands to add the review skills and the `/comments` pane. [Plugin guide](../plugin/README.md)

```sh
claude plugin marketplace add aakankschit/Scriptorium
claude plugin install scriptorium@scriptorium
```

## Optional terminal command

The desktop installer keeps its backend inside the app. For a separate `scriptorium` command in Terminal or PowerShell, install uv and run the commands below. [Install uv](https://docs.astral.sh/uv/getting-started/installation/)

```sh
uv tool install "scriptorium[google] @ git+https://github.com/aakankschit/Scriptorium.git"
uv tool update-shell
```

Open a new shell and run `scriptorium --help`. [CLI reference](command.md)

## For developers

Use Node.js 22. From the checkout, run `cd app` and `npm ci`.

| Command inside app/ | Result |
|---|---|
| `npm run toolchain` | Fetch pinned archives, verify their hashes and prepare the native toolchain under vendor/ |
| `npm run dev` | Start the editor with live reload |
| `npm run dist:dmg` | Fetch the toolchain, build the Apple silicon app and write the DMG under dist/next/ |

To develop the backend, run `uv sync --extra google` at the repository root. In Setup, choose the backend executable from that checkout’s .venv. Alternatively, with the app closed, set `backendOverride` in settings.json to the full path of that executable. Quote paths containing spaces inside the command string. Clearing the setting restores the bundled backend.

[Build and test instructions](development.md#build-and-run) · [Toolchain layout](toolchain-contract.md)

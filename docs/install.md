# Installing Scriptorium

The app needs Quarto, LaTeX, and the `scriptorium` command, so install the prerequisites and the command before opening the app.

## What you need

- [Quarto](https://quarto.org/docs/get-started/) (required for previews, PDFs, Word exports and diffs).
- A LaTeX install with LuaLaTeX for PDFs (`quarto install tinytex --update-path` is enough to start) and `latexdiff` for diffs (`tlmgr install latexdiff`).
- [uv](https://docs.astral.sh/uv/getting-started/installation/) (it brings the Python, 3.11 or later), git and [Git LFS](https://git-lfs.com).
- For the app: a Mac with Apple silicon, on macOS 13 or later. To build it yourself, [Node](https://nodejs.org) as well (built and tested with 25).
- poppler (`pdftotext`, `pdfimages`) is optional; `scriptorium fig check` uses it.
- For the assistant pane in the app: the command-line agent for whichever assistant(s) you plan to use (see [Assistants in the window](#4-assistants-in-the-window-agentic-clis)).

## 1. Prerequisites

### Quarto

Download and run the macOS `.pkg` installer from [quarto.org/docs/get-started](https://quarto.org/docs/get-started/), or install with Homebrew:

```bash
brew install --cask quarto
```

Verify that Quarto is installed and healthy:

```bash
quarto --version
quarto check
```

### LaTeX (LuaLaTeX and latexdiff)

If you do not already have TeX Live or MacTeX, install TinyTeX through Quarto and add `latexdiff`:

```bash
quarto install tinytex --update-path
tlmgr install latexdiff
```

If `tlmgr` is not found on your `PATH` (for instance, if TinyTeX was installed without `--update-path`), run TinyTeX's binary directly or add it to your `PATH`:

```bash
~/Library/TinyTeX/bin/universal-darwin/tlmgr install latexdiff
~/Library/TinyTeX/bin/universal-darwin/tlmgr path add
```

Scriptorium locates TinyTeX automatically even when it is not on your `PATH`.

### uv, git and Git LFS

- **uv** ([docs.astral.sh/uv/getting-started/installation](https://docs.astral.sh/uv/getting-started/installation/)):

  ```bash
  curl -LsSf https://astral.sh/uv/install.sh | sh   # or: brew install uv
  ```

- **git and Git LFS** ([git-lfs.com](https://git-lfs.com)) — run `xcode-select --install` first if `git` is not installed yet:

  ```bash
  brew install git-lfs
  git lfs install
  ```

- **poppler** (optional, provides `pdftotext` and `pdfimages` for `scriptorium fig check`):

  ```bash
  brew install poppler
  ```

## 2. The command

```bash
uv tool install "scriptorium[google] @ git+https://github.com/aakankschit/Scriptorium"
scriptorium --help
```

The `[google]` part adds Google's client libraries, for the reply kept in a Google Doc; leave it off (`"scriptorium @ git+https://…"`) if you won't use that. The same line with `--reinstall` after `install` brings a later version; do it whenever you take a later app, since the two are released together.

## 3. The app

**Download it.** Take `Scriptorium-<version>-arm64.dmg` from the [latest release](https://github.com/aakankschit/Scriptorium/releases/latest), open it, and drag Scriptorium into Applications.

The app is not signed with an Apple developer certificate, so macOS refuses a downloaded copy the first time it is opened. Allow it once, either way:

- open it, dismiss the warning, then press **Open Anyway** under **System Settings › Privacy & Security**; or
- in Terminal: `xattr -dr com.apple.quarantine /Applications/Scriptorium.app`

The download is large (the app carries Claude Code's executable for its assistant pane, which is Anthropic's and under Anthropic's terms, not this repository's licence).

**Or build it**, which takes a few minutes and is not stopped by macOS:

```bash
git clone https://github.com/aakankschit/Scriptorium
cd Scriptorium/app
npm install
npm run dist:dmg        # -> dist/Scriptorium-<version>-arm64.dmg, to open and drag into Applications
```

`npm run dist` builds only the app, at `dist/mac-arm64/Scriptorium.app`. If you are working on Scriptorium itself, install the command from the checkout instead, so the app runs your working copy: `uv tool install -e '.[google]' --force` from the repository's root.

## 4. Assistants in the window (agentic CLIs)

Each assistant in Scriptorium's assistant pane runs through its maker's own command-line agent on your own sign-in. You only need to install the CLI(s) for the assistant(s) you plan to use. After installing and signing in from Terminal, click **Check again** in the assistant picker (or *Sign-in and keys…*).

### Claude (Claude Code)

- **Site:** [claude.com/product/claude-code](https://claude.com/product/claude-code) · [Documentation](https://code.claude.com/docs/en/overview)
- Scriptorium bundles Claude Code inside the app, so using an [Anthropic API key](https://console.anthropic.com/settings/keys) (entered under *Sign-in and keys…*) requires no separate CLI install.
- To run Claude on your **Claude plan** (or to use the [Claude Code plugin](../plugin/README.md) in Terminal), install Claude Code and sign in once:

  ```bash
  curl -fsSL https://claude.ai/install.sh | bash    # or: brew install --cask claude-code
  claude --version
  claude                                           # follow the prompt to sign in with your Claude account
  ```

### ChatGPT (OpenAI Codex CLI)

- **Site:** [developers.openai.com/codex/cli](https://developers.openai.com/codex/cli) · [GitHub](https://github.com/openai/codex)

```bash
brew install --cask codex                        # or: npm install -g @openai/codex
# standalone script: curl -fsSL https://chatgpt.com/codex/install.sh | sh
codex --version
codex login                                      # sign in with your ChatGPT account
codex login status                               # confirm sign-in
```

### Gemini (Google Antigravity CLI)

- **Site:** [antigravity.google](https://antigravity.google) · [Antigravity CLI](https://antigravity.google/product/antigravity-cli)

```bash
curl -fsSL https://antigravity.google/cli/install.sh | bash   # or: brew install --cask antigravity-cli
agy --version
agy --help | grep -w acp                         # confirm ACP support (if absent, run: agy update)
agy                                              # run once to sign in with your Google account
```

The installer script places `agy` in `~/.local/bin`, so make sure `~/.local/bin` is on your `PATH`.

### Local models ("On this Mac": Ollama + Codex CLI)

- **Site:** [ollama.com](https://ollama.com) · [macOS download](https://ollama.com/download/mac)

Scriptorium runs local models through Codex pointed at Ollama, so both **Codex CLI** (above) and **Ollama** are required:

```bash
brew install ollama                              # or download the app from ollama.com/download/mac
ollama serve                                     # or open the Ollama app
ollama pull qwen3.5                              # pull a tool-capable model (7B+ parameters recommended)
ollama list                                      # verify installed models
```

### Quick check

Run this in Terminal from any folder to check the required tools, including TeX in the usual TinyTeX and TeX Live folders. Missing optional tools and assistant CLIs are reported as notes.

```bash
scriptorium doctor --system
```

## First run

Open Scriptorium and choose **New Paper…** (a folder laid out for you, with an example figure) or **Open Paper…** (the folder of a paper you have). The status bar at the foot of the window says what the app found: the backend, the Python that runs the paper's cells, and anything about the paper's setup that needs attention. If instead the opening screen says it cannot find `scriptorium`, the command is not installed where the app looks (your shell's PATH): the message gives the line that installs it, and `scriptorium --help` in a new Terminal window shows whether it is there. If you install or sign into an assistant CLI while Scriptorium is open, click **Check again** in the assistant picker.

## With Claude Code

With [Claude Code](#claude-claude-code) installed, the plugin in `plugin/` adds skills and agents for the steps that need judgment (sending a round, taking comments in and triaging them, working through them with drafted rewrites, the reply, figures as cells) and a `/comments` pane:

```bash
claude plugin marketplace add aakankschit/Scriptorium     # or the path of a checkout
claude plugin install scriptorium@scriptorium
```

See [plugin/README.md](../plugin/README.md).

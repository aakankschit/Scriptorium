# Developing Scriptorium

```bash
uv sync
uv run pytest -m "not e2e"                                     # seconds: no Quarto, LaTeX or network
SCRIPTORIUM_TEST_PYTHON=/path/to/kernel/python uv run pytest   # plus a review round, the figure tools and a fresh scaffold, end to end
```

The end-to-end tests skip themselves when Quarto, LaTeX, latexdiff, uv or a kernel Python with matplotlib, pandas and jupyter-cache is missing. The scaffold test builds a paper environment with `uv sync`, so it needs uv's cache or a network.

The paper template is `src/scriptorium/data/template/` (Copier, with `[[ ]]` and `[% %]` as its Jinja delimiters so Quarto's `{{< >}}` shortcodes pass through). Its questions are in `src/scriptorium/data/questions.yml`.

The desktop app's build steps, tests, and layout are below ([Build and run](#build-and-run), [Tests](#tests), [Layout](#layout)). The plugin has its own steps in [plugin/README.md](../plugin/README.md) (under *Develop*).

## Cutting a release

1. Bump `version` in `app/package.json` and `app/package-lock.json` (for example `npm --prefix app version <x.y.z> --no-git-tag-version`), then commit the change.
2. Push a matching `v*` tag:

   ```bash
   git tag v<x.y.z>
   git push origin v<x.y.z>
   ```

3. Wait for the **Release** workflow (`.github/workflows/release.yml`) to finish. It builds both the macOS `.dmg` and the Windows NSIS installer, verifies the Windows installer on `windows-latest`, and creates a draft GitHub release containing both installers and `SHA256SUMS.txt`.
4. Review the draft release on GitHub and publish it. The draft is not visible at `/releases/latest` until it is published.

To build and verify both installers without creating a release, run the **Release** workflow manually from the Actions tab or with:

```bash
gh workflow run release.yml --ref <branch>
```

Download the resulting artifacts from the run (for example `gh run download <run-id> -n windows-installer` or `-n macos-dmg`); each build job also writes its installer filename and SHA-256 to the workflow run summary.

Every push and pull request CI run (`.github/workflows/ci.yml`) also uploads the Windows installer as the `scriptorium-windows-x64-installer` artifact.

## Build and run

To build the desktop app from a checkout, install Node.js and the usual prerequisites, including Quarto. Release builds use Node.js 22. [Installing](install.md)

From the repository root, install the backend from the checkout and the app's dependencies:

```sh
uv tool install -e '.[google]' --force
cd app
npm install
```

If PowerShell blocks `npm.ps1`, use `npm.cmd` in place of `npm`.

| Build | macOS | Windows |
|---|---|---|
| Unpacked app | `npm run dist` | `npm run dist:win` |
| Installer | `npm run dist:dmg` | `npm run dist:nsis` |

The unpacked apps are `dist/mac-arm64/Scriptorium.app` and `dist\win-unpacked\Scriptorium.exe`. Open the app and choose **File › Open Paper…**, or pass the paper's folder when you launch it. A paper opens in one window at a time.

**macOS**

```bash
open -a "$PWD/dist/mac-arm64/Scriptorium.app" --args "$HOME/path/to/paper"
```

**Windows (PowerShell)**

```powershell
.\dist\win-unpacked\Scriptorium.exe "$HOME\path\to\paper"
```

The installers are `dist/Scriptorium-<version>-arm64.dmg` and `dist\Scriptorium-<version>-x64-Setup.exe`. [Installing a released copy](../README.md#install)

While working on the app itself, `npm run dev` starts it with live reload.

## Tests

From `app/`:

```sh
npm test            # unit tests (vitest)
npm run e2e         # builds, then drives the real app on a scratch paper (Playwright)
npm run typecheck
```

The end-to-end tests need Quarto and a LaTeX installation. Their windows open without taking the keyboard. `e2e/debug.mjs` opens the app on any folder and saves a picture of the window, which is how to look at a change.

`SCRIPTORIUM_SHOTS=folder` saves pictures of the window as the tests go, and `SCRIPTORIUM_THEME=dark` runs them in the dark theme.

### Running against the packaged app

To point the end-to-end test runner at the unpacked app, set `SCRIPTORIUM_PACKAGED` to the executable path. In the other examples below, set environment variables with `$env:NAME = 'value'` if you are using PowerShell.

**macOS**

```bash
SCRIPTORIUM_PACKAGED="$PWD/dist/mac-arm64/Scriptorium.app/Contents/MacOS/Scriptorium" npx playwright test
```

**Windows (PowerShell)**

```powershell
$env:SCRIPTORIUM_PACKAGED = "$PWD\dist\win-unpacked\Scriptorium.exe"
npx playwright test
Remove-Item Env:SCRIPTORIUM_PACKAGED
```

### Stand-ins and isolation

Every test launch runs this checkout's backend (`uv run --project <repository> scriptorium`), not whichever `scriptorium` is on the `PATH`, unless a test names a stand-in backend of its own.

- **Assistants.** No test talks to an assistant, spends anything, or sees your key or sign-in: Claude runs on `e2e/fake-claude.mjs` (streaming words, approvals, and questions with the key in memory only).
  Other assistants use stand-ins (`e2e/fake-codex.mjs`, `e2e/fake-acp.mjs`) or "not installed".
- **Assistant modes.** Every test launch runs in Ask first unless the test names another mode (`launch(paper, undefined, { mode })`; `mode: null` leaves each assistant in its default). `e2e/modes.spec.ts` checks that the stand-ins honour the permission mode or approval policy they are given.
- **Python and conda.** No test touches a real Python environment or real conda. Stand-ins live in temporary folders (`tests/standins.py`, shared with backend tests): real venvs with nothing installed, a fake `matplotlib` that draws a PNG, and a fake `conda` that lists given environments.
  The test paper uses Quarto's `markdown` engine so previews render without Jupyter.
- **Journal formats.** Stand-ins (`tests/serve_fake_formats.py`) run the real backend with a made-up journal and small bundle, so no journal's LaTeX class is needed. Nothing is downloaded, fetch requests are only recorded, and your own journals folder is untouched.
  - One test runs the Journals window on the real backend with a temporary journals folder: adds a journal in each non-downloading way (Springer Nature by name/style, RSC by name, ACS from `achemso`, a definition file, a local Quarto format), sets one as the paper's, and removes them.
- **New papers.** Made in temporary folders by the real `scriptorium new`, skipping the uv build step, under a test git identity.
- **Zotero.** No test talks to Zotero on your computer. Launches point the backend at an address where nothing answers ("not open"), or in `e2e/references.spec.ts` at a stand-in (`tests/fakezotero.py`, started with `uv run`) whose request log verifies Zotero is only read.
- **Google.** No test talks to Google or sees your sign-in. Reply tests run the real backend against a stand-in (`tests/serve_fake_google.py`, started with `uv run`), which records requests for the tests to read.

### Opt-in live and real-tool checks

These checks use real tools or accounts and run only when explicitly requested:

- **Live assistants:** `SCRIPTORIUM_LIVE=claude,chatgpt,gemini npx vitest run tests/live.test.ts` runs a three-message exchange with each named assistant on a made-up paper using your own plans; `SCRIPTORIUM_LIVE=claude-modes` has the real Claude Code make an edit in each mode.
- **Real Python and Jupyter:** `SCRIPTORIUM_TEST_PYTHON=/path/to/python npx playwright test e2e/figures.spec.ts` renders the fixture paper through Jupyter and runs its figure cell with an interpreter that has Jupyter, `jupyter-cache`, `matplotlib`, and `pandas` (nothing is installed into it).
- **Real journal formats:** `SCRIPTORIUM_REAL_FORMATS=1 npx playwright test e2e/formats.spec.ts` sets a JCTC paper's PDF with the journal's class and builds and proves a bundle (takes some minutes).
- **Real uv environment:** `SCRIPTORIUM_REAL_UV=1 npx playwright test e2e/newPaper.spec.ts` creates a paper with **Build it now** (uv downloads template packages into `.venv`), opens it, renders its preview through Jupyter, and runs its example figure cell.
- **Live Google:**

  ```sh
  SCRIPTORIUM_LIVE_GOOGLE=1 npx playwright test e2e/live-google.spec.ts
  ```

  Runs on a made-up paper with whoever is signed in (`scriptorium google status`): creates a folder, Doc, and diff PDF named "Scriptorium live check" (unshared), checks in-place Doc updates, posts a comment and reply and verifies they survive an update, then moves all three to Drive's bin.

## Layout

Inside `app/`:

| Folder | What is in it |
|---|---|
| `src/main/` | The main process: the backend process, the render queue, the shadow, the file watcher, the assistants (`assistant.ts`, and `claude.ts`, `codex.ts`, `acp.ts`, `ollama.ts` for each) and the API key (`secrets.ts`) |
| `src/preload/` | The bridge to the window (`index.ts`) and the script that runs inside the preview (`preview.ts`) |
| `src/renderer/` | The window: React components, the editor, the store |
| `src/shared/` | Types, the JSON-RPC client, and the text matching behind scroll sync |

Settings are kept in `~/Library/Application Support/Scriptorium/settings.json` on macOS and `%APPDATA%\Scriptorium\settings.json` on Windows. The `backendCommand` setting defaults to `scriptorium`.

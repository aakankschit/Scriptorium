# Developing Scriptorium

```bash
uv sync
uv run pytest -m "not e2e"                                     # seconds: no Quarto, LaTeX or network
SCRIPTORIUM_TEST_PYTHON=/path/to/kernel/python uv run pytest   # plus a review round, the figure tools and a fresh scaffold, end to end
```

Every test runs with a scratch settings folder. A guard in `tests/conftest.py` (`scratch_config_dir`, applied to every test) sets `SCRIPTORIUM_CONFIG_DIR` to a temporary folder, so no test reads or writes the real `~/.config/scriptorium` (the Google sign-in, the copy of GitHub's issues).

Three test files are blind contract tests: `tests/test_issues_contract.py`, `tests/test_sync_contract.py` and `tests/test_amendments_contract.py`. They were written from [the contract](collaboration-contract.md) alone, without reading the implementation, so they check what was agreed and not what the code happens to do. Do not edit them to make code pass: a failure means the code or the contract is wrong. Each file's docstring lists what it leaves unpinned.

`tests/real_github_shapes.json` holds GitHub's own answers, fetched from a public repository without signing in, with the logins and texts replaced by made-up ones. `test_github_shapes` in `tests/test_issues.py` reads the code against it, so the code is checked against GitHub's real field names and not only against the stand-in's.

The end-to-end tests skip themselves when Quarto, LaTeX, latexdiff, uv or a kernel Python with matplotlib, pandas and jupyter-cache is missing. The scaffold test builds a paper environment with `uv sync`, so it needs uv's cache or a network.

The paper template is `src/scriptorium/data/template/` (Copier, with `[[ ]]` and `[% %]` as its Jinja delimiters so Quarto's `{{< >}}` shortcodes pass through). Its questions are in `src/scriptorium/data/questions.yml`.

Copier loads the extension in `packaging/jinja2-ansible-filters/`. Keep filters used by older template tags when adding or changing a filter, because Update Paper Template renders the old and new versions. Project installs with uv use the local source. For a wheel-only installation, supply both the Scriptorium wheel and the filter wheel from the same checkout.

The desktop app's build steps, tests, and layout are below ([Build and run](#build-and-run), [Tests](#tests), [Layout](#layout)). The plugin has its own steps in [plugin/README.md](../plugin/README.md) (under *Develop*).

## Cutting a release

1. Bump the release version in `pyproject.toml` and `src/scriptorium/__init__.py`, refresh `uv.lock` with `uv lock`, and update `version` in `app/package.json` and `app/package-lock.json` (for example `npm --prefix app version <x.y.z> --no-git-tag-version`), then commit the change.
2. Push a matching `v*` tag:

   ```bash
   git tag v<x.y.z>
   git push origin v<x.y.z>
   ```

3. Wait for the **Release** workflow (`.github/workflows/release.yml`) to finish. It builds both the macOS `.dmg` and the Windows NSIS installer, verifies the Windows installer on `windows-latest`, and creates a draft GitHub release containing both installers and `SHA256SUMS.txt`.
4. Review the draft release on GitHub and publish it. The draft is not visible at `/releases/latest` until it is published.
5. In the [README](../README.md), update the displayed version, installer sizes and the `[mac]`, `[win]` and `[sums]` links to the published assets. Check that each button downloads the right installer and that the checksums match the release. Update the availability notes in the README and guides for any features that have shipped.

To build and verify both installers without creating a release, run the **CI** workflow manually from the Actions tab or with:

```bash
gh workflow run ci.yml --ref <branch>
```

Download the artifacts with `gh run download <run-id> -n installer-windows` or `-n installer-macos`. The run summary records installer hashes. Manual CI keeps installers and smoke evidence for seven days. Release workflow runs keep them for 30 days. Push and pull request CI runs execute the Python and app checks.

For test downloads alone, run `gh workflow run release.yml --ref <branch>`. Branch builds include `test-<short-commit>` in the installer filenames and leave the published release unchanged. The Windows checks exercise the installed app with a simulated GitHub account, including right-click comments, navigation between edits and copying data paths.

If Springer’s template server is unavailable, the build can recover the two required TeX files from the corresponding v0.4.0 installer. The builder verifies the installer and each file against the SHA-256 values in `app/toolchain.json`. A checksum mismatch stops the build.

## Build and run

To try [custom agents](custom-agents.md) before the next release, use Git and Node.js 22 on the platform you want to build for. On Windows, make sure `7z` is on your PATH. The packaging commands fetch the bundled tools.

For a fresh checkout, clone the full repository so the build can package the paper templates from earlier releases.

```sh
git clone https://github.com/aakankschit/Scriptorium.git
cd Scriptorium
```

From the repository root, install the app dependencies, then choose the unpacked app or installer command for your platform.

```sh
cd app
npm ci
```

If PowerShell blocks `npm.ps1`, use `npm.cmd` in place of `npm`.

| Build | macOS | Windows |
|---|---|---|
| Unpacked app | `npm run dist` | `npm run dist:win` |
| Installer | `npm run dist:dmg` | `npm run dist:nsis` |

The unpacked apps are `dist/next/mac-arm64/Scriptorium.app` and `dist\next\win-unpacked\Scriptorium.exe`. Open the app and choose **File › Open Paper…**, or pass the paper's folder when you launch it. A paper opens in one window at a time.

**macOS**

```bash
open -a "$PWD/dist/next/mac-arm64/Scriptorium.app" --args "$HOME/path/to/paper"
```

**Windows (PowerShell)**

```powershell
.\dist\next\win-unpacked\Scriptorium.exe "$HOME\path\to\paper"
```

The installers are `dist/next/Scriptorium-<version>-arm64.dmg` and `dist\next\Scriptorium-<version>-x64-Setup.exe`. [Installing a released copy](../README.md#download-and-install)

While working on the app itself, `npm run dev` starts it with live reload.

## Tests

From `app/`:

```sh
npm test            # unit tests (vitest)
npm run e2e         # builds, then drives the real app on a scratch paper (Playwright)
npm run typecheck
```

Before a change is called done, run every spec in `e2e/`, one command per spec (`npx playwright test e2e/<name>.spec.ts`). One spec is not enough: a fault in the whole window, such as a broken store or a crash on start, can leave the spec you ran passing and show only in the others.

The end-to-end tests need Quarto and a LaTeX installation. Their windows open without taking the keyboard. `e2e/debug.mjs` opens the app on any folder and saves a picture of the window, which is how to look at a change.

`SCRIPTORIUM_SHOTS=folder` saves pictures of the window as the tests go, and `SCRIPTORIUM_THEME=dark` runs them in the dark theme.

### Running against the packaged app

To point the end-to-end test runner at the unpacked app, set `SCRIPTORIUM_PACKAGED` to the executable path. In the other examples below, set environment variables with `$env:NAME = 'value'` if you are using PowerShell.

**macOS**

```bash
SCRIPTORIUM_PACKAGED="$PWD/dist/next/mac-arm64/Scriptorium.app/Contents/MacOS/Scriptorium" npx playwright test
```

**Windows (PowerShell)**

```powershell
$env:SCRIPTORIUM_PACKAGED = "$PWD\dist\next\win-unpacked\Scriptorium.exe"
npx playwright test
Remove-Item Env:SCRIPTORIUM_PACKAGED
```

### Workspace usability checks

From `app/`, run `npm run build && npx playwright test workspace.spec.ts parallel.spec.ts resume-chats.spec.ts chat-window.spec.ts modes.spec.ts reviews.spec.ts comment-rail.spec.ts` for the automated checks. For a usability session, use a disposable paper and repeat at a narrow window width in dark mode. Record time to completion, wrong selections, and anything the reader could only find with a hint.

- Ask a reader to locate a named submission with at least 80 newer entries, identify a specific change in it, then show how the current draft differs. Watch which comparison they choose first.
- Open an annotated file, place the cursor on a marked line, and resize the window. Check that only the marker is highlighted. Open the thread from that marker, quit with it open, and confirm the file returns with the comments minimized.
- Enter a response, minimize the comments panel, then insert a paragraph above the marked sentence. Reopen the comment from its marker. Repeat at 880 × 560, with two comments on the same sentence and a pending assistant approval. Check the response, its position and the approval after each change.
- Leave an edit awaiting approval and a message half written. Start two reviews, stop just one, then return to the draft. Check whether the reader can identify which run finished and whether the original approval is still waiting.
- Start four chats using the button and the Assistant menu. Leave two messages unsent, focus a chat, then return to the grid. Check that all prompts, answers and selected agents stayed with their chats.
- Quit with all four chats open. Reopen the paper with the same app profile, send a distinct follow-up in each tile and verify that each picks up only its own conversation. Repeat with an unanswered approval, a queued message and a private edit. Check that nothing runs on startup and that an outside edit made while closed blocks the conflicting proposal.
- Propose different replacements for the same sentence in two private chats. Accept both private edits, apply one to the paper, then check that the other is blocked and still available to copy. Undo the first change. Repeat with an outside edit between review and application.
- In two Gemini chats, choose **Auto** and **Ask first** respectively. Repeat file reads, searches and inspection commands. Confirm that Auto lets them finish without prompting and still asks about an edit and a command with output redirection. Stop one chat while the others are working.
- Offer two valid journal definitions, a broken one and one to skip. Ask which are usable, which file needs repair and which format the paper will export with. Verify that importing left the paper's settings alone.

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
- **GitHub.** Sign-in is `gh`'s own, so it is shared with any `gh` a developer uses in Terminal. Tests and e2e never use it: they run on the stand-in below, behind a guard, and never sign in or out of a real account. Nothing has been run against real GitHub yet. No test reaches GitHub, or the `gh` of whoever runs it. `tests/fakegh.py` is a stand-in for `gh` driven by a folder (`state.json`, `control.json`, `calls.jsonl`): signed in or out, repositories, issues, and failures such as offline or forbidden. Its docstring is the manual, and `FakeGitHub(folder).activate(monkeypatch)` points a test at it. Git remotes are bare repositories on disk, redirected so the paper still shows a `github.com` address.
  - A guard in `tests/conftest.py` (`no_real_github`, applied to every test) points `SCRIPTORIUM_GH` at a signed-out stand-in and clears `GH_TOKEN` and `GITHUB_TOKEN`, so a test that forgot to install its own stand-in cannot run the real `gh`.
  - Every e2e launch has a stand-in for GitHub, signed out unless the test passes `launch(paper, undefined, { github })` to seed it (who is signed in, repositories, issues). The app is told about it through the `ghPath` setting, which wins over any `gh` on the PATH. `Running.github` holds its folder for the test to read.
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

Settings are kept in `~/Library/Application Support/Scriptorium/settings.json` on macOS and `%APPDATA%\Scriptorium\settings.json` on Windows. An empty `backendOverride` selects the bundled backend when available and falls back to `scriptorium` on PATH.

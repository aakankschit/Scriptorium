# Bundled toolchain: the contract

Three workers build on this at once (app main process, Python backend, packaging/CI). Each owns
its own files; this file is what they agree on. Facts come from `docs/toolchain-spike.md`.

## Layout

- **Packaged app:** `<process.resourcesPath>/toolchain/` holds `quarto/`, `python/`, `uv/`, `git/`,
  `TinyTeX.tar.gz` and `manifest.json` (a copy of `app/toolchain.json` plus a `toolchainId`
  string that changes whenever any pinned component or the TeX package list changes).
  Placed there by electron-builder `extraResources` (outside the asar, read-only).
- **Development (unpackaged `electron-vite dev`, e2e on `out/`):** the same tree is
  `app/vendor/<platform>-<arch>/` when it exists. If neither exists, the app behaves as today
  (system tools), so contributors without a vendor build still work.
- **Writable TeX:** macOS `~/Library/Application Support/Scriptorium/TinyTeX`, Windows
  `%LOCALAPPDATA%\Scriptorium\TinyTeX`. Never inside the app, never the user's own
  `~/Library/TinyTeX` / `%APPDATA%\TinyTeX`.

## First-run TeX unpack (app main process)

- Unpack `TinyTeX.tar.gz` into a sibling temp folder `TinyTeX.partial-<random>`, write the
  marker file `.scriptorium-toolchain` (content: the manifest's `toolchainId`) last, then rename
  into place. A `TinyTeX` folder without a matching marker is treated as absent: move it to
  `TinyTeX.old-<timestamp>` and unpack again (delete old ones after success).
- Runs before the first PDF render or diff needs it, with visible progress in the window
  (it takes tens of seconds). HTML preview and editing never wait for it.

## Tool resolution (one place: the app main process)

Order for every tool: **explicit setting → bundled → system**.

| Tool | Setting | Bundled path (macOS / Windows) |
|---|---|---|
| backend | `backendCommand` (default `""` = not set) | `python/bin/python3` / `python\python.exe` |
| Quarto | `quartoPath` | `quarto/bin/quarto` / `quarto\bin\quarto.exe` |
| TeX bin folder | `texBin` | `<writable TeX>/bin/universal-darwin` / `<writable TeX>\bin\windows` |
| uv | — | `uv/uv` / `uv\uv.exe` |
| git | — | `git/bin/git` / `git\cmd\git.exe` |

- The **child environment** every spawned process gets: PATH = bundled dirs (quarto bin, uv,
  git bin, git-core; on Windows also `TinyTeX\tlpkg\tlperl\bin`) + TeX bin folder + the
  login-shell / system PATH. `GIT_EXEC_PATH` = bundled git-core when bundled git is used.
- **Backend argv** (everywhere the backend is run: `backend.ts`, `newPaper.ts`, `peer.ts`, and
  any other `backendCommand` use): bundled → `[python, '-I', '-B', '-m', 'scriptorium', ...args]`;
  setting set → `splitCommand(backendCommand)` + args (keeps the developer's editable install);
  neither → `scriptorium` on PATH as today.
- **Environment variables the app sets for the backend** (the Python side reads them):
  - `SCRIPTORIUM_TEX_BIN` — the TeX bin folder chosen above. When set, the backend uses only it
    for lualatex/latexdiff/tlmgr/kpsewhich (no `TEX_GLOBS`, no Homebrew or `/usr/local` guesses).
  - `SCRIPTORIUM_TEX_OWNED=1` — that TeX is the app-owned one, so the backend may run
    `tlmgr install` into it on its own. Unset for a user's own TeX: then only tell them.
  - `SCRIPTORIUM_TOOLCHAIN` — the toolchain root, for `doctor` to report what is bundled.
  - `SCRIPTORIUM_NO_SYSTEM_TOOLS=1` — **test switch**, never set by default. App: no login-shell
    PATH, no `USUAL` folders, only bundled dirs + `/usr/bin:/bin` (macOS) or `System32` (Windows).
    Backend: no `TEX_GLOBS`, no conda root probing, `shutil.which` only on the given PATH.

## Things already known to need care

- `python/bin/scriptorium`'s shebang points at the build folder: never run it; use `-m`.
- Bytecode: precompile at build time (`compileall`), run with `-B` so nothing is written into
  the signed app.
- `scaffold.py:380`, `:399`, `:406` report success after a failed `uv sync` / first commit:
  must surface as an error the New Paper window shows.
- A fresh machine may have no git identity: New Paper sets repo-local `user.name` / `user.email`
  from its author fields when none is configured.
- Tests on this Mac pass for the wrong reason unless run with a fresh `HOME`, a scrubbed PATH
  and `SCRIPTORIUM_NO_SYSTEM_TOOLS=1` (the spike's `smoke-toolchain.sh` sandbox is the model).
  The opposite case must also be tested: the packaged app with the real home and login-shell
  PATH must still report the bundled backend version and bundled tool paths.

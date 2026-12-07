# Desktop toolchain contract

The installer carries the native toolchain in Electron's Resources/toolchain, outside the asar. Development builds use `app/vendor/<platform>-<arch>` when present. The manifest records upstream archive hashes, the toolchain ID derived from the pins and the build ID including the local backend. The app treats Resources as read-only.

## Tool selection

Setup prefers an explicit choice, then the shipped copy, then the login PATH. An unavailable explicit choice appears as Missing. Paths in this table are relative to the toolchain, except for the writable TeX installation.

| Setup row | Setting | Apple silicon | Windows x64 |
|---|---|---|---|
| Backend | `backendOverride` | `python/bin/python3` | `python/python.exe` |
| Quarto | `quartoPath` | `quarto/bin/quarto` | `quarto/bin/quarto.exe` |
| LaTeX | `texBin` | `TinyTeX/bin/universal-darwin` | `TinyTeX/bin/windows` |
| uv | `uvPath` | `uv/uv` | `uv/uv.exe` |
| Git | `gitPath` | `git/bin/git` | `git/cmd/git.exe` |
| Git LFS | `lfsPath` | `git/libexec/git-core/git-lfs` | `git/ucrt64/bin/git-lfs.exe` |
| GitHub CLI | `ghPath` | `gh/bin/gh` | `gh/bin/gh.exe` |

- Launch the bundled backend with the interpreter and `-I -B -m scriptorium`. An explicit backend command may include arguments.
- Subprocesses inherit the selected tools ahead of the system PATH. For bundled Git, set `GIT_EXEC_PATH` to `git/libexec/git-core` on macOS or `git/ucrt64/libexec/git-core` on Windows. A custom Git LFS can override Git's subcommand search.
- On Windows, include PortableGit's `ucrt64/bin` for LFS and TinyTeX's `tlpkg/tlperl/bin` for Perl. Exclude PortableGit's `usr/bin` from the added directories. Pass `git/bin/bash.exe` as `CLAUDE_CODE_GIT_BASH_PATH` unless the user supplied a value.
- GitHub's `gh` is pinned from the official `cli/cli` release archive and its licence goes in the notices. Its folder is **not** added to the PATH, so an assistant's shell cannot find it through the app. The app exports the resolved path as `SCRIPTORIUM_GH` and removes the variable when `gh` is missing. The backend uses `$SCRIPTORIUM_GH` when it names an executable, else `gh` on the PATH. A person's own `gh` is the fallback, and `ghPath` overrides both. `gh` keeps its own sign-in, so a person already signed in to `gh` is signed in to Scriptorium.
- `SCRIPTORIUM_TOOLCHAIN` identifies the toolchain root for diagnostics. `SCRIPTORIUM_NO_SYSTEM_TOOLS=1` is the test switch that suppresses login PATH and conventional tool searches.

## Paper environments

The app passes the absolute CPython 3.13 executable as `SCRIPTORIUM_BUNDLED_PYTHON`. For a new paper pinned to 3.13, the backend runs uv sync with that executable and Python downloads disabled. Deferred setup and retry use the same pin. A different version follows uv's normal interpreter selection. Paper packages install into the paper's own .venv.

## First launch and TeX

The app expands TinyTeX.tar.gz under `~/Library/Application Support/Scriptorium` on macOS or `%LOCALAPPDATA%\\Scriptorium` on Windows. It stages the tree in a sibling temporary directory and records the manifest's toolchain ID in `.scriptorium-toolchain`. A matching installation is reused. PDF requests wait for preparation, while HTML and editing remain available.

`SCRIPTORIUM_TEX_BIN` selects the TeX binaries for the backend and Quarto. Only app-managed TeX receives `SCRIPTORIUM_TEX_OWNED=1`, which allows automatic package repair. An explicit TeX selection leaves package management to its owner.

The Windows installer and its tool resolution are verified by the clean-runner smoke on `windows-latest` (installer workflow, first green run 47610505398).

## Paper template history

The wheel build reads the full release history and packages the data tree at each Scriptorium version in a Git bundle. It includes the questions, journal data and other files used to render the template. Source distributions carry the bundle for offline wheel builds. The installer builds the wheel with its own Git.

New papers record the portable source `scriptorium:paper-template` and their starting release. The backend resolves the source against the active installation when previewing or applying an update. For an older paper, Update Paper Template offers the shipped template, suggests a recognized release from the paper’s record, and asks for the starting release when it is unknown. The author can also preview an available original template. Applying uses the revision from the preview and preserves a version of the paper before the change.

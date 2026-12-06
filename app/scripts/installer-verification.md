# Scriptorium installer verification

## Apple silicon PDF backend replacement

The rebuilt DMG is 523,944,708 bytes (SHA-256 `4f44033c1c25f8d9d776fe7f0409f45140805b18e977129f34f4ecc48e139187`), 75,047,705 bytes smaller than the previous 0.4.0 image. The toolchain stages 51 Python distributions including Scriptorium and its Google extra. The installed-resource check verifies that both replacement libraries are present and rejects any distribution from the former PDF stack. [PDF backend and licence inventory](../../research/blueprints/pdf.md)

## Previous Scriptorium 0.4.0 image on Apple silicon

The DMG is 598,992,413 bytes. Its SHA-256 is `db0c22046a58d1fea1445542b14932ae0d2ad63a5376a8def639b1270d374953`. The image checksum, deep strict signature check and installed-resource checks passed on a private mounted copy.

- The installed app opened a temporary paper using the bundled backend with a copy of the released app’s settings. The actual settings loader from the v0.3.0 main branch subsequently read `scriptorium` from the same file. A separate restart honored an explicit backend override.
- All four template tags matched the corresponding source trees. The v0.4.0 tag matched all 34 installed template source files, including the empty figures directory marker. A newly created paper recorded v0.4.0. Updating a v0.2.0 paper merged the new Python setting and preserved a local edit.
- Two cold launches reproduced Setup opening after a dead app’s TeX extraction left a busy directory. After the fix, 36 stress executions passed without retries. First-launch journal detection and opening Export Submission while those formats load were also exercised from a clean home.
- Pytest passed 1,177 tests. Typecheck passed. Vitest passed 385 tests, with seven gated skips. The final Playwright suite passed 123 tests without retries, with nine gated skips. Six of those gates ran separately on the installed app.
- The installed smoke rendered HTML, 11 layouts with manuscript and SI PDFs, and a revision diff using the bundled tools. Isolated packaged checks covered Setup, creating and rendering a paper, JCTC submission export, sending local and stand-in Google copies, review import, Word and PDF replies, and template updates.

## Earlier saved-settings upgrade and existing-paper check on macOS

The rebuilt Apple silicon DMG is **598,531,361 bytes**, SHA-256 `4be91f3f4248fc0b99b2bbfbcc41d04567b9b6e33bb4a8d37bbee9f07f44a009`. The signed app occupies about 1.8 GB on disk and the separate writable TeX tree starts at about 0.32 GB. Deep signature verification passed.

- With a copy of the previous settings and a normal login PATH, Setup reported all six tools as bundled. A subsequent explicit selection of the old backend command survived restart.
- On an existing manuscript the packaged app rendered HTML, a 30-page preprint, its own 20-page RSC extension and the built-in 17-page Digital Discovery layout. Bundled Quarto installed the missing `extsizes` package into the app-owned TeX tree.
- The paper contained figures placed from files. A temporary figure cell displayed a manuscript figure using the paper’s configured conda Python 3.12.12. The managed Python directory remained absent.
- History exported a 53-page comparison of the manuscript and supporting information. Page one carried the comparison legend and page 22 showed a deletion in red. The original PDFs retained their sizes, modification times and hashes, and the worktree finished clean.
- Native Windows execution and first launch of a browser-downloaded Mac copy still await verification.

## Earlier integrated build on macOS

The combined Scriptorium 0.3.0 Apple silicon DMG is **598,532,897 bytes**. SHA-256 is `9f6866ac0b7d7d42248357b1f0d3f1807a39fcaebb05e22ea62135b65ebfeb68`. Its manifest’s toolchain ID is `6cd768a38a878824e866020cecc1f03870f53b7950e670ab31cfd99102e96e7c`.

- Backend pytest passed 1,167 tests on CPython 3.13.18, with 16 e2e tests deselected. TypeScript typechecking passed. Vitest passed 374 tests with seven skipped, and Playwright passed 117 tests with eight skipped. Both opt-in packaged UI runs passed separately.
- Mounted the final image read-only. Deep, strict ad-hoc signature verification and installed-resource checks passed.
- Installed-image smoke used CPython 3.13.18, created a paper and ran its example figure. The offline render phase produced HTML, all eleven manuscript and SI layouts, and the revision diff. All 23 PDF first pages were inspected.
- The packaged app under a fresh home, scrubbed PATH and macOS execution sandbox showed all six tools as Bundled. The paper venv reported the interpreter inside the mounted app and uv created no managed Python directory. The UI rendered HTML and JCTC, ran the example figure cell and built a diff from History.
- With the real login environment, the PDF’s LuaTeX engine reported its binary directory inside Scriptorium’s Application Support TinyTeX. The explicit backend override also passed.
- Both Python archive hashes matched the release assets. All locked macOS and Windows backend dependencies installed from binary wheels targeting Python 3.13. Native Windows execution and downloaded-app Gatekeeper approval remain pending.

## Packaging spike measurements

December 4, 2026. Measurements use the arm64 build of Scriptorium 0.3.0 on macOS 27.0.1, with Node 22.18.0. The app and backend in this checkout precede the separate runtime-resolution changes.

## Disk images

The app alone produced a 269,977,470-byte UDZO. Packaging the spike's unmodified toolchain with the same app produced an 847,668,011-byte UDZO. The following comparison used the same trimmed image contents in all three formats, before the final notice inventory was added. Each mount time is one read-only `hdiutil attach` with default verification, including its first checksum scan. The machine was running other builds, so these times estimate the user-visible wait.

| Format | Bytes | Mount time |
| --- | ---: | ---: |
| UDZO | 752,983,972 | 5.31 s |
| ULFO | 742,952,130 | 4.51 s |
| ULMO | 598,154,295 | 16.30 s |

The final installer with the additional licence texts measured 598,084,686 bytes, 249,583,325 bytes (29.4%) below the untrimmed bundled installer. The build creates electron-builder's layout as a read-only image, converts it to ULMO, verifies its checksum, and replaces the intermediate image. Apple's `hdiutil(1)` documents ULMO support from macOS 10.15, which covers the app's minimum macOS 13. Actual mounting was tested on macOS 27.

The final DMG SHA-256 is `f96c0f728ca117cb0cbd0850e9cfd91a7868734e611b2b5572e9702fa65b5ea8`. The manifest's toolchain ID is `4bbf4dc5a4f53c3f136d0f1aad5129c055262a734f14d4b7d7328822d9927c6d`.

## Components

Decimal MB. Installed sizes are allocated bytes from `du -sk` on the staging tree before signing. Archive sizes use per-directory `tar | zstd -15`, except for TeX, where the installer carries the actual gzip. TeX's installed size is the separate writable expansion.

| Component | Before installed | After installed | Before compressed | After compressed |
| --- | ---: | ---: | ---: | ---: |
| Quarto | 722.0 | 433.9 | 189.3 | 108.9 |
| Python with backend and Google extra | 471.6 | 417.7 | 135.6 | 139.3 |
| Git with LFS | 157.8 | 157.8 | 55.7 | 55.7 |
| uv | 28.9 | 28.9 | 12.3 | 12.3 |
| Prepared TinyTeX | 303.2 | 303.2 | 113.8 | 113.8 |

Removing Intel Quarto, retaining only `drive.v3.json`, and removing pip, selected test trees and interpreter entry points reduced the installed footprint. Precompiling Python added compressed bytes. These figures describe the original installer. The PDF backend now uses pypdf and PDFium.

## Isolated macOS checks

- Built with `npm ci` and `npm run dist:dmg` in `app`, using the shared archive cache. Repeated fetching reused a matching manifest. A pin change and edits to packaging inputs rebuilt the staged payload. The build fingerprint also covers backend sources and the frozen Python lock. Output stayed under `dist/next`.
- Ran `app/scripts/smoke-toolchain.sh` against each successive trim group, and in `SMOKE_INSTALLED=1` mode against the app copied from a mounted DMG. Each run used a fresh home, a scrubbed PATH, `SCRIPTORIUM_NO_SYSTEM_TOOLS=1`, a protected bundle, and sandbox rules hiding host tools. Only the paper setup had external network access.
- Resolved Quarto, Python, uv, Git and LFS under Resources, and TeX and latexdiff under the temporary user's app support tree. macOS supplied Perl. Ran Quarto 1.9.37, Deno 2.4.5, Pandoc 3.8.3, Typst 0.14.2, Dart Sass 1.87.0 and esbuild 0.25.10. Exercised backend ping, New Paper, figure execution, HTML, all eleven manuscript/SI layouts, Git LFS and a revision diff. The installed TeX package database remained identical across rendering. The offline HTML render used fallback styling when the Google Fonts request was denied.
- Inspected the 23 first pages. The journal pages showed one- and two-column layouts and the example line chart. The Springer submission had margin line numbers. The SI pages contained the supporting-information headings. The diff showed the blue added sentence.
- `codesign --verify --deep --strict` passed on the built app and the installed copy. The resource checks cover interpreter origin, bytecode, the manifest hash, Drive discovery, internal symlink targets, retained notices and the TeX archive.

## Developer-tools prompts during testing

The original three trim runs, their three repeat runs, the first installed-image run and a subsequent installed-image setup all used uv-managed Python 3.13. Each logged a failed `install_name_tool` patch. Those eight setups caused the developer-tools installer prompts while Command Line Tools were hidden. The last run was stopped.

The corrected smoke uses `UV_PYTHON` set to the installed 3.12 interpreter, `UV_PYTHON_DOWNLOADS=never`, and `-d python_version=3.12`. It verifies the paper venv's base interpreter. macOS denies execution from `/usr/bin` except checked ordinary utilities, excluding Apple's hard-linked developer launchers, xcrun and codesign. Signing runs outside the sandbox. The corrected installed-image run passed with CPython 3.12.16, produced all 23 PDFs, and created no managed interpreter directory. Its log contained no install-name patch attempt. The integrated build above now ships the 3.13 series requested by the template.

## Browser-download quarantine

Set a fresh DMG copy's quarantine attribute to `0081;<hex time>;Safari;`, mounted it, and copied Scriptorium with `ditto` into a fresh temporary directory. The copy acquired `0081;00000000;;`. With assessments enabled, Launch Services accepted the background launch request. macOS translocated the app, rejected the ad-hoc identity, and logged `Prompt shown (6, 0), waiting for response` for `org.scriptorium.app`. The test instance did not open a usable window.

The screen was locked. Orca could not read the dialog text or buttons. The observable result was a Gatekeeper prompt and no successful launch of the test app. Apple's documentation illustrates its unverified-app warning with **Move to Trash** and **Done**. The exact dialog wording on this machine remains unverified. [Apple's Gatekeeper guidance](https://support.apple.com/en-us/102445)

With quarantine still present, direct invocations of the copied Quarto, Python and Git each ended with signal 9, exit 137. LuaHBTeX 1.24.0 ran to completion from the separately extracted, quarantined TinyTeX tree. These were independent probes while the outer app lacked approval. Behavior after a user approves that app remains unverified. For ordinary public download, the publisher needs Developer ID signing of the app and nested code and a notarized, stapled distribution, followed by the same quarantine test. This branch retains the requested ad-hoc identity.

## Windows and CI

PortableGit 2.56.1.windows.2 is the selected Windows distribution. Its authenticated 7z self-extractor is 69,576,064 bytes and contains 440,892,659 bytes of files, versus about 47 MB and 110 MB for dugite. Local archive inspection and extraction confirmed `bin/bash.exe`, `usr/bin/bash.exe`, `cmd/git.exe`, `ucrt64/libexec/git-core`, and `ucrt64/bin/git-lfs.exe` (3.8.1). PortableGit supplies the standard Git Bash launch environment. Dugite's `usr/bin/sh.exe` contains GNU Bash, but its archive lacks the normal Git Bash entry point. [Git for Windows release](https://github.com/git-for-windows/git/releases/tag/v2.56.1.windows.2)

The app runtime should pass `CLAUDE_CODE_GIT_BASH_PATH=<toolchain>\git\bin\bash.exe` to Claude Code. Put `git\ucrt64\bin` on the bundled PATH for direct LFS lookup. The Windows smoke invokes the selected Bash with `-c 'echo ok'`. The installed `git\usr\bin` also contains Perl, so the smoke keeps that directory off PATH and requires both TinyTeX's tlperl and its external-Perl setting of zero. [Claude Code environment variables](https://code.claude.com/docs/en/env-vars)

CI and release call the same workflow. Independent build runners cache upstream downloads and the prepared toolchain and upload the native installers. Separate clean runners mount and copy the app or run NSIS silently, exercise the installed payload, and upload first pages. The Windows runner also tests installer registration, shortcuts, uninstall and the existing packaged Electron UI. A tagged draft release depends on the smoke jobs.

Actionlint 1.7.12 and PowerShell's parser passed locally. The Windows archive contents, TinyTeX's batch launcher and tlperl, and the Windows uv licence generator were checked on this Mac. The Windows uv binary lacks an embedded cargo-auditable section, so its notices cover the pinned Cargo.lock, including optional and development crates. macOS has an embedded inventory. TeX package documentation licences and READMEs are taken from the corresponding dated archives and checked against installed tlpdb hashes.

**Hosted-runner verification is pending an authorized push.** Windows still needs a native fetch and tlmgr run, an NSIS size measurement, install and uninstall checks, and clean Bash, Perl, backend, render and UI runs. The hosted macOS job also awaits execution. The fully integrated app's selection of the toolchain from a normal login environment depends on the other workers' changes. The generated macOS notices occupy 2,617,861 bytes, cover 57 installed Python distributions, and incorporate notices from the added TeX packages’ documentation archives. The publisher still needs to fulfill the corresponding-source offer and review the missing licence file in the typst-gather 0.1.2 upstream tag before distribution.

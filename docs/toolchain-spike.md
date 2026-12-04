# Desktop toolchain spike

This report records the original CPython 3.12 and dugite experiment. The integrated installer ships CPython 3.13 and uses PortableGit for Windows. [Current runtime contract](toolchain-contract.md)

## Reproduce the macOS arm64 run

From the checkout, run the two commands below with Node 22 available. The first builds into `app/vendor/darwin-arm64`. Move an earlier build aside before rebuilding. The second prints a temporary directory containing the test paper, the extracted TeX tree, the PDFs and their first-page PNGs.

```sh
node app/scripts/fetch-toolchain.mjs
app/scripts/smoke-toolchain.sh
```

The builder verifies the platform archive hashes before extraction, builds the local 0.3.0 wheel, and installs its Google extra with the repository's frozen uv dependency constraints. The runtime has no dependency on access to Scriptorium's GitHub repository. Set `TOOLCHAIN_CACHE` to reuse downloads between builds. Use the native build on Windows CI. The Windows assessment here used archive listings and checksums only.

## macOS acceptance result

A cold Node 22.18.0 build and a relocated smoke run exited successfully. The bundled Python answered the desktop ready/ping handshake as Scriptorium 0.3.0. Doctor found all required tools. New Paper scaffolded from wheel data, created the initial Git commit and synced a separate Python 3.13 environment. The example cell generated its preview PNG. Bundled Git LFS wrote a v1 pointer for the generated figure PDF in the revision commit. After the setup phase, the paper rendered to HTML and to all eleven format IDs with external network access denied.

I inspected the first-page PNGs of all **23 PDFs**. The preprint, two Digital Discovery layouts, two Journal of Cheminformatics layouts, and three layouts each for JCIM and JCTC produced manuscript and SI pages. The preprint showed its blue section headings and two-series example plot. The journal pages showed their respective column and heading treatments, including right-margin line numbers on the Springer submission manuscript. The SI pages showed the title and additional methods. The combined diff showed the new introduction sentence in blue beside its line number. The working title and TODO text on these pages are the New Paper defaults.

## Payload

| Component | Pin | Selection |
| --- | --- | --- |
| Quarto | 1.9.37 | Exact version used in existing render tests. The macOS upstream tarball contains tools for both Apple architectures. |
| uv | 0.13.12 | Current upstream release when tested on 2026-12-04. |
| CPython | 3.12.16, python-build-standalone 20261201 | Relocatable `install_only_stripped` build, with wheel data and Python package metadata intact. |
| Git | dugite-native 2.56.1, build 238326e | Portable upstream release with Git LFS. macOS executed Git LFS 3.8.1. |
| TinyTeX | TinyTeX-1 v2026.12.04 | Dated TeX Live 2026 base and matching December 4 tlnet archive for additional packages. |
| Springer Nature | article template 3.1, publisher asset v12 | The installed Journal of Cheminformatics definition uses the class and Basic bibliography style. |

`app/toolchain.json` records exact URLs and SHA-256s for all five archives on each OS. Both platforms' downloads matched their published GitHub release digests. It also pins the publisher ZIP by SHA-256, names the dated tlmgr repository and lists the top-level TeX additions.

**Ship the prepared TeX archive.** The builder installs packages into the staging tree, copies the unmodified `sn-jnl.cls` and `sn-basic.bst` into its `texmf-local`, regenerates the filename index and packs the tree. `tlmgr search --global --file /sn-jnl.cls` returned no package. The enriched archive supplies both Springer files through `kpsewhich`. RSC's optional publisher artwork was unnecessary. The build resolves dependencies for the following tlmgr additions over TinyTeX-1.

```text
achemso appendix caption fancyhdr latexdiff lineno mhchem microtype
newunicodechar oberdiek preprint rsfs setspace sttools tex-gyre
tex-gyre-math threeparttable titlesec vruler wrapfig
```

The preprint initially installed `microtype` on demand. Digital Discovery failed on the `rsfs10` font metric. The diff needed `settobox.sty` from `oberdiek`. The smoke test compares the installed TeX package database before and after the renders to catch silent repairs.

## Size

Decimal MB. macOS installed sizes use `du -sk` converted to bytes, including filesystem allocation. The TeX row measures the newly expanded app-owned tree before rendering. Compression uses `tar | zstd -15` per directory and the actual shipped gzip for TeX.

| macOS payload | Compressed MB | Unpacked MB |
| --- | ---: | ---: |
| Quarto | 189.3 | 722.0 |
| Python, Scriptorium and Google extra | 135.6 | 471.6 |
| Git and LFS | 55.7 | 157.8 |
| uv | 12.3 | 28.9 |
| Prepared TinyTeX | 113.8 | 303.2 |
| Total | 506.7 | 1,683.5 |

A toolchain-only APFS UDZO image created with `hdiutil create -fs APFS -format UDZO -srcfolder app/vendor/darwin-arm64` measured **709,449,800 bytes**. Adding that measurement to the supplied 257 MB 0.2.0 app baseline projects **about 966 MB for a DMG**. The solid-compression estimate is 764 MB including the same baseline. The image format, filesystem, signing and app version affect the final size. First run needs disk space for the writable TeX tree in addition to the archive in Resources. The paper's downloaded Python, packages and uv cache are additional per-user storage.

| Windows upstream input | Download MB | Uncompressed file bytes, MB |
| --- | ---: | ---: |
| Quarto | 140.4 | 504.1 |
| Bare CPython | 22.4 | 64.4 |
| Git and LFS | 47.0 | 110.0 |
| uv | 15.7 | 33.6 |
| Base TinyTeX-1 | 73.8 | 287.6 |

A rough Setup.exe budget is **about 685 MB**. That adds 299 MB of Windows archives, roughly 110 MB for the backend wheels (the macOS installed-Python compressed size minus its upstream download), and 40 MB for enriching and repacking TeX to the supplied 233 MB baseline. Windows wheel selection and NSIS compression need measurement on the runner.

## Runtime contract

Keep the four tool directories under a stable Electron Resources directory outside the asar. Expand `TinyTeX.tar.gz` once into `~/Library/Application Support/Scriptorium/TinyTeX` or `%LOCALAPPDATA%\Scriptorium\TinyTeX`. The tested tree moved from a randomly named build folder to a different absolute path with spaces, and the builder removed the source tree before the run. All 159 symlinks in the tool directories and all 56 symlinks in the relocated TeX tree resolved within their respective roots.

Launch with an argv array and the paper as cwd. On macOS use `[resources + "/python/bin/python3", "-I", "-m", "scriptorium", "serve", "--paper", paper]`. On Windows substitute `resources + "\\python\\python.exe"`. The generated macOS `python/bin/scriptorium` shebang contains the absolute, deleted staging path. Module invocation survives relocation and isolated Python mode also prevents the paper directory from shadowing the backend. The smoke test sends a JSON-RPC ping to this process.

- macOS PATH order in the test was `quarto/bin`, `python/bin`, `uv`, `git/bin`, `git/libexec/git-core`, the extracted `TinyTeX/bin/universal-darwin`, `/usr/bin`, `/bin`. Set `GIT_EXEC_PATH` to the absolute `git/libexec/git-core`. Both the Git frontend and LFS came from dugite. Latexdiff ran with macOS `/usr/bin/perl`. Allow ordinary OS utilities in the launcher environment.
- Windows candidate PATH entries are `quarto\bin`, `python`, `uv`, `git\cmd`, `git\ucrt64\libexec\git-core`, `TinyTeX\bin\windows`, `TinyTeX\tlpkg\tlperl\bin`, then Windows system directories. Scope `GIT_EXEC_PATH` to the listed git-core directory. The Git archive contains `cmd/git.exe`, `ucrt64/libexec/git-core/git-lfs.exe` and `usr/bin/sh.exe`. It has **no bash.exe** for the Claude Code Git Bash requirement. The TinyTeX Windows archive supplies `tlpkg/tlperl/bin/perl.exe` and sets `TEXLIVE_WINDOWS_TRY_EXTERNAL_PERL = 0`. Verify subprocess resolution, Perl and latexdiff on windows-latest.
- Raw Quarto rendering uses `QUARTO_PYTHON=<paper>/.venv/bin/python` on macOS. Scope that variable to the selected paper's render. The backend also selects the paper interpreter through its own configuration. The smoke run needed no Quarto resource overrides, `PYTHONHOME`, `PYTHONPATH`, `TEXMFHOME` or tlmgr path registration. Resources were write-protected during acceptance.
- The test sets `UV_PYTHON_PREFERENCE=only-managed` so uv provisions the separate default paper Python. It sets a private `HOME`, writable `TMPDIR` and `LANG=en_US.UTF-8` under `env -i`. The real app should preserve the user's home and give Git a usable author identity. The smoke supplies its own identity in its temporary home.

## Isolation and integration findings

The smoke harness hides the real home, Homebrew, /usr/local, system TeX and Command Line Tools with macOS sandbox-exec. It forbids execution of the system git and python3 stubs. It prints and checks eight command resolutions on entry and exit and checks the backend's effective TeX search separately. Jupyter retains loopback access. The render phase denies external IP connections.

- `src/scriptorium/texdiff.py:34` and `:106` prepend machine-wide TeX locations including Homebrew and /usr/local ahead of the supplied PATH. A clean HOME alone leaves this trap active. In bundled mode give the app-owned TeX directory precedence and omit fallback globs. The smoke's OS sandbox enforces the equivalent clean-machine conditions without changing backend code.
- `src/scriptorium/pyenv.py:45` probes conventional conda roots. Preserve explicit selection of user paper environments while keeping the backend private. The default template requests Python 3.13 at `src/scriptorium/data/questions.yml:119`. Bundled uv downloaded CPython 3.13.18 from Astral's GitHub release assets before fetching PyPI packages.
- `src/scriptorium/scaffold.py:93` can select a containing source checkout if the vendored Python runs inside the development repository. Smoke copies Resources outside it and scaffolds from installed wheel data. The bundled template has no Git history for template updates, as described at `scaffold.py:372`. A failed uv sync or initial commit can still return success at `scaffold.py:380`, `:399` and `:406`. Smoke checks the venv, lock, HEAD and repository-local LFS configuration.
- `src/scriptorium/formats.py:638` and `src/scriptorium/journals.py:161` need repair instructions for app-owned TeX. `src/scriptorium/doctor.py:316` and `:351` point at external tools, brew and winget. `doctor.py:365` reports optional Poppler when missing. PDF inspection in the smoke uses the backend's PyMuPDF.
- `src/scriptorium/data/template/_quarto.yml.jinja:47` selects Cosmo. Its Source Sans Pro stylesheet request to fonts.googleapis.com failed in the offline render, which produced HTML using fallback fonts. PyPI and the separate CPython download were needed for the default New Paper. TeX and Springer acquisition take place at build time.

## Redistribution

Inventory the actual macOS and Windows payloads separately. A THIRD-PARTY-NOTICES file should identify component, exact version/build, upstream source, copyright owners, applicable licence and licence-text location, changes and bundled notices. Preserve the full applicable licence and NOTICE files and provide corresponding source for the shipped GPL-family binaries under the licence's distribution terms.

- Quarto 1.9.37 is MIT. Its archive includes independently licensed Pandoc (GPLv2+), Deno, esbuild, Dart Sass, Typst, Bootstrap and other resources. Retain Quarto's COPYING and COPYRIGHT and audit the individual binaries. [Quarto licensing](https://quarto.org/license.html)
- uv is MIT or Apache-2.0. Include its chosen licence and the notices for embedded Rust crates. CPython carries the PSF licence, historical agreements and notices for incorporated code. Collect the standalone build's linked-library notices as well as the wheel distributions' licence files, including Google's Apache-2.0 clients. [uv licensing](https://github.com/astral-sh/uv#license) · [Python licensing](https://docs.python.org/3.12/license.html) · [Standalone distribution metadata](https://gregoryszorc.com/docs/python-build-standalone/main/distributions.html)
- dugite-native and Git are GPLv2. Git LFS is MIT. Include matching source/build materials, the platform-specific Git dependencies and the Windows MSYS tools and licence files. [dugite-native](https://github.com/desktop/dugite-native) · [Git LFS licence](https://github.com/git-lfs/git-lfs/blob/main/LICENSE.md)
- TinyTeX is a TeX Live distribution. The tinytex R helper is MIT and is outside this payload. Preserve LICENSE.TL, LICENSE.CTAN, the installed tlpdb inventory and each shipped package/font's terms, which include LPPL, GPL, OFL and others. The installed catalogue marks latexdiff GPLv3. Record the added packages and files. The Springer class header specifies LPPL 1.3c+ with the LaTeX base system, and its Basic bibliography style specifies LPPL 1+. Preserve both headers and include the required base distribution materials when publishing. The publisher PDF, illustrations and other template files are excluded. [TeX Live copying terms](https://tug.org/texlive/copying.html) · [Publisher archive](https://cms-resources.apps.public.k8s.springernature.io/springer-cms/rest/v1/content/18782940/data/v12)
- The installed PyMuPDF 2.0 wheel declares AGPLv3 or an Artifex commercial licence. Resolve the applicable distribution terms for the private backend and desktop app before releasing an installer. [PyMuPDF licensing](https://pymupdf.readthedocs.io/en/latest/about.html#license-and-copyright)

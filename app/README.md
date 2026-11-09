# Scriptorium, the desktop app

One window for a Quarto manuscript: its files, an editor, and a rendered preview that follows what you write. The `scriptorium` Python package is its backend.

This is milestone 1 of 4. Review comments beside the text, Claude in the window, and figure cells come next (see `docs/plan.md`).

## What it does now

- **Files and outline.** The sidebar lists the manuscript and the files it includes, in document order, then the Supporting Information and the other sources. The outline shows the headings of the whole document; click one to go there.
- **Editor.** CodeMirror, with Markdown, YAML front matter, Python cells and maths highlighted. `⌘S` saves, `⌘F` finds, `⌘P` goes to a file. A file changed by another program is reloaded; if you were editing it, you are asked which version to keep.
- **Preview.** Every save renders the document to HTML and reloads the preview in place. The status bar shows rendering, rendered in N s, or failed. A failed render keeps the last good preview and shows the error in the log (`⌥⌘L`).
- **Scroll sync.** The preview scrolls to the sentence the cursor is on. Double-click a sentence in the preview to go to its source line. The link button in the preview's bar turns following off.
- **PDF.** `⇧⌘R` renders the PDF with the paper's own settings and shows it in the PDF tab.

## Renders never write in the paper

Quarto renders in a *shadow* of the paper, in `~/Library/Caches/Scriptorium/shadows/`. The documents and `_quarto.yml` are copied there; everything else is linked. So a render does not overwrite a tracked `manuscript.tex`, `_output/` or `.gitignore`, and `git status` is the same before and after. Delete the cache folder whenever you like; it is rebuilt on the next render.

The preview numbers sections only if the PDF does, so a paper with hand-typed section numbers is not numbered twice.

## Build and run

Needs Node (built and tested with 25), [Quarto](https://quarto.org), and the `scriptorium` command on your PATH:

```sh
uv tool install -e '.[google]' --force     # from the repository root: the backend
cd app
npm install
npm run dist                               # builds dist/mac-arm64/Scriptorium.app
open dist/mac-arm64/Scriptorium.app
```

Then **File › Open Paper…** and choose the paper's folder. To open one from the command line:

```sh
open -a "$PWD/dist/mac-arm64/Scriptorium.app" --args ~/path/to/paper
```

The app is signed for this computer only. To use it from Applications, drag `Scriptorium.app` there.

While working on the app itself, `npm run dev` starts it with live reload.

## Tests

```sh
npm test            # unit tests (vitest)
npm run e2e         # builds, then drives the real app on a scratch paper (Playwright)
npm run typecheck
```

The end-to-end tests need Quarto and a LaTeX installation. Their windows open without taking the keyboard. `e2e/debug.mjs` opens the app on any folder and saves a picture of the window, which is how to look at a change.

## Layout

| Folder | What is in it |
|---|---|
| `src/main/` | The main process: the backend process, the render queue, the shadow, the file watcher |
| `src/preload/` | The bridge to the window (`index.ts`) and the script that runs inside the preview (`preview.ts`) |
| `src/renderer/` | The window: React components, the editor, the store |
| `src/shared/` | Types, the JSON-RPC client, and the text matching behind scroll sync |

Settings are kept in `~/Library/Application Support/Scriptorium/settings.json`. `backendCommand` there sets how the backend is started (default `scriptorium`).

# How renders work

The desktop app renders your manuscript without putting Quarto's build artifacts into the paper's folder.

## Preview, scroll sync, and PDF

- **Preview.** Every save renders the document to HTML and reloads the preview in place. The status bar shows rendering, rendered in N s, or failed. A failed render keeps the last good preview and shows the error in the render log.
- **Scroll sync.** The preview scrolls to the sentence the cursor is on. Double-click a sentence in the preview to go to its source line. The link button in the preview's bar turns following off.
- **PDF.** **Render › Render PDF** renders the PDF with the paper's own settings and shows it in the PDF tab.

## Renders never write in the paper

Quarto renders in a *shadow* of the paper:

- **macOS:** `~/Library/Caches/Scriptorium/shadows/`
- **Windows:** `%LOCALAPPDATA%\Scriptorium\Cache\shadows\`

The documents and `_quarto.yml` are copied there. The shadow links to the other files and folders, copying files on Windows when links are unavailable. Quarto's generated files go into the shadow. You can delete the cache folder and Scriptorium will rebuild it on the next render.

The preview numbers sections only if the PDF does, so a paper with hand-typed section numbers is not numbered twice.

## What does write in the paper's folder

With figure cells and Python environments, three things do write in the paper's folder:

- **A render, through the paper's own code.** In the shadow, `figures/` is a link to the paper's `figures/`.
  A cell calling `export(fig, "fig-x")` writes `figures/fig-x.pdf`, `.png` (and the journal's format) into the paper, as under `quarto render` in a terminal: those files are what the document shows.
  - That is the cell's doing, not the app's, and it is all a render leaves there.
  - The cell cache (`.jupyter_cache/`), export records (`.scriptorium/exports/`), and Quarto's own files stay in the shadow, and Python is told not to leave a `__pycache__` beside the paper's modules.
- **A cell run by itself.** The backend runs it in the paper's folder and writes the picture to `.scriptorium/preview/<label>.png` (with `export()` preview files beside it and in `.scriptorium/preview-exports/`).
  Python may leave `code/__pycache__/` there too. `scriptorium init` tells you to put both in `.gitignore`.
- **Choosing an environment.** Picking a Python environment writes the one `python` line of `scriptorium.toml`.

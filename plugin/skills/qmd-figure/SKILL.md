---
name: qmd-figure
description: Keep figure code inside a Quarto manuscript's section partials, next to the prose. Sets a paper up for figure cells (caching, the figlib helpers, journal widths), writes or edits a figure as a code cell with its caption, previews one figure in seconds without rendering the paper, ports existing script-made figures into cells, and checks figures after a render. Invoke for any work on a figure in a .qmd manuscript.
---

# Figures as cells in section partials

A figure lives in its section partial as a fenced div holding the code that draws it, the image it writes, and a markdown caption. The cell only plots: it reads a small summary table, draws, and calls `export()`, which writes `figures/<label>.*`. The figure shown in the paper is that exported file, so the `.tex` (Overleaf), a thesis build and the submission all use `figures/` exactly as before. Heavy computation stays in the paper's `code/` scripts, which write those summary tables.

Everything goes through the `scriptorium` command, from the paper's root folder (the one holding `scriptorium.toml`). It runs figure cells under the paper's own Python (the `python` key of `scriptorium.toml`). If `scriptorium` is not found, tell the user to install it (`uv tool install "<path to Scriptorium>[google]"`) and stop.

## Set up a paper (once)

A paper made with `scriptorium new` is set up already: skip to the figure pattern. For an existing paper:

1. `scriptorium init --journal <rsc|acs|generic> --data-dir <folder of summary tables> [...]` writes `scriptorium.toml` (journal widths, dpi and submission format copied in) and `code/figlib.py`, the paper's own copy of the helpers. It edits nothing else.
2. Make the two changes it prints, after showing them to the user:
   - `_quarto.yml`: `execute: cache: true`, and no `freeze:`. Freeze checks only the root file, so edits inside an included partial, including figure code, never re-run and the PDF silently keeps the old figure. The cache re-runs on any code change and skips prose-only edits.
   - `_quarto.yml`, under each format: `default-image-extension: pdf` (pdf) and `png` (html), so `figures/<label>` resolves to the right file.
   - `.gitignore`: `.scriptorium/`, `.jupyter_cache/`, `**/*.quarto_ipynb` and `__pycache__/`.
3. `scriptorium doctor` must come back clean.

## The figure pattern

Each partial that draws figures starts with the setup cell that `scriptorium init` prints (and the template's sections already have) (it finds the repository and runs `from figlib import *`). Give it no `#| label:`: Quarto needs cell labels unique across the whole stitched paper, and every section has its own setup cell. Then, where the figure goes:

````markdown
::: {#fig-recovery-topn}
```{python}
#| output: false
df = load("recovery_summary")
fig, ax = plt.subplots(figsize=size("double", aspect=0.45))
...
export(fig, "fig-recovery-topn")
```

![](figures/fig-recovery-topn)

**Recovery across the top-N range.**
Aggregate recovery against the top-N window for all four methods.
:::
````

Rules:
- The div id is the label: `@fig-recovery-topn` cross-references it, and `export()` and the image line use the same name.
- `#| output: false` plus the image line is deliberate. Without them the `.tex` points into Quarto's own `<root>_files/figure-pdf/cell-N-output-1.pdf`, a name that changes when cells move and a folder Overleaf does not have.
- The caption is ordinary markdown after the cell, one sentence per line, citations allowed.
- `load()` reads only small tables from the configured data folders. A cell slower than `max_cell_seconds` (10 s) is a cell doing work that belongs in a script.
- `size("single" | "double", aspect=…)` gives the journal's column widths; `export()` writes `figures/<label>.pdf/.png` plus the journal's submission format at its dpi, which is what Overleaf, a dissertation build or the submission system takes.
- Colours and names shared by several figures go in `code/figlib.py`, not in each cell.

## Live preview

Run `scriptorium preview` (add `--to pdf` for the PDF). Quarto's own `quarto preview` watches only the root file, so saving a section partial, prose or figure code, never re-renders; `scriptorium preview` forwards those saves. A prose edit re-renders without running any code; a figure-code edit re-runs the cells (a few seconds).

## Edit a figure

1. Change the cell in the partial.
2. Preview it: `scriptorium fig run <partial> <label>`. It runs the setup cells and that one cell in about a second and prints the PNG path (in `.scriptorium/preview/`, so `figures/` is untouched). Read the PNG.
3. Repeat. Render the paper only when the figure is right.

In Positron the user does the same by hand: run the section's setup cell once, then the figure cell; the plot appears in the Plots pane and `export()` refreshes `figures/`. Saving the file then re-renders the preview.

## Port figures made by scripts

For each figure still included as an image (`![…](figures/x.png){#fig-…}`), spawn the `figure-porter` agent (Sonnet) with the label and the paper's root folder; several figures can go to parallel agents. Each returns the figure block, the summary table it reads, and a pixel comparison with the original (`scriptorium fig diff`). Show the user the comparison and the preview; apply the block on their yes, keep the old image file until the next render has been checked, and port the next figure.

Port one figure end to end, including a full render, before porting the rest.

## After a render

Spawn `render-checker` (Sonnet), or run `scriptorium fig check` directly. It reports unresolved `?@fig` references, missing images, figures renumbered since the last check (which breaks every "Fig. N" a reviewer quoted), exports that are the wrong width or dpi for the journal, exports older than their cell, and cells that never call `export()`.

## Anything that copies the partials elsewhere

A build that copies or flattens the section files into another document (a thesis, a combined report) should drop the `output: false` figure cells and copy `figures/`. The image lines then show the same exported files, and nothing has to run there.

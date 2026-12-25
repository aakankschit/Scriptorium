---
name: Scientific Coding
description: Discipline-general rules for paper analysis pipelines, figlib helpers, and reproducible Quarto figure cells.
banned_phrases: []
---

## Architecture and separation of concerns
- Keep heavy computation, simulations, model training, and raw-data parsing in `code/pipeline/` scripts that write compact summary tables to `data/processed/`.
- Keep Quarto `{python}` / `{r}` figure cells fast and focused on loading processed tables (`load(...)`), plotting, and exporting (`export(fig, "fig-label")`).
- Place shared plotting helpers, color palettes, and sizing utilities in `code/figlib.py` rather than duplicating boilerplate across `.qmd` sections.

## Reproducibility and portability
- Use relative paths from the paper root (or `figlib.load(...)`), never machine-specific absolute home paths.
- Set explicit random seeds for stochastic analyses, bootstrapping, or jittered plots, and sort keys/files deterministically.
- Keep cells self-contained relative to the section's setup cell; avoid hidden state from interactive execution order.

## Figure hygiene
- Size figures to the target journal's column widths using `size("single")` or `size("double")` from `figlib`.
- Call `export(fig, "fig-label")` in every `{python}` figure cell so submission-ready vector/raster assets and metadata sidecars are written consistently.
- Use readable font sizes at final print scale, clear axis labels with units, and colorblind-safe palettes.

## Environment and safety
- Use the paper's configured Python environment (`scriptorium env` / `uv run`). Never install packages, upgrade dependencies, or modify global environments unless the author explicitly asks.
- Never use destructive git commands (`git checkout`, `git restore`, `git reset`, `git stash`, `git clean`) to undo changes.
- Verify edits by running the affected figure cell (`scriptorium fig run FILE LABEL`) or targeted test/script, and report the exact command output or traceback without fabricating results.

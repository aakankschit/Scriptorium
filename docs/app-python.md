# Python environments and figure cells

The desktop app runs your paper's Python figure cells using one chosen interpreter, and lets you inspect, fix, or switch that environment from the status bar.

## The paper's Python

The status bar always names the Python that runs the paper's code cells — for example `Python 3.12 · .venv (uv)`, `Python 3.11 · conda TACTICS`, or `Python 3.14 · Homebrew`. The preview, the PDF, and a cell run by itself all use that one interpreter.

The dot beside it is green when it has what the paper needs and amber when it does not, with the trouble in a few words (`lacks 2 packages`, `not found`). Click it — or choose **Render › Python Environment…** — to open the **Python environment** dialog.

### What is in use

The dialog shows:

- the kind of environment (one made by uv, another venv, a conda environment, or a Python that is in no environment, such as Homebrew's)
- its version and the interpreter's path
- whether the paper's settings name it or it was chosen automatically

### How it is chosen

The `python` key in `scriptorium.toml` accepts a path, `"uv"`, or `"conda:NAME"`. New papers default to `"uv"`, which selects `.venv/bin/python` on macOS and `.venv\Scripts\python.exe` on Windows.

With no key, Scriptorium checks in order:

1. Environments in the paper's folder (`.venv` first).
2. The path `uv sync` would create for a uv project.
3. The conda environment named in `environment.yml`.
4. Python on `PATH`.

The app passes the chosen interpreter to Quarto through `QUARTO_PYTHON` with its environment activated.

### What is missing

The interpreter is run once and asked which packages it has:

- A paper with Python cells needs Jupyter's parts for Quarto to run them (`ipykernel`, `nbclient`, `nbformat`, `pyyaml`, and `jupyter-cache` when `_quarto.yml` caches), plus whatever its own code imports (`matplotlib`, the figure helpers, and the cells).
- A paper with no Python cells needs nothing, and is not told to install anything.

Missing packages are explained in a sentence alongside the exact command for that environment and a **Copy** button:

| Environment kind | Fix command |
|---|---|
| uv project | `uv add …` |
| Bare uv environment | `uv pip install --python …` |
| Other venv | `… -m pip install …` |
| Conda environment | `conda install -n NAME …` (or `-p FOLDER` for another conda install or standalone folder; uses `mamba` or `micromamba` when installed) |
| No environment (e.g. Homebrew) | Never installs into it; creates a `.venv` for the paper with everything it needs |

Run the command from the paper's folder in Terminal or PowerShell. The app checks the environment again when you return to its window.

### Running the fix in the app

*run it here…* under the command shows it once more, exactly as it will be run: each program by its full path, and conda told not to stop and ask (`-y`). Nothing has run yet.

- **Run** runs that command and no other, in the paper's folder, without a shell.
- The dialog closes and output goes to the log drawer, where the render log is (**Show the render log** puts it away).
- When it ends, the environment is checked again, and the preview renders if nothing is missing any more.
- Before running, the app asks the backend afresh what the fix is, and refuses if it is no longer the command you were shown.
- A fix whose program was not found (such as a uv environment with no `uv` on your `PATH`) can only be copied.

### A kernel of another Python

If a Jupyter kernel is registered for your whole account (`ipykernel install --user` makes one) and starts some other interpreter, Quarto may run the cells with that one regardless of what is chosen here. The dialog says so, with the command that removes it.

A venv that has its own kernel is not affected: Quarto prefers the kernel of the environment in use.

### Choosing another environment

The dialog lists the environments found on this computer:

- environments in the paper's folder
- conda environments (queried from `conda`, `mamba`, or `micromamba`, whichever is installed; if it does not answer, read from `~/.conda/environments.txt` and its `envs` folders, and the dialog says so)
- other Pythons on your `PATH`

Choosing one writes the `python` key into `scriptorium.toml` in a portable form that still means the same on a coauthor's computer (`uv`, `conda:NAME`, or a path from the paper's folder), changing nothing else in the file. The environment is then checked and the preview re-rendered.

- **Automatic** removes the `python` key from `scriptorium.toml`.
- **Choose another interpreter…** lets you pick any `python` executable by file.
- **Check again** re-checks everything afresh.

## Data files

In the sidebar, expand **Files › Data files** and click a filename to copy its path relative to the paper folder. The cursor stays in your code cell. Paste the path between quotes, as in `df = load("data/processed/summary.csv")` with the template's figure helpers.

The tree shows common formats such as CSV, Excel, JSON, Parquet and NumPy arrays throughout the paper folder. For instrument files and other formats, use `data/` or list your input folders under `[figures]` in `scriptorium.toml`.

```toml
[figures]
data_dirs = ["data/processed", "measurements"]
```

The sidebar lists local files by name, including data that Git ignores. It refreshes automatically when files are added, renamed or removed. Copying a path leaves the dataset on disk and the current editor tab open.

## Figure cells

In a `.qmd`, each Python cell that can be run by itself has a **Run** button on its opening line:

- Every cell with a label gets one — either its own (`#| label: fig-x`) or its figure block's (`::: {#fig-x}`).
- The setup cell (which loads the figure helpers) runs before each cell and is not run alone.
- Where two cells stand under one label (a figure block split into a cell that loads and a cell that draws), the first has the button: it is the one the backend runs for that label.

### Running a cell

- **Run** runs that one cell with the paper's Python, as `scriptorium fig run` does, in about a second and without rendering the paper.
- What it drew shows in a block under the cell with the time it took; a cell slower than the paper's limit (`max_cell_seconds`) is flagged.
- A cell that fails shows the end of its error there instead, pointing at the line of the paper. If the failure is a missing package, the block leads to the **Python environment** dialog.
- A cell runs as the file exists on disk. With unsaved edits, the button reads **Save & Run** and does both so what runs is what you see.
  After further edits, the block stays and is marked as being of the cell as it was.
- The preview image is written to `.scriptorium/preview/` in the paper's folder; `figures/` is not touched by a single-cell run.

### Inline figure previews

A line that places a figure from a file (`![…](figures/x.png){#fig-x}`, or `![](figures/fig-x)` with the extension left to the format) shows a small picture under it.
**▾ picture** at the end of the line puts it away. Pictures are read again after each render, which is when the cells export them.

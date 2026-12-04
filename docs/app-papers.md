# Starting a paper in the desktop app

Choose **New Paper…** on the opening screen, or **File › New Paper…**, to create a paper folder with everything the app and the `scriptorium` command expect:

- the manuscript and one file per section
- the figure helpers and an example figure with its data
- the settings, the review folder, and the paper's own Python project

## The New Paper window

The window has three columns:

- **Templates (left).** The generic preprint, plus one for each journal the backend knows. A journal you added in **Journals…** appears here too; a paper for it is laid out as its publisher's papers are and then made that journal's, figure sizes included.
- **Fields (middle).** The paper's details and environment choices.
- **Folder preview (right).** The folder that will be made, updated as you choose.

Nothing about the layout is kept in the app: the templates, the defaults, and the tree all come from the backend (`scriptorium new --describe` and `scriptorium new NAME --tree`), so a template that changes shows as it is.

### The fields

- **Title** and **where to put it**: a folder you choose, and the paper's own folder name (offered from the title).
- **Author details**: your name and email (from git's settings), ORCID, and affiliation; plus a senior author if that is someone else.
- **Supporting Information**: whether to include a Supporting Information document.
- **Python**: which Python environment to use (see below).
- **Git LFS**: whether figure exports and review PDFs go in Git LFS.

### The Python

| Option | What it does |
|---|---|
| New uv environment | Creates a uv environment in the paper's folder from `pyproject.toml`. With **Build it now** ticked, uv downloads the packages (which can take a minute); unticked, it is left for `uv sync` or the status bar's fix later. |
| Existing conda environment | Picks a conda environment on this computer and names it in the paper's settings. |
| Decided later | Leaves the Python environment choice for later. |

### Creating the paper

1. **Create** first checks the fields and the folder, showing any problem beside the field it is wrong in. A folder that already exists with files in it is refused, as is one you cannot write in.
2. It then runs `scriptorium new` (the same command as in a terminal, which makes the first commit too), showing its output as it goes, and opens the paper.
3. If it stops with an error, the window stays open showing what was printed and what was and was not made (the files, the environment, the commit). **Back to the Fields** keeps what you typed.

## Working in a folder you already have

- **An existing empty folder.** To place files directly inside the folder without creating a nested subfolder, tick **Put files straight into this folder** in **New Paper…**, choose **File › New Paper in This Folder…**, or click **New Paper in This Folder…** when that empty folder is open.
- **An existing non-empty folder.** To initialize the folder — writing `scriptorium.toml` and `code/figlib.py` without modifying existing drafts — choose **File › Set Up This Folder…**, or click **Set Up This Folder…** in the unconfigured folder view (`paper.init`).

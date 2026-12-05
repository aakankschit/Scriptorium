"""The paper's Python: which interpreter runs its code cells, what kind of environment
that is, what it lacks, and which others are on this computer. Standard library only.

    scriptorium env                  what is in use, and what it lacks
    scriptorium env list             the environments to choose from
    scriptorium env use VALUE        write the choice into scriptorium.toml ("" for automatic)

The `python` key of scriptorium.toml names the interpreter:

    python = ".venv/bin/python"      # a path: absolute, from ~, or from the paper's folder
    python = "uv"                    # the paper's own .venv, as `uv sync` or `uv venv` makes it
    python = "conda:TACTICS"         # a conda environment, by name
    python = "conda:/path/to/env"    # ... or by its folder
    (no key)                         # chosen automatically: see `automatic`

Why Scriptorium names the interpreter at all: Quarto (1.9) takes QUARTO_PYTHON, else
the `python` of an activated conda environment, else the first `python3` on PATH. It
never looks in the paper's folder; with a .venv there it only prints a hint. An app
started from the Finder has nothing activated, so left alone Quarto would run the cells
with whatever Python the system has. So the renders (texdiff.quarto_env, and the
desktop app's render queue) and a single cell's run (run_cell) are all handed the one
interpreter chosen here, and that is the one the app shows.
"""

from __future__ import annotations

import argparse
import ast
import json
import ntpath
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
import tomllib
from pathlib import Path

# Folders in the paper that are taken for its environment, in the order they are preferred.
ENV_DIRS = (".venv", "venv", "env", ".conda")
CONDA_TOOLS = ("conda", "mamba", "micromamba")
# Where conda is usually installed, for when it is neither on PATH nor in CONDA_EXE.
CONDA_ROOTS = ("~/miniforge3", "~/mambaforge", "~/miniconda3", "~/anaconda3", "~/micromamba",
               "/opt/homebrew/Caskroom/miniforge/base", "/opt/homebrew/Caskroom/mambaforge/base",
               "/opt/homebrew/Caskroom/miniconda/base", "/opt/homebrew/Caskroom/anaconda/base",
               "/opt/miniforge3", "/opt/miniconda3", "/opt/anaconda3",
               "/usr/local/miniconda3", "/usr/local/anaconda3")
WINDOWS_CONDA_ROOTS = (
    "%LOCALAPPDATA%/miniforge3", "%LOCALAPPDATA%/miniconda3", "%LOCALAPPDATA%/anaconda3",
    "%LOCALAPPDATA%/mambaforge", "%ProgramData%/miniconda3", "%ProgramData%/anaconda3",
    "%ProgramData%/miniforge3", "%USERPROFILE%/miniforge3", "%USERPROFILE%/miniconda3",
    "%USERPROFILE%/anaconda3",
)
CONDA_PROGRAMS = ("condabin/conda", "bin/conda", "condabin/mamba", "bin/mamba", "bin/micromamba")
WINDOWS_CONDA_PROGRAMS = (
    "condabin/conda.bat", "condabin/conda", "Scripts/conda.exe", "Scripts/conda.bat", "bin/conda",
    "condabin/mamba.bat", "condabin/mamba", "Scripts/mamba.exe", "bin/mamba",
    "Library/bin/micromamba.exe", "Scripts/micromamba.exe", "bin/micromamba",
)
POSIX_PYTHONS = ("bin/python", "bin/python3")
WINDOWS_PYTHONS = ("Scripts/python.exe", "python.exe")

# What Quarto's Jupyter engine imports (share/jupyter/notebook.py in its install), and
# the kernel it starts: (module, the package that provides it).
RENDER_NEEDS = (("ipykernel", "ipykernel"), ("nbclient", "nbclient"), ("nbformat", "nbformat"), ("yaml", "pyyaml"))
CACHE_NEED = ("jupyter_cache", "jupyter-cache")   # only with `execute: cache: true`
FIGURE_NEED = ("matplotlib", "matplotlib")        # run_cell saves what a cell draws with it
# Modules whose package is named differently.
PACKAGE_NAMES = {"yaml": "pyyaml", "PIL": "pillow", "sklearn": "scikit-learn", "skimage": "scikit-image",
                 "cv2": "opencv-python", "bs4": "beautifulsoup4", "Bio": "biopython", "dateutil": "python-dateutil",
                 "attr": "attrs", "IPython": "ipython", "mpl_toolkits": "matplotlib", "pkg_resources": "setuptools"}

PROBE = r"""
import importlib.util, json, os, sys
def have(module):
    try:
        return importlib.util.find_spec(module) is not None
    except Exception:
        return False
print("SCRIPTORIUM_PROBE " + json.dumps({
    "version": "%d.%d.%d" % sys.version_info[:3], "prefix": sys.prefix, "executable": sys.executable,
    "have": {m: have(m) for m in json.loads(sys.argv[1])}}))
"""


# ---------------------------------------------------------------------------
# Paths
# ---------------------------------------------------------------------------

def _which(cmd: str, path: str | None = None) -> str | None:
    """Find a command, preserving the spelling of its filename on Windows."""
    found = shutil.which(cmd, path=path)
    if not found or os.name != "nt":
        return found
    parent, name = os.path.split(found)
    try:
        entries = os.listdir(parent or os.curdir)
    except OSError:
        return found
    if name in entries:
        return found
    actual = next((entry for entry in entries if entry.lower() == name.lower()), None)
    return os.path.join(parent, actual) if actual else found


def _inside(path: str | Path, folder: str | Path) -> bool:
    """Whether `path` is `folder` or under it, links followed in both."""
    a, b = (os.path.normcase(os.path.realpath(p)) for p in (path, folder))
    return a == b or a.startswith(b.rstrip(os.sep) + os.sep)


def clean_path(env: dict | None = None) -> str:
    """PATH without Scriptorium's own environment. Under `uv run` that environment's
    bin folder comes first, and its python is the tool's, never the paper's."""
    env = os.environ if env is None else env
    dirs = [d for d in env.get("PATH", "").split(os.pathsep) if d]
    if sys.prefix != sys.base_prefix:
        dirs = [d for d in dirs if not _inside(d, sys.prefix)]
    return os.pathsep.join(dirs)


def interpreter(prefix: Path) -> Path:
    """The interpreter of the environment in `prefix` (where it would be, if there is none)."""
    paths = ((*WINDOWS_PYTHONS, *POSIX_PYTHONS) if sys.platform == "win32"
             else (*POSIX_PYTHONS, *WINDOWS_PYTHONS))
    for rel in paths:
        if os.path.lexists(prefix / rel):
            return prefix / rel
    return prefix / paths[0]


def prefix_of(python: Path) -> Path:
    """The folder an interpreter's environment lives in."""
    folder = python.parent.name
    in_bin = folder.lower() in ("bin", "scripts") if sys.platform == "win32" else folder in ("bin", "Scripts")
    return python.parent.parent if in_bin else python.parent


def is_env(folder: Path) -> bool:
    """A venv (pyvenv.cfg) or a conda environment (conda-meta/)."""
    return (folder / "pyvenv.cfg").is_file() or (folder / "conda-meta").is_dir()


def runs(python: str | Path | None) -> bool:
    """Whether the interpreter is a file that can be run. A venv whose Python has been
    removed (a Homebrew upgrade does that) is a link to nothing, and does not count."""
    return bool(python) and os.path.isfile(python) and os.access(python, os.X_OK)


def _short(path: str | Path, repo: Path) -> str:
    """A path as a command shows it: from the paper's folder when it is inside, with ~ for home.
    Inside is also judged with the links of the folders on the way followed (the paper may
    be reached through a link), but not a link that is the last part: a venv's python is a
    link to another Python, and is still the venv's."""
    text = os.path.abspath(path)
    real = os.path.join(os.path.realpath(os.path.dirname(text)), os.path.basename(text))
    for spelling in (text, real):
        for base in (str(repo), os.path.realpath(repo)):
            prefix = base.rstrip(os.sep) + os.sep
            if os.path.normcase(spelling).startswith(os.path.normcase(prefix)):
                return Path(spelling[len(prefix):]).as_posix()
    home = str(Path.home())
    if os.path.normcase(text).startswith(os.path.normcase(home + os.sep)):
        return "~/" + Path(text[len(home) + 1:]).as_posix()
    return text


# ---------------------------------------------------------------------------
# Conda
# ---------------------------------------------------------------------------

def _conda_roots():
    windows = sys.platform == "win32"
    patterns = (*CONDA_ROOTS, *WINDOWS_CONDA_ROOTS) if windows else CONDA_ROOTS
    expandvars = ntpath.expandvars if windows else os.path.expandvars
    for pattern in patterns:
        root = Path(expandvars(pattern)).expanduser()
        if root.is_absolute():
            yield root


def find_conda(env: dict | None = None) -> dict | None:
    """The conda program on this computer, as {"path", "name"}: conda, else mamba, else
    micromamba; on PATH, else named by CONDA_EXE or MAMBA_EXE, else in a usual install
    folder. SCRIPTORIUM_CONDA names one outright (and one that is not there means none)."""
    env = os.environ if env is None else env
    named = env.get("SCRIPTORIUM_CONDA")
    if named is not None:
        return {"path": named, "name": _tool_name(named)} if runs(named) else None
    for tool in CONDA_TOOLS:
        found = _which(tool, path=clean_path(env))
        if found:
            return {"path": found, "name": tool}
    for var in ("CONDA_EXE", "MAMBA_EXE"):
        if runs(env.get(var)):
            return {"path": env[var], "name": _tool_name(env[var])}
    if env.get("SCRIPTORIUM_NO_SYSTEM_TOOLS") == "1":
        return None
    programs = WINDOWS_CONDA_PROGRAMS if sys.platform == "win32" else CONDA_PROGRAMS
    for root in _conda_roots():
        for rel in programs:
            exe = root / rel
            if runs(exe):
                return {"path": str(exe), "name": _tool_name(exe)}
    return None


def _tool_name(exe: str | Path) -> str:
    name = ntpath.basename(str(exe)) if sys.platform == "win32" else Path(exe).name
    stem = re.sub(r"\.(exe|bat|cmd)$", "", name.lower())
    return stem if stem in CONDA_TOOLS else "conda"


def _conda_root(tool: dict | None, env: dict | None = None) -> Path | None:
    """The install a conda program belongs to: `<root>/condabin/conda`."""
    env = os.environ if env is None else env
    if not tool:
        return None
    exe = Path(tool["path"])
    folder = exe.parent.name
    if sys.platform == "win32":
        folder = folder.lower()
    if folder == "bin" and exe.parent.parent.name.lower() == "library" and sys.platform == "win32":
        root = exe.parent.parent.parent
    else:
        root = exe.parent.parent if folder in ("condabin", "bin", "scripts") else None
    if root and (root / "conda-meta").is_dir():
        return root
    named = env.get("MAMBA_ROOT_PREFIX") or env.get("CONDA_ROOT")
    return Path(named) if named and Path(named).is_dir() else None


def _registered(env: dict | None = None) -> list[Path]:
    """The environments conda has written down in ~/.conda/environments.txt."""
    try:
        lines = (Path.home() / ".conda" / "environments.txt").read_text(errors="ignore", encoding="utf-8").splitlines()
    except OSError:
        return []
    return [Path(ln.strip()) for ln in lines if ln.strip()]


def _conda_known(tool: dict | None, env: dict | None = None) -> list[Path]:
    """Conda environments found without running conda: under the install's envs/ folder,
    in ~/.conda/environments.txt, and (unless SCRIPTORIUM_CONDA narrows the search to
    one install) under the other usual folders."""
    env = os.environ if env is None else env
    roots: list[Path] = []
    root = _conda_root(tool, env)
    if root:
        roots.append(root)
    found: list[Path] = []
    explicit = env.get("SCRIPTORIUM_CONDA") is not None
    if not explicit and env.get("SCRIPTORIUM_NO_SYSTEM_TOOLS") != "1":
        roots.extend(_conda_roots())
    for r in roots:
        if (r / "conda-meta").is_dir():
            found.append(r)
            found += sorted(p for p in (r / "envs").glob("*") if p.is_dir())
    found += _registered(env)
    if not explicit:
        dirs = [] if env.get("SCRIPTORIUM_NO_SYSTEM_TOOLS") == "1" else [Path.home() / ".conda" / "envs"]
        for var in ("CONDA_ENVS_PATH", "CONDA_ENVS_DIRS"):
            dirs += [Path(d) for d in env.get(var, "").split(os.pathsep) if d]
        for d in dirs:
            found += sorted(p for p in d.glob("*") if p.is_dir())
    return _distinct(p for p in found if (p / "conda-meta").is_dir())


def _distinct(paths) -> list[Path]:
    """Each folder once, whatever it is called (a case-insensitive disk lists MAPLE and maple)."""
    seen, out = set(), []
    for p in paths:
        try:
            st = os.stat(p)
        except OSError:
            continue
        if (st.st_dev, st.st_ino) not in seen:
            seen.add((st.st_dev, st.st_ino))
            out.append(Path(p))
    return out


def conda_envs(tool: dict | None, env: dict | None = None) -> tuple[list[Path], str | None]:
    """Every conda environment's folder: as the conda program lists them, or, when it is
    missing or does not answer, as found on disk (`_conda_known`: the same search that
    finds an environment by its name, so what is listed can always be chosen). The second
    value is a sentence for the author when a conda that is installed could not be asked."""
    if tool:
        try:
            r = subprocess.run([tool["path"], "env", "list", "--json"], capture_output=True, text=True,
                               stdin=subprocess.DEVNULL, timeout=30, env=dict(os.environ if env is None else env))
            listed = json.loads(r.stdout)["envs"] if r.returncode == 0 else None
            if isinstance(listed, list):
                return _distinct(Path(p) for p in listed if isinstance(p, str)), None
        except (OSError, subprocess.TimeoutExpired, ValueError, KeyError, TypeError):
            pass
        name = tool["name"]
        return _conda_known(tool, env), (
            f"{name} did not answer when asked for its environments, so this list is from {name}'s own record of "
            "them and from its folders. An environment made a moment ago may be missing.")
    return _conda_known(tool, env), None


def conda_prefix(name: str, env: dict | None = None, known: list[Path] | None = None) -> Path | None:
    """The folder of the conda environment called `name` (`base` is the install itself).
    Found on disk, without running conda: this is asked every time the settings are read.
    `known` is `_conda_known`'s answer, for a caller that asks about many."""
    for prefix in _conda_known(find_conda(env), env) if known is None else known:
        if conda_name(prefix) == name:
            return prefix
    return None


def _conda_label(prefix: Path, repo: Path | None, env: dict | None = None, known: list[Path] | None = None) -> str:
    """What to call a conda environment: its name, when that name leads back to it. A
    second install's `base` (PyMOL brings one) or an environment kept in a folder of
    its own goes by its path."""
    name = conda_name(prefix)
    found = conda_prefix(name, env, known) if name else None
    if found and os.path.exists(prefix) and os.path.samefile(found, prefix):
        return name
    return name if name and not os.path.exists(prefix) else _short(prefix, repo or prefix)


def conda_name(prefix: Path) -> str | None:
    """What conda calls the environment in `prefix`: its folder's name under envs/,
    `base` for an install's own, and nothing for one that lives anywhere else."""
    if prefix.parent.name == "envs":
        return prefix.name
    if (prefix / "condabin").is_dir() or (prefix / "envs").is_dir():
        return "base"
    return None


# ---------------------------------------------------------------------------
# The setting, and the automatic choice
# ---------------------------------------------------------------------------

def _uv_project(repo: Path) -> bool:
    """A paper whose environment uv builds from pyproject.toml."""
    project = repo / "pyproject.toml"
    if not project.is_file():
        return False
    return (repo / "uv.lock").exists() or "[tool.uv" in project.read_text(errors="ignore", encoding="utf-8")


def _yml_env(repo: Path) -> str | None:
    """The conda environment the paper's environment.yml names."""
    for name in ("environment.yml", "environment.yaml"):
        try:
            text = (repo / name).read_text(errors="ignore", encoding="utf-8")
        except OSError:
            continue
        m = re.search(r"^name:\s*[\"']?([^\s\"'#]+)", text, re.M)
        if m:
            return m.group(1)
    return None


def automatic(repo: Path, env: dict | None = None) -> tuple[str | None, str]:
    """The interpreter for a paper that names none, and why, in the order tried:

    1. an environment in the paper's folder (.venv first: uv's and most venvs' name);
    2. the .venv a uv project will have once `uv sync` has run (not there yet, and said so:
       a paper with a pyproject.toml needs that environment, not whatever is on PATH);
    3. the conda environment the paper's environment.yml names, if this computer has it;
    4. the first python3 on PATH, which is what Quarto would use by itself.
    """
    for name in ENV_DIRS:
        if is_env(repo / name):
            return str(interpreter(repo / name)), f"the environment in this paper's {name} folder"
    if _uv_project(repo):
        prefix = repo / ".venv"
        python = interpreter(prefix) if sys.platform == "win32" else prefix / POSIX_PYTHONS[0]
        return str(python), "the .venv that uv builds from this paper's pyproject.toml"
    named = _yml_env(repo)
    if named:
        prefix = conda_prefix(named, env)
        if prefix:
            return str(interpreter(prefix)), "the conda environment this paper's environment.yml names"
    for command in ("python3", "python"):
        found = _which(command, path=clean_path(env))
        if found:
            return found, f"the first {command} on your PATH"
    return None, "no Python was found"


def resolve(repo: Path, setting: str | None, env: dict | None = None) -> dict:
    """The `python` setting as an interpreter: {"python", "setting", "source", "why"}.
    A missing platform-specific path can select the interpreter in the same paper
    environment on this platform. Other missing paths are returned as given."""
    setting = setting.strip() if isinstance(setting, str) else None
    if not setting:
        python, why = automatic(repo, env)
        return {"python": python, "setting": None, "source": "auto", "why": why}
    out = {"setting": setting, "source": "setting", "why": "set in this paper's settings"}
    if setting == "uv":
        return {**out, "python": str(interpreter(repo / ".venv"))}
    if setting.startswith("conda:"):
        target = setting[len("conda:"):].strip()
        if _conda_path(target):
            prefix = Path(target).expanduser()
            prefix = prefix if prefix.is_absolute() else repo / prefix
        else:
            # one that is not on this computer still gets a path: where conda would put it
            root = _conda_root(find_conda(env), env) or Path.home() / ".conda"
            prefix = conda_prefix(target, env) or root / "envs" / target
        return {**out, "python": str(interpreter(prefix))}
    p = Path(setting).expanduser()
    if p.is_absolute() or p.anchor:
        return {**out, "python": str(p)}
    if len(p.parts) == 1:   # a command, such as python3.12
        return {**out, "python": _which(setting, path=clean_path(env)) or setting}
    python = repo / p
    if len(p.parts) == 3 and Path(*p.parts[1:]).as_posix() in (*POSIX_PYTHONS, WINDOWS_PYTHONS[0]):
        prefix = repo / p.parts[0]
        if not python.exists() and prefix != repo and _inside(prefix, repo) and is_env(prefix):
            sibling = interpreter(prefix)
            if runs(sibling):
                python = sibling
    return {**out, "python": str(python)}


def setting_for(repo: Path, python: str | Path, env: dict | None = None, known: list[Path] | None = None) -> str:
    """What to write in scriptorium.toml to choose an interpreter: the form that still
    means the same on a coauthor's computer, where there is one."""
    python = Path(os.path.abspath(Path(python).expanduser()))
    prefix = prefix_of(python)
    if _inside(prefix, repo) and prefix != repo:
        if (prefix / "conda-meta").is_dir():
            return f"conda:./{_short(prefix, repo)}"   # ./ marks a folder: a bare word is a name
        rel = _short(python, repo)
        made_by_uv = "uv" in _venv_cfg(prefix)
        return "uv" if made_by_uv and Path(rel).parts[0] == ".venv" else rel
    if (prefix / "conda-meta").is_dir():
        name = conda_name(prefix)
        found = conda_prefix(name, env, known) if name else None
        return f"conda:{name}" if found and os.path.samefile(found, prefix) else f"conda:{_short(prefix, repo)}"
    return _short(python, repo)


# ---------------------------------------------------------------------------
# Describing an interpreter
# ---------------------------------------------------------------------------

def _venv_cfg(prefix: Path) -> dict:
    out = {}
    try:
        for line in (prefix / "pyvenv.cfg").read_text(errors="ignore", encoding="utf-8").splitlines():
            key, sep, value = line.partition("=")
            if sep:
                out[key.strip()] = value.strip()
    except OSError:
        pass
    return out


def _version_in(text: str) -> str | None:
    m = re.search(r"(\d+)\.(\d+)(?:\.(\d+))?", text)
    return ".".join(g for g in m.groups() if g is not None) if m else None


def _system_name(python: Path) -> str:
    """Whose Python an interpreter outside any environment is."""
    real = os.path.realpath(python)
    home = str(Path.home())
    if sys.platform == "win32":
        spelling = str(python).replace("\\", "/").lower()
        real = real.replace("\\", "/").lower()
        if "/uv/python/" in real:
            return "uv-managed"
        if "/windowsapps/" in spelling or "/windowsapps/" in real:
            return "Microsoft Store"
        if re.search(r"/(?:programs/python/)?python\d+/", real):
            return "python.org"
    if "/Cellar/" in real or real.startswith(("/opt/homebrew/", "/home/linuxbrew/")):
        return "Homebrew"
    if real.startswith(home + "/.pyenv/"):
        return "pyenv"
    if "/uv/python/" in real:
        return "uv-managed"
    if real.startswith("/Library/Frameworks/Python.framework/"):
        return "python.org"
    if real.startswith(("/usr/bin/", "/Library/Developer/", "/Applications/Xcode")):
        return "macOS" if sys.platform == "darwin" else "system"
    return "system"


def classify(python: str | Path, repo: Path | None = None, env: dict | None = None,
             known: list[Path] | None = None) -> dict:
    """What an interpreter is, read from the files around it and without running it:
    {"python", "kind", "name", "prefix", "version", "exists", "in_paper"}. `kind` is
    uv (a venv uv made), venv (any other), conda, or system (no environment at all).
    The version is the one written down there; None when nothing says."""
    python = Path(os.path.abspath(Path(python).expanduser()))
    prefix = prefix_of(python)
    in_paper = bool(repo) and prefix != repo and _inside(prefix, repo)
    out = {"python": str(python), "prefix": str(prefix), "exists": runs(python), "in_paper": in_paper}
    # conda first: an environment is conda's if conda keeps its records there, whatever else is in it
    if (prefix / "conda-meta").is_dir():
        versions = [_version_in(p.name[len("python-"):]) for p in (prefix / "conda-meta").glob("python-[0-9]*.json")]
        newest = max((v for v in versions if v), key=lambda v: tuple(int(x) for x in v.split(".")), default=None)
        return {**out, "kind": "conda", "name": _conda_label(prefix, repo, env, known), "version": newest}
    cfg = _venv_cfg(prefix)
    if cfg or (prefix / "pyvenv.cfg").is_file():
        generic = prefix.name in ENV_DIRS and not in_paper
        name = f"{prefix.parent.name}/{prefix.name}" if generic else prefix.name
        return {**out, "kind": "uv" if "uv" in cfg else "venv", "name": name,
                "version": _version_in(cfg.get("version_info") or cfg.get("version") or "")}
    real = os.path.realpath(python)
    # Homebrew, pyenv and uv keep the full version in the folder; else the file's own name has two parts
    m = re.search(r"(?:/|-)(\d+\.\d+\.\d+)(?:/|-)", real) or re.search(r"python@?(\d+\.\d+)", real)
    return {**out, "kind": "system", "name": _system_name(python), "version": m.group(1) if m else None, "prefix": None}


def label(d: dict) -> str:
    """The environment in a few words, as the app's status bar names it:
    "Python 3.12 · .venv (uv)", "Python 3.11 · conda TACTICS", "Python 3.14 · Homebrew"."""
    if not d.get("python"):
        return "No Python found"
    version = ".".join((d.get("version") or "").split(".")[:2])
    name = d.get("name") or Path(d["python"]).name
    what = {"uv": f"{name} (uv)", "conda": f"conda {name}"}.get(d.get("kind"), name)
    return f"Python {version} · {what}" if version else f"Python · {what}"


def activation(python: str | None) -> dict | None:
    """What using an environment adds to the processes run with it, as activating it in
    a terminal would: its bin folder first on PATH, and the variable that names it.
    {"path", "vars"}, or None for a Python that is in no environment.
    Quarto prefers the kernel of the venv VIRTUAL_ENV names over one registered for the
    whole user account, which could belong to any Python."""
    if not python:
        return None
    exe = Path(os.path.abspath(Path(python).expanduser()))
    prefix = prefix_of(exe)
    if (prefix / "conda-meta").is_dir():
        return {"path": str(exe.parent), "vars": {"CONDA_PREFIX": str(prefix),
                                                  "CONDA_DEFAULT_ENV": conda_name(prefix) or str(prefix)}}
    if (prefix / "pyvenv.cfg").is_file():
        return {"path": str(exe.parent), "vars": {"VIRTUAL_ENV": str(prefix)}}
    return None


def activate(env: dict, python: str | None) -> dict:
    """`env` with the interpreter's environment in use (see `activation`)."""
    act = activation(python)
    if not act:
        return env
    env = {**env, **act["vars"]}
    paths = [act["path"]]
    if sys.platform == "win32" and "CONDA_PREFIX" in act["vars"]:
        prefix = Path(act["vars"]["CONDA_PREFIX"])
        paths += [str(prefix / p) for p in ("", "Library/mingw-w64/bin", "Library/usr/bin",
                                            "Library/bin", "Scripts", "bin") if (prefix / p).is_dir()]
        paths = list(dict.fromkeys(paths))
    rest = [d for d in env.get("PATH", "").split(os.pathsep) if d and d not in paths]
    env["PATH"] = os.pathsep.join([*paths, *rest])
    return env


# ---------------------------------------------------------------------------
# What the paper needs of it
# ---------------------------------------------------------------------------

CELL_RE = re.compile(r"^`{3,}\s*\{python[^}]*\}\s*$|`\{python\}\s", re.M)


ENGINE_RE = re.compile(r"^engine:\s*[\"']?([\w-]+)", re.M)


def _engine(text: str) -> str | None:
    """The engine a document's front matter (or the whole of _quarto.yml) names."""
    front = re.match(r"---\s*\n(.*?)\n(?:---|\.\.\.)\s*(?:\n|$)", text, re.S)
    m = ENGINE_RE.search(front.group(1) if front else "")
    return m.group(1) if m else None


def _documents(repo: Path) -> list[dict]:
    """The paper's documents, each with the text of every file it includes, whether it
    has Python cells, and whether Quarto runs them with Jupyter (its choice for Python
    cells, unless the document or the project names another engine)."""
    from .project import walk_includes
    quarto = repo / "_quarto.yml"
    project = ENGINE_RE.search(quarto.read_text(errors="ignore", encoding="utf-8")) if quarto.exists() else None
    out = []
    for doc in sorted(repo.glob("*.qmd")):
        if doc.name.startswith("_"):
            continue
        texts = {p: p.read_text(errors="ignore", encoding="utf-8") for p in walk_includes(doc, resolve=True)}
        engine = _engine(texts.get(doc.resolve(), "")) or (project.group(1) if project else None)
        out.append({"texts": texts, "cells": any(CELL_RE.search(t) for t in texts.values()),
                    "jupyter": engine in (None, "jupyter")})
    return out


def imports_of(source: str) -> set[str]:
    """The modules a piece of Python imports outright, by their top names. An import
    inside `try:` is taken for optional and left out; so are relative imports."""
    code = "\n".join(ln for ln in source.splitlines() if not ln.lstrip().startswith(("%", "!")))
    try:
        tree = ast.parse(code)
    except (SyntaxError, ValueError):
        return set()
    found: set[str] = set()

    def visit(node: ast.AST) -> None:
        for child in ast.iter_child_nodes(node):
            if isinstance(child, ast.Import):
                found.update(a.name.split(".")[0] for a in child.names)
            elif isinstance(child, ast.ImportFrom):
                if child.level == 0 and child.module:
                    found.add(child.module.split(".")[0])
            elif not isinstance(child, ast.Try):
                visit(child)

    visit(tree)
    return found


def _local_modules(repo: Path) -> set[str]:
    """Modules that are files of the paper itself (code/figlib.py), not packages to install:
    the .py files and packages in the paper's folder and in each folder directly under it."""
    names: set[str] = set()

    def look(folder: str, deeper: bool) -> None:
        try:
            entries = list(os.scandir(folder))
        except OSError:
            return
        for e in entries:
            if e.name.endswith(".py"):
                names.add(e.name[:-3])
            elif e.is_dir() and not e.name.startswith((".", "_")):
                if os.path.exists(os.path.join(e.path, "__init__.py")):
                    names.add(e.name)
                if deeper and not is_env(Path(e.path)):
                    look(e.path, False)

    look(str(repo), True)
    return names


def needs(cfg: dict, assume_cells: bool = False) -> dict:
    """What the paper asks of its Python: {"cells", "render": [...], "figures": [...]},
    each entry {"module", "package", "why"}.

    A paper with no Python cells asks nothing: Quarto renders it without Python.
    With cells, `render` is what Quarto's Jupyter engine needs to run them (and
    jupyter-cache when the project caches; nothing when the documents name another
    engine), and `figures` is what the paper's own code needs: matplotlib, and
    whatever the figure helpers and the cells import.
    `assume_cells` answers for a paper that is about to have cells (doctor's question)."""
    repo = Path(cfg["repo"])
    documents = _documents(repo)
    texts = {p: t for d in documents for p, t in d["texts"].items()}
    cells = any(d["cells"] for d in documents)
    if not cells and not assume_cells:
        return {"cells": False, "render": [], "figures": []}
    render = []
    if assume_cells or any(d["cells"] and d["jupyter"] for d in documents):
        render = [{"module": m, "package": p, "why": "Quarto's Jupyter engine"} for m, p in RENDER_NEEDS]
        quarto = repo / "_quarto.yml"
        if quarto.exists() and re.search(r"^\s*cache:\s*true", quarto.read_text(errors="ignore", encoding="utf-8"), re.M):
            render.append({"module": CACHE_NEED[0], "package": CACHE_NEED[1], "why": "execute: cache: true in _quarto.yml"})

    wanted: dict[str, str] = {FIGURE_NEED[0]: "figure cells"}
    lib = repo / (cfg.get("figures") or {}).get("lib", "code/figlib.py")
    if lib.is_file():
        for module in sorted(imports_of(lib.read_text(errors="ignore", encoding="utf-8"))):
            wanted.setdefault(module, _short(lib, repo))
    from . import cells as qmdcells
    for path, text in texts.items():
        if not CELL_RE.search(text):
            continue
        for cell in qmdcells.cells(path):
            if cell.lang == "python":
                for module in sorted(imports_of(cell.source)):
                    wanted.setdefault(module, _short(path, repo))
    local = _local_modules(repo) | {lib.stem}   # the helpers are the paper's own file, there yet or not
    engine = {m for m, _ in RENDER_NEEDS} | {CACHE_NEED[0]}
    figures = [{"module": m, "package": PACKAGE_NAMES.get(m, m), "why": why} for m, why in wanted.items()
               if m not in sys.stdlib_module_names and m not in local and m not in engine and m != "__future__"]
    return {"cells": cells, "render": render, "figures": figures}


def probe(python: str, modules: list[str]) -> dict:
    """Run the interpreter once and ask what it is and which modules it can import
    (they are looked for, not imported). {"version", "prefix", "have"} or {"error"}.
    It runs in the temporary folder: from the paper's own, a file there called json.py
    would be imported in place of the real one. Its stdin is nothing: under `scriptorium
    serve` it would be the app's requests."""
    env = {**os.environ, "PYTHONDONTWRITEBYTECODE": "1"}
    if sys.platform == "win32":
        env = activate(env, python)
    try:
        r = subprocess.run([python, "-c", PROBE, json.dumps(modules)], capture_output=True, text=True,
                           stdin=subprocess.DEVNULL, timeout=30, cwd=tempfile.gettempdir(), env=env)
    except subprocess.TimeoutExpired:
        return {"error": "it did not answer within 30 seconds"}
    except OSError as e:
        return {"error": e.strerror or str(e)}
    line = next((ln for ln in r.stdout.splitlines() if ln.startswith("SCRIPTORIUM_PROBE ")), None)
    if r.returncode != 0 or not line:
        tail = (r.stderr.strip().splitlines() or [f"exit {r.returncode}"])[-1]
        return {"error": tail}
    return json.loads(line[len("SCRIPTORIUM_PROBE "):])


# ---------------------------------------------------------------------------
# What is wrong, and the command that fixes it
# ---------------------------------------------------------------------------

def _listing(words: list[str]) -> str:
    return words[0] if len(words) == 1 else ", ".join(words[:-1]) + " and " + words[-1]


def _declared(repo: Path) -> set[str]:
    """The packages pyproject.toml already asks for and `uv sync` installs when asked for
    nothing more, names normalised: the project's dependencies and its default dependency
    groups (`dev`, unless `tool.uv.default-groups` names others), with the groups those
    take in. A package only another group asks for is left out: `uv sync` would leave it
    out too, and the fix would never end."""
    try:
        data = tomllib.loads((repo / "pyproject.toml").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return set()

    def norm(name: str) -> str:
        return re.sub(r"[-_.]+", "-", name).lower()

    deps = list((data.get("project") or {}).get("dependencies") or [])
    uv = (data.get("tool") or {}).get("uv") or {}
    groups = {norm(k): list(v) for k, v in (data.get("dependency-groups") or {}).items() if isinstance(v, list)}
    if isinstance(uv.get("dev-dependencies"), list):   # the older spelling of the dev group
        groups["dev"] = groups.get("dev", []) + uv["dev-dependencies"]
    default = uv.get("default-groups", ["dev"])
    todo = list(groups) if default == "all" else [norm(g) for g in default if isinstance(g, str)] \
        if isinstance(default, list) else []
    seen: set[str] = set()
    while todo:
        group = todo.pop()
        if group in seen:
            continue
        seen.add(group)
        for item in groups.get(group, []):
            if isinstance(item, str):
                deps.append(item)
            elif isinstance(item, dict) and isinstance(item.get("include-group"), str):
                todo.append(norm(item["include-group"]))
    return {norm(m.group(0)) for d in deps if isinstance(d, str) and (m := re.match(r"[A-Za-z0-9._-]+", d))}


def tools(env: dict | None = None) -> dict:
    """The programs a fix can be written with: {"uv": path or None, "conda": {"path", "name"} or None}."""
    env = os.environ if env is None else env
    path = clean_path(env)
    python = _which("python3", path=path)
    if not python and sys.platform == "win32":
        python = _which("python", path=path)
    return {"uv": _which("uv", path=path), "conda": find_conda(env), "python3": python}


def _advice(note: str) -> dict:
    """A way out that is not a command: something to choose, or to install by hand."""
    return {"command": None, "run": None, "run_command": None, "note": note}


def _fix(steps: list[tuple[list[str], list[str] | None]], note: str | None) -> dict:
    """A fix made of commands, each step given twice: as it is typed in a terminal in the
    paper's folder, and as the desktop app runs it without a shell, with the program by
    its full path (None when that program was not found). `command` joins the first;
    `run` lists the second, or is None when a step cannot be run; `run_command` is `run`
    written out, which the app shows before it runs anything."""
    run = [argv for _, argv in steps] if all(argv for _, argv in steps) else None
    join = subprocess.list2cmdline if sys.platform == "win32" else shlex.join
    return {"command": " && ".join(join(shown) for shown, _ in steps), "run": run,
            "run_command": " && ".join(join(argv) for argv in run) if run else None, "note": note}


def _with(program: str | None, *args: str) -> list[str] | None:
    return [program, *args] if program else None


def _venv_command(have: dict) -> str:
    stem = Path(have.get("python3") or "").stem.lower()
    return "python" if sys.platform == "win32" and stem != "python3" else "python3"


def bundled_uv_args(repo: Path) -> list[str]:
    """Use the shipped interpreter for a paper pinned to the bundled Python series."""
    python = os.environ.get("SCRIPTORIUM_BUNDLED_PYTHON")
    if python:
        try:
            if (repo / ".python-version").read_text(encoding="utf-8").strip() == "3.13":
                return ["--python", python, "--no-python-downloads"]
        except OSError:
            pass
    return []


def _make_env(repo: Path, packages: list[str], have: dict, then: str = "") -> dict:
    """The command that gives a paper without an environment one of its own, in .venv.
    `then` is what happens next, for the note under the command."""
    uv = have["uv"]
    if (repo / "pyproject.toml").is_file() and uv:
        return _fix([(["uv", "sync"], [uv, "sync", *bundled_uv_args(repo)])],
                    f"Builds this paper's environment in .venv from its pyproject.toml. {then}".strip())
    rel = ".venv/Scripts/python.exe" if sys.platform == "win32" else ".venv/bin/python"
    if uv:
        steps = [(["uv", "venv"], [uv, "venv", *bundled_uv_args(repo)])]
        if packages:
            # into the new .venv by name: left to choose, uv installs into whatever environment
            # is active in the Terminal it is pasted into
            steps.append((["uv", "pip", "install", "--python", rel, *packages],
                          [uv, "pip", "install", "--python", str(repo / rel), *packages]))
    else:
        steps = [([_venv_command(have), "-m", "venv", ".venv"], _with(have.get("python3"), "-m", "venv", ".venv"))]
        if packages:
            # cmd.exe needs backslashes to run a relative program name.
            steps.append(([str(Path(rel)), "-m", "pip", "install", *packages],
                          [str(repo / rel), "-m", "pip", "install", *packages]))
    return _fix(steps, f"Makes an environment for this paper in .venv. {then}".strip())


def _install(d: dict, packages: list[str], repo: Path, have: dict) -> dict:
    """The one command that adds `packages` to the environment described by `d`."""
    python = os.path.abspath(d["python"])
    # as a shell takes it: from the paper's folder, or in full (a quoted ~ would not be expanded)
    shown = _short(python, repo) if d["in_paper"] else python
    uv, conda = have["uv"], have["conda"]
    if d["kind"] == "uv":
        if d["project"]:
            if all(re.sub(r"[-_.]+", "-", p).lower() in _declared(repo) for p in packages):
                return _fix([(["uv", "sync"], _with(uv, "sync", *bundled_uv_args(repo)))],
                            "pyproject.toml already asks for them; the environment is behind it.")
            return _fix([(["uv", "add", *packages], _with(uv, "add", *packages))],
                        "Adds them to pyproject.toml and installs them.")
        return _fix([(["uv", "pip", "install", "--python", shown, *packages],
                      _with(uv, "pip", "install", "--python", python, *packages))], None)
    if d["kind"] == "conda" and conda:
        prefix = Path(d["prefix"])
        name = conda_name(prefix)
        # `-n NAME` is looked for in the envs/ folder of the conda that runs it: an environment of
        # another install (an older Anaconda beside the Miniforge on PATH) is given by its folder
        own = _conda_root(conda)
        own = own / "envs" / name if own and name and prefix.parent.name == "envs" else None
        target = ["-n", name] if own and own.exists() and os.path.samefile(own, prefix) else ["-p", str(prefix)]
        rest = [*target, "-c", "conda-forge", *packages]
        # run by the app there is nobody to answer conda's "Proceed?": -y answers it
        return _fix([([conda["name"], "install", *rest], [conda["path"], "install", "-y", *rest])], None)
    if d["kind"] in ("venv", "conda"):
        if sys.platform == "win32":
            shown = str(Path(shown))
        return _fix([([shown, "-m", "pip", "install", *packages], [python, "-m", "pip", "install", *packages])], None)
    # no environment at all: packages for a paper do not belong in the system's Python
    inside = next((n for n in ENV_DIRS if is_env(repo / n)), None)
    if inside:
        return _advice(f"This paper has an environment of its own in {inside}. Choose it here.")
    then = "Then choose .venv here." if d["source"] == "setting" else "Scriptorium then uses it without being told."
    # the new environment starts empty: it gets all the paper needs, not only what the system's Python lacked
    every = list(dict.fromkeys(n["package"] for n in d["needs"]["render"] + d["needs"]["figures"]))
    return _make_env(repo, every, have, then)


def _conda_path(target: str) -> bool:
    return "/" in target or os.sep in target or target.startswith(("~", "."))


def _conda_named(setting: str | None) -> str | None:
    """The name a `conda:NAME` setting gives; None for one that gives a folder
    (`conda:./env`, `conda:~/envs/p`, `conda:/path`, told apart as `resolve` tells them)
    and for any other setting."""
    if not (setting or "").startswith("conda:"):
        return None
    target = setting[len("conda:"):].strip()
    return target if target and not _conda_path(target) else None


def _intended(python: str, setting: str | None, repo: Path) -> dict:
    """What an interpreter that is not there was meant to be, from how it was named:
    the files that would say are missing along with it. Only a `conda:` setting means
    a conda environment: a missing venv can sit in a folder called envs too."""
    prefix = prefix_of(Path(os.path.abspath(python)))
    setting = setting or ""
    in_paper = prefix != repo and _inside(prefix, repo)
    if setting.startswith("conda:"):
        name = _conda_named(setting) or prefix.name
        return {"kind": "conda", "name": name, "prefix": str(prefix), "in_paper": in_paper}
    if in_paper:
        by_uv = setting == "uv" or _uv_project(repo)
        return {"kind": "uv" if by_uv else "venv", "name": prefix.name, "prefix": str(prefix), "in_paper": True}
    return {}


def _absent(d: dict, packages: list[str], repo: Path, have: dict) -> tuple[str, dict, str]:
    """For an interpreter that is not there: the sentence, the fix, and the trouble in two words."""
    prefix = Path(d["prefix"]) if d.get("prefix") else None
    uv, conda = have["uv"], have["conda"]
    if d["kind"] == "conda" and prefix and not prefix.exists():
        name = d["name"]
        if not conda:
            return (f"The conda environment {name} is not on this computer, and neither is conda.",
                    _advice("Install conda (https://conda-forge.org/download), or choose another environment here."), "not found")
        named = _conda_named(d.get("setting"))
        if named and _yml_env(repo) == named:
            # micromamba asks before it makes anything, and run by the app there is nobody to answer
            yes = ["-y"] if conda["name"] == "micromamba" else []
            return (f"There is no conda environment called {name} on this computer yet.",
                    _fix([([conda["name"], "env", "create", "-f", "environment.yml"],
                           [conda["path"], "env", "create", *yes, "-f", "environment.yml"])],
                         "Makes it from this paper's environment.yml."), "not made yet")
        rest = ["-c", "conda-forge", "python", *packages]
        if named:
            sentence = f"There is no conda environment called {name} on this computer."
            step = ([conda["name"], "create", "-n", named, *rest], [conda["path"], "create", "-y", "-n", named, *rest])
        else:
            # a setting that gives a folder has its environment made in that folder, not among conda's own
            folder = _short(prefix, repo) if d["in_paper"] else str(prefix)
            sentence = f"There is no conda environment in {folder}."
            step = ([conda["name"], "create", "-p", folder, *rest], [conda["path"], "create", "-y", "-p", str(prefix), *rest])
        return sentence, _fix([step], "Makes it, with what this paper needs. Or choose another environment here."), "not found"
    if d["in_paper"] and prefix:
        folder = _short(prefix, repo)
        if prefix.exists():
            # the folder is there, but its interpreter is a link to a Python that has gone
            if d.get("project") and uv:
                again = (["uv", "sync"], [uv, "sync", *bundled_uv_args(repo)])
            elif uv:
                again = (["uv", "venv", "--clear", folder], [uv, "venv", *bundled_uv_args(repo), "--clear", folder])
            else:
                args = ["-m", "venv", "--clear", folder]
                again = ([_venv_command(have), *args], _with(have.get("python3"), *args))
            return (f"The environment in {folder} is broken: the Python it was made from is no longer installed.",
                    _fix([again], "Makes the environment again; its packages then need installing again."), "broken")
        if folder == ".venv":
            return "This paper's environment (.venv) has not been made yet.", _make_env(repo, packages, have), "not made yet"
    return f"{_short(d['python'], repo)} does not exist.", _advice("Choose another environment here."), "not found"


def _user_kernels() -> list[tuple[str, str]]:
    """The Python kernels registered for the whole user account (`ipykernel install --user`
    makes them), as (name, the program each starts)."""
    named = os.environ.get("JUPYTER_DATA_DIR")
    if named:
        folder = Path(named)
    elif sys.platform == "win32" and os.environ.get("APPDATA"):
        folder = Path(os.environ["APPDATA"]) / "jupyter"
    else:
        folder = Path.home() / ("Library/Jupyter" if sys.platform == "darwin" else ".local/share/jupyter")
    out = []
    for spec in sorted((folder / "kernels").glob("*/kernel.json")):
        try:
            data = json.loads(spec.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        argv = data.get("argv") if isinstance(data, dict) else None
        if isinstance(argv, list) and argv and data.get("language") == "python":
            out.append((spec.parent.name, str(argv[0])))
    return out


def _kernel_notes(d: dict) -> list[str]:
    """A warning when Quarto may run the cells with another Python than the one chosen.
    Quarto starts the first Python kernel it finds, and looks in the user's own Jupyter
    folder before the environment's. A kernel there that starts a fixed interpreter
    wins, whatever QUARTO_PYTHON says. The exception is a venv with its own kernel
    (ipykernel puts one in): Quarto prefers the kernel of the environment VIRTUAL_ENV
    names, which `activate` sets."""
    if d["kind"] in ("uv", "venv") and (Path(d["prefix"]) / "share" / "jupyter" / "kernels" / "python3").is_dir():
        return []
    for name, program in _user_kernels():
        if os.path.isabs(program) and not _same(program, d["python"]):
            return [f"A Jupyter kernel registered for your account ({name}, which runs {program}) comes before this "
                    "environment's own when Quarto looks for one, so a render may run the cells with that Python "
                    f"instead. `jupyter kernelspec remove {name}` takes it away."]
    return []


def describe(cfg: dict, check: bool = False, assume_cells: bool = False, env: dict | None = None) -> dict:
    """The paper's Python as the app shows it. Without `check` nothing is run, so this is
    quick enough for every `paper.open`: the kind, the name and the version come from the
    files of the environment. With `check` the interpreter is run once, to learn its exact
    version and which of the needed packages it has; `ok`, `missing`, `problem` (a
    sentence), `trouble` (the same in two or three words) and `fix` are filled in from that."""
    repo = Path(cfg["repo"])
    python = cfg.get("python")
    asked = needs(cfg, assume_cells)
    have = tools(env)
    d: dict = {"python": python, "setting": cfg.get("python_setting"), "source": cfg.get("python_source") or "setting",
               "why": cfg.get("python_why") or "", "kind": None, "name": "", "prefix": None, "version": None,
               "exists": False, "in_paper": False}
    if python:
        d.update(classify(python, repo, env))
        if not d["exists"] and d["kind"] == "system":
            d.update(_intended(python, d["setting"], repo))
    d["project"] = bool(python) and d["kind"] in ("uv", "venv") and _uv_project(repo) and d["in_paper"] \
        and Path(d["prefix"]).name == ".venv"
    d["label"] = label(d)
    d["activate"] = activation(python) if d["exists"] else None
    d.update({"cells": asked["cells"], "needs": {"render": asked["render"], "figures": asked["figures"]},
              "checked": False, "ok": None, "missing": {"render": [], "figures": []}, "problem": None, "trouble": None,
              "fix": None,
              "notes": [], "tools": {"uv": bool(have["uv"]), "conda": (have["conda"] or {}).get("name")}})
    every = asked["render"] + asked["figures"]
    packages = list(dict.fromkeys(n["package"] for n in every))

    named = _yml_env(repo)
    if named and d["source"] == "auto" and not (d["kind"] == "conda" and d["name"] == named):
        if not conda_prefix(named, env):
            d["notes"].append(f"This paper's environment.yml names the conda environment {named}, which is not on this computer.")

    if not python:
        d.update(checked=True, ok=False, problem="No Python was found on this computer.",
                 fix=_make_env(repo, packages, have, "Scriptorium then uses it without being told.") if have["uv"] else
                 _advice("Install uv (https://docs.astral.sh/uv) or Python (https://www.python.org), then check again."))
        return d
    if not d["exists"]:
        problem, fix, trouble = _absent(d, packages, repo, have)
        d.update(checked=True, ok=False, problem=problem, fix=fix, trouble=trouble)
        return d
    if asked["render"]:
        d["notes"] += _kernel_notes(d)
    if not check:
        return d

    found = probe(python, [n["module"] for n in every])
    d["checked"] = True
    if "error" in found:
        d.update(ok=False, problem=f"This Python could not be run: {found['error']}", trouble="cannot be run",
                 fix=_advice("Choose another environment here."))
        return d
    d["version"] = found["version"]
    d["label"] = label(d)
    for group in ("render", "figures"):
        for need in asked[group]:
            need["have"] = bool(found["have"].get(need["module"]))
        d["missing"][group] = list(dict.fromkeys(n["package"] for n in asked[group] if not n["have"]))
    lacking = list(dict.fromkeys(d["missing"]["render"] + d["missing"]["figures"]))
    d["ok"] = not lacking
    if lacking:
        parts = []
        if d["missing"]["render"]:
            parts.append(f"{_listing(d['missing']['render'])}, which Quarto needs to run the paper's Python cells")
        if d["missing"]["figures"]:
            parts.append(f"{_listing(d['missing']['figures'])}, which the paper's figure code imports")
        what = "This Python" if d["kind"] == "system" else "This environment"
        d["problem"] = f"{what} lacks {', and '.join(parts)}."
        d["trouble"] = f"lacks {len(lacking)} package{'' if len(lacking) == 1 else 's'}"
        d["fix"] = _install(d, lacking, repo, have)
    return d


# ---------------------------------------------------------------------------
# The environments to choose from
# ---------------------------------------------------------------------------

def _same(a: str | None, b: str | None) -> bool:
    if not a or not b:
        return False
    return os.path.normcase(os.path.abspath(a)) == os.path.normcase(os.path.abspath(b))


def _path_pythons(env: dict | None = None, limit: int = 12) -> list[Path]:
    """The Pythons on PATH, each real interpreter once, in PATH's order."""
    seen: set[str] = set()
    out: list[Path] = []
    windows = sys.platform == "win32"
    pattern = re.compile(r"python(3(\.\d+)?)?(\.exe)?" if windows else r"python(3(\.\d+)?)?",
                         re.I if windows else 0)
    for folder in dict.fromkeys(clean_path(env).split(os.pathsep)):
        try:
            names = sorted(n for n in os.listdir(folder) if pattern.fullmatch(n))
        except OSError:
            continue
        # python3 before python3.12 before python: the name people type comes first
        for name in sorted(names, key=lambda n: (Path(n).stem.lower() != "python3", Path(n).stem.lower() == "python", n)
                           if windows else (n != "python3", n == "python", n)):
            exe = Path(folder) / name
            real = os.path.realpath(exe)
            if runs(exe) and real not in seen:
                seen.add(real)
                out.append(exe)
    return out[:limit]


def environments(cfg: dict, env: dict | None = None) -> dict:
    """The environments on this computer, in the groups the app lists them in: those in
    the paper's folder, conda's, and the other Pythons on PATH. Each is described from
    its files alone (nothing is run but conda, once), with the `setting` that choosing
    it would write. `auto` is what a paper with no setting gets."""
    repo = Path(cfg["repo"])
    current = cfg.get("python")
    have = tools(env)
    known = _conda_known(have["conda"], env)
    listed: set[str] = set()

    def row(python: Path) -> dict | None:
        key = os.path.normcase(os.path.abspath(python))
        if key in listed:
            return None
        listed.add(key)
        d = classify(python, repo, env, known)
        return {**d, "label": label(d), "setting": setting_for(repo, python, env, known),
                "current": _same(str(python), current)}

    paper = []
    for folder in sorted(repo.iterdir(), key=lambda p: (ENV_DIRS.index(p.name) if p.name in ENV_DIRS else 99, p.name)):
        if folder.is_dir() and is_env(folder):
            paper.append(row(interpreter(folder)))
    prefixes, why = conda_envs(have["conda"], env)
    conda = [row(interpreter(p)) for p in prefixes if not _inside(p, repo) and os.path.lexists(interpreter(p))]
    other = []
    explicit_conda = (os.environ if env is None else env).get("SCRIPTORIUM_CONDA") is not None
    for exe in _path_pythons(env):
        d = classify(exe, repo, env, known)
        # an activated environment's python is on PATH too: it goes with its own kind
        if d["kind"] == "conda":
            if not explicit_conda:
                conda.append(row(exe))
        elif d["in_paper"]:
            paper.append(row(exe))
        else:
            other.append(row(exe))
    groups = {"paper": [r for r in paper if r], "conda": [r for r in conda if r], "other": [r for r in other if r]}
    if current and os.path.normcase(os.path.abspath(current)) not in listed:
        cur_d = classify(Path(current), repo, env, known)
        if not (explicit_conda and cur_d["kind"] == "conda" and cfg.get("python_source") != "setting"):
            mine = row(Path(current))   # chosen by hand, from somewhere the search does not look
            if mine:
                groups["conda" if mine["kind"] == "conda" else "paper" if mine["in_paper"] else "other"].append(mine)
    # by name, then conda's own `base` (seldom a paper's environment), then those known only by a path
    groups["conda"].sort(key=lambda r: (r["setting"].startswith(("conda:/", "conda:~")), r["name"] == "base", r["name"].lower()))

    auto_python, auto_why = automatic(repo, env)
    auto = {"python": auto_python, "why": auto_why,
            "label": label(classify(auto_python, repo, env, known)) if auto_python else "No Python found"}
    return {
        "current": current, "setting": cfg.get("python_setting"), "source": cfg.get("python_source"), "auto": auto,
        "groups": [{"id": "paper", "title": "In this paper's folder", "envs": groups["paper"]},
                   {"id": "conda", "title": "Conda environments", "envs": groups["conda"], "note": why},
                   {"id": "other", "title": "Other Pythons on this computer", "envs": groups["other"]}],
        "tools": {"uv": bool(have["uv"]), "conda": (have["conda"] or {}).get("name")},
    }


# ---------------------------------------------------------------------------
# Writing the choice
# ---------------------------------------------------------------------------

KEY_LINE = re.compile(r"""^(\s*python\s*=\s*)("(?:[^"\\]|\\.)*"|'[^']*')(\s*(?:\#.*)?)$""")
ANY_KEY = re.compile(r"""^\s*(?:[A-Za-z0-9_-]+|"[^"]*"|'[^']*')(?:\s*\.\s*(?:[A-Za-z0-9_-]+|"[^"]*"|'[^']*'))*\s*=""")


def _scan(line: str, state: list) -> None:
    """Follow one line of TOML far enough to know whether the next line starts a new
    statement: `state` is [the multi-line string we are inside or None, bracket depth]."""
    i = 0
    while i < len(line):
        if state[0]:
            end = line.find(state[0], i)
            if end < 0:
                return
            state[0], i = None, end + 3
            continue
        ch = line[i]
        if ch == "#":
            return
        if line.startswith(('"""', "'''"), i):
            state[0], i = line[i:i + 3], i + 3
            continue
        if ch in "\"'":
            i += 1
            while i < len(line) and line[i] != ch:
                i += 2 if ch == '"' and line[i] == "\\" else 1
        elif ch in "[{":
            state[1] += 1
        elif ch in "]}":
            state[1] -= 1
        i += 1


def edit_python_key(text: str, value: str | None) -> str:
    """`text` (a scriptorium.toml) with its top-level `python` key set to `value`, or
    taken out when `value` is empty. Only that one line changes: every other byte,
    comments and line endings included, stays as it was. The standard library reads
    TOML but cannot write it, so this is an edit of the text, checked afterwards by
    reading both versions: anything but the one key differing is refused."""
    try:
        before = tomllib.loads(text)
    except tomllib.TOMLDecodeError as e:
        raise SystemExit(f"error: the settings file does not parse ({e}); fix it before changing the Python") from e
    eol = "\r\n" if "\r\n" in text else "\n"
    lines = text.splitlines(keepends=True)
    state: list = [None, 0]
    key_at = None        # the line of the top-level `python` key
    last_end = None      # the last line of the last top-level key's value
    first_table = None   # the first [table] line: top-level keys cannot come after it
    in_value = False
    for i, line in enumerate(lines):
        if state == [None, 0]:
            if line.lstrip().startswith("["):
                first_table = i
                break
            in_value = bool(ANY_KEY.match(line))
            if re.match(r"\s*python\s*=", line):
                key_at = i
        _scan(line.rstrip("\r\n"), state)
        if in_value:
            last_end = i
    quoted = json.dumps(value, ensure_ascii=False) if value else None

    if key_at is not None:
        body = lines[key_at].rstrip("\r\n")
        m = KEY_LINE.match(body)
        if not m:
            raise SystemExit("error: the `python` line of the settings file is not a plain string; change it by hand")
        if quoted:
            lines[key_at] = m.group(1) + quoted + m.group(3) + lines[key_at][len(body):]
        else:
            del lines[key_at]
    elif quoted:
        new = f"python = {quoted}{eol}"
        if last_end is not None:
            at = last_end + 1          # with the other top-level keys, after the last of them
        else:
            # no key above the first table: go before it, and before the comment lines sitting on it
            at = len(lines) if first_table is None else first_table
            while first_table is not None and at > 0 and lines[at - 1].lstrip().startswith("#"):
                at -= 1
            if at < len(lines):
                new += eol
        if at > 0 and not lines[at - 1].endswith(("\n", "\r")):
            lines[at - 1] += eol
        lines.insert(at, new)
    out = "".join(lines)
    want = {k: v for k, v in before.items() if k != "python"}
    if value:
        want["python"] = value
    try:
        after = tomllib.loads(out)
    except tomllib.TOMLDecodeError:
        after = None
    if after != want:
        raise SystemExit("error: could not change `python` in the settings file without touching something else; "
                         "change it by hand")
    return out


def set_python(repo: Path, value: str | None, env: dict | None = None) -> str | None:
    """Write the choice of interpreter into the paper's settings file, making the file
    if there is none; an empty choice takes the key out, which is the automatic choice
    again. An interpreter given by its path is written in the form that travels
    (`uv`, `conda:NAME`, a path from the paper's folder). Returns what was written."""
    from . import config
    value = (value or "").strip() or None
    if value and value != "uv" and not value.startswith("conda:"):
        p = Path(value).expanduser()
        if p.is_absolute() or (repo / p).exists():
            value = setting_for(repo, p if p.is_absolute() else repo / p, env)
    path = config.config_path(repo)
    if not path.exists():
        if value:
            path.write_bytes(f"# Scriptorium's settings for this paper.\npython = {json.dumps(value, ensure_ascii=False)}\n"
                             .encode())
        return value
    text = path.read_bytes().decode("utf-8")
    new = edit_python_key(text, value)
    if new != text:
        path.write_bytes(new.encode("utf-8"))
    return value


# ---------------------------------------------------------------------------
# The command line
# ---------------------------------------------------------------------------

def _print(d: dict) -> None:
    print(d["label"])
    if d["python"]:
        print(f"  interpreter  {d['python']}")
    how = f"set in the settings file (python = {json.dumps(d['setting'])})" if d["source"] == "setting" \
        else f"chosen automatically: {d['why']}"
    print(f"  choice       {how}")
    if not d["cells"]:
        print("  needs        nothing yet: this paper has no Python cells")
    for group, what in (("render", "to render"), ("figures", "to run figure cells")):
        for n in d["needs"][group]:
            mark = "ok  " if n.get("have") else "LACK" if n.get("have") is False else "?   "
            print(f"  {mark}  {n['package']:<16} {what} ({n['why']})")
    for note in d["notes"]:
        print(f"  note         {note}")
    if d["problem"]:
        print(f"\n{d['problem']}")
        if d["fix"] and d["fix"].get("command"):
            print(f"  {d['fix']['command']}")
        if d["fix"] and d["fix"].get("note"):
            print(f"  ({d['fix']['note']})")


def main(argv: list[str] | None = None, prog: str | None = None) -> int:
    from . import config
    ap = argparse.ArgumentParser(prog=prog, description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--json", action="store_true", help="print JSON")
    sub = ap.add_subparsers(dest="cmd")
    sub.add_parser("list", help="the environments to choose from")
    use = sub.add_parser("use", help="choose the paper's Python")
    use.add_argument("value", help='uv, conda:NAME, a path, or "" for the automatic choice')
    a = ap.parse_args(argv)
    # as doctor and the app read them: a journal this computer lacks says nothing about the Python
    cfg = config.load(strict=False)
    if a.cmd == "use":
        wrote = set_python(Path(cfg["repo"]), a.value)
        print(f"python = {json.dumps(wrote)}" if wrote else "python: chosen automatically")
        cfg = config.load(strict=False)
    if a.cmd == "list":
        found = environments(cfg)
        if a.json:
            print(json.dumps(found, indent=1))
            return 0
        print(f"automatic: {found['auto']['label']} ({found['auto']['why']})")
        for group in found["groups"]:
            if group["envs"]:
                print(f"\n{group['title']}")
            for e in group["envs"]:
                mark = "*" if e["current"] else " "
                print(f" {mark} {e['label']:<34} python = {json.dumps(e['setting'])}")
        return 0
    d = describe(cfg, check=True)
    if a.json:
        print(json.dumps(d, indent=1))
    else:
        _print(d)
    return 0 if d["ok"] else 1

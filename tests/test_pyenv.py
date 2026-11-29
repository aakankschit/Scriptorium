"""The paper's Python: the forms of the `python` setting, the automatic choice, what an
environment is said to be and to lack, the list to choose from, and writing the choice
into scriptorium.toml.

Nothing here touches a real environment or the network. Each test gets a computer with
nothing on it (`world`): an empty home, no conda, and a PATH that starts with a folder
holding one python3. The environments are stand-ins made in the test's own folder
(tests/standins.py): real venvs without pip, with empty packages put in by hand."""

from __future__ import annotations

import json
import os
import re
import shlex
import subprocess
import sys
import tomllib
from pathlib import Path
from types import SimpleNamespace

import pytest

import standins
from scriptorium import config, pyenv
from scriptorium._fs import link_dir

ENV_PYTHON = standins.ENV_PYTHON
SYSTEM_PYTHON = "python3.exe" if os.name == "nt" else "python3"
PATH_TAIL = [] if os.name == "nt" else ["/usr/bin", "/bin"]
join_command = subprocess.list2cmdline if os.name == "nt" else shlex.join
JUPYTER = ["ipykernel", "nbclient", "nbformat", "pyyaml"]
CELL = "```{python}\n#| label: fig-line\nimport matplotlib.pyplot as plt\nfig, ax = plt.subplots()\nax.plot([1, 2, 3], [2, 4, 8])\n```\n"


@pytest.fixture
def world(tmp_path, monkeypatch) -> SimpleNamespace:
    home, tools = tmp_path / "home", tmp_path / "bin"
    home.mkdir()
    tools.mkdir()
    standins.make_system_python(tools / SYSTEM_PYTHON)
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))
    monkeypatch.setenv("PATH", os.pathsep.join([str(tools), *PATH_TAIL]))
    monkeypatch.setenv("SCRIPTORIUM_CONDA", str(tmp_path / "no-conda"))
    for var in ("CONDA_EXE", "MAMBA_EXE", "CONDA_ENVS_PATH", "CONDA_ENVS_DIRS", "MAMBA_ROOT_PREFIX", "CONDA_ROOT",
                "VIRTUAL_ENV", "CONDA_PREFIX", "APPDATA", "JUPYTER_DATA_DIR"):
        monkeypatch.delenv(var, raising=False)

    def tool(name: str) -> Path:
        """Put a program called `name` on PATH (one that does nothing)."""
        exe = tools / (f"{name}.cmd" if os.name == "nt" else name)
        if os.name == "nt":
            exe.write_text("@exit /b 0\n")
        else:
            exe.write_text("#!/bin/sh\n")
            exe.chmod(0o755)
        return exe

    def conda(envs: dict, name: str = "conda") -> Path:
        """Install the stand-in conda, with these environments, and make it the one found."""
        exe = standins.make_conda(tmp_path / "miniforge", envs)
        if name != "conda":
            exe = exe.rename(exe.with_name(name + exe.suffix))
        monkeypatch.setenv("SCRIPTORIUM_CONDA", str(exe))
        return exe

    return SimpleNamespace(home=home, bin=tools, tmp=tmp_path, tool=tool, conda=conda)


@pytest.fixture
def paper(world) -> Path:
    """A paper with one figure cell and no environment yet."""
    repo = world.tmp / "paper"
    (repo / "sections").mkdir(parents=True)
    (repo / "_quarto.yml").write_text("project:\n  type: default\n")
    (repo / "manuscript.qmd").write_text("---\ntitle: T\n---\n\n{{< include sections/_results.qmd >}}\n")
    (repo / "sections" / "_results.qmd").write_text("# Results\n\n" + CELL)
    return repo


def described(repo: Path, check: bool = True, **kwargs) -> dict:
    return pyenv.describe(config.load(repo), check=check, **kwargs)


# ---------------------------------------------------------------------------
# The setting's forms
# ---------------------------------------------------------------------------

def test_a_path_is_taken_from_the_paper_from_home_or_as_it_is(world, paper):
    assert pyenv.resolve(paper, ".venv/bin/python")["python"] == str(paper / ".venv/bin/python")
    assert pyenv.resolve(paper, "~/envs/p/bin/python")["python"] == str(world.home / "envs/p/bin/python")
    external = world.tmp / "external" / ENV_PYTHON
    assert pyenv.resolve(paper, external.as_posix()) == {
        "python": str(external), "setting": external.as_posix(), "source": "setting", "why": "set in this paper's settings"}


def test_a_command_is_looked_up_on_the_path(world, paper):
    assert pyenv.resolve(paper, "python3")["python"] == str(world.bin / SYSTEM_PYTHON)
    # one that is nowhere stays as written, so that running it fails by name
    assert pyenv.resolve(paper, "python3.99")["python"] == "python3.99"


def test_uv_means_the_papers_own_venv_made_or_not(world, paper):
    assert pyenv.resolve(paper, "uv")["python"] == str(paper / ".venv" / ENV_PYTHON)
    standins.make_venv(paper / ".venv", uv=True)
    assert pyenv.resolve(paper, "uv")["python"] == str(paper / ".venv" / ENV_PYTHON)


def test_conda_is_named_or_given_by_its_folder(world, paper):
    world.conda({"paper-env": [], "other": []})
    root = world.tmp / "miniforge"
    assert pyenv.resolve(paper, "conda:paper-env")["python"] == str(root / "envs/paper-env" / ENV_PYTHON)
    assert pyenv.resolve(paper, f"conda:{root}/envs/other")["python"] == str(root / "envs/other" / ENV_PYTHON)
    # one this computer does not have still gets a path (where conda would put it), which does not run
    missing = pyenv.resolve(paper, "conda:not-here")["python"]
    assert missing == str(root / "envs/not-here" / ENV_PYTHON) and not pyenv.runs(missing)
    # a folder of the paper's own, marked as a folder by ./
    assert pyenv.resolve(paper, "conda:./env")["python"] == str(paper / "env" / ENV_PYTHON)


def test_load_gives_the_interpreter_and_keeps_how_it_was_written(world, paper):
    (paper / "scriptorium.toml").write_text('python = "uv"\n')
    cfg = config.load(paper)
    assert cfg["python"] == str(paper.resolve() / ".venv" / ENV_PYTHON)
    assert (cfg["python_setting"], cfg["python_source"]) == ("uv", "setting")
    (paper / "scriptorium.toml").write_text('root = "manuscript.qmd"\n')
    cfg = config.load(paper)
    assert (cfg["python"], cfg["python_setting"], cfg["python_source"]) == (str(world.bin / SYSTEM_PYTHON), None, "auto")


# ---------------------------------------------------------------------------
# The automatic choice
# ---------------------------------------------------------------------------

def test_with_nothing_in_the_paper_it_is_the_first_python3_on_path(world, paper):
    assert pyenv.automatic(paper) == (str(world.bin / SYSTEM_PYTHON), "the first python3 on your PATH")


def test_an_environment_in_the_papers_folder_comes_first(world, paper):
    standins.make_venv(paper / "venv")
    assert pyenv.automatic(paper) == (str(paper / "venv" / ENV_PYTHON), "the environment in this paper's venv folder")
    standins.make_venv(paper / ".venv", uv=True)
    assert pyenv.automatic(paper)[0] == str(paper / ".venv" / ENV_PYTHON)


def test_a_uv_project_gets_its_venv_even_before_it_is_made(world, paper):
    (paper / "pyproject.toml").write_text('[project]\nname = "p"\nversion = "0"\n\n[tool.uv]\npackage = false\n')
    python, why = pyenv.automatic(paper)
    assert python == str(paper / ".venv" / ENV_PYTHON) and "pyproject.toml" in why
    # a pyproject.toml that is not uv's (no lock, no [tool.uv]) decides nothing
    (paper / "pyproject.toml").write_text('[project]\nname = "p"\nversion = "0"\n')
    assert pyenv.automatic(paper)[0] == str(world.bin / SYSTEM_PYTHON)


def test_environment_yml_names_the_conda_environment_if_it_is_here(world, paper):
    world.conda({"paper-env": []})
    (paper / "environment.yml").write_text("name: paper-env\ndependencies:\n  - python=3.11\n")
    assert pyenv.automatic(paper) == (str(world.tmp / "miniforge/envs/paper-env" / ENV_PYTHON),
                                      "the conda environment this paper's environment.yml names")
    (paper / "environment.yml").write_text("name: somewhere-else\n")
    assert pyenv.automatic(paper)[0] == str(world.bin / SYSTEM_PYTHON)
    assert "somewhere-else, which is not on this computer" in described(paper, check=False)["notes"][0]


def test_no_python_anywhere_is_said_plainly(world, paper, monkeypatch):
    monkeypatch.setenv("PATH", str(world.tmp / "empty"))
    assert pyenv.automatic(paper) == (None, "no Python was found")
    d = described(paper)
    assert (d["python"], d["label"], d["ok"]) == (None, "No Python found", False)
    assert d["problem"] == "No Python was found on this computer."


# ---------------------------------------------------------------------------
# What an environment is
# ---------------------------------------------------------------------------

def test_a_uv_environment_in_a_uv_project(world, paper):
    (paper / "pyproject.toml").write_text('[project]\nname = "p"\nversion = "0"\ndependencies = []\n\n[tool.uv]\npackage = false\n')
    standins.make_venv(paper / ".venv", uv=True)
    d = described(paper, check=False)
    assert (d["kind"], d["name"], d["in_paper"], d["project"], d["exists"]) == ("uv", ".venv", True, True, True)
    assert re.fullmatch(r"Python 3\.\d+ · \.venv \(uv\)", d["label"])
    assert (d["source"], d["why"]) == ("auto", "the environment in this paper's .venv folder")
    assert d["activate"] == {"path": str(paper.resolve() / ".venv" / Path(ENV_PYTHON).parent), "vars": {"VIRTUAL_ENV": str(paper.resolve() / ".venv")}}
    assert (d["checked"], d["ok"]) == (False, None)   # nothing was run


def test_a_plain_venv_elsewhere_goes_by_its_folders_name(world, paper):
    standins.make_venv(world.home / "envs" / "paper-two")
    (paper / "scriptorium.toml").write_text(f'python = "~/envs/paper-two/{ENV_PYTHON}"\n')
    d = described(paper, check=False)
    assert (d["kind"], d["name"], d["in_paper"], d["project"], d["source"]) == ("venv", "paper-two", False, False, "setting")
    assert re.fullmatch(r"Python 3\.\d+ · paper-two", d["label"])
    # one called .venv in another project is told apart by that project's name
    standins.make_venv(world.home / "other-paper" / ".venv")
    assert pyenv.classify(world.home / "other-paper/.venv" / ENV_PYTHON, paper)["name"] == "other-paper/.venv"


def test_a_conda_environment_goes_by_condas_name_for_it(world, paper):
    world.conda({"paper-env": []})
    (paper / "scriptorium.toml").write_text('python = "conda:paper-env"\n')
    d = described(paper, check=False)
    assert (d["kind"], d["name"], d["label"], d["version"]) == ("conda", "paper-env", "Python 3.11 · conda paper-env", "3.11.9")
    assert d["activate"]["vars"] == {"CONDA_PREFIX": str(world.tmp / "miniforge/envs/paper-env"), "CONDA_DEFAULT_ENV": "paper-env"}
    # run, it says what it really is (the stand-in is a venv of this interpreter underneath)
    assert described(paper)["version"] == "%d.%d.%d" % sys.version_info[:3]


def test_a_python_in_no_environment_is_the_systems(world, paper):
    d = described(paper, check=False)
    assert (d["kind"], d["prefix"], d["activate"], d["in_paper"]) == ("system", None, None, False)
    assert d["python"] == str(world.bin / SYSTEM_PYTHON)


def test_activating_puts_the_environment_first_on_path(world, paper):
    python = standins.make_venv(paper / ".venv")
    first, second = str(world.bin), str(world.tmp / "other-bin")
    env = pyenv.activate({"PATH": os.pathsep.join([first, second]), "KEEP": "1"}, str(python))
    assert env == {"PATH": os.pathsep.join([str(python.parent), first, second]),
                   "KEEP": "1", "VIRTUAL_ENV": str(paper / ".venv")}
    assert pyenv.activate({"PATH": first}, str(world.bin / SYSTEM_PYTHON)) == {"PATH": first}


# ---------------------------------------------------------------------------
# What the paper needs, and what is missing
# ---------------------------------------------------------------------------

def test_a_paper_with_no_python_cells_needs_nothing(world, paper):
    (paper / "sections" / "_results.qmd").write_text("# Results\n\nProse only.\n\n```python\nprint('shown, not run')\n```\n")
    d = described(paper)
    assert (d["cells"], d["needs"], d["ok"], d["problem"], d["fix"]) == (False, {"render": [], "figures": []}, True, None, None)


def test_cells_need_jupyter_and_what_the_papers_code_imports(world, paper):
    (paper / "code").mkdir()
    (paper / "code" / "figlib.py").write_text("import os\nimport numpy as np\nimport pandas as pd\nimport matplotlib.pyplot as plt\n")
    (paper / "code" / "helpers.py").write_text("X = 1\n")
    (paper / "sections" / "_results.qmd").write_text(
        "# Results\n\n```{python}\n#| include: false\nimport sys\nsys.path.insert(0, 'code')\nfrom figlib import *\nimport helpers\n```\n\n"
        "```{python}\n#| label: fig-a\nimport seaborn as sns\nfrom PIL import Image\n"
        "try:\n    import cmocean\nexcept ImportError:\n    cmocean = None\n```\n")
    asked = pyenv.needs(config.load(paper))
    assert asked["cells"] is True
    assert [n["package"] for n in asked["render"]] == JUPYTER
    assert {n["package"]: n["why"] for n in asked["figures"]} == {
        "matplotlib": "figure cells", "numpy": "code/figlib.py", "pandas": "code/figlib.py",
        "seaborn": "sections/_results.qmd", "pillow": "sections/_results.qmd"}


def test_the_cell_cache_is_needed_only_when_the_project_caches(world, paper):
    assert "jupyter-cache" not in [n["package"] for n in pyenv.needs(config.load(paper))["render"]]
    (paper / "_quarto.yml").write_text("project:\n  type: default\nexecute:\n  cache: true\n")
    last = pyenv.needs(config.load(paper))["render"][-1]
    assert (last["module"], last["package"]) == ("jupyter_cache", "jupyter-cache")


def test_another_engine_needs_no_jupyter(world, paper):
    (paper / "manuscript.qmd").write_text("---\ntitle: T\nengine: markdown\n---\n\n{{< include sections/_results.qmd >}}\n")
    asked = pyenv.needs(config.load(paper))
    assert (asked["cells"], asked["render"]) == (True, [])
    assert [n["package"] for n in asked["figures"]] == ["matplotlib"]   # running a cell alone still draws with it
    # doctor asks whether the paper is ready for Jupyter's cells, whatever it has now
    assert [n["package"] for n in pyenv.needs(config.load(paper), assume_cells=True)["render"]] == JUPYTER
    (paper / "manuscript.qmd").write_text("---\ntitle: T\n---\n\n{{< include sections/_results.qmd >}}\n")
    (paper / "_quarto.yml").write_text("project:\n  type: default\nengine: knitr\n")
    assert pyenv.needs(config.load(paper))["render"] == []


def test_an_environment_with_everything_is_ok(world, paper):
    standins.make_venv(paper / ".venv", uv=True, packages=[*JUPYTER, "matplotlib"])
    d = described(paper)
    assert (d["checked"], d["ok"], d["problem"], d["trouble"], d["fix"]) == (True, True, None, None, None)
    assert d["missing"] == {"render": [], "figures": []}
    assert all(n["have"] for n in d["needs"]["render"] + d["needs"]["figures"])
    assert d["version"] == "%d.%d.%d" % sys.version_info[:3]


def test_what_is_missing_is_said_in_a_sentence(world, paper):
    standins.make_venv(paper / ".venv", uv=True, packages=["ipykernel", "nbformat", "pyyaml"])
    d = described(paper)
    assert d["missing"] == {"render": ["nbclient"], "figures": ["matplotlib"]}
    assert (d["ok"], d["trouble"]) == (False, "lacks 2 packages")
    assert d["problem"] == ("This environment lacks nbclient, which Quarto needs to run the paper's Python cells, "
                            "and matplotlib, which the paper's figure code imports.")


def fix_of(repo: Path) -> tuple[str | None, str | None]:
    fix = described(repo)["fix"]
    return fix["command"], fix["note"]


def test_the_fix_for_a_uv_project_adds_to_it_or_syncs_it(world, paper):
    world.tool("uv")
    (paper / "pyproject.toml").write_text('[project]\nname = "p"\nversion = "0"\ndependencies = ["numpy>=1.26"]\n\n[tool.uv]\npackage = false\n')
    standins.make_venv(paper / ".venv", uv=True, packages=JUPYTER)
    assert fix_of(paper) == ("uv add matplotlib", "Adds them to pyproject.toml and installs them.")
    # pyproject.toml already asks for it: the environment only has to catch up
    (paper / "pyproject.toml").write_text('[project]\nname = "p"\nversion = "0"\ndependencies = ["Matplotlib>=3.8"]\n\n[tool.uv]\npackage = false\n')
    assert fix_of(paper)[0] == "uv sync"


def test_only_what_uv_sync_installs_counts_as_already_asked_for(world, paper):
    """`uv sync` installs the project's dependencies and its default groups (dev, unless
    tool.uv.default-groups names others): a package only another group asks for would never come."""
    world.tool("uv")
    standins.make_venv(paper / ".venv", uv=True, packages=JUPYTER)
    project = '[project]\nname = "p"\nversion = "0"\ndependencies = []\n\n'
    uv = '\n[tool.uv]\npackage = false\n'
    (paper / "pyproject.toml").write_text(project + '[dependency-groups]\nfigures = ["matplotlib"]\n' + uv)
    assert fix_of(paper)[0] == "uv add matplotlib"
    (paper / "pyproject.toml").write_text(project + '[dependency-groups]\ndev = ["matplotlib>=3.8"]\n' + uv)
    assert fix_of(paper)[0] == "uv sync"
    (paper / "pyproject.toml").write_text(project + '[dependency-groups]\nfigures = ["matplotlib"]\n' + uv
                                          + 'default-groups = ["figures"]\n')
    assert fix_of(paper)[0] == "uv sync"
    # a default group that takes in another brings that one's packages too
    (paper / "pyproject.toml").write_text(project + '[dependency-groups]\nfigures = ["matplotlib"]\n'
                                          'dev = [{include-group = "figures"}]\n' + uv)
    assert fix_of(paper)[0] == "uv sync"


def test_the_fix_for_a_bare_uv_venv_and_for_a_pip_venv(world, paper):
    world.tool("uv")
    standins.make_venv(paper / ".venv", uv=True, packages=["matplotlib"])
    assert fix_of(paper)[0] == f"uv pip install --python .venv/{ENV_PYTHON} ipykernel nbclient nbformat pyyaml"
    standins.make_venv(world.home / "envs" / "plain", packages=JUPYTER)
    (paper / "scriptorium.toml").write_text(f'python = "~/envs/plain/{ENV_PYTHON}"\n')
    # in full: a shell would not expand a quoted ~
    assert fix_of(paper)[0] == join_command([str(world.home / "envs/plain" / ENV_PYTHON), "-m", "pip", "install", "matplotlib"])


@pytest.mark.parametrize("tool", ["conda", "mamba", "micromamba"])
def test_the_fix_for_a_conda_environment_uses_the_tool_that_is_installed(world, paper, tool):
    world.conda({"paper-env": JUPYTER}, name=tool)
    (paper / "scriptorium.toml").write_text('python = "conda:paper-env"\n')
    assert fix_of(paper)[0] == f"{tool} install -n paper-env -c conda-forge matplotlib"


def test_an_environment_of_another_conda_install_is_given_by_its_folder(world, paper):
    """`conda install -n NAME` looks in the envs/ of the conda that runs it: for an environment of
    another install (an old Anaconda beside the Miniforge found) it would find that conda's own
    environment of the name, or none."""
    conda = world.conda({"paper-env": JUPYTER})
    standins.make_conda(world.tmp / "anaconda3", {"paper-env": JUPYTER})
    old = world.tmp / "anaconda3" / "envs" / "paper-env"
    (paper / "scriptorium.toml").write_text(f'python = "conda:{old.as_posix()}"\n')
    fix = described(paper)["fix"]
    assert fix["command"] == join_command(["conda", "install", "-p", str(old), "-c", "conda-forge", "matplotlib"])
    assert fix["run"] == [[str(conda), "install", "-y", "-p", str(old), "-c", "conda-forge", "matplotlib"]]
    # one of the conda that was found goes by its name
    (paper / "scriptorium.toml").write_text('python = "conda:paper-env"\n')
    assert fix_of(paper)[0] == "conda install -n paper-env -c conda-forge matplotlib"


def test_the_systems_python_is_not_installed_into(world, paper):
    command, note = fix_of(paper)
    assert command == f"python3 -m venv .venv && {Path('.venv') / ENV_PYTHON} -m pip install ipykernel nbclient nbformat pyyaml matplotlib"
    assert note == "Makes an environment for this paper in .venv. Scriptorium then uses it without being told."
    world.tool("uv")
    assert fix_of(paper)[0] == f"uv venv && uv pip install --python .venv/{ENV_PYTHON} ipykernel nbclient nbformat pyyaml matplotlib"
    # pinned to the system's Python while the paper has an environment: that one is the answer
    standins.make_venv(paper / ".venv", uv=True)
    (paper / "scriptorium.toml").write_text(f'python = "{(world.bin / SYSTEM_PYTHON).as_posix()}"\n')
    assert fix_of(paper) == (None, "This paper has an environment of its own in .venv. Choose it here.")
    assert described(paper)["fix"]["run"] is None


def test_the_venv_made_in_place_of_the_systems_python_gets_all_the_paper_needs(world, paper):
    """A system Python that has matplotlib and pyyaml lacks only Jupyter's parts, but the .venv
    made instead starts empty: it gets everything, or a second fix would be needed."""
    has_some = standins.make_venv(world.tmp / "hidden", packages=["matplotlib", "pyyaml"])
    system_python = world.bin / SYSTEM_PYTHON
    if os.name == "nt":
        standins.make_system_python(system_python, standins.site_packages(world.tmp / "hidden"))
    else:
        system_python.unlink()
        system_python.write_text(f'#!/bin/sh\nexec {shlex.quote(str(has_some))} "$@"\n', newline="\n")
        system_python.chmod(0o755)
    d = described(paper)
    assert (d["kind"], d["missing"]) == ("system", {"render": ["ipykernel", "nbclient", "nbformat"], "figures": []})
    assert d["fix"]["command"] == ("python3 -m venv .venv && "
                                   f"{Path('.venv') / ENV_PYTHON} -m pip install ipykernel nbclient nbformat pyyaml matplotlib")
    world.tool("uv")
    assert fix_of(paper)[0] == f"uv venv && uv pip install --python .venv/{ENV_PYTHON} ipykernel nbclient nbformat pyyaml matplotlib"


def test_a_fix_is_also_given_as_the_app_runs_it(world, paper):
    """Each program by its full path, no shell, and conda told not to stop and ask."""
    conda = world.conda({"paper-env": JUPYTER})
    (paper / "scriptorium.toml").write_text('python = "conda:paper-env"\n')
    fix = described(paper)["fix"]
    assert fix["command"] == "conda install -n paper-env -c conda-forge matplotlib"
    assert fix["run"] == [[str(conda), "install", "-y", "-n", "paper-env", "-c", "conda-forge", "matplotlib"]]
    assert fix["run_command"] == join_command(fix["run"][0])

    # a uv environment with no uv on PATH: the command can be copied, and cannot be run from the app
    standins.make_venv(paper / ".venv", uv=True, packages=JUPYTER)
    (paper / "scriptorium.toml").write_text('python = "uv"\n')
    fix = described(paper)["fix"]
    assert (fix["command"], fix["run"], fix["run_command"]) == (f"uv pip install --python .venv/{ENV_PYTHON} matplotlib", None, None)
    uv = world.tool("uv")
    assert described(paper)["fix"]["run"] == [
        [str(uv), "pip", "install", "--python", str(paper.resolve() / ".venv" / ENV_PYTHON), "matplotlib"]]

    # making an environment is two steps, run one after the other; the second names the new .venv,
    # so that an environment active in the Terminal it is pasted into is not the one installed into
    (paper / ".venv").rename(paper / "put-away")
    (paper / "scriptorium.toml").write_text("")
    fix = described(paper)["fix"]
    assert fix["command"] == f"uv venv && uv pip install --python .venv/{ENV_PYTHON} ipykernel nbclient nbformat pyyaml matplotlib"
    assert fix["run"] == [[str(uv), "venv"], [str(uv), "pip", "install", "--python", str(paper.resolve() / ".venv" / ENV_PYTHON),
                                              *JUPYTER, "matplotlib"]]
    assert fix["run_command"] == " && ".join(join_command(step) for step in fix["run"])


def test_a_kernel_registered_for_the_account_is_warned_of(world, paper, monkeypatch):
    jupyter = world.tmp / "jupyter"
    old = str(world.tmp / "old-project" / ENV_PYTHON)
    (jupyter / "kernels" / "old-project").mkdir(parents=True)
    (jupyter / "kernels" / "old-project" / "kernel.json").write_text(json.dumps({
        "argv": [old, "-m", "ipykernel_launcher", "-f", "{connection_file}"],
        "display_name": "Old project", "language": "python"}))
    (jupyter / "kernels" / "ir").mkdir()
    (jupyter / "kernels" / "ir" / "kernel.json").write_text(json.dumps({"argv": ["/usr/bin/R"], "language": "R"}))
    monkeypatch.setenv("JUPYTER_DATA_DIR", str(jupyter))
    world.conda({"paper-env": [*JUPYTER, "matplotlib"]})
    (paper / "scriptorium.toml").write_text('python = "conda:paper-env"\n')
    (note,) = described(paper)["notes"]
    assert note.startswith(f"A Jupyter kernel registered for your account (old-project, which runs {old})")
    assert note.endswith("`jupyter kernelspec remove old-project` takes it away.")
    # a venv with a kernel of its own is the one Quarto prefers, so nothing is said
    python = standins.make_venv(paper / ".venv", uv=True, packages=[*JUPYTER, "matplotlib"])
    (python.parent.parent / "share" / "jupyter" / "kernels" / "python3").mkdir(parents=True)
    (paper / "scriptorium.toml").write_text('python = "uv"\n')
    assert described(paper)["notes"] == []
    # and a paper whose cells Jupyter does not run has no kernel to mistake
    (paper / "scriptorium.toml").write_text('python = "conda:paper-env"\n')
    (paper / "manuscript.qmd").write_text("---\ntitle: T\nengine: markdown\n---\n\n{{< include sections/_results.qmd >}}\n")
    assert described(paper)["notes"] == []


def test_an_environment_that_is_not_made_yet(world, paper):
    world.tool("uv")
    (paper / "scriptorium.toml").write_text('python = "uv"\n')
    d = described(paper, check=False)   # known without running anything
    assert (d["exists"], d["ok"], d["kind"], d["label"], d["trouble"]) == (False, False, "uv", "Python · .venv (uv)", "not made yet")
    assert d["problem"] == "This paper's environment (.venv) has not been made yet."
    assert d["fix"]["command"] == f"uv venv && uv pip install --python .venv/{ENV_PYTHON} ipykernel nbclient nbformat pyyaml matplotlib"
    (paper / "pyproject.toml").write_text('[project]\nname = "p"\nversion = "0"\n\n[tool.uv]\npackage = false\n')
    assert described(paper, check=False)["fix"]["command"] == "uv sync"


def test_a_conda_environment_that_is_not_on_this_computer(world, paper):
    world.conda({})
    (paper / "scriptorium.toml").write_text('python = "conda:paper-env"\n')
    d = described(paper, check=False)
    assert (d["exists"], d["kind"], d["name"], d["trouble"]) == (False, "conda", "paper-env", "not found")
    assert d["problem"] == "There is no conda environment called paper-env on this computer."
    assert d["fix"]["command"] == "conda create -n paper-env -c conda-forge python ipykernel nbclient nbformat pyyaml matplotlib"
    (paper / "environment.yml").write_text("name: paper-env\n")
    assert described(paper, check=False)["fix"]["command"] == "conda env create -f environment.yml"


@pytest.mark.parametrize("tool", ["conda", "mamba", "micromamba"])
def test_micromamba_is_told_not_to_ask_when_it_makes_the_environment_yml(world, paper, tool):
    """micromamba asks before it makes an environment, and run by the app there is nobody to answer."""
    exe = world.conda({}, name=tool)
    (paper / "scriptorium.toml").write_text('python = "conda:paper-env"\n')
    (paper / "environment.yml").write_text("name: paper-env\n")
    fix = described(paper, check=False)["fix"]
    assert fix["command"] == f"{tool} env create -f environment.yml"
    assert fix["run"] == [[str(exe), "env", "create", *(["-y"] if tool == "micromamba" else []), "-f", "environment.yml"]]


def test_a_conda_environment_given_by_its_folder_is_made_in_that_folder(world, paper):
    """`conda create -n` would make it among conda's own environments, where the setting
    would still not find it (and `.conda` is no name)."""
    conda = world.conda({})
    everything = [*JUPYTER, "matplotlib"]
    for setting, where, shown in (("conda:./.conda", paper.resolve() / ".conda", ".conda"),
                                  ("conda:~/nowhere/paper-env", world.home / "nowhere/paper-env",
                                   str(world.home / "nowhere/paper-env"))):
        (paper / "scriptorium.toml").write_text(f'python = "{setting}"\n')
        d = described(paper, check=False)
        assert (d["kind"], d["trouble"], d["problem"]) == ("conda", "not found", f"There is no conda environment in {shown}.")
        assert d["fix"]["command"] == join_command(["conda", "create", "-p", shown, "-c", "conda-forge", "python", *everything])
        assert d["fix"]["run"] == [[str(conda), "create", "-y", "-p", str(where), "-c", "conda-forge", "python", *everything]]
    # a name is still a name: conda makes it where it keeps its own
    (paper / "scriptorium.toml").write_text('python = "conda:paper-env"\n')
    assert described(paper, check=False)["fix"]["run"][0][2:5] == ["-y", "-n", "paper-env"]


def test_a_missing_venv_in_a_folder_called_envs_is_not_taken_for_conda(world, paper):
    world.conda({})
    (paper / "scriptorium.toml").write_text('python = "~/envs/paper-venv/bin/python"\n')
    d = described(paper, check=False)
    assert (d["kind"], d["trouble"], d["problem"]) == ("system", "not found", "~/envs/paper-venv/bin/python does not exist.")
    assert d["fix"] == {"command": None, "run": None, "run_command": None, "note": "Choose another environment here."}


def test_a_venv_whose_python_has_gone(world, paper):
    python = standins.make_venv(paper / ".venv")
    python.unlink()
    if os.name != "nt":
        python.symlink_to(world.tmp / "a-python-that-was-upgraded-away")
    d = described(paper, check=False)
    assert (d["exists"], d["kind"], d["trouble"]) == (False, "venv", "broken")
    assert d["problem"] == "The environment in .venv is broken: the Python it was made from is no longer installed."
    assert d["fix"]["command"] == "python3 -m venv --clear .venv"


def test_a_path_that_leads_nowhere(world, paper):
    missing = world.tmp / "gone" / ENV_PYTHON
    (paper / "scriptorium.toml").write_text(f'python = "{missing.as_posix()}"\n')
    d = described(paper, check=False)
    assert (d["problem"], d["trouble"], d["fix"]) == (f"{missing} does not exist.", "not found", {
        "command": None, "run": None, "run_command": None, "note": "Choose another environment here."})


# ---------------------------------------------------------------------------
# The environments to choose from
# ---------------------------------------------------------------------------

def rows(found: dict, group: str) -> list[dict]:
    return next(g for g in found["groups"] if g["id"] == group)["envs"]


def test_the_list_groups_the_papers_condas_and_the_rest(world, paper):
    conda = world.conda({"paper-env": [], "Zeta": []})
    standins.make_venv(paper / ".venv", uv=True)
    standins.make_venv(paper / "venv")
    found = pyenv.environments(config.load(paper))
    assert [(r["name"], r["kind"], r["setting"], r["current"]) for r in rows(found, "paper")] == [
        (".venv", "uv", "uv", True), ("venv", "venv", f"venv/{ENV_PYTHON}", False)]
    assert [(r["name"], r["setting"], r["label"]) for r in rows(found, "conda")] == [
        ("paper-env", "conda:paper-env", "Python 3.11 · conda paper-env"), ("Zeta", "conda:Zeta", "Python 3.11 · conda Zeta")]
    first = rows(found, "other")[0]
    assert (first["python"], first["kind"], first["setting"]) == (str(world.bin / SYSTEM_PYTHON), "system", str(world.bin / SYSTEM_PYTHON))
    assert found["auto"]["python"] == str(paper.resolve() / ".venv" / ENV_PYTHON)
    assert (found["setting"], found["source"]) == (None, "auto")
    assert found["tools"] == {"uv": False, "conda": "conda"}
    # the stand-in conda was asked for its list and for nothing else
    assert not (conda.parent / "asked.txt").exists()


def test_a_conda_that_does_not_answer_is_made_up_for_from_the_disk(world, paper):
    conda = world.conda({"paper-env": []})
    (conda.parent / "fail").write_text("")
    found = pyenv.environments(config.load(paper))
    assert [r["setting"] for r in rows(found, "conda")] == ["conda:paper-env"]
    assert next(g for g in found["groups"] if g["id"] == "conda")["note"] == (
        "conda did not answer when asked for its environments, so this list is from conda's own record of them "
        "and from its folders. An environment made a moment ago may be missing.")
    # and an environment found that way is chosen and found again by its name, with conda still silent
    assert pyenv.resolve(paper, "conda:paper-env")["python"] == str(world.tmp / "miniforge/envs/paper-env" / ENV_PYTHON)
    assert next(g for g in pyenv.environments(config.load(paper))["groups"] if g["id"] == "conda")["note"] is not None


def test_without_conda_its_own_record_of_environments_is_read(world, paper):
    standins.make_conda(world.tmp / "forgotten", {"old-env": []})
    (world.home / ".conda").mkdir()
    (world.home / ".conda" / "environments.txt").write_text(
        f"{world.tmp / 'forgotten/envs/old-env'}\n{world.tmp / 'deleted-since'}\n")
    found = pyenv.environments(config.load(paper))
    assert [(r["name"], r["setting"]) for r in rows(found, "conda")] == [("old-env", "conda:old-env")]
    assert found["tools"]["conda"] is None
    assert pyenv.resolve(paper, "conda:old-env")["python"] == str(world.tmp / "forgotten/envs/old-env" / ENV_PYTHON)


def test_an_interpreter_chosen_by_hand_is_listed_too(world, paper):
    standins.make_venv(world.home / "envs" / "elsewhere")
    (paper / "scriptorium.toml").write_text(f'python = "~/envs/elsewhere/{ENV_PYTHON}"\n')
    found = pyenv.environments(config.load(paper))
    mine = [r for r in rows(found, "other") if r["current"]]
    assert [(r["name"], r["setting"]) for r in mine] == [("elsewhere", f"~/envs/elsewhere/{ENV_PYTHON}")]
    assert (found["setting"], found["source"]) == (f"~/envs/elsewhere/{ENV_PYTHON}", "setting")


def test_scriptorium_conda_does_not_leak_a_conda_activated_on_path(world, paper, monkeypatch):
    world.conda({"paper-env": []})
    host_base = world.tmp / "host-conda" / "base"
    standins.make_venv(host_base)
    (host_base / "conda-meta").mkdir()
    (host_base / "condabin").mkdir()
    monkeypatch.setenv("PATH", os.pathsep.join([str(host_base / Path(ENV_PYTHON).parent), str(world.bin), *PATH_TAIL]))

    found = pyenv.environments(config.load(paper))
    assert [r["setting"] for r in rows(found, "conda")] == ["conda:paper-env"]

    # An explicit setting pointing at that environment still lists it as current.
    (paper / "scriptorium.toml").write_text(f'python = "conda:{host_base.as_posix()}"\n')
    explicit = pyenv.environments(config.load(paper))
    mine = [r for r in rows(explicit, "conda") if r["current"]]
    assert len(mine) == 1 and Path(mine[0]["python"]).parent == host_base / Path(ENV_PYTHON).parent


def test_choosing_writes_the_form_that_travels(world, paper):
    world.conda({"paper-env": []})
    standins.make_venv(paper / ".venv", uv=True)
    standins.make_venv(paper / "venv")
    root = world.tmp / "miniforge"
    assert pyenv.setting_for(paper, paper / ".venv" / ENV_PYTHON) == "uv"
    assert pyenv.setting_for(paper, paper / "venv" / ENV_PYTHON) == f"venv/{ENV_PYTHON}"
    assert pyenv.setting_for(paper, root / "envs/paper-env" / ENV_PYTHON) == "conda:paper-env"
    assert pyenv.setting_for(paper, world.home / "envs/x" / ENV_PYTHON) == f"~/envs/x/{ENV_PYTHON}"
    outside = world.tmp / "outside" / ENV_PYTHON
    assert pyenv.setting_for(paper, outside) == str(outside)


def test_the_paper_reached_through_a_link_is_still_the_paper(world, paper):
    """An interpreter given through a link to the paper's folder is written from the paper's
    folder all the same: the setting then travels, and a command does not start with a quoted ~."""
    link = world.home / "linked-paper"
    if link_dir(paper.resolve(), link) == "copy":
        pytest.skip("this filesystem cannot link directories")
    standins.make_venv(paper / ".venv", uv=True)
    standins.make_venv(paper / "venv", packages=JUPYTER)
    assert pyenv.setting_for(paper.resolve(), link / ".venv" / ENV_PYTHON) == "uv"
    assert pyenv.set_python(paper, str(link / "venv" / ENV_PYTHON)) == f"venv/{ENV_PYTHON}"
    (paper / "scriptorium.toml").write_text(f'python = "{link.as_posix()}/venv/{ENV_PYTHON}"\n')
    assert fix_of(paper)[0] == join_command([str(Path("venv") / ENV_PYTHON), "-m", "pip", "install", "matplotlib"])


# ---------------------------------------------------------------------------
# Writing the choice
# ---------------------------------------------------------------------------

EDITS = {
    "the value of an existing key, its comment kept": (
        'root = "manuscript.qmd"\npython = ".venv/bin/python"   # made by uv sync\njournal = "rsc"\n\n[figures]\ndir = "figures"\n',
        "conda:TACTICS",
        'root = "manuscript.qmd"\npython = "conda:TACTICS"   # made by uv sync\njournal = "rsc"\n\n[figures]\ndir = "figures"\n'),
    "a new key goes after the last top-level key": (
        '# Settings.\nroot = "manuscript.qmd"\nreviews_dir = "reviews"\n\n# People.\n[coauthors.WJ]\nname = "Willem Jespers"\n',
        "uv",
        '# Settings.\nroot = "manuscript.qmd"\nreviews_dir = "reviews"\npython = "uv"\n\n# People.\n[coauthors.WJ]\nname = "Willem Jespers"\n'),
    "a file of tables only gets it above them, and above the comment on the first": (
        '# Scriptorium settings.\n\n# Where figures go.\n[figures]\ndir = "figures"\n',
        "uv",
        '# Scriptorium settings.\n\npython = "uv"\n\n# Where figures go.\n[figures]\ndir = "figures"\n'),
    "an empty file": ("", "uv", 'python = "uv"\n'),
    "a file that does not end in a newline": ('root = "m.qmd"', "uv", 'root = "m.qmd"\npython = "uv"\n'),
    "an empty choice takes the line out": (
        'root = "m.qmd"\npython = "uv"  # ours\n\n[figures]\ndir = "f"\n', None, 'root = "m.qmd"\n\n[figures]\ndir = "f"\n'),
    "an empty choice with no key changes nothing": ('root = "m.qmd"\n', None, 'root = "m.qmd"\n'),
    "Windows line endings stay": ('root = "m.qmd"\r\npython = "a"\r\n[t]\r\nx = 1\r\n', "b", 'root = "m.qmd"\r\npython = "b"\r\n[t]\r\nx = 1\r\n'),
    "a literal string is replaced by a plain one": ("python = '.venv/bin/python'\n", "uv", 'python = "uv"\n'),
    "a value that runs over lines is stepped over": (
        'formats = [\n  "pdf",\n  ["nested"],   # not a table\n]\ntext = """\n[also.not.a.table]\n"""\n\n[figures]\ndir = "f"\n',
        "uv",
        'formats = [\n  "pdf",\n  ["nested"],   # not a table\n]\ntext = """\n[also.not.a.table]\n"""\npython = "uv"\n\n[figures]\ndir = "f"\n'),
    "a python key inside a table is another key": (
        'root = "m.qmd"\n\n[tool]\npython = "3.12"\n', "uv", 'root = "m.qmd"\npython = "uv"\n\n[tool]\npython = "3.12"\n'),
    "a path with a quote and a backslash is escaped": ('root = "m.qmd"\n', 'C:\\envs\\"p"', 'root = "m.qmd"\npython = "C:\\\\envs\\\\\\"p\\""\n'),
}


@pytest.mark.parametrize("name", EDITS)
def test_only_the_python_line_changes(name):
    before, value, after = EDITS[name]
    assert pyenv.edit_python_key(before, value) == after
    want = {k: v for k, v in tomllib.loads(before).items() if k != "python"} | ({"python": value} if value else {})
    assert tomllib.loads(after) == want


@pytest.mark.parametrize("text", ['python = ["a", "b"]\n', 'python = """\nx"""\n', '"python" = "a"\n', "root = \n"])
def test_a_file_it_cannot_edit_safely_is_refused(text):
    with pytest.raises(SystemExit) as stop:
        pyenv.edit_python_key(text, "uv")
    assert "by hand" in str(stop.value) or "does not parse" in str(stop.value)


def test_set_python_writes_the_file_and_only_when_there_is_something_to_say(world, paper):
    assert pyenv.set_python(paper, "") is None
    assert not (paper / "scriptorium.toml").exists()
    assert pyenv.set_python(paper, "conda:paper-env") == "conda:paper-env"
    assert (paper / "scriptorium.toml").read_text() == "# Scriptorium's settings for this paper.\npython = \"conda:paper-env\"\n"
    assert config.load(paper)["python_setting"] == "conda:paper-env"
    pyenv.set_python(paper, None)
    assert (paper / "scriptorium.toml").read_text() == "# Scriptorium's settings for this paper.\n"
    assert config.load(paper)["python_source"] == "auto"


def test_set_python_turns_a_path_into_the_form_that_travels(world, paper):
    world.conda({"paper-env": []})
    standins.make_venv(paper / ".venv", uv=True)
    (paper / "scriptorium.toml").write_text('root = "manuscript.qmd"\n')
    assert pyenv.set_python(paper, str(paper / ".venv" / ENV_PYTHON)) == "uv"
    assert (paper / "scriptorium.toml").read_text() == 'root = "manuscript.qmd"\npython = "uv"\n'
    assert pyenv.set_python(paper, str(world.tmp / "miniforge/envs/paper-env" / ENV_PYTHON)) == "conda:paper-env"
    assert pyenv.set_python(paper, "python3.12") == "python3.12"   # a command stays a command


def test_a_paper_on_the_old_settings_file_keeps_it(world, paper):
    (paper / "manuscript-kit.toml").write_text('reviews_dir = "rev"\n')
    pyenv.set_python(paper, "uv")
    assert (paper / "manuscript-kit.toml").read_text() == 'reviews_dir = "rev"\npython = "uv"\n'
    assert not (paper / "scriptorium.toml").exists()


def test_a_settings_file_that_does_not_parse_is_left_alone(world, paper):
    (paper / "scriptorium.toml").write_text("root = \n")
    with pytest.raises(SystemExit):
        pyenv.set_python(paper, "uv")
    assert (paper / "scriptorium.toml").read_text() == "root = \n"


# ---------------------------------------------------------------------------
# The command line
# ---------------------------------------------------------------------------

def test_the_env_command_says_what_is_in_use_and_what_to_run(world, paper, monkeypatch, capsys):
    world.tool("uv")
    standins.make_venv(paper / ".venv", uv=True, packages=JUPYTER)
    monkeypatch.chdir(paper)
    assert pyenv.main([]) == 1
    out = capsys.readouterr().out
    assert re.match(r"Python 3\.\d+ · \.venv \(uv\)\n", out)
    assert "chosen automatically: the environment in this paper's .venv folder" in out
    assert "LACK  matplotlib" in out and "ok    nbclient" in out
    assert f"uv pip install --python .venv/{ENV_PYTHON} matplotlib" in out
    assert pyenv.main(["use", ""]) == 1 and "chosen automatically" in capsys.readouterr().out
    assert pyenv.main(["list"]) == 0
    assert re.search(r'\* Python 3\.\d+ · \.venv \(uv\) +python = "uv"', capsys.readouterr().out)
    assert json.loads((pyenv.main(["--json"]), capsys.readouterr().out)[1])["missing"]["figures"] == ["matplotlib"]


def test_the_env_command_answers_for_a_paper_whose_journal_this_computer_lacks(world, paper, monkeypatch, capsys):
    """A coauthor's computer lacks the author's own journal, which says nothing about the Python."""
    monkeypatch.setenv("SCRIPTORIUM_CONFIG_DIR", str(world.tmp / "settings"))
    (paper / "scriptorium.toml").write_text('journal = "someones-own"\n')
    monkeypatch.chdir(paper)
    assert pyenv.main([]) == 1
    assert "This Python lacks ipykernel" in capsys.readouterr().out
    assert pyenv.main(["use", ""]) == 1 and "chosen automatically" in capsys.readouterr().out
    assert pyenv.main(["list"]) == 0 and "automatic: " in capsys.readouterr().out

"""Figure cells and the paper's Python over `scriptorium serve`, as the desktop app
uses them, and the same from the command line, which must read as it always did.

The paper's environment is a stand-in (tests/standins.py): a real venv with a
matplotlib that draws a PNG without being matplotlib, so a cell really runs, in a
second, with nothing installed and no network."""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

import pytest

import standins
from scriptorium import config, doctor, run_cell, server
from test_server import Client

ENV_PYTHON = standins.ENV_PYTHON
JUPYTER = ["ipykernel", "nbclient", "nbformat", "pyyaml"]
RESULTS = """\
# Results

```{python}
#| include: false
import sys
sys.path.insert(0, "code")
from figlib import *
```

Recovery rises with the window (@fig-line).

```{python}
#| label: fig-line
fig, ax = plt.subplots()
ax.plot([1, 2, 3], [SCALE * x for x in (1, 2, 4)])
```

::: {#fig-broken}
```{python}
raise ValueError("no data for the scatter plot")
```

A figure whose cell fails.
:::

```{python}
print("a cell with no label")
```

![A picture made by hand.](figures/scatter.png){#fig-scatter}
"""


@pytest.fixture
def figpaper(tmp_path, monkeypatch) -> Path:
    """A paper with a setup cell, a figure cell that works and one that fails, in a uv
    environment of its own that has the stand-in matplotlib and nothing of Jupyter."""
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))
    monkeypatch.delenv("APPDATA", raising=False)
    monkeypatch.setenv("SCRIPTORIUM_CONDA", str(tmp_path / "no-conda"))
    for var in ("CONDA_EXE", "MAMBA_EXE", "VIRTUAL_ENV", "CONDA_PREFIX"):
        monkeypatch.delenv(var, raising=False)
    repo = tmp_path / "fig-paper"
    (repo / "sections").mkdir(parents=True)
    (repo / "code").mkdir()
    (repo / "_quarto.yml").write_text("project:\n  type: default\n")
    (repo / "scriptorium.toml").write_text('root = "manuscript.qmd"\n')
    (repo / "manuscript.qmd").write_text("---\ntitle: T\n---\n\n{{< include sections/_results.qmd >}}\n")
    (repo / "sections" / "_results.qmd").write_text(RESULTS)
    (repo / "code" / "figlib.py").write_text("import matplotlib.pyplot as plt\nSCALE = 2\n")
    standins.make_venv(repo / ".venv", uv=True, packages=["matplotlib"])
    monkeypatch.chdir(repo)
    return repo


@pytest.fixture
def client(figpaper):
    c = Client(figpaper)
    yield c
    if c.proc.poll() is None:
        c.close()


# ---------------------------------------------------------------------------
# The environment, over serve
# ---------------------------------------------------------------------------

def test_paper_open_carries_the_environment_without_running_it(client, figpaper):
    info = client.result("paper.open")
    env = info["env"]
    assert info["python"] == env["python"] == str(figpaper.resolve() / ".venv" / ENV_PYTHON)
    assert re.fullmatch(r"Python 3\.\d+ · \.venv \(uv\)", env["label"])
    assert (env["kind"], env["source"], env["exists"], env["cells"], env["checked"], env["ok"]) == \
        ("uv", "auto", True, True, False, None)


def test_env_current_runs_the_interpreter_and_says_what_is_missing(client, figpaper):
    env = client.result("env.current")
    assert (env["checked"], env["ok"]) == (True, False)
    assert env["missing"] == {"render": JUPYTER, "figures": []}
    assert env["problem"] == ("This environment lacks ipykernel, nbclient, nbformat and pyyaml, "
                              "which Quarto needs to run the paper's Python cells.")
    assert env["fix"]["command"] == f"uv pip install --python .venv/{ENV_PYTHON} ipykernel nbclient nbformat pyyaml"
    assert env["trouble"] == "lacks 4 packages"
    # the same fix as the app would run it, when uv is there to run: by full paths, with no shell
    run = env["fix"]["run"]
    assert run is None or run[0][1:] == ["pip", "install", "--python", str(figpaper.resolve() / ".venv" / ENV_PYTHON), *JUPYTER]
    assert client.result("env.current", check=False)["checked"] is False


def test_env_list_and_env_set_choose_another_environment(client, figpaper):
    standins.make_venv(figpaper / "venv", packages=[*JUPYTER, "matplotlib"])
    listed = client.result("env.list")
    paper_rows = listed["groups"][0]["envs"]
    assert [(r["name"], r["setting"], r["current"]) for r in paper_rows] == [(".venv", "uv", True), ("venv", f"venv/{ENV_PYTHON}", False)]
    assert listed["source"] == "auto"

    chosen = client.result("env.set", python=paper_rows[1]["setting"])
    assert (chosen["kind"], chosen["name"], chosen["source"], chosen["ok"]) == ("venv", "venv", "setting", True)
    assert (figpaper / "scriptorium.toml").read_text() == f'root = "manuscript.qmd"\npython = "venv/{ENV_PYTHON}"\n'
    assert client.result("paper.open")["python"] == str(figpaper.resolve() / "venv" / ENV_PYTHON)

    # an interpreter picked as a file is written in the form that travels; nothing goes back to automatic
    assert client.result("env.set", python=str(figpaper / ".venv" / ENV_PYTHON))["setting"] == "uv"
    back = client.result("env.set", python="")
    assert (back["source"], back["setting"]) == ("auto", None)
    assert (figpaper / "scriptorium.toml").read_text() == 'root = "manuscript.qmd"\n'
    assert "python is a string" in client.call("env.set", python=3)["error"]["message"]


def test_checking_a_chosen_python_does_not_hold_up_the_papers_other_requests(client, figpaper, tmp_path):
    """env.set runs the interpreter it wrote down, which can take seconds to answer. Only the
    writing waits its turn at the paper, so a quick request sent meanwhile is answered first."""
    started = tmp_path / "probe-started"
    slow = figpaper / "slow"
    standins.make_venv(slow)
    site = standins.site_packages(slow)
    (site / "slow_probe.py").write_text(
        "import time\nfrom pathlib import Path\n"
        f"Path({str(started)!r}).touch()\ntime.sleep(3)\n", encoding="utf-8", newline="\n")
    (site / "slow_probe.pth").write_text("import slow_probe\n", encoding="utf-8", newline="\n")
    setting = f"slow/{ENV_PYTHON}"

    def send(rid: int, method: str, **params) -> None:
        client.proc.stdin.write(json.dumps({"jsonrpc": "2.0", "id": rid, "method": method, "params": params}) + "\n")
        client.proc.stdin.flush()

    send(101, "env.set", python=setting)
    deadline = time.monotonic() + 60
    while not started.exists():
        assert time.monotonic() < deadline, "the chosen Python was never run"
        time.sleep(0.05)
    send(102, "fig.list", file="sections/_results.qmd")
    first, second = client.read(), client.read()
    assert (first["id"], second["id"]) == (102, 101)
    assert len(first["result"]) == 4 and second["result"]["setting"] == setting
    assert (figpaper / "scriptorium.toml").read_text() == f'root = "manuscript.qmd"\npython = "{setting}"\n'


# ---------------------------------------------------------------------------
# Figure cells, over serve
# ---------------------------------------------------------------------------

def test_fig_list_gives_each_cells_lines_and_label(client):
    assert client.result("fig.list", file="sections/_results.qmd") == [
        {"start": 3, "end": 8, "lang": "python", "label": None, "setup": True},
        {"start": 12, "end": 16, "lang": "python", "label": "fig-line", "setup": False},
        {"start": 19, "end": 21, "lang": "python", "label": "fig-broken", "setup": False},
        {"start": 26, "end": 28, "lang": "python", "label": None, "setup": False},
    ]


def test_fig_run_draws_the_cell_with_the_papers_python(client, figpaper):
    res = client.result("fig.run", file="sections/_results.qmd", label="fig-line")
    assert res["images"] == [".scriptorium/preview/fig-line.png"]
    assert (figpaper / res["images"][0]).read_bytes().startswith(b"\x89PNG")
    assert (res["label"], res["slow"], res["limit_seconds"]) == ("fig-line", False, 10.0)
    assert res["python"] == str(figpaper.resolve() / ".venv" / ENV_PYTHON)
    assert isinstance(res["seconds"], float) and "error" not in res
    # the server went on working in the paper's folder
    assert Path(client.result("ping")["cwd"]) == figpaper.resolve()


def test_a_failing_cell_answers_with_the_end_of_its_traceback(client):
    res = client.result("fig.run", file="sections/_results.qmd", label="fig-broken")
    assert (res["label"], res["error"], res["exit"], res["images"]) == ("fig-broken", "cell failed", 3, [])
    assert res["tail"].rstrip().endswith("ValueError: no data for the scatter plot")
    # the traceback points into the paper, and not at the temporary file that ran the cell
    assert res["tail"].splitlines()[:2] == ["Traceback (most recent call last):", '  File "_results.qmd:19", line 1, in <module>']
    assert "exec(compile" not in res["tail"]
    assert client.result("ping")["version"]


def test_a_cell_that_asks_for_input_gets_none_and_the_apps_requests_stay_the_servers(client, figpaper):
    """Under serve, stdin carries the app's requests: a cell calling input() (or breakpoint())
    must not read them. It reads nothing, and fails at once."""
    (figpaper / "sections" / "_asks.qmd").write_text("```{python}\n#| label: fig-asks\nanswer = input('which data? ')\n```\n")
    res = client.result("fig.run", file="sections/_asks.qmd", label="fig-asks")
    assert (res["error"], res.get("exit")) == ("cell failed", 3), res
    assert res["tail"].rstrip().endswith("EOFError: EOF when reading a line")
    assert client.result("ping")["version"]


def test_a_cell_slower_than_the_papers_limit_is_flagged(client, figpaper):
    (figpaper / "scriptorium.toml").write_text('root = "manuscript.qmd"\n\n[figures]\nmax_cell_seconds = 0\n')
    res = client.result("fig.run", file="sections/_results.qmd", label="fig-line")
    assert (res["slow"], res["limit_seconds"]) == (res["seconds"] > 0, 0.0)


def test_a_python_without_matplotlib_says_so_in_the_tail(client, figpaper):
    standins.make_venv(figpaper / "bare")
    client.result("env.set", python="bare/bin/python")
    res = client.result("fig.run", file="sections/_results.qmd", label="fig-line")
    assert res["error"] == "cell failed" and "No module named 'matplotlib'" in res["tail"]
    # and a Python that is not there at all is an answer, not a crash
    missing = figpaper.parent / "gone" / ENV_PYTHON
    client.result("env.set", python=missing.as_posix())
    res = client.result("fig.run", file="sections/_results.qmd", label="fig-line")
    assert (res["error"], res["exit"]) == ("cell failed", 127) and str(missing) in res["tail"]


def test_fig_run_refuses_what_it_cannot_find(client, figpaper):
    bad = client.call("fig.run", file="sections/_results.qmd", label="fig-nowhere")
    assert bad["error"]["code"] == server.COMMAND_ERROR and "no cell labelled fig-nowhere in _results.qmd" in bad["error"]["message"]
    assert "not a file of this paper" in client.call("fig.run", file="../outside.qmd", label="x")["error"]["message"]
    assert "label is needed" in client.call("fig.run", file="sections/_results.qmd")["error"]["message"]


# ---------------------------------------------------------------------------
# Doctor, over serve
# ---------------------------------------------------------------------------

def test_doctor_lists_every_finding_with_what_it_is_about(client, figpaper):
    report = client.result("doctor")
    assert report["cells"] is True
    items = {i["text"]: i for i in report["items"]}
    assert items["scriptorium.toml present"] == {"level": "ok", "text": "scriptorium.toml present", "group": "figures"}
    assert items["root document manuscript.qmd"]["group"] == "paper"
    cache = items["_quarto.yml lacks `execute: cache: true`: every render re-runs every cell"]
    assert (cache["level"], cache["group"]) == ("fix", "figures")
    assert any(i["level"] == "fix" and i["text"].startswith("sections/_results.qmd:12 fig-line never calls export()")
               for i in report["items"])
    assert [i for i in report["items"] if i["group"] == "repo"][0]["level"] == "note"
    # the Python is the app's to show, all the time: doctor leaves it out here
    assert not any("ipykernel" in i["text"] for i in report["items"])


def test_doctor_knows_a_paper_without_cells(client, figpaper):
    (figpaper / "sections" / "_results.qmd").write_text("# Results\n\nProse only.\n")
    assert client.result("doctor")["cells"] is False


# ---------------------------------------------------------------------------
# The command line reads as before
# ---------------------------------------------------------------------------

def cli(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run([sys.executable, "-m", "scriptorium", *args], capture_output=True, encoding="utf-8")


def test_fig_run_prints_one_json_line(figpaper):
    r = cli("fig", "run", "sections/_results.qmd", "fig-line")
    assert r.returncode == 0, r.stderr
    (line,) = r.stdout.splitlines()
    res = json.loads(line)
    assert list(res) == ["seconds", "figures", "label", "slow", "limit_seconds"]
    assert res["figures"] == [str(figpaper.resolve() / ".scriptorium/preview/fig-line.png")]
    assert Path(res["figures"][0]).exists()
    # --out is taken from the paper's folder, and printed as given
    r = cli("fig", "run", "sections/_results.qmd", "fig-line", "--out", "shots/line.png", "--dpi", "72")
    assert [Path(f) for f in json.loads(r.stdout)["figures"]] == [Path("shots/line.png")]
    assert (figpaper / "shots/line.png").exists()


def test_fig_run_on_a_failing_cell_keeps_its_exit_code_and_streams(figpaper):
    r = cli("fig", "run", "sections/_results.qmd", "fig-broken")
    assert r.returncode == 3
    assert r.stdout == '{"label": "fig-broken", "error": "cell failed", "exit": 3}\n'
    assert "Traceback (most recent call last)" in r.stderr and "ValueError: no data for the scatter plot" in r.stderr
    assert "exec(compile(spec[" in r.stderr   # whole, as it always was


def test_fig_run_and_list_on_names_as_before(figpaper):
    r = cli("fig", "run", "sections/_results.qmd", "fig-nowhere")
    assert (r.returncode, r.stdout) == (2, "")
    assert r.stderr == "error: no cell labelled fig-nowhere in sections/_results.qmd (try --list)\n"
    r = cli("fig", "list", "sections/_results.qmd")
    assert r.stdout.splitlines() == [
        "_results.qmd:3-8  python setup",
        "_results.qmd:12-16  python fig-line",
        "_results.qmd:19-21  python fig-broken",
        "_results.qmd:26-28  python (unlabelled)",
    ]


def test_run_leaves_the_working_folder_alone(figpaper, tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    res = run_cell.run("sections/_results.qmd", "fig-line", cwd=figpaper)
    assert Path(res["figures"][0]) == figpaper / ".scriptorium/preview/fig-line.png"
    assert Path.cwd() == tmp_path.resolve()
    with pytest.raises(LookupError):
        run_cell.run("sections/_results.qmd", "fig-nowhere", cwd=figpaper)


def test_doctor_prints_as_before_and_keeps_what_it_found(figpaper, capsys):
    r = cli("doctor")
    lines = r.stdout.splitlines()
    assert lines[0] == f"scriptorium doctor: {figpaper.resolve()}"
    assert "  ok    scriptorium.toml present" in lines and "  ok    root document manuscript.qmd" in lines
    assert "  FIX   _quarto.yml lacks `execute: cache: true`: every render re-runs every cell" in lines
    assert any(ln.startswith("  note  not a git repository") for ln in lines)
    # the Python's line names the environment, what it lacks and the command that adds it
    python = next(ln for ln in lines if "ipykernel" in ln)
    expected = re.escape(str(figpaper.resolve() / ".venv" / ENV_PYTHON))
    assert re.match(rf"  FIX   Python 3\.\d+ · \.venv \(uv\) \({expected}\): This environment lacks ipykernel", python)
    assert python.endswith(f"(`uv pip install --python .venv/{ENV_PYTHON} ipykernel nbclient nbformat pyyaml`)")
    fixes = sum(ln.startswith("  FIX   ") for ln in lines)
    assert (r.returncode, lines[-2:]) == (1, ["", f"{fixes} thing(s) to fix"])

    rep = doctor.run_checks(config.load(), doctor.Report(quiet=True))
    assert capsys.readouterr().out == ""
    assert len(rep.problems) == fixes == sum(i["level"] == "fix" for i in rep.items)
    assert {i["group"] for i in rep.items} == {"paper", "figures", "repo"}

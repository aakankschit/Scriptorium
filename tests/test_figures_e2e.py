#!/usr/bin/env python3
"""End-to-end test of the figure tools on tests/fixture-paper.

    uv run pytest tests/test_figures_e2e.py   (SCRIPTORIUM_TEST_PYTHON=<kernel python>;
                                               SCRIPTORIUM_TEST_PREVIEW=1 adds the preview check)

Copies the fixture to a temporary folder, then: scriptorium init and doctor,
run_cell (the preview loop), a real `quarto render` to PDF, figcheck, a
renumbering check, and figdiff. Needs Quarto with a Jupyter kernel whose Python
has matplotlib, pandas and jupyter-cache, plus a LaTeX install for the PDF.
"""

from __future__ import annotations

import json
import shutil
import subprocess
import tempfile
from pathlib import Path

import pytest

from conftest import CLI, FIXTURE

pytestmark = pytest.mark.e2e
failures: list[str] = []
ENV: dict = {}


def run(argv, cwd, ok=(0,), timeout=600):
    r = subprocess.run([str(x) for x in argv], cwd=cwd, capture_output=True, text=True, timeout=timeout, env=ENV or None)
    if r.returncode not in ok:
        print(r.stdout[-3000:], r.stderr[-3000:], sep="\n")
        raise SystemExit(f"FAILED (exit {r.returncode}): {' '.join(map(str, argv))}")
    return r


def expect(cond: bool, what: str) -> None:
    print(("  pass  " if cond else "  FAIL  ") + what)
    if not cond:
        failures.append(what)


def test_figure_cells(kernel_python, e2e_env):
    import os
    ENV.clear()
    ENV.update(e2e_env)
    failures.clear()
    a = type("Args", (), {"python": kernel_python, "keep": False,
                          "preview": bool(os.environ.get("SCRIPTORIUM_TEST_PREVIEW"))})()

    tmp = Path(tempfile.mkdtemp(prefix="scriptorium-fig-"))
    paper = tmp / "paper"
    shutil.copytree(FIXTURE, paper)
    print(f"fixture copy: {paper}")

    print("init and doctor")
    init = [*CLI, "init", "--journal", "rsc", "--data-dir", "data"]
    if a.python:
        init += ["--python", a.python]
    run(init, paper)
    expect((paper / "scriptorium.toml").exists(), "init wrote scriptorium.toml")
    expect((paper / "code" / "figlib.py").exists(), "init copied figlib.py")
    doc = run([*CLI, "doctor"], paper, ok=(0, 1))
    expect(doc.returncode == 0, "doctor finds nothing to fix" + ("" if doc.returncode == 0 else f":\n{doc.stdout}"))

    print("run_cell preview")
    r = run([*CLI, "fig", "run", "sections/_results.qmd", "fig-demo"], paper)
    res = json.loads(r.stdout.strip().splitlines()[-1])
    expect(bool(res.get("figures")) and Path(res["figures"][0]).exists(), "preview PNG written")
    expect(not res["slow"], f"cell ran in {res['seconds']} s")
    expect(not list((paper / "figures").glob("fig-demo.*")), "preview left figures/ alone")
    expect((paper / ".scriptorium/preview/fig-demo.pdf").exists(), "export() wrote to the preview folder")

    print("quarto render")
    run(["quarto", "render", "manuscript.qmd", "--to", "pdf"], paper, timeout=900)
    for ext in ("pdf", "png", "tiff"):
        expect((paper / "figures" / f"fig-demo.{ext}").exists(), f"export() wrote figures/fig-demo.{ext}")
    meta = json.loads((paper / ".scriptorium/exports/fig-demo.json").read_text())
    expect(abs(meta["width_cm"] - 8.3) < 0.05 and meta["dpi"] == 600, f"single-column RSC export: {meta}")

    tex = (paper / "manuscript.tex").read_text()
    expect("figures/fig-demo" in tex and "_files/figure" not in tex,
           "the .tex includes the exported figures/fig-demo, not Quarto's cell output")

    print("figcheck")
    fc = run([*CLI, "fig", "check"], paper, ok=(0, 1))
    warns = [ln for ln in fc.stdout.splitlines() if ln.startswith(("WARN", "ERROR"))]
    expect(fc.returncode == 0 and len(warns) == 1 and "150 ppi" in warns[0],
           "figcheck: only the hand-placed 150 ppi scatter.png is flagged:\n" + fc.stdout)

    print("renumbering and stale-export warnings")
    part = paper / "sections" / "_results.qmd"
    text = part.read_text()
    extra = ("::: {#fig-intro}\n```{python}\n#| output: false\nfig, ax = plt.subplots(figsize=size('single'))\n"
             "ax.bar(['a', 'b'], [1, 2])\nexport(fig, 'fig-intro')\n```\n\n![](figures/fig-intro)\n\nAn added figure.\n:::\n\n")
    part.write_text(text.replace("Recovery rises", extra + "Recovery rises", 1))
    fc = run([*CLI, "fig", "check"], paper, ok=(0, 1))
    expect("fig-demo: Fig. 2 -> Fig. 3" in fc.stdout, "figcheck reports fig-demo renumbered 2 -> 3")
    expect("changed after the last export" in fc.stdout, "figcheck flags the stale export")

    print("figure cells in a second section")
    setup = next(c for c in [part.read_text()] if True)
    setup_cell = setup[setup.index("```{python}\n#| include: false"):]
    setup_cell = setup_cell[:setup_cell.index("```", 10) + 3]
    meth = paper / "sections" / "_methods.qmd"
    meth.write_text(meth.read_text().replace("# Methods\n", "# Methods\n\n" + setup_cell + "\n", 1)
                    + "\n::: {#fig-budget-share}\n```{python}\n#| output: false\n"
                      "fig, ax = plt.subplots(figsize=size('single'))\nax.bar(['warmup', 'search'], [5, 95])\n"
                      "export(fig, 'fig-budget-share')\n```\n\n![](figures/fig-budget-share)\n\nBudget split.\n:::\n")
    doc = run([*CLI, "doctor"], paper, ok=(0, 1))
    expect(doc.returncode == 0, "doctor accepts a setup cell in every section" + ("" if doc.returncode == 0 else f":\n{doc.stdout}"))
    r = run(["quarto", "render", "manuscript.qmd", "--to", "pdf"], paper, ok=(0, 1), timeout=900)
    expect(r.returncode == 0, "the paper renders with figure cells in two sections"
           + ("" if r.returncode == 0 else ":\n" + (r.stderr or r.stdout)[-600:]))

    print("figdiff")
    same = json.loads(run([*CLI, "fig", "diff", paper / "figures/fig-demo.png",
                           paper / "figures/fig-demo.png"], paper).stdout)
    expect(same["verdict"] == "same", f"identical images: {same['verdict']}")
    part.write_text(part.read_text().replace('marker="o"', 'marker="o", linewidth=4'))
    run([*CLI, "fig", "run", "sections/_results.qmd", "fig-demo", "--dpi", "600"], paper)
    other = json.loads(run([*CLI, "fig", "diff", paper / "figures/fig-demo.png",
                            paper / ".scriptorium/preview/fig-demo.png"], paper).stdout)
    expect(other["verdict"] != "same", f"thicker lines detected: {other['verdict']} (aligned corr {other['correlation_aligned']})")

    if a.preview:
        print("scriptorium preview forwards a section save to quarto preview")
        import os
        import time
        child = subprocess.Popen([*CLI, "preview", "--to", "html", "--no-browser", "--port", "4481"],
                                 cwd=paper, env=ENV, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        out = paper / "_output" / "manuscript.html"
        mt = lambda: out.stat().st_mtime if out.exists() else 0
        t0 = time.time()
        while time.time() - t0 < 180 and (mt() == 0 or time.time() - mt() < 4):
            time.sleep(1)
        before = mt()
        time.sleep(2)
        os.utime(part)  # save the section file
        t0 = time.time()
        while time.time() - t0 < 60 and mt() <= before:
            time.sleep(1)
        expect(mt() > before, f"preview re-rendered {time.time() - t0:.0f} s after the section was saved")
        child.terminate()

    if not a.keep:
        shutil.rmtree(tmp, ignore_errors=True)
    assert not failures, f"{len(failures)} check(s) failed:\n  " + "\n  ".join(failures)

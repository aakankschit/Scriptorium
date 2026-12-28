"""Tests for deterministic scientific writing checks (`scriptorium check` & `check.run`)."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from scriptorium import checks, cli


@pytest.fixture
def sample_paper(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> tuple[Path, Path]:
    cfg_dir = tmp_path / "config"
    paper = tmp_path / "paper"
    paper.mkdir()
    (paper / "sections").mkdir()
    (paper / "scriptorium.toml").write_text('root = "manuscript.qmd"\n', encoding="utf-8")
    (paper / "_quarto.yml").write_text("bibliography: references.bib\n", encoding="utf-8")
    (paper / "references.bib").write_text(
        "@article{smith2024,\n  title = {Binding Study},\n  author = {Smith, A.},\n  year = {2024}\n}\n",
        encoding="utf-8",
    )
    (paper / "manuscript.qmd").write_text(
        "---\ntitle: Test Paper\n---\n\n{{< include sections/_results.qmd >}}\n",
        encoding="utf-8",
    )
    monkeypatch.setenv("SCRIPTORIUM_CONFIG_DIR", str(cfg_dir))
    monkeypatch.chdir(paper)
    return paper, cfg_dir


def test_citations_check_handles_valid_unknown_fuzzy_xrefs_and_code(sample_paper: tuple[Path, Path]) -> None:
    paper, _ = sample_paper
    qmd = paper / "sections" / "_results.qmd"
    qmd.write_text(
        "Valid citation [@smith2024] and cross-ref [@fig-binding; @sec-methods].\n"
        "Inline code `[@notacite]` is ignored.\n"
        "Unknown typo [@smith2025] should suggest the close match.\n"
        "```python\n"
        "# [@fake_in_code]\n"
        "```\n",
        encoding="utf-8",
    )
    report = checks.run_checks(checks=["citations"], start=paper)
    assert report["ok"] is False
    assert report["counts"] == {"citations": 1}
    finding = report["findings"][0]
    assert finding["file"] == "sections/_results.qmd"
    assert finding["line"] == 3
    assert finding["key"] == "smith2025"
    assert "smith2024" in finding["message"]


def test_one_sentence_per_line_ignores_abbreviations_lists_and_code(sample_paper: tuple[Path, Path]) -> None:
    paper, _ = sample_paper
    qmd = paper / "sections" / "_results.qmd"
    qmd.write_text(
        "As shown in Fig. 1 and Eq. 2, Smith et al. found a gain (e.g., 12% vs. baseline).\n"
        "Dr. A. B. Jones reviewed the setup.\n"
        "1. Numbered list item with a single sentence.\n"
        "First sentence here. Second sentence on the same line.\n"
        "$$\n"
        "E = mc^2. F = ma.\n"
        "$$\n",
        encoding="utf-8",
    )
    report = checks.run_checks(checks=["one_sentence_per_line"], start=paper)
    assert report["ok"] is False
    assert len(report["findings"]) == 1
    assert report["findings"][0]["line"] == 4


def test_ai_tells_and_todos(sample_paper: tuple[Path, Path]) -> None:
    paper, _ = sample_paper
    qmd = paper / "sections" / "_results.qmd"
    qmd.write_text(
        "We delve into the binding mechanism.\n"
        "It is worth noting that the score improves.\n"
        "This method not only runs faster but also improves accuracy.\n"
        "Inline code `delve` is skipped.\n"
        "The barrier height is TODO(num: verify kcal/mol).\n",
        encoding="utf-8",
    )
    report = checks.run_checks(checks=["ai_tells", "todos"], agent="drafter", start=paper)
    assert report["counts"]["ai_tells"] == 3
    assert report["counts"]["todos"] == 1
    assert [f["line"] for f in report["findings"] if f["check"] == "ai_tells"] == [1, 2, 3]


def test_clean_manuscript_passes_cli_and_rpc(sample_paper: tuple[Path, Path], capsys: pytest.CaptureFixture[str]) -> None:
    paper, cfg_dir = sample_paper
    (paper / "sections" / "_results.qmd").write_text(
        "Method A reduced RMSE by 18% relative to the baseline [@smith2024].\n"
        "Each calculation ran in under two minutes.\n",
        encoding="utf-8",
    )
    assert cli.main(["check", "--json"]) == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["ok"] is True
    assert payload["findings"] == []

    # Introduce a violation and verify CLI returns 1 and JSON-RPC `check.run` reports it.
    (paper / "sections" / "_results.qmd").write_text("We delve deeper [@missing2099].\n", encoding="utf-8")
    assert cli.main(["check"]) == 1

    env = {**os.environ, "SCRIPTORIUM_CONFIG_DIR": str(cfg_dir)}
    proc = subprocess.Popen(
        [sys.executable, "-m", "scriptorium", "serve", "--paper", str(paper)],
        env=env,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        encoding="utf-8",
    )
    assert proc.stdin and proc.stdout
    try:
        ready = json.loads(proc.stdout.readline())
        assert ready["method"] == "ready"
        proc.stdin.write(json.dumps({"jsonrpc": "2.0", "id": 1, "method": "check.run", "params": {"agent": "drafter"}}) + "\n")
        proc.stdin.flush()
        reply = json.loads(proc.stdout.readline())
        res = reply["result"]
        assert res["ok"] is False
        assert res["counts"]["citations"] == 1
        assert res["counts"]["ai_tells"] == 1
        proc.stdin.write(json.dumps({"jsonrpc": "2.0", "id": 2, "method": "shutdown"}) + "\n")
        proc.stdin.flush()
        proc.stdout.readline()
    finally:
        proc.terminate()
        proc.wait(timeout=5)


def test_python_syntax_and_figure_cells_checks(sample_paper: tuple[Path, Path]) -> None:
    paper, _ = sample_paper
    (paper / "code").mkdir()
    (paper / "code" / "bad.py").write_text("def broken(:\n    return 1\n", encoding="utf-8")
    (paper / "code" / "good.py").write_text("def ok():\n    return 1\n", encoding="utf-8")
    (paper / "sections" / "_results.qmd").write_text(
        "Prose line here.\n"
        "\n"
        "::: {#fig-a}\n"
        "```{python}\n"
        "#| label: fig-a\n"
        "%matplotlib inline\n"
        "x = 1\n"
        "```\n"
        ":::\n"
        "\n"
        "::: {#fig-a}\n"
        "```{python}\n"
        "#| label: fig-a\n"
        "if True\n"
        "    export(fig, 'fig-a')\n"
        "```\n"
        ":::\n",
        encoding="utf-8",
    )

    report = checks.run_checks(agent="coder", start=paper)
    assert report["ok"] is False
    assert report["checks"] == ["python_syntax", "figure_cells"]
    assert "code/bad.py" in report["files"]
    assert "code/good.py" in report["files"]

    syntax_findings = [f for f in report["findings"] if f["check"] == "python_syntax"]
    assert len(syntax_findings) == 2
    by_file = {f["file"]: f for f in syntax_findings}
    assert by_file["code/bad.py"]["line"] == 1
    assert by_file["sections/_results.qmd"]["line"] == 14

    fig_findings = [f for f in report["findings"] if f["check"] == "figure_cells"]
    assert any("does not call `export(...)`" in f["message"] for f in fig_findings)
    assert any("Duplicate figure label `fig-a`" in f["message"] for f in fig_findings)

"""Tests for Scriptorium custom writing agents and scientific writing rulesets."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from scriptorium import agents, cli


@pytest.fixture
def isolated_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> tuple[Path, Path]:
    """Return (paper_repo, personal_config_dir), both isolated from the real machine."""
    cfg_dir = tmp_path / "config"
    paper = tmp_path / "paper"
    paper.mkdir()
    (paper / "scriptorium.toml").write_text(
        'root = "manuscript.qmd"\njournal = "jctc"\nstyle_guide = "lab-style.md"\n',
        encoding="utf-8",
    )
    (paper / "_quarto.yml").write_text("bibliography: references.bib\n", encoding="utf-8")
    (paper / "manuscript.qmd").write_text("# Intro\n\nOne sentence.\n", encoding="utf-8")
    (paper / "_outline.qmd").write_text(
        "# Outline\n\n- **Paragraph 1:** Lead with the binding affinity gain.\n",
        encoding="utf-8",
    )
    (paper / "lab-style.md").write_text(
        "Use kcal/mol for free energies and avoid hedging.\n",
        encoding="utf-8",
    )
    (paper / "references.bib").write_text(
        "@article{smith2024,\n  title = {A Study},\n  author = {Smith, A.},\n  year = {2024}\n}\n\n"
        "@article{jones2023,\n  title = {Another Study},\n  author = {Jones, B.},\n  year = {2023}\n}\n",
        encoding="utf-8",
    )
    monkeypatch.setenv("SCRIPTORIUM_CONFIG_DIR", str(cfg_dir))
    monkeypatch.chdir(paper)
    return paper, cfg_dir


def test_builtin_agents_and_rules_valid(isolated_env: tuple[Path, Path]) -> None:
    paper, _ = isolated_env
    report = agents.validate_all(paper)
    assert report["ok"] is True
    assert report["problems"] == []

    info = agents.list_agents(paper)
    keys = [a["key"] for a in info["agents"]]
    assert keys[:6] == ["general", "drafter", "critic", "reviewer", "coder", "section-workflow"]

    by_key = {a["key"]: a for a in info["agents"]}
    assert by_key["general"]["access"] == "edit"
    assert by_key["drafter"]["access"] == "propose-only"
    assert by_key["critic"]["access"] == "read-only"
    assert by_key["reviewer"]["access"] == "propose-only"
    assert by_key["coder"]["access"] == "edit"
    assert by_key["coder"]["qmd_code_only"] is True
    assert by_key["drafter"]["qmd_code_only"] is False
    assert by_key["coder"]["rules"] == ["scientific-coding"]
    assert by_key["coder"]["context"] == ["journal", "code_env", "figures"]
    assert by_key["coder"]["checks"] == ["python_syntax", "figure_cells"]
    assert by_key["drafter"]["rules"] == ["scientific-writing"]

    rule_keys = [r["key"] for r in info["rules"]]
    assert "scientific-writing" in rule_keys
    assert "scientific-coding" in rule_keys


def test_three_tier_precedence_and_overrides(isolated_env: tuple[Path, Path]) -> None:
    paper, cfg_dir = isolated_env
    personal_agents = cfg_dir / "agents"
    personal_agents.mkdir(parents=True)
    (personal_agents / "drafter.md").write_text(
        "---\nname: Personal Drafter\naccess: edit\nrules:\n  - scientific-writing\n---\nPersonal instructions.\n",
        encoding="utf-8",
    )

    info1 = agents.list_agents(paper)
    drafter1 = next(a for a in info1["agents"] if a["key"] == "drafter")
    assert drafter1["origin"] == "personal"
    assert drafter1["name"] == "Personal Drafter"
    assert drafter1["overrides"] == ["shipped"]

    paper_agents = paper / "agents"
    paper_agents.mkdir()
    (paper_agents / "drafter.md").write_text(
        "---\nname: Paper Drafter\naccess: propose-only\nrules:\n  - scientific-writing\n---\nPaper instructions.\n",
        encoding="utf-8",
    )

    info2 = agents.list_agents(paper)
    drafter2 = next(a for a in info2["agents"] if a["key"] == "drafter")
    assert drafter2["origin"] == "paper"
    assert drafter2["name"] == "Paper Drafter"
    assert drafter2["overrides"] == ["shipped", "personal"]


def test_extends_inheritance_and_cycle_detection(isolated_env: tuple[Path, Path]) -> None:
    paper, cfg_dir = isolated_env
    personal_agents = cfg_dir / "agents"
    personal_agents.mkdir(parents=True)
    (personal_agents / "methods-drafter.md").write_text(
        "---\nname: Methods Drafter\nextends: drafter\n---\nAlways report software versions and force fields.\n",
        encoding="utf-8",
    )
    resolved = agents.get_agent("methods-drafter", paper)
    assert resolved["access"] == "propose-only"
    assert resolved["rules"] == ["scientific-writing"]
    assert resolved["context"] == ["journal", "outline", "bib_keys"]
    assert "Before writing" in resolved["body"]
    assert "Always report software versions" in resolved["body"]

    # Cycle detection: should never crash listing, only attach `problem`.
    (personal_agents / "cyc-a.md").write_text("---\nextends: cyc-b\n---\nA\n", encoding="utf-8")
    (personal_agents / "cyc-b.md").write_text("---\nextends: cyc-a\n---\nB\n", encoding="utf-8")
    info = agents.list_agents(paper)
    cyc_a = next(a for a in info["agents"] if a["key"] == "cyc-a")
    assert cyc_a["problem"] and "cycle" in cyc_a["problem"]
    with pytest.raises(SystemExit):
        agents.compile_agent("cyc-a", paper)


def test_malformed_files_reported_not_dropped(isolated_env: tuple[Path, Path]) -> None:
    paper, cfg_dir = isolated_env
    (cfg_dir / "agents").mkdir(parents=True)
    (cfg_dir / "rules").mkdir(parents=True)

    (cfg_dir / "agents" / "bad-yaml.md").write_text("---\nname: [unclosed\n---\nBody\n", encoding="utf-8")
    (cfg_dir / "agents" / "bad-access.md").write_text("---\naccess: root\n---\nBody\n", encoding="utf-8")
    (cfg_dir / "agents" / "missing-rule.md").write_text("---\nrules:\n  - nope\n---\nBody\n", encoding="utf-8")
    (cfg_dir / "rules" / "bad-regex.md").write_text("---\nbanned_phrases:\n  - '[invalid'\n---\nRule\n", encoding="utf-8")

    report = agents.validate_all(paper)
    assert report["ok"] is False
    keys = {(p["kind"], p["key"]) for p in report["problems"]}
    assert ("agent", "bad-yaml") in keys
    assert ("agent", "bad-access") in keys
    assert ("agent", "missing-rule") in keys
    assert ("rule", "bad-regex") in keys


def test_compile_agent_includes_rules_style_guide_and_context(isolated_env: tuple[Path, Path]) -> None:
    paper, _ = isolated_env
    general = agents.compile_agent("general", paper)
    assert general["instructions"] == ""
    assert general["access"] == "edit"

    drafter = agents.compile_agent("drafter", paper)
    assert drafter["access"] == "propose-only"
    assert "Active Scriptorium Agent: Scientific Drafter" in drafter["instructions"]
    assert "## Writing Rules" in drafter["instructions"]
    assert "one sentence per line" in drafter["instructions"]
    assert "## Paper Style Guide" in drafter["instructions"]
    assert "kcal/mol" in drafter["instructions"]
    assert "Journal of Chemical Theory and Computation" in drafter["instructions"]
    assert "Lead with the binding affinity gain" in drafter["instructions"]
    assert "jones2023" in drafter["instructions"]
    assert "smith2024" in drafter["instructions"]
    assert "delve" in drafter["banned_phrases"]
    assert drafter["warnings"] == []


def test_compile_agent_compact_budget_and_missing_style_guide(isolated_env: tuple[Path, Path]) -> None:
    paper, _ = isolated_env
    (paper / "lab-style.md").unlink()
    # Large outline to trigger compact truncation.
    (paper / "_outline.qmd").write_text("# Outline\n" + ("Point about catalysis.\n" * 200), encoding="utf-8")
    compiled = agents.compile_agent("drafter", paper, compact=True)
    assert compiled["compact"] is True
    assert any("lab-style.md" in w for w in compiled["warnings"])
    assert "Outline truncated" in compiled["instructions"]


def test_crud_and_cli(isolated_env: tuple[Path, Path], capsys: pytest.CaptureFixture[str]) -> None:
    paper, _ = isolated_env
    assert cli.main(["agent", "new", "abstract-tightener", "--from", "drafter", "--scope", "paper"]) == 0
    assert (paper / "agents" / "abstract-tightener.md").is_file()

    # Duplicate without --replace fails.
    with pytest.raises(SystemExit):
        agents.create_agent("abstract-tightener", scope="paper", start=paper)

    # Prompt command outputs JSON cleanly.
    capsys.readouterr()
    assert cli.main(["agent", "prompt", "abstract-tightener", "--json"]) == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["key"] == "abstract-tightener"
    assert payload["origin"] == "paper"
    assert payload["access"] == "propose-only"

    # Validate succeeds.
    assert cli.main(["agent", "validate"]) == 0

    # Remove deletes the paper agent.
    assert cli.main(["agent", "remove", "abstract-tightener", "--scope", "paper"]) == 0
    assert not (paper / "agents" / "abstract-tightener.md").exists()


def test_server_rpc_agent_methods(isolated_env: tuple[Path, Path]) -> None:
    paper, cfg_dir = isolated_env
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

        def rpc(rid: int, method: str, **params) -> dict:
            proc.stdin.write(json.dumps({"jsonrpc": "2.0", "id": rid, "method": method, "params": params}) + "\n")
            proc.stdin.flush()
            reply = json.loads(proc.stdout.readline())
            assert "result" in reply, reply
            return reply["result"]

        listed = rpc(1, "agent.list")
        assert [a["key"] for a in listed["agents"][:4]] == ["general", "drafter", "critic", "reviewer"]

        saved = rpc(2, "agent.save", key="my-writer", from_key="drafter", scope="personal")
        assert saved["key"] == "my-writer"

        compiled = rpc(3, "agent.compile", key="my-writer")
        assert compiled["access"] == "propose-only"
        assert "kcal/mol" in compiled["instructions"]

        validated = rpc(4, "agent.validate")
        assert validated["ok"] is True

        removed = rpc(5, "agent.remove", key="my-writer", scope="personal")
        assert removed["key"] == "my-writer"

        proc.stdin.write(json.dumps({"jsonrpc": "2.0", "id": 6, "method": "shutdown"}) + "\n")
        proc.stdin.flush()
        proc.stdout.readline()
    finally:
        proc.terminate()
        proc.wait(timeout=5)


def test_coding_agent_context_and_preferred_assistant(isolated_env: tuple[Path, Path]) -> None:
    paper, cfg_dir = isolated_env
    (paper / "pyproject.toml").write_text('[project]\nname = "demo"\ndependencies = ["matplotlib", "pandas"]\n', encoding="utf-8")
    (paper / "code" / "pipeline").mkdir(parents=True)
    (paper / "code" / "figlib.py").write_text("def export(fig, label): pass\n", encoding="utf-8")
    (paper / "code" / "pipeline" / "analyze.py").write_text("x = 1\n", encoding="utf-8")
    (paper / "data" / "processed").mkdir(parents=True)
    (paper / "data" / "processed" / "summary.csv").write_text("a,b\n1,2\n", encoding="utf-8")
    (paper / "manuscript.qmd").write_text(
        "# Results\n\n"
        "::: {#fig-demo}\n"
        "```{python}\n"
        "#| label: fig-demo\n"
        "export(fig, 'fig-demo')\n"
        "```\n"
        ":::\n",
        encoding="utf-8",
    )

    compiled = agents.compile_agent("coder", paper)
    assert compiled["access"] == "edit"
    assert compiled["qmd_code_only"] is True
    assert compiled["preferred_assistant"] is None
    assert "Active Scriptorium Agent: Coding Agent" in compiled["instructions"]
    assert "### Scientific Coding" in compiled["instructions"]
    assert "### Paper Code Environment" in compiled["instructions"]
    assert "code/figlib.py" in compiled["instructions"]
    assert "code/pipeline/analyze.py" in compiled["instructions"]
    assert "data/processed/summary.csv" in compiled["instructions"]
    assert "### Paper Figure Cells" in compiled["instructions"]
    assert "fig-demo" in compiled["instructions"]
    assert "[exports]" in compiled["instructions"]
    assert "Quarto Code-Block Scope" in compiled["instructions"]
    assert "scriptorium fig show" in compiled["instructions"]

    # Alias normalization + extends inheritance + invalid preferred_assistant reporting
    personal = cfg_dir / "agents"
    personal.mkdir(parents=True)
    (personal / "codex-coder.md").write_text(
        "---\nname: Codex Coder\nextends: coder\npreferred_assistant: codex\n---\nPrefer fast pytest loops.\n",
        encoding="utf-8",
    )
    (personal / "agy-coder.md").write_text(
        "---\nname: Antigravity Coder\nextends: coder\npreferred_assistant: antigravity\n---\n",
        encoding="utf-8",
    )
    (personal / "child-coder.md").write_text(
        "---\nname: Child Coder\nextends: codex-coder\n---\n",
        encoding="utf-8",
    )
    (personal / "bad-harness.md").write_text(
        "---\nname: Bad Harness\npreferred_assistant: unknown-cli\n---\n",
        encoding="utf-8",
    )

    assert agents.get_agent("codex-coder", paper)["preferred_assistant"] == "chatgpt"
    assert agents.get_agent("codex-coder", paper)["qmd_code_only"] is True
    assert agents.get_agent("agy-coder", paper)["preferred_assistant"] == "gemini"
    assert agents.get_agent("child-coder", paper)["preferred_assistant"] == "chatgpt"
    assert agents.compile_agent("codex-coder", paper)["preferred_assistant"] == "chatgpt"

    info = agents.list_agents(paper)
    bad = next(a for a in info["agents"] if a["key"] == "bad-harness")
    assert bad["problem"] and "preferred_assistant" in bad["problem"]


def test_fig_show_cli_extracts_only_code_blocks(isolated_env: tuple[Path, Path], capsys: pytest.CaptureFixture[str]) -> None:
    paper, _ = isolated_env
    (paper / "sections").mkdir()
    (paper / "sections" / "_results.qmd").write_text(
        "```{python}\n"
        "from figlib import load, size, export\n"
        "```\n"
        "\n"
        "Long manuscript prose that should never be sent to the coding agent.\n"
        "Another prose sentence about molecular dynamics.\n"
        "\n"
        "::: {#fig-demo}\n"
        "```{python}\n"
        "#| label: fig-demo\n"
        "fig, ax = plt.subplots(figsize=size('single'))\n"
        "export(fig, 'fig-demo')\n"
        "```\n"
        ":::\n",
        encoding="utf-8",
    )

    # All cells, zero prose
    capsys.readouterr()
    assert cli.main(["fig", "show", "sections/_results.qmd"]) == 0
    out = capsys.readouterr().out
    assert "from figlib import load, size, export" in out
    assert "L10: #| label: fig-demo" in out
    assert "Long manuscript prose" not in out
    assert "omitted 6 non-code lines" in out

    # Single label with --no-setup + --json
    assert cli.main(["fig", "show", "sections/_results.qmd", "fig-demo", "--no-setup", "--json"]) == 0
    payload = json.loads(capsys.readouterr().out)
    assert len(payload["cells"]) == 1
    assert payload["cells"][0]["label"] == "fig-demo"
    assert payload["cells"][0]["start"] == 9
    assert payload["cells"][0]["end"] == 13
    assert "Long manuscript prose" not in json.dumps(payload)

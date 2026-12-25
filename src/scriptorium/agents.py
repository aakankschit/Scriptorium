"""Model-agnostic custom writing agents and reusable scientific writing rulesets.

    scriptorium agent [--json]                         list all agents and their origins
    scriptorium agent rules [--json]                   list all reusable writing rulesets
    scriptorium agent show KEY [--json]                inspect one agent's resolved settings and instructions
    scriptorium agent prompt KEY [--compact] [--json]  print the compiled standing prompt for this paper
    scriptorium agent new KEY [--from OTHER] [--scope personal|paper] [--replace]
                                                       create a custom agent file
    scriptorium agent remove KEY [--scope personal|paper]
                                                       delete a personal or per-paper agent file
    scriptorium agent validate [--json]                check every agent and ruleset for errors

Agents and rulesets are plain Markdown files with YAML frontmatter, resolved in three
tiers (highest precedence first):

  1. paper:    <paper>/agents/ and <paper>/rules/ (configurable via agents_dir / rules_dir)
  2. personal: ~/.config/scriptorium/agents/ and ~/.config/scriptorium/rules/
  3. shipped:  Scriptorium's built-in starter set (src/scriptorium/builtin/)

A broken file is never silently dropped from listings: it appears with a human-readable
`problem` explaining what needs fixing.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any

from . import config as kitconfig

KEY = re.compile(r"[a-z0-9][a-z0-9_-]*")
FRONTMATTER_RE = re.compile(r"\A---[ \t]*\r?\n(.*?)\r?\n---[ \t]*(?:\r?\n|\Z)", re.S)

DEFAULT_AGENT = "general"
ACCESS_LEVELS = ("read-only", "propose-only", "edit")
PREFERRED_ASSISTANTS = ("claude", "chatgpt", "gemini", "local")
ASSISTANT_ALIASES = {
    "claude": "claude",
    "claude-code": "claude",
    "chatgpt": "chatgpt",
    "codex": "chatgpt",
    "gemini": "gemini",
    "antigravity": "gemini",
    "agy": "gemini",
    "local": "local",
    "ollama": "local",
}
CONTEXT_KINDS = ("journal", "outline", "bib_keys", "code_env", "figures")
CHECK_KINDS = ("citations", "one_sentence_per_line", "ai_tells", "todos", "python_syntax", "figure_cells")
SCOPES = ("personal", "paper")

STANDARD_BUDGET = {"style_guide": 12_000, "outline": 4_000, "bib_keys": 3_000, "code_env": 3_000, "figures": 3_000}
COMPACT_BUDGET = {"style_guide": 4_000, "outline": 1_500, "bib_keys": 800, "code_env": 1_200, "figures": 1_200}

AGENT_TEMPLATE = """\
---
name: {name}
description: Custom scientific writing agent.
rules:
  - scientific-writing
use_paper_style_guide: true
access: propose-only
context:
  - journal
  - outline
  - bib_keys
checks:
  - citations
  - one_sentence_per_line
  - ai_tells
---

Describe this agent's role, procedure, and output expectations here.
"""

RULE_TEMPLATE = """\
---
name: {name}
description: Custom scientific writing ruleset.
banned_phrases: []
---

## Rules
- Add concrete, verifiable writing guidelines here.
"""


# ---------------------------------------------------------------------------
# Parsing & validation helpers
# ---------------------------------------------------------------------------

def parse_markdown(text: str) -> tuple[dict[str, Any], str]:
    """Split optional YAML frontmatter (`--- ... ---`) from a Markdown body.

    Raises ValueError on unclosed or invalid YAML frontmatter, or if the
    frontmatter does not parse to a mapping.
    """
    stripped = text.lstrip("\ufeff")
    if not stripped.startswith("---"):
        return {}, stripped.strip()
    # A leading line that is just `---` starts frontmatter; anything else (e.g. `----`) is plain Markdown.
    first_nl = stripped.find("\n")
    first_line = stripped if first_nl < 0 else stripped[:first_nl]
    if first_line.strip() != "---":
        return {}, stripped.strip()
    m = FRONTMATTER_RE.match(stripped)
    if not m:
        raise ValueError("unclosed YAML frontmatter (expected a closing `---` line)")
    import yaml
    try:
        meta = yaml.safe_load(m.group(1))
    except yaml.YAMLError as e:
        raise ValueError(f"invalid YAML frontmatter ({e})") from e
    if meta is None:
        meta = {}
    if not isinstance(meta, dict):
        raise ValueError("YAML frontmatter must be a key/value mapping")
    body = stripped[m.end():].strip()
    return meta, body


def _title_from_key(key: str) -> str:
    return " ".join(part.capitalize() for part in re.split(r"[-_]+", key) if part)


def _str_list(value: Any, field: str) -> list[str]:
    if value is None:
        return []
    if not isinstance(value, list) or any(not isinstance(item, str) or not item.strip() for item in value):
        raise ValueError(f"`{field}` must be a list of non-empty strings")
    return [item.strip() for item in value]


def _validate_key(key: str, kind: str = "agent") -> str:
    if not isinstance(key, str) or not KEY.fullmatch(key):
        raise SystemExit(
            f"error: {kind} key {key!r} must use lowercase letters, digits, hyphens, or underscores "
            f"(starting with a letter or digit)"
        )
    return key


def _clip_text(text: str, limit: int, note: str) -> tuple[str, bool]:
    if len(text) <= limit:
        return text, False
    cut = text[:limit].rstrip()
    return f"{cut}\n\n{note}", True


# ---------------------------------------------------------------------------
# Rulesets
# ---------------------------------------------------------------------------

def load_rule_file(path: Path, origin: str) -> dict[str, Any]:
    """Read and validate one ruleset Markdown file. Never raises; errors go in `problem`."""
    key = path.stem
    base: dict[str, Any] = {
        "key": key,
        "name": _title_from_key(key),
        "description": "",
        "banned_phrases": [],
        "body": "",
        "origin": origin,
        "source": str(path),
        "problem": None,
    }
    if not KEY.fullmatch(key):
        base["problem"] = f"filename `{path.name}` is not a valid ruleset key (use lowercase letters, digits, `-`, `_`)"
        return base
    try:
        text = path.read_text(encoding="utf-8")
    except OSError as e:
        base["problem"] = f"cannot be read ({e})"
        return base
    try:
        meta, body = parse_markdown(text)
    except ValueError as e:
        base["problem"] = str(e)
        return base

    problems: list[str] = []
    name = meta.get("name")
    if name is not None:
        if isinstance(name, str) and name.strip():
            base["name"] = name.strip()
        else:
            problems.append("`name` must be a non-empty string")

    desc = meta.get("description")
    if desc is not None:
        if isinstance(desc, str):
            base["description"] = desc.strip()
        else:
            problems.append("`description` must be a string")

    try:
        phrases = _str_list(meta.get("banned_phrases"), "banned_phrases")
    except ValueError as e:
        problems.append(str(e))
        phrases = []
    else:
        for pat in phrases:
            try:
                re.compile(pat, re.I)
            except re.error as e:
                problems.append(f"invalid regex in `banned_phrases` ({pat!r}: {e})")
    base["banned_phrases"] = phrases
    base["body"] = body
    if problems:
        base["problem"] = "; ".join(problems)
    return base


def _scan_dir(folder: Path, origin: str, loader) -> list[dict[str, Any]]:
    if not folder.is_dir():
        return []
    return [loader(p, origin) for p in sorted(folder.glob("*.md")) if p.is_file()]


def list_rules(start: Path | None = None) -> dict[str, Any]:
    """All writing rulesets in precedence order (paper > personal > shipped)."""
    cfg = kitconfig.load(start, strict=False)
    repo = Path(cfg["repo"])
    folders = {
        "paper": str(kitconfig.paper_rules_dir(repo, cfg)),
        "personal": str(kitconfig.personal_rules_dir()),
        "shipped": str(kitconfig.BUILTIN_RULES),
    }
    tiers = [
        ("shipped", kitconfig.BUILTIN_RULES),
        ("personal", kitconfig.personal_rules_dir()),
        ("paper", kitconfig.paper_rules_dir(repo, cfg)),
    ]
    by_key: dict[str, dict[str, Any]] = {}
    overrides: dict[str, list[str]] = {}
    for origin, folder in tiers:
        for item in _scan_dir(folder, origin, load_rule_file):
            k = item["key"]
            if k in by_key:
                overrides.setdefault(k, []).append(by_key[k]["origin"])
            by_key[k] = item

    rules = []
    for k in sorted(by_key):
        entry = dict(by_key[k])
        if k in overrides:
            entry["overrides"] = overrides[k]
        rules.append(entry)
    return {"rules": rules, "folders": folders}


# ---------------------------------------------------------------------------
# Agents
# ---------------------------------------------------------------------------

def load_agent_file(path: Path, origin: str) -> dict[str, Any]:
    """Read and validate one agent Markdown file (before `extends` resolution)."""
    key = path.stem
    raw: dict[str, Any] = {
        "key": key,
        "name": _title_from_key(key),
        "description": "",
        "extends": None,
        "rules": [],
        "use_paper_style_guide": True,
        "qmd_code_only": False,
        "access": "edit",
        "context": [],
        "checks": [],
        "preferred_assistant": None,
        "recommended_effort": None,
        "workflow": None,
        "body": "",
        "origin": origin,
        "source": str(path),
        "problem": None,
        "_explicit": set(),
    }
    if not KEY.fullmatch(key):
        raw["problem"] = f"filename `{path.name}` is not a valid agent key (use lowercase letters, digits, `-`, `_`)"
        return raw
    try:
        text = path.read_text(encoding="utf-8")
    except OSError as e:
        raw["problem"] = f"cannot be read ({e})"
        return raw
    try:
        meta, body = parse_markdown(text)
    except ValueError as e:
        raw["problem"] = str(e)
        return raw

    problems: list[str] = []
    explicit: set[str] = set()

    if "name" in meta:
        explicit.add("name")
        if isinstance(meta["name"], str) and meta["name"].strip():
            raw["name"] = meta["name"].strip()
        else:
            problems.append("`name` must be a non-empty string")

    if "description" in meta:
        explicit.add("description")
        if isinstance(meta["description"], str):
            raw["description"] = meta["description"].strip()
        else:
            problems.append("`description` must be a string")

    if "extends" in meta and meta["extends"] is not None:
        explicit.add("extends")
        if isinstance(meta["extends"], str) and KEY.fullmatch(meta["extends"].strip()):
            raw["extends"] = meta["extends"].strip()
        else:
            problems.append("`extends` must be a valid agent key string")

    if "rules" in meta:
        explicit.add("rules")
        try:
            raw["rules"] = _str_list(meta["rules"], "rules")
        except ValueError as e:
            problems.append(str(e))

    if "use_paper_style_guide" in meta:
        explicit.add("use_paper_style_guide")
        if isinstance(meta["use_paper_style_guide"], bool):
            raw["use_paper_style_guide"] = meta["use_paper_style_guide"]
        else:
            problems.append("`use_paper_style_guide` must be true or false")

    if "qmd_code_only" in meta:
        explicit.add("qmd_code_only")
        if isinstance(meta["qmd_code_only"], bool):
            raw["qmd_code_only"] = meta["qmd_code_only"]
        else:
            problems.append("`qmd_code_only` must be true or false")

    if "access" in meta:
        explicit.add("access")
        if isinstance(meta["access"], str) and meta["access"].strip() in ACCESS_LEVELS:
            raw["access"] = meta["access"].strip()
        else:
            problems.append(f"`access` must be one of: {', '.join(ACCESS_LEVELS)}")

    if "context" in meta:
        explicit.add("context")
        try:
            ctx = _str_list(meta["context"], "context")
            unknown = [c for c in ctx if c not in CONTEXT_KINDS]
            if unknown:
                problems.append(
                    f"unknown `context` item(s): {', '.join(unknown)} "
                    f"(allowed: {', '.join(CONTEXT_KINDS)})"
                )
            else:
                raw["context"] = ctx
        except ValueError as e:
            problems.append(str(e))

    if "checks" in meta:
        explicit.add("checks")
        try:
            chks = _str_list(meta["checks"], "checks")
            unknown = [c for c in chks if c not in CHECK_KINDS]
            if unknown:
                problems.append(
                    f"unknown `checks` item(s): {', '.join(unknown)} "
                    f"(allowed: {', '.join(CHECK_KINDS)})"
                )
            else:
                raw["checks"] = chks
        except ValueError as e:
            problems.append(str(e))

    if "preferred_assistant" in meta and meta["preferred_assistant"] is not None:
        explicit.add("preferred_assistant")
        raw_pref = meta["preferred_assistant"]
        if isinstance(raw_pref, str) and raw_pref.strip().lower() in ASSISTANT_ALIASES:
            raw["preferred_assistant"] = ASSISTANT_ALIASES[raw_pref.strip().lower()]
        else:
            problems.append(
                f"`preferred_assistant` must be one of: {', '.join(PREFERRED_ASSISTANTS)} "
                f"(or alias: codex, antigravity, ollama)"
            )

    if "recommended_effort" in meta and meta["recommended_effort"] is not None:
        explicit.add("recommended_effort")
        if isinstance(meta["recommended_effort"], str) and meta["recommended_effort"].strip():
            raw["recommended_effort"] = meta["recommended_effort"].strip()
        else:
            problems.append("`recommended_effort` must be a non-empty string")

    if "workflow" in meta and meta["workflow"] is not None:
        explicit.add("workflow")
        wf = meta["workflow"]
        if not isinstance(wf, list) or not wf or any(not isinstance(s, dict) for s in wf):
            problems.append("`workflow` must be a non-empty list of stage mappings")
        else:
            for i, stage in enumerate(wf, 1):
                if not isinstance(stage.get("id"), str) or not KEY.fullmatch(stage["id"]):
                    problems.append(f"workflow stage {i} needs a valid `id`")
                if not isinstance(stage.get("title"), str) or not stage["title"].strip():
                    problems.append(f"workflow stage {i} needs a `title`")
                if "agent" in stage and (not isinstance(stage["agent"], str) or not KEY.fullmatch(stage["agent"])):
                    problems.append(f"workflow stage {i} has an invalid `agent` key")
            raw["workflow"] = wf

    raw["body"] = body
    raw["_explicit"] = explicit
    if problems:
        raw["problem"] = "; ".join(problems)
    return raw


def _public_agent(a: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in a.items() if not k.startswith("_")}


def _resolve_agent(
    key: str,
    raw_map: dict[str, dict[str, Any]],
    rules_map: dict[str, dict[str, Any]],
    seen: list[str] | None = None,
) -> dict[str, Any]:
    """Resolve `extends` inheritance and validate ruleset references for one agent."""
    entry = dict(raw_map[key])
    explicit: set[str] = set(entry.get("_explicit") or ())
    chain = list(seen or [])
    if key in chain:
        entry["problem"] = f"`extends` forms a cycle: {' -> '.join([*chain, key])}"
        return entry
    chain.append(key)

    parent_key = entry.get("extends")
    if parent_key and not entry.get("problem"):
        if parent_key not in raw_map:
            entry["problem"] = f"`extends` names unknown agent {parent_key!r}"
            return entry
        parent = _resolve_agent(parent_key, raw_map, rules_map, chain)
        if parent.get("problem"):
            entry["problem"] = f"parent agent {parent_key!r} has an error: {parent['problem']}"
            return entry
        for field in (
            "description",
            "rules",
            "use_paper_style_guide",
            "qmd_code_only",
            "access",
            "context",
            "checks",
            "preferred_assistant",
            "recommended_effort",
            "workflow",
        ):
            if field not in explicit:
                entry[field] = list(parent[field]) if isinstance(parent[field], list) else parent[field]
        parent_body = (parent.get("body") or "").strip()
        child_body = (entry.get("body") or "").strip()
        if parent_body and child_body:
            entry["body"] = f"{parent_body}\n\n{child_body}"
        elif parent_body:
            entry["body"] = parent_body

    # Validate referenced rulesets (do not mask an existing parse/extends problem).
    if not entry.get("problem"):
        rule_problems: list[str] = []
        for rk in entry.get("rules") or []:
            rule = rules_map.get(rk)
            if rule is None:
                rule_problems.append(f"unknown ruleset {rk!r}")
            elif rule.get("problem"):
                rule_problems.append(f"ruleset {rk!r} has an error: {rule['problem']}")
        if rule_problems:
            entry["problem"] = "; ".join(rule_problems)
    return entry


def list_agents(start: Path | None = None) -> dict[str, Any]:
    """All agents and rulesets visible for the paper, with origins, overrides, and problems."""
    cfg = kitconfig.load(start, strict=False)
    repo = Path(cfg["repo"])
    rules_info = list_rules(start)
    rules_map = {r["key"]: r for r in rules_info["rules"]}

    folders = {
        "paper": str(kitconfig.paper_agents_dir(repo, cfg)),
        "personal": str(kitconfig.personal_agents_dir()),
        "shipped": str(kitconfig.BUILTIN_AGENTS),
    }
    tiers = [
        ("shipped", kitconfig.BUILTIN_AGENTS),
        ("personal", kitconfig.personal_agents_dir()),
        ("paper", kitconfig.paper_agents_dir(repo, cfg)),
    ]
    raw_map: dict[str, dict[str, Any]] = {}
    overrides: dict[str, list[str]] = {}
    for origin, folder in tiers:
        for item in _scan_dir(folder, origin, load_agent_file):
            k = item["key"]
            if k in raw_map:
                overrides.setdefault(k, []).append(raw_map[k]["origin"])
            raw_map[k] = item

    # Sort with `general` first, then built-in writing/coding agents, then alphabetical.
    order = {"general": 0, "drafter": 1, "critic": 2, "reviewer": 3, "coder": 4, "section-workflow": 5}
    resolved_list: list[dict[str, Any]] = []
    for k in sorted(raw_map, key=lambda name: (order.get(name, 100), name)):
        res = _public_agent(_resolve_agent(k, raw_map, rules_map))
        if k in overrides:
            res["overrides"] = overrides[k]
        resolved_list.append(res)

    paper_default = cfg.get("agent") if isinstance(cfg.get("agent"), str) and cfg.get("agent") else None
    return {
        "agents": resolved_list,
        "rules": rules_info["rules"],
        "folders": folders,
        "rules_folders": rules_info["folders"],
        "paper_agent": paper_default,
        "style_guide": cfg.get("style_guide"),
    }


def get_agent(key: str, start: Path | None = None) -> dict[str, Any]:
    """Return one resolved agent by key, or exit with a clear error."""
    info = list_agents(start)
    agent = next((a for a in info["agents"] if a["key"] == key), None)
    if agent is None:
        known = ", ".join(a["key"] for a in info["agents"])
        raise SystemExit(f"error: no agent {key!r} (available: {known})")
    if agent.get("problem"):
        raise SystemExit(f"error: agent {key!r} cannot be used: {agent['problem']}")
    return agent


# ---------------------------------------------------------------------------
# Context packaging & prompt compilation
# ---------------------------------------------------------------------------

def _resolve_style_guide(repo: Path, setting: str | None) -> tuple[Path | None, str | None, str | None]:
    """Return (path, text, warning) for the paper's `style_guide` setting."""
    if not setting or not isinstance(setting, str) or not setting.strip():
        return None, None, None
    p = Path(setting.strip()).expanduser()
    if not p.is_absolute():
        p = repo / p
    if not p.is_file():
        return p, None, f"style_guide {setting!r} was not found at {p}"
    try:
        return p, p.read_text(encoding="utf-8").strip(), None
    except OSError as e:
        return p, None, f"style_guide {p} could not be read ({e})"


def _journal_context(cfg: dict[str, Any]) -> str | None:
    jp = cfg.get("journal_profile") or {}
    key = cfg.get("journal")
    name = jp.get("full_name") or jp.get("name") or key
    if not name:
        return None
    parts = [f"Target journal: {name}"]
    short = jp.get("short_name")
    if short and short != name:
        parts.append(f"({short})")
    publisher = jp.get("publisher")
    if publisher:
        parts.append(f"— {publisher}")
    return " ".join(parts)


def _outline_context(repo: Path, limit: int) -> str | None:
    path = repo / "_outline.qmd"
    if not path.is_file():
        return None
    try:
        text = path.read_text(encoding="utf-8").strip()
    except OSError:
        return None
    if not text:
        return None
    clipped, _ = _clip_text(text, limit, "(Outline truncated; read `_outline.qmd` directly for the remainder.)")
    return f"### Paper Outline (`_outline.qmd`)\n{clipped}"


def _bib_keys_context(cfg: dict[str, Any], limit: int) -> str | None:
    from . import refs
    try:
        idx = refs.index(cfg)
    except Exception:
        return None
    entries = idx.get("entries") or []
    keys = sorted({e["key"] for e in entries if e.get("key")})
    if not keys:
        return None
    joined = ", ".join(keys)
    if len(joined) <= limit:
        return f"### Valid Citation Keys ({len(keys)} in bibliography)\n{joined}"
    shown: list[str] = []
    used = 0
    for k in keys:
        step = len(k) + (2 if shown else 0)
        if used + step > limit:
            break
        shown.append(k)
        used += step
    remaining = len(keys) - len(shown)
    return (
        f"### Valid Citation Keys (first {len(shown)} of {len(keys)}; grep the `.bib` file for the remaining {remaining})\n"
        + ", ".join(shown)
    )


def _code_env_context(repo: Path, cfg: dict[str, Any], limit: int) -> str | None:
    """Summarize the paper's Python interpreter, pyproject.toml, and `code/` tree."""
    lines: list[str] = []
    python = cfg.get("python")
    if python:
        lines.append(f"- Configured Python: `{python}`")
    pyproject = repo / "pyproject.toml"
    if pyproject.is_file():
        try:
            text = pyproject.read_text(encoding="utf-8").strip()
        except OSError:
            text = ""
        if text:
            clipped_py, _ = _clip_text(text, max(400, limit // 2), "# (pyproject.toml truncated)")
            lines.append("```toml\n# pyproject.toml\n" + clipped_py + "\n```")
    code_dir = repo / "code"
    if code_dir.is_dir():
        files: list[str] = []
        for p in sorted(code_dir.rglob("*")):
            if not p.is_file():
                continue
            rel = p.relative_to(repo)
            if any(part.startswith(".") or part == "__pycache__" for part in rel.parts):
                continue
            files.append(rel.as_posix())
        if files:
            shown = files[:40]
            more = f" (+{len(files) - len(shown)} more)" if len(files) > len(shown) else ""
            lines.append("- Paper code files: " + ", ".join(f"`{f}`" for f in shown) + more)
    data_proc = repo / "data" / "processed"
    if data_proc.is_dir():
        tables = sorted(
            p.relative_to(repo).as_posix()
            for p in data_proc.iterdir()
            if p.is_file() and not p.name.startswith(".")
        )
        if tables:
            shown = tables[:20]
            more = f" (+{len(tables) - len(shown)} more)" if len(tables) > len(shown) else ""
            lines.append("- Processed data tables: " + ", ".join(f"`{t}`" for t in shown) + more)
    if not lines:
        return None
    body, _ = _clip_text("\n".join(lines), limit, "(Code environment summary truncated.)")
    return f"### Paper Code Environment\n{body}"


def _figures_context(repo: Path, cfg: dict[str, Any], limit: int) -> str | None:
    """Inventory executable code/figure cells across `.qmd` sources and journal figure specs."""
    from . import cells as qmdcells
    from . import project

    lines: list[str] = []
    fig_prof = (cfg.get("journal_profile") or {}).get("figure") or {}
    specs: list[str] = []
    if fig_prof.get("single_column_cm"):
        specs.append(f"single-column {fig_prof['single_column_cm']} cm")
    if fig_prof.get("double_column_cm"):
        specs.append(f"double-column {fig_prof['double_column_cm']} cm")
    if fig_prof.get("dpi"):
        specs.append(f"min {fig_prof['dpi']} dpi")
    if specs:
        lines.append("- Journal figure specs: " + ", ".join(specs))
    max_s = (cfg.get("figures") or {}).get("max_cell_seconds")
    if max_s:
        lines.append(f"- Fast-cell target: <= {max_s}s per cell (`scriptorium fig run FILE LABEL`)")

    candidates: list[Path] = []
    root = project.find_root(repo=repo)
    if root:
        candidates = project.walk_includes(repo / root, resolve=True)
    for top in sorted(repo.glob("*.qmd")):
        if not top.name.startswith("_"):
            for p in project.walk_includes(top, resolve=True):
                if p not in candidates:
                    candidates.append(p)
    if not candidates:
        candidates = sorted(
            p.resolve()
            for p in repo.rglob("*.qmd")
            if not any(part.startswith(".") for part in p.relative_to(repo).parts)
        )

    cell_rows: list[str] = []
    seen: set[Path] = set()
    for p in candidates:
        if not p.is_file() or p in seen:
            continue
        seen.add(p)
        try:
            rel = p.relative_to(repo.resolve()).as_posix()
        except ValueError:
            rel = p.name
        for c in qmdcells.cells(p):
            kind = "setup" if c.is_setup else (c.label or "(unlabelled)")
            exported = ""
            if c.label and c.label.startswith("fig-") and c.lang == "python":
                exported = " [exports]" if "export(" in c.source else " [no export()]"
            cell_rows.append(f"- `{rel}:{c.start}-{c.end}` `{c.lang}` `{kind}`{exported}")

    if cell_rows:
        lines.append("Executable cells:")
        lines.extend(cell_rows)
    if not lines:
        return None
    body, _ = _clip_text("\n".join(lines), limit, "(Figure cell inventory truncated; run `scriptorium fig list FILE`.)")
    return f"### Paper Figure Cells\n{body}"


def compile_agent(key: str = DEFAULT_AGENT, start: Path | None = None, *, compact: bool = False) -> dict[str, Any]:
    """Compile an agent's standing instructions, rulesets, context, and guardrails for a paper.

    The returned `instructions` string contains the agent role, active writing rules,
    paper style guide, and packaged context—ready to be appended after Scriptorium's
    base `appPrompt(tools)`.
    """
    cfg = kitconfig.load(start, strict=False)
    repo = Path(cfg["repo"])
    info = list_agents(start)
    agent = next((a for a in info["agents"] if a["key"] == key), None)
    if agent is None:
        known = ", ".join(a["key"] for a in info["agents"])
        raise SystemExit(f"error: no agent {key!r} (available: {known})")
    if agent.get("problem"):
        raise SystemExit(f"error: agent {key!r} cannot be used: {agent['problem']}")

    rules_map = {r["key"]: r for r in info["rules"]}
    budget = COMPACT_BUDGET if compact else STANDARD_BUDGET
    warnings: list[str] = []
    sections: list[str] = []
    banned_phrases: list[str] = []
    used_rules: list[dict[str, Any]] = []

    body = (agent.get("body") or "").strip()
    if body:
        sections.append(f"## Active Scriptorium Agent: {agent['name']}\n\n{body}")

    # Rulesets
    rule_blocks: list[str] = []
    for rk in agent.get("rules") or []:
        r = rules_map[rk]
        used_rules.append({"key": r["key"], "name": r["name"], "origin": r["origin"], "source": r["source"]})
        phrases = r.get("banned_phrases") or []
        for p in phrases:
            if p not in banned_phrases:
                banned_phrases.append(p)
        block_lines = [f"### {r['name']}"]
        if r.get("body"):
            block_lines.append(r["body"])
        if phrases:
            block_lines.append("Avoid these phrases/patterns: " + ", ".join(f"`{p}`" for p in phrases) + ".")
        rule_blocks.append("\n\n".join(block_lines))

    if rule_blocks:
        sections.append("## Writing Rules\n\n" + "\n\n".join(rule_blocks))

    # Paper-level style guide
    style_path_str: str | None = None
    if agent.get("use_paper_style_guide"):
        sg_path, sg_text, sg_warn = _resolve_style_guide(repo, cfg.get("style_guide"))
        if sg_warn:
            warnings.append(sg_warn)
        elif sg_text:
            style_path_str = str(sg_path)
            clipped, was_clipped = _clip_text(
                sg_text,
                budget["style_guide"],
                f"(Style guide truncated; read `{sg_path}` for the full guide.)",
            )
            if was_clipped:
                warnings.append(f"style_guide {sg_path} was truncated to fit context budget")
            sections.append(f"## Paper Style Guide\n\n{clipped}")

    # Packaged paper context
    ctx_blocks: list[str] = []
    requested_ctx = agent.get("context") or []
    if "journal" in requested_ctx:
        j = _journal_context(cfg)
        if j:
            ctx_blocks.append(j)
    if "outline" in requested_ctx:
        o = _outline_context(repo, budget["outline"])
        if o:
            ctx_blocks.append(o)
    if "bib_keys" in requested_ctx:
        b = _bib_keys_context(cfg, budget["bib_keys"])
        if b:
            ctx_blocks.append(b)
    if "code_env" in requested_ctx:
        ce = _code_env_context(repo, cfg, budget["code_env"])
        if ce:
            ctx_blocks.append(ce)
    if "figures" in requested_ctx:
        fc = _figures_context(repo, cfg, budget["figures"])
        if fc:
            ctx_blocks.append(fc)
    if ctx_blocks:
        sections.append("## Paper Context\n\n" + "\n\n".join(ctx_blocks))

    if agent.get("qmd_code_only"):
        sections.append(
            "## Quarto Code-Block Scope (Token-Saving Rule)\n\n"
            "- Never read full `.qmd` files; skip manuscript prose.\n"
            "- When editing a figure or code cell, rely on the code block supplied in `<scriptorium-context>`, "
            "run `scriptorium fig show FILE [LABEL]` to inspect only the code blocks in a `.qmd` file with exact line numbers, "
            "or pass explicit line ranges (`offset`/`limit` or `start_line`/`end_line`) strictly within a code cell from Paper Figure Cells.\n"
            "- Leave moving code blocks between sections or editing manuscript prose to writing agents."
        )

    return {
        "key": agent["key"],
        "name": agent["name"],
        "description": agent["description"],
        "origin": agent["origin"],
        "source": agent["source"],
        "access": agent["access"],
        "qmd_code_only": agent["qmd_code_only"],
        "checks": agent["checks"],
        "banned_phrases": banned_phrases,
        "preferred_assistant": agent["preferred_assistant"],
        "recommended_effort": agent["recommended_effort"],
        "instructions": "\n\n".join(sections).strip(),
        "rules": used_rules,
        "style_guide": style_path_str,
        "warnings": warnings,
        "compact": compact,
    }


# ---------------------------------------------------------------------------
# Creating, saving & removing custom agents and rulesets
# ---------------------------------------------------------------------------

def _target_dir(kind: str, scope: str, start: Path | None) -> Path:
    if scope not in SCOPES:
        raise SystemExit(f"error: scope must be one of: {', '.join(SCOPES)}")
    if scope == "personal":
        return kitconfig.personal_agents_dir() if kind == "agent" else kitconfig.personal_rules_dir()
    cfg = kitconfig.load(start, strict=False)
    repo = Path(cfg["repo"])
    return kitconfig.paper_agents_dir(repo, cfg) if kind == "agent" else kitconfig.paper_rules_dir(repo, cfg)


def create_agent(
    key: str,
    *,
    scope: str = "personal",
    from_key: str | None = None,
    content: str | None = None,
    replace: bool = False,
    start: Path | None = None,
) -> dict[str, Any]:
    """Create (or duplicate) a custom agent Markdown file in personal or paper scope."""
    _validate_key(key, "agent")
    folder = _target_dir("agent", scope, start)
    dest = folder / f"{key}.md"
    if dest.exists() and not replace:
        raise SystemExit(f"error: agent {key!r} already exists at {dest} (use --replace to overwrite)")

    if content is not None:
        text = content
    elif from_key is not None:
        source_agent = get_agent(from_key, start)
        raw_text = Path(source_agent["source"]).read_text(encoding="utf-8")
        meta, body = parse_markdown(raw_text)
        meta["name"] = _title_from_key(key)
        import yaml
        front = yaml.safe_dump(meta, sort_keys=False, allow_unicode=True).strip()
        text = f"---\n{front}\n---\n\n{body}\n" if body else f"---\n{front}\n---\n"
    else:
        text = AGENT_TEMPLATE.format(name=_title_from_key(key))

    # Validate before writing if custom content was supplied.
    try:
        parse_markdown(text)
    except ValueError as e:
        raise SystemExit(f"error: agent file is not valid: {e}") from e

    folder.mkdir(parents=True, exist_ok=True)
    dest.write_text(text, encoding="utf-8")
    loaded = load_agent_file(dest, scope)
    return {"key": key, "scope": scope, "source": str(dest), "agent": _public_agent(loaded)}


def remove_agent(key: str, *, scope: str = "personal", start: Path | None = None) -> dict[str, Any]:
    """Delete a custom agent from personal or paper scope (built-in agents cannot be removed)."""
    _validate_key(key, "agent")
    folder = _target_dir("agent", scope, start)
    target = folder / f"{key}.md"
    if not target.exists():
        raise SystemExit(f"error: no {scope} agent {key!r} at {target}")
    target.unlink()
    return {"key": key, "scope": scope, "removed": str(target)}


def save_rule(
    key: str,
    content: str | None = None,
    *,
    scope: str = "personal",
    replace: bool = False,
    start: Path | None = None,
) -> dict[str, Any]:
    """Create or update a custom ruleset Markdown file."""
    _validate_key(key, "ruleset")
    folder = _target_dir("rule", scope, start)
    dest = folder / f"{key}.md"
    if dest.exists() and not replace:
        raise SystemExit(f"error: ruleset {key!r} already exists at {dest} (use --replace to overwrite)")
    text = content if content is not None else RULE_TEMPLATE.format(name=_title_from_key(key))
    try:
        parse_markdown(text)
    except ValueError as e:
        raise SystemExit(f"error: ruleset file is not valid: {e}") from e
    folder.mkdir(parents=True, exist_ok=True)
    dest.write_text(text, encoding="utf-8")
    loaded = load_rule_file(dest, scope)
    return {"key": key, "scope": scope, "source": str(dest), "rule": loaded}


def remove_rule(key: str, *, scope: str = "personal", start: Path | None = None) -> dict[str, Any]:
    """Delete a custom ruleset from personal or paper scope."""
    _validate_key(key, "ruleset")
    folder = _target_dir("rule", scope, start)
    target = folder / f"{key}.md"
    if not target.exists():
        raise SystemExit(f"error: no {scope} ruleset {key!r} at {target}")
    target.unlink()
    return {"key": key, "scope": scope, "removed": str(target)}


def validate_all(start: Path | None = None) -> dict[str, Any]:
    """Return every validation problem across agents and rulesets."""
    info = list_agents(start)
    problems: list[dict[str, str]] = []
    for r in info["rules"]:
        if r.get("problem"):
            problems.append({"kind": "rule", "key": r["key"], "origin": r["origin"], "source": r["source"], "problem": r["problem"]})
    for a in info["agents"]:
        if a.get("problem"):
            problems.append({"kind": "agent", "key": a["key"], "origin": a["origin"], "source": a["source"], "problem": a["problem"]})
    return {"ok": len(problems) == 0, "problems": problems, "agents": len(info["agents"]), "rules": len(info["rules"])}


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------

def _print_list(info: dict[str, Any]) -> None:
    print("Agents:")
    for a in info["agents"]:
        status = f"  [ERROR: {a['problem']}]" if a.get("problem") else ""
        rules = f", rules={','.join(a['rules'])}" if a.get("rules") else ""
        print(f"  {a['key']:18s} {a['name']} ({a['origin']}, {a['access']}{rules}){status}")
        if a.get("description"):
            print(f"                     {a['description']}")
    print("\nRulesets:")
    for r in info["rules"]:
        status = f"  [ERROR: {r['problem']}]" if r.get("problem") else ""
        print(f"  {r['key']:18s} {r['name']} ({r['origin']}){status}")
        if r.get("description"):
            print(f"                     {r['description']}")


def main(argv: list[str] | None = None, prog: str = "scriptorium agent") -> int:
    ap = argparse.ArgumentParser(prog=prog, description="Manage Scriptorium writing agents and rulesets.")
    sub = ap.add_subparsers(dest="cmd")

    p_list = sub.add_parser("list", help="list all available agents and rulesets")
    p_list.add_argument("--json", action="store_true", help="output JSON")

    p_rules = sub.add_parser("rules", help="list all available writing rulesets")
    p_rules.add_argument("--json", action="store_true", help="output JSON")

    p_show = sub.add_parser("show", help="inspect one agent")
    p_show.add_argument("key", help="agent key (e.g. drafter, critic)")
    p_show.add_argument("--json", action="store_true", help="output JSON")

    p_prompt = sub.add_parser("prompt", help="print the compiled prompt for an agent in this paper")
    p_prompt.add_argument("key", nargs="?", default=DEFAULT_AGENT, help="agent key (default: general)")
    p_prompt.add_argument("--compact", action="store_true", help="use compact context budget (as for local models)")
    p_prompt.add_argument("--json", action="store_true", help="output JSON")

    p_new = sub.add_parser("new", help="create a new custom agent file")
    p_new.add_argument("key", help="new agent key (lowercase letters, digits, -, _)")
    p_new.add_argument("--from", dest="from_key", default=None, help="copy from an existing agent key")
    p_new.add_argument("--scope", choices=SCOPES, default="personal", help="where to save it (default: personal)")
    p_new.add_argument("--replace", action="store_true", help="overwrite an existing file")

    p_rm = sub.add_parser("remove", help="delete a personal or per-paper agent")
    p_rm.add_argument("key", help="agent key to remove")
    p_rm.add_argument("--scope", choices=SCOPES, default="personal", help="scope to remove from (default: personal)")

    p_val = sub.add_parser("validate", help="validate all agents and rulesets")
    p_val.add_argument("--json", action="store_true", help="output JSON")

    # Allow `scriptorium agent --json` as a shortcut for `scriptorium agent list --json`.
    args_in = list(sys.argv[1:] if argv is None else argv)
    if not args_in or args_in[0] == "--json":
        args_in = ["list", *args_in]
    ns = ap.parse_args(args_in)

    if ns.cmd == "list":
        info = list_agents()
        if ns.json:
            print(json.dumps(info, indent=2))
        else:
            _print_list(info)
        return 0

    if ns.cmd == "rules":
        info = list_rules()
        if ns.json:
            print(json.dumps(info, indent=2))
        else:
            for r in info["rules"]:
                status = f" [ERROR: {r['problem']}]" if r.get("problem") else ""
                print(f"{r['key']:18s} {r['name']} ({r['origin']}){status}")
        return 0

    if ns.cmd == "show":
        agent = get_agent(ns.key)
        if ns.json:
            print(json.dumps(agent, indent=2))
        else:
            print(f"{agent['name']} ({agent['key']}) [{agent['origin']}]")
            print(f"Source: {agent['source']}")
            print(f"Access: {agent['access']}")
            if agent.get("qmd_code_only"):
                print("QMD scope: code blocks only")
            if agent.get("preferred_assistant"):
                print(f"Harness: {agent['preferred_assistant']}")
            if agent.get("rules"):
                print(f"Rules:  {', '.join(agent['rules'])}")
            if agent.get("context"):
                print(f"Context: {', '.join(agent['context'])}")
            if agent.get("checks"):
                print(f"Checks: {', '.join(agent['checks'])}")
            if agent.get("body"):
                print("\n" + agent["body"])
        return 0

    if ns.cmd == "prompt":
        compiled = compile_agent(ns.key, compact=ns.compact)
        if ns.json:
            print(json.dumps(compiled, indent=2))
        else:
            if compiled["warnings"]:
                for w in compiled["warnings"]:
                    print(f"warning: {w}", file=sys.stderr)
            print(compiled["instructions"])
        return 0

    if ns.cmd == "new":
        made = create_agent(ns.key, scope=ns.scope, from_key=ns.from_key, replace=ns.replace)
        print(f"Created {made['scope']} agent {made['key']!r} at {made['source']}")
        return 0

    if ns.cmd == "remove":
        gone = remove_agent(ns.key, scope=ns.scope)
        print(f"Removed {gone['scope']} agent {gone['key']!r} ({gone['removed']})")
        return 0

    if ns.cmd == "validate":
        report = validate_all()
        if ns.json:
            print(json.dumps(report, indent=2))
        elif report["ok"]:
            a_word = "agent" if report["agents"] == 1 else "agents"
            r_word = "ruleset" if report["rules"] == 1 else "rulesets"
            print(f"All {report['agents']} {a_word} and {report['rules']} {r_word} are valid.")
        else:
            for p in report["problems"]:
                print(f"{p['kind']} {p['key']} ({p['source']}): {p['problem']}", file=sys.stderr)
        return 0 if report["ok"] else 1

    ap.print_help()
    return 0

"""Deterministic, zero-LLM checks for Quarto manuscripts and paper code.

    scriptorium check [FILE ...] [--checks citations,one_sentence_per_line,ai_tells,todos,python_syntax,figure_cells]
                      [--agent KEY] [--json]

Every check runs locally on the paper's `.qmd`, `.bib`, and `.py` sources so *any*
linked model (Claude, ChatGPT, Gemini, or local Ollama) gets concrete, verifiable
feedback on mechanical writing and coding rules:

  citations              verify every `[@key]` exists in the bibliography (with fuzzy suggestions)
  one_sentence_per_line  flag prose lines containing more than one sentence
  ai_tells               scan prose against `banned_phrases` from active writing rulesets
  todos                  list unresolved `TODO` / `TODO(...)` markers
  python_syntax          check Python AST syntax in `.py` files and `{python}` cells in `.qmd`
  figure_cells           check `{python}` figure cells for duplicate labels and missing `export()` calls
"""

from __future__ import annotations

import argparse
import ast
import json
import re
import sys
from pathlib import Path
from typing import Any, Iterator

from rapidfuzz import fuzz, process

from . import agents as agents_mod
from . import cells as qmdcells
from . import config as kitconfig
from . import project, refs

ALL_CHECKS = agents_mod.CHECK_KINDS
DEFAULT_CHECKS = ("citations", "one_sentence_per_line", "ai_tells")

# Quarto cross-reference prefixes that look like `@prefix-id` inside brackets or prose.
XREF_PREFIXES = (
    "fig-", "tbl-", "sec-", "eq-", "lst-", "thm-", "lem-", "cor-",
    "prp-", "cnj-", "def-", "exm-", "exr-", "rem-", "alg-",
)

FENCE_RE = re.compile(r"^\s*(`{3,}|~{3,})")
INLINE_CODE_RE = re.compile(r"`[^`\n]+`")
INLINE_MATH_RE = re.compile(r"\$[^$\n]+\$")
URL_RE = re.compile(r"https?://\S+")
BRACKET_CITE_RE = re.compile(r"\[([^\]\n]*@[^\]\n]*)\]")
CITE_TOKEN_RE = re.compile(r"(?<![A-Za-z0-9_\\])-?@(?:\{([^}\s]+)\}|([A-Za-z0-9_](?:[A-Za-z0-9_]|[:.#$%&\-+?<>~/](?=[A-Za-z0-9_]))*))")
TODO_RE = re.compile(r"\bTODO(?:\([^)\n]*\))?")

# Abbreviations that end with a period without ending a sentence.
ABBREV_RE = re.compile(
    r"(?:"
    r"\b(?:e\.g|i\.e|et al|vs|cf|ca|approx|eq|eqs|fig|figs|ref|refs|sec|secs|tab|tabs|no|nos|vol|vols|p|pp|ch|dr|prof|mr|mrs|ms|st|jr|sr|inc|ltd|corp|dept|univ|resp|avg|min|max|std)"
    r"|\b[A-Z]"
    r")\.$",
    re.I,
)
SENTENCE_SPLIT_RE = re.compile(r'([.!?])(?:["\')\]”’]*)\s+(?=(?:["\'(\[“‘]*)[A-Z])')


# ---------------------------------------------------------------------------
# Line classification
# ---------------------------------------------------------------------------

def iter_lines(text: str) -> Iterator[tuple[int, str, bool]]:
    """Yield `(line_no, line, is_prose)` for every line in a Quarto Markdown document.

    `is_prose` is False inside YAML frontmatter, fenced code blocks, display math
    (`$$ ... $$`), HTML comments, headings, tables, Quarto div fences (`:::`),
    include shortcodes, and standalone image/rule lines.
    """
    lines = text.splitlines()
    n = len(lines)
    i = 0

    # Leading YAML frontmatter
    if n > 0 and lines[0].strip() == "---":
        yield 1, lines[0], False
        i = 1
        while i < n:
            yield i + 1, lines[i], False
            if lines[i].strip() in ("---", "..."):
                i += 1
                break
            i += 1

    fence_char: str | None = None
    fence_len = 0
    in_math = False
    in_comment = False

    while i < n:
        line = lines[i]
        no = i + 1
        s = line.strip()

        if fence_char is not None:
            yield no, line, False
            m = FENCE_RE.match(line)
            if m and m.group(1)[0] == fence_char and len(m.group(1)) >= fence_len and s == m.group(1):
                fence_char = None
                fence_len = 0
            i += 1
            continue

        m = FENCE_RE.match(line)
        if m:
            fence_char = m.group(1)[0]
            fence_len = len(m.group(1))
            yield no, line, False
            i += 1
            continue

        if in_math:
            yield no, line, False
            if s.endswith("$$"):
                in_math = False
            i += 1
            continue

        if s.startswith("$$"):
            yield no, line, False
            if not (len(s) > 2 and s.endswith("$$")):
                in_math = True
            i += 1
            continue

        if in_comment:
            yield no, line, False
            if "-->" in line:
                in_comment = False
            i += 1
            continue

        if s.startswith("<!--"):
            yield no, line, False
            if "-->" not in line:
                in_comment = True
            i += 1
            continue

        non_prose = (
            not s
            or s.startswith("#")
            or s.startswith(":::")
            or s.startswith("|")
            or s.startswith("{{<")
            or s.startswith("![")
            or re.fullmatch(r"[-*_]{3,}", s) is not None
        )
        yield no, line, not non_prose
        i += 1


# ---------------------------------------------------------------------------
# Individual checks
# ---------------------------------------------------------------------------

def _strip_non_prose_spans(line: str) -> str:
    clean = INLINE_CODE_RE.sub(" ", line)
    clean = INLINE_MATH_RE.sub(" ", clean)
    clean = URL_RE.sub(" ", clean)
    return clean


def check_citations(rel_path: str, text: str, known_keys: set[str]) -> list[dict[str, Any]]:
    """Flag every bracketed `[@key]` citation missing from `known_keys`."""
    findings: list[dict[str, Any]] = []
    sorted_keys = sorted(known_keys)
    for line_no, line, is_prose in iter_lines(text):
        if not is_prose or "@" not in line:
            continue
        clean = INLINE_CODE_RE.sub("", line)
        for bracket in BRACKET_CITE_RE.finditer(clean):
            inside = bracket.group(1)
            for tok in CITE_TOKEN_RE.finditer(inside):
                key = tok.group(1) or tok.group(2)
                if not key or key.lower().startswith(XREF_PREFIXES):
                    continue
                if key not in known_keys:
                    hint = ""
                    if sorted_keys:
                        matches = [
                            m[0] for m in process.extract(key, sorted_keys, scorer=fuzz.WRatio, limit=2)
                            if m[1] >= 70
                        ]
                        if matches:
                            hint = f" (did you mean {', '.join(f'`{k}`' for k in matches)}?)"
                    findings.append({
                        "check": "citations",
                        "file": rel_path,
                        "line": line_no,
                        "key": key,
                        "message": f"Unknown citation key `@{key}`{hint}",
                        "snippet": line.strip()[:160],
                    })
    return findings


def _has_multiple_sentences(line: str) -> bool:
    clean = _strip_non_prose_spans(line)
    # Remove bracketed citations and markdown link targets so punctuation inside them does not trigger splits.
    clean = re.sub(r"\[[^\]\n]*\]\([^)\n]*\)", " ", clean)
    clean = BRACKET_CITE_RE.sub(" ", clean)
    # Remove leading list markers like `1. ` or `- ` so numbered list items are not treated as sentence 1.
    clean = re.sub(r"^\s*(?:[-*+]|\d+[.)])\s+", "", clean)
    for m in SENTENCE_SPLIT_RE.finditer(clean):
        punct = m.group(1)
        if punct == ".":
            prefix = clean[:m.end(1)]
            if ABBREV_RE.search(prefix):
                continue
        return True
    return False


def check_one_sentence_per_line(rel_path: str, text: str) -> list[dict[str, Any]]:
    """Flag prose lines containing more than one sentence."""
    findings: list[dict[str, Any]] = []
    for line_no, line, is_prose in iter_lines(text):
        if not is_prose:
            continue
        if _has_multiple_sentences(line):
            findings.append({
                "check": "one_sentence_per_line",
                "file": rel_path,
                "line": line_no,
                "message": "Multiple sentences on one line (keep one sentence per line for clean diffs)",
                "snippet": line.strip()[:160],
            })
    return findings


def _compile_phrase(pattern: str) -> re.Pattern[str] | None:
    pat = pattern.strip()
    if not pat:
        return None
    prefix = r"(?<!\w)" if re.match(r"^[A-Za-z0-9_]", pat) else ""
    suffix = r"(?!\w)" if re.search(r"[A-Za-z0-9_]$", pat) else ""
    try:
        return re.compile(f"{prefix}(?:{pat}){suffix}", re.I)
    except re.error:
        return None


def check_ai_tells(rel_path: str, text: str, banned_phrases: list[str]) -> list[dict[str, Any]]:
    """Flag prose matching banned phrases / AI-tell patterns from active rulesets."""
    compiled = [(p, _compile_phrase(p)) for p in banned_phrases]
    compiled = [(p, rx) for p, rx in compiled if rx is not None]
    if not compiled:
        return []
    findings: list[dict[str, Any]] = []
    for line_no, line, is_prose in iter_lines(text):
        if not is_prose:
            continue
        clean = INLINE_CODE_RE.sub(" ", line)
        for raw, rx in compiled:
            m = rx.search(clean)
            if m:
                findings.append({
                    "check": "ai_tells",
                    "file": rel_path,
                    "line": line_no,
                    "phrase": m.group(0),
                    "pattern": raw,
                    "message": f"AI-tell / discouraged phrasing: “{m.group(0)}”",
                    "snippet": line.strip()[:160],
                })
    return findings


def check_todos(rel_path: str, text: str) -> list[dict[str, Any]]:
    """List unresolved `TODO` / `TODO(...)` placeholders outside fenced code blocks."""
    findings: list[dict[str, Any]] = []
    fence_char: str | None = None
    fence_len = 0
    for line_no, line in enumerate(text.splitlines(), 1):
        s = line.strip()
        if fence_char is not None:
            m = FENCE_RE.match(line)
            if m and m.group(1)[0] == fence_char and len(m.group(1)) >= fence_len and s == m.group(1):
                fence_char = None
                fence_len = 0
            continue
        m = FENCE_RE.match(line)
        if m:
            fence_char = m.group(1)[0]
            fence_len = len(m.group(1))
            continue
        for hit in TODO_RE.finditer(line):
            findings.append({
                "check": "todos",
                "file": rel_path,
                "line": line_no,
                "message": f"Unresolved placeholder: `{hit.group(0)}`",
                "snippet": line.strip()[:160],
            })
    return findings


def _sanitize_python_source(source: str) -> str:
    """Replace IPython line magics (`%...`) with `pass` so `ast.parse` keeps exact line numbers."""
    out: list[str] = []
    for line in source.splitlines():
        if re.match(r"^\s*%[A-Za-z_]", line):
            indent = line[: len(line) - len(line.lstrip())]
            out.append(f"{indent}pass")
        else:
            out.append(line)
    return "\n".join(out)


def check_python_syntax(rel_path: str, text: str) -> list[dict[str, Any]]:
    """Verify Python AST syntax in `.py` files and `{python}` cells inside `.qmd` files."""
    findings: list[dict[str, Any]] = []
    lines = text.splitlines()

    if rel_path.endswith(".py"):
        try:
            ast.parse(text, filename=rel_path)
        except SyntaxError as e:
            line_no = e.lineno or 1
            snippet = lines[line_no - 1].strip()[:160] if 1 <= line_no <= len(lines) else ""
            findings.append({
                "check": "python_syntax",
                "file": rel_path,
                "line": line_no,
                "message": f"Python syntax error: {e.msg}",
                "snippet": snippet,
            })
        return findings

    i = 0
    n = len(lines)
    while i < n:
        m = qmdcells.FENCE_OPEN.match(lines[i])
        if not m:
            i += 1
            continue
        fence, lang = m.group(1), m.group(2)
        j = i + 1
        while j < n and not re.match(rf"^{fence}\s*$", lines[j]):
            j += 1
        if lang == "python":
            code_lines: list[str] = []
            code_start = i + 2  # 1-based line after opening fence
            seen_code = False
            for idx in range(i + 1, j):
                line = lines[idx]
                if not seen_code and qmdcells.OPTION.match(line):
                    code_start = idx + 2
                    continue
                seen_code = True
                code_lines.append(line)
            if code_lines:
                src = _sanitize_python_source("\n".join(code_lines))
                try:
                    ast.parse(src, filename=rel_path)
                except SyntaxError as e:
                    line_no = code_start + (e.lineno or 1) - 1
                    snippet = lines[line_no - 1].strip()[:160] if 1 <= line_no <= len(lines) else ""
                    findings.append({
                        "check": "python_syntax",
                        "file": rel_path,
                        "line": line_no,
                        "message": f"Python syntax error in `{{python}}` cell: {e.msg}",
                        "snippet": snippet,
                    })
        i = j + 1
    return findings


def check_figure_cells(
    rel_path: str,
    path: Path,
    seen_labels: dict[str, str],
) -> list[dict[str, Any]]:
    """Static checks on `{python}` figure cells: duplicate `fig-*` labels and missing `export()` calls."""
    if not rel_path.endswith(".qmd"):
        return []
    findings: list[dict[str, Any]] = []
    lines = path.read_text(errors="ignore", encoding="utf-8").splitlines()
    for cell in qmdcells.cells(path):
        label = cell.label
        if not label or not label.startswith("fig-"):
            continue
        snippet = lines[cell.start - 1].strip()[:160] if 1 <= cell.start <= len(lines) else ""
        if label in seen_labels:
            findings.append({
                "check": "figure_cells",
                "file": rel_path,
                "line": cell.start,
                "message": f"Duplicate figure label `{label}` (already defined at {seen_labels[label]})",
                "snippet": snippet,
            })
        else:
            seen_labels[label] = f"{rel_path}:{cell.start}"
        if cell.lang == "python" and not cell.is_setup and "export(" not in cell.source:
            findings.append({
                "check": "figure_cells",
                "file": rel_path,
                "line": cell.start,
                "message": f"Figure cell `{label}` does not call `export(...)`, so no submission figure is written",
                "snippet": snippet,
            })
    return findings


# ---------------------------------------------------------------------------
# Runner
# ---------------------------------------------------------------------------

def _target_files(repo: Path, explicit: list[str] | None, *, include_python: bool = False) -> list[tuple[str, Path]]:
    out: list[tuple[str, Path]] = []
    seen: set[Path] = set()
    if explicit:
        for raw in explicit:
            p = Path(raw)
            full = p if p.is_absolute() else (repo / p)
            resolved = full.resolve()
            if not resolved.is_file() or resolved in seen:
                continue
            seen.add(resolved)
            try:
                rel = resolved.relative_to(repo.resolve()).as_posix()
            except ValueError:
                rel = str(resolved)
            out.append((rel, resolved))
        return out

    # Default: all manuscript and SI .qmd sources in document order.
    root = project.find_root(repo=repo)
    candidates: list[Path] = []
    if root:
        candidates = project.walk_includes(repo / root, resolve=True)
    for top in sorted(repo.glob("*.qmd")):
        if not top.name.startswith("_"):
            for p in project.walk_includes(top, resolve=True):
                if p not in candidates:
                    candidates.append(p)
    if not candidates:
        candidates = sorted(p.resolve() for p in repo.rglob("*.qmd") if not any(part.startswith(".") for part in p.relative_to(repo).parts))
    if include_python:
        code_dir = repo / "code"
        if code_dir.is_dir():
            for p in sorted(code_dir.rglob("*.py")):
                rel_parts = p.relative_to(repo).parts
                if any(part.startswith(".") or part == "__pycache__" for part in rel_parts):
                    continue
                candidates.append(p.resolve())
    for p in candidates:
        if p.is_file() and p not in seen:
            seen.add(p)
            try:
                rel = p.relative_to(repo.resolve()).as_posix()
            except ValueError:
                rel = str(p)
            out.append((rel, p))
    return out


def _active_phrases(agent_key: str | None, start: Path) -> list[str]:
    if agent_key:
        try:
            compiled = agents_mod.compile_agent(agent_key, start)
            if compiled["banned_phrases"]:
                return list(compiled["banned_phrases"])
        except SystemExit:
            pass
    # Fall back to the scientific-writing ruleset if available.
    rules_info = agents_mod.list_rules(start)
    sw = next((r for r in rules_info["rules"] if r["key"] == "scientific-writing" and not r.get("problem")), None)
    return list(sw["banned_phrases"]) if sw else []


def run_checks(
    files: list[str] | None = None,
    *,
    checks: list[str] | tuple[str, ...] | None = None,
    agent: str | None = None,
    start: Path | None = None,
) -> dict[str, Any]:
    """Run deterministic writing checks over `files` (or all paper `.qmd` sources)."""
    cfg = kitconfig.load(start, strict=False)
    repo = Path(cfg["repo"])

    wanted: list[str]
    if checks is not None:
        wanted = [c.strip() for c in checks if isinstance(c, str) and c.strip()]
        bad = [c for c in wanted if c not in ALL_CHECKS]
        if bad:
            raise SystemExit(f"error: unknown check(s): {', '.join(bad)} (available: {', '.join(ALL_CHECKS)})")
    elif agent:
        try:
            a = agents_mod.get_agent(agent, repo)
            wanted = list(a["checks"]) if a.get("checks") else list(DEFAULT_CHECKS)
        except SystemExit:
            wanted = list(DEFAULT_CHECKS)
    else:
        wanted = list(DEFAULT_CHECKS)

    targets = _target_files(repo, files, include_python="python_syntax" in wanted)
    known_keys: set[str] = set()
    if "citations" in wanted:
        try:
            idx = refs.index(cfg)
            known_keys = {e["key"] for e in idx.get("entries") or [] if e.get("key")}
        except Exception:
            known_keys = set()

    banned = _active_phrases(agent, repo) if "ai_tells" in wanted else []

    findings: list[dict[str, Any]] = []
    seen_fig_labels: dict[str, str] = {}
    for rel, path in targets:
        try:
            text = path.read_text(encoding="utf-8")
        except OSError:
            continue
        is_python = rel.endswith(".py")
        if not is_python:
            if "citations" in wanted:
                findings.extend(check_citations(rel, text, known_keys))
            if "one_sentence_per_line" in wanted:
                findings.extend(check_one_sentence_per_line(rel, text))
            if "ai_tells" in wanted:
                findings.extend(check_ai_tells(rel, text, banned))
            if "todos" in wanted:
                findings.extend(check_todos(rel, text))
            if "figure_cells" in wanted:
                findings.extend(check_figure_cells(rel, path, seen_fig_labels))
        if "python_syntax" in wanted:
            findings.extend(check_python_syntax(rel, text))

    counts = {c: sum(1 for f in findings if f["check"] == c) for c in wanted}
    return {
        "files": [rel for rel, _ in targets],
        "checks": wanted,
        "ok": len(findings) == 0,
        "counts": counts,
        "findings": findings,
    }


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------

def main(argv: list[str] | None = None, prog: str = "scriptorium check") -> int:
    ap = argparse.ArgumentParser(prog=prog, description="Run deterministic scientific writing checks on .qmd files.")
    ap.add_argument("files", nargs="*", help="files to check (default: all manuscript and SI .qmd sources)")
    ap.add_argument(
        "--checks",
        default=None,
        help=f"comma-separated list of checks (available: {', '.join(ALL_CHECKS)})",
    )
    ap.add_argument("--agent", default=None, help="use this agent's checks and ruleset banned_phrases")
    ap.add_argument("--json", action="store_true", help="output JSON")
    ns = ap.parse_args(argv)

    check_list = [c.strip() for c in ns.checks.split(",") if c.strip()] if ns.checks else None
    report = run_checks(ns.files or None, checks=check_list, agent=ns.agent)

    if ns.json:
        print(json.dumps(report, indent=2))
        return 0 if report["ok"] else 1

    if not report["files"]:
        print("No .qmd files found to check.")
        return 0

    if report["ok"]:
        print(f"All clear across {len(report['files'])} file(s): {', '.join(report['checks'])}.")
        return 0

    for f in report["findings"]:
        print(f"{f['file']}:{f['line']}  [{f['check']}]  {f['message']}")
    summary = ", ".join(f"{k}={v}" for k, v in report["counts"].items() if v)
    print(f"\nFound {len(report['findings'])} issue(s) ({summary}).")
    return 1

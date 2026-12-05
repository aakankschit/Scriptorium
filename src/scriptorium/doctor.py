"""Check a paper's setup: everything figure cells and review rounds rely on, plus the
repository hygiene a paper with data needs.

    scriptorium doctor
    scriptorium doctor --system

Figure cells: caching rather than freeze, the paper's Python environment (`scriptorium env`
says more about it), figlib, setup cells, export() calls and figure blocks. Repository: Git LFS installed and
honoured, no large file headed for plain git, no secrets about to be committed.
Exits 1 if anything needs fixing; notes are advice and do not fail.
"""

from __future__ import annotations

import argparse
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

from . import __version__
from . import cells as qmdcells
from . import config as kitconfig
from . import pyenv
from . import texdiff
from .project import find_root, main_document

# Tool configs that tend to hold API keys or tokens. Matched against paths relative
# to the repository; a trailing slash means a folder.
SECRET_PATHS = (".env", ".mcp.json", ".claude.json", ".claude/settings.local.json", ".codex/")
# key = "value" assignments that look like credentials, in config-like files.
# The name may carry a prefix (ZOTERO_API_KEY, GITHUB_TOKEN) but must end in the
# keyword, so token_budget or secret_santa_count are left alone.
SECRET_RE = re.compile(
    r"""(?ix)\b([a-z0-9_.-]*?(?:api[_-]?key|secret|token|password|passwd|access[_-]?key|private[_-]?key))\b
        ["']?\s*[:=]\s*["']?([A-Za-z0-9_\-./+]{16,})""")
SECRET_SCAN_SUFFIXES = {".toml", ".json", ".yml", ".yaml", ".env", ".cfg", ".ini", ".conf"}
SECRET_SCAN_MAX_BYTES = 256_000
GITHUB_FILE_LIMIT_MB = 100
GITHUB_FREE_LFS_GB = 1


class Report:
    """What the checks found. Each finding is printed as it is made (unless `quiet`)
    and kept in `items`, as {"level": "ok" | "fix" | "note", "text", "group"}, for the
    desktop app to list. `group` says what a finding is about: the paper as a whole,
    its figure cells, or the repository."""

    def __init__(self, quiet: bool = False) -> None:
        self.problems: list[str] = []
        self.items: list[dict] = []
        self.quiet = quiet
        self.group = "paper"

    def _add(self, level: str, mark: str, text: str) -> None:
        self.items.append({"level": level, "text": text, "group": self.group})
        if not self.quiet:
            print(f"  {mark:<6}{text}")

    def check(self, ok: bool, good: str, bad: str) -> None:
        self._add("ok", "ok", good) if ok else self._add("fix", "FIX", bad)
        if not ok:
            self.problems.append(bad)

    def fix(self, msg: str) -> None:
        self.check(False, "", msg)

    def ok(self, msg: str) -> None:
        self._add("ok", "ok", msg)

    def note(self, msg: str) -> None:
        self._add("note", "note", msg)


def git(repo: Path, *args: str, stdin: str | None = None) -> subprocess.CompletedProcess:
    return subprocess.run(["git", *args], cwd=repo, capture_output=True, text=True, input=stdin,
                          encoding="utf-8" if sys.platform == "win32" else None)


def is_git_repo(repo: Path) -> bool:
    if not shutil.which("git"):
        return False
    r = git(repo, "rev-parse", "--show-toplevel")
    return r.returncode == 0 and Path(r.stdout.strip()).resolve() == repo.resolve()


def committable(repo: Path) -> list[str]:
    """Files git would commit: tracked, plus untracked files not ignored."""
    r = git(repo, "ls-files", "-z", "--cached", "--others", "--exclude-standard")
    return sorted({p for p in r.stdout.split("\0") if p})


def tracked(repo: Path) -> set[str]:
    return {p for p in git(repo, "ls-files", "-z").stdout.split("\0") if p}


def lfs_attributed(repo: Path, paths: list[str]) -> set[str]:
    """The paths .gitattributes sends through the LFS filter."""
    if not paths:
        return set()
    r = git(repo, "check-attr", "-z", "--stdin", "filter", stdin="\0".join(paths) + "\0")
    parts = r.stdout.split("\0")
    return {parts[i] for i in range(0, len(parts) - 2, 3) if parts[i + 2] == "lfs"}


def lfs_stored(repo: Path) -> set[str]:
    """Tracked paths whose committed content is an LFS pointer."""
    r = git(repo, "lfs", "ls-files", "-n")
    return {line.strip() for line in r.stdout.splitlines() if line.strip()} if r.returncode == 0 else set()


def check_lfs(repo: Path, rep: Report) -> None:
    attrs = repo / ".gitattributes"
    uses_lfs = attrs.exists() and "filter=lfs" in attrs.read_text(errors="ignore", encoding="utf-8")
    if not uses_lfs:
        rep.note("no Git LFS rules in .gitattributes; large binaries will go into plain git history")
        return
    have_lfs = git(repo, "lfs", "version").returncode == 0
    rep.check(have_lfs, "git-lfs installed", "git-lfs is not installed, so LFS rules are ignored: install it "
              "(https://git-lfs.com), then `git lfs install`")
    if not have_lfs:
        return
    configured = bool(git(repo, "config", "--get", "filter.lfs.clean").stdout.strip())
    rep.check(configured, "git lfs install has been run",
              "Git LFS is not set up for this repository: run `git lfs install`")
    want = lfs_attributed(repo, sorted(tracked(repo)))
    plain = sorted(want - lfs_stored(repo))
    rep.check(not plain, f"{len(want)} tracked file(s) under LFS rules are stored in LFS",
              f"{len(plain)} file(s) match the LFS rules but were committed as plain git objects "
              f"({', '.join(plain[:3])}{', ...' if len(plain) > 3 else ''}): "
              "`git add --renormalize .` and commit moves them to LFS from now on")
    stored = lfs_stored(repo)
    total = sum((repo / p).stat().st_size for p in stored if (repo / p).exists())
    if stored:
        rep.note(f"LFS holds {len(stored)} file(s), {total / 1e6:.1f} MB in this checkout "
                 f"(GitHub's free tier stores {GITHUB_FREE_LFS_GB} GB)")
        if total > GITHUB_FREE_LFS_GB * 1e9 * 0.8:
            rep.note("that is close to GitHub's free LFS storage; archive old exports or raw data elsewhere")


def large_files(repo: Path, limit_mb: float) -> list[tuple[str, float]]:
    """Files git would commit that are over the limit and not under an LFS rule."""
    paths = committable(repo)
    big = []
    for p in paths:
        try:
            size = (repo / p).stat().st_size
        except OSError:
            continue
        if size > limit_mb * 1e6:
            big.append((p, size / 1e6))
    lfs = lfs_attributed(repo, [p for p, _ in big])
    return [(p, mb) for p, mb in big if p not in lfs]


def check_large_files(repo: Path, limit_mb: float, rep: Report) -> None:
    big = large_files(repo, limit_mb)
    if not big:
        rep.ok(f"no file over {limit_mb:g} MB headed for plain git")
    for p, mb in big:
        over = f" (GitHub refuses files over {GITHUB_FILE_LIMIT_MB} MB)" if mb > GITHUB_FILE_LIMIT_MB else ""
        rep.fix(f"{p} is {mb:.0f} MB and not under an LFS rule{over}: add a pattern to .gitattributes, "
                "or move it to data/raw/ and archive it elsewhere")


def secret_findings(repo: Path) -> list[str]:
    """Problems with files that hold or may hold credentials. Never prints a value."""
    found = []
    tracked_paths = tracked(repo)
    for name in SECRET_PATHS:
        path = repo / name.rstrip("/")
        if not path.exists():
            continue
        if name.endswith("/"):
            inside = [p for p in tracked_paths if p.startswith(name)]
            if inside:
                found.append(f"{name} is committed ({len(inside)} file(s)): `git rm -r --cached {name}`, "
                             "add it to .gitignore, and rotate any key it held")
                continue
        elif name in tracked_paths:
            found.append(f"{name} is committed: `git rm --cached {name}`, add it to .gitignore, "
                         "and rotate any key it held")
            continue
        if git(repo, "check-ignore", "-q", name).returncode != 0:
            found.append(f"{name} is not in .gitignore; tool configs like it often hold API keys")
    for p in committable(repo):
        path = repo / p
        if not (path.suffix in SECRET_SCAN_SUFFIXES or path.name.startswith(".env")):
            continue
        try:
            if path.stat().st_size > SECRET_SCAN_MAX_BYTES:
                continue
            lines = path.read_text(errors="ignore", encoding="utf-8").splitlines()
        except OSError:
            continue
        for i, line in enumerate(lines, 1):
            m = SECRET_RE.search(line)
            if m:
                state = "committed" if p in tracked_paths else "about to be committed"
                found.append(f"{p}:{i} looks like a credential ({m.group(1)} = ...), {state}: "
                             "move it to an ignored file such as .env")
                break
    return found


def check_secrets(repo: Path, rep: Report) -> None:
    found = secret_findings(repo)
    if not found:
        rep.ok("no secrets in files git would commit")
    for f in found:
        rep.fix(f)


STALE_VERSION_DAYS = 14


def check_versions(repo: Path, rep: Report) -> None:
    """Whether the versions are kept anywhere but this computer, and whether a version
    is overdue. Only what git knows already: the remote is not asked."""
    from datetime import datetime, timedelta, timezone

    from . import history, versions
    r = versions.remote(repo)
    if not r["ok"]:
        return
    if r["remote"] is None and not git(repo, "remote").stdout.split():
        rep.note("the versions exist only on this computer: add a private remote (a GitHub repository, say) "
                 "and push to it")
    if r["ahead"]:
        rep.note(f"{r['ahead']} version(s) not pushed to {r['upstream']}: push them")
    last = r["last_version"]
    if last:
        then = datetime.strptime(last["time"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
        age = datetime.now(timezone.utc) - then
        if age > timedelta(days=STALE_VERSION_DAYS):
            try:
                n = len(history.changed(repo, "HEAD"))
            except SystemExit:
                n = 0
            days = age.days
            if n:
                rep.note(f"the last version was saved {days} days ago and {n} file(s) have changed since: "
                         "save a version")


def check_python(repo: Path, cfg: dict, rep: Report) -> None:
    """The paper's Python has what rendering and figure cells need. The question is
    asked as for a paper with cells, whether or not it has any yet: doctor says whether
    the paper is ready for them."""
    env = pyenv.describe(cfg, check=True, assume_cells=True)
    fix = env.get("fix") or {}
    how = f" (`{fix['command']}`)" if fix.get("command") else f" ({fix['note']})" if fix.get("note") else ""
    needed = [n["package"] for n in env["needs"]["render"] + env["needs"]["figures"]]
    rep.check(bool(env["ok"]), f"{env['label']} ({env['python']}) has {', '.join(needed)}",
              f"{env['label']} ({env['python']}): {env['problem']}{how}")
    if (repo / "pyproject.toml").exists() and not (repo / "uv.lock").exists():
        rep.note("pyproject.toml has no uv.lock beside it: `uv lock`, and commit it so the environment can be rebuilt")


def check_quarto(repo: Path, rep: Report) -> None:
    q = repo / "_quarto.yml"
    qt = q.read_text(encoding="utf-8") if q.exists() else ""
    rep.check(not re.search(r"^\s*freeze:", qt, re.M), "no `freeze:` in _quarto.yml",
              "_quarto.yml sets freeze, which ignores edits to included partials: remove it, use `execute: cache: true`")
    rep.check(bool(re.search(r"^\s*cache:\s*true", qt, re.M)), "execute: cache: true",
              "_quarto.yml lacks `execute: cache: true`: every render re-runs every cell")
    for fmt, ext in (("pdf", "pdf"), ("html", "png")):
        if re.search(rf"^\s+{fmt}:", qt, re.M):
            block = qt[re.search(rf"^\s+{fmt}:", qt, re.M).end():]
            nxt = re.search(r"^\s{2}\w[\w-]*:", block, re.M)
            block = block[:nxt.start()] if nxt else block
            rep.check(f"default-image-extension: {ext}" in block, f"{fmt}: default-image-extension: {ext}",
                      f"_quarto.yml {fmt} format lacks `default-image-extension: {ext}` (figures/<label> needs it)")


def check_cells(repo: Path, root: Path, rep: Report) -> None:
    files = main_document(root)
    root_has_setup = any(c.is_setup for c in qmdcells.cells(root)) if root.exists() else False
    for f in files:
        cs = qmdcells.cells(f)
        figs = [c for c in cs if c.label and c.label.startswith("fig-")]
        if not figs:
            continue
        name = f.relative_to(repo).as_posix() if f.is_relative_to(repo) else f
        rep.check(root_has_setup or any(c.is_setup for c in cs), f"{name}: setup cell",
                  f"{name}: figure cells but no setup cell (`from figlib import *`; run_cell and Positron need it)")
        for c in cs:
            if c.is_setup and c.options.get("label"):
                rep.fix(f"{name}:{c.start}: drop `#| label: {c.options['label']}` from the setup cell; "
                        "Quarto needs labels unique across all sections, and every section has one")
        text = f.read_text(errors="ignore", encoding="utf-8")
        for c in figs:
            if "export(" not in c.source:
                rep.fix(f"{name}:{c.start} {c.label} never calls export()")
            if c.options.get("output") != "false":
                rep.fix(f"{name}:{c.start} {c.label}: add `#| output: false`, so the figure shown is "
                        "the exported file (stable .tex paths)")
            if not re.search(rf"!\[[^\]]*\]\(figures/{re.escape(c.label)}(\.\w+)?\)", text):
                rep.fix(f"{name}: no `![](figures/{c.label})` line in the {c.label} block")


def journal_problem(cfg: dict) -> str | None:
    """What is wrong with the journal the paper names, when its settings were read
    without being stopped by it (config.load(strict=False)): in the words the list
    of formats has for it. None when nothing is wrong."""
    if not cfg.get("journal_problem"):
        return None
    from . import formats
    own = next((f for f in formats.formats(cfg, check_tex=False) if f.get("own") and f.get("problem")), None)
    return own["problem"] if own else cfg["journal_problem"]


def tool_source(path: str, *, tex: bool = False) -> str:
    root = os.environ.get("SCRIPTORIUM_TOOLCHAIN")
    bundled = root and Path(path).resolve().is_relative_to(Path(root).resolve())
    if tex and os.environ.get("SCRIPTORIUM_TEX_OWNED") == "1" and os.environ.get("SCRIPTORIUM_TEX_BIN"):
        bundled = True
    return f"{'bundled' if bundled else 'your own'} ({path})"


def check_tool(rep: Report, tool: str, path: str | None, purpose: str, hint: str, *, tex: bool = False) -> None:
    if path:
        rep.ok(f"{tool} found{purpose}: {tool_source(path, tex=tex)}")
    else:
        fix = "open Scriptorium › Setup…" if os.environ.get("SCRIPTORIUM_TOOLCHAIN") else hint
        rep.fix(f"{tool} not found{purpose}: {fix}")


def check_render_tools(rep: Report) -> None:
    tex = texdiff.tex_env()
    windows = sys.platform == "win32"
    quarto_install = "winget install Posit.Quarto" if windows else "brew install --cask quarto"
    tex_install = "MiKTeX or TeX Live" if windows else "TeX Live"
    tlmgr = (r"%APPDATA%\TinyTeX\bin\windows\tlmgr.bat" if windows
             else "~/Library/TinyTeX/bin/universal-darwin/tlmgr")
    check_tool(rep, "quarto", shutil.which("quarto"), "",
               f"install it from https://quarto.org/docs/get-started/ or run `{quarto_install}`")
    check_tool(rep, "lualatex", texdiff.which("lualatex", tex), " for PDF rendering",
               f"run `quarto install tinytex --update-path` or install {tex_install}", tex=True)
    check_tool(rep, "latexdiff", texdiff.which("latexdiff", tex), " for scriptorium diff",
               f"run `tlmgr install latexdiff` or `{tlmgr} install latexdiff` if tlmgr is not on PATH", tex=True)


def check_antigravity(rep: Report) -> None:
    agy = shutil.which("agy")
    if not agy:
        rep.note("agy not found (optional, for Gemini): install it from https://antigravity.google/product/antigravity-cli")
        return
    try:
        result = subprocess.run([agy, "--help"], capture_output=True, text=True, errors="replace", timeout=10)
    except (OSError, subprocess.TimeoutExpired):
        rep.note(f"agy found, {tool_source(agy)}, but `agy --help` could not be read to check for ACP support")
        return
    if re.search(r"(^|\s)acp(\s|$)", result.stdout + "\n" + result.stderr):
        rep.ok(f"agy found with ACP support (Gemini): {tool_source(agy)}")
    else:
        rep.note(f"agy found, {tool_source(agy)}, but `agy --help` does not list acp (needed for Gemini): run `agy update`")


def run_system_checks(rep: Report) -> Report:
    """The required tools and optional integrations, independent of any paper."""
    rep.group = "system"
    if os.environ.get("SCRIPTORIUM_TOOLCHAIN"):
        rep.ok(f"Scriptorium {__version__} backend Python: {tool_source(sys.executable)}")
    check_render_tools(rep)
    windows = sys.platform == "win32"
    fixes = (
        ("uv", 'run `winget install astral-sh.uv` or `powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"`'),
        ("git", "install Git from https://git-scm.com/downloads/win or run `winget install Git.Git`"),
        ("git-lfs", "install it from https://git-lfs.com or run `winget install GitHub.GitLFS`, then run `git lfs install`"),
    ) if windows else (
        ("uv", "install it from https://docs.astral.sh/uv/getting-started/installation/ or run `brew install uv`"),
        ("git", "install Git from https://git-scm.com/downloads"),
        ("git-lfs", "install it from https://git-lfs.com or run `brew install git-lfs`, then run `git lfs install`"),
    )
    for tool, fix in fixes:
        check_tool(rep, tool, shutil.which(tool), "", fix)

    poppler = [shutil.which(tool) for tool in ("pdftotext", "pdfimages")]
    if all(poppler):
        rep.ok("poppler found: " + ", ".join(tool_source(path) for path in poppler))
    else:
        poppler_install = "winget install oschwartz10612.Poppler" if windows else "brew install poppler"
        hint = "" if os.environ.get("SCRIPTORIUM_TOOLCHAIN") else f": `{poppler_install}`"
        rep.note(f"poppler tools not found (optional, for `scriptorium fig check`){hint}")
    for tool, who in (("claude", "Claude"), ("codex", "ChatGPT and local models"), ("ollama", "local models")):
        if path := shutil.which(tool):
            rep.ok(f"{tool} found ({who}): {tool_source(path)}")
        else:
            rep.note(f"{tool} not found (optional, for {who})")
    check_antigravity(rep)
    return rep


def run_checks(cfg: dict, rep: Report, python: bool = True) -> Report:
    """Every check, in the order doctor prints them. `python=False` leaves the
    interpreter out: the desktop app shows that by itself, all the time."""
    repo = Path(cfg["repo"])
    work = cfg["work_dir"]
    rep.group = "figures"   # the settings file is what the figure helpers and setup cells look for
    rep.check(kitconfig.config_path(repo).exists(), f"{kitconfig.config_path(repo).name} present",
              f"no {kitconfig.CONFIG_NAME}: run `scriptorium init`")
    rep.group = "paper"
    root = repo / (cfg.get("root") or find_root() or "manuscript.qmd")
    rep.check(root.exists(), f"root document {root.name}", f"root document {root} not found")
    if root.is_file():
        from .headings import preprint_heading_note
        from .sends import documents
        for doc in documents(cfg, repo, root):
            if note := preprint_heading_note(repo, doc, si=doc != root):
                rep.note(note)
    wrong = journal_problem(cfg)
    if wrong:   # (a journal that is here is not a finding)
        rep.fix(wrong)
    rep.group = "figures"
    check_quarto(repo, rep)
    if python:
        check_python(repo, cfg, rep)

    lib = repo / cfg["figures"]["lib"]
    rep.check(lib.exists(), f"figure helpers at {cfg['figures']['lib']}",
              f"no {cfg['figures']['lib']}: run `scriptorium init`")
    gi = (repo / ".gitignore").read_text(encoding="utf-8") if (repo / ".gitignore").exists() else ""
    rep.check(work in gi and ".jupyter_cache" in gi, f".gitignore covers {work}/ and .jupyter_cache/",
              f".gitignore should list {work}/ and .jupyter_cache/")

    rep.group = "paper"
    check_render_tools(rep)
    rep.group = "figures"
    check_cells(repo, root, rep)

    rep.group = "repo"
    if is_git_repo(repo):
        check_lfs(repo, rep)
        check_large_files(repo, float(cfg.get("doctor", {}).get("large_file_mb", 50)), rep)
        check_secrets(repo, rep)
        if git(repo, "rev-parse", "-q", "--verify", "HEAD^{commit}").returncode == 0:
            check_versions(repo, rep)
    else:
        rep.note("not a git repository (or not its top folder): LFS, large-file and secret checks skipped")
    return rep


def cmd_doctor(a) -> int:
    if a.system:
        print("scriptorium doctor: system tools")
        rep = run_system_checks(Report())
    else:
        cfg = kitconfig.load(strict=False)   # a journal that is not on this computer is one finding, not the end
        print(f"scriptorium doctor: {cfg['repo']}")
        rep = run_checks(cfg, Report())
    n = len(rep.problems)
    print(f"\n{n} thing(s) to fix" if n else "\nall good")
    return 1 if n else 0


def main(argv: list[str] | None = None, prog: str | None = None) -> int:
    ap = argparse.ArgumentParser(prog=prog, description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--system", action="store_true", help="check installed tools without opening a paper")
    return cmd_doctor(ap.parse_args(argv))

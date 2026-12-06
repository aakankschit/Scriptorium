"""Render a Quarto manuscript to its .tex, and build a latexdiff PDF between two of them.
Standard library only. Used by `scriptorium diff` and `scriptorium send`.

Why the pieces are the way they are (learned on a 260-page dissertation diff):

* Colour markup, not underline. latexdiff's stock UNDERLINE and CFONT styles wrap
  changes in ulem's \\uline and \\sout, which cannot span a \\hyperlink (every Quarto
  citation is one), inline math or \\textsuperscript (numeric citation styles). Any
  changed sentence with a citation then aborts the build with "Extra }, or forgotten
  \\endgroup". Colour has no such limit. Deletions are also bracketed, so the markup
  survives grayscale printing.
* Compiled in the folder Quarto compiled in. The .tex reaches figures by relative
  paths and may load a class or style from there; compiling elsewhere silently
  loses every figure.
* Headings are not marked up (it corrupts bookmarks and the table of contents);
  a changed heading still shows as a changed heading.
* Change bars (changebar) were tried and do not scale: one saved position per change
  exhausts TeX's memory on a long document.
"""

from __future__ import annotations

import ntpath
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

from . import texpackages
from .project import output_dir

TEX_GLOBS = ["~/Library/TinyTeX/bin/*", "~/.TinyTeX/bin/*", "/Library/TeX/texbin",
             "/usr/local/texlive/*/bin/*", "/opt/homebrew/bin", "/usr/local/bin"]
WINDOWS_TEX_GLOBS = [
    "%APPDATA%/TinyTeX/bin/windows",
    "%LOCALAPPDATA%/TinyTeX/bin/windows",
    "~/AppData/Roaming/TinyTeX/bin/*",
    "C:/texlive/*/bin/windows",
    "%LOCALAPPDATA%/Programs/MiKTeX/miktex/bin/x64",
    "C:/Program Files/MiKTeX/miktex/bin/x64",
]

PREAMBLE = r"""%% Scriptorium diff markup: added text blue, deleted text red and in brackets.
\RequirePackage{xcolor}
\providecommand{\DIFaddbegin}{}
\providecommand{\DIFaddend}{}
\providecommand{\DIFdelbegin}{}
\providecommand{\DIFdelend}{}
\providecommand{\DIFadd}[1]{{\protect\color[rgb]{0,0,0.8}#1}}
\providecommand{\DIFdel}[1]{{\protect\color[rgb]{0.7,0,0}[#1]}}
\providecommand{\DIFaddbeginFL}{}
\providecommand{\DIFaddendFL}{}
\providecommand{\DIFdelbeginFL}{}
\providecommand{\DIFdelendFL}{}
\providecommand{\DIFaddFL}[1]{\DIFadd{#1}}
\providecommand{\DIFdelFL}[1]{\DIFdel{#1}}
%% Links take the colour of the text around them, so a citation or cross-reference
%% (blue under colorlinks) is black when unchanged, blue when added, red when deleted.
\AtBeginDocument{\ifdefined\hypersetup\hypersetup{allcolors=.}\fi}
"""

# Margin line numbers restarting on each page, so the letter can say "p. 5, line 12".
# lineno mis-numbers amsmath displays unless they sit in \linenomath; each is patched
# only if it exists, since a document without amsmath would fail on "align undefined".
LINENO = r"""
%% Scriptorium: line numbers
\usepackage[pagewise,mathlines]{lineno}
\renewcommand\linenumberfont{\normalfont\tiny\sffamily\color{gray}}
\setlength\linenumbersep{1.2em}
\newcommand*\mkPatchLineno[1]{%
  \ifcsname #1\endcsname
    \expandafter\let\csname mkold#1\expandafter\endcsname\csname #1\endcsname
    \expandafter\let\csname mkoldend#1\expandafter\endcsname\csname end#1\endcsname
    \renewenvironment{#1}{\linenomath\csname mkold#1\endcsname}{\csname mkoldend#1\endcsname\endlinenomath}%
  \fi}
\AtBeginDocument{\mkPatchLineno{equation}\mkPatchLineno{equation*}\mkPatchLineno{align}%
  \mkPatchLineno{align*}\mkPatchLineno{gather}\mkPatchLineno{gather*}\mkPatchLineno{multline}%
  \mkPatchLineno{multline*}\mkPatchLineno{flalign}\mkPatchLineno{flalign*}}
"""

STAMP = r"""\AddToHook{shipout/foreground}{\put(18pt,-\dimexpr\paperheight-10pt\relax){%
\makebox[0pt][l]{\fontsize{5}{6}\selectfont TEXT}}}
"""


def tex_env() -> dict:
    """PATH with the usual TeX install folders added: TinyTeX is often missing from a
    non-login shell's PATH even though Quarto finds it."""
    env = dict(os.environ)
    if folder := env.get("SCRIPTORIUM_TEX_BIN"):
        env["PATH"] = os.pathsep.join([folder, env.get("PATH", "")])
        return env
    if env.get("SCRIPTORIUM_NO_SYSTEM_TOOLS") == "1":
        return env
    found: list[str] = []
    windows = sys.platform == "win32"
    patterns = [*TEX_GLOBS, *WINDOWS_TEX_GLOBS] if windows else TEX_GLOBS
    for pattern in patterns:
        expanded = (ntpath if windows else os.path).expandvars(pattern)
        p = Path(expanded).expanduser()
        wildcard = next((i for i, part in enumerate(p.parts) if "*" in part), None)
        if wildcard is not None:
            root = Path(*p.parts[:wildcard])
            if root.is_dir():
                suffix = Path(*p.parts[wildcard:]).as_posix()
                found += [str(d) for d in sorted(root.glob(suffix)) if d.is_dir()]
        elif p.is_dir():
            found.append(str(p))
    env["PATH"] = os.pathsep.join(found + [env.get("PATH", "")])
    return env


def which(tool: str, env: dict) -> str | None:
    if env.get("SCRIPTORIUM_TEX_BIN"):
        return texpackages.selected_tool(tool, env)
    return shutil.which(tool, path=env["PATH"])


def latexdiff(env: dict) -> str | None:
    path = which("latexdiff", env)
    if not path and texpackages.owned():
        texpackages.install_file("latexdiff.pl", env, present=lambda: bool(which("latexdiff", env)))
        path = which("latexdiff", env)
    return path


MISSING_LATEXDIFF = f"latexdiff was not found. {texpackages.SETUP} With TeX Live, run `tlmgr install latexdiff`."


def quarto_command() -> str:
    # Resolve before activating the paper environment, which may have its own Quarto.
    path = shutil.which("quarto")
    if not path and os.environ.get("SCRIPTORIUM_TOOLCHAIN"):
        raise SystemExit("Quarto was not found. Open Scriptorium › Setup….")
    return path or "quarto"


def quarto_env(python: str | None = None) -> dict:
    """The environment for `quarto render`: the paper's kernel Python, with its
    environment in use as if activated, and never the private environment `uv run`
    puts first on PATH (it has no Jupyter)."""
    from . import pyenv
    env = dict(os.environ)
    if sys.prefix != sys.base_prefix:
        venv = str(Path(sys.prefix))
        env["PATH"] = os.pathsep.join(d for d in env.get("PATH", "").split(os.pathsep) if not d.startswith(venv))
        env.pop("VIRTUAL_ENV", None)
    if python:
        env["QUARTO_PYTHON"] = str(Path(python).expanduser())
        env = pyenv.activate(env, env["QUARTO_PYTHON"])
    if folder := env.get("SCRIPTORIUM_TEX_BIN"):
        env["PATH"] = os.pathsep.join([folder, env.get("PATH", "")])
    return env


def quarto_tex_args() -> list[str]:
    # Quarto otherwise prefers ~/Library/TinyTeX even over the first PATH entry.
    if not os.environ.get("SCRIPTORIUM_TEX_BIN"):
        return []
    install = "true" if texpackages.owned() else "false"
    return ["-M", "latex-tinytex:false", "-M", f"latex-auto-install:{install}"]


def render(repo: Path, root: Path, extra: list[str] = (), python: str | None = None) -> tuple[Path, str]:
    """`quarto render <root> --to pdf`, keeping the .tex. Returns the .tex and the
    LaTeX engine Quarto ran (from its log), so a diff compiles the same way."""
    env = quarto_env(python)
    cmd = [quarto_command(), "render", root.relative_to(repo).as_posix(), "--to", "pdf",
           "-M", "keep-tex:true", *extra, *quarto_tex_args()]
    start = time.time()
    r = subprocess.run(cmd, cwd=repo, capture_output=True, encoding="utf-8", errors="replace", env=env)
    log = r.stdout + r.stderr
    if r.returncode != 0:
        raise SystemExit(f"quarto render failed in {repo}:\n{log[-3000:]}")
    cands = [p for p in (repo / f"{root.stem}.tex", root.with_suffix(".tex"),
                         output_dir(repo) / f"{root.stem}.tex") if p.exists() and p.stat().st_mtime >= start - 1]
    if not cands:
        raise SystemExit(f"quarto rendered but kept no {root.stem}.tex")
    m = re.findall(r"running (pdflatex|xelatex|lualatex|latexmk|tectonic)\b", log)
    engine = m[0] if m else "lualatex"
    return cands[0], ("lualatex" if engine in ("latexmk", "tectonic") else engine)


def render_docx(repo: Path, root: Path, python: str | None = None) -> Path:
    """`quarto render <root> --to docx`. Returns the .docx."""
    start = time.time()
    r = subprocess.run([quarto_command(), "render", root.relative_to(repo).as_posix(), "--to", "docx"], cwd=repo,
                       capture_output=True, encoding="utf-8", errors="replace", env=quarto_env(python))
    if r.returncode != 0:
        raise SystemExit(f"quarto render --to docx failed in {repo}:\n{(r.stdout + r.stderr)[-3000:]}")
    cands = [p for p in (output_dir(repo) / f"{root.stem}.docx", root.with_suffix(".docx"))
             if p.exists() and p.stat().st_mtime >= start - 1]
    if not cands:
        raise SystemExit(f"quarto rendered but wrote no {root.stem}.docx")
    return cands[0]


def build(old: Path, new: Path, compile_dir: Path, out_dir: Path, engine: str = "lualatex",
          stamp: str | None = None, lineno: bool = True, name: str = "diff") -> dict:
    """latexdiff old -> new, compiled in `compile_dir`. Writes <name>.pdf and <name>.tex
    to `out_dir` and returns counts. Raises SystemExit with the first TeX errors on failure."""
    env = tex_env()
    tools = {}
    for tool in ("latexdiff", engine):
        found = latexdiff(env) if tool == "latexdiff" else which(tool, env)
        if not found:
            raise SystemExit(MISSING_LATEXDIFF if tool == "latexdiff" else f"{tool} not found. {texpackages.SETUP}")
        tools[tool] = found
    out_dir.mkdir(parents=True, exist_ok=True)
    pre = out_dir / ".diff-preamble.tex"
    pre.write_text(PREAMBLE, encoding="utf-8")
    output = {"encoding": "utf-8", "errors": "replace"} if sys.platform == "win32" else {"text": True}
    r = subprocess.run([tools["latexdiff"], "--type=UNDERLINE", f"--preamble={pre}", "--math-markup=whole",
                        "--exclude-textcmd=chapter,section,subsection,subsubsection,paragraph",
                        str(old), str(new)], capture_output=True, env=env, **output)
    pre.unlink(missing_ok=True)
    if r.returncode != 0:
        raise SystemExit(f"latexdiff failed:\n{r.stderr[-2000:]}")
    text = r.stdout
    added = len(re.findall(r"\\DIFadd(?:FL)?\{", text))
    deleted = len(re.findall(r"\\DIFdel(?:FL)?\{", text))
    # A changed longtable column spec leaves \DIF...end right before \caption, which
    # in a longtable is a \noalign and must open its row ("Misplaced \noalign").
    text = re.sub(r"\\DIF(add|del)begin(\s*\\begin\{longtable\}.*?)\\DIF\1end(\s*\\caption)",
                  r"\2\3", text, flags=re.S)
    if text.count(r"\begin{document}") != 1:
        raise SystemExit("the diff has no single \\begin{document}")
    head = (LINENO if lineno else "") + (STAMP.replace("TEXT", stamp) if stamp else "")
    text = text.replace(r"\begin{document}", head + "\\begin{document}" + ("\n\\linenumbers" if lineno else ""), 1)

    stem = "_mk_reviewdiff"
    staged = compile_dir / f"{stem}.tex"
    staged.write_text(text, encoding="utf-8")
    try:
        bib = "biber" if r"\addbibresource" in text else "bibtex" if re.search(r"\\bibliography\{", text) else None
        for n in range(3):
            cmd = [tools[engine], "-interaction=nonstopmode", "-halt-on-error", "-file-line-error", staged.name]
            for attempt in range(2):
                result = subprocess.run(cmd, cwd=compile_dir, capture_output=True, text=True, errors="replace", env=env)
                if not result.returncode:
                    break
                output = result.stdout + result.stderr
                missing = re.search(r"File [`']([A-Za-z0-9_.+-]+)' not found", output)
                if missing and not texpackages.owned():
                    raise SystemExit(f"The diff needs {missing[1]}. {texpackages.SETUP}")
                if attempt or not missing:
                    raise SystemExit(f"The diff did not compile:\n{output[-2000:]}")
                texpackages.install_file(missing[1], env)
            if n == 0 and bib:
                found = which(bib, env)
                if not found:
                    raise SystemExit(f"The diff needs {bib}. {texpackages.SETUP}")
                result = subprocess.run([found, stem], cwd=compile_dir, capture_output=True, text=True, env=env)
                if result.returncode:
                    raise SystemExit(f"{bib} failed:\n{(result.stdout + result.stderr)[-2000:]}")
        log = compile_dir / f"{stem}.log"
        errs = re.findall(r"^(?:\S+:\d+: |! ).*", log.read_text(errors="replace", encoding="utf-8"), re.M) if log.exists() else []
        pdf = compile_dir / f"{stem}.pdf"
        if not pdf.exists():
            raise SystemExit("the diff did not compile:\n  " + "\n  ".join(errs[:8] or ["(no log)"]))
        shutil.move(str(pdf), out_dir / f"{name}.pdf")
        (out_dir / f"{name}.tex").write_text(text, encoding="utf-8")
    finally:
        for junk in compile_dir.glob(f"{stem}.*"):
            junk.unlink(missing_ok=True)
    return {"added": added, "deleted": deleted, "tex_errors": errs[:8]}

"""Create a paper repository from Scriptorium's template, and merge later template
changes into it.

    scriptorium new PATH [--defaults] [-d KEY=VALUE ...] [--template SRC] [--vcs-ref REF]
                         [--python uv|conda:NAME|""] [--no-sync] [--no-git]
    scriptorium new --describe            what can be asked for, as JSON (for the desktop app)
    scriptorium new PATH --tree [-d ...]  the files those answers would make, as JSON; writes nothing
    scriptorium update [--defaults] [-d KEY=VALUE ...] [--vcs-ref REF] [--pretend]

`new` asks a few questions (title, journal, authors, ...), writes the repository,
builds its Python environment with `uv sync`, and makes the first commit with Git
LFS set up. `--defaults` takes every unanswered question's default; `-d` answers
one, e.g. `-d journal=rsc -d title="My paper"`. `--python` names the paper's Python
when it is not to be the .venv that uv builds: a conda environment (`conda:NAME`), or
nothing yet (`""`); `uv sync` is then left for later.

`update` merges what has changed in the template since the paper was made, keeping
your own edits: conflicts are marked inline, like a git merge. It needs a clean
working tree, and a paper made from the template in a git repository.

The template is taken from, in order: --template, $SCRIPTORIUM_TEMPLATE, the git
checkout or URL Scriptorium was installed from, and the copy bundled with the
package (which `update` cannot merge from, having no history).
"""

from __future__ import annotations

import argparse
import importlib.metadata
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path
from urllib.parse import unquote, urlparse
from urllib.request import url2pathname

from . import __version__, pyenv
from .config import PACKAGE_DATA, find_repo

ANSWERS = ".copier-answers.yml"
# What the template's scriptorium.toml says above its `python` line, and what goes
# there instead when `new --python` names another Python (or none yet).
UV_COMMENT = ("# The interpreter Quarto runs figure cells with: `uv sync` builds this paper's\n"
              "# .venv from pyproject.toml, and `uv` selects it on every platform.\n")
OTHER_PYTHON_COMMENT = ("# The interpreter Quarto runs figure cells with: `scriptorium env` says which it is\n"
                        "# and what it lacks, and `scriptorium env use` names another.\n")
BUNDLED = PACKAGE_DATA  # holds copier.yml, questions.yml and template/


def is_git_root(path: Path) -> bool:
    return (path / ".git").exists()


def installed_from() -> tuple[str, str | None] | None:
    """The git source this package was installed from, per its PEP 610 record:
    (copier source, commit) for `uv tool install git+URL` or a local checkout."""
    try:
        raw = importlib.metadata.distribution("scriptorium").read_text("direct_url.json")
    except importlib.metadata.PackageNotFoundError:
        return None
    if not raw:
        return None
    info = json.loads(raw)
    url = info.get("url", "")
    vcs = info.get("vcs_info") or {}
    if vcs.get("vcs") == "git":
        src = url if url.startswith("git+") or url.endswith(".git") else f"git+{url}"
        return src, vcs.get("commit_id")
    if url.startswith("file://"):
        parsed = urlparse(url)
        if sys.platform == "win32":
            location = f"//{parsed.netloc}{parsed.path}" if parsed.netloc else parsed.path
            path = Path(url2pathname(location))
        else:
            path = Path(unquote(parsed.path))
        if (path / "copier.yml").exists() and is_git_root(path):
            return str(path), None
    return None


def source_checkout() -> Path | None:
    """The Scriptorium git checkout this module is running from, if any (a
    development install)."""
    module = Path(__file__).resolve()
    p = module.parents[2]
    if module.parent == p / "src" / "scriptorium" and (p / "copier.yml").is_file() and is_git_root(p):
        return p
    return None


def template_source(explicit: str | None) -> tuple[str, str | None, bool]:
    """(copier source, vcs ref, can be updated from) for a new paper."""
    if explicit:
        return explicit, None, True
    if env := os.environ.get("SCRIPTORIUM_TEMPLATE"):
        return env, None, True
    root = os.environ.get("SCRIPTORIUM_TOOLCHAIN")
    if root and Path(sys.executable).resolve().is_relative_to(Path(root).resolve()):
        return str(BUNDLED), None, False
    if checkout := source_checkout():
        return str(checkout), None, True
    if found := installed_from():
        return found[0], found[1], True
    return str(BUNDLED), None, False


TEMPLATE_PATHS = ("copier.yml", "src/scriptorium/data")


def pin_local(src: str, ref: str | None) -> str | None:
    """For a template in a local git checkout, the commit to use: `ref` if given,
    else the checkout's HEAD commit. Copier would otherwise take HEAD *with* any
    uncommitted changes, as a temporary commit the paper could never be updated
    from. Warns when template files have uncommitted changes that are left out."""
    path = Path(src).expanduser()
    if ref or not (path.is_dir() and is_git_root(path)):
        return ref
    head = git_quiet(path, "rev-parse", "HEAD").stdout.strip()
    dirty = git_quiet(path, "status", "--porcelain", "--", *TEMPLATE_PATHS).stdout.strip()
    if dirty:
        print(f"note: {path} has uncommitted template changes, which are left out; commit them to include "
              "them (or pass --vcs-ref HEAD to include them in a paper that then cannot be updated)")
    return head or None


def new_ref(src: str, ref: str | None) -> tuple[str | None, str | None]:
    """What a new paper is made from, for a template in a local git checkout:
    (the ref to hand Copier, the commit that uncommitted template changes sit on).

    A clean checkout is pinned to its HEAD commit, as `pin_local` does. One whose
    template files have uncommitted changes is taken as it stands: asked for HEAD,
    Copier makes a throwaway commit of the working files and renders that. Someone
    trying a template change before committing it gets the paper they expect; the
    second value is then the real HEAD commit, which `cmd_new` writes down as where
    the paper came from, since the throwaway commit exists nowhere."""
    path = Path(src).expanduser()
    if ref or not (path.is_dir() and is_git_root(path)):
        return ref, None
    dirty = git_quiet(path, "status", "--porcelain", "--", *TEMPLATE_PATHS).stdout.strip()
    if not dirty:
        return git_quiet(path, "rev-parse", "HEAD").stdout.strip() or None, None
    return "HEAD", git_quiet(path, "describe", "--tags", "--always").stdout.strip() or None


def say(msg: str) -> None:
    print(msg, flush=True)


def shown(path: Path) -> str:
    """A path as the user would type it: relative when it is under the current folder."""
    try:
        return str(path.relative_to(Path.cwd()))
    except ValueError:
        return str(path)


def slugify(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-") or "paper"


def git_identity() -> dict[str, str]:
    out = {}
    for key, answer in (("user.name", "author_name"), ("user.email", "author_email")):
        r = subprocess.run(["git", "config", "--get", key], capture_output=True, text=True,
                           encoding="utf-8" if sys.platform == "win32" else None,
                           stdin=subprocess.DEVNULL) if shutil.which("git") else None
        if r and r.returncode == 0 and r.stdout.strip():
            out[answer] = r.stdout.strip()
    return out


def parse_data(items: list[str] | None) -> dict:
    """`-d key=value` answers, with true/false/yes/no read as booleans."""
    data = {}
    for item in items or []:
        if "=" not in item:
            raise SystemExit(f"error: -d needs KEY=VALUE, got {item!r}")
        k, v = item.split("=", 1)
        low = v.lower()
        data[k.strip()] = True if low in ("true", "yes") else False if low in ("false", "no") else v
    return data


def read_answers(repo: Path) -> dict:
    import yaml
    path = repo / ANSWERS
    if not path.exists():
        return {}
    return yaml.safe_load(path.read_text(encoding="utf-8")) or {}


def record_commit(path: Path, commit: str) -> None:
    """Write `_commit` as a quoted YAML string so all-digit or numeric-looking SHAs stay strings."""
    line = f"_commit: {json.dumps(commit)}"
    path.write_text(re.sub(r"^_commit:.*$", lambda _: line, path.read_text(encoding="utf-8"), count=1, flags=re.M), encoding="utf-8")


def git_quiet(repo: Path, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["git", *args], cwd=repo, capture_output=True, text=True, stdin=subprocess.DEVNULL,
                          encoding="utf-8" if sys.platform == "win32" else None)


def template_questions(src: str, ref: str | None) -> dict:
    """The template's questions as a new paper will be asked them: from the commit the
    template is taken at, when it comes from a local checkout (whose uncommitted
    changes `new` leaves out), else from the files."""
    import yaml
    rel = "src/scriptorium/data/questions.yml"
    path = Path(src).expanduser()
    if ref and path.is_dir() and is_git_root(path):
        shown = git_quiet(path, "show", f"{ref}:{rel}")
        if shown.returncode == 0:
            return yaml.safe_load(shown.stdout) or {}
    for candidate in (path / rel, path / "questions.yml", BUNDLED / "questions.yml"):
        if candidate.is_file():
            return yaml.safe_load(candidate.read_text(encoding="utf-8")) or {}
    return {}


def layout_keys(questions: dict, names: list[str]) -> list[str]:
    """The answers the paper's layout depends on: those named in a template file's or
    folder's own name (`[% if include_si %]SI.qmd[% endif %].jinja`), and those such an
    answer is worked out from (the citation style's file follows the journal)."""
    asked = [k for k, q in questions.items() if not k.startswith("_") and isinstance(q, dict)]
    direct = [k for k in asked if any(re.search(rf"\b{re.escape(k)}\b", n) for n in names)]
    behind = [k for k in asked if any(re.search(rf"\b{re.escape(k)}\b", str(questions[d].get("default", "")))
                                      for d in direct if d != k)]
    return [k for k in asked if (k in direct or k in behind) and questions[k].get("when") is not False]


def own_journal(data: dict, questions: dict) -> tuple[dict, str | None]:
    """A journal of the author's own, asked for as the new paper's (`-d journal=KEY`).
    The template knows only the journals that ship, so the answers are given back with
    the journal's publisher in its place (`acs`, `rsc`, or `generic` when it has none),
    with the key, for `cmd_new` to make the journal the paper's once the files are
    written. Anything else comes back as it was, for Copier to take or refuse."""
    chosen = data.get("journal")
    choices = set(((questions.get("journal") or {}).get("choices") or {}).values())
    if not isinstance(chosen, str) or not chosen or chosen in choices:
        return data, None
    from . import formats
    info = formats.journals().get(chosen)
    if not info or info.get("origin") != "personal":
        return data, None
    family = info.get("family") if info.get("family") in choices else "generic"
    return {**data, "journal": family}, chosen


def describe(template: str | None = None, vcs_ref: str | None = None) -> dict:
    """What a new paper can be asked for, for a window that offers it: the templates
    (one per journal `new` knows), each field's default, git's identity for the author's
    fields, the answers the layout depends on, and the tools the later steps need."""
    src, ref, _ = template_source(template)
    path = Path(src).expanduser()
    ref, base = new_ref(src, vcs_ref or ref)
    # with uncommitted template changes the working files are what `new` uses: read those
    questions = template_questions(src, None if base else ref)
    fields = {k: q for k, q in questions.items() if not k.startswith("_") and isinstance(q, dict) and q.get("when") is not False}
    plain = {k: q.get("default") for k, q in fields.items()
             if not (isinstance(q.get("default"), str) and re.search(r"\[\[|\[%", q["default"]))}
    templates = [{"id": value, "name": label} for label, value in (fields.get("journal", {}).get("choices") or {}).items()]
    try:   # the journals' own names and publishers, where the formats module knows them
        from . import formats
        known = formats.journals()
        for t in templates:
            info = known.get(t["id"]) or {}
            named = {"full_name": info.get("name"), "short_name": info.get("short_name"),
                     "publisher": info.get("publisher"), "family": info.get("family")}
            t.update({k: v for k, v in named.items() if v})
        # the author's own journals: a paper can be made for one (see own_journal)
        for key, info in known.items():
            if info.get("origin") == "personal" and key not in {t["id"] for t in templates}:
                named = {"id": key, "name": info.get("name") or key, "full_name": info.get("name"),
                         "short_name": info.get("short_name"), "publisher": info.get("publisher"),
                         "family": info.get("family"), "origin": "personal"}
                templates.append({k: v for k, v in named.items() if v})
    except Exception:   # noqa: BLE001  (the list still serves without them)
        pass
    names = []
    for candidate in (path / "src/scriptorium/data/template", path / "template", BUNDLED / "template"):
        if candidate.is_dir():
            names = [p.relative_to(candidate).as_posix() for p in candidate.rglob("*")]
            break
    lfs = bool(shutil.which("git")) and subprocess.run(["git", "lfs", "version"], capture_output=True,
                                                        stdin=subprocess.DEVNULL).returncode == 0
    return {"templates": templates, "defaults": plain, "help": {k: q.get("help", "") for k, q in fields.items()},
            "identity": git_identity(), "layout_keys": layout_keys(questions, names),
            "tools": {"uv": bool(shutil.which("uv")), "git": bool(shutil.which("git")), "git_lfs": lfs}}


def tree(a) -> list[str]:
    """The files the answers would make, by making them in a temporary folder: the
    template is the only place that knows the layout."""
    import contextlib
    import tempfile

    import copier
    with contextlib.redirect_stdout(sys.stderr):   # the JSON alone goes to stdout
        src, ref, _ = template_source(a.template)
        ref, base = new_ref(src, a.vcs_ref or ref)
        name = Path(a.path).name if a.path else "paper"
        data, _ = own_journal(parse_data(a.data), template_questions(src, None if base else ref))
        with tempfile.TemporaryDirectory(prefix="scriptorium-tree-") as tmp:
            dst = Path(tmp) / name
            copier.run_copy(src, dst, data=data, user_defaults={"slug": slugify(name), **git_identity()},
                            defaults=True, vcs_ref=ref, quiet=True, unsafe=False)
            return sorted(p.relative_to(dst).as_posix() for p in dst.rglob("*") if p.is_file())


def cmd_new(a) -> int:
    import copier

    if a.describe:
        print(json.dumps(describe(a.template, a.vcs_ref)))
        return 0
    if a.tree:
        print(json.dumps(tree(a)))
        return 0
    if not a.path:
        print("error: give the folder to make the paper in", file=sys.stderr)
        return 2
    dst = Path(a.path).expanduser().resolve()
    # the Finder leaves a .DS_Store in a folder it has shown: that is still an empty folder
    # (the app's own check says so too, and the template's .gitignore keeps it out of the commit)
    if dst.exists() and any(p.name != ".DS_Store" for p in dst.iterdir()):
        print(f"error: {dst} exists and is not empty")
        return 1
    src, ref, updatable = template_source(a.template)
    ref, base = new_ref(src, a.vcs_ref or ref)
    say(f"scaffolding {shown(dst)} from {src}" + (" as it is now" if base else f" at {ref[:10]}" if ref else ""))
    user_defaults = {"slug": slugify(dst.name), **git_identity()}
    data, personal = own_journal(parse_data(a.data), template_questions(src, None if base else ref))
    copier.run_copy(src, dst, data=data, user_defaults=user_defaults,
                    defaults=a.defaults, vcs_ref=ref, quiet=a.quiet, unsafe=False)
    if base:
        # Copier recorded its throwaway commit, which no repository has: record the commit the
        # changes sit on, the nearest thing `scriptorium update` can later merge from
        record_commit(dst / ANSWERS, base)
    answers = read_answers(dst)
    say(f"wrote {shown(dst)}")
    if base:
        print(f"note: the template in {src} has changes that are not committed yet, and this paper was made with "
              f"them. It is recorded as made from {base}, the commit they sit on, and `scriptorium update` merges "
              "later template changes from there. If the paper uses something only those changes bring (a journal "
              f"the committed template does not have), set `_commit` in {ANSWERS} to the commit they go in as, once "
              "they are committed, before the first update.")
    if personal:
        # one of the author's own journals: the paper was made for its publisher, and is now made the
        # journal's, figure sizes and all, before the first commit
        from . import journals
        journals.use(personal, start=dst, figure_sizes=True)
        say(f"journal = {json.dumps(personal)} in scriptorium.toml, one of your own journals, with its figure sizes")
    if a.python is not None and a.python != "uv":
        # another Python than the .venv uv builds: written down before the first commit
        wrote = pyenv.set_python(dst, a.python)
        # the template's comment on that line describes the .venv, which this paper does not use
        settings = dst / "scriptorium.toml"
        text = settings.read_text(encoding="utf-8")
        settings.write_text(text.replace(UV_COMMENT, OTHER_PYTHON_COMMENT, 1), encoding="utf-8")
        say(f"python = {json.dumps(wrote)} in scriptorium.toml" if wrote else
            "no Python named in scriptorium.toml: it is chosen automatically until you name one")
        a.no_sync = True
    if not updatable:
        print("note: made from the template bundled with the package, which has no git history, so "
              "`scriptorium update` cannot merge template changes into this paper. Install Scriptorium "
              "from its git repository, or set SCRIPTORIUM_TEMPLATE, to scaffold updatable papers.")

    problems = []
    env = os.environ.copy()
    env.pop("VIRTUAL_ENV", None)

    def problem(step: str, message: str) -> None:
        problems.append({"step": step, "message": message})
        print(message)

    def setup(step: str, *cmd: str) -> bool:
        detail = ""
        try:
            with subprocess.Popen(cmd, cwd=dst, env=env, stdin=subprocess.DEVNULL,
                                  stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                  text=True, errors="replace") as child:
                for line in child.stdout:
                    detail = (detail + line)[-2000:]
                    if step == "uv-sync":
                        print(line, end="", file=sys.stderr, flush=True)
                status = child.wait()
        except OSError as exc:
            problem(step, f"{' '.join(cmd)} failed: {exc}")
            return False
        if status:
            problem(step, f"{' '.join(cmd)} failed (exit {status}): {detail.strip()}")
            return False
        return True

    if a.no_sync:
        print("skipped `uv sync` (--no-sync): run it in the paper before rendering")
    else:
        say("  $ uv sync")
        args = pyenv.bundled_uv_args(dst)
        if args:
            env.update(UV_PYTHON=env["SCRIPTORIUM_BUNDLED_PYTHON"], UV_PYTHON_DOWNLOADS="never")
        setup("uv-sync", "uv", "sync", *args)

    if a.no_git:
        print("skipped git (--no-git)")
    elif setup("git-commit", "git", "init", "-q", "-b", "main"):
        if answers.get("use_lfs") and setup("git-lfs", "git", "lfs", "install", "--local"):
            print("Git LFS set up for this repository")
        if not git_quiet(dst, "config", "--get", "user.email").stdout.strip():
            for key, answer in (("user.name", "author_name"), ("user.email", "author_email")):
                if value := answers.get(answer):
                    setup("git-commit", "git", "config", "--local", key, value)
        if setup("git-commit", "git", "add", "-A") and setup(
            "git-commit", "git", "commit", "-q", "-m", f"Scaffold from the Scriptorium {__version__} template"
        ):
            print("first commit made (git log to see it)")

    if problems:
        print(f"Created {shown(dst)} with {len(problems)} setup problem(s).")
    else:
        say(f"\nnext:\n  cd {shown(dst)}\n  scriptorium doctor\n  uv run quarto render manuscript.qmd --to pdf")
    if a.report_json:
        print(json.dumps({"path": str(dst), "problems": problems}))
    return 0


def update_source(repo: Path) -> str:
    answers = read_answers(repo)
    src = answers.get("_src_path")
    if not src:
        raise ValueError(f"No template source is recorded in {ANSWERS}. Open a paper created from a template.")
    if not src.startswith(("git+", "gh:", "gl:", "http", "git@")) and not is_git_root(Path(src)):
        installed = Path(src).resolve() == BUNDLED.resolve() or Path(src).parts[-3:] == ("site-packages", "scriptorium", "data")
        label = "The installed template" if installed else f"The template at {src}"
        raise ValueError(f"{label} is not a git repository. Copier has no Git history to merge. "
                         f"Set _src_path in {ANSWERS} to the template’s Git repository and _commit to the revision "
                         "used to create this paper.")
    if not answers.get("_commit"):
        raise ValueError(f"Set _commit in {ANSWERS} to the original template revision before updating.")
    return src


def cmd_update(a) -> int:
    import copier
    from copier.errors import UserMessageError

    repo = find_repo()
    try:
        src = update_source(repo)
    except ValueError as e:
        print(f"error: {e}")
        return 1
    ref = pin_local(src, a.vcs_ref)
    try:
        copier.run_update(repo, data=parse_data(a.data), defaults=a.defaults, vcs_ref=ref,
                          overwrite=True, skip_answered=True, conflict="inline", pretend=a.pretend,
                          quiet=a.quiet, unsafe=False)
    except UserMessageError as e:
        print(f"error: {e}")
        return 1
    except ValueError as e:
        # Copier renders the template as it was at the paper's recorded commit, with the paper's answers
        if "Invalid choice" not in str(e):
            raise
        print(f"error: {e}\nThe template at {read_answers(repo).get('_commit')}, the commit this paper is recorded as "
              "made from, does not have that answer. A paper made from template changes that were not committed "
              f"yet is recorded at the commit before them: set `_commit` in {ANSWERS} to the commit those changes "
              "went in as, commit that, and run `scriptorium update` again.")
        return 1
    if not a.pretend:
        print("\nupdated. Review with `git diff`, resolve any conflict markers, then commit.")
    return 0


def main(argv: list[str] | None = None, prog: str | None = None) -> int:
    ap = argparse.ArgumentParser(prog=prog, description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)

    def common(p: argparse.ArgumentParser) -> None:
        p.add_argument("--defaults", action="store_true", help="answer every unanswered question with its default")
        p.add_argument("-d", "--data", action="append", metavar="KEY=VALUE", help="answer a question (repeatable)")
        p.add_argument("--vcs-ref", help="the template's git tag or commit to use (default: its latest tag, else HEAD)")
        p.add_argument("-q", "--quiet", action="store_true")

    p = sub.add_parser("new", help="scaffold a new paper repository")
    p.add_argument("path", nargs="?")
    common(p)
    p.add_argument("--python", metavar="VALUE", help='the paper\'s Python: uv (the default: a .venv built by `uv sync`), '
                   'conda:NAME, or "" to decide later; anything but uv leaves `uv sync` for later')
    p.add_argument("--report-json", action="store_true", help="end with the created paper path and setup problems as JSON")
    p.add_argument("--describe", action="store_true", help="print what can be asked for, as JSON, and write nothing")
    p.add_argument("--tree", action="store_true", help="print the files the answers would make, as JSON, and write nothing")
    p.add_argument("--template", help="a Copier template source: path, git URL or gh:owner/repo")
    p.add_argument("--no-sync", action="store_true", help="do not run `uv sync`")
    p.add_argument("--no-git", action="store_true", help="do not git init, set up LFS, or commit")
    p.set_defaults(fn=cmd_new)
    p = sub.add_parser("update", help="merge template changes into this paper")
    common(p)
    p.add_argument("--pretend", action="store_true", help="show what would change, write nothing")
    p.set_defaults(fn=cmd_update)
    a = ap.parse_args(argv)
    return a.fn(a)


if __name__ == "__main__":
    sys.exit(main())

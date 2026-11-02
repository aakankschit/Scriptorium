"""Create a paper repository from Scriptorium's template, and merge later template
changes into it.

    scriptorium new PATH [--defaults] [-d KEY=VALUE ...] [--template SRC] [--vcs-ref REF]
                         [--no-sync] [--no-git]
    scriptorium update [--defaults] [-d KEY=VALUE ...] [--vcs-ref REF] [--pretend]

`new` asks a few questions (title, journal, authors, ...), writes the repository,
builds its Python environment with `uv sync`, and makes the first commit with Git
LFS set up. `--defaults` takes every unanswered question's default; `-d` answers
one, e.g. `-d journal=rsc -d title="My paper"`.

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

from . import __version__
from .config import PACKAGE_DATA, find_repo

ANSWERS = ".copier-answers.yml"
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
        path = Path(unquote(urlparse(url).path))
        if (path / "copier.yml").exists() and is_git_root(path):
            return str(path), None
    return None


def source_checkout() -> Path | None:
    """The Scriptorium git checkout this module is running from, if any (a
    development install)."""
    for p in Path(__file__).resolve().parents:
        if (p / "copier.yml").exists() and is_git_root(p):
            return p
    return None


def template_source(explicit: str | None) -> tuple[str, str | None, bool]:
    """(copier source, vcs ref, can be updated from) for a new paper."""
    if explicit:
        return explicit, None, True
    if env := os.environ.get("SCRIPTORIUM_TEMPLATE"):
        return env, None, True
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
        r = subprocess.run(["git", "config", "--get", key], capture_output=True, text=True) \
            if shutil.which("git") else None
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
    return yaml.safe_load(path.read_text()) or {}


def run(cmd: list[str], cwd: Path, env: dict | None = None) -> bool:
    say("  $ " + " ".join(cmd))
    r = subprocess.run(cmd, cwd=cwd, env=env)
    return r.returncode == 0


def git_quiet(repo: Path, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["git", *args], cwd=repo, capture_output=True, text=True)


def cmd_new(a) -> int:
    import copier

    dst = Path(a.path).expanduser().resolve()
    if dst.exists() and any(dst.iterdir()):
        print(f"error: {dst} exists and is not empty")
        return 1
    src, ref, updatable = template_source(a.template)
    ref = pin_local(src, a.vcs_ref or ref)
    say(f"scaffolding {shown(dst)} from {src}" + (f" at {ref[:10]}" if ref else ""))
    user_defaults = {"slug": slugify(dst.name), **git_identity()}
    copier.run_copy(src, dst, data=parse_data(a.data), user_defaults=user_defaults,
                    defaults=a.defaults, vcs_ref=ref, quiet=a.quiet, unsafe=False)
    answers = read_answers(dst)
    say(f"wrote {shown(dst)}")
    if not updatable:
        print("note: made from the template bundled with the package, which has no git history, so "
              "`scriptorium update` cannot merge template changes into this paper. Install Scriptorium "
              "from its git repository, or set SCRIPTORIUM_TEMPLATE, to scaffold updatable papers.")

    if a.no_sync:
        print("skipped `uv sync` (--no-sync): run it in the paper before rendering")
    elif shutil.which("uv"):
        env = {k: v for k, v in os.environ.items() if k != "VIRTUAL_ENV"}
        if not run(["uv", "sync"], dst, env):
            print("`uv sync` failed; fix the error above, then run it again in the paper")
    else:
        print("uv not found: install it (https://docs.astral.sh/uv/), then run `uv sync` in the paper")

    if a.no_git:
        print("skipped git (--no-git)")
    elif not shutil.which("git"):
        print("git not found: the paper is not under version control yet")
    else:
        git_quiet(dst, "init", "-q", "-b", "main")
        if answers.get("use_lfs"):
            if git_quiet(dst, "lfs", "version").returncode == 0:
                git_quiet(dst, "lfs", "install", "--local")
                print("Git LFS set up for this repository")
            else:
                print("git-lfs is not installed: install it (https://git-lfs.com), then run `git lfs install` "
                      "in the paper before committing figures or data")
        git_quiet(dst, "add", "-A")
        r = git_quiet(dst, "commit", "-q", "-m", f"Scaffold from the Scriptorium {__version__} template")
        if r.returncode == 0:
            print("first commit made (git log to see it)")
        else:
            print(f"git commit failed, so nothing is committed yet:\n{r.stderr.strip()}")

    say(f"\nnext:\n  cd {shown(dst)}\n  scriptorium doctor\n  uv run quarto render manuscript.qmd --to pdf")
    return 0


def cmd_update(a) -> int:
    import copier
    from copier.errors import UserMessageError

    repo = find_repo()
    if not (repo / ANSWERS).exists():
        print(f"error: no {ANSWERS} in {repo}: this paper was not made by `scriptorium new`")
        return 1
    src = read_answers(repo).get("_src_path", "")
    if src and not src.startswith(("git+", "gh:", "gl:", "http", "git@")) and not is_git_root(Path(src)):
        print(f"error: this paper was made from {src}, which is not a git repository, so there is no "
              f"history to merge template changes from. To track the template, set `_src_path` in {ANSWERS} "
              "to a Scriptorium git checkout or URL and `_commit` to the commit the paper was made from.")
        return 1
    ref = pin_local(src, a.vcs_ref)
    try:
        copier.run_update(repo, data=parse_data(a.data), defaults=a.defaults, vcs_ref=ref,
                          overwrite=True, skip_answered=True, conflict="inline", pretend=a.pretend,
                          quiet=a.quiet, unsafe=False)
    except UserMessageError as e:
        print(f"error: {e}")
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
    p.add_argument("path")
    common(p)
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

"""`scriptorium serve`: the package over JSON-RPC 2.0, for the desktop app.

One JSON object per line on stdin, one per line on stdout:

    -> {"jsonrpc": "2.0", "id": 1, "method": "paper.open"}
    <- {"jsonrpc": "2.0", "id": 1, "result": {...}}

The server works in the paper's folder for its whole life, so the code the CLI
runs from that folder (the ledger, the include walk) is reused unchanged. Its own
stdout carries only the protocol: anything the reused code prints goes to stderr.
A handler that ends in `SystemExit`, as the CLI's error paths do, answers with an
error instead of ending the server.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import threading
import traceback
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Callable

from . import __version__
from . import config as kitconfig
from . import sends
from .project import INCLUDE_RE

PARSE_ERROR = -32700
INVALID_REQUEST = -32600
METHOD_NOT_FOUND = -32601
INTERNAL_ERROR = -32603
COMMAND_ERROR = -32000   # the reused code gave up with a message (SystemExit)

# Folders that never hold the paper's own sources.
SKIP_DIRS = {"_output", "_site", "_book", "_freeze", "_extensions", "node_modules", "__pycache__"}
# Top-level files worth opening beside the sources.
SUPPORT_FILES = ("_quarto.yml", "references.bib", kitconfig.CONFIG_NAME, kitconfig.LEGACY_CONFIG_NAME)

METHODS: dict[str, tuple[Callable[[dict], Any], bool]] = {}


def method(name: str, slow: bool = False):
    """Register a handler. A `slow` one runs on the thread pool, so it does not hold
    up the quick ones behind it."""
    def register(fn: Callable[[dict], Any]):
        METHODS[name] = (fn, slow)
        return fn
    return register


# ---------------------------------------------------------------------------
# The paper
# ---------------------------------------------------------------------------

def include_tree(doc: Path, repo: Path) -> list[dict]:
    """`doc` and every file it includes, depth first, each once: its path from the
    repository, how deep it is nested, and the line of the include that pulls it in."""
    out: list[dict] = []
    seen: set[Path] = set()

    def walk(p: Path, depth: int, line: int | None) -> None:
        p = p.resolve()
        if p in seen or not p.exists():
            return
        seen.add(p)
        try:
            rel = p.relative_to(repo).as_posix()
        except ValueError:
            return   # an include from outside the repository: not ours to edit
        out.append({"path": rel, "depth": depth, "include_line": line})
        for n, text in enumerate(p.read_text(errors="ignore").splitlines(), 1):
            for m in INCLUDE_RE.finditer(text):
                walk(p.parent / m.group(1), depth + 1, n)

    walk(doc, 0, None)
    return out


def other_sources(repo: Path, listed: set[str]) -> list[str]:
    """Sources the documents do not include: .qmd files up to one folder down, and
    the support files at the top."""
    found: list[str] = []
    for pattern in ("*.qmd", "*/*.qmd"):
        for p in sorted(repo.glob(pattern)):
            rel = p.relative_to(repo)
            if any(part.startswith(".") or part in SKIP_DIRS for part in rel.parts):
                continue
            if rel.as_posix() not in listed:
                found.append(rel.as_posix())
    found += [n for n in SUPPORT_FILES if (repo / n).exists()]
    return found


@method("ping")
def ping(_: dict) -> dict:
    return {"version": __version__, "cwd": os.getcwd()}


@method("paper.open")
def paper_open(_: dict) -> dict:
    """The paper as the app shows it: its documents (the manuscript, then the SI),
    each with the files it includes in order, the other sources, and the settings."""
    cfg = kitconfig.load()
    repo = Path(cfg["repo"]).resolve()
    root = sends.root_document(cfg, repo)
    docs = []
    listed: set[str] = set()
    for doc in sends.documents(cfg, repo, root):
        files = include_tree(doc, repo)
        if not files:
            continue
        listed.update(f["path"] for f in files)
        docs.append({"path": files[0]["path"], "title": sends.title_of(doc, root), "files": files})
    return {
        "version": __version__,
        "repo": str(repo),
        "name": repo.name,
        "title": sends.paper_title(repo, root) if root.exists() else repo.name,
        "work_dir": cfg["work_dir"],
        "documents": docs,
        "others": other_sources(repo, listed),
        "python": cfg.get("python"),
        "reviews_dir": cfg.get("reviews_dir") or "reviews",
        "has_config": kitconfig.config_path(repo).exists(),
        "config": {k: v for k, v in cfg.items() if k != "journal_profile"},
    }


# ---------------------------------------------------------------------------
# The protocol
# ---------------------------------------------------------------------------

class Server:
    def __init__(self, out) -> None:
        self.out = out
        self.write_lock = threading.Lock()
        self.work_lock = threading.Lock()   # the reused code shares one working folder and one ledger
        self.pool = ThreadPoolExecutor(max_workers=4, thread_name_prefix="scriptorium")

    def send(self, message: dict) -> None:
        line = json.dumps({"jsonrpc": "2.0", **message}, ensure_ascii=False, default=str)
        with self.write_lock:
            self.out.write(line + "\n")
            self.out.flush()

    def error(self, rid, code: int, message: str, data: str | None = None) -> None:
        err: dict = {"code": code, "message": message}
        if data:
            err["data"] = data
        self.send({"id": rid, "error": err})

    def run(self, rid, fn: Callable[[dict], Any], params: dict, slow: bool) -> None:
        try:
            if slow:
                result = fn(params)
            else:
                with self.work_lock:
                    result = fn(params)
        except SystemExit as e:
            code = e.code
            message = code if isinstance(code, str) else f"the command stopped (exit {code})"
            self.error(rid, COMMAND_ERROR, message)
        except Exception as e:   # noqa: BLE001  (one bad request must not end the server)
            self.error(rid, INTERNAL_ERROR, f"{type(e).__name__}: {e}", traceback.format_exc()[-4000:])
        else:
            if rid is not None:
                self.send({"id": rid, "result": result})

    def handle(self, line: str) -> bool:
        """Answer one request line. False once the client asks to shut down."""
        try:
            req = json.loads(line)
        except ValueError as e:
            self.error(None, PARSE_ERROR, f"not JSON: {e}")
            return True
        if not isinstance(req, dict) or not isinstance(req.get("method"), str):
            self.error(req.get("id") if isinstance(req, dict) else None, INVALID_REQUEST, "a request needs a method")
            return True
        rid, name, params = req.get("id"), req["method"], req.get("params") or {}
        if name == "shutdown":
            self.send({"id": rid, "result": True})
            return False
        if not isinstance(params, dict):
            self.error(rid, INVALID_REQUEST, "params must be an object")
            return True
        entry = METHODS.get(name)
        if entry is None:
            self.error(rid, METHOD_NOT_FOUND, f"no method {name!r}")
            return True
        fn, slow = entry
        if slow:
            self.pool.submit(self.run, rid, fn, params, True)
        else:
            self.run(rid, fn, params, False)
        return True

    def serve(self, lines) -> None:
        for line in lines:
            if line.strip() and not self.handle(line):
                break
        self.pool.shutdown(wait=True)


def main(argv: list[str] | None = None, prog: str | None = None) -> int:
    ap = argparse.ArgumentParser(prog=prog, description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--paper", default=".", help="the paper's folder (default: the current folder)")
    a = ap.parse_args(argv)
    paper = Path(a.paper).expanduser().resolve()
    if not paper.is_dir():
        print(f"error: {paper} is not a folder", file=sys.stderr)
        return 2
    os.chdir(kitconfig.find_repo(paper))
    out = sys.stdout
    sys.stdout = sys.stderr   # prints from the reused code must not reach the protocol stream
    server = Server(out)
    server.send({"method": "ready", "params": {"version": __version__, "cwd": os.getcwd()}})
    try:
        server.serve(sys.stdin)
    except KeyboardInterrupt:
        return 130
    return 0

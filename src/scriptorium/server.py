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
from . import ledger as L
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
UNLOCKED: set[Callable[[dict], Any]] = set()   # slow methods that do not take their turn at the paper
# The reused code shares one working folder and one ledger: one handler at a time works on them.
WORK_LOCK = threading.Lock()


def method(name: str, slow: bool = False, locked: bool = True):
    """Register a handler. A `slow` one runs on the thread pool, so it does not hold
    up the quick ones behind it. One that is not `locked` does not wait its turn at
    the paper either: it writes nothing, or (a call to Google) it takes WORK_LOCK
    itself, only around its own reads and writes of the ledger."""
    def register(fn: Callable[[dict], Any]):
        METHODS[name] = (fn, slow)
        if slow and not locked:
            UNLOCKED.add(fn)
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


def plugin_dir() -> str | None:
    """The Claude Code plugin's folder, when this package runs from a checkout that has
    it beside the sources. The app loads it for a chat if the author's settings do not."""
    plugin = Path(__file__).resolve().parents[2] / "plugin"
    return str(plugin) if (plugin / ".claude-plugin" / "plugin.json").exists() else None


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
        "plugin_dir": plugin_dir(),
        "has_config": kitconfig.config_path(repo).exists(),
        "config": {k: v for k, v in cfg.items() if k != "journal_profile"},
    }


# ---------------------------------------------------------------------------
# The review ledger
# ---------------------------------------------------------------------------

# What a comment card shows. The rest of a ledger entry (the PDF rectangle, the
# other lines the anchor could have been) stays in the ledger.
COMMENT_FIELDS = ("id", "seq", "page", "type", "author", "created", "comment", "quote", "quote_kind", "context",
                  "replies", "crop_size", "kind", "status", "response", "links", "group", "proposal",
                  "suggestion", "resolved_in", "flags", "updated", "document")


def reviews_dir() -> Path:
    cfg = kitconfig.load()
    return sends.reviews_path(cfg, Path(cfg["repo"]))


def comment_view(rd: Path, data: dict, c: dict) -> dict:
    """A ledger entry as the app shows it: with its round, where it is now, and
    its crop's path from the paper's folder."""
    repo = Path.cwd()
    out = {k: c.get(k) for k in COMMENT_FIELDS}
    anchor = c.get("anchor")
    file, line = L.where(c)
    crop = rd / c["crop"] if c.get("crop") else None
    out.update({
        "round": data["round"]["prefix"],
        "reviewer": data["round"].get("reviewer") or c.get("author") or "",
        "open": c["status"] not in L.CLOSED,
        "anchor": {k: anchor.get(k) for k in ("file", "line", "text")} if anchor else None,
        "where": {"file": file, "line": line, "state": (c.get("current") or {}).get("state")} if file else None,
        "crop": crop.resolve().relative_to(repo.resolve()).as_posix() if crop and crop.exists() else None,
    })
    return out


@method("ledger.rounds")
def ledger_rounds(_: dict) -> list[dict]:
    """Each round of comments, oldest first, with how many comments have each status."""
    out = []
    base = reviews_dir()
    for rd in L.rounds(base):
        data = L.load(rd)
        r = data["round"]
        counts: dict[str, int] = {}
        for c in data["comments"]:
            counts[c["status"]] = counts.get(c["status"], 0) + 1
        out.append({
            "prefix": r["prefix"], "reviewer": r.get("reviewer") or "", "round": r.get("round"),
            "received": r.get("received"), "source": r.get("source"), "folder": rd.name,
            "total": len(data["comments"]), "counts": counts,
            "open": sum(n for status, n in counts.items() if status not in L.CLOSED),
        })
    return out


@method("ledger.comments")
def ledger_comments(p: dict) -> list[dict]:
    """Every comment (of one round, with `round`), in the ledger's order."""
    return [comment_view(rd, data, c) for rd, data, c in L.all_comments(reviews_dir(), p.get("round"))]


@method("ledger.relocate", slow=True, locked=False)
def ledger_relocate(p: dict) -> dict:
    """Where each anchored sentence sits now, as `{id: {file, line, state}}`. `buffers`
    maps a file to text that is not saved yet, which is read instead of the file, so
    the answer follows the editor. Nothing is written."""
    from . import review   # here, not at the top: it needs PyMuPDF and RapidFuzz, and says so by exiting
    buffers = {os.path.normpath(k): v for k, v in (p.get("buffers") or {}).items()}

    def reader(path: Path) -> str | None:
        text = buffers.get(os.path.normpath(path))
        if text is not None:
            return text
        try:
            return path.read_text(errors="ignore")
        except OSError:
            return None

    index = review.build_index(L.source_files(), reader)
    return {c["id"]: review.relocate(c["anchor"], index)
            for _, _, c in L.all_comments(reviews_dir()) if c.get("anchor")}


def _one(p: dict, key: str, kind: type):
    value = p.get(key)
    if not isinstance(value, kind):
        raise SystemExit(f"error: {key} is needed")
    return value


@method("ledger.set")
def ledger_set(p: dict) -> dict:
    """Change a comment's status, response, kind, group or flags. Returns the comment."""
    cid = _one(p, "id", str)
    L.set_fields(reviews_dir(), cid, status=p.get("status"), kind=p.get("kind"), response=p.get("response"),
                 group=p["group"] if "group" in p else L.UNSET, resolved_in=p.get("resolved_in"),
                 flag=p.get("flag") or (), unflag=p.get("unflag") or ())
    return comment_view(*L.locate_id(reviews_dir(), cid))


@method("ledger.anchor")
def ledger_anchor(p: dict) -> dict:
    """Pin a comment to a source line. Returns the comment."""
    cid = _one(p, "id", str)
    L.set_anchor(reviews_dir(), cid, _one(p, "file", str), _one(p, "line", int))
    return comment_view(*L.locate_id(reviews_dir(), cid))


@method("ledger.locate", slow=True)
def ledger_locate(p: dict) -> list[dict]:
    """Write every anchor's present place into the ledger. Returns those that changed."""
    from . import review
    return review.locate(reviews_dir(), None, p.get("round"), bool(p.get("all")))


# ---------------------------------------------------------------------------
# The reply to a round, kept in a Google Doc
# ---------------------------------------------------------------------------

@method("google.status")
def google_status(_: dict) -> dict:
    """Whether Google's libraries are there and someone is signed in. Google is not asked."""
    from . import gdocs
    return gdocs.status()


@method("google.login", slow=True, locked=False)
def google_login(p: dict) -> dict:
    """Sign in to Google in the browser, and wait for the answer (five minutes at
    most). `client` is the OAuth client file, needed the first time only."""
    from . import gdocs
    gdocs.need_google()
    client = gdocs.saved_client(p.get("client"))
    if not client:
        raise SystemExit("error: the first sign-in needs the OAuth client file from Google Cloud Console "
                         "(`scriptorium google -h` says how to make one)")
    gdocs.login(client, timeout=float(p.get("timeout") or 300))
    return gdocs.status()


@method("reply.rounds", slow=True, locked=False)
def reply_rounds(_: dict) -> dict:
    """Each round's reply: its Google Doc, whether the Doc is behind the ledger, who
    it is shared with, which comments have no answer; and the people with an address."""
    from . import reply
    return reply.states(reviews_dir())


@method("reply.update", slow=True, locked=False)
def reply_update(p: dict) -> dict:
    """Put the round's response table in its Google Doc; with `create`, make the Doc."""
    from . import reply
    return reply.update(_one(p, "round", str), reviews_dir(), create=bool(p.get("create")), lock=WORK_LOCK)


@method("reply.diff", slow=True, locked=False)
def reply_diff(p: dict) -> dict:
    """Build the round's diff PDF (minutes, the first time). `render_in` is a copy of
    the paper to render the text in, so the paper's own outputs are not rewritten."""
    from . import reply
    return reply.diff(_one(p, "round", str), reviews_dir(), render_in=Path(p["render_in"]) if p.get("render_in") else None,
                      rebuild=bool(p.get("rebuild")), lock=WORK_LOCK)


@method("reply.share", slow=True, locked=False)
def reply_share(p: dict) -> dict:
    """Share the round's Doc with `emails`, as `role`; Google emails them unless `notify` is false."""
    from . import reply
    return reply.share(_one(p, "round", str), reviews_dir(), _one(p, "emails", list),
                       role=p.get("role") or "commenter", message=p.get("message"),
                       notify=p.get("notify") is not False, lock=WORK_LOCK)


@method("reply.html", slow=True, locked=False)
def reply_html(p: dict) -> dict:
    """The round's Doc as Google has it, as a web page."""
    from . import reply
    return reply.html(_one(p, "round", str), reviews_dir())


@method("reply.access", slow=True, locked=False)
def reply_access(p: dict) -> list[dict]:
    """Who can open the round's Doc, as Google has it."""
    from . import reply
    return reply.access(_one(p, "round", str), reviews_dir())


@method("reply.threads", slow=True, locked=False)
def reply_threads(p: dict) -> list[dict]:
    """The comments made in the round's Doc, as Google has them, each with the row it is about."""
    from . import reply
    return reply.threads(_one(p, "round", str), reviews_dir())


@method("reply.comment", slow=True, locked=False)
def reply_comment(p: dict) -> dict:
    """Add a comment to the round's Doc, about the row for comment `on` or about the whole reply."""
    from . import reply
    return reply.comment(_one(p, "round", str), reviews_dir(), _one(p, "text", str), p.get("on"))


@method("reply.answer", slow=True, locked=False)
def reply_answer(p: dict) -> dict:
    """Reply to a comment in the round's Doc; `action` resolves it or opens it again."""
    from . import reply
    return reply.answer(_one(p, "round", str), reviews_dir(), _one(p, "thread", str), p.get("text"), p.get("action"))


# ---------------------------------------------------------------------------
# The protocol
# ---------------------------------------------------------------------------

class Server:
    def __init__(self, out) -> None:
        self.out = out
        self.write_lock = threading.Lock()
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
            if slow and fn in UNLOCKED:
                result = fn(params)
            else:
                with WORK_LOCK:
                    result = fn(params)
        except SystemExit as e:
            code = e.code
            message = code if isinstance(code, str) else f"the command stopped (exit {code})"
            # `kind` names trouble the app handles itself: "sign-in", "offline", "gone"
            self.error(rid, COMMAND_ERROR, message, getattr(e, "kind", None))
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

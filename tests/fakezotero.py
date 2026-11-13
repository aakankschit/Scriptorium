"""A stand-in for the Zotero app's local API and Better BibTeX's JSON-RPC, for tests.

It answers the requests Scriptorium's client sends (src/scriptorium/zotero.py), in the
shapes captured from Zotero 10.0.9 with Better BibTeX 9.0.77, about made-up items:

    with FakeZotero(state) as z:      # z.url, z.state (change it while it runs), z.requests
        ...

or, for the desktop app's tests, as a program that reads its state file on every request
and logs each request to FILE.log, one JSON line each:

    python tests/fakezotero.py --state FILE      # prints {"url": ...} and serves

State: {"mode": "ok" | "off", "version": "10.0.9", "better_bibtex": "9.0.77" | null,
"groups": [{id, name}], "items": [{library, key, itemType, citationKey, title, creators:
[{firstName, lastName}], date, publicationTitle, DOI, collections: [keys], ...}],
"collections": [{library, key, name, parent}]}. An item may carry `zotero_bibtex` or
`bbt_bibtex`: the text its export answers instead of the one made from its fields.

The two exporters can be told apart: Zotero's BibTeX starts with an empty line, indents
with a tab and protects a capital (`{Gaussian}`); Better BibTeX's indents two spaces,
title-cases (`{{Gaussian}} Processes`) and writes `year = 2021,`. Every request, also
one that changes something (which the client must never send), is recorded.
"""

from __future__ import annotations

import argparse
import copy
import json
import re
import sys
import threading
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

USER_ID = 1234567   # made up
SKIPPED = {"attachment", "note", "annotation"}
BIBTEX_TYPES = {"journalArticle": "article", "book": "book", "bookSection": "incollection",
                "conferencePaper": "inproceedings", "thesis": "phdthesis", "report": "techreport"}

DEFAULT_STATE: dict = {"mode": "ok", "version": "10.0.9", "better_bibtex": "9.0.77", "groups": [], "items": [],
                       "collections": []}


def _library_json(state: dict, library: str) -> dict:
    if library == "user":
        return {"type": "user", "id": USER_ID, "name": "My Library", "links": {}}
    gid = int(library.split(":", 1)[1])
    name = next((g["name"] for g in state.get("groups", []) if int(g["id"]) == gid), str(gid))
    return {"type": "group", "id": gid, "name": name, "links": {}}


def _summary(creators: list[dict]) -> str:
    names = [c.get("lastName") or c.get("name") or "" for c in creators]
    if not names:
        return ""
    if len(names) == 1:
        return names[0]
    if len(names) == 2:
        return f"{names[0]} and {names[1]}"
    return f"{names[0]} et al."


def item_row(state: dict, it: dict) -> dict:
    """An item as /items answers it."""
    data = {k: v for k, v in it.items() if k not in ("library", "zotero_bibtex", "bbt_bibtex")}
    data.setdefault("itemType", "journalArticle")
    data.setdefault("collections", [])
    data.update({"version": 12, "tags": [], "relations": {}, "dateAdded": "2024-01-01T00:00:00Z",
                 "dateModified": "2024-01-01T00:00:00Z"})
    meta: dict = {"numChildren": 1}
    if data["itemType"] not in SKIPPED:
        meta["creatorSummary"] = _summary(it.get("creators") or [])
        if it.get("date"):
            meta["parsedDate"] = it["date"]
    return {"key": it["key"], "version": 12, "library": _library_json(state, it["library"]), "links": {},
            "meta": meta, "data": data}


def _matches(it: dict, q: str) -> bool:
    """Zotero's quick search: every word, ignoring case, somewhere in the title, a
    creator's name, the year or the citation key."""
    fields = [it.get("title") or "", it.get("citationKey") or "", (it.get("date") or "")[:4]]
    for c in it.get("creators") or []:
        fields += [c.get("firstName") or "", c.get("lastName") or "", c.get("name") or ""]
    fields = [f.lower() for f in fields]
    return all(any(w in f for f in fields) for w in q.lower().split())


def _authors(it: dict) -> str:
    return " and ".join(f"{c.get('lastName', '')}, {c.get('firstName', '')}".strip(", ")
                        for c in it.get("creators") or [])


def _generated_key(it: dict) -> str:
    """The key Zotero's BibTeX makes up for an item that has no citation key."""
    last = ((it.get("creators") or [{}])[0].get("lastName") or "anon").lower()
    word = next((w for w in re.findall(r"[A-Za-z]+", it.get("title") or "") if len(w) > 3), "")
    return f"{last}_{word.lower()}_{(it.get('date') or '')[:4]}"


def zotero_bibtex(it: dict) -> str:
    """Zotero's own BibTeX: an empty line first, tab indents, a capital protected."""
    if "zotero_bibtex" in it:
        return it["zotero_bibtex"]
    words = (it.get("title") or "").split()
    title = " ".join(w if i == 0 or not any(ch.isupper() for ch in w) else "{" + w + "}" for i, w in enumerate(words))
    fields = [("title", title)]
    for name, value in (("volume", it.get("volume")), ("doi", it.get("DOI")), ("journal", it.get("publicationTitle")),
                        ("author", _authors(it)), ("year", (it.get("date") or "")[:4])):
        if value:
            fields.append((name, value))
    kind = BIBTEX_TYPES.get(it.get("itemType") or "journalArticle", "misc")
    body = ",\n".join(f"\t{n} = {{{v}}}" for n, v in fields)
    return f"\n@{kind}{{{it.get('citationKey') or _generated_key(it)},\n{body}\n}}\n"


def bbt_bibtex(it: dict) -> str:
    """Better BibTeX's: two-space indents, title case with the capitals protected twice, a bare year."""
    if "bbt_bibtex" in it:
        return it["bbt_bibtex"]
    words = (it.get("title") or "").split()
    title = " ".join(w if i == 0 else "{{" + w + "}}" if any(ch.isupper() for ch in w) else w[:1].upper() + w[1:]
                     for i, w in enumerate(words))
    fields = [("title", "{" + title + "}")]
    if it.get("creators"):
        fields.append(("author", "{" + _authors(it) + "}"))
    if (it.get("date") or "")[:4]:
        fields.append(("year", it["date"][:4]))
    for name, value in (("journal", it.get("publicationTitle")), ("volume", it.get("volume")), ("doi", it.get("DOI"))):
        if value:
            fields.append((name, "{" + value + "}"))
    kind = BIBTEX_TYPES.get(it.get("itemType") or "journalArticle", "misc")
    body = ",\n".join(f"  {n} = {v}" for n, v in fields)
    return f"@{kind}{{{it['citationKey']},\n{body}\n}}\n"


class Handler(BaseHTTPRequestHandler):
    server_version = "Zotero-stand-in"
    sys_version = ""

    def log_message(self, *args) -> None:   # quiet
        pass

    # -- every method is recorded; only the reads are answered ---------------
    def do_GET(self) -> None:
        self.handle_one("GET")

    def do_POST(self) -> None:
        self.handle_one("POST")

    def do_PUT(self) -> None:
        self.handle_one("PUT")

    def do_PATCH(self) -> None:
        self.handle_one("PATCH")

    def do_DELETE(self) -> None:
        self.handle_one("DELETE")

    def handle_one(self, method: str) -> None:
        n = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(n).decode("utf-8", errors="replace") if n else ""
        fake: FakeZotero = self.server.fake   # type: ignore[attr-defined]
        fake.record({"method": method, "path": self.path, "body": body, "headers": dict(self.headers.items())})
        state = fake.current()
        try:
            status, headers, out = answer(state, method, self.path, body)
        except Exception as e:   # noqa: BLE001  (a stand-in's own mistake answers 500, as Zotero would)
            status, headers, out = 500, {"Content-Type": "text/plain"}, f"{type(e).__name__}: {e}".encode()
        self.send_response(status)
        self.send_header("X-Zotero-Version", str(state.get("version") or "10.0.9"))
        for k, v in headers.items():
            self.send_header(k, v)
        self.send_header("Content-Length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)


def _json(status: int, value, extra: dict | None = None):
    return status, {"Content-Type": "application/json", **(extra or {})}, json.dumps(value).encode()


def _text(status: int, value: str, kind: str = "text/plain"):
    return status, {"Content-Type": kind}, value.encode()


def _paged(rows: list, query: dict, default_limit: int = 25):
    start = int(query.get("start", ["0"])[0])
    limit = int(query.get("limit", [str(default_limit)])[0])
    return _json(200, rows[start:start + limit], {"Total-Results": str(len(rows)), "Zotero-API-Version": "3"})


def answer(state: dict, method: str, raw_path: str, body: str):
    """What Zotero answers a request: (status, headers, body)."""
    split = urllib.parse.urlsplit(raw_path)
    path, query = urllib.parse.unquote(split.path), urllib.parse.parse_qs(split.query, keep_blank_values=True)
    if method == "GET" and path == "/connector/ping":
        return _text(200, "<!DOCTYPE html><html><body>Zotero is running</body></html>", "text/html")
    if path == "/better-bibtex/json-rpc" and method == "POST":
        return better_bibtex(state, body)
    if path.startswith("/api/"):
        if state.get("mode") == "off":
            return _text(403, "Local API is not enabled")
        if method != "GET":
            return _text(405, "Method not allowed")
        return api(state, path, query)
    return _text(404, "No endpoint found")


def api(state: dict, path: str, query: dict):
    if path == "/api/users/0/groups":
        groups = sorted(state.get("groups", []), key=lambda g: int(g["id"]))
        rows = [{"id": int(g["id"]), "version": 5, "links": {},
                 "meta": {"created": "2024-01-01T00:00:00Z", "lastModified": "2024-01-01T00:00:00Z",
                          "numItems": sum(1 for it in state.get("items", []) if it["library"] == f"group:{g['id']}")},
                 "data": {"id": int(g["id"]), "version": 5, "name": g["name"], "description": ""}} for g in groups]
        return _paged(rows, query)
    m = re.match(r"^/api/(?:users/0|groups/(\d+))(/.*)$", path)
    if not m:
        return _text(404, "Not found")
    library = f"group:{m.group(1)}" if m.group(1) else "user"
    if library != "user" and not any(str(g["id"]) == m.group(1) for g in state.get("groups", [])):
        return _text(404, "Not found")
    rest = m.group(2)
    items = [it for it in state.get("items", []) if it["library"] == library]
    cols = [c for c in state.get("collections", []) if c["library"] == library]
    if rest == "/items/top":
        q = (query.get("q") or [""])[0]
        top = [it for it in items if not q or _matches(it, q)]
        if (query.get("format") or [""])[0] == "bibtex":   # a page of entries; an attachment or note gives none
            start = int(query.get("start", ["0"])[0])
            limit = int(query.get("limit", ["25"])[0])
            text = "".join(zotero_bibtex(it) for it in top[start:start + limit]
                           if (it.get("itemType") or "journalArticle") not in SKIPPED)
            return 200, {"Content-Type": "text/plain; charset=utf-8", "Total-Results": str(len(top))}, text.encode()
        return _paged([item_row(state, it) for it in top], query)
    m = re.match(r"^/items/([A-Z0-9]+)$", rest)
    if m:
        it = next((i for i in items if i["key"] == m.group(1)), None)
        if it is None:
            return _text(404, "Not found")
        if (query.get("format") or [""])[0] == "bibtex":
            return _text(200, zotero_bibtex(it), "text/plain; charset=utf-8")
        return _json(200, item_row(state, it))
    if rest == "/collections":
        rows = [{"key": c["key"], "version": 3, "library": _library_json(state, library), "links": {},
                 "meta": {"numCollections": sum(1 for d in cols if d.get("parent") == c["key"]),
                          "numItems": sum(1 for it in items if c["key"] in (it.get("collections") or []))},
                 "data": {"key": c["key"], "version": 3, "name": c["name"], "parentCollection": c.get("parent") or False,
                          "relations": {}}} for c in cols]
        return _paged(rows, query)
    m = re.match(r"^/collections/([A-Z0-9]+)/items/top$", rest)
    if m:
        if not any(c["key"] == m.group(1) for c in cols):
            return _text(404, "Not found")
        rows = [item_row(state, it) for it in items if m.group(1) in (it.get("collections") or [])]
        return _paged(rows, query)
    return _text(404, "Not found")


def better_bibtex(state: dict, body: str):
    if not state.get("better_bibtex"):
        return _text(404, "No endpoint found")
    try:
        req = json.loads(body)
    except ValueError:
        return _json(200, {"jsonrpc": "2.0", "error": {"code": -32700, "message": "parse error"}, "id": None})
    rid = req.get("id")
    if req.get("method") == "api.ready":
        return _json(200, {"jsonrpc": "2.0", "result": {"zotero": state.get("version"),
                                                        "betterbibtex": state["better_bibtex"]}, "id": rid})
    if req.get("method") == "item.export":
        params = req.get("params") or []
        keys, library = params[0], ("user" if len(params) < 3 else f"group:{int(params[2])}")
        items = {it.get("citationKey"): it for it in state.get("items", [])
                 if it["library"] == library and it.get("citationKey")}
        missing = [k for k in keys if k not in items]
        if missing:
            return _json(200, {"jsonrpc": "2.0", "error": {"code": -32602, "message": "not found: " + ", ".join(missing)},
                               "id": None})
        return _json(200, {"jsonrpc": "2.0", "result": "\n".join(bbt_bibtex(items[k]) for k in keys), "id": rid})
    return _json(200, {"jsonrpc": "2.0", "error": {"code": -32601, "message": "method not found"}, "id": rid})


class FakeZotero:
    """The stand-in, on a port of its own: a context manager with `.url`, `.state` and
    `.requests`. With `state_file`, the state is read from that file on every request
    and each request is appended to `<state_file>.log`."""

    def __init__(self, state: dict | None = None, state_file: Path | None = None) -> None:
        self.state = copy.deepcopy({**DEFAULT_STATE, **(state or {})})
        self.state_file = Path(state_file) if state_file else None
        self.requests: list[dict] = []
        self.lock = threading.Lock()
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.httpd.daemon_threads = True
        self.httpd.fake = self   # type: ignore[attr-defined]
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        self.thread: threading.Thread | None = None

    def current(self) -> dict:
        if self.state_file:
            return {**DEFAULT_STATE, **json.loads(self.state_file.read_text() or "{}")}
        with self.lock:
            return copy.deepcopy(self.state)

    def record(self, req: dict) -> None:
        with self.lock:
            self.requests.append(req)
            if self.state_file:
                with open(f"{self.state_file}.log", "a") as fh:
                    fh.write(json.dumps(req) + "\n")

    def __enter__(self) -> FakeZotero:
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()
        return self

    def __exit__(self, *exc) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--state", required=True, help="the state file, read again on every request")
    a = ap.parse_args(argv)
    fake = FakeZotero(state_file=Path(a.state))
    print(json.dumps({"url": fake.url}), flush=True)
    try:
        fake.httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())

"""The Zotero app on this computer, read through its local API.

Zotero 9 and later answer on http://127.0.0.1:23119 when, in Zotero's Settings under
Advanced, "Allow other applications on this computer to communicate with Zotero" is
on: `/api/...` is the Zotero web API, served from the library on this computer,
without an account or a key. Better BibTeX, when it is installed, adds a JSON-RPC
endpoint that exports entries exactly as its own exports write them.

This client only reads. It sends GET to `/connector/ping` and under `/api/`, and POST
only to Better BibTeX's JSON-RPC with `api.ready` and `item.export`; every request goes
through `Zotero._send`, which refuses anything else. It never calls Better BibTeX's
`cayw` (which opens a window in Zotero) and never changes the library.

A library is named "user" (My Library) or "group:<id>". An item, as this module gives
it, is {library, item, key, type, title, creators, year, container, doi}: `item` is
Zotero's own 8-character key, `key` the item's citation key (Zotero keeps one since
version 9) or None.
"""

from __future__ import annotations

import json
import os
import re
import socket
import urllib.error
import urllib.parse
import urllib.request

from . import __version__
from .formats import bib_pieces
from .refs import field_map, normal_doi, single_entry

DEFAULT = "http://127.0.0.1:23119"
JSON_RPC = "/better-bibtex/json-rpc"
EXPORTERS = ("better-bibtex", "zotero")
SKIPPED_TYPES = {"attachment", "note", "annotation"}
PAGE = 100
BIBTEX_PAGE = 300   # Zotero honours it, and a page of BibTeX comes back in about 0.1 s
LIBRARY = re.compile(r"user|group:\d+")

CLOSED = "error: Zotero is not open. Open Zotero and try again."
OFF = ("error: Zotero does not let other programs read its library. In Zotero's Settings, under Advanced, switch on "
       "\"Allow other applications on this computer to communicate with Zotero\", then try again.")


def base() -> str:
    """Where Zotero answers: $SCRIPTORIUM_ZOTERO, else Zotero's own port on this computer."""
    return (os.environ.get("SCRIPTORIUM_ZOTERO") or DEFAULT).rstrip("/")


_default_base = base


class ZoteroError(SystemExit):
    """Zotero could not be asked. `kind` says why, for the app: "closed" (not running),
    "off" (it does not let other programs in), "old" (before version 9), "error"."""

    def __init__(self, kind: str, message: str) -> None:
        super().__init__(message)
        self.kind = kind


def prefix(library: str) -> str:
    """The API path of a library."""
    if library == "user":
        return "/api/users/0"
    if isinstance(library, str) and LIBRARY.fullmatch(library):
        return f"/api/groups/{library.split(':', 1)[1]}"
    raise SystemExit(f"error: {library!r} is not a Zotero library (\"user\", or \"group:\" and the group's id)")


def _year(row: dict) -> str:
    for v in ((row.get("meta") or {}).get("parsedDate"), (row.get("data") or {}).get("date")):
        m = re.match(r"\d{4}", str(v or ""))
        if m:
            return m.group()
    return ""


# What Zotero puts into its text for its own window, and a list of rows should not show:
# the invisible marks it wraps each creator's name in (so that a right-to-left name does
# not reorder the line), and the little markup a title may carry (<i>In silico</i>, H<sub>2</sub>O).
MARKS = re.compile("[‎‏‪-‮⁦-⁩]")
MARKUP = re.compile(r"</?(?:i|b|em|strong|sub|sup|sc|span)\b[^>]*>", re.I)


def _shown(value) -> str:
    """A title, name or journal as a row shows it: without Zotero's marks and markup."""
    return MARKUP.sub("", MARKS.sub("", str(value or ""))).strip()


def item_of(library: str, row: dict) -> dict | None:
    """A row of the API as an item of this module; None for an attachment, note or annotation."""
    data = row.get("data") or {}
    if data.get("itemType") in SKIPPED_TYPES:
        return None
    container = next((data[n] for n in ("publicationTitle", "bookTitle", "proceedingsTitle", "websiteTitle",
                                        "publisher") if data.get(n)), "")
    return {
        "library": library, "item": row.get("key") or data.get("key"), "key": data.get("citationKey") or None,
        "type": data.get("itemType") or "", "title": _shown(data.get("title")),
        "creators": _shown((row.get("meta") or {}).get("creatorSummary")), "year": _year(row),
        "container": _shown(container), "doi": normal_doi(data.get("DOI")) or "",
    }


def _same_work(a: dict, b: dict) -> bool:
    """Two search rows that are one work in two libraries: the same citation key, and the
    same DOI (or, when either lacks one, the same title)."""
    if not a["key"] or a["key"] != b["key"]:
        return False
    if a["doi"] and b["doi"]:
        return a["doi"] == b["doi"]
    return a["title"].strip().lower() == b["title"].strip().lower()


class Zotero:
    """The Zotero app at `base` (default: base())."""

    def __init__(self, base: str | None = None, timeout: float = 10.0) -> None:
        self.base = (base or _default_base()).rstrip("/")
        self.timeout = timeout
        # no proxy: Zotero is on this computer, and a proxy has no business seeing the library
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    # -- the one way out ----------------------------------------------------
    def _send(self, method: str, path: str, query: dict | None = None, body: dict | None = None):
        """One request: (status, headers, body bytes). Only reads are let through."""
        plain = ".." not in path.split("/") and not set("?#\\") & set(path)
        reads = method == "GET" and (path == "/connector/ping" or path.startswith("/api/"))
        exports = (method == "POST" and path == JSON_RPC and isinstance(body, dict)
                   and body.get("method") in ("api.ready", "item.export"))
        allowed = plain and (reads or exports)
        if not allowed:
            raise AssertionError(f"Scriptorium only reads Zotero: {method} {path} is not sent")
        url = self.base + urllib.parse.quote(path, safe="/:@")
        if query:
            url += "?" + urllib.parse.urlencode(query, quote_via=urllib.parse.quote)
        data = json.dumps(body).encode() if body is not None else None
        headers = {"User-Agent": f"scriptorium/{__version__}"}
        if data is not None:
            headers.update({"Content-Type": "application/json", "Accept": "application/json"})
        req = urllib.request.Request(url, data=data, method=method, headers=headers)
        try:
            with self.opener.open(req, timeout=self.timeout) as r:
                status, head, raw = r.status, r.headers, r.read()
        except urllib.error.HTTPError as e:
            status, head, raw = e.code, e.headers, e.read()
        except (urllib.error.URLError, ConnectionError, socket.timeout, TimeoutError) as e:
            reason = getattr(e, "reason", e)
            if isinstance(reason, (ConnectionError, socket.timeout, TimeoutError)) or \
                    isinstance(e, (ConnectionError, socket.timeout, TimeoutError)):
                raise ZoteroError("closed", CLOSED) from e
            raise ZoteroError("error", f"error: Zotero could not be reached at {self.base} ({reason})") from e
        version = head.get("X-Zotero-Version") if head else None
        m = re.match(r"\s*(\d+)", version or "")
        if m and int(m.group(1)) < 9:
            raise ZoteroError("old", f"error: Scriptorium needs Zotero 9 or later; this is Zotero {version}. Earlier "
                                     "versions do not keep citation keys themselves. Update Zotero and try again.")
        if status == 403 and path.startswith("/api/"):
            raise ZoteroError("off", OFF)
        return status, head, raw

    def _get(self, path: str, query: dict | None = None):
        """GET that must answer 200: (headers, body bytes)."""
        status, head, raw = self._send("GET", path, query)
        if status != 200:
            raise ZoteroError("error", f"error: Zotero answered {status} to {path}")
        return head, raw

    def _json(self, path: str, query: dict | None = None):
        head, raw = self._get(path, query)
        try:
            return head, json.loads(raw.decode("utf-8"))
        except ValueError as e:
            raise ZoteroError("error", f"error: Zotero's answer to {path} is not JSON") from e

    def _page_lists(self, path: str, query: dict | None = None):
        """A listing a page at a time (a list of rows each), until Total-Results."""
        start = 0
        while True:
            head, rows = self._json(path, {**(query or {}), "limit": PAGE, "start": start})
            if not isinstance(rows, list):
                raise ZoteroError("error", f"error: Zotero's answer to {path} is not a list")
            yield rows
            start += len(rows)
            if not rows or start >= _int(head.get("Total-Results"), start):
                return

    def _pages(self, path: str, query: dict | None = None):
        """Every row of a listing."""
        for rows in self._page_lists(path, query):
            yield from rows

    def _rpc(self, method: str, params: list | None = None) -> dict:
        """A Better BibTeX JSON-RPC call: its answer ({result} or {error}); {error} too
        when the endpoint is not there or does not answer JSON-RPC."""
        body: dict = {"jsonrpc": "2.0", "method": method, "id": 1}
        if params is not None:
            body["params"] = params
        status, _, raw = self._send("POST", JSON_RPC, body=body)
        try:
            answer = json.loads(raw.decode("utf-8"))
        except ValueError:
            answer = None
        if not isinstance(answer, dict) or ("result" not in answer and "error" not in answer):
            return {"error": {"message": f"Better BibTeX answered {status}"}}
        return answer

    # -- what Zotero has ----------------------------------------------------
    def status(self) -> dict:
        """Whether Zotero can be read, never raising: {state, message, version,
        better_bibtex, libraries}; state is "ok", "closed", "off", "old" or "error"."""
        out: dict = {"state": "ok", "message": None, "version": None, "better_bibtex": None, "libraries": []}
        try:
            _, head, _ = self._send("GET", "/connector/ping")
            out["version"] = head.get("X-Zotero-Version") if head else None
            out["libraries"] = self.libraries()
            out["better_bibtex"] = self.better_bibtex()
        except ZoteroError as e:
            out.update(state=e.kind, message=str(e.code))
        except Exception as e:   # noqa: BLE001  (status says what is wrong; it does not fail)
            out.update(state="error", message=f"error: {type(e).__name__}: {e}")
        return out

    def libraries(self) -> list[dict]:
        """My Library, then each group, by ascending id: [{id, name}]."""
        groups = []
        for row in self._pages("/api/users/0/groups"):
            gid = row.get("id", (row.get("data") or {}).get("id"))
            if gid is not None:
                groups.append((int(gid), (row.get("data") or {}).get("name") or str(gid)))
        return [{"id": "user", "name": "My Library"}] + \
            [{"id": f"group:{gid}", "name": name} for gid, name in sorted(set(groups))]

    def order(self, first: str | None = None) -> list[str]:
        """The libraries to look in: `first` if it is on this computer, My Library, the groups."""
        here = [lib["id"] for lib in self.libraries()]
        return ([first] if first in here else []) + [lib for lib in here if lib != first]

    def search(self, q: str, library: str | None = None, limit: int = 25, first: str | None = None) -> list[dict]:
        """Items whose title, creators, year or citation key hold every word of `q`, from
        each library in turn (or only `library`), each work once; a row whose citation
        key is `q` itself first. Nothing is asked for an empty `q`."""
        q = (q or "").strip()
        if not q:
            return []
        if not isinstance(limit, int) or isinstance(limit, bool) or limit < 1:
            raise SystemExit("error: limit is a whole number above 0")
        libraries = [library] if library else self.order(first)
        found = []
        for lib in libraries:
            _, rows = self._json(prefix(lib) + "/items/top", {"q": q, "limit": limit})
            found.append([it for it in (item_of(lib, r) for r in rows or []) if it])
        taken: list[dict] = []
        for i in range(max((len(f) for f in found), default=0)):
            for rows in found:
                if i < len(rows) and not any(_same_work(rows[i], t) for t in taken):
                    taken.append(rows[i])
        taken.sort(key=lambda it: it["key"] != q)   # stable: the rest keep their turn
        return taken[:limit]

    def collections(self, library: str) -> list[dict]:
        """Every collection of a library: [{key, name, parent (a key or None), items}]."""
        out = []
        for row in self._pages(prefix(library) + "/collections"):
            data, meta = row.get("data") or {}, row.get("meta") or {}
            out.append({"key": row.get("key") or data.get("key"), "name": data.get("name") or "",
                        "parent": data.get("parentCollection") or None, "items": meta.get("numItems") or 0})
        return out

    def collection_items(self, library: str, collection: str) -> list[dict]:
        """The items of a collection and of every collection under it, each once."""
        cols = self.collections(library)
        if collection not in {c["key"] for c in cols}:
            raise SystemExit(f"error: Zotero has no collection {collection} in {library}")
        keys, todo = [], [collection]
        while todo:
            k = todo.pop(0)
            if k not in keys:
                keys.append(k)
                todo += [c["key"] for c in cols if c["parent"] == k]
        out, seen = [], set()
        for k in keys:
            for row in self._pages(f"{prefix(library)}/collections/{k}/items/top"):
                it = item_of(library, row)
                if it and it["item"] not in seen:
                    seen.add(it["item"])
                    out.append(it)
        return out

    def item(self, library: str, item: str) -> dict | None:
        """One item, by its library and Zotero's own key; None when the library has no such
        item (or it is an attachment or a note). Should Zotero not give the item as JSON, its
        BibTeX says the citation key (the entry's key is the item's citation key)."""
        path = f"{prefix(library)}/items/{item}"
        status, _, raw = self._send("GET", path)
        row = None
        if status == 200:
            try:
                row = json.loads(raw.decode("utf-8"))
            except ValueError:
                row = None
        if isinstance(row, dict) and isinstance(row.get("data"), dict):
            return item_of(library, row)
        status, _, raw = self._send("GET", path, {"format": "bibtex"})
        if status == 404:
            return None
        if status != 200:
            raise ZoteroError("error", f"error: Zotero answered {status} to {path}")
        text = raw.decode("utf-8", errors="replace")
        p = single_entry(text)
        if p is None:
            return None
        f = field_map(text)
        year = re.search(r"\d{4}", f.get("year") or f.get("date") or "")
        return {"library": library, "item": item, "key": p["key"], "type": p["type"],
                "title": _plain_value(f.get("title")), "creators": "", "year": year.group() if year else "",
                "container": _plain_value(f.get("journal") or f.get("booktitle") or f.get("publisher")),
                "doi": normal_doi(f.get("doi")) or ""}

    def find(self, keys: list[str], order: list[str]) -> dict[str, list[dict]]:
        """For each citation key, the items whose citation key is exactly it, in the
        libraries of `order` in that order. Zotero's `q=` matches parts of titles,
        creators and keys too, so every row is checked."""
        out: dict[str, list[dict]] = {}
        for key in list(keys):
            matches: list[dict] = []
            for lib in list(order) if key.strip() else ():
                for rows in self._page_lists(prefix(lib) + "/items/top", {"q": key}):
                    found = [it for it in (item_of(lib, r) for r in rows
                                           if (r.get("data") or {}).get("citationKey") == key) if it]
                    if found:   # found here: the rest of this library's pages need not be read
                        matches += found
                        break
            out[key] = matches
        return out

    def better_bibtex(self) -> str | None:
        """Better BibTeX's version when it answers, else None. Raises only when Zotero
        itself cannot be reached."""
        try:
            answer = self._rpc("api.ready")
        except ZoteroError as e:
            if e.kind == "closed":
                raise
            return None
        result = answer.get("result")
        if isinstance(result, dict):
            return str(result.get("betterbibtex") or "") or None
        return None

    # -- entries ------------------------------------------------------------
    def bbt_export(self, library: str, keys: list[str]) -> tuple[dict[str, str], dict[str, str]]:
        """Better BibTeX's entries for citation keys of one library, in one call (each key
        alone when that call fails: one unknown key fails it whole): ({key: entry, stripped},
        {key: why it gave none})."""
        extra = [] if library == "user" else [int(prefix(library).rsplit("/", 1)[1])]
        keys = list(dict.fromkeys(keys))
        got: dict[str, str] = {}
        why: dict[str, str] = {}
        if not keys:
            return got, why
        answer = self._rpc("item.export", [keys, "Better BibTeX", *extra])
        if isinstance(answer.get("result"), str):
            for p in bib_pieces(answer["result"]):
                if p["kind"] == "entry" and p["closed"] and p["key"] in keys:
                    got.setdefault(p["key"], p["text"].strip())
        for key in keys:
            if key in got:
                continue
            # the call failed, or did not give this one: ask for it alone
            one = answer if len(keys) == 1 else self._rpc("item.export", [[key], "Better BibTeX", *extra])
            if not isinstance(one.get("result"), str):
                err = one.get("error")
                why[key] = "Better BibTeX: " + ((err.get("message") if isinstance(err, dict) else None)
                                                or "it gave nothing")
                continue
            p = single_entry(one["result"])
            if p is None or p["key"] != key:
                why[key] = "Better BibTeX's entry for it is not one complete entry with its key"
                continue
            got[key] = one["result"].strip()
        return got, why

    def entries_by_key(self, library: str, keys: list[str]) -> dict[str, str]:
        """Zotero's own BibTeX entries (stripped) of a library's items whose citation key is
        exactly one of `keys`, read from the library's listing a page at a time (far cheaper
        than a search per key) and no further than the last wanted key. A page can hold
        fewer entries than its size: a standalone attachment or note gives none."""
        wanted = set(keys)
        found: dict[str, str] = {}
        start = 0
        while wanted - set(found):
            head, raw = self._get(prefix(library) + "/items/top",
                                  {"format": "bibtex", "limit": BIBTEX_PAGE, "start": start})
            entries = [p for p in bib_pieces(raw.decode("utf-8", errors="replace"))
                       if p["kind"] == "entry" and p["closed"]]
            for p in entries:
                if p["key"] in wanted and p["key"] not in found:
                    found[p["key"]] = p["text"].strip()
            start += BIBTEX_PAGE
            total = _int(head.get("Total-Results"), -1)
            if start >= total if total >= 0 else not entries:   # (without a count: until a page gives nothing)
                break
        return found

    def export(self, items: list[dict], exporter: str) -> tuple[dict[tuple[str, str], str], list[dict]]:
        """Each item's BibTeX entry, by (library, item), and the items that gave none:
        [{library, item, why}]. `exporter` is "zotero" (Zotero's own BibTeX) or
        "better-bibtex" (one call per library, each item alone when that call fails)."""
        if exporter not in EXPORTERS:
            raise SystemExit(f"error: the exporter is better-bibtex or zotero, not {exporter!r}")
        todo, seen = [], set()
        for it in list(items):
            if (it["library"], it["item"]) not in seen:
                seen.add((it["library"], it["item"]))
                todo.append(dict(it))
        texts: dict[tuple[str, str], str] = {}
        failed: list[dict] = []

        def fail(it: dict, why: str) -> None:
            failed.append({"library": it["library"], "item": it["item"], "why": why})

        if exporter == "zotero":
            for it in todo:
                path = f"{prefix(it['library'])}/items/{it['item']}"
                status, _, raw = self._send("GET", path, {"format": "bibtex"})
                text = raw.decode("utf-8", errors="replace") if status == 200 else ""
                if status != 200:
                    fail(it, f"Zotero answered {status}")
                elif single_entry(text) is None:
                    fail(it, "Zotero's BibTeX for it is not one complete entry")
                else:
                    texts[(it["library"], it["item"])] = text.strip()
            return texts, failed

        by_library: dict[str, list[dict]] = {}
        for it in todo:
            if not it.get("key"):
                fail(it, "it has no citation key in Zotero")
            else:
                by_library.setdefault(it["library"], []).append(it)
        for lib, its in by_library.items():
            got, why = self.bbt_export(lib, [it["key"] for it in its])
            for it in its:
                if it["key"] in got:
                    texts[(lib, it["item"])] = got[it["key"]]
                else:
                    fail(it, why[it["key"]])
        return texts, failed


def _plain_value(value: str | None) -> str:
    return re.sub(r"\s+", " ", (value or "").replace("{", "").replace("}", "")).strip()


def _int(value, default: int) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default

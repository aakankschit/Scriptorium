"""A stand-in for Google's OAuth and Drive endpoints, for tests. Google's own
client libraries run for real on top of it: it takes the place of their HTTP
connection (`gdocs.transport`, and requests' adapter for the sign-in's code
exchange). The Python tests use it in-process; `serve_fake_google.py` gives it to
a `scriptorium serve` for the desktop app's tests."""

from __future__ import annotations

import base64
import hashlib
import html
import io
import json
import re
import threading
import urllib.parse
import zipfile
from pathlib import Path

import httplib2
import requests

from scriptorium import gdocs, respond

DOCX = respond.DOCX_MIME


class FakeGoogle:
    """Google's token endpoint and the parts of Drive v3 that Scriptorium uses,
    including resumable uploads."""

    def __init__(self, state_file: Path | None = None, control_file: Path | None = None):
        self.state_file = state_file       # what "Google" holds, written after each request, for a test to read
        self.control_file = control_file   # {"fail": "expired" | "offline"}: a test's way to break things
        self.files: dict[str, dict] = {}
        self.perms: list[dict] = []
        self.calls: list[tuple[str, str]] = []
        self.uploading: dict[str, dict] = {}
        self.challenge = None
        self.token = "at-0"
        self.refreshes = 0
        self.reject_next = False
        self.scope = gdocs.SCOPE
        self.n = 0
        self.timeout = 120
        self.lock = threading.RLock()   # the server asks from several threads; this Google answers one at a time

    # -- the two ways Google's libraries talk HTTP ---------------------------
    def request(self, uri, method="GET", body=None, headers=None, **kw):   # httplib2.Http
        status, data, extra = self.answer(method, uri, headers, body)
        return httplib2.Response({"status": str(status), "content-type": "application/json", **extra}), data

    def send(self, prepared, **kw):   # requests' HTTPAdapter.send, for the sign-in's code exchange
        status, data, extra = self.answer(prepared.method, prepared.url, dict(prepared.headers), prepared.body)
        r = requests.Response()
        r.status_code, r._content, r.url, r.request, r.encoding = status, data, prepared.url, prepared, "utf-8"
        r.headers.update({"Content-Type": "application/json", **extra})
        return r

    # -- Google -------------------------------------------------------------
    def link(self, f):
        return {gdocs.GDOC: f"https://docs.google.com/document/d/{f['id']}/edit",
                gdocs.FOLDER: f"https://drive.google.com/drive/folders/{f['id']}"}.get(
            f["mimeType"], f"https://drive.google.com/file/d/{f['id']}/view")

    def meta(self, f):
        return {k: f[k] for k in ("id", "name", "mimeType", "trashed")} | {"webViewLink": self.link(f)}

    def answer(self, method, url, headers, body):
        with self.lock:
            return self.answer_one(method, url, headers, body)

    def answer_one(self, method, url, headers, body):
        fail = None
        if self.control_file and self.control_file.exists():
            control = json.loads(self.control_file.read_text() or "{}")
            fail = control.get("fail")
            for fid in control.get("trash") or []:   # as if the person had binned them in Drive
                if fid in self.files:
                    self.files[fid]["trashed"] = True
            for fid, said in (control.get("comments") or {}).items():   # as if someone had commented in the Doc
                if fid in self.files:
                    held = self.files[fid].setdefault("comments", [])
                    held += [c for c in said if c["id"] not in {h["id"] for h in held}]
        if fail == "offline":
            raise OSError("[Errno 8] nodename nor servname provided, or not known")
        if fail == "expired":   # the sign-in was withdrawn: no call is accepted and no new token is given
            if urllib.parse.urlsplit(url).netloc == "oauth2.googleapis.com":
                return 400, b'{"error": "invalid_grant", "error_description": "Token has been expired or revoked."}', {}
            return 401, b'{"error": {"code": 401, "message": "Invalid Credentials"}}', {}
        try:
            return self.handle(method, url, headers, body)
        finally:
            self.save_state()

    def save_state(self) -> None:
        if not self.state_file:
            return
        files = {k: {"name": f["name"], "mimeType": f["mimeType"], "trashed": f["trashed"], "parents": f.get("parents"),
                     "text": doc_text(f), "comments": f.get("comments", [])} for k, f in self.files.items()}
        tmp = self.state_file.with_suffix(".tmp")
        tmp.write_text(json.dumps({"files": files, "perms": self.perms, "uploads": self.uploads("PUT")}, indent=1))
        tmp.replace(self.state_file)

    def handle(self, method, url, headers, body):
        headers = {k.lower(): v for k, v in (headers or {}).items()}
        body = body.read() if hasattr(body, "read") else body   # an upload's bytes come as a stream
        body = body.encode() if isinstance(body, str) else (body or b"")
        u = urllib.parse.urlsplit(url)
        q = {k: v[0] for k, v in urllib.parse.parse_qs(u.query).items()}
        self.calls.append((method, u.path))
        ok = lambda d: (200, json.dumps(d).encode(), {})  # noqa: E731
        if u.netloc == "oauth2.googleapis.com":
            form = {k: v[0] for k, v in urllib.parse.parse_qs(body.decode()).items()}
            if u.path == "/revoke":
                return 200, b"", {}
            if form["grant_type"] == "authorization_code":
                want = base64.urlsafe_b64encode(hashlib.sha256(form["code_verifier"].encode()).digest()).rstrip(b"=")
                if form["code"] != "the-code" or want.decode() != self.challenge:
                    return 400, b'{"error": "invalid_grant"}', {}
                self.token = "at-1"
                return ok({"access_token": "at-1", "expires_in": 3600, "refresh_token": "rt-1",
                           "scope": self.scope, "token_type": "Bearer"})
            if form.get("refresh_token") != "rt-1":
                return 400, b'{"error": "invalid_grant", "error_description": "Token has been expired or revoked."}', {}
            self.refreshes += 1
            self.token = f"at-r{self.refreshes}"
            return ok({"access_token": self.token, "expires_in": 3600, "token_type": "Bearer"})

        if headers.get("authorization") != f"Bearer {self.token}" or self.reject_next:
            self.reject_next = False
            return 401, b'{"error": {"code": 401, "message": "Invalid Credentials"}}', {}
        if u.path == "/drive/v3/about":
            return ok({"user": {"displayName": "Lead Author", "emailAddress": "lead@example.org"}})
        upload, fid, tail = re.fullmatch(
            r"/(upload/)?drive/v3/files(?:/([^/]+))?(/permissions|/export|/comments(?:/[^/]+(?:/replies)?)?)?",
            u.path).groups()
        if fid and fid not in self.files:
            return 404, b'{"error": {"code": 404, "message": "File not found"}}', {}
        if tail == "/permissions" and method == "GET":
            owner = {"id": "owner", "type": "user", "role": "owner", "emailAddress": "lead@example.org",
                     "displayName": "Lead Author"}
            return ok({"permissions": [owner] + [
                {"id": f"p{i}", "type": p["type"], "role": p["role"], "emailAddress": p["emailAddress"]}
                for i, p in enumerate(self.perms, 1) if p["file"] == fid]})
        if tail == "/permissions":
            self.perms.append({"file": fid, **json.loads(body), "message": q.get("emailMessage"),
                               "notify": q.get("sendNotificationEmail")})
            if q.get("sendNotificationEmail") == "false":
                assert "emailMessage" not in q, "Drive refuses a message without the email"
            return ok({"id": "p1"})
        if tail == "/export":
            if q["mimeType"] == DOCX:   # a Doc exported as Word: what was uploaded, with the coauthor's edits
                return 200, self.files[fid]["docx"], {}
            if q["mimeType"] == "text/html":
                return 200, doc_html(self.files[fid]).encode(), {}
            assert q["mimeType"] == "text/plain"
            return 200, self.files[fid]["content"], {}
        if tail == "/comments" and method == "GET":
            assert "quotedFileContent" in q["fields"]
            return ok({"comments": self.files[fid].get("comments", [])})
        if tail and tail.startswith("/comments"):
            assert q.get("fields"), "Drive gives nothing of a comment unless its fields are named"
            held = self.files[fid].setdefault("comments", [])
            cid = tail.split("/")[2:3]
            self.n += 1
            mine = {"author": {"displayName": "Lead Author", "me": True}, "deleted": False,
                    "createdTime": f"2026-11-10T10:{self.n % 60:02d}:00.000Z"}
            if not cid:   # a new comment: made through the API, it has no place in the text
                held.append({"id": f"c{self.n}", **mine, "resolved": False, "replies": [], **json.loads(body)})
                return ok(held[-1])
            c = next((c for c in held if c["id"] == cid[0]), None)
            if c is None:
                return 404, b'{"error": {"code": 404, "message": "Comment not found"}}', {}
            if not tail.endswith("/replies"):
                return ok(c)
            said = json.loads(body)
            assert said.get("content") or said.get("action"), "a reply needs words or an action"
            c.setdefault("replies", []).append({"id": f"r{self.n}", **mine, **said})
            if said.get("action") in ("resolve", "reopen"):
                c["resolved"] = said["action"] == "resolve"
            return ok(c["replies"][-1])
        if upload and q.get("uploadType") == "resumable":   # start: the metadata; the bytes follow in a PUT
            sid = f"u{len(self.uploading) + 1}"
            self.uploading[sid] = {"fid": fid, "meta": json.loads(body or b"{}"),
                                   "mime": headers["x-upload-content-type"]}
            return 200, b"", {"location": f"https://www.googleapis.com/upload/drive/v3/files?upload_id={sid}"}
        if upload and method == "PUT":
            up = self.uploading.pop(q["upload_id"])
            meta, mime = up["meta"], up["mime"]
            f = self.files[up["fid"]] if up["fid"] else self.new(meta.get("mimeType") or mime, meta)
            f["name"] = meta.get("name", f["name"])
            if meta.get("mimeType"):
                f["mimeType"] = meta["mimeType"]
            if f["mimeType"] == gdocs.GDOC and mime == DOCX:   # Drive converts Word to a Doc's text
                f["docx"] = body
                with zipfile.ZipFile(io.BytesIO(body)) as z:
                    f["content"] = html.unescape(z.read("word/document.xml").decode()).encode()
            else:
                f["content"] = body
            return ok(self.meta(f))
        assert not upload, "uploads are resumable"
        if method == "POST":
            return ok(self.meta(self.new(json.loads(body)["mimeType"], json.loads(body))))
        if method == "PATCH":
            self.files[fid].update(json.loads(body))
        return ok(self.meta(self.files[fid]))

    def new(self, mime, meta):
        self.n += 1
        f = {"id": f"f{self.n}", "name": meta.get("name"), "mimeType": mime, "parents": meta.get("parents"),
             "trashed": False, "content": b""}
        self.files[f["id"]] = f
        return f

    def uploads(self, method):
        return sum(1 for m, p in self.calls if m == method and p.startswith("/upload/"))


def doc_text(f: dict) -> str:
    """A file's words: a Doc made from a real Word file keeps one line per paragraph."""
    text = f["content"].decode("utf-8", "replace")
    if f["mimeType"] != gdocs.GDOC or "<w:p" not in text:
        return text if f["mimeType"] == gdocs.GDOC else ""
    paras = re.findall(r"<w:p[ >].*?</w:p>", text, flags=re.S)
    return "\n".join("".join(re.findall(r"<w:t(?: [^>]*)?>(.*?)</w:t>", p, flags=re.S)) for p in paras)


def doc_html(f: dict) -> str:
    """The Doc as Google exports a page: a body sized for a printed sheet, its own
    class names, and table cells with widths in points."""
    text = f["content"].decode("utf-8", "replace")
    run = lambda xml: html.escape("".join(re.findall(r"<w:t(?: [^>]*)?>(.*?)</w:t>", xml, flags=re.S)))  # noqa: E731
    out: list[str] = []
    if "<w:body>" not in text:   # the tests' Word stand-in: the markdown itself
        out += [f'<p class="c4"><span>{html.escape(line)}</span></p>' for line in text.splitlines() if line.strip()]
    else:
        for part in re.split(r"(<w:tbl>.*?</w:tbl>)", text.split("<w:body>", 1)[1], flags=re.S):
            if part.startswith("<w:tbl>"):
                rows = ["".join(f'<td class="c1" colspan="1" rowspan="1"><p class="c4"><span>{run(cell)}</span></p></td>'
                                for cell in re.findall(r"<w:tc>.*?</w:tc>", row, flags=re.S))
                        for row in re.findall(r"<w:tr[ >].*?</w:tr>", part, flags=re.S)]
                out.append('<table class="c2">' + "".join(f"<tr>{r}</tr>" for r in rows) + "</table>")
                continue
            for para in re.findall(r"<w:p[ >].*?</w:p>", part, flags=re.S):
                tag = "h1" if re.search(r'w:pStyle w:val="(Heading1|Title)"', para) else "p"
                if run(para):
                    out.append(f'<{tag} class="c4"><span>{run(para)}</span></{tag}>')
    style = ('.c0{background-color:#ffffff;max-width:684pt;padding:54pt 54pt 54pt 54pt}'
             '.c1{border:1pt solid #bfbfbf;padding:5pt 5pt 5pt 5pt;vertical-align:top;width:97.7pt}'
             '.c2{border-spacing:0;border-collapse:collapse;margin-right:auto}'
             '.c4{margin:0;padding-bottom:6pt;font-size:10pt;font-family:"Arial";line-height:1.15}'
             'h1.c4{font-size:20pt;padding-bottom:10pt}')
    return ('<html><head><meta content="text/html; charset=UTF-8" http-equiv="content-type">'
            f'<title>{html.escape(f["name"])}</title><style type="text/css">{style}</style></head>'
            f'<body class="c0 doc-content">{"".join(out)}</body></html>')


def credentials(token="at-1", expiry="2999-01-01T00:00:00Z") -> dict:
    return {"token": token, "refresh_token": "rt-1", "token_uri": gdocs.TOKEN_URI, "client_id": "cid",
            "client_secret": "secret", "scopes": [gdocs.SCOPE], "expiry": expiry}

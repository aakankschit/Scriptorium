"""`scriptorium google` and `publish`, against a stand-in for Google's OAuth and
Drive endpoints. Google's own client libraries run for real on top of it: the
stand-in is their HTTP connection (`gdocs.transport`, and requests' adapter for
the sign-in's code exchange). The sign-in's browser redirect is a real request
to google-auth-oauthlib's one-shot server on 127.0.0.1. What only Google can
answer, whether a Doc updates in place, `scriptorium google check` tests
against a real account."""

from __future__ import annotations

import base64
import hashlib
import html
import io
import json
import re
import stat
import threading
import urllib.parse
import urllib.request
import webbrowser
import zipfile
from pathlib import Path

import pytest

pytest.importorskip("googleapiclient", reason="needs the [google] extra")
import httplib2  # noqa: E402
import requests  # noqa: E402

import wordkit  # noqa: E402
from scriptorium import gdocs, ledger, respond, review  # noqa: E402
from test_respond import first_send_copy, intake, round_dir, set_  # noqa: E402
from conftest import git  # noqa: E402
from test_sends import TODAY, annotate, edit_and_commit, registry, send  # noqa: E402

DOCX = respond.DOCX_MIME


class FakeGoogle:
    """Google's token endpoint and the parts of Drive v3 that Scriptorium uses,
    including resumable uploads."""

    def __init__(self):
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

    # -- the two ways Google's libraries talk HTTP ---------------------------
    def request(self, uri, method="GET", body=None, headers=None, **kw):   # httplib2.Http
        status, data, extra = self.handle(method, uri, headers, body)
        return httplib2.Response({"status": str(status), "content-type": "application/json", **extra}), data

    def send(self, prepared, **kw):   # requests' HTTPAdapter.send, for the sign-in's code exchange
        status, data, extra = self.handle(prepared.method, prepared.url, dict(prepared.headers), prepared.body)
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
        upload, fid, tail = re.fullmatch(r"/(upload/)?drive/v3/files(?:/([^/]+))?(/permissions|/export|/comments)?",
                                         u.path).groups()
        if fid and fid not in self.files:
            return 404, b'{"error": {"code": 404, "message": "File not found"}}', {}
        if tail == "/permissions":
            self.perms.append({"file": fid, **json.loads(body), "message": q.get("emailMessage"),
                               "notify": q.get("sendNotificationEmail")})
            if q.get("sendNotificationEmail") == "false":
                assert "emailMessage" not in q, "Drive refuses a message without the email"
            return ok({"id": "p1"})
        if tail == "/export":
            if q["mimeType"] == DOCX:   # a Doc exported as Word: what was uploaded, with the coauthor's edits
                return 200, self.files[fid]["docx"], {}
            assert q["mimeType"] == "text/plain"
            return 200, self.files[fid]["content"], {}
        if tail == "/comments":
            assert "quotedFileContent" in q["fields"]
            return ok({"comments": self.files[fid].get("comments", [])})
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


@pytest.fixture
def google(monkeypatch, tmp_path) -> FakeGoogle:
    g = FakeGoogle()
    monkeypatch.setattr(gdocs, "transport", lambda: g)
    monkeypatch.setattr(requests.adapters.HTTPAdapter, "send", g.send)
    monkeypatch.setenv("SCRIPTORIUM_CONFIG_DIR", str(tmp_path / "config"))
    return g


def credentials(token="at-1", expiry="2999-01-01T00:00:00Z") -> dict:
    return {"token": token, "refresh_token": "rt-1", "token_uri": gdocs.TOKEN_URI, "client_id": "cid",
            "client_secret": "secret", "scopes": [gdocs.SCOPE], "expiry": expiry}


@pytest.fixture
def signed_in(google) -> FakeGoogle:
    google.token = "at-1"
    gdocs.save_store({"client_id": "cid", "client_secret": "secret", "auth_uri": gdocs.AUTH_URI,
                      "token_uri": gdocs.TOKEN_URI, "credentials": credentials()})
    return google


@pytest.fixture
def word(monkeypatch):
    """A Word stand-in: the markdown, as the document's text."""
    def to_docx(md, out, work):
        with zipfile.ZipFile(out, "w") as z:
            z.writestr("word/document.xml", html.escape(Path(md).read_text()))
        return out
    monkeypatch.setattr(respond, "to_docx", to_docx)


def browser(google, monkeypatch, answer=lambda q: {"code": "the-code", "state": q["state"]}):
    """What a browser does after the person signs in: Google redirects it to the loopback server."""
    class Browser:
        def open(self, url, new=0, autoraise=True):
            q = {k: v[0] for k, v in urllib.parse.parse_qs(urllib.parse.urlsplit(url).query).items()}
            assert q["scope"] == gdocs.SCOPE and q["code_challenge_method"] == "S256" and q["access_type"] == "offline"
            assert q["redirect_uri"].startswith("http://127.0.0.1:") and q["prompt"] == "select_account consent"
            google.challenge = q["code_challenge"]
            target = q["redirect_uri"].rstrip("/") + "/?" + urllib.parse.urlencode(answer(q))
            threading.Thread(target=lambda: urllib.request.urlopen(target, timeout=10).read(), daemon=True).start()
            return True
    monkeypatch.setattr(webbrowser, "get", lambda using=None: Browser())


def client_file(tmp_path, kind="installed") -> Path:
    p = tmp_path / "client_secret.json"
    p.write_text(json.dumps({kind: {"client_id": "cid", "client_secret": "secret"}}))
    return p


def test_login_keeps_the_token_private_and_never_prints_it(google, tmp_path, monkeypatch, capsys):
    browser(google, monkeypatch)
    assert gdocs.main(["google", "login", "--client", str(client_file(tmp_path))]) == 0
    out = capsys.readouterr().out
    assert "signed in as Lead Author <lead@example.org>" in out and "drive.file" in out
    assert "rt-1" not in out and "at-1" not in out and "secret" not in out
    p = gdocs.store_path()
    assert stat.S_IMODE(p.stat().st_mode) == 0o600 and stat.S_IMODE(p.parent.stat().st_mode) == 0o700
    s = json.loads(p.read_text())
    assert (s["credentials"]["refresh_token"], s["client_id"], s["account"]) == ("rt-1", "cid", "lead@example.org")

    assert gdocs.main(["google", "status"]) == 0
    assert "lead@example.org" in capsys.readouterr().out
    assert gdocs.main(["google", "logout"]) == 0
    assert set(json.loads(p.read_text())) == {"client_id", "client_secret", "auth_uri", "token_uri"}, \
        "logging out drops the tokens and keeps the client, so login needs no --client again"
    assert ("POST", "/revoke") in google.calls
    assert gdocs.main(["google", "status"]) == 1


@pytest.mark.parametrize("answer, message", [
    (lambda q: {"code": "the-code", "state": "someone-else"}, "not for this sign-in"),
    (lambda q: {"error": "access_denied", "state": q["state"]}, r"did not complete \(access_denied\)"),
])
def test_login_refuses_a_foreign_or_cancelled_answer(google, tmp_path, monkeypatch, answer, message):
    browser(google, monkeypatch, answer)
    with pytest.raises(SystemExit, match=message):
        gdocs.main(["google", "login", "--client", str(client_file(tmp_path))])
    assert not gdocs.store_path().exists()


def test_login_needs_drive_access_and_a_desktop_client(google, tmp_path, monkeypatch):
    google.scope = "openid"
    browser(google, monkeypatch)
    with pytest.raises(SystemExit, match="Drive access was not allowed"):
        gdocs.main(["google", "login", "--client", str(client_file(tmp_path))])
    with pytest.raises(SystemExit, match="Web application"):
        gdocs.read_client(str(client_file(tmp_path, "web")))
    assert gdocs.main(["google", "login"]) == 1, "no client given or saved"


def test_login_times_out(google, tmp_path, monkeypatch):
    monkeypatch.setattr(webbrowser, "get", lambda using=None: type("B", (), {"open": lambda *a, **k: True})())
    with pytest.raises(SystemExit, match="no answer from the browser"):
        gdocs.main(["google", "login", "--client", str(client_file(tmp_path)), "--timeout", "0.3"])


def test_an_expired_or_rejected_token_is_refreshed(signed_in):
    s = gdocs.load_store()
    s["credentials"]["expiry"] = "2000-01-01T00:00:00Z"
    gdocs.save_store(s)
    d = gdocs.Drive.signed_in()
    assert d.about()["emailAddress"] == "lead@example.org" and signed_in.refreshes == 1
    signed_in.reject_next = True
    assert d.about()["emailAddress"] == "lead@example.org" and signed_in.refreshes == 2, "a 401 refreshes once"
    assert gdocs.load_store()["credentials"]["token"] == signed_in.token, "the new token is saved"


def test_a_withdrawn_sign_in_says_to_log_in_again(signed_in):
    s = gdocs.load_store()
    s["credentials"].update(refresh_token="rt-gone", expiry="2000-01-01T00:00:00Z")
    gdocs.save_store(s)
    with pytest.raises(SystemExit, match="expired or was withdrawn"):
        gdocs.Drive.signed_in().about()


def test_without_the_google_extra_it_says_how_to_install(monkeypatch, tmp_path):
    monkeypatch.setattr(gdocs, "GOOGLE", False)
    monkeypatch.setenv("SCRIPTORIUM_CONFIG_DIR", str(tmp_path / "config"))
    with pytest.raises(SystemExit, match=re.escape("Scriptorium[google]")):
        gdocs.main(["google", "login", "--client", str(client_file(tmp_path))])
    with pytest.raises(SystemExit, match="optional"):
        gdocs.Drive.signed_in()


def test_drive_errors_say_what_to_do():
    body = json.dumps({"error": {"code": 403, "message": "Drive API has not been used", "errors": [
        {"reason": "accessNotConfigured"}]}}).encode()
    assert "Turn it on at https://console.cloud.google.com/apis/library/drive.googleapis.com" in gdocs.explain(403, body)
    assert gdocs.explain(500, b"oops").endswith("500: oops")


def wj_round(paper):
    assert send("--to", "WJ,DM") == 0
    annotate(first_send_copy(paper), paper / "wj.pdf", "recovery window widens", "Which window?")
    intake(paper / "wj.pdf", "WJ")
    set_("WJ1.01", "--status", "applied", "--response", "The top-100 window.")


def doc_text(g, rec) -> str:
    return g.files[rec["doc"]["id"]]["content"].decode()


def test_publish_makes_then_updates_one_doc_and_shares_on_request(paper, diffs, signed_in, word, capsys):
    g = signed_in
    wj_round(paper)
    assert gdocs.main(["publish", "WJ1"]) == 0
    out = capsys.readouterr().out
    rec = json.loads((round_dir(paper, "WJ1") / "comments.json").read_text())["round"]["publish"]
    reg = json.loads((paper / "reviews" / "sends.json").read_text())
    folder = g.files[reg["drive"]["folder"]]
    assert folder["mimeType"] == gdocs.FOLDER and folder["name"] == "T (Scriptorium)"
    doc, pdf = g.files[rec["doc"]["id"]], g.files[rec["diff"]["id"]]
    assert doc["mimeType"] == gdocs.GDOC and doc["parents"] == [folder["id"]]
    assert pdf["mimeType"] == gdocs.PDF and pdf["content"].startswith(b"%PDF") and pdf["parents"] == [folder["id"]]
    assert doc["name"] == "Responses to Willem Jespers, round 1 – T"
    text = doc_text(g, rec)
    assert f"[the diff PDF]({g.link(pdf)})" in text, "the Doc links the diff PDF in Drive"
    assert "| WJ1.01 | 1 | Introduction |" in text and "The top-100 window." in text
    assert "published “Responses to Willem Jespers" in out and "not shared with anyone yet" in out
    assert not g.perms, "nothing is shared without --share"
    assert (round_dir(paper, "WJ1") / "response.md").exists(), "publish runs respond first"

    set_("WJ1.01", "--response", "The top-100 window, now defined in Methods.")
    posts = g.uploads("POST")
    assert gdocs.main(["publish", "WJ1", "--share"]) == 0
    rec2 = json.loads((round_dir(paper, "WJ1") / "comments.json").read_text())["round"]["publish"]
    assert (rec2["doc"], rec2["diff"]) == (rec["doc"], rec["diff"]), "the same Doc and PDF, updated in place"
    assert g.uploads("POST") == posts and g.uploads("PATCH") == 2
    assert "now defined in Methods" in doc_text(g, rec2)
    assert sorted((p["file"], p["emailAddress"], p["role"]) for p in g.perms) == sorted(
        [(rec["doc"]["id"], "wj@example.org", "commenter"), (rec["diff"]["id"], "wj@example.org", "commenter")])
    doc_perm = next(p for p in g.perms if p["file"] == rec["doc"]["id"])
    assert doc_perm["message"].startswith("Responses to your comments") and doc_perm["notify"] == "true"
    assert rec2["shared"]["WJ"]["email"] == "wj@example.org"

    assert gdocs.main(["publish", "WJ1", "--share"]) == 0
    assert len(g.perms) == 2 and "already shared with WJ" in capsys.readouterr().out


def test_publish_checks_emails_first_and_dry_run_touches_nothing(paper, diffs, signed_in, word, capsys, monkeypatch):
    g = signed_in
    wj_round(paper)
    monkeypatch.setattr(gdocs, "GOOGLE", False)   # a dry run needs neither the network nor Google's libraries
    with pytest.raises(SystemExit, match=r"no email for DM(.|\n)*\[coauthors\.DM\]"):
        gdocs.main(["publish", "WJ1", "--share", "WJ,DM"])
    assert not g.calls, "refused before anything was uploaded"
    assert gdocs.main(["publish", "WJ1", "--share", "-n"]) == 0
    out = capsys.readouterr().out
    assert not g.calls and "make the Google Doc “Responses to Willem Jespers, round 1 – T”" in out
    assert "share, as commenter, with WJ <wj@example.org>" in out
    assert not (round_dir(paper, "WJ1") / "response.md").exists()


def test_a_doc_binned_in_drive_is_made_again(paper, diffs, signed_in, word):
    g = signed_in
    wj_round(paper)
    assert gdocs.main(["publish", "WJ1"]) == 0
    first = json.loads((round_dir(paper, "WJ1") / "comments.json").read_text())["round"]["publish"]["doc"]["id"]
    g.files[first]["trashed"] = True
    assert gdocs.main(["publish", "WJ1"]) == 0
    again = json.loads((round_dir(paper, "WJ1") / "comments.json").read_text())["round"]["publish"]["doc"]["id"]
    assert again != first and not g.files[again]["trashed"]


def test_publish_a_send_puts_everyone_in_one_doc(paper, diffs, signed_in, word):
    g = signed_in
    wj_round(paper)
    annotate(first_send_copy(paper), paper / "dm.pdf", "more top compounds", "Quantify.", author="David L. Mobley")
    intake(paper / "dm.pdf", "DM")
    assert gdocs.main(["publish", TODAY]) == 0
    s = json.loads((paper / "reviews" / "sends.json").read_text())["sends"][0]
    text = doc_text(g, s["publish"])
    assert "DM1.01" in text and "WJ1.01" in text
    assert g.files[s["publish"]["doc"]["id"]]["name"] == f"Responses on the {TODAY} version – T"


def test_google_check_reports_an_in_place_update(signed_in, word, capsys):
    assert gdocs.main(["google", "check"]) == 0
    out = capsys.readouterr().out
    assert "same ID and link: True" in out and "the new version's: True" in out and "publish will work" in out
    assert all(f["trashed"] for f in signed_in.files.values()), "the test Doc goes to the bin"


def test_publish_needs_a_sign_in(paper, diffs, google, word):
    wj_round(paper)
    with pytest.raises(SystemExit, match="not signed in to Google"):
        gdocs.main(["publish", "WJ1"])


# ---------------------------------------------------------------------------
# send --formats gdoc, and the comments coming back
# ---------------------------------------------------------------------------

def test_send_gives_each_coauthor_their_own_docs_and_shares_them_once(paper, fake_tex, signed_in, capsys):
    g = signed_in
    assert send("--to", "WJ", "-m", "first draft") == 0
    edit_and_commit(paper, "more top", "more of the top")
    capsys.readouterr()
    renders = len(fake_tex)
    with pytest.raises(SystemExit, match=r"no email for DM(.|\n)*\[coauthors\.DM\]"):
        send("--to", "WJ,DM", "--formats", "gdoc", "--share")
    assert not g.calls and len(registry(paper)) == 1 and len(fake_tex) == renders, "stopped before anything ran"

    (paper / "scriptorium.toml").write_text((paper / "scriptorium.toml").read_text()
                                            + '\n[coauthors.DM]\nemail = "dm@example.org"\n')
    git(paper, "commit", "-qam", "DM's email")
    assert send("--to", "WJ,DM", "--formats", "gdoc", "--share", "-m", "Second draft.") == 0
    s = registry(paper)[-1]
    assert s["formats"] == ["pdf", "gdoc"] and set(s["gdocs"]) == {"WJ", "DM"}
    wj, dm = s["gdocs"]["WJ"], s["gdocs"]["DM"]
    assert set(wj["docs"]) == {"manuscript", "SI"} and wj["docs"]["manuscript"]["id"] != dm["docs"]["manuscript"]["id"]
    assert wj["diff"] and dm["diff"] is None, "WJ read the first draft, so WJ gets a diff; DM is new"
    doc = g.files[wj["docs"]["manuscript"]["id"]]
    assert doc["mimeType"] == gdocs.GDOC and doc["name"] == f"T – Manuscript ({s['id']}, for WJ)"
    folder = json.loads((paper / "reviews" / "sends.json").read_text())["drive"]["folder"]
    assert doc["parents"] == [folder] and g.files[wj["diff"]["id"]]["mimeType"] == gdocs.PDF
    assert wordfile_stamp(doc["docx"])["send"] == s["id"], "the uploaded Word copy carries the stamp"

    mine = [p for p in g.perms if p["emailAddress"] == "wj@example.org"]
    assert len(mine) == 3 and all(p["role"] == "commenter" for p in mine)
    assert [p["notify"] for p in mine] == ["true", "false", "false"], "one email, listing every link"
    assert wj["docs"]["SI"]["url"] in mine[0]["message"] and wj["diff"]["url"] in mine[0]["message"]
    assert "Second draft." in mine[0]["message"] and wj["shared"]["email"] == "wj@example.org"


def wordfile_stamp(data: bytes) -> dict:
    from scriptorium import wordfile
    return wordfile.read_stamp(data)


def test_intake_reads_a_coauthors_google_docs(paper, fake_tex, signed_in, capsys):
    g = signed_in
    assert send("--to", "WJ", "--formats", "gdoc") == 0
    s = registry(paper)[-1]
    ms, si = (g.files[s["gdocs"]["WJ"]["docs"][k]["id"]] for k in ("manuscript", "SI"))
    # WJ comments in the Doc and suggests an edit; Drive's Word export shows the suggestion as a tracked change
    ms["docx"] = wordkit.Reviewer(ms["docx"]).replace("more top", "more of the top").save(paper / "x.docx").read_bytes()
    ms["comments"] = [
        {"id": "c1", "author": {"displayName": "Willem Jespers", "me": False}, "content": "Which window?",
         "createdTime": "2026-11-07T10:00:00.000Z", "quotedFileContent": {"value": "recovery window widens"},
         "replies": [{"author": {"displayName": "Lead Author", "me": True}, "content": "The top-100 one.",
                      "createdTime": "2026-11-07T11:00:00.000Z"},
                     {"author": {"displayName": "Willem Jespers"}, "content": "", "action": "resolve"}],
         "resolved": True},
        {"id": "c2", "author": {"displayName": "Lead Author", "me": True}, "content": "note to self",
         "quotedFileContent": {"value": "Adaptive selection"}},
        {"id": "c3", "author": {"displayName": "Willem Jespers"}, "content": "gone", "deleted": True},
    ]
    si["comments"] = [{"id": "c4", "author": {"displayName": "Willem Jespers"}, "content": "How &amp; why?",
                       "quotedFileContent": {"value": "a random sample"}, "createdTime": "2026-11-07T12:00:00Z"}]
    si["comments"][0]["content"] = "How random?"
    capsys.readouterr()
    assert review.main(["intake", "--gdoc", "--from", "WJ"]) == 0
    out = capsys.readouterr().out
    assert "manuscript: 1 comments" in out and "1 marked resolved by the coauthor" in out
    data = ledger.load(round_dir(paper, "WJ1"))
    r = data["round"]
    assert (r["source"], r["send_id"], r["sent"]) == ("gdoc", s["id"], s["commit"])
    assert r["files"][0]["gdoc"]["id"] == ms["id"]
    got = [(c["id"], c["type"], c["source_ref"], c["anchor"]["file"], c["anchor"]["line"]) for c in data["comments"]]
    assert got == [("WJ1.01", "Suggestion", "changes@2:0", "sections/_intro.qmd", 3),
                   ("WJ1.02", "Comment", "c1", "sections/_intro.qmd", 4),
                   ("WJ1.03", "Comment", "c4", "sections/si/_extra.qmd", 3)], "your own note and the deleted one left out"
    assert data["comments"][1]["replies"] == [{"author": "Lead Author", "text": "The top-100 one.",
                                               "date": "2026-11-07T11:00"}]
    assert data["comments"][1]["quote"] == "recovery window widens"

    url = s["gdocs"]["WJ"]["docs"]["SI"]["url"]
    assert review.main(["intake", url, "--round", "2"]) == 0, "a Doc's link works too, and names the coauthor"
    assert ledger.load(round_dir(paper, "WJ2"))["comments"][0]["document"] == "SI"
    with pytest.raises(SystemExit, match="not a Google Doc `scriptorium send` made"):
        review.main(["intake", "https://docs.google.com/document/d/" + "x" * 30 + "/edit", "--from", "WJ"])
    with pytest.raises(SystemExit, match="no Google Docs were sent to DM"):
        review.main(["intake", "--gdoc", "--from", "DM"])

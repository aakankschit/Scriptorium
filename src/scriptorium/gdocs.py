"""Publish response tables to Google Docs, one way: the ledger stays the record,
and each publish replaces the Doc's text in place (same link, Google keeps the
earlier versions in its history).

    scriptorium google login --client client_secret.json   once per computer; opens your browser
    scriptorium google status                               who is signed in
    scriptorium google check     make a test Doc, replace its text, read it back, bin it
    scriptorium google logout
    scriptorium publish WJ3 [--share [WJ,DM]] [--role commenter] [-m MESSAGE] [--dry-run]
    scriptorium publish 2026-11-05 [...]   the combined table for everyone who read that send

publish runs `scriptorium respond` first, so the table is current, then puts the
diff PDF and the table (as a Google Doc, linking the diff) in a Drive folder of
the paper's own. The IDs go in the ledger (comments.json, or sends.json for a
send), so publishing again updates the same Doc and PDF. Nothing is shared until
you pass --share: then the reviewer (or whoever you name) is given access as a
commenter, and Google emails them the link.

Access is the drive.file scope only: Scriptorium can see and change the files it
made, nothing else in your Drive. The sign-in is kept in
~/.config/scriptorium/google.json (yours only to read), never in a paper.

This uses Google's own client libraries (google-api-python-client,
google-auth-oauthlib), the optional [google] part of Scriptorium:
  uv tool install --reinstall "/path/to/Scriptorium[google]"

Setting up the OAuth client (once):
  1. https://console.cloud.google.com: create a project (or pick one).
  2. APIs & Services > Library: turn on the Google Drive API.
  3. OAuth consent screen (Google Auth Platform): External; add yourself as a test user.
  4. Clients > Create client > Desktop app. Download its JSON.
  5. scriptorium google login --client ~/Downloads/client_secret_....json
While the consent screen's app is in Testing, Google ends the sign-in after
7 days; log in again, or set the app to In production.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import secrets
import subprocess
import sys
import tempfile
import threading
import urllib.parse
from datetime import datetime
from pathlib import Path
from typing import Callable

from . import ledger as L
from . import sends

try:   # the optional [google] extra: Google's own client libraries
    import google_auth_httplib2
    import httplib2
    import requests
    from google.auth.exceptions import RefreshError, TransportError
    from google.oauth2.credentials import Credentials
    from google_auth_oauthlib.flow import InstalledAppFlow, WSGITimeoutError
    from googleapiclient.discovery import build
    from googleapiclient.errors import HttpError
    from googleapiclient.http import MediaFileUpload
    from oauthlib.oauth2.rfc6749.errors import MismatchingStateError, OAuth2Error
except ImportError:
    GOOGLE = False
else:
    GOOGLE = True

SCOPE = "https://www.googleapis.com/auth/drive.file"
# what is read of a comment (Drive gives nothing of a comment unless the fields are named)
COMMENT = ("id,author(displayName,me),content,createdTime,resolved,deleted,quotedFileContent,"
           "replies(id,author(displayName,me),content,createdTime,deleted,action)")
STORE_LOCK = threading.Lock()   # the saved sign-in is written by one call at a time
AUTH_URI = "https://accounts.google.com/o/oauth2/auth"
TOKEN_URI = "https://oauth2.googleapis.com/token"
REVOKE_URI = "https://oauth2.googleapis.com/revoke"
GDOC = "application/vnd.google-apps.document"
DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
FOLDER = "application/vnd.google-apps.folder"
PDF = "application/pdf"
FIELDS = "id,name,mimeType,webViewLink,trashed,modifiedTime"
CLIENT_KEYS = ("client_id", "client_secret", "auth_uri", "token_uri")
ROLES = ("commenter", "reader", "writer")
RETRIES = 3   # Google's client retries 429s, 5xx and dropped connections, with backoff
INSTALL = ("Google Drive needs Google's client libraries, the optional [google] part of Scriptorium:\n"
           "  uv tool install --reinstall \"/path/to/Scriptorium[google]\"    (or: pip install \"scriptorium[google]\")")
EXPIRED = "error: your Google sign-in has expired or was withdrawn: scriptorium google login"


class SignInNeeded(SystemExit):
    """Nobody is signed in to Google, or the sign-in no longer works."""
    kind = "sign-in"


class Unreachable(SystemExit):
    """Google could not be reached: no network, or one that gets in the way."""
    kind = "offline"


def need_google() -> None:
    if not GOOGLE:
        raise SystemExit("error: " + INSTALL)


# ---------------------------------------------------------------------------
# The sign-in, kept outside any paper
# ---------------------------------------------------------------------------

def config_dir() -> Path:
    if os.environ.get("SCRIPTORIUM_CONFIG_DIR"):
        return Path(os.environ["SCRIPTORIUM_CONFIG_DIR"])
    return Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config") / "scriptorium"


def store_path() -> Path:
    return config_dir() / "google.json"


def load_store() -> dict:
    try:
        return json.loads(store_path().read_text())
    except (OSError, ValueError):
        return {}


def save_store(data: dict) -> None:
    """Written readable by you only: it holds a token that can change the files Scriptorium made.
    Two calls to Google at once (the server makes them) may each save a refreshed token:
    each writes a file of its own, and one at a time puts it in place."""
    d = config_dir()
    d.mkdir(parents=True, exist_ok=True)
    os.chmod(d, 0o700)
    with STORE_LOCK:
        fd, tmp = tempfile.mkstemp(dir=d, prefix=".google.", suffix=".tmp")   # made readable by you only
        try:
            with os.fdopen(fd, "w") as fh:
                json.dump(data, fh, indent=1)
            os.replace(tmp, store_path())
        except BaseException:
            Path(tmp).unlink(missing_ok=True)
            raise


def signed_in_store(s: dict) -> bool:
    return bool((s.get("credentials") or {}).get("refresh_token"))


def read_client(path: str) -> dict:
    p = Path(path).expanduser()
    try:
        d = json.loads(p.read_text())
    except (OSError, ValueError) as e:
        raise SystemExit(f"error: cannot read the OAuth client file {p}: {e}")
    if "installed" not in d:
        kind = "a Web application" if "web" in d else "not a Google OAuth client"
        raise SystemExit(f"error: {p.name} is {kind} file. Create a client of type Desktop app and download its JSON.")
    c = d["installed"]
    if not c.get("client_id") or not c.get("client_secret"):
        raise SystemExit(f"error: {p.name} has no client_id or client_secret")
    return {"client_id": c["client_id"], "client_secret": c["client_secret"],
            "auth_uri": c.get("auth_uri") or AUTH_URI, "token_uri": c.get("token_uri") or TOKEN_URI}


# ---------------------------------------------------------------------------
# Errors, said in terms of what to do
# ---------------------------------------------------------------------------

def explain(status: int, data: bytes) -> str:
    try:
        e = json.loads(data).get("error") or {}
    except (ValueError, AttributeError):
        e = {}
    e = e if isinstance(e, dict) else {"message": str(e)}
    msg = e.get("message") or data[:200].decode("utf-8", "replace")
    reasons = {x.get("reason") for x in e.get("errors") or [] if isinstance(x, dict)}
    reasons |= {x.get("reason") for x in e.get("details") or [] if isinstance(x, dict)}
    if reasons & {"accessNotConfigured", "SERVICE_DISABLED"}:
        return ("error: the Google Drive API is not turned on in the Cloud project of your OAuth client. Turn it on "
                "at https://console.cloud.google.com/apis/library/drive.googleapis.com, wait a minute, try again.")
    if status == 403 and reasons & {"insufficientPermissions", "ACCESS_TOKEN_SCOPE_INSUFFICIENT"}:
        return "error: the sign-in does not allow Drive access: scriptorium google login, and tick the Drive box"
    return f"error: Google Drive answered {status}: {msg}"


def unreachable(e: Exception) -> str:
    if "CERTIFICATE_VERIFY_FAILED" in str(e):
        return (f"error: could not verify Google's certificate ({e}). On a network that re-signs traffic, point "
                "HTTPLIB2_CA_CERTS and REQUESTS_CA_BUNDLE at its CA bundle.")
    return f"error: could not reach Google: {e}"


# ---------------------------------------------------------------------------
# Drive, through Google's client
# ---------------------------------------------------------------------------

def transport():
    """The HTTP connection Google's client uses (tests put a stand-in here)."""
    return httplib2.Http(timeout=120)


class Drive:
    def __init__(self, store: dict):
        need_google()
        self.store = store
        self.creds = Credentials.from_authorized_user_info(store["credentials"], [SCOPE])
        self.http = google_auth_httplib2.AuthorizedHttp(self.creds, http=transport())   # refreshes on expiry and on 401
        self.api = build("drive", "v3", http=self.http, cache_discovery=False, static_discovery=True)

    @classmethod
    def signed_in(cls) -> "Drive":
        need_google()
        s = load_store()
        if not signed_in_store(s):
            raise SignInNeeded("error: not signed in to Google. Run `scriptorium google login --client FILE` "
                               "(`scriptorium google -h` explains where the file comes from).")
        return cls(s)

    def run(self, request, missing_ok: bool = False):
        try:
            return request.execute(num_retries=RETRIES)
        except HttpError as e:
            if missing_ok and e.resp.status == 404:
                return None
            raise SystemExit(explain(e.resp.status, e.content)) from None
        except RefreshError as e:
            raise self.refused(e) from None
        except (TransportError, httplib2.HttpLib2Error, OSError) as e:
            raise Unreachable(unreachable(e)) from None
        finally:
            self.keep_token()

    @staticmethod
    def refused(e: Exception) -> SystemExit:
        return SignInNeeded(EXPIRED) if "invalid_grant" in str(e) else SystemExit(f"error: Google refused the sign-in: {e}")

    def keep_token(self) -> None:
        """Save a refreshed access token, so the next command does not refresh it again."""
        if self.creds.token and self.creds.token != self.store["credentials"].get("token"):
            self.store["credentials"] = json.loads(self.creds.to_json())
            save_store(self.store)

    def get(self, fid: str | None) -> dict | None:
        """The file, or None if it is gone or in the bin."""
        if not fid:
            return None
        f = self.run(self.api.files().get(fileId=fid, fields=FIELDS), missing_ok=True)
        return None if not f or f.get("trashed") else f

    def folder(self, name: str) -> dict:
        return self.run(self.api.files().create(body={"name": name, "mimeType": FOLDER}, fields=FIELDS))

    def put(self, path: Path, name: str, mime: str, *, parent: str | None = None, as_doc: bool = False,
            fid: str | None = None) -> dict:
        """Upload `path` as a new file in `parent`, or as the new content of `fid`.
        With `as_doc`, Drive converts it to a Google Doc (on update too, so the
        Doc keeps its ID and link). Resumable, so a large diff PDF goes up too."""
        meta: dict = {"name": name}
        if as_doc:
            meta["mimeType"] = GDOC
        media = MediaFileUpload(str(path), mimetype=mime, resumable=True)
        if fid:
            return self.run(self.api.files().update(fileId=fid, body=meta, media_body=media, fields=FIELDS))
        if parent:
            meta["parents"] = [parent]
        return self.run(self.api.files().create(body=meta, media_body=media, fields=FIELDS))

    def share(self, fid: str, email: str, role: str, message: str | None = None, notify: bool = True) -> dict:
        extra = {"emailMessage": message} if message and notify else {}
        return self.run(self.api.permissions().create(
            fileId=fid, body={"type": "user", "role": role, "emailAddress": email},
            sendNotificationEmail=notify, fields="id,role,emailAddress", **extra))

    def export(self, fid: str, mime: str) -> bytes:
        """The Doc as `mime`. Drive's export stops at 10 MB (a Word copy with its
        figures can be more); then the Doc's own export link is used."""
        try:
            return self.api.files().export(fileId=fid, mimeType=mime).execute(num_retries=RETRIES)
        except HttpError as e:
            if b"exportSizeLimitExceeded" not in (e.content or b""):
                raise SystemExit(explain(e.resp.status, e.content)) from None
        except RefreshError as e:
            raise self.refused(e) from None
        except (TransportError, httplib2.HttpLib2Error, OSError) as e:
            raise Unreachable(unreachable(e)) from None
        finally:
            self.keep_token()
        url = (self.run(self.api.files().get(fileId=fid, fields="exportLinks")).get("exportLinks") or {}).get(mime)
        if not url:
            raise SystemExit(f"error: Google offers no {mime} export of {fid}")
        try:
            resp, data = self.http.request(url)
        except RefreshError as e:
            raise self.refused(e) from None
        except (TransportError, httplib2.HttpLib2Error, OSError) as e:
            raise Unreachable(unreachable(e)) from None
        finally:
            self.keep_token()
        if resp.status != 200:
            raise SystemExit(explain(resp.status, data))
        return data

    def export_text(self, fid: str) -> str:
        return self.export(fid, "text/plain").decode("utf-8", "replace")

    def comments(self, fid: str) -> list[dict]:
        """Every comment on the file, with its quoted text and replies."""
        out, token = [], None
        while True:
            page = self.run(self.api.comments().list(fileId=fid, fields=f"nextPageToken,comments({COMMENT})",
                                                     pageSize=100, includeDeleted=False, pageToken=token))
            out += page.get("comments") or []
            token = page.get("nextPageToken")
            if not token:
                return out

    def comment(self, fid: str, cid: str) -> dict:
        """One comment on the file, with its replies."""
        return self.run(self.api.comments().get(fileId=fid, commentId=cid, fields=COMMENT))

    def add_comment(self, fid: str, text: str, quoted: str | None = None) -> dict:
        """A new comment on the file. Google's editors show a comment made here in
        the Doc's list of comments, not beside a place in the text; `quoted` records
        what it is about all the same."""
        body: dict = {"content": text}
        if quoted:
            body["quotedFileContent"] = {"mimeType": "text/plain", "value": quoted}
        return self.run(self.api.comments().create(fileId=fid, body=body, fields=COMMENT))

    def add_reply(self, fid: str, cid: str, text: str | None = None, action: str | None = None) -> dict:
        """A reply to a comment. `action` ("resolve" or "reopen") closes the thread
        or opens it again, with or without words."""
        body = {k: v for k, v in (("content", text), ("action", action)) if v}
        return self.run(self.api.replies().create(fileId=fid, commentId=cid, body=body,
                                                  fields="id,content,createdTime,action"))

    def permissions(self, fid: str) -> list[dict]:
        """Who can open the file: its owner, and everyone it is shared with."""
        out, token = [], None
        while True:
            page = self.run(self.api.permissions().list(
                fileId=fid, fields="nextPageToken,permissions(id,type,role,emailAddress,displayName)",
                pageSize=100, pageToken=token))
            out += page.get("permissions") or []
            token = page.get("nextPageToken")
            if not token:
                return out

    def trash(self, fid: str) -> None:
        self.run(self.api.files().update(fileId=fid, body={"trashed": True}, fields="id,trashed"))

    def about(self) -> dict:
        return (self.run(self.api.about().get(fields="user(displayName,emailAddress)")) or {}).get("user") or {}


# ---------------------------------------------------------------------------
# google login | status | check | logout
# ---------------------------------------------------------------------------

def sign_in(client: dict, open_browser: bool = True, timeout: float = 300) -> dict:
    """Google's installed-app flow (google-auth-oauthlib): a browser sign-in that
    redirects to a one-shot server on 127.0.0.1, with PKCE."""
    need_google()
    flow = InstalledAppFlow.from_client_config({"installed": client}, scopes=[SCOPE])
    relax = os.environ.get("OAUTHLIB_RELAX_TOKEN_SCOPE")
    os.environ["OAUTHLIB_RELAX_TOKEN_SCOPE"] = "1"   # a narrower grant is reported below, not raised mid-exchange
    try:
        creds = flow.run_local_server(
            host="127.0.0.1", port=0, open_browser=open_browser, timeout_seconds=timeout,
            authorization_prompt_message="Sign in to Google in your browser. If it does not open, go to:\n\n  {url}\n",
            success_message="Scriptorium has Google's answer. You can close this tab and go back to the terminal.",
            access_type="offline", prompt="select_account consent")   # always ask which account: many have two
    except WSGITimeoutError:
        raise SystemExit(f"error: no answer from the browser in {int(timeout)} s; run `scriptorium google login` again.\n"
                         "If Google showed 'Access blocked', that account cannot use this OAuth client: an Internal "
                         "app takes only its organisation's accounts (a personal Gmail needs the app External, "
                         "under Google Auth Platform > Audience), and an External app in Testing takes only its "
                         "test users.")
    except MismatchingStateError:
        raise SystemExit("error: the browser's answer was not for this sign-in; run `scriptorium google login` again")
    except OAuth2Error as e:
        raise SystemExit(f"error: Google sign-in did not complete ({e.error})")
    except requests.RequestException as e:
        raise SystemExit(unreachable(e))
    finally:
        if relax is None:
            os.environ.pop("OAUTHLIB_RELAX_TOKEN_SCOPE", None)
        else:
            os.environ["OAUTHLIB_RELAX_TOKEN_SCOPE"] = relax
    granted = creds.granted_scopes
    granted = granted.split() if isinstance(granted, str) else list(granted or [])
    if SCOPE not in granted:
        raise SystemExit("error: Drive access was not allowed (the box on Google's consent page was unticked); "
                         "run `scriptorium google login` again and allow it")
    if not creds.refresh_token:
        raise SystemExit("error: Google gave no refresh token; remove Scriptorium's access at "
                         "https://myaccount.google.com/permissions and log in again")
    return {**client, "credentials": json.loads(creds.to_json())}


def revoke(token: str) -> bool:
    try:
        resp, _ = transport().request(REVOKE_URI, "POST", body=urllib.parse.urlencode({"token": token}),
                                      headers={"Content-Type": "application/x-www-form-urlencoded"})
    except (httplib2.HttpLib2Error, OSError):
        return False
    return resp.status == 200


def status() -> dict:
    """Where the sign-in stands, from what is kept on this computer (Google is not asked)."""
    s = load_store()
    return {"installed": GOOGLE, "client": bool(s.get("client_id")), "signed_in": signed_in_store(s),
            "account": s.get("account") if signed_in_store(s) else None}


def saved_client(path: str | None = None) -> dict | None:
    """The OAuth client to sign in with: the file given, else the one kept from last time."""
    if path:
        return read_client(path)
    old = load_store()
    client = {k: old[k] for k in CLIENT_KEYS if old.get(k)}
    return client if client.get("client_id") else None


def login(client: dict, open_browser: bool = True, timeout: float = 300) -> dict:
    """Sign in through the browser and keep the sign-in. Returns Google's name and address for the account."""
    store = sign_in(client, open_browser=open_browser, timeout=timeout)
    save_store(store)
    who = Drive(store).about()
    store["account"] = who.get("emailAddress")
    save_store(store)
    return who


def cmd_login(a) -> int:
    need_google()
    client = saved_client(a.client)
    if not client:
        print("error: give the OAuth client file: scriptorium google login --client client_secret.json\n", file=sys.stderr)
        print(__doc__[__doc__.index("Setting up"):], file=sys.stderr)
        return 1
    who = login(client, open_browser=not a.no_browser, timeout=a.timeout)
    print(f"signed in as {who.get('displayName') or '?'} <{who.get('emailAddress') or '?'}>. Scriptorium can see only "
          f"the files it makes (drive.file). Kept in {store_path()}")
    return 0


def cmd_status(a) -> int:
    s = load_store()
    if not signed_in_store(s):
        print("not signed in to Google" + (" (an OAuth client is saved: `scriptorium google login`)"
                                            if s.get("client_id") else ": scriptorium google login --client FILE"))
        return 1
    who = Drive(s).about()
    print(f"signed in as {who.get('displayName') or '?'} <{who.get('emailAddress') or '?'}> (drive.file); {store_path()}")
    return 0


def cmd_logout(a) -> int:
    s = load_store()
    if signed_in_store(s):
        need_google()
        if not revoke(s["credentials"]["refresh_token"]):
            print("  Google did not confirm; to be sure, remove Scriptorium at https://myaccount.google.com/permissions")
    if s:
        save_store({k: s[k] for k in CLIENT_KEYS if s.get(k)})
    print("signed out; the OAuth client is kept, so `scriptorium google login` signs in again")
    return 0


def cmd_check(a) -> int:
    """Does replacing a Google Doc's content in place work for this account? The
    one thing publish relies on that only Google can answer."""
    from . import respond as R
    d = Drive.signed_in()
    with tempfile.TemporaryDirectory(prefix="scriptorium-check-") as tmp:
        return check_in_place(d, Path(tmp), R)


def check_in_place(d: "Drive", work: Path, R) -> int:
    marks = [f"first-{secrets.token_hex(4)}", f"second-{secrets.token_hex(4)}"]
    files = []
    for i, m in enumerate(marks):
        md = work / f"check{i}.md"
        md.write_text(f"# Scriptorium check\n\n| ID | Response |\n|---|---|\n| XY1.01 | {m} |\n")
        out = R.to_docx(md, work / f"check{i}.docx", work)
        if not out:
            return 1
        files.append(out)
    ok = True
    f = d.put(files[0], "Scriptorium check (safe to delete)", R.DOCX_MIME, as_doc=True)
    print(f"  made a Google Doc from Word: {f['mimeType'] == GDOC} ({f['id']})")
    try:
        g = d.put(files[1], "Scriptorium check (safe to delete)", R.DOCX_MIME, as_doc=True, fid=f["id"])
        same = g["id"] == f["id"] and g.get("webViewLink") == f.get("webViewLink")
        text = d.export_text(f["id"])
        replaced = marks[1] in text and marks[0] not in text
        print(f"  updated in place, same ID and link: {same}")
        print(f"  its text is the new version's: {replaced}")
        ok = same and replaced and f["mimeType"] == GDOC
    finally:
        d.trash(f["id"])
        print("  test Doc moved to the bin")
    print("publish will work: it updates each Doc in place" if ok else
          "publishing in place does not work for this account: tell the Scriptorium maintainers")
    return 0 if ok else 1


# ---------------------------------------------------------------------------
# publish
# ---------------------------------------------------------------------------

def file_stamp(path: Path) -> str:
    """Which version of a file this is, cheaply: its size and when it was written.
    Kept with an upload, it tells when the file has been built again since."""
    st = Path(path).stat()
    return f"{st.st_size}-{st.st_mtime_ns}"


def short(title: str, n: int = 60) -> str:
    t = re.sub(r"\s+", " ", title).strip()
    return t if len(t) <= n else t[: n - 1].rstrip() + "…"


def names_for(t, title: str) -> tuple[str, str]:
    """The Doc's and the diff PDF's names in Drive."""
    if t.kind == "round":
        r = t.rounds[0][1]["round"]
        return (f"Responses to {r['reviewer']}, round {r['round']} – {short(title)}",
                f"{short(title)} – diff for {r['prefix']}.pdf")
    return (f"Responses on the {t.send['id']} version – {short(title)}",
            f"{short(title)} – changes since {t.send['id']}.pdf")


def share_list(arg: str | None, t, people: dict) -> list[tuple[str, str]]:
    """(initials, email) for --share: the round's reviewer, everyone who commented
    on the send, or the initials given. Stops before any upload if an email is missing."""
    if arg is None:
        return []
    inis = sends.parse_recipients([arg]) if arg else [d["round"]["initials"] for _, d in t.rounds]
    return list(emails_for(inis, people).items())


def record_of(t) -> tuple[dict, Callable[[], None]]:
    """Where this target's publish record lives, and how to save it."""
    if t.kind == "round":
        rd = t.rounds[0][0]
        data = L.load(rd)
        return data["round"].setdefault("publish", {}), lambda: L.save(rd, data)
    reviews_dir = t.rounds[0][0].parent
    registry = sends.load_registry(reviews_dir)
    send = sends.find_send(registry["sends"], t.send["id"])
    return send.setdefault("publish", {}), lambda: sends.save_registry(reviews_dir, registry)


def paper_folder(d: "Drive", registry: dict, reviews_dir: Path, title: str) -> dict:
    """The paper's own Drive folder (drive.file sees only folders Scriptorium made),
    made the first time and kept in sends.json."""
    drive = registry.setdefault("drive", {})
    folder = d.get(drive.get("folder"))
    if folder is None:
        folder = d.folder(f"{short(title, 80)} (Scriptorium)")
        drive.update(folder=folder["id"], url=folder.get("webViewLink"))
        sends.save_registry(reviews_dir, registry)
        print(f"  made the Drive folder “{folder['name']}”: {folder.get('webViewLink')}")
    return folder


def emails_for(inis: list[str], people: dict) -> dict[str, str]:
    """Each coauthor's email, or stop before anything is uploaded."""
    missing = [i for i in inis if not (people.get(i) or {}).get("email")]
    if missing:
        raise SystemExit("error: no email for " + ", ".join(missing) + ". Add it to _authors.yml (email: ...) or to "
                         "scriptorium.toml:\n\n" + "\n".join(f'  [coauthors.{i}]\n  email = "..."' for i in missing))
    return {i: people[i]["email"] for i in inis}


def send_docs(d: "Drive", registry: dict, reviews_dir: Path, title: str, sid: str, to: list[str],
              emails: dict[str, str] | None, dest: Path, docx: dict[str, str], titles: dict[str, str],
              diffs: dict[str, dict], note: str | None = None) -> dict:
    """For `send --formats gdoc`: a Google Doc of each document for each coauthor,
    their own to comment on, and their diff PDF beside it, in the paper's folder.
    With `emails` (send --share) each is shared with its coauthor as a commenter
    (who can comment and suggest edits), with one email listing them all."""
    folder = paper_folder(d, registry, reviews_dir, title)
    out: dict[str, dict] = {}
    for ini in to:
        rec: dict = {"docs": {}, "diff": None}
        for stem, name in docx.items():
            f = d.put(dest / name, f"{short(title)} – {titles.get(stem, stem)} ({sid}, for {ini})", DOCX,
                      parent=folder["id"], as_doc=True)
            rec["docs"][stem] = {"id": f["id"], "url": f.get("webViewLink")}
        if ini in diffs:
            f = d.put(dest / diffs[ini]["pdf"], f"{short(title)} – changes since {diffs[ini]['since']} (for {ini}).pdf",
                      PDF, parent=folder["id"])
            rec["diff"] = {"id": f["id"], "url": f.get("webViewLink")}
        out[ini] = rec
        print(f"  Google Docs for {ini}: " + ", ".join(f"{titles.get(k, k)} {v['url']}" for k, v in rec["docs"].items()))
    for ini, email in (emails or {}).items():
        rec = out[ini]
        files = [(titles.get(k, k), v) for k, v in rec["docs"].items()]
        if rec["diff"]:
            files.append((f"What changed since {diffs[ini]['since']}", rec["diff"]))
        message = (f"“{short(title, 120)}”, the version of {sid}, for your comments: comment or suggest edits "
                   f"in the Doc{'s' if len(rec['docs']) > 1 else ''}.\n\n"
                   + "\n".join(f"{label}: {v['url']}" for label, v in files) + (f"\n\n{note}" if note else ""))
        for k, (_, v) in enumerate(files):
            d.share(v["id"], email, "commenter", message, notify=k == 0)
        rec["shared"] = {"email": email, "role": "commenter", "date": datetime.now().date().isoformat()}
        print(f"  shared with {ini} <{email}> as commenter; Google emails them the links")
    return out


def gdoc_items(doc, comments: list[dict], author: str | None = None) -> list[dict]:
    """Intake items for a Google Doc's comments, placed in its Word export by their
    quoted text. Your own comments in their Doc are left out; replies are kept."""
    import html
    from . import wordfile
    out = []
    for c in comments:
        who = c.get("author") or {}
        if c.get("deleted") or who.get("me") or (author and who.get("displayName") != author):
            continue
        replies = [{"author": (r.get("author") or {}).get("displayName", ""), "text": r["content"].strip(),
                    "date": (r.get("createdTime") or "")[:16] or None}
                   for r in c.get("replies") or [] if not r.get("deleted") and (r.get("content") or "").strip()]
        item = {"type": "Comment", "author": who.get("displayName", ""), "created": (c.get("createdTime") or "")[:16] or None,
                "comment": (c.get("content") or "").strip(), "replies": replies, "source_ref": c["id"],
                "flags": ["resolved_in_source"] if c.get("resolved") else []}
        quote = html.unescape((c.get("quotedFileContent") or {}).get("value") or "")
        at = wordfile.find(doc, quote)
        wordfile.place(doc, item, *(at or (None, None)))
        if at is None and quote.strip():   # not found in the export: anchor on the quoted words alone
            item.update(quote=quote.strip(), quote_kind="highlight", context=[quote.strip()])
        out.append(item)
    return out


def fetch_for_intake(a, srcs: list[str]) -> dict:
    """For `intake --gdoc --from WJ` or `intake <Doc links>`: the Docs `send` made,
    each exported as Word (its text, and suggested edits as tracked changes), with
    its comments from Drive."""
    from . import wordfile
    from .review import GDOC_URL
    registry = sends.load_registry(a.reviews_dir)["sends"]
    made = [(s, ini, stem, v) for s in reversed(registry) for ini, rec in (s.get("gdocs") or {}).items()
            for stem, v in (rec.get("docs") or {}).items()]
    if srcs:
        if not all(GDOC_URL.match(x) for x in srcs):
            raise SystemExit("error: give Google Doc links or Word files, not both")
        targets = []
        for x in srcs:
            fid = GDOC_URL.match(x).group(1)
            hit = next((m for m in made if m[3]["id"] == fid), None)
            if hit is None:
                raise SystemExit(f"error: {x} is not a Google Doc `scriptorium send` made for this paper. Scriptorium "
                                 "can open only the Docs it made (drive.file); download it as Word "
                                 "(File > Download > .docx) and take that in instead.")
            targets.append(hit)
    else:
        if not a.from_:
            raise SystemExit("error: --gdoc needs --from: whose Google Docs to read")
        ini = a.from_.upper()
        s = sends.find_send(registry, a.gdoc) if a.gdoc else \
            next((s for s in reversed(registry) if ini in (s.get("gdocs") or {})), None)
        if not s or ini not in (s.get("gdocs") or {}):
            raise SystemExit(f"error: no Google Docs were sent to {ini}" + (f" on {a.gdoc}" if a.gdoc else "")
                             + f" (`scriptorium send --to {ini} --formats gdoc` makes them)")
        targets = [(s, ini, stem, v) for stem, v in s["gdocs"][ini]["docs"].items()]
    if len({(t[0]["id"], t[1]) for t in targets}) > 1:
        raise SystemExit("error: these Docs are from different sends or for different coauthors; take them in one "
                         "set at a time")
    send, ini = targets[0][0], targets[0][1]
    if a.from_ and a.from_.upper() != ini:
        print(f"  note: these Docs were sent to {ini}, not {a.from_.upper()}")
    a.from_ = a.from_ or ini
    d = Drive.signed_in()
    files = []
    for _, _, stem, v in targets:
        data = d.export(v["id"], DOCX)
        doc = wordfile.read(data)
        items = gdoc_items(doc, d.comments(v["id"]), a.author)
        files.append({"stem": stem, "doc": doc, "data": data, "original": v["url"], "gdoc": v, "comments": items})
        print(f"  {stem}: {len(items)} comments, read from {v['url']}")
    return {"source": "gdoc", "send": send, "builds": {send["commit"] + ("+dirty" if send.get("dirty") else "")},
            "files": files}


def cmd_publish(a) -> int:
    from . import respond as R
    reviews_dir = a.reviews_dir
    p = R.Paper(reviews_dir, a.root)
    t = R.resolve(a.what, reviews_dir)
    people = sends.coauthors(p.cfg, p.repo, p.root)
    shares = share_list(a.share, t, people)
    doc_name, diff_name = names_for(t, p.title)
    rec, _ = record_of(t)
    if a.dry_run:
        print(f"would run `scriptorium respond {t.name}`, then in Google Drive:")
        print(f"  {'update' if rec.get('diff') else 'upload'} the diff PDF as “{diff_name}”")
        print(f"  {'update' if rec.get('doc') else 'make'} the Google Doc “{doc_name}”"
              + (f" ({rec['doc']['url']})" if rec.get("doc") else ""))
        for ini, email in shares:
            done = (rec.get("shared") or {}).get(ini, {}).get("email") == email
            print(f"  {'already shared with' if done else 'share, as ' + a.role + ', with'} {ini} <{email}>")
        return 0

    d = Drive.signed_in()   # before respond, so a missing sign-in costs nothing
    t, out = R.respond(a.what, reviews_dir, diff=not a.no_diff, docx=True, root=a.root)
    rec, save = record_of(t)
    registry = sends.load_registry(p.reviews_dir)
    had = (registry.get("drive") or {}).get("folder")
    folder = paper_folder(d, registry, p.reviews_dir, p.title)
    if folder["id"] != had:
        rec, save = record_of(t)   # sends.json was just written: read the record from it again

    link = None
    if out.get("diff"):
        old = d.get((rec.get("diff") or {}).get("id"))
        f = d.put(out["diff"], diff_name, PDF, parent=folder["id"], fid=old["id"] if old else None)
        rec["diff"] = {"id": f["id"], "url": f.get("webViewLink"), "stamp": file_stamp(out["diff"])}
        link = f.get("webViewLink")
        print(f"  {'updated' if old else 'uploaded'} the diff PDF: {link}")
    staging = p.work / "publish"
    staging.mkdir(parents=True, exist_ok=True)
    md = staging / f"{R.safe_name(t.name)}.md"
    md.write_text(R.markdown(out["target"], p.title, p.repo, p.reviews_dir, p.docs,
                             out["diff"].name if out.get("diff") else None, diff_link=link))
    docx = R.to_docx(md, md.with_suffix(".docx"), p.work)
    if not docx:
        return 1
    old = d.get((rec.get("doc") or {}).get("id"))
    f = d.put(docx, doc_name, R.DOCX_MIME, parent=folder["id"], as_doc=True, fid=old["id"] if old else None)
    rec["doc"] = {"id": f["id"], "url": f.get("webViewLink")}
    rec["published"] = datetime.now().isoformat(timespec="seconds")
    rec["commit"] = sends.git(p.repo, "rev-parse", "--short=10", "HEAD", check=False) or None
    # what the Doc now says, so the desktop app can tell when the ledger has moved on from it
    rec["key"] = R.content_key(out["target"], R.Sections(p.docs, p.repo), bool(out.get("diff")), link)
    save()
    print(f"{t.name}: {'updated' if old else 'published'} “{doc_name}”: {rec['doc']['url']}")

    if shares:
        message = a.message or f"Responses to your comments on “{short(p.title, 120)}”. The diff is linked at the top."
        shared = rec.setdefault("shared", {})
        for ini, email in shares:
            if shared.get(ini, {}).get("email") == email:
                print(f"  already shared with {ini} <{email}>")
                continue
            for key in ("doc", "diff"):
                if rec.get(key):
                    d.share(rec[key]["id"], email, a.role, message if key == "doc" else None)
            shared[ini] = {"email": email, "role": a.role, "date": rec["published"][:10]}
            print(f"  shared with {ini} <{email}> as {a.role}; Google emails them the link")
        save()
    elif not rec.get("shared"):
        print("  not shared with anyone yet: --share gives the reviewer access (as commenter)")
    print("  commit the ledger to keep the record: git add reviews && git commit -m 'Publish responses'")
    return 0


def main(argv: list[str] | None = None, prog: str | None = None) -> int:
    ap = argparse.ArgumentParser(prog=prog, description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--reviews-dir", type=Path, default=L.default_reviews_dir())
    ap.add_argument("--root", help="the root .qmd (default: manuscript.qmd, or the one with includes)")
    sub = ap.add_subparsers(dest="cmd", required=True)

    raw = argparse.RawDescriptionHelpFormatter
    p = sub.add_parser("publish", help="the response table as a Google Doc, updated in place, with the diff PDF",
                       description=__doc__, formatter_class=raw)
    p.add_argument("what", help="a round (WJ3), or a send (2026-11-05) for everyone who commented on it")
    p.add_argument("--share", nargs="?", const="", metavar="INITIALS",
                   help="share with the reviewer (or these initials, e.g. WJ,DM); Google emails them")
    p.add_argument("--role", default="commenter", choices=ROLES, help="their access (default: commenter)")
    p.add_argument("-m", "--message", help="the text of Google's sharing email")
    p.add_argument("--no-diff", action="store_true", help="no diff PDF (Now at gives source lines)")
    p.add_argument("-n", "--dry-run", action="store_true", help="say what would be uploaded and shared; touch nothing")
    p.set_defaults(fn=cmd_publish)

    g = sub.add_parser("google", help="sign in to Google Drive, check it, sign out",
                       description=__doc__, formatter_class=raw)
    gs = g.add_subparsers(dest="gcmd", required=True)
    q = gs.add_parser("login", help="sign in (once per computer); opens your browser")
    q.add_argument("--client", help="the OAuth client JSON (Desktop app) from Google Cloud Console")
    q.add_argument("--no-browser", action="store_true", help="print the sign-in link only")
    q.add_argument("--timeout", type=float, default=300, help=argparse.SUPPRESS)
    q.set_defaults(fn=cmd_login)
    gs.add_parser("status", help="who is signed in").set_defaults(fn=cmd_status)
    gs.add_parser("check", help="make a test Doc, replace its text in place, read it back, bin it").set_defaults(fn=cmd_check)
    gs.add_parser("logout", help="withdraw the sign-in").set_defaults(fn=cmd_logout)

    a = ap.parse_args(argv)
    try:
        return int(a.fn(a) or 0)
    except subprocess.CalledProcessError as e:
        print(f"error: {' '.join(map(str, e.cmd))} failed", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())

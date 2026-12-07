"""A stand-in for GitHub's `gh` program (and for GitHub behind it), for tests. GitHub itself is
never touched: every test that reaches GitHub code runs this instead.

THE MANUAL (read this before writing a test that needs GitHub)

    from fakegh import FakeGitHub                    # tests/ is on the path, as for fakezotero

    def test_something(tmp_path, monkeypatch):
        gh = FakeGitHub(tmp_path / "gh")             # a folder it keeps its files in
        gh.activate(monkeypatch)                     # SCRIPTORIUM_GH and SCRIPTORIUM_FAKE_GH, for this test
        gh.add_repo("jsmith/paper", private=True, assignees=["jsmith", "jdoe"])
        n = gh.add_issue("jsmith/paper", title="Check this", body="...", author="jdoe", assignees=["jsmith"])
        gh.add_comment("jsmith/paper", n, body="Agreed", author="jsmith")
        ...                                          # run the code under test
        assert gh.calls()                            # what gh was asked, in order

`SCRIPTORIUM_GH` is what the backend looks for (`github.gh_path()`), so no test needs the real `gh`
(on a computer where it is signed in, a test that forgot `activate` would use it: put
`monkeypatch.setenv("SCRIPTORIUM_GH", ...)` in an autouse fixture of your own test file).

From a test that is not written in Python (the app's e2e helpers):
    python tests/fakegh.py --install FOLDER     makes FOLDER with a signed-in state.json (John Smith,
                                                `jsmith`, no repositories), control.json and calls.jsonl,
                                                and prints the launcher's path: SCRIPTORIUM_GH is that,
                                                and SCRIPTORIUM_FAKE_GH is FOLDER. Change state.json
                                                and control.json as the manual below says.

Python API
    install(folder) -> Path       write the launcher (a shell script; a .cmd on Windows) for `folder`
    FakeGitHub(folder)            makes `folder` and its three files when they are not there yet
      .launcher                   the launcher's path (what SCRIPTORIUM_GH is set to)
      .activate(monkeypatch)      set SCRIPTORIUM_GH and SCRIPTORIUM_FAKE_GH for the test
      .env()                      the same two variables as a dict, for a subprocess
      .state                      state.json as a dict (a fresh read); assign to it to replace the file;
                                  `with gh.edit() as s:` changes it in place and writes it back
      .add_repo(slug, **facts)    private=True, has_issues=True, can_push=True, default_branch="main",
                                  assignees=[login or {login, name}], labels=[name or {name, color,
                                  description}], description=None, updated=None (an ISO time),
                                  association="COLLABORATOR" (what GitHub calls the signed-in person here)
      .add_issue(slug, **fields) -> int   number (taken from the repository's counter). Friendly keys:
                                  author="jdoe", assignees=["jsmith"], labels=["scriptorium"],
                                  association="OWNER" (author_association), created="2026-12-01T10:00:00Z",
                                  state="open"|"closed", state_reason=None, pull_request=True (a pull
                                  request: GitHub lists them with the issues). Any other key is stored as is.
      .add_comment(slug, number, **fields) -> int   comment id. body, author, association, created
      .control(**keys)            change control.json (below); control(fail=None) puts it right again
      .calls() -> list[dict]      one dict per gh call: {"argv": [...], "request": {...} | None, "fail": mode | None}
                                  request = {"method", "path", "query": {...}, "body": parsed JSON | None,
                                  "paginate", "slurp", "hostname"}; password and token never appear
      .requests(method=None, path=None) -> list[dict]   the api requests, filtered (path: a prefix)
      .clear_calls()
    make_bare(path, files=None) -> Path           a bare repository with one commit on main
    github_remote(repo, slug, bare)               give a paper (a path) the remote
                                  https://github.com/SLUG.git in its own config, redirected to `bare`
                                  with `url.<bare>.insteadOf`: `slug()` reads the github.com URL, git
                                  reads the disk. (`git remote get-url` shows the redirect, the raw
                                  config does not.)
    redirect(monkeypatch, slug, bare)             the same redirect for git commands that name the URL
                                  themselves (a clone), as environment variables of the test

What it answers (everything else is an error, so a call nobody planned shows up)
    auth status [--hostname H]               signed in: exit 0 and the account; else exit 1
    auth login ... --web                     prints the two lines gh prints (the one-time code, then the
                                             URL) on stderr, waits `login_delay` seconds, "signs in"
    auth logout [--hostname H] [--user U] [--no-revoke]
                                             signs out (state.signed_in becomes false; the credential and
                                             the stored login go with it). Revoking is a network call: with
                                             fail "offline" it fails and keeps the sign-in (`--no-revoke`
                                             does not need the network). Not signed in: exit 1 and gh's
                                             "not logged in" sentence. `--user` other than the stored one:
                                             exit 1. `state.others` (a list of logins) are accounts
                                             gh also holds: after a logout the first becomes the active one;
                                             `fail_logout` (control.json): any
                                             message, the call then fails with it and keeps the sign-in
    auth git-credential get                  username and password for host=github.com when signed in;
                                             store and erase are accepted and ignored
    config get user --host github.com        the stored login, from the files: no network
    api [--hostname H] [-X M] [-H h] [--input -] [--paginate] [--slurp] PATH
        user                                 GET
        repos/{slug}                         GET (full_name, html_url, private, visibility, has_issues,
                                             permissions, default_branch)
        repos/{slug}/assignees               GET
        repos/{slug}/labels                  GET, POST (422 when the label exists)
        repos/{slug}/issues                  GET (state, labels, assignee, creator, per_page, page,
                                             direction; pull requests included, as GitHub does), POST
        repos/{slug}/issues/{n}              GET, PATCH (title, body, state, state_reason, assignees, labels)
        repos/{slug}/issues/comments         GET (every comment of the repository)
        repos/{slug}/issues/{n}/comments     GET, POST
        repos/{slug}/issues/comments/{id}    PATCH (body)
        user/repos                           GET (per_page, page)

GitHub's behaviour, where it matters
    * Errors: the body on stdout (`{"message", "documentation_url", "status"}`, wrapped in a list under
      --paginate --slurp), `gh: MESSAGE (HTTP nnn)` on stderr, exit 1. Signed out: exit 4 and no body.
      Offline: a line about dialling GitHub on stderr, exit 1, no HTTP status.
    * Creating an issue silently drops assignees who cannot be assigned (not in the repository's
      `assignees`, or the person has no push access), and when the person has no push access (`can_push`
      false) it drops the labels too: 201 all the same, nothing in the answer says so. Changing an issue's
      assignees or labels (PATCH) without push access is ignored the same way (200; the author may still
      change the title, body and state; anyone else gets 403). A label that does not exist is a 422
      (`errors: [{resource: Label, code: invalid}]`); a repository with has_issues false answers 410.
    * Reopening gives state_reason "reopened". Commenting moves the issue's updated_at.
    * Lists come in real pages (default 30, or per_page, never more than control `page_size`);
      --paginate --slurp prints the list of pages, a single object as a list of one.
    * `assignees` carries the `name` of an assignee when the state has one. GitHub's own answer has the
      login only: code under test must not need the name.
    * Issues and comments are made with timestamps from a clock that starts at 2026-12-01T10:00:00Z and
      moves a minute per write, so order never depends on the speed of the test.

Files in the folder
    state.json    {"login", "name", "signed_in", "id" (1001 for John Smith), "email" (null: the public email), "repos": {"owner/name": {"private", "has_issues",
                  "can_push", "default_branch", "assignees": [{login, name}], "labels": [], "issues": [...],
                  "comments": [...], "next": 1, ...}}} (issues and comments in GitHub's own shape;
                  a comment's issue is its `issue_number`)
    control.json  {"fail": "offline" | "signed-out" | "forbidden" | null, "fail_after": n | null,
                  "delay": seconds | null, "login_delay": seconds | null, "page_size": n | null,
                  "gh_version": null | "2.106.1", "login_wording": null | "clipboard",
                  "fail_logout": null | "a sentence gh prints",
                  "lose_reply": null | n}   lose_reply: the next n writes (POST/PATCH) are applied on the
                  stand-in's side, then fail as if offline: the answer was lost on its way back
                  fail: the network calls (api, auth login, auth status) fail that way. fail_after: only
                  after n more of them have worked (counted from when it was set). delay: every network
                  call waits that long first (for time-out tests). login_delay: `auth login` waits that
                  long before signing in (for cancel tests). page_size: GitHub's pages are at most
                  this long. gh_version "2.106.1": `auth login` puts the code on the computer's clipboard
                  (written to clipboard.txt in the folder; the person's real clipboard is never touched)
                  unless it is given `--clipboard=false`, as that version does. login_wording "clipboard":
                  `auth login` always says "One-time code (X) copied to clipboard" instead of "First copy
                  your one-time code: X" (so the reader of either wording can be tested).
    calls.jsonl   one line per call, written when the call starts (so a call that was stopped is there)
"""

from __future__ import annotations

import contextlib
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import urllib.parse
import zlib
from datetime import datetime, timedelta, timezone
from pathlib import Path

TOKEN = "gho_FAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE0000"   # made up; the only place it is ever printed is a credential answer
DEVICE_CODE = "ABCD-1234"
DEVICE_URL = "https://github.com/login/device"
CLOCK_START = "2026-12-01T10:00:00Z"
DOCS = "https://docs.github.com/rest"
DEFAULT_STATE: dict = {"login": "jsmith", "name": "John Smith", "signed_in": True, "repos": {}}
DEFAULT_CONTROL: dict = {"fail": None, "fail_after": None, "delay": None, "login_delay": None, "page_size": None,
                         "gh_version": None, "login_wording": None, "fail_logout": None, "lose_reply": None}
REPO_FACTS: dict = {"private": True, "has_issues": True, "can_push": True, "default_branch": "main",
                    "assignees": [], "labels": [], "issues": [], "comments": [], "next": 1,
                    "description": None, "updated": None, "association": "COLLABORATOR"}


# ---------------------------------------------------------------------------
# Files: atomic writes, a lock for read-modify-write
# ---------------------------------------------------------------------------

def _read(path: Path, default: dict) -> dict:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return json.loads(json.dumps(default))


def _write(path: Path, obj: dict) -> None:
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=path.name + ".")
    with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as f:
        json.dump(obj, f, indent=1, ensure_ascii=False)
    os.replace(tmp, path)


@contextlib.contextmanager
def _locked(folder: Path):
    lock = folder / "lock.d"
    end = time.monotonic() + 10
    while True:
        try:
            os.mkdir(lock)
            break
        except FileExistsError:
            if time.monotonic() > end:     # left behind by a call that was killed
                with contextlib.suppress(OSError):
                    os.rmdir(lock)
            time.sleep(0.01)
    try:
        yield
    finally:
        with contextlib.suppress(OSError):
            os.rmdir(lock)


def _clock(state: dict) -> str:
    """The time of the next write: a minute after the last one."""
    n = state.get("_ticks", 0)
    state["_ticks"] = n + 1
    return (datetime(2026, 12, 1, 10, 0, tzinfo=timezone.utc) + timedelta(minutes=n)).strftime("%Y-%m-%dT%H:%M:%SZ")


# ---------------------------------------------------------------------------
# Shapes
# ---------------------------------------------------------------------------

def _user(login: str) -> dict:
    return {"login": login, "id": zlib.crc32(login.encode()) % 10**7, "type": "User", "site_admin": False,
            "html_url": f"https://github.com/{login}"}


def _repo_json(slug: str, r: dict) -> dict:
    private = bool(r.get("private"))
    return {"id": zlib.crc32(slug.encode()) % 10**7, "name": slug.split("/")[1], "full_name": slug,
            "private": private, "visibility": r.get("visibility") or ("private" if private else "public"),
            "html_url": f"https://github.com/{slug}", "description": r.get("description"),
            "has_issues": bool(r.get("has_issues")), "default_branch": r.get("default_branch") or "main",
            "owner": _user(slug.split("/")[0]), "updated_at": r.get("updated") or CLOCK_START,
            "pushed_at": r.get("updated") or CLOCK_START,
            "permissions": {"admin": bool(r.get("can_push")), "maintain": bool(r.get("can_push")),
                            "push": bool(r.get("can_push")), "triage": True, "pull": True}}


def _issue_json(slug: str, r: dict, it: dict) -> dict:
    n = it["number"]
    out = dict(it)
    kind = "pull" if it.get("pull_request") else "issues"
    # as GitHub answers: an empty body is null, a closed issue says who closed it, there is a milestone key
    out.update(body=it.get("body") or None, id=zlib.crc32(f"{slug}#{n}".encode()) % 10**9 + 10**9, milestone=None,
               closed_by=_user(r.get("closed_by") or "jdoe") if it.get("state") == "closed" else None,
               url=f"https://api.github.com/repos/{slug}/issues/{n}", html_url=f"https://github.com/{slug}/{kind}/{n}",
               comments=sum(1 for c in r["comments"] if c.get("issue_number") == n), locked=False,
               assignee=(it.get("assignees") or [None])[0])
    return out


def _comment_json(slug: str, c: dict) -> dict:
    n = c["issue_number"]
    out = {k: v for k, v in c.items() if k != "issue_number"}
    out.update(issue_url=f"https://api.github.com/repos/{slug}/issues/{n}",
               url=f"https://api.github.com/repos/{slug}/issues/comments/{c['id']}",
               html_url=f"https://github.com/{slug}/issues/{n}#issuecomment-{c['id']}")
    return out


def _assignee(a) -> dict:
    return {"login": a} if isinstance(a, str) else dict(a)


def _label(a) -> dict:
    return {"name": a, "color": "ededed", "description": None} if isinstance(a, str) else dict(a)


class Fail(Exception):
    """A GitHub error answer."""

    def __init__(self, status: int, message: str, errors: list | None = None):
        super().__init__(message)
        self.status, self.message, self.errors = status, message, errors


# ---------------------------------------------------------------------------
# The program
# ---------------------------------------------------------------------------

class Program:
    def __init__(self, folder: Path):
        self.folder = folder
        self.argv: list[str] = []

    # ---- bookkeeping -----------------------------------------------------

    def state(self) -> dict:
        return _read(self.folder / "state.json", DEFAULT_STATE)

    def control(self) -> dict:
        return {**DEFAULT_CONTROL, **_read(self.folder / "control.json", DEFAULT_CONTROL)}

    def log(self, request: dict | None, fail: str | None) -> None:
        with open(self.folder / "calls.jsonl", "a", encoding="utf-8", newline="\n") as f:
            f.write(json.dumps({"argv": self.argv, "request": request, "fail": fail}, ensure_ascii=False) + "\n")

    def network(self) -> str | None:
        """Count a network call; the failure mode it must show, if any."""
        with _locked(self.folder):
            counter = self.folder / "count.txt"
            n = int(counter.read_text(encoding="utf-8")) if counter.exists() else 0
            counter.write_text(str(n + 1), encoding="utf-8")
        ctl = self.control()
        if ctl["delay"]:
            time.sleep(float(ctl["delay"]))
        mode = ctl["fail"]
        if mode and ctl["fail_after"] is not None and n - int(ctl.get("_from", 0)) < int(ctl["fail_after"]):
            return None
        return mode

    @staticmethod
    def offline(what: str) -> int:
        print(f'Get "https://api.github.com/{what}": dial tcp: lookup api.github.com: no such host', file=sys.stderr)
        return 1

    # ---- commands --------------------------------------------------------

    def main(self, argv: list[str]) -> int:
        self.argv = argv
        a = [x for x in argv if x != "--"]
        if a[:2] == ["auth", "status"]:
            return self.auth_status()
        if a[:2] == ["auth", "login"]:
            return self.auth_login()
        if a[:2] == ["auth", "logout"]:
            return self.auth_logout(a[2:])
        if a[:2] == ["auth", "git-credential"]:
            return self.git_credential(a[2:])
        if a[:2] == ["config", "get"]:
            return self.config_get(a[2:])
        if a[:1] == ["api"]:
            return self.api(a[1:])
        self.log(None, None)
        print(f"fakegh: this stand-in does not know `gh {' '.join(argv)}`", file=sys.stderr)
        return 1

    def auth_status(self) -> int:
        mode = self.network()
        self.log(None, mode)
        st = self.state()
        if mode == "offline" and st["signed_in"]:
            print(f"github.com\n  X Failed to log in to github.com account {st['login']} (keyring)\n"
                  "  - Active account: true\n  - The token in keyring is invalid.", file=sys.stderr)
            return 1
        if not st["signed_in"] or mode == "signed-out":
            print("You are not logged into any GitHub hosts. To log in, run: gh auth login", file=sys.stderr)
            return 1
        print(f"github.com\n  ✓ Logged in to github.com account {st['login']} (keyring)\n  - Active account: true\n"
              "  - Git operations protocol: https\n  - Token: gho_************************************\n"
              "  - Token scopes: 'gist', 'read:org', 'repo'")
        return 0

    def auth_logout(self, rest: list[str]) -> int:
        revoke = "--no-revoke" not in rest
        user = rest[rest.index("--user") + 1] if "--user" in rest and rest.index("--user") + 1 < len(rest) else None
        mode = self.network() if revoke else None
        self.log(None, mode)
        st = self.state()
        if not st["signed_in"]:
            print("You are not logged into any GitHub hosts. To log in, run: gh auth login", file=sys.stderr)
            return 1
        if user and user != st["login"]:
            print(f"not logged in to github.com account {user}", file=sys.stderr)
            return 1
        said = self.control().get("fail_logout")
        if said:
            print(said, file=sys.stderr)
            return 1
        if revoke and mode == "offline":
            print("failed to revoke token: Delete \"https://api.github.com/applications/grants\": dial tcp: lookup "
                  "api.github.com: no such host\nlocal credentials were kept", file=sys.stderr)
            return 1
        with _locked(self.folder):
            others = st.get("others") or []
            if others:
                st["login"], st["name"], st["others"] = others[0], others[0], others[1:]
            else:
                st["signed_in"] = False
            _write(self.folder / "state.json", st)
        print(f"✓ Logged out of github.com account {st['login']}", file=sys.stderr)
        return 0

    def auth_login(self) -> int:
        mode = self.network()
        self.log(None, mode)
        if mode == "offline":
            return self.offline("login/device/code")
        ctl = self.control()
        # gh 2.106 copies the code to the clipboard unless `--clipboard=false`; 2.92 never does (and takes the flag).
        copies = ((ctl["gh_version"] or "").startswith("2.106") and "--clipboard=false" not in self.argv) \
            or ctl["login_wording"] == "clipboard"
        if copies:
            if ctl["login_wording"] != "clipboard":
                (self.folder / "clipboard.txt").write_text(DEVICE_CODE, encoding="utf-8")
            first = f"! One-time code ({DEVICE_CODE}) copied to clipboard"
        else:
            first = f"! First copy your one-time code: {DEVICE_CODE}"
        print(f"\n{first}\nOpen this URL to continue in your web browser: {DEVICE_URL}", file=sys.stderr, flush=True)
        delay = self.control()["login_delay"]
        if delay:
            time.sleep(float(delay))
        with _locked(self.folder):
            st = self.state()
            st["signed_in"] = True
            st.setdefault("login", "jsmith")
            _write(self.folder / "state.json", st)
        print("✓ Authentication complete.\n- gh config set -h github.com git_protocol https\n"
              f"✓ Configured git protocol\n✓ Logged in as {st['login']}", file=sys.stderr)
        return 0

    def git_credential(self, rest: list[str]) -> int:
        self.log(None, None)
        op = rest[0] if rest else ""
        fields = dict(line.split("=", 1) for line in sys.stdin.read().splitlines() if "=" in line)
        st = self.state()
        if op != "get":
            return 0
        if not st["signed_in"] or fields.get("host") != "github.com" or fields.get("protocol") != "https":
            return 1
        print(f"protocol=https\nhost=github.com\nusername={st['login']}\npassword={TOKEN}")
        return 0

    def config_get(self, rest: list[str]) -> int:
        self.log(None, None)
        st = self.state()
        if rest[:1] == ["user"] and st["signed_in"]:
            print(st["login"])
            return 0
        print(f'could not find key "{rest[0] if rest else ""}"', file=sys.stderr)
        return 1

    # ---- api -------------------------------------------------------------

    def api(self, rest: list[str]) -> int:
        method, paginate, slurp, hostname, body_from, path = "GET", False, False, "github.com", None, None
        fields: dict = {}
        i = 0
        while i < len(rest):
            x = rest[i]
            if x in ("-X", "--method"):
                method, i = rest[i + 1].upper(), i + 2
            elif x == "--hostname":
                hostname, i = rest[i + 1], i + 2
            elif x in ("-H", "--header"):
                i += 2
            elif x == "--input":
                body_from, i = rest[i + 1], i + 2
            elif x in ("-f", "-F", "--raw-field", "--field"):
                k, _, v = rest[i + 1].partition("=")
                fields[k], i = v, i + 2
            elif x == "--paginate":
                paginate, i = True, i + 1
            elif x == "--slurp":
                slurp, i = True, i + 1
            elif x.startswith("-"):
                print(f"fakegh: api option {x} is not supported", file=sys.stderr)
                self.log(None, None)
                return 1
            else:
                path, i = x, i + 1
        parsed = urllib.parse.urlsplit((path or "").lstrip("/"))
        query = {k: v[-1] for k, v in urllib.parse.parse_qs(parsed.query).items()}
        body = None
        if body_from == "-":
            raw = sys.stdin.buffer.read().decode("utf-8")
            body = json.loads(raw) if raw.strip() else None
        elif fields:
            body = fields
        if method == "GET" and fields:
            query.update(fields)
            body = None
        mode = self.network()
        self.log({"method": method, "path": parsed.path, "query": query, "body": body, "paginate": paginate,
                  "slurp": slurp, "hostname": hostname}, mode)
        try:
            if mode == "offline":
                return self.offline(parsed.path)
            if mode == "signed-out" or not self.state()["signed_in"]:
                print("To get started with GitHub CLI, please run:  gh auth login\nAlternatively, populate the "
                      "GH_TOKEN environment variable with a GitHub API authentication token.", file=sys.stderr)
                return 4
            if mode == "forbidden":
                raise Fail(403, "Resource not accessible by personal access token")
            with _locked(self.folder):
                st = self.state()
                result = self.route(st, method, parsed.path, query, body)
                _write(self.folder / "state.json", st)
                ctl = self.control()
                if method != "GET" and int(ctl.get("lose_reply") or 0) > 0:
                    # the write reached GitHub; the answer never got back (a time-out on the way home)
                    _write(self.folder / "control.json", {**ctl, "lose_reply": int(ctl["lose_reply"]) - 1})
                    return self.offline(parsed.path)
        except Fail as e:
            err = {"message": e.message, "documentation_url": DOCS, "status": str(e.status)}
            if e.errors:
                err["errors"] = e.errors
            print(json.dumps([err] if paginate and slurp else err, ensure_ascii=False, separators=(",", ":")), end="")
            print(f"gh: {e.message} (HTTP {e.status})", file=sys.stderr)
            return 1
        if isinstance(result, list):
            size = int(query.get("per_page") or 30)
            cap = self.control()["page_size"]
            size = min(size, int(cap)) if cap else size
            if paginate:
                pages = [result[i:i + size] for i in range(0, len(result), size)] or [[]]
                out = pages if slurp else None
                if out is None:
                    for p in pages:
                        print(json.dumps(p, ensure_ascii=False, separators=(",", ":")))
                    return 0
            else:
                page = int(query.get("page") or 1)
                out = result[(page - 1) * size:page * size]
        else:
            out = [result] if paginate and slurp else result
        if out is not None:
            print(json.dumps(out, ensure_ascii=False, separators=(",", ":")))
        return 0

    def route(self, st: dict, method: str, path: str, query: dict, body: dict | None):
        if path == "user" and method == "GET":
            uid = st.get("id") or (1001 if st["login"] == "jsmith" else _user(st["login"])["id"])
            return {**_user(st["login"]), "id": uid, "name": st.get("name"), "email": st.get("email")}
        if path == "user/repos" and method == "GET":
            rows = sorted(st["repos"].items(), key=lambda kv: kv[1].get("updated") or "", reverse=True)
            return [_repo_json(s, r) for s, r in rows]
        m = re.match(r"^repos/([^/]+/[^/]+)(?:/(.*))?$", path)
        if not m:
            raise Fail(404, "Not Found")
        slug, rest = m.group(1), m.group(2) or ""
        r = st["repos"].get(slug)
        if r is None:
            raise Fail(404, "Not Found")
        if rest == "" and method == "GET":
            return _repo_json(slug, r)
        if rest == "assignees" and method == "GET":
            return [{**_user(a["login"]), **({"name": a["name"]} if a.get("name") else {})}
                    for a in map(_assignee, r["assignees"])]
        if rest == "labels":
            if method == "GET":
                return [_label(x) for x in r["labels"]]
            if method == "POST":
                return self.make_label(st, r, body or {})
        if not r.get("has_issues") and rest.startswith("issues"):
            raise Fail(410, "Issues are disabled for this repo")
        if rest == "issues" and method == "GET":
            return self.list_issues(slug, r, query)
        if rest == "issues" and method == "POST":
            return self.make_issue(slug, st, r, body or {})
        if rest == "issues/comments" and method == "GET":
            return [_comment_json(slug, c) for c in r["comments"]]
        m = re.match(r"^issues/comments/(\d+)$", rest)
        if m and method == "PATCH":
            c = next((c for c in r["comments"] if c["id"] == int(m.group(1))), None)
            if c is None:
                raise Fail(404, "Not Found")
            c["body"], c["updated_at"] = (body or {}).get("body", c["body"]), _clock(st)
            return _comment_json(slug, c)
        m = re.match(r"^issues/(\d+)(?:/(comments))?$", rest)
        if m:
            it = next((i for i in r["issues"] if i["number"] == int(m.group(1))), None)
            if it is None:
                raise Fail(404, "Not Found")
            if m.group(2) == "comments":
                if method == "GET":
                    return [_comment_json(slug, c) for c in r["comments"] if c["issue_number"] == it["number"]]
                if method == "POST":
                    return self.make_comment(slug, st, r, it, body or {})
            elif method == "GET":
                return _issue_json(slug, r, it)
            elif method == "PATCH":
                return self.change_issue(slug, st, r, it, body or {})
        raise Fail(404, "Not Found")

    # ---- issues ----------------------------------------------------------

    @staticmethod
    def list_issues(slug: str, r: dict, query: dict) -> list:
        want = query.get("state", "open")
        labels = [x for x in (query.get("labels") or "").split(",") if x]
        rows = [i for i in r["issues"] if want == "all" or i["state"] == want]
        rows = [i for i in rows if all(x in [lb["name"] for lb in i.get("labels") or []] for x in labels)]
        if query.get("assignee"):
            rows = [i for i in rows if query["assignee"] in [a["login"] for a in i.get("assignees") or []]]
        if query.get("creator"):
            rows = [i for i in rows if i["user"]["login"] == query["creator"]]
        rows.sort(key=lambda i: i["number"], reverse=query.get("direction", "desc") != "asc")
        return [_issue_json(slug, r, i) for i in rows]

    @staticmethod
    def make_label(st: dict, r: dict, body: dict) -> dict:
        if not r.get("can_push"):
            raise Fail(403, "Must have push access to create a label")
        name = body.get("name")
        if not name:
            raise Fail(422, "Validation Failed", [{"resource": "Label", "code": "missing_field", "field": "name"}])
        if any(_label(x)["name"].lower() == name.lower() for x in r["labels"]):
            raise Fail(422, "Validation Failed", [{"resource": "Label", "code": "already_exists", "field": "name"}])
        label = {"name": name, "color": body.get("color") or "ededed", "description": body.get("description")}
        r["labels"].append(label)
        return label

    @staticmethod
    def make_issue(slug: str, st: dict, r: dict, body: dict) -> dict:
        title = body.get("title")
        if not title:
            raise Fail(422, "Validation Failed", [{"resource": "Issue", "code": "missing_field", "field": "title"}])
        known = {_label(x)["name"] for x in r["labels"]}
        labels = [x["name"] if isinstance(x, dict) else x for x in body.get("labels") or []]
        if any(x not in known for x in labels):
            raise Fail(422, "Validation Failed", [{"resource": "Label", "code": "invalid", "field": "labels"}])
        can = {_assignee(a)["login"] for a in r["assignees"]} if r.get("can_push") else set()
        now = _clock(st)
        it = {"number": r["next"], "title": title, "body": body.get("body") or "", "state": "open",
              "state_reason": None, "user": _user(st["login"]), "author_association": r.get("association", "COLLABORATOR"),
              "created_at": now, "updated_at": now, "closed_at": None,
              "assignees": [_user(a) for a in body.get("assignees") or [] if a in can],
              # like GitHub: an account without push access creates the issue, and its assignees and labels are
              # dropped without a word (201 all the same)
              "labels": [_label(x) for x in labels] if r.get("can_push") else []}
        r["next"] += 1
        r["issues"].append(it)
        return _issue_json(slug, r, it)

    @staticmethod
    def change_issue(slug: str, st: dict, r: dict, it: dict, body: dict) -> dict:
        if not (r.get("can_push") or it["user"]["login"] == st["login"]):
            raise Fail(403, "Must have push access to change this issue")
        for key in ("title", "body"):
            if key in body:
                it[key] = body[key]
        if "state" in body:
            if body["state"] not in ("open", "closed"):
                raise Fail(422, "Validation Failed", [{"resource": "Issue", "code": "invalid", "field": "state"}])
            reason = body.get("state_reason")
            if reason not in (None, "completed", "not_planned", "duplicate", "reopened"):
                raise Fail(422, "Validation Failed", [{"resource": "Issue", "code": "invalid", "field": "state_reason"}])
            if body["state"] == "closed" and it["state"] != "closed":
                it.update(state="closed", state_reason=reason or "completed", closed_at=_clock(st))
            elif body["state"] == "open" and it["state"] == "closed":
                it.update(state="open", state_reason="reopened", closed_at=None)
            elif body["state"] == "closed" and reason:
                it["state_reason"] = reason
        if "assignees" in body and r.get("can_push"):   # without push access: ignored, 200 all the same
            can = {_assignee(a)["login"] for a in r["assignees"]}
            it["assignees"] = [_user(a) for a in body["assignees"] or [] if a in can]
        if "labels" in body and r.get("can_push"):
            known = {_label(x)["name"] for x in r["labels"]}
            names = [x["name"] if isinstance(x, dict) else x for x in body["labels"] or []]
            if any(x not in known for x in names):
                raise Fail(422, "Validation Failed", [{"resource": "Label", "code": "invalid", "field": "labels"}])
            it["labels"] = [_label(x) for x in names]
        it["updated_at"] = _clock(st)
        return _issue_json(slug, r, it)

    @staticmethod
    def make_comment(slug: str, st: dict, r: dict, it: dict, body: dict) -> dict:
        if not (body.get("body") or "").strip():
            raise Fail(422, "Validation Failed", [{"resource": "IssueComment", "code": "missing_field", "field": "body"}])
        now = _clock(st)
        cid = max([c["id"] for c in r["comments"]], default=1000) + 1
        c = {"id": cid, "issue_number": it["number"], "body": body["body"], "user": _user(st["login"]),
             "author_association": r.get("association", "COLLABORATOR"), "created_at": now, "updated_at": now}
        r["comments"].append(c)
        it["updated_at"] = now
        return _comment_json(slug, c)


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    if args[:1] == ["--install"] and len(args) == 2:     # for tests not written in Python
        print(FakeGitHub(Path(args[1])).launcher)
        return 0
    folder = os.environ.get("SCRIPTORIUM_FAKE_GH")
    if not folder:
        print("fakegh: SCRIPTORIUM_FAKE_GH names no folder", file=sys.stderr)
        return 1
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", newline="\n")
        sys.stderr.reconfigure(encoding="utf-8", newline="\n")
        sys.stdin.reconfigure(encoding="utf-8")
    return Program(Path(folder)).main(args)


# ---------------------------------------------------------------------------
# For tests
# ---------------------------------------------------------------------------

def _sh(word: str) -> str:
    return "'" + word.replace("'", "'\\''") + "'"


def install(folder: Path) -> Path:
    """Write the launcher for the stand-in that keeps its files in `folder`; its path is
    what SCRIPTORIUM_GH is set to. The folder may have spaces in its name."""
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    me = Path(__file__).resolve()
    if os.name == "nt":
        launcher = folder / "gh.cmd"
        launcher.write_text(f'@echo off\r\nif not defined SCRIPTORIUM_FAKE_GH set "SCRIPTORIUM_FAKE_GH={folder}"\r\n'
                            f'"{sys.executable}" -I "{me}" %*\r\n', encoding="utf-8", newline="")
        return launcher
    launcher = folder / "gh"
    launcher.write_text(f"#!/bin/sh\n: \"${{SCRIPTORIUM_FAKE_GH:={_sh(str(folder))}}}\"\nexport SCRIPTORIUM_FAKE_GH\n"
                        f"exec {_sh(sys.executable)} -I {_sh(str(me))} \"$@\"\n", encoding="utf-8", newline="\n")
    launcher.chmod(0o755)
    return launcher


class FakeGitHub:
    def __init__(self, folder: Path):
        self.folder = Path(folder)
        self.launcher = install(self.folder)
        for name, default in (("state.json", DEFAULT_STATE), ("control.json", DEFAULT_CONTROL)):
            if not (self.folder / name).exists():
                _write(self.folder / name, default)
        (self.folder / "calls.jsonl").touch()

    # ---- wiring ----------------------------------------------------------

    def env(self) -> dict:
        return {"SCRIPTORIUM_GH": str(self.launcher), "SCRIPTORIUM_FAKE_GH": str(self.folder)}

    def activate(self, monkeypatch) -> "FakeGitHub":
        for k, v in self.env().items():
            monkeypatch.setenv(k, v)
        return self

    # ---- state -----------------------------------------------------------

    @property
    def state(self) -> dict:
        return _read(self.folder / "state.json", DEFAULT_STATE)

    @state.setter
    def state(self, value: dict) -> None:
        with _locked(self.folder):
            _write(self.folder / "state.json", value)

    @contextlib.contextmanager
    def edit(self):
        with _locked(self.folder):
            st = _read(self.folder / "state.json", DEFAULT_STATE)
            yield st
            _write(self.folder / "state.json", st)

    def add_repo(self, slug: str, **facts) -> dict:
        repo = json.loads(json.dumps(REPO_FACTS))
        repo.update(facts)
        repo["assignees"] = [_assignee(a) for a in repo["assignees"]]
        repo["labels"] = [_label(x) for x in repo["labels"]]
        with self.edit() as st:
            st["repos"][slug] = repo
        return repo

    def add_issue(self, slug: str, **fields) -> int:
        with self.edit() as st:
            r = st["repos"][slug]
            n = fields.pop("number", None) or r["next"]
            r["next"] = max(r["next"], n + 1)
            now = fields.pop("created", None) or _clock(st)
            author = fields.pop("author", st["login"])
            state = fields.pop("state", "open")
            it = {"number": n, "title": f"Issue {n}", "body": "", "state": state,
                  "state_reason": "completed" if state == "closed" and "state_reason" not in fields else None,
                  "user": _user(author), "author_association": fields.pop("association", r.get("association", "COLLABORATOR")),
                  "created_at": now, "updated_at": fields.pop("updated", now),
                  "closed_at": now if state == "closed" else None,
                  "assignees": [_user(a) for a in fields.pop("assignees", [])],
                  "labels": [_label(x) for x in fields.pop("labels", [])]}
            if fields.pop("pull_request", False):
                it["pull_request"] = {"url": f"https://api.github.com/repos/{slug}/pulls/{n}"}
            it.update(fields)
            r["issues"].append(it)
        return n

    def add_comment(self, slug: str, number: int, **fields) -> int:
        with self.edit() as st:
            r = st["repos"][slug]
            now = fields.pop("created", None) or _clock(st)
            cid = fields.pop("id", None) or max([c["id"] for c in r["comments"]], default=1000) + 1
            c = {"id": cid, "issue_number": number, "body": fields.pop("body", ""),
                 "user": _user(fields.pop("author", st["login"])),
                 "author_association": fields.pop("association", r.get("association", "COLLABORATOR")),
                 "created_at": now, "updated_at": fields.pop("updated", now)}
            c.update(fields)
            r["comments"].append(c)
        return cid

    # ---- control and calls -----------------------------------------------

    def control(self, **keys) -> dict:
        with _locked(self.folder):
            ctl = {**DEFAULT_CONTROL, **_read(self.folder / "control.json", DEFAULT_CONTROL)}
            if keys.get("fail_after") is not None:
                counter = self.folder / "count.txt"
                ctl["_from"] = int(counter.read_text(encoding="utf-8")) if counter.exists() else 0
            ctl.update(keys)
            _write(self.folder / "control.json", ctl)
        return ctl

    def calls(self) -> list[dict]:
        text = (self.folder / "calls.jsonl").read_text(encoding="utf-8")
        return [json.loads(line) for line in text.splitlines() if line.strip()]

    def requests(self, method: str | None = None, path: str | None = None) -> list[dict]:
        out = [c["request"] for c in self.calls() if c["request"]]
        return [r for r in out if (method is None or r["method"] == method.upper())
                and (path is None or r["path"].startswith(path))]

    def clear_calls(self) -> None:
        (self.folder / "calls.jsonl").write_text("", encoding="utf-8")


# Git repositories on disk that stand in for GitHub's.

def _git(*args: str, cwd: Path | None = None) -> str:
    env = {**os.environ, "GIT_AUTHOR_NAME": "John Smith", "GIT_AUTHOR_EMAIL": "jsmith@example.org",
           "GIT_COMMITTER_NAME": "John Smith", "GIT_COMMITTER_EMAIL": "jsmith@example.org"}
    r = subprocess.run(["git", *args], cwd=cwd, env=env, capture_output=True, text=True, check=True)
    return r.stdout.strip()


def make_bare(path: Path, files: dict | None = None) -> Path:
    """A bare repository at `path` with one commit on `main` holding `files` ({name: text})."""
    path = Path(path)
    _git("init", "-q", "--bare", "-b", "main", str(path))
    with tempfile.TemporaryDirectory(prefix="fakegh-work-") as work:
        _git("init", "-q", "-b", "main", work)
        for name, text in (files or {"manuscript.qmd": "---\ntitle: T\n---\n"}).items():
            f = Path(work) / name
            f.parent.mkdir(parents=True, exist_ok=True)
            f.write_text(text, encoding="utf-8", newline="\n")
        _git("add", "-A", cwd=Path(work))
        _git("commit", "-qm", "first version", cwd=Path(work))
        _git("push", "-q", str(path), "main", cwd=Path(work))
    return path


def github_remote(repo: Path, slug: str, bare: Path, name: str = "origin") -> str:
    """Make `repo`'s remote `name` read https://github.com/SLUG.git, which git redirects to the bare
    repository `bare` on disk (in `repo`'s own configuration only). Returns the URL."""
    url = f"https://github.com/{slug}.git"
    existing = _git("remote", cwd=Path(repo)).split()
    _git("remote", "set-url" if name in existing else "add", name, url, cwd=Path(repo))
    _git("config", f"url.{Path(bare).resolve().as_posix()}.insteadOf", url, cwd=Path(repo))
    return url


def redirect(monkeypatch, slug: str, bare: Path) -> None:
    """For a git command that names https://github.com/SLUG.git itself (a clone): redirect it to
    `bare` through environment variables. Adds to any GIT_CONFIG_COUNT entries already there."""
    n = int(os.environ.get("GIT_CONFIG_COUNT") or 0)
    monkeypatch.setenv(f"GIT_CONFIG_KEY_{n}", f"url.{Path(bare).resolve().as_posix()}.insteadOf")
    monkeypatch.setenv(f"GIT_CONFIG_VALUE_{n}", f"https://github.com/{slug}.git")
    monkeypatch.setenv("GIT_CONFIG_COUNT", str(n + 1))


if __name__ == "__main__":
    raise SystemExit(main())

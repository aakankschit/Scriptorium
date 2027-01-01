"""GitHub for the paper, through GitHub's own command line program, `gh`.

Scriptorium never sees a password or a token: `gh` signs in (a one-time code the person
types on github.com), keeps the sign-in in the system keychain, answers git's requests for
credentials, and makes the REST calls. This module only runs it and reads what it prints.

    scriptorium github status [--json]            who is signed in
    scriptorium github login [--json]             sign in: the one-time code, then the account
    scriptorium github repos [--limit N] [--json] the repositories the person can open
    scriptorium github clone SLUG DEST [--json]   copy a repository to a new folder

`gh` is found at $SCRIPTORIUM_GH (the copy bundled with the app) or else on the PATH. Every
call runs with prompts turned off, stdin closed (unless a body is sent), a time limit and a
process group of its own. A token is never put on a command line. Nothing here writes git
configuration: `git_credential_args()` gives `-c` options for one git command instead.

Errors a person can act on are `GitHubError(SystemExit)` with a sentence for the message,
as `versions.py` does. `.status` is GitHub's HTTP status (0 when there was none), and
`.offline` and `.signed_out` say why a call did not get through.
"""

from __future__ import annotations

import argparse
import contextlib
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Callable

from . import history as H

HOST = "github.com"
DEVICE_URL = "https://github.com/login/device"
TIMEOUT = 30                 # seconds for one gh call
PAGED_TIMEOUT = 120          # a paginated call reads many pages
CLONE_TIMEOUT = 1800
LOGIN_TIMEOUT = 600          # ten minutes to type the code on github.com
PER_PAGE = 100
TAIL = 2000

URL_USER = re.compile(r"\b([A-Za-z][A-Za-z0-9+.-]*://)[^/@\s]+@")
HTTP_STATUS = re.compile(r"\(HTTP (\d{3})\)")
# gh 2.92: "! First copy your one-time code: ABCD-1234". gh 2.106 with the code copied to the
# clipboard (its default there): "! One-time code (ABCD-1234) copied to clipboard".
CODE_LINE = re.compile(r"one-time code[:\s(]+([A-Z0-9]{4}-[A-Z0-9]{4})", re.I)
URL_IN_TEXT = re.compile(r"https://\S+")
SLUG = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?/[A-Za-z0-9._-]+$")
# Where a GitHub repository can be named: https, scp-style ssh and ssh://, host github.com only.
REMOTE = re.compile(r"""^(?:
        https?://(?:[^/@\s]+@)?github\.com(?::\d+)?/
      | (?:ssh://)?(?:[^/@\s]+@)?github\.com(?::\d+)?[:/]
      )(?P<owner>[^/\s]+)/(?P<name>[^/\s]+?)(?:\.git)?/?$""", re.I | re.X)

HINTS = {401: "Sign in to GitHub again.",
         403: "You may not have permission for this, or GitHub is limiting how often it is asked: try again later.",
         404: "GitHub does not show it to you: it may not exist, or you may not be allowed to open it.",
         410: "It has been turned off on GitHub.",
         422: "GitHub did not accept what was sent."}


class GitHubError(SystemExit):
    """A `SystemExit` whose code is a sentence for the person."""

    def __init__(self, message: str, status: int = 0, *, offline: bool = False, signed_out: bool = False):
        super().__init__(message)
        self.status = status
        self.offline = offline
        self.signed_out = signed_out

    def __str__(self) -> str:
        return str(self.code)


# ---------------------------------------------------------------------------
# Finding and running gh
# ---------------------------------------------------------------------------

def gh_path() -> str | None:
    """The `gh` program: $SCRIPTORIUM_GH when it names an executable, else `gh` on the PATH."""
    given = os.environ.get("SCRIPTORIUM_GH")
    if given and os.path.isfile(given) and os.access(given, os.X_OK):
        return given
    return shutil.which("gh")


def _need_gh() -> str:
    path = gh_path()
    if not path:
        raise GitHubError("GitHub's sign-in program (gh) was not found. Reinstall Scriptorium, or install it "
                          "from https://cli.github.com and open Scriptorium again.")
    return path


def _env(extra: dict | None = None) -> dict:
    """gh never asks a question, checks for updates or colours its output."""
    env = {**os.environ, "GH_PROMPT_DISABLED": "1", "GH_NO_UPDATE_NOTIFIER": "1", "NO_COLOR": "1", "CLICOLOR": "0"}
    env.update(extra or {})
    return env


def _group() -> dict:
    return ({"creationflags": getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)}
            if os.name == "nt" else {"start_new_session": True})


def _scrub(text: str | None) -> str:
    """`text` with any user name and password taken out of the URLs in it."""
    return URL_USER.sub(r"\1", text or "")


def _tail(text: str, n: int = TAIL) -> str:
    text = (text or "").strip()
    return text if len(text) <= n else "…" + text[-n:]


def _decode(raw: bytes | None) -> str:
    return (raw or b"").decode("utf-8", errors="replace")


def _stop(proc: subprocess.Popen) -> None:
    """End a program and whatever it started: politely first, then by force."""
    if proc.poll() is not None:
        return
    if os.name == "nt":
        with contextlib.suppress(OSError):
            subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"], capture_output=True)
        if proc.poll() is None:
            with contextlib.suppress(OSError):
                proc.kill()
    else:
        for sig in (signal.SIGTERM, signal.SIGKILL):
            with contextlib.suppress(ProcessLookupError, PermissionError, OSError):
                os.killpg(proc.pid, sig)
            try:
                proc.wait(timeout=3)
                return
            except subprocess.TimeoutExpired:
                continue
    with contextlib.suppress(subprocess.TimeoutExpired):
        proc.wait(timeout=5)


def _command(path: str, args: tuple[str, ...]) -> list[str] | str:
    """What to start. A program is started with its arguments as a list. A Windows batch file
    (the stand-in for gh in tests) is read by cmd.exe, which would take an `&` in `?a=1&b=2` for
    the end of the command: its arguments are put in double quotes in one command line instead."""
    if os.name == "nt" and path.lower().endswith((".cmd", ".bat")):
        return " ".join(f'"{a}"' for a in (path, *args))
    return [path, *args]


def run(*args: str, input: bytes | None = None, timeout: float = TIMEOUT,
        env: dict | None = None) -> subprocess.CompletedProcess:
    """Run `gh ARGS` and return its result (bytes), whatever its exit status.
    `GitHubError` when gh is missing or took longer than `timeout` seconds and was stopped."""
    path = _need_gh()
    try:
        proc = subprocess.Popen(_command(path, args), env=_env(env), stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                stdin=subprocess.PIPE if input is not None else subprocess.DEVNULL, **_group())
    except OSError as e:
        raise GitHubError(f"GitHub's sign-in program (gh) could not be started: {e}") from None
    try:
        out, err = proc.communicate(input, timeout=timeout)
    except subprocess.TimeoutExpired:
        _stop(proc)
        raise GitHubError(f"GitHub did not answer within {timeout:g} seconds. Check the internet connection, "
                          "then try again.", offline=True) from None
    return subprocess.CompletedProcess(proc.args, proc.returncode, out, err)


# ---------------------------------------------------------------------------
# The REST API
# ---------------------------------------------------------------------------

def _body_message(text: str) -> str:
    """GitHub's own message from an error body (under --slurp it arrives wrapped in a list)."""
    try:
        data = json.loads(text)
    except ValueError:
        return ""
    if isinstance(data, list):
        data = next((d for d in data if isinstance(d, dict)), {})
    if not isinstance(data, dict):
        return ""
    msg = str(data.get("message") or "")
    details = []
    for e in data.get("errors") or []:
        if isinstance(e, dict):
            bit = " ".join(str(e[k]) for k in ("resource", "field", "code") if e.get(k)) or str(e.get("message") or "")
            if bit:
                details.append(bit)
        elif e:
            details.append(str(e))
    return f"{msg} ({'; '.join(details)})" if msg and details else msg


def _failure(r: subprocess.CompletedProcess) -> GitHubError:
    """The error for a `gh api` call that did not succeed."""
    out, err = _decode(r.stdout), _scrub(_decode(r.stderr)).strip()
    m = HTTP_STATUS.search(err)
    status = int(m.group(1)) if m else 0
    gh_said = " ".join(line.removeprefix("gh: ") for line in err.splitlines() if line.strip())
    if r.returncode == 4 or status == 401:
        why = "GitHub does not know who you are" if r.returncode == 4 else "GitHub no longer accepts your sign-in"
        return GitHubError(f"{why}. Sign in to GitHub, then try again.", status, signed_out=True)
    if not status:
        return GitHubError("GitHub could not be reached. Check the internet connection, then try again."
                           f"{' Detail: ' + _tail(gh_said, 300) if gh_said else ''}", 0, offline=True)
    message = _body_message(out) or HTTP_STATUS.sub("", gh_said).strip() or "no reason given"
    hint = HINTS.get(status, "Try again in a moment.")
    return GitHubError(f"GitHub said: {message} (HTTP {status}). {hint}", status)


def _flatten(pages: Any) -> Any:
    """`--paginate --slurp` gives a list of pages; a list endpoint's pages are lists."""
    if not isinstance(pages, list):
        return pages
    out: list = []
    for page in pages:
        out.extend(page) if isinstance(page, list) else out.append(page)
    return out


def api(method: str, path: str, body: dict | None = None, *, paginate: bool = False,
        timeout: float | None = None) -> Any:
    """`gh api -X METHOD PATH`: the parsed JSON answer (None when there is none). The body goes
    to gh on stdin. With `paginate` every page is read (GET only) and one list comes back.
    A failure is a `GitHubError` carrying GitHub's `.status` and its message."""
    method = method.upper()
    if paginate and method != "GET":
        raise ValueError("Only a GET can be paginated.")
    args = ["api", "--hostname", HOST, "-X", method]
    if paginate:
        args += ["--paginate", "--slurp"]
        if "per_page=" not in path:
            # With -X GET, gh adds this to the query itself. An '&' in the
            # endpoint can become a command separator in a Windows batch wrapper.
            args += ["--raw-field", f"per_page={PER_PAGE}"]
    data = None
    if body is not None:
        args += ["-H", "Content-Type: application/json", "--input", "-"]
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
    r = run(*args, path, input=data, timeout=timeout or (PAGED_TIMEOUT if paginate else TIMEOUT))
    if r.returncode != 0:
        raise _failure(r)
    text = _decode(r.stdout).strip()
    if not text:
        return None
    try:
        parsed = json.loads(text)
    except ValueError:
        raise GitHubError(f"GitHub answered with something this app cannot read: {_tail(text, 200)}") from None
    return _flatten(parsed) if paginate else parsed


# ---------------------------------------------------------------------------
# The person
# ---------------------------------------------------------------------------

def _stored_user() -> str | None:
    try:
        r = run("config", "get", "user", "--host", HOST, timeout=10)
    except GitHubError:
        return None
    login = _decode(r.stdout).strip() if r.returncode == 0 else ""
    return login or None


def account() -> dict:
    """{installed, signed_in, login, name, id, email, why}. `id` (GitHub's number) and `email` (the public
    one, often None) come with the answer to `user`, so they are None offline and signed out. Never raises,
    and never reads a token."""
    res = {"installed": False, "signed_in": False, "login": None, "name": None, "id": None, "email": None,
           "why": None}
    try:
        if not gh_path():
            res["why"] = ("GitHub's sign-in program (gh) was not found. Reinstall Scriptorium, or install it "
                          "from https://cli.github.com.")
            return res
        res["installed"] = True
        try:
            user = api("GET", "user")
        except GitHubError as e:
            if e.signed_out:
                res["why"] = "You are not signed in to GitHub."
            elif e.offline:
                known = _stored_user()   # signed in, only offline
                res.update(signed_in=bool(known), login=known,
                           why="GitHub could not be reached. Check the internet connection.")
            else:
                res["why"] = str(e)
            return res
        if not isinstance(user, dict) or not user.get("login"):
            res["why"] = "GitHub did not say who is signed in."
            return res
        uid = user.get("id")
        res.update(signed_in=True, login=user["login"], name=user.get("name") or None,
                   id=uid if isinstance(uid, int) and not isinstance(uid, bool) else None,
                   email=user.get("email") or None)
    except Exception as e:  # noqa: BLE001  (never raises)
        res.update(signed_in=False, why=f"The GitHub account could not be read: {e}")
    return res


# ---------------------------------------------------------------------------
# The paper's repository
# ---------------------------------------------------------------------------

def parse_remote(url: str | None) -> str | None:
    """"owner/name" from a GitHub URL (https, `git@github.com:o/n.git`, `ssh://...`); else None."""
    m = REMOTE.match((url or "").strip())
    return f"{m['owner']}/{m['name']}" if m else None


def slug(repo: Path) -> str | None:
    """"owner/name" of the GitHub repository the paper's versions are pushed to, or None. The
    remote is the one `versions.push` uses; its URL is read as written in the configuration
    (`git remote get-url` would show a `url.X.insteadOf` rewrite instead)."""
    from . import versions as V   # versions uses this module for credentials: imported late
    repo = Path(repo)
    try:
        remotes = V._remotes(repo)
        name = V._remote_name(repo, V._branch(repo), remotes)
        if not name:
            return None
        push = H.git(repo, "config", "--get", f"remote.{name}.pushurl", check=False).splitlines()
        url = push[0] if push else H.git(repo, "config", "--get", f"remote.{name}.url", check=False)
    except SystemExit:
        return None
    return parse_remote(url)


def _need_slug(repo: Path) -> str:
    s = slug(repo)
    if not s:
        raise GitHubError("This paper is not on GitHub yet. Open it from GitHub (File ▸ Open from GitHub), or "
                          "give it a GitHub repository as its remote, then try again.")
    return s


def repo_facts(repo: Path) -> dict:
    """{slug, url, private, visibility, has_issues, can_push, default_branch} of the paper's repository."""
    s = _need_slug(repo)
    data = api("GET", f"repos/{s}")
    if not isinstance(data, dict):
        raise GitHubError(f"GitHub did not describe {s}. Try again in a moment.")
    private = bool(data.get("private"))
    perms = data.get("permissions") or {}
    return {"slug": data.get("full_name") or s, "url": data.get("html_url") or f"https://github.com/{s}",
            "private": private, "visibility": data.get("visibility") or ("private" if private else "public"),
            "has_issues": bool(data.get("has_issues")),
            "can_push": bool(perms.get("push") or perms.get("admin") or perms.get("maintain")),
            "default_branch": data.get("default_branch") or "main"}


def assignable(repo: Path) -> list[dict]:
    """The people an issue in the paper's repository can be assigned to: [{login, name}].
    GitHub gives the login only; `name` is None unless it says more."""
    s = _need_slug(repo)
    people = api("GET", f"repos/{s}/assignees", paginate=True) or []
    return [{"login": p["login"], "name": p.get("name") or None} for p in people
            if isinstance(p, dict) and p.get("login")]


def repos(limit: int = 200) -> list[dict]:
    """The repositories the person can open, most recently updated first:
    [{slug, private, description, updated}]."""
    out: list[dict] = []
    page = 1
    while len(out) < limit:
        got = api("GET", f"user/repos?per_page={PER_PAGE}&page={page}&sort=updated&direction=desc"
                         "&affiliation=owner,collaborator,organization_member")
        if not isinstance(got, list) or not got:
            break
        for r in got:
            if isinstance(r, dict) and r.get("full_name"):
                out.append({"slug": r["full_name"], "private": bool(r.get("private")),
                            "description": r.get("description") or None,
                            "updated": r.get("pushed_at") or r.get("updated_at") or None})
        if len(got) < PER_PAGE:
            break
        page += 1
    return out[:limit]


# ---------------------------------------------------------------------------
# git, with gh as its credential helper
# ---------------------------------------------------------------------------

def _quote(path: str) -> str:
    """`path` as one word for the shell git runs a `!` helper in (forward slashes, also on Windows)."""
    if os.name == "nt":
        path = path.replace("\\", "/")
    return "'" + path.replace("'", "'\\''") + "'"


def _signed_in_here() -> bool:
    """Whether gh holds a sign-in for github.com, read from its own files: no network. Wrongly saying
    yes would hide the person's own credential helper from git for nothing."""
    return bool(os.environ.get("GH_TOKEN") or os.environ.get("GITHUB_TOKEN") or _stored_user())


def git_credential_args() -> list[str]:
    """`-c` options that make `gh` answer git's request for a github.com password, for ONE git
    command (nothing is written to any configuration): [] when gh is missing or nobody is signed in."""
    path = gh_path()
    if not path or not _signed_in_here():
        return []
    key = f"credential.https://{HOST}.helper"
    return ["-c", f"{key}=", "-c", f"{key}=!{_quote(path)} auth git-credential"]


# ---------------------------------------------------------------------------
# Signing in
# ---------------------------------------------------------------------------

def logout() -> dict:
    """Sign this account out of github.com in `gh`: the one the app shows (`account()["login"]`), by
    `gh auth logout --hostname github.com --user LOGIN`, once. Other accounts gh holds stay: a person may
    use them in Terminal. If gh then makes another stored account the active one, `account()` reports that
    one (signed in as someone else) and `git_credential_args()` follows it. It is gh's own sign-in, so this
    account is signed out in Terminal too. Nobody being signed in is not a failure. gh revokes the token on
    GitHub first and keeps the sign-in when that fails, so being offline fails here, with a sentence.
    Returns `account()`."""
    user = _stored_user()
    r = run("auth", "logout", "--hostname", HOST, *(["--user", user] if user else []), timeout=60)
    if r.returncode != 0:
        said = _scrub(_decode(r.stderr)).strip()
        if not re.search(r"not logged in|no accounts|not signed in", said, re.I):
            net = bool(re.search(r"revoke|dial tcp|lookup|timeout|connect", said, re.I))
            raise GitHubError("You could not be signed out of GitHub"
                              f"{' (it could not be reached to cancel the sign-in)' if net else ''}: "
                              f"{_tail(' '.join(said.split()), 300) or 'gh gave no reason'}. "
                              + ("Check the internet connection, then try again." if net else "Try again."),
                              offline=net)
    return account()


def _pump(stream, sink: list, lock: threading.Lock) -> None:
    for raw in iter(stream.readline, b""):
        with lock:
            sink.append(raw.decode("utf-8", errors="replace").rstrip("\r\n"))


def login(report: Callable[[dict], None], cancel: threading.Event | None = None) -> dict:
    """Sign in with GitHub's device flow: `report({"code", "url"})` once the one-time code is known
    (the person types it at that address), then wait for them to finish (ten minutes at most) and
    return `account()`. gh opens no browser and asks no question: with stdin closed and prompts
    off it is not interactive, so it neither waits for Enter nor sets up git's credentials. gh 2.106
    copies the code to the clipboard unless told not to: the person's clipboard is theirs, so it is told."""
    path = _need_gh()
    cancel = cancel or threading.Event()
    junk = tempfile.mkstemp(prefix="scriptorium-gitconfig-")   # global git config, should gh ever write it
    os.close(junk[0])
    nobrowser = "cmd /c exit" if os.name == "nt" else "true"
    env = _env({"GIT_CONFIG_GLOBAL": junk[1], "GH_BROWSER": nobrowser, "BROWSER": nobrowser})
    try:
        proc = subprocess.Popen([path, "auth", "login", "--hostname", HOST, "--git-protocol", "https", "--web",
                                 "--clipboard=false"],
                                env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                **_group())
    except OSError as e:
        os.unlink(junk[1])
        raise GitHubError(f"GitHub's sign-in program (gh) could not be started: {e}") from None
    lines: list[str] = []
    lock = threading.Lock()
    for stream in (proc.stdout, proc.stderr):
        threading.Thread(target=_pump, args=(stream, lines, lock), daemon=True).start()
    start = time.monotonic()
    code = url = None
    code_end = 0
    seen_code_at = 0.0
    reported = False
    try:
        while True:
            if cancel.is_set():
                _stop(proc)
                raise GitHubError("Sign-in was cancelled. Choose Sign in to GitHub to start again.")
            with lock:
                text = "\n".join(lines)
            if code is None and (m := CODE_LINE.search(text)):
                code, code_end, seen_code_at = m.group(1), m.end(), time.monotonic()
            if code and not reported:
                m = URL_IN_TEXT.search(text, code_end)
                if m or time.monotonic() - seen_code_at > 1:
                    url = m.group(0).rstrip(".,") if m else DEVICE_URL
                    report({"code": code, "url": url})
                    reported = True
            if proc.poll() is not None:
                break
            if time.monotonic() - start > LOGIN_TIMEOUT:
                _stop(proc)
                raise GitHubError("GitHub did not get the code within 10 minutes, so sign-in stopped. "
                                  "Choose Sign in to GitHub to start again.")
            time.sleep(0.05)
        time.sleep(0.1)   # the readers may still hold the last lines
        with lock:
            text = "\n".join(lines)
        if not reported and (m := CODE_LINE.search(text)):   # gh ended at once: the code was still unread
            found = URL_IN_TEXT.search(text, m.end())
            report({"code": m.group(1), "url": found.group(0).rstrip(".,") if found else DEVICE_URL})
            reported = True
        if proc.returncode != 0:
            raise GitHubError("Signing in to GitHub did not finish. "
                              f"GitHub said:\n{_tail(_scrub(text)) or f'exit status {proc.returncode}'}")
        if not reported:
            raise GitHubError("Signing in to GitHub finished without giving a code to type. Try again.")
        return account()
    finally:
        _stop(proc)
        with contextlib.suppress(OSError):
            os.unlink(junk[1])


# ---------------------------------------------------------------------------
# Copying a repository
# ---------------------------------------------------------------------------

def _clone_failure(err: str) -> str:
    low = err.lower()
    if "not found" in low or "does not exist" in low or "does not appear to be a git repository" in low:
        return ("GitHub has no repository by that name, or you are not allowed to open it. Check the name, "
                "and that you are signed in to the right GitHub account.")
    if "authentication failed" in low or "could not read username" in low or "terminal prompts disabled" in low:
        return "GitHub did not accept your sign-in. Sign in to GitHub again, then try again."
    if "could not resolve host" in low or "unable to access" in low or "timed out" in low:
        return "GitHub could not be reached. Check the internet connection, then try again."
    return f"The repository could not be copied. Git said:\n{_tail(_scrub(err)) or 'nothing'}"


def clone(slug: str, dest: Path, report: Callable[[str], None] | None = None) -> Path:
    """Copy the GitHub repository `owner/name` to the new folder `dest` over https (an existing
    folder must be empty). Git's progress lines go to `report`. The credential helper is given
    for this one command with `git -c`: it is not written into the copy's configuration."""
    if not SLUG.match(slug or ""):
        raise GitHubError(f"{slug!r} is not a GitHub repository name. It looks like owner/name.")
    dest = Path(dest)
    if dest.exists() and (not dest.is_dir() or any(dest.iterdir())):
        raise GitHubError(f"{dest} already exists and is not empty. Choose a new folder to copy the paper into.")
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0", "GCM_INTERACTIVE": "never", "LC_ALL": "C"}
    args = ["git", *git_credential_args(), "-c", "credential.interactive=never",
            "clone", "--progress", "--", f"https://{HOST}/{slug}.git", str(dest)]
    try:
        proc = subprocess.Popen(args, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                stderr=subprocess.PIPE, **_group())
    except OSError as e:
        raise GitHubError(f"Git could not be started: {e}") from None
    timer = threading.Timer(CLONE_TIMEOUT, _stop, (proc,))
    timer.daemon = True
    timer.start()
    seen: list[str] = []
    buf = b""
    try:
        while chunk := os.read(proc.stderr.fileno(), 4096):
            buf += chunk
            *done, buf = re.split(rb"[\r\n]", buf)
            for raw in done:
                line = raw.decode("utf-8", errors="replace").strip()
                if line:
                    seen.append(line)
                    if report:
                        report(_scrub(line))
        if buf.strip():
            seen.append(buf.decode("utf-8", errors="replace").strip())
        proc.wait()
    finally:
        timer.cancel()
        _stop(proc)
    if proc.returncode != 0:
        raise GitHubError(_clone_failure("\n".join(seen)))
    return dest


# ---------------------------------------------------------------------------
# Command line
# ---------------------------------------------------------------------------

def _emit(obj: Any) -> None:
    print(json.dumps(obj, ensure_ascii=False), flush=True)


def main(argv: list[str] | None = None, prog: str = "scriptorium github") -> int:
    ap = argparse.ArgumentParser(prog=prog, description="Sign in to GitHub, list and copy repositories.")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("status", help="who is signed in to GitHub")
    p.add_argument("--json", action="store_true", help="the account as one JSON object")
    p = sub.add_parser("login", help="sign in with a one-time code")
    p.add_argument("--json", action="store_true",
                   help="one JSON object per line: first {code, url}, last the account")
    p = sub.add_parser("logout", help="sign this account out of GitHub (gh's own sign-in, so in Terminal too)")
    p.add_argument("--json", action="store_true", help="the account afterwards as one JSON object")
    p = sub.add_parser("repos", help="the repositories you can open")
    p.add_argument("--limit", type=int, default=200)
    p.add_argument("--json", action="store_true")
    p = sub.add_parser("clone", help="copy a repository to a new folder")
    p.add_argument("slug", metavar="SLUG", help="owner/name")
    p.add_argument("dest", metavar="DEST", help="a folder that does not exist yet (or is empty)")
    p.add_argument("--json", action="store_true", help='finish with {"path": ...} on stdout')
    args = ap.parse_args(argv)

    if args.cmd == "status":
        acct = account()
        if args.json:
            _emit(acct)
        elif acct["signed_in"]:
            print(f"Signed in to GitHub as @{acct['login']}" + (f" ({acct['name']})" if acct["name"] else "") + ".")
        else:
            print(acct["why"] or "You are not signed in to GitHub.")
        return 0

    if args.cmd == "login":
        cancel = threading.Event()
        if threading.current_thread() is threading.main_thread():
            # The app stops a sign-in by ending this command: stop gh with it, which has a process group of its own.
            for name in ("SIGTERM", "SIGINT", "SIGBREAK"):
                if hasattr(signal, name):
                    signal.signal(getattr(signal, name), lambda *_: cancel.set())

        def shown(info: dict) -> None:
            if args.json:
                _emit(info)
            else:
                print(f"Open {info['url']} and type this code: {info['code']}", flush=True)

        acct = login(shown, cancel)
        if args.json:
            _emit(acct)
        elif acct["signed_in"]:
            print(f"Signed in to GitHub as @{acct['login']}.")
        else:
            print(acct["why"] or "Signing in did not finish.")
        return 0 if acct["signed_in"] else 1

    if args.cmd == "logout":
        was = account().get("login")
        acct = logout()
        if args.json:
            _emit(acct)
        elif acct["signed_in"] and acct["login"] != was:
            print(f"Signed out of GitHub" + (f" as @{was}" if was else "") + f". You are now signed in as @{acct['login']}.")
        elif acct["signed_in"]:
            print(f"Still signed in to GitHub as @{acct['login']}.")
        else:
            print("Signed out of GitHub." + ("" if not acct["why"] or acct["why"] == "You are not signed in to GitHub."
                                             else f" {acct['why']}"))
        return 1 if acct["signed_in"] and acct["login"] == was else 0
    if args.cmd == "repos":
        found = repos(args.limit)
        if args.json:
            _emit(found)
        else:
            for r in found:
                print(f"{r['slug']}{'  (private)' if r['private'] else ''}")
        return 0

    def progress(line: str) -> None:
        print(line, file=sys.stderr, flush=True)

    path = clone(args.slug, Path(args.dest), progress)
    if args.json:
        _emit({"path": str(path)})
    else:
        print(f"Copied {args.slug} to {path}.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

"""The GitHub layer (src/scriptorium/github.py), tested against the stand-in for `gh` in
tests/fakegh.py: GitHub itself, and the real `gh`, are never reached.

Every test starts with SCRIPTORIUM_GH pointing at the stand-in, no token in the environment, and
a git configuration of its own that must still be empty at the end."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
import time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

import fakegh
from fakegh import FakeGitHub
from scriptorium import github

posix = pytest.mark.skipif(os.name == "nt", reason="needs a POSIX shell")
SLUG = "jsmith/paper"


@pytest.fixture(autouse=True)
def gh(tmp_path, monkeypatch) -> FakeGitHub:
    """The stand-in, signed in as John Smith, with the person's real gh, token and git configuration out of reach."""
    for name in ("GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("GH_CONFIG_DIR", str(tmp_path / "real-gh-config"))
    (tmp_path / "gitconfig").write_text("", encoding="utf-8")
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(tmp_path / "gitconfig"))
    monkeypatch.setenv("GIT_CONFIG_NOSYSTEM", "1")
    for k, v in (("GIT_AUTHOR_NAME", "John Smith"), ("GIT_AUTHOR_EMAIL", "jsmith@example.org"),
                 ("GIT_COMMITTER_NAME", "John Smith"), ("GIT_COMMITTER_EMAIL", "jsmith@example.org")):
        monkeypatch.setenv(k, v)
    fake = FakeGitHub(tmp_path / "fake gh")      # a space in the name, on purpose
    fake.activate(monkeypatch)
    fake.add_repo(SLUG, assignees=["jsmith", {"login": "jdoe", "name": "Jane Doe"}], labels=["scriptorium"])
    yield fake
    assert (tmp_path / "gitconfig").read_text(encoding="utf-8") == "", "a test changed the global git configuration"


def git(repo: Path, *args: str) -> str:
    return subprocess.run(["git", *args], cwd=repo, check=True, capture_output=True, text=True).stdout.strip()


def paper_with(tmp_path: Path, *remotes: tuple[str, str], name: str = "paper") -> Path:
    repo = tmp_path / name
    repo.mkdir()
    git(repo, "init", "-q", "-b", "main")
    for rname, url in remotes:
        git(repo, "remote", "add", rname, url)
    return repo


# ---------------------------------------------------------------------------
# slug
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("url, want", [
    ("https://github.com/jsmith/paper", "jsmith/paper"),
    ("https://github.com/jsmith/paper.git", "jsmith/paper"),
    ("https://github.com/jsmith/paper/", "jsmith/paper"),
    ("https://github.com/jsmith/paper.git/", "jsmith/paper"),
    ("https://jsmith@github.com/jsmith/paper.git", "jsmith/paper"),
    ("https://jsmith:secret@github.com/jsmith/paper.git", "jsmith/paper"),
    ("https://GitHub.com/jsmith/my.paper-2.git", "jsmith/my.paper-2"),
    ("git@github.com:jsmith/paper.git", "jsmith/paper"),
    ("git@github.com:jsmith/paper", "jsmith/paper"),
    ("ssh://git@github.com/jsmith/paper.git", "jsmith/paper"),
    ("ssh://git@github.com:22/jsmith/paper.git", "jsmith/paper"),
    ("git@gitlab.com:jsmith/paper.git", None),
    ("https://gitlab.com/jsmith/paper.git", None),
    ("https://github.example.org/jsmith/paper.git", None),
    ("https://github.com.evil.org/jsmith/paper.git", None),
    ("https://notgithub.com/jsmith/paper.git", None),
    ("https://github.com/jsmith", None),
    ("https://github.com/jsmith/paper/issues", None),
    ("/some/folder/paper.git", None),
    ("", None),
])
def test_slug_reads_the_remote(tmp_path, url, want):
    repo = paper_with(tmp_path, ("origin", url)) if url else paper_with(tmp_path)
    assert github.slug(repo) == want


def test_slug_without_a_remote_or_a_repository(tmp_path):
    assert github.slug(paper_with(tmp_path)) is None
    plain = tmp_path / "plain"
    plain.mkdir()
    assert github.slug(plain) is None


def test_slug_follows_the_remote_the_push_goes_to(tmp_path):
    two = paper_with(tmp_path, ("origin", "https://github.com/jsmith/paper.git"),
                     ("backup", "https://github.com/jsmith/other.git"))
    assert github.slug(two) == "jsmith/paper"
    git(two, "config", "branch.main.remote", "backup")
    assert github.slug(two) == "jsmith/other"
    odd = paper_with(tmp_path, ("a", "https://github.com/jsmith/a.git"), ("b", "https://github.com/jsmith/b.git"),
                     name="odd")
    assert github.slug(odd) is None          # versions.push cannot tell where to push either
    only = paper_with(tmp_path, ("lab", "git@github.com:jsmith/lab.git"), name="only")
    assert github.slug(only) == "jsmith/lab"


def test_slug_reads_the_push_url_and_ignores_a_redirect(tmp_path):
    repo = paper_with(tmp_path, ("origin", "https://gitlab.com/jsmith/paper.git"))
    git(repo, "config", "remote.origin.pushurl", "git@github.com:jsmith/paper.git")
    assert github.slug(repo) == "jsmith/paper"
    redirected = paper_with(tmp_path, name="redirected")
    bare = fakegh.make_bare(tmp_path / "paper.git")
    assert fakegh.github_remote(redirected, "jsmith/paper", bare) == "https://github.com/jsmith/paper.git"
    assert git(redirected, "remote", "get-url", "origin") == bare.resolve().as_posix()   # what git reads
    assert github.slug(redirected) == "jsmith/paper"                                       # what we read


# ---------------------------------------------------------------------------
# gh and run
# ---------------------------------------------------------------------------

def test_gh_path_prefers_the_variable_then_the_path(gh, monkeypatch, tmp_path):
    assert github.gh_path() == str(gh.launcher)
    monkeypatch.setenv("SCRIPTORIUM_GH", str(tmp_path / "not-there"))
    monkeypatch.setattr(github.shutil, "which", lambda name: "/somewhere/gh")
    assert github.gh_path() == "/somewhere/gh"
    monkeypatch.setenv("SCRIPTORIUM_GH", str(tmp_path))            # a folder is not a program
    assert github.gh_path() == "/somewhere/gh"
    monkeypatch.delenv("SCRIPTORIUM_GH")
    monkeypatch.setattr(github.shutil, "which", lambda name: None)
    assert github.gh_path() is None


def test_run_without_gh_says_what_to_do(monkeypatch):
    monkeypatch.setattr(github, "gh_path", lambda: None)
    with pytest.raises(github.GitHubError, match="Reinstall Scriptorium"):
        github.run("auth", "status")


@posix
def test_run_environment_and_stdin(tmp_path, monkeypatch):
    probe = tmp_path / "probe"
    probe.write_text("#!/bin/sh\necho \"$GH_PROMPT_DISABLED $GH_NO_UPDATE_NOTIFIER $NO_COLOR $CLICOLOR\"\n"
                     "echo \"args: $*\"\ncat\necho \"pgid=$(ps -o pgid= -p $$ | tr -d ' ') pid=$$\"\n", encoding="utf-8")
    probe.chmod(0o755)
    monkeypatch.setenv("SCRIPTORIUM_GH", str(probe))
    r = github.run("one", "two")                     # stdin is closed: cat ends at once
    lines = r.stdout.decode().splitlines()
    assert lines[0] == "1 1 1 0" and lines[1] == "args: one two"
    pgid, pid = (part.split("=")[1] for part in lines[-1].split())
    assert pgid == pid                              # a process group of its own
    assert github.run("x", input=b"from stdin\n").stdout.decode().splitlines()[2] == "from stdin"


def test_run_time_limit_stops_gh(gh):
    gh.control(delay=10)
    started = time.monotonic()
    with pytest.raises(github.GitHubError, match="did not answer within 0.5 seconds") as e:
        github.run("api", "user", timeout=0.5)
    assert time.monotonic() - started < 6 and e.value.offline


# ---------------------------------------------------------------------------
# api
# ---------------------------------------------------------------------------

def test_api_get_and_the_exact_command(gh):
    user = github.api("GET", "user")
    assert user["login"] == "jsmith" and user["name"] == "John Smith"
    (call,) = gh.calls()
    assert call["argv"] == ["api", "--hostname", "github.com", "-X", "GET", "user"]
    assert call["request"]["body"] is None and call["request"]["paginate"] is False


def test_api_sends_the_body_on_stdin(gh):
    made = github.api("POST", f"repos/{SLUG}/issues", {"title": "Wörds — “quoted”", "body": "line 1\nline 2",
                                                      "assignees": ["jdoe"], "labels": ["scriptorium"]})
    assert made["number"] == 1 and made["state"] == "open"
    (req,) = gh.requests("POST")
    assert req["body"]["title"] == "Wörds — “quoted”" and req["body"]["body"] == "line 1\nline 2"
    argv = gh.calls()[0]["argv"]
    assert "--input" in argv and "-" in argv and not any("Wörds" in a for a in argv)
    assert [a["login"] for a in made["assignees"]] == ["jdoe"]
    changed = github.api("PATCH", f"repos/{SLUG}/issues/1", {"state": "closed", "state_reason": "not_planned"})
    assert changed["state"] == "closed" and changed["state_reason"] == "not_planned"


def test_api_pagination_flattens_pages(gh):
    for i in range(70):
        gh.add_issue(SLUG, title=f"Comment {i}")
    gh.control(page_size=25)
    issues = github.api("GET", f"repos/{SLUG}/issues?state=all", paginate=True)
    assert len(issues) == 70 and len({i["number"] for i in issues}) == 70 and isinstance(issues[0], dict)
    req = gh.requests("GET", f"repos/{SLUG}/issues")[0]
    assert req["paginate"] and req["slurp"] and req["query"] == {"state": "all", "per_page": "100"}
    assert not any("&" in arg for arg in gh.calls()[0]["argv"])
    # what gh prints is a list of pages, which is what the flattening is for
    raw = subprocess.run([str(gh.launcher), "api", "--paginate", "--slurp", f"repos/{SLUG}/issues?state=all"],
                         capture_output=True, text=True, env={**os.environ, **gh.env()}).stdout
    pages = json.loads(raw)
    assert [len(p) for p in pages] == [25, 25, 20]


def test_api_pagination_of_nothing_and_of_one_object(gh):
    assert github.api("GET", f"repos/{SLUG}/issues?state=all", paginate=True) == []
    assert github.api("GET", f"repos/{SLUG}", paginate=True)[0]["full_name"] == SLUG     # one page, one object
    with pytest.raises(ValueError):
        github.api("POST", f"repos/{SLUG}/issues", {}, paginate=True)


def test_api_http_error_carries_status_and_message(gh):
    with pytest.raises(github.GitHubError) as e:
        github.api("GET", "repos/jsmith/nothing")
    assert e.value.status == 404 and "Not Found" in str(e.value) and not e.value.offline and not e.value.signed_out
    with pytest.raises(github.GitHubError) as e:         # under --slurp the body arrives wrapped in a list
        github.api("GET", "repos/jsmith/nothing/issues", paginate=True)
    assert e.value.status == 404 and "Not Found" in str(e.value)
    with pytest.raises(github.GitHubError) as e:
        github.api("POST", f"repos/{SLUG}/labels", {"name": "scriptorium"})
    assert e.value.status == 422 and "Validation Failed" in str(e.value) and "already_exists" in str(e.value)
    with pytest.raises(github.GitHubError) as e:
        github.api("POST", f"repos/{SLUG}/issues", {"title": "x", "labels": ["missing"]})
    assert e.value.status == 422 and "Label" in str(e.value)
    gh.control(fail="forbidden")
    with pytest.raises(github.GitHubError) as e:
        github.api("GET", "user")
    assert e.value.status == 403 and "Resource not accessible" in str(e.value)


def test_api_signed_out_and_offline_are_told_apart(gh):
    gh.control(fail="signed-out")
    with pytest.raises(github.GitHubError) as e:
        github.api("GET", "user")
    assert e.value.signed_out and not e.value.offline and "Sign in to GitHub" in str(e.value)
    gh.control(fail="offline")
    with pytest.raises(github.GitHubError) as e:
        github.api("GET", "user")
    assert e.value.offline and not e.value.signed_out and e.value.status == 0 and "could not be reached" in str(e.value)


def test_api_failure_after_some_calls(gh):
    gh.control(fail="offline", fail_after=2)
    github.api("GET", "user")
    github.api("GET", "user")
    with pytest.raises(github.GitHubError):
        github.api("GET", "user")


def test_api_timeout(gh):
    gh.control(delay=10)
    with pytest.raises(github.GitHubError, match="did not answer"):
        github.api("GET", "user", timeout=0.5)


def test_api_answer_that_is_not_json(monkeypatch):
    junk = subprocess.CompletedProcess(["gh", "api"], 0, stdout=b"<html>no</html>\n", stderr=b"")
    monkeypatch.setattr(github, "run", Mock(return_value=junk))
    with pytest.raises(github.GitHubError, match="cannot read"):
        github.api("GET", "user")


# ---------------------------------------------------------------------------
# account
# ---------------------------------------------------------------------------

def test_account_signed_in(gh):
    assert github.account() == {"installed": True, "signed_in": True, "login": "jsmith", "name": "John Smith",
                                "id": 1001, "email": None, "why": None}


def test_account_signed_out(gh):
    gh.state = {**gh.state, "signed_in": False}
    a = github.account()
    assert a["installed"] and not a["signed_in"] and a["login"] is None and "not signed in" in a["why"]


def test_account_without_gh(monkeypatch):
    monkeypatch.setattr(github, "gh_path", lambda: None)
    a = github.account()
    assert a["installed"] is False and a["signed_in"] is False and "was not found" in a["why"]


def test_account_offline_still_knows_who_is_signed_in(gh):
    gh.control(fail="offline")
    a = github.account()
    assert a["signed_in"] and a["login"] == "jsmith" and "could not be reached" in a["why"]
    gh.state = {**gh.state, "signed_in": False}
    assert github.account()["signed_in"] is False


def test_account_never_raises(monkeypatch):
    def boom(*a, **k):
        raise RuntimeError("boom")
    monkeypatch.setattr(github, "api", boom)
    a = github.account()
    assert a["signed_in"] is False and "boom" in a["why"]


def test_account_failure_that_is_neither(gh):
    gh.control(fail="forbidden")
    a = github.account()
    assert not a["signed_in"] and "403" in a["why"]


# ---------------------------------------------------------------------------
# The repository
# ---------------------------------------------------------------------------

def test_repo_facts(gh, tmp_path):
    repo = paper_with(tmp_path, ("origin", f"https://github.com/{SLUG}.git"))
    assert github.repo_facts(repo) == {"slug": SLUG, "url": f"https://github.com/{SLUG}", "private": True,
                                       "visibility": "private", "has_issues": True, "can_push": True,
                                       "default_branch": "main"}
    gh.add_repo("jdoe/public", private=False, has_issues=False, can_push=False, default_branch="trunk")
    other = paper_with(tmp_path, ("origin", "git@github.com:jdoe/public.git"), name="other")
    facts = github.repo_facts(other)
    assert facts["visibility"] == "public" and not facts["private"] and not facts["has_issues"]
    assert not facts["can_push"] and facts["default_branch"] == "trunk"


def test_repo_facts_for_a_paper_not_on_github(gh, tmp_path):
    with pytest.raises(github.GitHubError, match="This paper is not on GitHub yet"):
        github.repo_facts(paper_with(tmp_path))
    with pytest.raises(github.GitHubError, match="not on GitHub yet"):
        github.repo_facts(paper_with(tmp_path, ("origin", "https://gitlab.com/a/b.git"), name="gl"))
    assert gh.calls() == []                                  # no call was made to find out
    gone = paper_with(tmp_path, ("origin", "https://github.com/jsmith/gone.git"), name="gone")
    with pytest.raises(github.GitHubError) as e:
        github.repo_facts(gone)
    assert e.value.status == 404


def test_assignable(gh, tmp_path):
    repo = paper_with(tmp_path, ("origin", f"https://github.com/{SLUG}.git"))
    assert github.assignable(repo) == [{"login": "jsmith", "name": None}, {"login": "jdoe", "name": "Jane Doe"}]
    assert gh.requests("GET", f"repos/{SLUG}/assignees")[0]["paginate"]
    with pytest.raises(github.GitHubError, match="not on GitHub yet"):
        github.assignable(paper_with(tmp_path, name="bare"))


def test_repos(gh):
    gh.add_repo("jdoe/zeta", private=False, description="Jane's notes", updated="2026-11-30T00:00:00Z")
    gh.add_repo("mgarcia/alpha", updated="2026-12-05T00:00:00Z")
    got = github.repos()
    assert [r["slug"] for r in got] == ["mgarcia/alpha", "jdoe/zeta", SLUG]
    assert got[1] == {"slug": "jdoe/zeta", "private": False, "description": "Jane's notes",
                      "updated": "2026-11-30T00:00:00Z"}
    assert got[0]["description"] is None


def test_repos_reads_pages_up_to_the_limit(gh):
    for i in range(260):
        gh.add_repo(f"mgarcia/r{i:03d}", updated=f"2026-01-01T00:{i // 60:02d}:{i % 60:02d}Z")
    assert len(github.repos()) == 200                    # the default limit
    assert len(gh.requests("GET", "user/repos")) == 2    # two pages of 100, not all three
    assert len(github.repos(limit=30)) == 30
    assert len(github.repos(limit=1000)) == 261


# ---------------------------------------------------------------------------
# git, with gh as the credential helper
# ---------------------------------------------------------------------------

def test_git_credential_args_shape(gh):
    args = github.git_credential_args()
    assert args[0] == "-c" and args[2] == "-c" and len(args) == 4
    assert args[1] == "credential.https://github.com.helper="
    assert args[3].startswith("credential.https://github.com.helper=!'") and args[3].endswith("' auth git-credential")
    assert str(gh.launcher).replace("\\", "/") in args[3]


def test_git_credential_args_when_not_signed_in_or_missing(gh, monkeypatch):
    gh.state = {**gh.state, "signed_in": False}
    assert github.git_credential_args() == []
    gh.state = {**gh.state, "signed_in": True}
    assert github.git_credential_args() != []
    monkeypatch.setattr(github, "gh_path", lambda: None)
    assert github.git_credential_args() == []


def test_git_credential_args_needs_no_network(gh):
    gh.control(fail="offline")                 # offline, gh is still signed in: git must be told to ask gh
    assert github.git_credential_args() != []


@posix
def test_git_credential_fill_with_a_space_in_the_path(gh, tmp_path):
    assert " " in str(gh.launcher)
    args = github.git_credential_args()
    ask = "protocol=https\nhost=github.com\n\n"
    r = subprocess.run(["git", *args, "credential", "fill"], input=ask, capture_output=True, text=True,
                       env={**os.environ, "GIT_TERMINAL_PROMPT": "0"}, cwd=tmp_path)
    assert r.returncode == 0, r.stderr
    got = dict(line.split("=", 1) for line in r.stdout.splitlines() if "=" in line)
    assert got["username"] == "jsmith" and got["password"] == fakegh.TOKEN
    # another host is not answered, and the person's own helpers were cleared only for github.com
    other = subprocess.run(["git", *args, "credential", "fill"], input="protocol=https\nhost=example.org\n\n",
                           capture_output=True, text=True, env={**os.environ, "GIT_TERMINAL_PROMPT": "0"},
                           cwd=tmp_path)
    assert other.returncode != 0 and fakegh.TOKEN not in other.stdout
    assert (tmp_path / "gitconfig").read_text(encoding="utf-8") == ""        # nothing was written to a configuration


@posix
def test_git_credential_quotes_an_apostrophe(tmp_path, monkeypatch):
    quirky = FakeGitHub(tmp_path / "it's here")
    quirky.activate(monkeypatch)
    r = subprocess.run(["git", *github.git_credential_args(), "credential", "fill"],
                       input="protocol=https\nhost=github.com\n\n", capture_output=True, text=True, cwd=tmp_path,
                       env={**os.environ, "GIT_TERMINAL_PROMPT": "0"})
    assert r.returncode == 0 and f"password={fakegh.TOKEN}" in r.stdout


# ---------------------------------------------------------------------------
# login
# ---------------------------------------------------------------------------

def test_login_reports_the_code_then_returns_the_account(gh):
    gh.state = {**gh.state, "signed_in": False}
    shown = []
    acct = github.login(shown.append)
    assert shown == [{"code": "ABCD-1234", "url": "https://github.com/login/device"}]
    assert acct["signed_in"] and acct["login"] == "jsmith"
    login_calls = [c for c in gh.calls() if c["argv"][:2] == ["auth", "login"]]
    assert [c["argv"] for c in login_calls] == [["auth", "login", "--hostname", "github.com", "--git-protocol",
                                                 "https", "--web", "--clipboard=false"]]


@pytest.mark.parametrize("control", [{}, {"gh_version": "2.106.1"}, {"login_wording": "clipboard"}])
def test_login_reads_the_code_of_either_gh_version_and_leaves_the_clipboard(gh, control):
    """gh 2.92 says "First copy your one-time code: X"; 2.106 copies it to the clipboard by default
    and says "One-time code (X) copied to clipboard" instead."""
    gh.state = {**gh.state, "signed_in": False}
    gh.control(**control)
    shown = []
    assert github.login(shown.append)["signed_in"]
    assert shown == [{"code": "ABCD-1234", "url": "https://github.com/login/device"}]
    assert "--clipboard=false" in [c for c in gh.calls() if c["argv"][:2] == ["auth", "login"]][0]["argv"]
    assert not (gh.folder / "clipboard.txt").exists()


def test_the_stand_in_copies_to_the_clipboard_like_gh_2_106_when_not_told_not_to(gh):
    gh.control(gh_version="2.106.1")
    r = subprocess.run([str(gh.launcher), "auth", "login", "--web"], capture_output=True, text=True)
    assert "One-time code (ABCD-1234) copied to clipboard" in r.stderr and (gh.folder / "clipboard.txt").exists()


@pytest.mark.parametrize("line, code", [("! First copy your one-time code: 6C31-9369", "6C31-9369"),
                                         ("! One-time code (0410-1104) copied to clipboard", "0410-1104"),
                                         ("! one-time code: ab12-CD34", "ab12-CD34")])
def test_code_line_wordings(line, code):
    assert github.CODE_LINE.search(line).group(1) == code


def test_login_waits_for_the_person_and_reports_first(gh):
    gh.state = {**gh.state, "signed_in": False}
    gh.control(login_delay=1.5)
    signed_in_when_shown = []
    acct = github.login(lambda info: signed_in_when_shown.append(gh.state["signed_in"]))
    assert signed_in_when_shown == [False]               # the code was shown before the person had signed in
    assert acct["signed_in"]


def test_login_cancel(gh):
    gh.state = {**gh.state, "signed_in": False}
    gh.control(login_delay=30)
    cancel = threading.Event()
    started = time.monotonic()
    with pytest.raises(github.GitHubError, match="cancelled"):
        github.login(lambda info: threading.Timer(0.2, cancel.set).start(), cancel)
    assert time.monotonic() - started < 8
    assert gh.state["signed_in"] is False


def test_login_gives_up_after_the_time_allowed(gh, monkeypatch):
    gh.state = {**gh.state, "signed_in": False}
    gh.control(login_delay=30)
    monkeypatch.setattr(github, "LOGIN_TIMEOUT", 4)
    shown = []
    with pytest.raises(github.GitHubError, match="within 10 minutes"):
        github.login(shown.append)
    assert len(shown) == 1


def test_login_that_fails(gh):
    gh.control(fail="offline")
    with pytest.raises(github.GitHubError, match="did not finish"):
        github.login(lambda info: None)


def test_login_does_not_touch_git_configuration_or_use_a_token(gh, tmp_path):
    gh.state = {**gh.state, "signed_in": False}
    github.login(lambda info: None)
    assert (tmp_path / "gitconfig").read_text(encoding="utf-8") == ""
    assert not any("gho_" in a or "token" in a.lower() for c in gh.calls() for a in c["argv"])


@posix
def test_login_command_is_stopped_with_its_gh(gh, tmp_path):
    """The app cancels a sign-in by ending `scriptorium github login`; gh has a process group of its own."""
    gh.state = {**gh.state, "signed_in": False}
    gh.control(login_delay=60)
    proc = subprocess.Popen([sys.executable, "-m", "scriptorium", "github", "login", "--json"], text=True,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        first = json.loads(proc.stdout.readline())
        assert first == {"code": "ABCD-1234", "url": "https://github.com/login/device"}
        proc.terminate()
        assert proc.wait(timeout=15) != 0
        assert "cancelled" in proc.stderr.read()
    finally:
        if proc.poll() is None:
            proc.kill()
    time.sleep(0.5)
    ps = subprocess.run(["ps", "-axo", "command"], capture_output=True, text=True).stdout
    assert not [ln for ln in ps.splitlines() if "fakegh.py auth login" in ln and "pytest" not in ln]


# ---------------------------------------------------------------------------
# clone
# ---------------------------------------------------------------------------

@pytest.fixture
def remote(tmp_path, monkeypatch) -> Path:
    bare = fakegh.make_bare(tmp_path / "remote.git", {"manuscript.qmd": "---\ntitle: T\n---\n\nHello.\n",
                                                      "sections/_intro.qmd": "# Introduction\n"})
    fakegh.redirect(monkeypatch, SLUG, bare)
    return bare


def test_clone_from_a_bare_repository(gh, remote, tmp_path):
    lines: list[str] = []
    dest = tmp_path / "papers" / "paper"
    assert github.clone(SLUG, dest, lines.append) == dest
    assert (dest / "manuscript.qmd").read_text(encoding="utf-8").endswith("Hello.\n")
    assert (dest / "sections" / "_intro.qmd").is_file()
    assert any("Cloning into" in ln for ln in lines)
    # the copy knows GitHub's address, and no helper, gh path or password was written into it
    assert git(dest, "config", "--get", "remote.origin.url") == f"https://github.com/{SLUG}.git"
    config = (dest / ".git" / "config").read_text(encoding="utf-8")
    assert "credential" not in config and "gh" not in config.replace("github", "")
    assert github.slug(dest) == SLUG
    assert (tmp_path / "gitconfig").read_text(encoding="utf-8") == ""


def test_clone_passes_the_credential_helper_to_this_one_command(gh, remote, tmp_path, monkeypatch):
    seen = []
    real = subprocess.Popen
    monkeypatch.setattr(github.subprocess, "Popen", lambda args, **kw: (seen.append(list(args)), real(args, **kw))[1])
    github.clone(SLUG, tmp_path / "paper")
    argv = next(a for a in seen if "clone" in a)
    assert argv[0] == "git" and argv.index("clone") > argv.index("-c")           # `git -c ... clone`, not `clone -c`
    assert any(a.startswith("credential.https://github.com.helper=!") for a in argv[:argv.index("clone")])
    assert argv[-1] == str(tmp_path / "paper") and f"https://github.com/{SLUG}.git" in argv


def test_clone_runs_git_in_the_english_locale_whatever_the_system_speaks(gh, remote, tmp_path, monkeypatch):
    """The failure of a clone is told apart by git's English words (`_clone_failure`)."""
    for k, v in (("LC_ALL", "de_DE.UTF-8"), ("LANG", "de_DE.UTF-8"), ("LANGUAGE", "de")):
        monkeypatch.setenv(k, v)
    seen = []
    real = subprocess.Popen
    monkeypatch.setattr(github.subprocess, "Popen", lambda args, **kw: (seen.append((list(args), kw.get("env"))), real(args, **kw))[1])
    github.clone(SLUG, tmp_path / "paper")
    git_calls = [(a, env) for a, env in seen if a[0] == "git" and "clone" in a]
    assert git_calls and all(env["LC_ALL"] == "C" for _, env in git_calls)


def test_clone_into_an_empty_folder_and_refusals(gh, remote, tmp_path):
    empty = tmp_path / "empty"
    empty.mkdir()
    github.clone(SLUG, empty)
    assert (empty / ".git").is_dir()
    with pytest.raises(github.GitHubError, match="is not empty"):
        github.clone(SLUG, empty)
    busy = tmp_path / "busy"
    busy.mkdir()
    (busy / "notes.txt").write_text("mine", encoding="utf-8")
    with pytest.raises(github.GitHubError, match="Choose a new folder"):
        github.clone(SLUG, busy)
    assert (busy / "notes.txt").read_text(encoding="utf-8") == "mine" and not (busy / ".git").exists()
    file = tmp_path / "afile"
    file.write_text("x", encoding="utf-8")
    with pytest.raises(github.GitHubError, match="is not empty"):
        github.clone(SLUG, file)


@pytest.mark.parametrize("bad", ["", "paper", "a/b/c", "../x/y", "-u/x", "a b/c", "o/n;rm", "https://github.com/o/n"])
def test_clone_refuses_a_name_that_is_not_owner_slash_name(bad, tmp_path):
    with pytest.raises(github.GitHubError, match="is not a GitHub repository name"):
        github.clone(bad, tmp_path / "x")
    assert not (tmp_path / "x").exists()


def test_clone_of_a_repository_that_is_not_there(gh, tmp_path, monkeypatch):
    fakegh.redirect(monkeypatch, "jsmith/nothing", tmp_path / "missing.git")
    with pytest.raises(github.GitHubError, match="no repository by that name"):
        github.clone("jsmith/nothing", tmp_path / "x")
    assert not (tmp_path / "x").exists() or not any((tmp_path / "x").iterdir())


# ---------------------------------------------------------------------------
# The command line
# ---------------------------------------------------------------------------

def scriptorium(*args: str, cwd: Path | None = None) -> subprocess.CompletedProcess:
    return subprocess.run([sys.executable, "-m", "scriptorium", *args], capture_output=True, text=True, cwd=cwd,
                          timeout=60)


def test_account_carries_the_numeric_id_and_the_public_email(gh):
    acct = github.account()
    assert (acct["id"], acct["email"]) == (1001, None) and "token" not in json.dumps(acct).lower()
    gh.state = {**gh.state, "email": "jsmith@example.org", "id": 2002}
    acct = github.account()
    assert (acct["id"], acct["email"]) == (2002, "jsmith@example.org")
    gh.control(fail="offline")
    off = github.account()
    assert (off["id"], off["email"]) == (None, None)
    gh.control(fail="signed-out")
    out = github.account()
    assert (out["id"], out["email"], out["signed_in"]) == (None, None, False)


def test_cli_status(gh):
    r = scriptorium("github", "status", "--json")
    assert r.returncode == 0 and json.loads(r.stdout) == {"installed": True, "signed_in": True, "login": "jsmith",
                                                          "name": "John Smith", "id": 1001, "email": None,
                                                          "why": None}
    assert "@jsmith" in scriptorium("github", "status").stdout
    gh.state = {**gh.state, "signed_in": False}
    out = json.loads(scriptorium("github", "status", "--json").stdout)
    assert out["signed_in"] is False and out["why"]
    assert "not signed in" in scriptorium("github", "status").stdout


def test_cli_login_prints_one_object_per_line(gh):
    gh.state = {**gh.state, "signed_in": False}
    r = scriptorium("github", "login", "--json")
    first, last = (json.loads(x) for x in r.stdout.splitlines())
    assert r.returncode == 0 and first == {"code": "ABCD-1234", "url": "https://github.com/login/device"}
    assert last["signed_in"] and last["login"] == "jsmith"
    gh.state = {**gh.state, "signed_in": False}
    text = scriptorium("github", "login").stdout
    assert "ABCD-1234" in text and "https://github.com/login/device" in text and "@jsmith" in text


def test_logout_with_one_account_leaves_nobody_signed_in(gh):
    assert github.git_credential_args() != []
    acct = github.logout()
    assert acct["signed_in"] is False and acct["login"] is None and "not signed in" in acct["why"]
    assert github.git_credential_args() == []
    assert github.account()["signed_in"] is False
    outs = [c["argv"] for c in gh.calls() if c["argv"][:2] == ["auth", "logout"]]
    assert outs == [["auth", "logout", "--hostname", "github.com", "--user", "jsmith"]]
    assert github.logout()["signed_in"] is False                   # nobody signed in: not a failure
    assert [c["argv"] for c in gh.calls() if c["argv"][:2] == ["auth", "logout"]][1:] == \
        [["auth", "logout", "--hostname", "github.com"]]


def test_logout_with_two_accounts_signs_out_only_the_one_shown(gh):
    gh.state = {**gh.state, "others": ["jdoe"]}
    acct = github.logout()
    assert (acct["signed_in"], acct["login"]) == (True, "jdoe")      # gh made the other one active; the app shows it
    assert gh.state["others"] == [] and github.git_credential_args() != []
    assert len([c for c in gh.calls() if c["argv"][:2] == ["auth", "logout"]]) == 1
    assert github.logout()["signed_in"] is False                      # now that one, and nobody is left


def test_logout_offline_fails_with_a_sentence_and_keeps_the_sign_in(gh):
    gh.control(fail="offline")
    with pytest.raises(SystemExit) as e:
        github.logout()
    assert "could not be signed out" in str(e.value) and "internet connection" in str(e.value)
    assert getattr(e.value, "offline", False)
    gh.control(fail=None)
    assert gh.state["signed_in"] is True and github.account()["signed_in"] is True


def test_logout_any_other_failure_says_what_gh_said(gh):
    gh.control(fail_logout="could not remove the credential from the keychain")
    with pytest.raises(SystemExit) as e:
        github.logout()
    assert "keychain" in str(e.value) and "Try again" in str(e.value) and not getattr(e.value, "offline", False)
    assert gh.state["signed_in"] is True


def test_cli_logout(gh):
    r = scriptorium("github", "logout")
    assert r.returncode == 0 and r.stdout.strip() == "Signed out of GitHub."
    assert gh.state["signed_in"] is False
    again = json.loads(scriptorium("github", "logout", "--json").stdout)
    assert again["signed_in"] is False and again["why"]
    gh.state = {**gh.state, "signed_in": True, "others": ["jdoe"]}
    other = scriptorium("github", "logout")
    assert other.returncode == 0 and "signed in as @jdoe" in other.stdout and "as @jsmith" in other.stdout
    gh.control(fail="offline")
    bad = scriptorium("github", "logout")
    assert bad.returncode != 0 and "could not be signed out" in bad.stderr


def test_cli_repos(gh):
    r = scriptorium("github", "repos", "--json")
    assert json.loads(r.stdout) == [{"slug": SLUG, "private": True, "description": None, "updated": "2026-12-01T10:00:00Z"}]
    assert SLUG in scriptorium("github", "repos").stdout
    assert scriptorium("github", "repos", "--limit", "0", "--json").stdout.strip() == "[]"


def test_cli_clone(gh, remote, tmp_path):
    r = scriptorium("github", "clone", SLUG, str(tmp_path / "cli-paper"), "--json")
    assert r.returncode == 0 and json.loads(r.stdout) == {"path": str(tmp_path / "cli-paper")}
    assert "Cloning into" in r.stderr and "Cloning into" not in r.stdout
    assert (tmp_path / "cli-paper" / "manuscript.qmd").is_file()


def test_cli_errors_are_sentences_and_a_failure_status(gh, tmp_path):
    r = scriptorium("github", "clone", "nonsense", str(tmp_path / "x"))
    assert r.returncode != 0 and "is not a GitHub repository name" in r.stderr and "Traceback" not in r.stderr
    gh.control(fail="offline")
    r = scriptorium("github", "repos", "--json")
    assert r.returncode != 0 and "could not be reached" in r.stderr and r.stdout == ""


def test_cli_is_listed_in_the_usage():
    assert "github login" in scriptorium("--help").stdout


# ---------------------------------------------------------------------------
# No secret on a command line
# ---------------------------------------------------------------------------

def test_no_call_puts_a_token_in_argv(gh, remote, tmp_path):
    gh.state = {**gh.state, "signed_in": False}
    github.login(lambda info: None)
    github.account()
    paper = paper_with(tmp_path, ("origin", f"https://github.com/{SLUG}.git"), name="mine")
    github.repo_facts(paper)
    github.assignable(paper)
    github.repos()
    github.api("POST", f"repos/{SLUG}/issues", {"title": "t", "body": "gho_ONLY_IN_A_BODY"})
    github.clone(SLUG, tmp_path / "copy")
    if os.name != "nt":
        subprocess.run(["git", *github.git_credential_args(), "credential", "fill"],
                       input="protocol=https\nhost=github.com\n\n", capture_output=True, text=True, cwd=tmp_path)
    log = (gh.folder / "calls.jsonl").read_text(encoding="utf-8")
    assert fakegh.TOKEN not in log and "password" not in log
    for call in gh.calls():
        for arg in call["argv"]:
            assert "gho_" not in arg and "ghp_" not in arg and "token" not in arg.lower(), call
    # a body is data on stdin, so it is logged as the request's body and never as an argument
    assert any(r["body"] and "gho_ONLY_IN_A_BODY" in r["body"]["body"] for r in gh.requests("POST"))


# ---------------------------------------------------------------------------
# Windows branches, run on any platform (as tests/test_windows.py does)
# ---------------------------------------------------------------------------

def test_windows_helper_path_is_quoted_with_forward_slashes(monkeypatch):
    monkeypatch.setattr(github, "os", SimpleNamespace(name="nt"))
    assert github._quote(r"C:\Program Files\GitHub CLI\gh.exe") == "'C:/Program Files/GitHub CLI/gh.exe'"
    assert github._quote("/it's/gh") == "'/it'\\''s/gh'"


def test_windows_gh_gets_a_process_group_and_is_stopped_by_taskkill(monkeypatch):
    monkeypatch.setattr(github, "os", SimpleNamespace(name="nt"))
    monkeypatch.setattr(github.subprocess, "CREATE_NEW_PROCESS_GROUP", 512, raising=False)
    assert github._group() == {"creationflags": 512}
    proc = Mock(pid=1234)
    proc.poll.side_effect = [None, 1, 1]
    run = Mock()
    monkeypatch.setattr(github.subprocess, "run", run)
    github._stop(proc)
    run.assert_called_once_with(["taskkill", "/PID", "1234", "/T", "/F"], capture_output=True)


def test_windows_batch_launcher_gets_every_argument_quoted(monkeypatch):
    assert github._command("/bin/gh", ("api", "a?b=1&c=2")) == ["/bin/gh", "api", "a?b=1&c=2"]
    monkeypatch.setattr(github, "os", SimpleNamespace(name="nt"))
    assert github._command(r"C:\x y\gh.exe", ("api", "a?b=1&c=2")) == [r"C:\x y\gh.exe", "api", "a?b=1&c=2"]
    assert github._command(r"C:\x y\gh.CMD", ("api", "a?b=1&c=2")) == r'"C:\x y\gh.CMD" "api" "a?b=1&c=2"'

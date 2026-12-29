# Collaboration contract

The contract for the coauthor work on branch `aakankschit/Continuous-Editing`: coauthors use
their own copy of Scriptorium to comment on a paper, submit comments as GitHub issues assigned
to people, edit the text, and exchange versions through GitHub. Every worker builds from this
file. Where the code and this file disagree about an existing name, the code wins: report it.

## 0. Rules for every worker

- Edit only the files your task names. If another file must change, stop and report the exact
  change needed; do not make it.
- No `git commit`, `git push`, `git stash`, branch or worktree changes. No new dependencies.
- **GitHub is never touched for real.** Tests and manual checks use the stand-in (section 8).
  Never run the real `gh` with `auth login`, `auth logout`, `auth refresh`, `auth setup-git`,
  `issue`, `repo create`, or `api` with a method other than GET. If you must see how the real
  `gh auth login` prints its prompts, set `GH_CONFIG_DIR` to a new folder in your scratch
  directory first and kill the process before signing in.
- Never write to global git config, `~/.config/gh`, `~/.config/scriptorium`, or anything under
  `~/Desktop`. Papers used in tests are scratch copies of `tests/fixture-paper`.
- Made-up people only (John Smith `jsmith`, Jane Doe `jdoe`, Maria Garcia `mgarcia`).
- Long commands run in the foreground with a timeout; never end a turn waiting on a background
  job. Playwright: one spec file per command, `SCRIPTORIUM_NO_FOCUS=1` (the e2e helpers set it).
- Never let uv download a Python (`UV_PYTHON_DOWNLOADS=never`).
- Delete your temp folders when done. No screenshots, PDFs or other test output in the repo.
- User-facing words follow the app's voice: plain sentences, "version" not "commit",
  "get the latest" not "pull", "coauthor" not "collaborator". Errors say what to do next.
- Finish with a report: files changed, the commands you ran with their pass/fail counts, what
  you could not verify, and anything in this contract you had to deviate from and why.

## 1. Decisions (settled with the author, 2026-12-06)

- Coauthors comment, suggest replacement text, edit, and push.
- GitHub sign-in goes through GitHub's own `gh`, bundled in the installer.
- Record, by field. **The issue holds**: comment text, author, the quoted sentence and where it
  was, assignees, open or closed, replies. **The ledger holds**: the response, the detailed
  status, kind, group, links, flags, what changed in the paper, `resolved_in`. Responses are
  posted to the issue; the issue's open/closed wins over the ledger's status.
- Trunk only: everyone works on the paper's one branch. No pull requests, no branches per person.
- Merges, never rebases: nothing rewrites versions that exist.
- Out of scope: simultaneous live editing; GitLab or other hosts; Google Docs changes; any
  change to how assistants sign in.

## 2. `gh`

- `app/toolchain.json` pins `gh` per platform (official `cli/cli` release archive, sha256).
  Staged at `gh/bin/gh` (macOS) and `gh/bin/gh.exe` (Windows). Its licence goes in the notices.
- `app/src/main/toolchain.ts`: tool key `ghPath`, label `GitHub CLI`, command `gh`; settings key
  `ghPath`. The resolved path is exported to the backend as `SCRIPTORIUM_GH`; unset when missing.
  **`gh` is not added to the PATH given to subprocesses** (an assistant's shell must not find it
  through the app).
- Backend lookup, in order: `$SCRIPTORIUM_GH` if it names an executable, else `gh` on PATH.
- `gh` keeps its own sign-in (system keychain, `~/.config/gh`): a person already signed in to
  `gh` is signed in to Scriptorium.

## 3. Backend modules

All errors a person can act on are raised as `GitHubError(SystemExit)` (github, issues) or
`history.HistoryError` (sync), with a full-sentence message, as `versions.py` does.

### 3.1 `src/scriptorium/github.py` (new)

```python
def gh_path() -> str | None
def run(*args: str, input: bytes | None = None, timeout: float = 30) -> subprocess.CompletedProcess
    # env adds GH_PROMPT_DISABLED=1, GH_NO_UPDATE_NOTIFIER=1, NO_COLOR=1, CLICOLOR=0; stdin closed
    # unless `input`; own process group; raises GitHubError when gh is missing or timed out
def api(method: str, path: str, body: dict | None = None, *, paginate: bool = False) -> Any
    # `gh api -X METHOD path` with the JSON body on stdin (`--input -`); paginate => `--paginate
    # --slurp`, flattened to one list. HTTP errors -> GitHubError carrying `.status` (int) and
    # GitHub's message. Never puts a token on a command line.
def account() -> dict        # {installed, signed_in, login, name, why}; never raises
def slug(repo: Path) -> str | None
    # "owner/name" from the push remote (the one versions.py pushes to), https or ssh form,
    # github.com only; None otherwise
def repo_facts(repo: Path) -> dict
    # {slug, url, private, visibility, has_issues, can_push, default_branch}; GitHubError if the
    # paper has no GitHub remote ("This paper is not on GitHub yet ...")
def assignable(repo: Path) -> list[dict]      # [{login, name}], GET /repos/{slug}/assignees
def repos(limit: int = 200) -> list[dict]     # [{slug, private, description, updated}] the person can open
def git_credential_args() -> list[str]
    # ["-c", "credential.https://github.com.helper=", "-c",
    #  "credential.https://github.com.helper=!<quoted gh> auth git-credential"] when gh is found
    # and signed in, else []. Passed on every network git command; nothing is written to config.
def login(report: Callable[[dict], None], cancel: threading.Event | None = None) -> dict
    # device sign-in through `gh auth login --hostname github.com --git-protocol https --web`
    # (scopes: gh's defaults, which include `repo`). Calls report({"code": "XXXX-XXXX",
    # "url": "https://github.com/login/device"}) once the code is known, then waits (10 minutes
    # at most) and returns account(). Does not open a browser itself.
def clone(slug: str, dest: Path, report: Callable[[str], None] | None = None) -> Path
    # `git clone` over https with git_credential_args(); dest must not exist or be empty
```

CLI (`scriptorium github ...`, registered in `cli.py`), each with `--json`:
`status`, `login` (prints one JSON object per line: first `{"code","url"}`, last the account),
`repos`, `clone SLUG DEST` (progress lines on stderr, final `{"path"}` on stdout).

- `logout() -> dict`: signs out ONLY the github.com account the app shows (the active login `account()` returns): one `gh auth logout --hostname github.com --user LOGIN`. Other accounts stored in `gh` are left alone; if `gh` then makes one of them active, the returned `account()` is that one, signed in. Returns `account()`. Command line: `scriptorium github logout [--json]`. The sign-in is `gh`'s own, so a `gh` used in Terminal is signed out too: the app's confirm says so. App: preload `githubLogout(): Promise<GitHubAccount>`, a **Sign out** button in the GitHub dialog.

- Added after the windows were built: `account()` also carries `id: int | null` and `email: str | null` (the public email, often null) when signed in and reachable; every entry of `sync.status`'s incoming versions carries `author: str` (the version's author name); and a `sync.*` result or failure that is not success carries `kind`, one of `offline`, `signed-out`, `no-remote`, `no-access`, `identity`, `unfinished`, `other`, beside its sentence. TS: `GitHubAccount.id`, `GitHubAccount.email`, an optional `author` on the incoming version type.

### 3.2 `src/scriptorium/issues.py` (new)

Files, under the paper's work folder (`cfg["work_dir"]`, git-ignored) unless said otherwise:

| File | Holds |
|---|---|
| `<work>/issues/drafts.json` | `{"schema": 1, "drafts": [Draft]}` |
| `ledger.issues_cache_file(reviews_dir)` (outside the paper, pin 18) | `{"schema": 1, "slug", "synced", "issues": {"<number>": Issue}}` |
| `<work>/issues/local.json` | `{"<number>": {"current": {...}, "pending": "held" | "retry" | null, "pending_why": str | null, "reopen": true (optional)}}`: this computer's own notes. `reopen` is set when a person gives a status that does not close to an issue that is closed, so that posting reopens it (pin 20), and is cleared when the status agrees or the post succeeds |
| `<reviews_dir>/issues/<number>.json` | **tracked**: the ledger-held fields of one issue |

`<work>/issues` is found from the reviews folder alone, by `ledger.issues_store(reviews_dir)`:
`config.find_repo(reviews_dir) / config.work_dir_name(repo) / "issues"`. Every reader and
writer of the three local files goes through it.

```
Draft  = {key, file, line, end_line, quote, context, comment, suggestion, assignees, created, sha}
         key: 12 hex chars, made once; suggestion: {"old", "new"} | null; assignees: [login];
         sha: HEAD when the file is unchanged since HEAD, else null
Issue  = {number, title, state: "open"|"closed", state_reason, author, author_name, association,
          created, updated, closed_at, assignees: [login], labels: [str], url, body, meta, replies}
         meta: the parsed data block (below); replies: [{id, author, text, date}];
         association: GitHub's `author_association` (OWNER, MEMBER, COLLABORATOR, CONTRIBUTOR, NONE, ...)
Tracked = {"schema": 1, "number", "status", "response", "posted": {"comment_id", "sha1"} | null,
           "kind", "group", "links", "flags", "proposal", "changes", "resolved_in", "updated"}
```

**Tracked files change only when a person acts on that comment** (sets a status, writes a
response, applies a change, links, flags). Refreshing from GitHub never creates or changes
one, on any computer. A tracked file whose fields are all at their defaults (`status` open,
empty response, nothing else set) does not exist.

**`pending` is this computer's own, never shared** (`local.json`):
- `"held"`: a status change the person chose not to post. Never sent automatically; the card
  offers **Post to GitHub**.
- `"retry"`: a post the person authorised that failed (offline, signed out). `sync` retries it.
- A response written or edited on a comment whose status does not change sets neither.

**Issue body.** Exactly this, parts in brackets optional:

````
> {quote, every line prefixed with "> "}

{comment}

[**Suggested change**

```diff
- {old, one "- " line per line}
+ {new, one "+ " line per line}
```
]
`{file}`, line {line}[ · [as it read when this was written]({permalink})]

<!-- scriptorium:comment
{JSON}
-->
````

- JSON keys: `v` (1), `key`, `file`, `line`, `end_line`, `quote`, `context`, `comment`, `sha`,
  `suggestion`.
  One line, `ensure_ascii=False`, with `<`, `>` and `&` written as the JSON escapes
  `\u003c`, `\u003e` and `\u0026`, so the block never holds those characters raw.
- The permalink is `https://github.com/{slug}/blob/{sha}/{file}#L{line}` when `end_line` equals
  `line`, else `...#L{line}-L{end_line}`; present only when `sha` is set and a remote branch
  contains it.
- Title: `{section}: {first words of the comment}`, at most 80 characters, where section is the
  file's first heading, else its name without `_` and `.qmd`.
- Label `scriptorium` (colour `5319e7`, description "A comment made in Scriptorium"), created if
  missing. If the label cannot be made or applied, the issue is created without it.
- An issue is one of ours when its body holds a data block that parses **and** the block's
  `file` is one of the paper's source files (`project.source_files`); never judged by label.
  When a body holds several data blocks, the last one counts.
- **Issue text is untrusted**: on a public repository anyone can file an issue with a valid
  block. An issue whose `association` is not OWNER, MEMBER or COLLABORATOR is `trusted: false`:
  the app shows it marked as from someone who is not a coauthor, and Apply and
  "Fix with ..." are off for it. Nothing in an issue body is ever run or used as a path
  beyond the source-file check above.

```python
def render_body(draft: dict, slug: str, *, link: bool) -> str
def parse_body(body: str) -> dict | None      # the last data block's dict (v == 1), or None; never raises
def title_of(draft: dict, repo: Path) -> str
def drafts(repo: Path) -> list[dict]
def save_draft(repo: Path, draft: dict) -> dict          # makes `key`, `created`, `sha` when absent
def delete_draft(repo: Path, key: str) -> None
def preview(repo: Path, keys: list[str]) -> dict
    # {confirmation, author, slug, url, private, visibility, has_issues, count, people: [{login, name, count}],
    #  unassignable: [login], unlinked: int (drafts whose permalink will be left out),
    #  problems: [str]}   problems non-empty => submit refuses
def submit(repo: Path, keys: list[str], *, lock=None, confirmation: str | None = None) -> dict
    # one issue per draft, in order. Before creating, lists the repo's issues and skips any
    # draft whose `key` is already in an issue (a retry never duplicates). Stops at the first
    # failure. A created draft leaves drafts.json and enters the cache at once.
    # -> {created: [{key, number, url, assignees, dropped: [login]}],
    #     failed: {key, why} | null, remaining: [key]}
def sync(repo: Path, reviews_dir: Path) -> dict
    # reads every issue (state=all, pull requests left out) and every issue comment, rebuilds
    # the cache, then settles disagreements (below) and retries pending pushes.
    # -> {synced, total, new: [number], changed: [number], pushed: [number], why: str | None}
    # Never raises for "offline" / "signed out": why says it, and the cache is left as it was.
def reply(repo: Path, cid: str, text: str) -> dict            # posts an issue comment
def assign(repo: Path, cid: str, logins: list[str]) -> dict   # replaces the assignees
def push_status(repo: Path, reviews_dir: Path, cid: str, *, post: bool) -> dict
    # called after a person changed the STATUS of ISSUE.<number> so that it disagrees with the
    # issue's open/closed. post=False: sets pending "held", sends nothing. post=True: a status
    # in ledger.CLOSED posts the response (if non-empty and not the one already posted:
    # `posted.sha1`; an earlier posted comment is edited, not repeated) and closes the issue
    # (state_reason `not_planned` for declined and duplicate, else `completed`); any other
    # status reopens a closed issue. Success clears pending; failure sets pending "retry".
```

**Settling disagreements** (the issue's open/closed wins) happens when the round is read, in
`ledger.load()`, never by writing a tracked file. For an issue with no `pending`:

| Issue | Tracked status | Status shown |
|---|---|---|
| closed, `completed` | not in CLOSED | `applied` |
| closed, `not_planned` | not in CLOSED | `declined` |
| closed, `duplicate` | not in CLOSED | `duplicate` |
| open | in CLOSED | `open` |

With `pending` set, the tracked status is shown as it is.

### 3.2a Details pinned after the first wave

1. `parse_body`: the last `<!-- scriptorium:comment ... -->` block counts; if that one is
   broken or its `v` is not the integer 1, the result is None (an earlier block is never used).
   CRLF line endings are accepted.
2. The composed comment's `comment` is the block's `comment`; `quote` is the block's `quote`;
   the anchor's `text` is the block's `context` (the source line or lines as they read).
   `issue.edited` is true when the body's visible part no longer matches what `render_body`
   gives for the block (someone edited the issue on GitHub); the card then says
   "Edited on GitHub" with the link. The block stays what the app shows and applies.
3. `title_of`: the heading's text without `{#id}` attributes or markup; the comment's first
   words with a final full stop dropped; cut at a word boundary with "…" so the whole title is
   at most 80 characters.
4. Comments in the loaded issues round are in ascending issue number.
5. The settling table covers every disagreement; when the issue and the tracked status agree
   (closed and in CLOSED, or open and not in CLOSED) the tracked status is shown.
6. `updated` alone does not keep a tracked file: with every other field at its default the
   file is removed.
7. `sync()`: `new` = our issues that were not in the cache before; `changed` = issues that
   were in the cache and whose `updated`, state, assignees, body or replies differ now;
   `pushed` = issues whose pending "retry" was sent.
8. `submit()` raises `GitHubError` (the problems, as sentences) when `preview` has problems;
   nothing is created. `remaining` = the drafts not attempted (the failed one is in `failed`,
   not in `remaining`); the failed and the remaining drafts stay in drafts.json. A draft whose
   `key` is already in an issue is listed in `created` with that issue's number and url
   (`dropped` empty) and leaves drafts.json.
9. `preview().people` lists only assignable logins among the drafts' assignees, with how many
   drafts each gets; the others are in `unassignable`. `unlinked` counts drafts with no `sha`
   or whose `sha` is on no remote branch.
10. `push_status`, `reply` and `assign` return the composed comment and update the cache entry
    themselves (no `sync` needed afterwards). `push_status` does not raise when GitHub cannot
    be reached: it sets pending "retry" and `pending_why` (a sentence) in `local.json`, shown
    as `issue.pending_why`. `reply` and `assign` raise `GitHubError` on failure.
11. `GitHubError` carries `.status`, `.offline` and `.signed_out` (github.py); `sync()` builds
    its `why` from them. `account()` while offline says `signed_in: true` with a `why`.
12. `assignable()` gives `name: None` on real GitHub (it returns logins only): show the
    coauthor's name from `[coauthors]` when a login is linked, else the login.
13. `merge_ledger`: a comment with no `updated` counts as earliest; for the round's own
    fields, one both sides changed takes theirs.
14. `sync.finish` raises `HistoryError` while conflicts remain or when no merge is under way;
    it returns the same shape as a `merged` pull result. `sync.abort` returns
    `{"state": "aborted"}`.
15. The stand-in's manual is the module docstring of `tests/fakegh.py`; where it says more
    than section 8 (for example what `fail_after` counts), the docstring is the reference.

16. **Never twice.** For one issue, at most one post is under way at a time on a computer: a second `push_status` (from `issues.push`, or the retry inside `issues.sync`) that arrives while one is running does not call GitHub and returns the composed comment as it stands. Before creating a response comment when no comment id is recorded, the issue's comments are read: a comment by the signed-in account whose body equals the response is adopted (its id recorded) instead of a new one being made. `posted` in the tracked file survives `merge_ledger` when both sides changed that file (the side that posted wins for `posted`; if both posted, the one with the higher comment id).
17. **Assistants and people who are not coauthors.** The text of an issue with `trusted: false` (its comment, quote, suggestion and replies) is never put into an assistant's prompt or context by the app: such a card has no Ask, Fix or Draft button and is left out of any context the chat attaches by itself. Replies on any issue are never put into a prompt.

18. **The cache is not in the paper.** What GitHub says (`cache.json`: every issue's text and replies, including text from people who are not coauthors) is kept outside the paper's folder, where an assistant working in the paper does not read: `ledger.issues_cache_file(reviews_dir) -> Path`, which is `<config_dir>/papers/<key>/issues-cache.json`, `<config_dir>` being `config.config_dir()` (so `$SCRIPTORIUM_CONFIG_DIR` moves it) and `<key>` a hash of the paper folder's resolved path. This replaces every mention of `<work>/issues/cache.json` in this contract. `drafts.json` and `local.json` stay in `ledger.issues_store(reviews_dir)` (the paper's git-ignored work folder): they hold only this person's own words and notes. A cache left in the work folder by an earlier build is moved on first read and removed from there. A paper folder that is moved or renamed simply reads its issues again. Tests never write the person's real config folder: the shared test setup points `SCRIPTORIUM_CONFIG_DIR` at a scratch folder for every test.

19. **What `ledger.set` does, at module level.** The server's `ledger.set` is `ledger.set_fields(reviews_dir, cid, ...)` followed, for an `ISSUE.` id, by `ledger.note_issue_status(reviews_dir, cid, status, post)` where `status` is the new status or `None` when the call set no status (a response-only edit) and `post` is a bool. That function never calls GitHub and writes only this computer's note. A response-only edit (`status` None) on a comment whose settled status closes and whose response GitHub does not have notes `held`; otherwise a response-only edit leaves the note as it is. This is the rule, and it replaces the sentence in 3.2 that a response edit sets no note.
20. **Settled status when posting.** `push_status` acts on the comment's settled status (the one `ledger.load` composes: an issue closed on GitHub with no status recorded here is settled as applied), never on the raw tracked field alone. So posting a held response on an issue a coauthor closed on GitHub posts the response and leaves the issue closed; it must never reopen an issue because no status was recorded here. An issue is reopened only when a person set a status that does not close.
21. `posted` is `{comment_id: int, sha1: str}` or null, `sha1` being the SHA-1 of the response text as posted (UTF-8, stripped). `merge_ledger` keeps the key `posted` in a merged tracked file, null when neither side posted.

22. **What GitHub drops without saying.** GitHub creates the issue but drops `assignees` and `labels` when the person has no push access, with no error. `submit` compares: each entry of `created` carries `assignees` (those GitHub set), `dropped` (logins asked for that did not take) and `dropped_why` (a clause or null). `assign` returns the comment view plus `dropped` and `dropped_why`. `preview` carries `can_push`, and the Submit dialog says before the click when issues will be created without assignees. The stand-in models the drop.
23. **The flag and assistants.** The app sets `SCRIPTORIUM_ASSISTANT` in the environment of every assistant process it starts. With it set (any value), `--include-untrusted` on `ledger show`, `ledger list` and `history comment` exits non-zero with one sentence. `history comment ISSUE.n` withholds the words of an untrusted issue as the other commands do.

### 3.3 The issues round in `ledger.py`

Issue comments reach every existing feature through the ledger's own entry points, as a round:

- `<reviews_dir>/issues` is a round folder with no `comments.json`. `rounds()` lists it when the
  cache holds at least one of our issues. `load()` composes it; `save()` splits it back.
- Round: `{"prefix": "ISSUE", "initials": "ISSUE", "reviewer": "GitHub issues", "round": None,
  "source": "github", "send_id": None, "received": None}`. `SOURCES` gains `"github"`.
  (Five letters on purpose: initials are one to four letters, so no coauthor's round can be
  called `ISSUE`.)
- Comment ID `ISSUE.<number>` (`ISSUE.42`), `seq` = number, `source_ref` = `"<number>"`. Shown
  as `#42` in the app.
- A composed comment has every key an intake comment has (see `review.py`), from: the cache
  (author, created, comment, quote, context, replies, suggestion with `file`/`line`, anchor
  `{file, line, end_line, text, method: "github"}`), the tracked file (ledger-held fields),
  and `local.json` (`current`). Extra key `issue`: `{number, url, state, state_reason, author,
  assignees, pending, pending_why, trusted, edited}`. `status` is the settled one (table in 3.2).
- `save()` compares each comment with what `load()` composes for it now and writes only the
  comments a caller changed: ledger-held fields to the tracked file, `current` to
  `local.json`; the rest is discarded. A status that only differs from the tracked file
  because of settling is not written. **It never deletes or rewrites a tracked file whose
  issue is not in the cache** (a fresh clone that has not refreshed must not lose other
  people's responses).
- No `comments.md` is generated for this round. Reply tables, diff PDFs, sends and the Google
  Doc reply leave this round out (`reply.states`, `respond`, `sends` skip `source == "github"`).
- Any ID pattern that issue comments can reach must accept `ISSUE.42` (`review.MARGIN_ID` is
  for diff PDFs, which leave this round out, and stays as it is).

### 3.4 `src/scriptorium/sync.py` (new)

```python
def status(repo: Path, *, fetch: bool = False) -> dict
    # versions.remote(repo, fetch=fetch) plus:
    # {state: "idle"|"merging", incoming: [commit info, newest first, at most 30],
    #  incoming_files: [path], overlap: [path]  (incoming, AND here either changed without a
    #  version or present as an untracked file),
    #  identity: {name, email} | None}
def pull(repo: Path, reviews_dir: Path) -> dict
    # 1 fetch (with github.git_credential_args()); nothing incoming -> {"state": "current"}
    # 2 overlap non-empty -> {"state": "needs_version", "files": overlap}; nothing is changed
    #   (also when changes are staged and the merge would not be a fast-forward: git refuses
    #   a true merge over any staged change; files = the staged paths)
    # 3 history.checkpoint(kind="sync", label="Before getting the latest")
    # 4 `git merge --no-edit <upstream>` (git fast-forwards when it can, else a merge version)
    # 5 conflicts: ledger files are merged by merge_ledger and staged; if text conflicts
    #   remain -> {"state": "conflicts", "files": [ConflictFile]}, repo left mid-merge
    # 6 otherwise the merge is completed -> {"state": "merged", "versions": n, "files": [path]}
def conflicts(repo: Path) -> list[dict]
    # ConflictFile = {path, kind: "text"|"binary"|"deleted", base, ours, theirs, merged}
    # base/ours/theirs: the three texts (None when that side has no file or it is binary);
    # merged: the file with conflict markers
def resolve(repo: Path, path: str, *, text: str | None = None, side: str | None = None) -> list[dict]
    # text: the resolved file; side: "ours" | "theirs" for the whole file. Stages it; returns
    # the conflicts that remain. Text still holding conflict markers is refused.
def finish(repo: Path) -> dict        # every conflict resolved -> completes the merge version
def abort(repo: Path) -> dict         # `git merge --abort`; the paper is as before the pull; {"state": "aborted"}
def set_identity(repo: Path, name: str, email: str) -> dict   # this paper's git config only
def merge_ledger(base: dict | None, ours: dict, theirs: dict) -> dict
    # pure. For a round's comments.json: comments matched by id; a comment only one side has
    # is kept. For a comment both sides have, field by field against `base`: a field only one
    # side changed keeps that side's value, whatever the dates (one coauthor's response is
    # never lost to another's status change); a field both changed takes the side whose
    # comment `updated` is later (ties: theirs). With base None, every field that differs
    # counts as changed by both. The round's own fields likewise. Same rule for a tracked
    # issues/<number>.json (one comment). Order: as in `ours`, new ones from `theirs` appended
    # in their order.
```

- After `merge_ledger` settles a round's `comments.json`, its `comments.md` is regenerated
  (`ledger.write_view`) and staged when it is tracked; a `comments.md` conflict is never shown.

- `versions.py`: fetch and push pass `github.git_credential_args()`. The "remote has versions
  this computer does not have" error now says to use **History ▸ Get the Latest**.
- `sends.json` conflicts are not auto-merged: they go to the conflict view as text.
- While a merge is under way, Save a Version stays refused (`_nothing_under_way` already does it).

## 4. Backend calls (`server.py`)

| Call | Params | Returns | Notes |
|---|---|---|---|
| `github.status` | | `{account, repo, repo_why}` | slow, unlocked; `repo` null with `repo_why` when not on GitHub |
| `github.people` | | `{me, assignable, coauthors}` | coauthors: `[{initials, name, email, github}]` |
| `github.link_coauthor` | `initials`, `login` | the coauthor | writes `github = "..."` in `[coauthors.X]` with `config.edit_table` |
| `issues.drafts` | | `[Draft]` | |
| `issues.draft_save` | `draft` | `Draft` | create or update by `key` |
| `issues.draft_delete` | `key` | `{}` | |
| `issues.preview` | `keys` | preview | slow, unlocked |
| `issues.submit` | `keys`, `confirmation` from preview | submit result | slow; takes WORK_LOCK only around its file writes |
| `issues.sync` | | sync result | slow; same locking |
| `issues.reply` | `id`, `text` | the comment view | |
| `issues.assign` | `id`, `logins` | the comment view | |
| `issues.push` | `id` | the comment view | `push_status(post=True)`: posts a held or failed change |
| `ledger.set` (existing) | + `post: bool` | the comment view | for `ISSUE.` ids: `ledger.set` itself never calls GitHub (it runs on the backend's reader thread). When the new status disagrees with the issue's open/closed it saves, then records this computer's note: `pending: "held"` when `post` is false, `pending: "retry"` (with `pending_why: null`) when `post` is true. The app then calls `issues.push` for that id straight away when `post` was true; if the app never gets to it, the next `issues.sync` retries it. When the status agrees, the note is cleared, with one exception: a response that GitHub does not have (the status closes, the response is not empty and differs from the one last posted) is noted `pending: "held"` whatever `post` says, so the card offers **Post to GitHub** for it; a response is never posted by typing alone |
| `sync.status` | `fetch` | sync status | slow, unlocked |
| `sync.pull` | | pull result | slow |
| `sync.conflicts` | | `[ConflictFile]` | |
| `sync.resolve` | `path`, `text` or `side` | `[ConflictFile]` | |
| `sync.finish` / `sync.abort` | | result | |
| `sync.identity` | `name`, `email` | `{name, email}` | |

`comment_view` gains `issue` (null for other rounds). `sends.coauthors` carries `github`.

## 5. App: main process and shared types

Sign-in, the repository list and cloning run without a paper, so the main process runs the
backend's command line for them (as `newPaper.ts` does), in a new `app/src/main/github.ts`:

| Preload API | IPC | Does |
|---|---|---|
| `githubAccount()` | `github:account` | `scriptorium github status --json` |
| `githubLogin()` | `github:login` | runs `github login`; emits `github:code` `{code, url}`, resolves with the account |
| `githubCancelLogin()` | `github:cancel-login` | stops it |
| `onGithubCode(fn)` | `github:code` | |
| `githubRepos()` | `github:repos` | |
| `githubClone(slug, parent)` | `github:clone` | clones into `parent/<name>`; emits `github:clone-log`; resolves with the folder |
| `pickCloneParent(from)` | `github:pick-parent` | folder dialog |
| `openExternal(url)` | `shell:external` | only `https://github.com/...` URLs are opened |

Menu: **File ▸ Open from GitHub…** (`open-from-github`), **Review ▸ Comment on Selection**
(`comment-selection`, `CmdOrCtrl+Alt+M`), **Review ▸ Submit Comments as Issues…**
(`submit-comments`), **Review ▸ Refresh from GitHub** (`sync-issues`), **History ▸ Get the
Latest…** (`get-latest`). e2e helpers: `launch({ github: {...} })` runs the stand-in (section 8).

`app/src/shared/types.ts` (names are fixed; add fields only by reporting them):

```ts
export interface GitHubAccount { installed: boolean; signed_in: boolean; login: string | null; name: string | null; why: string | null }
export interface GitHubRepo { slug: string; url: string; private: boolean; visibility: 'public' | 'private' | 'internal'; has_issues: boolean; can_push: boolean; default_branch: string }
export interface GitHubStatus { account: GitHubAccount; repo: GitHubRepo | null; repo_why: string | null }
export interface GitHubPerson { login: string; name: string | null }
export interface CoauthorLink { initials: string; name: string; email: string | null; github: string | null }
export interface GitHubPeople { me: string | null; assignable: GitHubPerson[]; coauthors: CoauthorLink[] }
export interface GitHubRepoChoice { slug: string; private: boolean; description: string | null; updated: string | null }
export interface CommentDraft { key: string; file: string; line: number; end_line: number; quote: string; context: string; comment: string; suggestion: { old: string; new: string } | null; assignees: string[]; created: string; sha: string | null }
export interface IssueInfo { number: number; url: string; state: 'open' | 'closed'; state_reason: string | null; author: string; assignees: string[]; pending: 'held' | 'retry' | null; pending_why: string | null; trusted: boolean; edited: boolean }
// ReviewComment gains issue (IssueInfo | null), original_section and original_url (string | null).
export interface SubmitPreview { confirmation: string; author: string; slug: string; url: string; private: boolean; visibility: string; has_issues: boolean; count: number; people: { login: string; name: string | null; count: number }[]; unassignable: string[]; unlinked: number; problems: string[] }
export interface SubmitResult { created: { key: string; number: number; url: string; assignees: string[]; dropped: string[] }[]; failed: { key: string; why: string } | null; remaining: string[] }
export interface IssueSync { synced: string | null; total: number; new: number[]; changed: number[]; pushed: number[]; why: string | null }
export interface SyncStatus extends RemoteStatus /* what versions.remote gives today */ { state: 'idle' | 'merging'; incoming: VersionInfo[]; incoming_files: string[]; overlap: string[]; identity: { name: string; email: string } | null }
export interface ConflictFile { path: string; kind: 'text' | 'binary' | 'deleted'; base: string | null; ours: string | null; theirs: string | null; merged: string | null }
export type PullResult = { state: 'current' } | { state: 'needs_version'; files: string[] } | { state: 'conflicts'; files: ConflictFile[] } | { state: 'merged'; versions: number; files: string[] }
```

## 6. App: windows

**Commenting**
- With text selected in the editor, a Comment button shows beside the selection (also the menu
  item and the shortcut). It opens a composer card in the comments margin at that line: the
  comment, an optional **Suggest a change** box prefilled with the selected text, and people
  to assign. Saving makes a draft. Drafts are cards with a Draft badge: edit, delete.
- The margin's head shows `n drafts · Submit as issues…` when there are drafts.
- **Submit dialog**: the drafts with a tick and assignees each, "Assign all to"; the repository
  and whether it is private or public; how many issues; who GitHub will email. On a public
  repository: a warning that the quoted sentences will be public, and the button stays off
  until a box is ticked. `problems` are shown and block. The button says `Create n issues`.
  Nothing is sent before that click. Afterwards: what was created, with links; on a failure,
  which were created, why it stopped, and that the rest are still drafts.
- **Issue cards**: `#42`, author, Open/Closed, assignees (changeable), the replies with a reply
  box, Open on GitHub, a pending mark when a change has not reached GitHub. A card with
  `trusted: false` says it is from someone who is not a coauthor, and has no Apply and no
  "Fix with ..." button. The existing
  response box, status buttons, suggestion Apply and change tracking work as for any comment.
- The first time a status change would post to GitHub in a paper, a confirm names the
  repository and what will be posted, with "Do this from now on for this paper" (kept in the
  app's settings by paper folder and GitHub repository). Declining keeps the change in the ledger, held
  (`ledger.set` with `post: false`), with a **Post to GitHub** button on the card.
- Filters: the rounds list gains **GitHub issues**; a toggle **Assigned to me**.
- Refresh on open, every 30 seconds while visible, on focus after 10 seconds, and on demand.
  Coalesce overlapping requests. Preserve the last good cache on failure.
- Store the lowercased repository name and a digest of the draft key together in the optional
  `target` field of each new tracked issue record and pending note. Keep older records readable.
- Group resolved threads by original section. Keep pending posts in view. Preserve known source paths
  across renames and recover old passages from the reviewed Git version on a fresh clone.
- The desktop must return the preview confirmation on submit. Check the posting account, repository, visibility and
  draft contents again before writing. Retry only for the same repository and issue key.

**GitHub**
- Status bar item: `GitHub: @login`, or `Sign in to GitHub`. Its dialog shows the account, the
  repository facts, the coauthors with their GitHub logins (a picker from `assignable` to link
  each), and sign-in: the one-time code large with Copy, **Open GitHub**, and waiting state.
- **Open from GitHub** window: sign in if needed, a searchable list of repositories, where to
  put it, Clone with its log, then the paper opens.

**Versions between coauthors**
- **Get the Latest…** saves open files first, then shows what is coming (versions, by whom,
  files) and brings them in. `needs_version` offers Save a Version, then continues. The status
  bar shows `↓ n` when a fetch found versions (on open and about once a minute while visible).
- **Conflict view**: the files in conflict; for a text file each conflicting passage shows
  mine and theirs with **Keep mine / Keep theirs / Keep both**, and the result can be edited;
  whole-file choice for binary and deleted files; **Finish** when none remain; **Cancel**
  puts the paper back as it was (`sync.abort`).
- Push Versions: when the remote is ahead, a **Get the Latest** button replaces the Terminal advice.
- Missing git name or email: the dialog offers to set them for this paper from the GitHub account.

## 7. Documentation

`docs/collaboration.md` (for authors and coauthors: install, sign in, open from GitHub,
comment, submit, respond, get the latest, conflicts), a feature line and link in `README.md`,
and updates to `docs/history.md`, `docs/app-reviews.md`, `docs/toolchain-contract.md`,
`docs/development.md`. Short sections, lists and tables; no dense paragraphs.

## 8. The stand-in for GitHub

`tests/fakegh.py`: an executable Python script that behaves as `gh` for the commands
section 3.1 uses, driven by a folder named in `SCRIPTORIUM_FAKE_GH`:

```
state.json     {"login", "name", "signed_in", "repos": {"owner/name": {"private", "has_issues",
                "can_push", "default_branch", "assignees": [{login, name}], "labels": [],
                "issues": [...], "comments": [...], "next": 1}}}
control.json   {"fail": "offline" | "signed-out" | "forbidden" | null, "fail_after": n | null}
calls.jsonl    one line per call: argv and the parsed request (tests assert on this)
```

- `SCRIPTORIUM_GH` points at a launcher for it (a tiny shell script on POSIX, a `.cmd` on
  Windows, written by a helper `fakegh.install(folder) -> path`).
- It implements `auth status`, `auth login --web` (prints a code, "signs in" at once),
  `auth git-credential`, and `api` for: `user`, `repos/{slug}`, `repos/{slug}/assignees`,
  `repos/{slug}/issues` (GET with `state`, POST), `repos/{slug}/issues/{n}` (GET, PATCH),
  `repos/{slug}/issues/comments` (GET), `repos/{slug}/issues/{n}/comments` (POST),
  `repos/{slug}/issues/comments/{id}` (PATCH), `repos/{slug}/labels` (POST), `user/repos`.
  It follows GitHub's behaviour where it matters: unknown assignees are dropped silently on
  create, a missing label is a 422, `--paginate --slurp` returns a list of pages.
  Issues carry `author_association` (COLLABORATOR unless the state says otherwise) and
  `state_reason`; entries with a `pull_request` key can be put in the state to check they are left out.
- Git remotes in tests are bare repositories on disk; a fixture's `origin` URL is rewritten
  with `url.<path>.insteadOf` in the scratch paper's own config so `slug()` still reads a
  `github.com` URL.

## 9. Work packages

| | Package | Owns |
|---|---|---|
| A | GitHub layer | `src/scriptorium/github.py`, `tests/fakegh.py`, `tests/test_github.py`, the `github` command in `cli.py` |
| C | Bundled `gh` | `app/toolchain.json`, `app/scripts/*`, `app/src/main/toolchain.ts`, `app/src/main/env.ts`, `app/src/main/settings.ts`, the `ToolKey`/`Settings` lines of `types.ts`, toolchain tests, `docs/toolchain-contract.md` |
| S | Sync backend | `src/scriptorium/sync.py`, `src/scriptorium/versions.py`, `tests/test_sync.py` |
| T | Blind tests | `tests/test_issues_contract.py`, `tests/test_sync_contract.py` (from this file only) |
| B | Issues backend | `src/scriptorium/issues.py`, `ledger.py`, `server.py`, `sends.py`, `config.py`, `review.py`, `respond.py`, `reply.py`, `changes.py`, `tests/test_issues.py`, `tests/test_server.py` |
| D | App main | `app/src/main/github.ts`, `main/index.ts`, `main/menu.ts`, `preload/index.ts`, `shared/types.ts`, `app/e2e/helpers.ts`, main-process unit tests |
| E | Comments UI | renderer: `issues.ts`, `components/IssueParts.tsx`, `components/GitHubDialog.tsx`, `CommentMargin.tsx`, `reviews.ts`, `store.ts`, `App.tsx`, `StatusBar.tsx`, `editor/*`, `styles.css`, `e2e/issues.spec.ts` |
| F | Sync UI and Open from GitHub | renderer: `sync.ts`, `components/SyncParts.tsx`, `components/OpenFromGitHub.tsx`, `VersionParts.tsx`, then the shared renderer files after E is done, `e2e/sync.spec.ts`, `e2e/openFromGitHub.spec.ts` |
| G | Docs | section 7 |

Order: A, C, S, T together; then B and D together; then E; then F; then G and a review pass.

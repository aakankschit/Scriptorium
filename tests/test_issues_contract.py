"""`scriptorium.issues` and the issues round in `scriptorium.ledger` (sections 3.2 and
3.3 of docs/collaboration-contract.md): the issue body, titles, drafts, the round
composed from the cache and the tracked files, and, with the stand-in for `gh`
(section 8), preview, submit, sync, reply, assign and push_status.

Written blind, from the contract alone (sections 3.2, 3.2a, 3.3 and 5). The module is
skipped until it exists, and the stand-in tests until `tests/fakegh.py` does. The stand-in
is driven through the API in its own module docstring (`FakeGitHub`, `add_repo`,
`add_issue`, `add_comment`, `control`, `calls`). Its `fail_after` counts network calls, not
a chosen request, so the one failure that must hit "the second issue creation" is made by a
small wrapper launcher in this file. Git remotes are bare repositories under tmp_path;
nothing reaches a network.

Still open in the contract, and so left unpinned here:
- whether a title-only change is in `sync().changed`: a title edit moves the issue's updated
  time on GitHub, which counts as changed, so it is left unpinned either way;
- `title_of` for a heading with more markup than `*`/`**`, and what the shortened title does
  with a comment of one very long word;
- whether `issue.edited` also fires for a change only to the file/line sentence (only a changed
  comment, quote or suggestion is tested);
- `push_status`'s composed comment is only checked for its id and `issue` facts;
- the `status` of an `ISSUE` comment after `push_status` fails (only `issue.pending` and
  `issue.pending_why` are checked);
- `submit`'s `failed.why` wording and the exact sentences of `preview.problems`;
- `sync().total` is only checked against the cache; `why`'s exact words are not pinned
  (only that it is a sentence, and that offline and signed-out differ from success);
- how `GitHubError.offline` and `.signed_out` behave for other failures (only the two
  stand-in failure modes are checked);
- `fail_after` is not used (it counts calls, not requests);
- "reply/respond listings": only `reply.states` is reachable with a signature the code as
  it was gives; `respond`, `sends` and the Google Doc reply are untestable from the contract
  alone;
- the Windows launcher of the failure wrapper (a `.cmd`) is written but has never run.
"""

from __future__ import annotations

import json
import os
import random
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

pytestmark = pytest.mark.skipif(not shutil.which("git"), reason="needs git")

issues = pytest.importorskip("scriptorium.issues")

from scriptorium import ledger  # noqa: E402  (after the skip)

SLUG = "jsmith/paper"
SHA = "a" * 40
START = "<!-- scriptorium:comment\n"
DATA_KEYS = {"v", "key", "file", "line", "end_line", "quote", "context", "comment", "sha", "suggestion"}
QUOTE = "Adaptive selection recovers more top compounds than legacy selection."
CONTEXT = QUOTE + " The advantage grows as the recovery window widens."
RECORD_KEYS = {"id", "seq", "page", "type", "source_ref", "author", "created", "comment", "quote",
               "quote_kind", "context", "replies", "rect", "crop", "crop_size", "anchor", "current", "kind",
               "status", "response", "links", "group", "proposal", "resolved_in", "flags"}
ROUND_FIELDS = {"prefix": "ISSUE", "initials": "ISSUE", "reviewer": "GitHub issues", "round": None,
                "source": "github", "send_id": None, "received": None}
ISSUE_KEYS = {"number", "url", "state", "state_reason", "author", "assignees", "pending", "pending_why",
              "trusted", "edited"}


# ---------------------------------------------------------------------------
# Hermetic git and gh, helpers
# ---------------------------------------------------------------------------

@pytest.fixture(autouse=True)
def hermetic(tmp_path, monkeypatch):
    home = tmp_path / "home"
    (home / ".config").mkdir(parents=True)
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))
    monkeypatch.setenv("XDG_CONFIG_HOME", str(home / ".config"))
    monkeypatch.setenv("GIT_CONFIG_NOSYSTEM", "1")
    monkeypatch.setenv("GIT_TERMINAL_PROMPT", "0")
    monkeypatch.setenv("GH_CONFIG_DIR", str(tmp_path / "gh-config"))
    monkeypatch.setenv("SCRIPTORIUM_CONFIG_DIR", str(tmp_path / "scriptorium-config"))
    for k in ("GIT_CONFIG_GLOBAL", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "SCRIPTORIUM_GH",
              "SCRIPTORIUM_FAKE_GH", "GH_TOKEN", "GITHUB_TOKEN", "SCRIPTORIUM_REVIEWS_DIR", "MK_REVIEWS_DIR"):
        monkeypatch.delenv(k, raising=False)


def git(repo, *args) -> str:
    r = subprocess.run(["git", *args], cwd=repo, capture_output=True, text=True, encoding="utf-8")
    if r.returncode:
        raise AssertionError(f"(test setup) git {args} failed: {r.stderr}")
    return r.stdout.strip()


def draft(**kw) -> dict:
    d = {"key": "0123456789ab", "file": "sections/_intro.qmd", "line": 3, "end_line": 3, "quote": QUOTE,
         "context": CONTEXT, "comment": "Say what legacy selection means here.", "suggestion": None,
         "assignees": ["jdoe"], "created": "2026-12-06T10:00:00Z", "sha": SHA}
    d.update(kw)
    return d


def block_of(body: str) -> str:
    """The JSON between the LAST opening marker and the closing one."""
    rest = body.rpartition(START)[2]
    payload, sep, _ = rest.partition("\n-->")
    assert sep, "the data block must close with -->"
    return payload


def store(paper: Path) -> Path:
    return ledger.issues_store(paper / "reviews")


def reviews(paper: Path) -> Path:
    return paper / "reviews"


def snapshot(paper: Path) -> dict[str, bytes]:
    """Every file of the reviews folder and the work folder's issues store, as {posix relpath: bytes}."""
    out = {}
    for top in ("reviews", ".scriptorium/issues"):
        for dirpath, _, names in os.walk(paper / top):
            for n in names:
                p = Path(dirpath) / n
                out[p.relative_to(paper).as_posix()] = p.read_bytes()
    cf = ledger.issues_cache_file(paper / "reviews")          # pin 18: outside the paper, still part of "nothing changed"
    if cf.exists():
        out["<cache>"] = cf.read_bytes()
    return out


def changed_files(before: dict, after: dict) -> tuple[set, set, set]:
    """(added, removed, modified) between two snapshots."""
    return (set(after) - set(before), set(before) - set(after),
            {k for k in before if k in after and before[k] != after[k]})


# ---------------------------------------------------------------------------
# render_body and parse_body
# ---------------------------------------------------------------------------

def test_the_body_round_trips_every_data_key():
    d = draft(end_line=4, suggestion={"old": "legacy", "new": "fixed-budget"})
    body = issues.render_body(d, SLUG, link=False)
    meta = issues.parse_body(body)
    assert set(meta) == DATA_KEYS
    assert meta == {"v": 1, "key": d["key"], "file": d["file"], "line": 3, "end_line": 4, "quote": QUOTE,
                    "context": CONTEXT, "comment": d["comment"], "sha": SHA,
                    "suggestion": {"old": "legacy", "new": "fixed-budget"}}


def test_the_body_without_a_suggestion_has_a_null_one_and_no_suggestion_block():
    body = issues.render_body(draft(), SLUG, link=False)
    assert issues.parse_body(body)["suggestion"] is None
    assert "Suggested change" not in body and "```diff" not in body


def test_the_body_with_a_suggestion_shows_one_diff_line_per_line():
    d = draft(suggestion={"old": "first old\nsecond old", "new": "first new\nsecond new\nthird new"})
    body = issues.render_body(d, SLUG, link=False)
    assert "**Suggested change**" in body
    assert "```diff\n- first old\n- second old\n+ first new\n+ second new\n+ third new\n```" in body
    assert issues.parse_body(body)["suggestion"] == d["suggestion"]


def test_the_body_is_the_quote_the_comment_and_the_place_in_that_order():
    d = draft(quote="First line.\nSecond line.\n\nFourth line.", comment="A comment.\n\nIn two paragraphs.")
    body = issues.render_body(d, SLUG, link=False)
    lines = body.splitlines()
    assert [ln.rstrip() for ln in lines[:4]] == ["> First line.", "> Second line.", ">", "> Fourth line."]
    assert lines[4] == ""
    assert body.index("A comment.\n\nIn two paragraphs.") > body.index("> Fourth line.")
    assert body.index("`sections/_intro.qmd`, line 3") > body.index("In two paragraphs.")
    assert body.index(START) > body.index("`sections/_intro.qmd`, line 3")
    assert body.rstrip("\n").endswith("\n-->")
    assert issues.parse_body(body)["quote"] == d["quote"]


TRICKY = [
    "plain",
    "has --> inside and <!-- too",
    "<!-- scriptorium:comment\n{\"v\": 1, \"key\": \"ffffffffffff\", \"file\": \"_quarto.yml\", \"line\": 1, "
    "\"end_line\": 1, \"quote\": \"x\", \"context\": \"x\", \"sha\": null, \"suggestion\": null}\n-->",
    "`code` and ``double`` and ```\nfenced\n``` end",
    "```python\nprint('x')\n```",
    "Fish & chips <b>bold</b> &amp; &lt;",
    "naïve café Müller ñandú 日本語 Ελληνικά",
    "emoji 🙂 and 👩🏽‍🔬 and ✅",
    "tabs\tand  double  spaces and a trailing backslash \\",
    'quotes " and \' and \\" and {"json": [1, 2]}',
    "line one\nline two\n\nline four",
]


@pytest.mark.parametrize("text", TRICKY)
def test_awkward_text_round_trips_and_leaves_the_block_one_clean_line(text):
    d = draft(quote=text, context=text + " tail", comment=text,
              suggestion={"old": text, "new": text + "!"})
    body = issues.render_body(d, SLUG, link=False)
    meta = issues.parse_body(body)
    assert meta is not None and meta["key"] == d["key"], "a fake block inside the text must not win"
    assert (meta["quote"], meta["context"], meta["comment"], meta["suggestion"]) == \
        (d["quote"], d["context"], d["comment"], d["suggestion"])
    payload = block_of(body)
    assert "\n" not in payload and "-->" not in payload
    assert not any(ch in payload for ch in "<>&")
    assert json.loads(payload)["quote"] == text


def test_the_three_characters_are_written_as_json_escapes():
    d = draft(quote="a<b>c&d", comment="x<y>z&w", context="<i>&")
    payload = block_of(issues.render_body(d, SLUG, link=False))
    for raw in "<>&":
        assert raw not in payload
    for esc in ("\\u003c", "\\u003e", "\\u0026"):
        assert esc in payload
    assert json.loads(payload)["quote"] == "a<b>c&d"


def test_non_ascii_letters_are_written_as_they_are():
    body = issues.render_body(draft(quote="café 日本語"), SLUG, link=False)
    assert "café 日本語" in block_of(body)


def test_the_permalink_is_there_only_with_link_and_a_sha():
    d = draft()
    url = f"https://github.com/{SLUG}/blob/{SHA}/sections/_intro.qmd#L3"
    on = issues.render_body(d, SLUG, link=True)
    assert f"[as it read when this was written]({url}" in on
    assert "`sections/_intro.qmd`, line 3" in on
    for off in (issues.render_body(d, SLUG, link=False), issues.render_body(draft(sha=None), SLUG, link=True),
                issues.render_body(draft(sha=None), SLUG, link=False)):
        assert "as it read when this was written" not in off and "/blob/" not in off
        assert "`sections/_intro.qmd`, line 3" in off
    assert issues.parse_body(on)["sha"] == SHA
    assert issues.parse_body(issues.render_body(draft(sha=None), SLUG, link=True))["sha"] is None


def test_the_permalink_names_a_line_range_when_there_is_an_end_line():
    body = issues.render_body(draft(line=3, end_line=5), SLUG, link=True)
    assert f"/blob/{SHA}/sections/_intro.qmd#L3-L5" in body
    single = issues.render_body(draft(line=3, end_line=3), SLUG, link=True)
    assert f"/blob/{SHA}/sections/_intro.qmd#L3)" in single and "#L3-L3" not in single


def test_a_second_block_wins_and_so_does_the_last_of_three():
    first = issues.render_body(draft(key="111111111111"), SLUG, link=False)
    second = issues.render_body(draft(key="222222222222", file="SI.qmd", line=1), SLUG, link=False)
    third = issues.render_body(draft(key="333333333333"), SLUG, link=False)
    assert issues.parse_body(first + "\n\n" + second)["key"] == "222222222222"
    assert issues.parse_body(first + "\n\n" + second)["file"] == "SI.qmd"
    assert issues.parse_body(first + "\n\n" + second + "\n\n" + third)["key"] == "333333333333"


def test_a_broken_last_block_is_none_and_an_earlier_one_is_never_used():
    good = issues.render_body(draft(key="111111111111"), SLUG, link=False)
    assert issues.parse_body(good + "\n\n" + START + "{not json}\n-->") is None
    meta = {"v": 2, "key": "222222222222", "file": "SI.qmd", "line": 1}
    assert issues.parse_body(good + "\n\n" + START + json.dumps(meta) + "\n-->") is None
    assert issues.parse_body(good + "\n\n" + START + '{"v": 1, "key": ') is None


def test_crlf_line_endings_are_accepted():
    d = draft(end_line=4, suggestion={"old": "a\nb", "new": "c"})
    body = issues.render_body(d, SLUG, link=True)
    assert issues.parse_body(body.replace("\n", "\r\n")) == issues.parse_body(body)


def test_a_block_with_v_other_than_the_integer_one_is_not_ours():
    for v in (0, 2, 99, "1", 1.5, None):
        meta = {"v": v, "key": "0123456789ab", "file": "SI.qmd", "line": 1, "end_line": 1, "quote": "x",
                "context": "x", "sha": None, "suggestion": None}
        assert issues.parse_body(f"> x\n\nc\n\n{START}{json.dumps(meta)}\n-->") is None


@pytest.mark.parametrize("body", [
    "",
    "Just a human writing an issue.",
    START + "{not json}\n-->",
    START + '{"v": 1, "key": \n-->',
    START + "[1, 2, 3]\n-->",
    START + '"a string"\n-->',
    START + "null\n-->",
    START + "{}\n-->",
    START + '{"v": 1',                       # never closed
    "<!-- scriptorium:comment -->",
    "<!-- some other comment\n{\"v\": 1}\n-->",
])
def test_a_body_with_no_good_block_parses_to_none(body):
    assert issues.parse_body(body) is None


def test_a_human_editing_the_visible_part_changes_nothing():
    d = draft(end_line=4, suggestion={"old": "a", "new": "b"})
    body = issues.render_body(d, SLUG, link=True)
    want = issues.parse_body(body)
    cut = body.rindex(START)
    visible, tail = body[:cut], body[cut:]          # only the visible part is edited; the block stays as it was
    assert d["comment"] in visible and "> " + QUOTE in visible and "line 3" in visible
    edits = [
        visible.replace(d["comment"], "Some completely different words.") + tail,
        visible.replace("> " + QUOTE, "> Someone rewrote the quote.") + tail,
        visible.replace("**Suggested change**", "**Changed my mind**") + tail,
        "Hello!\n\n" + tail,
        tail,
        body + "\n\nThanks for the comment.\n",
        visible.replace("line 3", "line 99") + tail,
        "> not what was quoted\n\nnot the comment\n\n" + START + "fake\n-->\n\n" + tail,
    ]
    for edited in edits:
        assert issues.parse_body(edited) == want, edited


def test_parse_body_never_raises():
    rng = random.Random(7)
    good = issues.render_body(draft(), SLUG, link=True)
    pieces = [START, "\n-->", "-->", "<!--", "{", "}", '"v": 1', '"key"', "[", "]", "\\", '"', "\n", " ", "é", "🙂",
              "scriptorium:comment", good, good[:40], "\x00", "\r\n", "null", "1e999", "\ud800"]
    samples = ["", "\x00", "\ud800", "\n" * 1000, START * 50, good * 3, good[: len(good) // 2], "-->" * 100,
               "{" * 5000, START + "[" * 5000 + "\n-->", START + '{"v": 1, "key": "' + "x" * 100000 + '"}\n-->']
    for _ in range(400):
        samples.append("".join(rng.choice(pieces) for _ in range(rng.randint(0, 12))))
    for s in samples:
        got = issues.parse_body(s)
        assert got is None or (isinstance(got, dict) and got.get("v") == 1)


# ---------------------------------------------------------------------------
# title_of
# ---------------------------------------------------------------------------

def test_title_is_the_heading_then_the_first_words_without_a_final_full_stop(paper):
    t = issues.title_of(draft(comment="Say what legacy selection means here."), paper)
    assert t == "Introduction: Say what legacy selection means here"
    t2 = issues.title_of(draft(file="sections/si/_extra.qmd", line=3, comment="Name the sampler."), paper)
    assert t2 == "Extra methods: Name the sampler"
    assert issues.title_of(draft(comment="Is this right?"), paper) == "Introduction: Is this right?"


def test_title_heading_loses_its_attributes_and_markup(paper):
    (paper / "sections" / "_marked.qmd").write_text("# The **bold** and *italic* idea {#sec-x .unnumbered}\n\nBody.\n",
                                                    encoding="utf-8", newline="\n")
    t = issues.title_of(draft(file="sections/_marked.qmd", line=3, comment="Short."), paper)
    assert t == "The bold and italic idea: Short"


def test_title_uses_the_file_name_when_there_is_no_heading(paper):
    (paper / "sections" / "_prior-work.qmd").write_text("Just prose, no heading.\n", encoding="utf-8", newline="\n")
    assert issues.title_of(draft(file="sections/_prior-work.qmd", line=1, comment="Cite more."), paper) == \
        "prior-work: Cite more"
    assert issues.title_of(draft(file="manuscript.qmd", line=2, comment="Shorter title."), paper) == \
        "manuscript: Shorter title"


def test_a_long_title_is_cut_at_a_word_with_an_ellipsis_within_eighty(paper):
    comment = "This comment goes on and on about many different things that need a rewrite " * 6
    for file in ("sections/_intro.qmd", "sections/si/_extra.qmd"):
        t = issues.title_of(draft(file=file, comment=comment), paper)
        assert 60 <= len(t) <= 80 and t.endswith("…")
        head, text = t.split(": ", 1)
        words = text[:-1].rstrip()
        assert comment.startswith(words) and comment[len(words)] == " ", "cut at a word boundary"
    t = issues.title_of(draft(comment="Line one\nline two\n\nline four " * 20), paper)
    assert len(t) <= 80 and "\n" not in t


def test_title_with_a_long_heading_is_still_at_most_eighty(paper):
    (paper / "sections" / "_long.qmd").write_text("# " + "A very long heading " * 10 + "\n\nBody.\n",
                                                  encoding="utf-8", newline="\n")
    t = issues.title_of(draft(file="sections/_long.qmd", line=3, comment="Short."), paper)
    assert len(t) <= 80


# ---------------------------------------------------------------------------
# Drafts
# ---------------------------------------------------------------------------

def test_the_store_is_in_the_papers_work_folder(paper):
    assert Path(store(paper)).resolve() == (paper / ".scriptorium" / "issues").resolve()


def test_there_are_no_drafts_to_begin_with(paper):
    assert issues.drafts(paper) == []


def test_saving_a_draft_makes_its_key_created_and_sha(paper):
    bare = {k: v for k, v in draft().items() if k not in ("key", "created", "sha")}
    saved = issues.save_draft(paper, bare)
    assert re.fullmatch(r"[0-9a-f]{12}", saved["key"])
    assert isinstance(saved["created"], str) and saved["created"]
    assert saved["sha"] == git(paper, "rev-parse", "HEAD")
    for k in bare:
        assert saved[k] == bare[k]
    assert issues.drafts(paper) == [saved]
    on_disk = json.loads((store(paper) / "drafts.json").read_text(encoding="utf-8"))
    assert on_disk == {"schema": 1, "drafts": [saved]}


def test_a_draft_on_a_file_changed_since_the_last_version_has_no_sha(paper):
    (paper / "sections" / "_intro.qmd").write_text("# Introduction {#sec-intro}\n\nChanged.\n",
                                                   encoding="utf-8", newline="\n")
    saved = issues.save_draft(paper, {k: v for k, v in draft().items() if k not in ("key", "created", "sha")})
    assert saved["sha"] is None


def test_saving_keeps_a_key_created_and_sha_it_is_given(paper):
    saved = issues.save_draft(paper, draft(key="abcdef012345", created="2026-01-02T03:04:05Z", sha=SHA))
    assert (saved["key"], saved["created"], saved["sha"]) == ("abcdef012345", "2026-01-02T03:04:05Z", SHA)


def test_saving_again_updates_the_draft_with_that_key(paper):
    first = issues.save_draft(paper, {k: v for k, v in draft().items() if k not in ("key", "created", "sha")})
    other = issues.save_draft(paper, {**{k: v for k, v in draft(line=4).items() if k not in ("key", "created", "sha")},
                                      "comment": "Another one."})
    assert first["key"] != other["key"]
    again = issues.save_draft(paper, {**first, "comment": "Reworded.", "assignees": ["jdoe", "mgarcia"]})
    assert again["key"] == first["key"] and again["created"] == first["created"]
    got = issues.drafts(paper)
    assert len(got) == 2
    by_key = {d["key"]: d for d in got}
    assert by_key[first["key"]]["comment"] == "Reworded."
    assert by_key[first["key"]]["assignees"] == ["jdoe", "mgarcia"]
    assert by_key[other["key"]]["comment"] == "Another one."


def test_deleting_a_draft_removes_only_it(paper):
    a = issues.save_draft(paper, {k: v for k, v in draft().items() if k not in ("key", "created", "sha")})
    b = issues.save_draft(paper, {**{k: v for k, v in draft(line=4).items() if k not in ("key", "created", "sha")}})
    assert issues.delete_draft(paper, a["key"]) is None
    assert [d["key"] for d in issues.drafts(paper)] == [b["key"]]
    issues.delete_draft(paper, b["key"])
    assert issues.drafts(paper) == []


# ---------------------------------------------------------------------------
# The issues round, composed from the cache, the tracked files and local.json
# ---------------------------------------------------------------------------

def make_issue(n: int, *, file="sections/_intro.qmd", comment=None, state="open", state_reason=None,
               association="COLLABORATOR", author="jdoe", assignees=("jsmith",), suggestion=None, replies=(),
               block=True, labels=("scriptorium",), line=3, end_line=3, edited=False) -> tuple[dict, dict]:
    """(the cache's Issue, the draft it was made from)."""
    d = draft(key=f"{n:012x}", file=file, line=line, end_line=end_line, suggestion=suggestion,
              comment=comment or f"Comment number {n}.")
    body = issues.render_body(d, SLUG, link=False) if block else f"A plain issue number {n}."
    meta = issues.parse_body(body) if block else None
    if edited:
        body = body.replace(d["comment"], "Someone rewrote this on GitHub.")
    return ({"number": n, "title": f"Introduction: Comment number {n}.", "state": state, "state_reason": state_reason,
             "author": author, "author_name": "Jane Doe", "association": association,
             "created": "2026-12-01T10:00:00Z", "updated": "2026-12-02T10:00:00Z",
             "closed_at": None if state == "open" else "2026-12-03T10:00:00Z", "assignees": list(assignees),
             "labels": list(labels), "url": f"https://github.com/{SLUG}/issues/{n}", "body": body,
             "meta": meta, "replies": list(replies)}, d)


def write_cache(paper: Path, *items: dict) -> None:
    cf = ledger.issues_cache_file(reviews(paper))
    cf.parent.mkdir(parents=True, exist_ok=True)
    cf.write_text(json.dumps({"schema": 1, "slug": SLUG, "synced": "2026-12-06T09:00:00Z",
                                              "issues": {str(i["number"]): i for i in items}}, indent=1),
                                  encoding="utf-8", newline="\n")


def write_local(paper: Path, local: dict) -> None:
    s = store(paper)
    s.mkdir(parents=True, exist_ok=True)
    (s / "local.json").write_text(json.dumps(local, indent=1), encoding="utf-8", newline="\n")


def read_local(paper: Path) -> dict:
    p = store(paper) / "local.json"
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else {}


def tracked_dict(number: int, **kw) -> dict:
    d = {"schema": 1, "number": number, "status": "open", "response": "", "posted": None, "kind": None,
         "group": None, "links": {}, "flags": [], "proposal": None, "changes": [], "resolved_in": None,
         "updated": "2026-12-04"}
    d.update(kw)
    return d


def write_tracked(paper: Path, number: int, **kw) -> Path:
    p = reviews(paper) / "issues" / f"{number}.json"
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(tracked_dict(number, **kw), indent=1) + "\n", encoding="utf-8", newline="\n")
    return p


def round_dir(paper: Path) -> Path:
    return reviews(paper) / "issues"


def listed(paper: Path) -> list[Path]:
    return [p.resolve() for p in ledger.rounds(reviews(paper))]


def loaded(paper: Path) -> dict:
    return ledger.load(round_dir(paper))


def one(data: dict, cid: str) -> dict:
    return next(c for c in data["comments"] if c["id"] == cid)


def test_rounds_lists_the_issues_round_only_when_the_cache_holds_one_of_ours(paper):
    here = round_dir(paper).resolve()
    assert here not in listed(paper)                                   # no cache at all
    write_cache(paper)
    assert here not in listed(paper)                                   # an empty cache
    write_cache(paper, make_issue(7, block=False)[0])
    assert here not in listed(paper)                                   # a plain issue, no block
    write_cache(paper, make_issue(8, file="_quarto.yml")[0], make_issue(9, file="sections/_missing.qmd")[0])
    assert here not in listed(paper)                                   # blocks naming files that are not sources
    write_cache(paper, make_issue(7, block=False)[0], make_issue(42)[0])
    assert here in listed(paper)


def test_rounds_keeps_the_other_rounds_beside_the_issues_round(paper):
    js = reviews(paper) / "JS1"
    js.mkdir(parents=True)
    data = {"schema": 2, "round": {"prefix": "JS1", "initials": "JS", "reviewer": "John Smith", "round": 1,
                                   "source": "pdf", "send_id": None, "received": "2026-11-30", "pdf": "js1.pdf",
                                   "pages": 1, "pdf_sha256": "0" * 64},
            "comments": []}
    ledger.save(js, data)
    write_cache(paper, make_issue(42)[0])
    assert {p.name for p in listed(paper)} == {"JS1", "issues"}
    assert not (round_dir(paper) / "comments.json").exists()


def test_an_issue_is_ours_by_its_block_and_a_source_file_never_by_its_label(paper):
    write_cache(paper,
                make_issue(1, labels=())[0],                                     # ours, no label
                make_issue(2, block=False, labels=("scriptorium",))[0],           # label, no block
                make_issue(3, file="_quarto.yml")[0],                            # a file that exists, not a source
                make_issue(4, file="_authors.yml")[0],
                make_issue(5, file="sections/_missing.qmd")[0],
                make_issue(6, file="SI.qmd", line=1)[0],                         # another top-level document
                make_issue(7, file="sections/si/_extra.qmd", line=3)[0])         # included by SI.qmd
    assert {c["id"] for c in loaded(paper)["comments"]} == {"ISSUE.1", "ISSUE.6", "ISSUE.7"}


def test_the_round_holds_the_fixed_round_fields(paper):
    write_cache(paper, make_issue(42)[0])
    r = loaded(paper)["round"]
    for k, v in ROUND_FIELDS.items():
        assert r[k] == v, k
    assert "github" in ledger.SOURCES


def test_a_composed_comment_has_every_intake_key_and_the_issue_key(paper):
    write_cache(paper, make_issue(42)[0])
    c = one(loaded(paper), "ISSUE.42")
    assert RECORD_KEYS <= set(c) and "issue" in c
    assert set(c["issue"]) == ISSUE_KEYS


def test_a_composed_comment_takes_its_text_and_place_from_the_cache(paper):
    replies = [{"id": 1001, "author": "jsmith", "text": "Will do.", "date": "2026-12-02T08:00:00Z"}]
    issue, d = make_issue(42, comment="Say what legacy selection means.", replies=replies,
                          suggestion={"old": "legacy", "new": "fixed-budget"}, end_line=4)
    write_cache(paper, issue)
    c = one(loaded(paper), "ISSUE.42")
    assert (c["id"], c["seq"], c["source_ref"]) == ("ISSUE.42", 42, "42")
    assert c["author"] == "jdoe" and c["created"] == issue["created"]
    assert c["comment"] == "Say what legacy selection means."
    assert (c["quote"], c["context"]) == (QUOTE, CONTEXT)
    assert c["replies"] == replies
    assert {"old": "legacy", "new": "fixed-budget", "file": "sections/_intro.qmd", "line": 3}.items() <= c["suggestion"].items()
    assert {"file": "sections/_intro.qmd", "line": 3, "end_line": 4, "text": CONTEXT,
            "method": "github"}.items() <= c["anchor"].items()
    assert (c["status"], c["response"], c["kind"], c["group"], c["proposal"], c["resolved_in"]) == \
        ("open", "", None, None, None, None)
    assert c["flags"] == [] and c["links"] == {}


def test_the_block_is_what_the_app_shows_and_an_edited_body_is_marked(paper):
    plain, _ = make_issue(41)
    edited, _ = make_issue(42, comment="The original words.", edited=True)
    write_cache(paper, plain, edited)
    data = loaded(paper)
    assert one(data, "ISSUE.41")["issue"]["edited"] is False
    c = one(data, "ISSUE.42")
    assert c["issue"]["edited"] is True
    assert c["comment"] == "The original words." and c["quote"] == QUOTE
    assert "Someone rewrote this" not in json.dumps(c)


def test_comments_are_in_ascending_issue_number(paper):
    write_cache(paper, make_issue(100)[0], make_issue(7)[0], make_issue(42)[0])
    assert [c["id"] for c in loaded(paper)["comments"]] == ["ISSUE.7", "ISSUE.42", "ISSUE.100"]


def test_a_comment_without_a_suggestion_has_none(paper):
    write_cache(paper, make_issue(42)[0])
    assert not one(loaded(paper), "ISSUE.42").get("suggestion")


def test_the_issue_key_carries_the_issue_facts(paper):
    issue, _ = make_issue(42, state="closed", state_reason="completed", assignees=("jsmith", "mgarcia"))
    write_cache(paper, issue)
    write_local(paper, {"42": {"current": None, "pending": "retry", "pending_why": "GitHub could not be reached."}})
    i = one(loaded(paper), "ISSUE.42")["issue"]
    assert (i["number"], i["url"], i["state"], i["state_reason"], i["author"]) == \
        (42, f"https://github.com/{SLUG}/issues/42", "closed", "completed", "jdoe")
    assert i["assignees"] == ["jsmith", "mgarcia"] and i["pending"] == "retry" \
        and i["pending_why"] == "GitHub could not be reached." and i["trusted"] is True and i["edited"] is False


@pytest.mark.parametrize("association, trusted", [
    ("OWNER", True), ("MEMBER", True), ("COLLABORATOR", True),
    ("CONTRIBUTOR", False), ("FIRST_TIME_CONTRIBUTOR", False), ("FIRST_TIMER", False), ("NONE", False),
    ("MANNEQUIN", False)])
def test_trusted_follows_the_authors_association(paper, association, trusted):
    write_cache(paper, make_issue(42, association=association)[0])
    assert one(loaded(paper), "ISSUE.42")["issue"]["trusted"] is trusted


def test_current_comes_from_local_json(paper):
    cur = {"file": "sections/_intro.qmd", "line": 4, "state": "moved", "checked": "2026-12-05"}
    write_cache(paper, make_issue(42)[0], make_issue(43)[0])
    write_local(paper, {"42": {"current": cur, "pending": None}})
    data = loaded(paper)
    assert one(data, "ISSUE.42")["current"] == cur
    assert one(data, "ISSUE.43")["current"] in (None, {}) or one(data, "ISSUE.43")["current"]["line"] == 3


def test_the_tracked_file_supplies_the_ledger_held_fields(paper):
    write_cache(paper, make_issue(42)[0], make_issue(43)[0])
    prop = {"file": "sections/_intro.qmd", "line": 3, "old": "legacy", "new": "fixed-budget"}
    write_tracked(paper, 42, status="partial", response="Partly done.", kind="wording", group="g1",
                  links={"related": ["JS1.02"]}, flags=["checked"], proposal=prop,
                  changes=[{"file": "sections/_intro.qmd", "line": 3}], resolved_in="abc1234")
    data = loaded(paper)
    c = one(data, "ISSUE.42")
    assert (c["status"], c["response"], c["kind"], c["group"]) == ("partial", "Partly done.", "wording", "g1")
    assert c["links"] == {"related": ["JS1.02"]} and c["flags"] == ["checked"]
    assert c["proposal"] == prop and c["resolved_in"] == "abc1234"
    assert c["changes"] == [{"file": "sections/_intro.qmd", "line": 3}]
    assert one(data, "ISSUE.43")["status"] == "open"


SETTLING = [
    # issue state, reason, tracked status (None: no tracked file), pending, shown
    ("closed", "completed", None, None, "applied"),
    ("closed", "completed", "open", None, "applied"),
    ("closed", "completed", "partial", None, "applied"),
    ("closed", "completed", "deferred", None, "applied"),
    ("closed", "not_planned", None, None, "declined"),
    ("closed", "not_planned", "partial", None, "declined"),
    ("closed", "duplicate", None, None, "duplicate"),
    ("closed", "duplicate", "deferred", None, "duplicate"),
    ("open", None, "applied", None, "open"),
    ("open", None, "answered", None, "open"),
    ("open", None, "declined", None, "open"),
    ("open", None, "duplicate", None, "open"),
    ("open", None, "noted", None, "open"),
    ("open", None, None, None, "open"),
    ("open", None, "partial", None, "partial"),
    ("open", None, "deferred", None, "deferred"),
    ("closed", "completed", "declined", None, "declined"),
    ("closed", "completed", "noted", None, "noted"),
    ("closed", "not_planned", "applied", None, "applied"),
    # with a pending change the tracked status is shown as it is
    ("closed", "completed", None, "held", "open"),
    ("closed", "completed", "partial", "retry", "partial"),
    ("closed", "not_planned", "open", "held", "open"),
    ("open", None, "applied", "held", "applied"),
    ("open", None, "declined", "retry", "declined"),
]


@pytest.mark.parametrize("state, reason, tracked, pending, shown", SETTLING)
def test_settling_the_issue_wins_unless_a_change_is_pending(paper, state, reason, tracked, pending, shown):
    write_cache(paper, make_issue(42, state=state, state_reason=reason)[0])
    if tracked is not None:
        write_tracked(paper, 42, status=tracked)
    if pending:
        write_local(paper, {"42": {"current": None, "pending": pending}})
    assert one(loaded(paper), "ISSUE.42")["status"] == shown


def test_loading_never_creates_or_changes_a_tracked_file(paper):
    write_cache(paper, make_issue(1, state="closed", state_reason="completed")[0],
                make_issue(2, state="closed", state_reason="not_planned")[0],
                make_issue(3)[0], make_issue(4, state="closed", state_reason="duplicate")[0])
    write_tracked(paper, 3, status="applied", response="Done.")
    write_tracked(paper, 4, status="partial")
    before = snapshot(paper)
    for _ in range(2):
        ledger.load(round_dir(paper))
        ledger.rounds(reviews(paper))
    assert snapshot(paper) == before
    assert not (round_dir(paper) / "comments.json").exists() and not (round_dir(paper) / "comments.md").exists()


# -- save ------------------------------------------------------------------

def test_save_writes_exactly_the_changed_comments_tracked_file(paper):
    write_cache(paper, make_issue(42)[0], make_issue(43)[0])
    before = snapshot(paper)
    data = loaded(paper)
    c = one(data, "ISSUE.42")
    c["status"], c["response"] = "partial", "Rewritten in Methods."
    ledger.save(round_dir(paper), data)
    added, removed, modified = changed_files(before, snapshot(paper))
    assert (added, removed, modified) == ({"reviews/issues/42.json"}, set(), set())
    t = json.loads((round_dir(paper) / "42.json").read_text(encoding="utf-8"))
    assert (t["schema"], t["number"], t["status"], t["response"]) == (1, 42, "partial", "Rewritten in Methods.")
    assert not (round_dir(paper) / "comments.json").exists() and not (round_dir(paper) / "comments.md").exists()
    again = one(loaded(paper), "ISSUE.42")
    assert (again["status"], again["response"]) == ("partial", "Rewritten in Methods.")


def test_save_leaves_other_comments_tracked_files_alone(paper):
    write_cache(paper, make_issue(42)[0], make_issue(43)[0])
    write_tracked(paper, 42, status="partial", response="Mine.")
    write_tracked(paper, 43, status="declined", response="Not now.")
    before = snapshot(paper)
    data = loaded(paper)
    one(data, "ISSUE.43")["response"] = "Not now, and here is why."
    ledger.save(round_dir(paper), data)
    added, removed, modified = changed_files(before, snapshot(paper))
    assert (added, removed, modified) == (set(), set(), {"reviews/issues/43.json"})
    assert json.loads((round_dir(paper) / "43.json").read_text(encoding="utf-8"))["response"] == \
        "Not now, and here is why."


def test_save_without_a_change_writes_nothing(paper):
    write_cache(paper, make_issue(1, state="closed", state_reason="completed")[0], make_issue(2)[0],
                make_issue(3, state="closed", state_reason="not_planned")[0])
    write_tracked(paper, 2, status="partial", response="Mine.")
    write_tracked(paper, 3, status="partial")
    write_local(paper, {"2": {"current": None, "pending": "held"}})
    before = snapshot(paper)
    ledger.save(round_dir(paper), loaded(paper))
    assert snapshot(paper) == before


def test_a_status_that_differs_only_through_settling_is_not_written(paper):
    write_cache(paper, make_issue(1, state="closed", state_reason="completed")[0],
                make_issue(2, state="closed", state_reason="not_planned")[0])
    write_tracked(paper, 2, status="partial", response="Kept.")
    data = loaded(paper)
    assert (one(data, "ISSUE.1")["status"], one(data, "ISSUE.2")["status"]) == ("applied", "declined")
    one(data, "ISSUE.1")["response"] = "Thanks, done on GitHub."
    one(data, "ISSUE.2")["response"] = "Kept, and more."
    ledger.save(round_dir(paper), data)
    t1 = json.loads((round_dir(paper) / "1.json").read_text(encoding="utf-8"))
    t2 = json.loads((round_dir(paper) / "2.json").read_text(encoding="utf-8"))
    assert (t1["status"], t1["response"]) == ("open", "Thanks, done on GitHub.")
    assert (t2["status"], t2["response"]) == ("partial", "Kept, and more.")


def test_a_person_setting_the_settled_status_is_written(paper):
    write_cache(paper, make_issue(1, state="closed", state_reason="completed")[0])
    data = loaded(paper)
    assert one(data, "ISSUE.1")["status"] == "applied"
    one(data, "ISSUE.1")["status"] = "answered"
    ledger.save(round_dir(paper), data)
    assert json.loads((round_dir(paper) / "1.json").read_text(encoding="utf-8"))["status"] == "answered"


def test_a_tracked_file_for_an_issue_missing_from_the_cache_survives_save_byte_for_byte(paper):
    write_cache(paper, make_issue(42)[0])
    keep = write_tracked(paper, 99, status="declined", response="Another computer's answer. é")
    raw = keep.read_bytes()
    data = loaded(paper)
    one(data, "ISSUE.42")["response"] = "Mine."
    ledger.save(round_dir(paper), data)
    assert keep.read_bytes() == raw
    assert (round_dir(paper) / "42.json").exists()
    ledger.save(round_dir(paper), loaded(paper))
    assert keep.read_bytes() == raw


def test_a_comment_back_at_its_defaults_leaves_no_tracked_file(paper):
    write_cache(paper, make_issue(42)[0], make_issue(43)[0])
    p = write_tracked(paper, 42, status="partial", response="Mine.")
    data = loaded(paper)
    c = one(data, "ISSUE.42")
    c["status"], c["response"] = "open", ""
    ledger.save(round_dir(paper), data)
    assert not p.exists()
    assert not (round_dir(paper) / "43.json").exists()
    assert one(loaded(paper), "ISSUE.42")["status"] == "open"


def test_a_comment_that_never_changed_gets_no_tracked_file_on_save(paper):
    write_cache(paper, make_issue(42)[0])
    ledger.save(round_dir(paper), loaded(paper))
    assert not (round_dir(paper) / "42.json").exists()


def test_other_ledger_held_fields_are_saved_too(paper):
    write_cache(paper, make_issue(42)[0])
    data = loaded(paper)
    c = one(data, "ISSUE.42")
    c["kind"], c["group"], c["flags"] = "typo", "g2", ["checked"]
    c["links"] = {"related": ["JS1.01"]}
    c["resolved_in"] = "abc1234"
    ledger.save(round_dir(paper), data)
    t = json.loads((round_dir(paper) / "42.json").read_text(encoding="utf-8"))
    assert (t["kind"], t["group"], t["flags"], t["links"], t["resolved_in"]) == \
        ("typo", "g2", ["checked"], {"related": ["JS1.01"]}, "abc1234")
    again = one(loaded(paper), "ISSUE.42")
    assert (again["kind"], again["group"], again["resolved_in"]) == ("typo", "g2", "abc1234")


def test_current_is_saved_to_local_json_and_not_to_a_tracked_file(paper):
    write_cache(paper, make_issue(42)[0], make_issue(43)[0])
    write_local(paper, {"43": {"current": None, "pending": "retry"}})
    before = snapshot(paper)
    data = loaded(paper)
    cur = {"file": "sections/_intro.qmd", "line": 4, "state": "moved", "checked": "2026-12-06"}
    one(data, "ISSUE.42")["current"] = cur
    ledger.save(round_dir(paper), data)
    added, removed, modified = changed_files(before, snapshot(paper))
    assert added == set() and removed == set() and modified == {".scriptorium/issues/local.json"}
    local = read_local(paper)
    assert local["42"]["current"] == cur
    assert local["43"]["pending"] == "retry"
    assert one(loaded(paper), "ISSUE.42")["current"] == cur


def test_save_throws_away_what_only_the_cache_holds(paper):
    write_cache(paper, make_issue(42)[0])
    before = snapshot(paper)
    data = loaded(paper)
    c = one(data, "ISSUE.42")
    c["comment"], c["quote"], c["author"], c["replies"] = "Rewritten.", "Other.", "someone", []
    c["issue"]["state"] = "closed"
    ledger.save(round_dir(paper), data)
    assert snapshot(paper) == before
    assert one(loaded(paper), "ISSUE.42")["comment"] == "Comment number 42."


def test_ledger_set_fields_works_on_an_issue_comment(paper):
    write_cache(paper, make_issue(42)[0])
    c = ledger.set_fields(reviews(paper), "ISSUE.42", status="declined", response="Not for this paper.")
    assert (c["id"], c["status"], c["response"]) == ("ISSUE.42", "declined", "Not for this paper.")
    t = json.loads((round_dir(paper) / "42.json").read_text(encoding="utf-8"))
    assert (t["status"], t["response"]) == ("declined", "Not for this paper.")
    assert not (round_dir(paper) / "comments.json").exists()


def test_the_issues_round_is_left_out_of_the_reply_listing(paper):
    reply = pytest.importorskip("scriptorium.reply")
    js = reviews(paper) / "JS1"
    js.mkdir(parents=True)
    ledger.save(js, {"schema": 2, "round": {"prefix": "JS1", "initials": "JS", "reviewer": "John Smith", "round": 1,
                                            "source": "pdf", "send_id": None, "received": "2026-11-30",
                                            "pdf": "js1.pdf", "pages": 1, "pdf_sha256": "0" * 64},
                     "comments": []})
    write_cache(paper, make_issue(42)[0])
    assert round_dir(paper).resolve() in listed(paper)
    prefixes = [r["prefix"] for r in reply.states(reviews(paper))["rounds"]]
    assert "ISSUE" not in prefixes and "JS1" in prefixes


# ---------------------------------------------------------------------------
# The stand-in for GitHub
# ---------------------------------------------------------------------------

FAILWRAP = '''\
import json, os, re, subprocess, sys
folder = os.environ["SCRIPTORIUM_FAKE_GH"]
real = os.environ["FAILWRAP_REAL"]
rules = json.loads(os.environ.get("FAILWRAP_RULES") or "[]")
argv = sys.argv[1:]
method, path = "GET", ""
if argv[:1] == ["api"]:
    for i, a in enumerate(argv):
        if a in ("-X", "--method") and i + 1 < len(argv):
            method = argv[i + 1]
        if not path and re.match(r"^/?(repos|user)", a):
            path = a.lstrip("/")
key = method + " " + path
counts_file = os.path.join(folder, "failwrap-counts.json")
counts = json.load(open(counts_file)) if os.path.exists(counts_file) else {}
fail = None
for n, rule in enumerate(rules):
    if re.fullmatch(rule["match"], key):
        counts[str(n)] = counts.get(str(n), 0) + 1
        if counts[str(n)] >= rule.get("from", 1):
            fail = rule["fail"]
json.dump(counts, open(counts_file, "w"))
control_file = os.path.join(folder, "control.json")
before = open(control_file).read() if os.path.exists(control_file) else None
if fail:
    control = json.loads(before) if before else {}
    control["fail"] = fail
    open(control_file, "w").write(json.dumps(control))
try:
    sys.exit(subprocess.call([real, *argv]))
finally:
    if fail and before is not None:
        open(control_file, "w").write(before)
'''


class Gh:
    """`fakegh.FakeGitHub` for one test, with the few helpers these tests share."""

    def __init__(self, fake, paper: Path):
        self.fake, self.paper = fake, paper

    def state(self) -> dict:
        return self.fake.state

    def repo(self) -> dict:
        return self.state()["repos"][SLUG]

    def issue(self, number: int) -> dict:
        return next(i for i in self.repo()["issues"] if i.get("number") == number)

    def comments(self) -> list:
        return self.repo()["comments"]

    def set_control(self, fail: str | None) -> None:
        self.fake.control(fail=fail)

    def calls(self) -> list[dict]:
        return self.fake.calls()

    def matching(self, method: str, path_re: str, since: int = 0) -> list[dict]:
        out = []
        for c in self.calls()[since:]:
            r = c.get("request") or {}
            if r.get("method") == method and re.fullmatch(path_re, (r.get("path") or "").lstrip("/")):
                out.append(c)
        return out

    def writes(self, since: int = 0) -> list[dict]:
        return [c for c in self.calls()[since:]
                if (c.get("request") or {}).get("method") in ("POST", "PATCH", "PUT", "DELETE")]

    def fail_rules(self, monkeypatch, tmp_path: Path, rules: list[dict]) -> None:
        """Make chosen requests fail: each rule {"match": regex of "METHOD path", "from": n, "fail": reason}
        fails the n-th matching request and every one after it."""
        wrapper = tmp_path / "failwrap.py"
        wrapper.write_text(FAILWRAP, encoding="utf-8", newline="\n")
        if os.name == "nt":
            launcher = tmp_path / "failwrap.cmd"
            launcher.write_text(f'@"{sys.executable}" "{wrapper}" %*\r\n', encoding="utf-8", newline="")
        else:
            launcher = tmp_path / "failwrap.sh"
            launcher.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{wrapper}" "$@"\n', encoding="utf-8", newline="\n")
            launcher.chmod(0o755)
        monkeypatch.setenv("FAILWRAP_REAL", str(self.fake.launcher))
        monkeypatch.setenv("FAILWRAP_RULES", json.dumps(rules))
        (Path(os.environ["SCRIPTORIUM_FAKE_GH"]) / "failwrap-counts.json").unlink(missing_ok=True)
        monkeypatch.setenv("SCRIPTORIUM_GH", str(launcher))

    def clear_rules(self, monkeypatch) -> None:
        monkeypatch.setenv("FAILWRAP_RULES", "[]")
        monkeypatch.setenv("SCRIPTORIUM_GH", str(self.fake.launcher))


@pytest.fixture
def gh(paper, tmp_path, monkeypatch) -> Gh:
    fakegh = pytest.importorskip("fakegh")
    for k, v in (("user.name", "Lead Author"), ("user.email", "lead@example.org"), ("commit.gpgsign", "false")):
        git(paper, "config", k, v)
    bare = tmp_path / "remote.git"
    bare.mkdir()
    git(bare, "init", "-q", "--bare", "-b", "main")
    fakegh.github_remote(paper, SLUG, bare)
    git(paper, "push", "-q", "-u", "origin", "main")
    (paper / "reviews").mkdir(exist_ok=True)
    fake = fakegh.FakeGitHub(tmp_path / "fakegh")
    fake.activate(monkeypatch)
    fake.add_repo(SLUG, private=True, assignees=[{"login": "jsmith", "name": "John Smith"},
                                                 {"login": "jdoe", "name": "Jane Doe"},
                                                 {"login": "mgarcia", "name": "Maria Garcia"}])
    return Gh(fake, paper)


def new_draft(paper: Path, **kw) -> dict:
    base = {k: v for k, v in draft().items() if k not in ("key", "created", "sha")}
    base.update(kw)
    return issues.save_draft(paper, base)


def three_drafts(paper: Path) -> list[dict]:
    return [new_draft(paper, line=3, comment="First comment.", assignees=["jdoe"]),
            new_draft(paper, line=4, comment="Second comment.", assignees=["jdoe", "mgarcia"]),
            new_draft(paper, line=4, comment="Third comment.", assignees=["mgarcia"])]


def cache_of(paper: Path) -> dict:
    p = ledger.issues_cache_file(reviews(paper))
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else {}


def submitted(gh: Gh) -> list[dict]:
    ds = three_drafts(gh.paper)
    r = issues.submit(gh.paper, [d["key"] for d in ds])
    assert r["failed"] is None
    return ds


# -- preview ---------------------------------------------------------------

def test_preview_counts_people_and_what_will_be_unlinked(gh):
    paper = gh.paper
    a = new_draft(paper, comment="Pushed place.", assignees=["jdoe"])                    # HEAD is on the remote
    (paper / "sections" / "_intro.qmd").write_text(
        "# Introduction {#sec-intro}\n\nChanged on this computer only.\n\nTail.\n", encoding="utf-8", newline="\n")
    b = new_draft(paper, comment="No version of this place.", assignees=["jdoe", "mgarcia"], line=3)
    assert b["sha"] is None
    git(paper, "add", "-A")
    git(paper, "commit", "-q", "-m", "Local only")
    c = new_draft(paper, comment="A version that was never pushed.", assignees=["mgarcia"], line=3)
    assert c["sha"] and c["sha"] != a["sha"]
    mark = len(gh.calls())
    p = issues.preview(paper, [a["key"], b["key"], c["key"]])
    assert p["slug"] == SLUG and p["url"].startswith("https://github.com/") and SLUG in p["url"]
    assert p["private"] is True and p["visibility"] == "private" and p["has_issues"] is True
    assert p["count"] == 3 and p["problems"] == [] and p["unassignable"] == []
    assert p["unlinked"] == 2, "a draft with no sha and a draft whose sha is on no remote branch"
    people = {x["login"]: x for x in p["people"]}
    assert set(people) == {"jdoe", "mgarcia"}
    assert (people["jdoe"]["count"], people["mgarcia"]["count"]) == (2, 2)
    assert people["jdoe"]["name"] in ("Jane Doe", "jdoe", None)
    assert gh.writes(mark) == [], "a preview sends nothing"


def test_preview_lists_only_assignable_people_and_names_the_rest(gh):
    a = new_draft(gh.paper, assignees=["jdoe", "ghost"])
    b = new_draft(gh.paper, assignees=["ghost"], line=4)
    p = issues.preview(gh.paper, [a["key"], b["key"]])
    assert p["unassignable"] == ["ghost"] and p["problems"] == []
    assert [(x["login"], x["count"]) for x in p["people"]] == [("jdoe", 1)]


def test_preview_reports_a_problem_when_issues_are_off_and_submit_raises(gh):
    with gh.fake.edit() as s:
        s["repos"][SLUG]["has_issues"] = False
    a = new_draft(gh.paper)
    p = issues.preview(gh.paper, [a["key"]])
    assert p["has_issues"] is False and p["problems"] and all(isinstance(x, str) and x for x in p["problems"])
    mark = len(gh.calls())
    with pytest.raises(SystemExit) as e:
        issues.submit(gh.paper, [a["key"]])
    assert isinstance(e.value.code, str) and e.value.code
    assert gh.matching("POST", rf"repos/{SLUG}/issues", mark) == []
    assert [d["key"] for d in issues.drafts(gh.paper)] == [a["key"]]
    assert not cache_of(gh.paper).get("issues")


# -- submit ----------------------------------------------------------------

def test_submit_creates_one_issue_per_draft_in_order(gh):
    paper = gh.paper
    ds = three_drafts(paper)
    order = [ds[2]["key"], ds[0]["key"], ds[1]["key"]]
    r = issues.submit(paper, order)
    assert [c["key"] for c in r["created"]] == order
    assert [c["number"] for c in r["created"]] == [1, 2, 3]
    assert r["failed"] is None and r["remaining"] == []
    assert [c["assignees"] for c in r["created"]] == [["mgarcia"], ["jdoe"], ["jdoe", "mgarcia"]]
    assert all(c["dropped"] == [] and c["url"].endswith(f"/issues/{c['number']}") for c in r["created"])
    assert issues.drafts(paper) == [], "a created draft leaves drafts.json"
    cache = cache_of(paper)
    assert cache["slug"] == SLUG and set(cache["issues"]) == {"1", "2", "3"}
    first = cache["issues"]["1"]
    assert first["state"] == "open" and first["assignees"] == ["mgarcia"] and first["number"] == 1
    assert first["meta"]["key"] == ds[2]["key"] and issues.parse_body(first["body"])["key"] == ds[2]["key"]
    assert first["title"] == issues.title_of(ds[2], paper)
    assert len(gh.matching("POST", rf"repos/{SLUG}/issues")) == 3
    assert "scriptorium" in json.dumps(gh.repo()["labels"]), "the label is made when it is missing"
    assert {c["id"] for c in loaded(paper)["comments"]} == {"ISSUE.1", "ISSUE.2", "ISSUE.3"}


def test_submit_links_the_place_only_when_a_remote_branch_has_the_version(gh):
    paper = gh.paper
    linked = new_draft(paper, comment="On the remote.")
    git(paper, "commit", "-q", "--allow-empty", "-m", "Local only")
    unpushed = new_draft(paper, comment="Not on the remote.")
    r = issues.submit(paper, [linked["key"], unpushed["key"]])
    cache = cache_of(paper)["issues"]
    assert f"/blob/{linked['sha']}/sections/_intro.qmd#L3" in cache[str(r["created"][0]["number"])]["body"]
    assert "/blob/" not in cache[str(r["created"][1]["number"])]["body"]


def test_submit_drops_unknown_assignees_and_reports_them(gh):
    a = new_draft(gh.paper, assignees=["jdoe", "ghost"])
    r = issues.submit(gh.paper, [a["key"]])
    assert r["created"][0]["assignees"] == ["jdoe"] and r["created"][0]["dropped"] == ["ghost"]
    assert cache_of(gh.paper)["issues"]["1"]["assignees"] == ["jdoe"]


def test_submit_stops_at_the_first_failure_and_the_rest_stay_drafts(gh, monkeypatch, tmp_path):
    paper = gh.paper
    ds = three_drafts(paper)
    keys = [d["key"] for d in ds]
    gh.fail_rules(monkeypatch, tmp_path, [{"match": rf"POST repos/{SLUG}/issues", "from": 2, "fail": "offline"}])
    r = issues.submit(paper, keys)
    assert [c["key"] for c in r["created"]] == [keys[0]]
    assert r["failed"]["key"] == keys[1] and isinstance(r["failed"]["why"], str) and r["failed"]["why"]
    assert r["remaining"] == [keys[2]], "the drafts not attempted; the failed one is in `failed`"
    assert {d["key"] for d in issues.drafts(paper)} == {keys[1], keys[2]}
    assert set(cache_of(paper)["issues"]) == {"1"}
    assert len(gh.repo()["issues"]) == 1


def test_a_second_submit_after_a_failure_makes_no_duplicate(gh, monkeypatch, tmp_path):
    paper = gh.paper
    ds = three_drafts(paper)
    keys = [d["key"] for d in ds]
    gh.fail_rules(monkeypatch, tmp_path, [{"match": rf"POST repos/{SLUG}/issues", "from": 2, "fail": "offline"}])
    issues.submit(paper, keys)
    gh.clear_rules(monkeypatch)
    r = issues.submit(paper, keys)
    assert r["failed"] is None and [c["key"] for c in r["created"]] == keys
    assert [c["number"] for c in r["created"]] == [1, 2, 3]
    assert len(gh.repo()["issues"]) == 3
    assert issues.drafts(paper) == []


def test_a_draft_already_in_an_issue_is_listed_with_that_issue_and_leaves_the_drafts(gh):
    paper = gh.paper
    ds = submitted(gh)
    issues.save_draft(paper, ds[0])                         # the same key, as a retry would have it
    assert [d["key"] for d in issues.drafts(paper)] == [ds[0]["key"]]
    mark = len(gh.calls())
    r = issues.submit(paper, [ds[0]["key"]])
    assert [(c["key"], c["number"], c["dropped"]) for c in r["created"]] == [(ds[0]["key"], 1, [])]
    assert r["created"][0]["url"].endswith("/issues/1")
    assert gh.matching("POST", rf"repos/{SLUG}/issues", mark) == []
    assert issues.drafts(paper) == [] and len(gh.repo()["issues"]) == 3


# -- sync ------------------------------------------------------------------

def test_sync_builds_the_cache_from_what_is_on_github(gh):
    paper = gh.paper
    submitted(gh)
    gh.fake.add_comment(SLUG, 1, body="I agree.", author="jdoe")
    with gh.fake.edit() as s:
        i = next(i for i in s["repos"][SLUG]["issues"] if i["number"] == 2)
        i["state"], i["state_reason"] = "closed", "completed"
    d = draft(key="444444444444", comment="From someone else.")
    gh.fake.add_issue(SLUG, title="From someone else", body=issues.render_body(d, SLUG, link=False),
                      author="mgarcia", labels=["scriptorium"])
    gh.fake.add_issue(SLUG, title="Not a comment of ours", body="Just a human question.", author="mgarcia")
    gh.fake.add_issue(SLUG, title="A pull request", body="Not an issue.", author="mgarcia", pull_request=True)
    before = snapshot(paper)
    r = issues.sync(paper, reviews(paper))
    assert set(r) >= {"synced", "total", "new", "changed", "pushed", "why"}
    assert r["why"] is None and r["synced"] and r["pushed"] == []
    assert r["new"] == [4], "our issues that were not in the cache; the plain issue and the pull request are not"
    assert sorted(r["changed"]) == [1, 2], "a reply, and a state change"
    cache = cache_of(paper)
    assert "6" not in cache["issues"], "pull requests are left out"
    assert r["total"] == len(cache["issues"])
    rep = cache["issues"]["1"]["replies"]
    assert [(x["author"], x["text"]) for x in rep] == [("jdoe", "I agree.")] and {"id", "date"} <= set(rep[0])
    assert (cache["issues"]["2"]["state"], cache["issues"]["2"]["state_reason"]) == ("closed", "completed")
    assert cache["issues"]["4"]["author"] == "mgarcia"
    added, removed, modified = changed_files(before, snapshot(paper))
    assert not [p for p in added | removed | modified if p.startswith("reviews/")], "sync never touches tracked files"
    data = loaded(paper)
    assert one(data, "ISSUE.2")["status"] == "applied"
    assert [c["id"] for c in data["comments"]] == ["ISSUE.1", "ISSUE.2", "ISSUE.3", "ISSUE.4"]
    again = issues.sync(paper, reviews(paper))
    assert again["new"] == [] and again["changed"] == [] and again["why"] is None


@pytest.mark.parametrize("field, change", [("assignees", ["jdoe"]), ("body", "A body someone else wrote.")])
def test_sync_counts_a_change_to_assignees_or_body(gh, field, change):
    paper = gh.paper
    submitted(gh)
    issues.sync(paper, reviews(paper))
    with gh.fake.edit() as s:
        i = next(i for i in s["repos"][SLUG]["issues"] if i["number"] == 3)
        i[field] = [{"login": x} for x in change] if field == "assignees" else change
    assert issues.sync(paper, reviews(paper))["changed"] == [3]


def test_sync_carries_the_authors_association(gh):
    paper = gh.paper
    submitted(gh)
    with gh.fake.edit() as s:
        next(i for i in s["repos"][SLUG]["issues"] if i["number"] == 2)["author_association"] = "NONE"
    issues.sync(paper, reviews(paper))
    assert cache_of(paper)["issues"]["2"]["association"] == "NONE"
    data = loaded(paper)
    assert one(data, "ISSUE.2")["issue"]["trusted"] is False and one(data, "ISSUE.1")["issue"]["trusted"] is True


@pytest.mark.parametrize("why", ["offline", "signed-out"])
def test_sync_never_raises_when_offline_or_signed_out_and_leaves_the_cache_alone(gh, why):
    paper = gh.paper
    submitted(gh)
    issues.sync(paper, reviews(paper))
    before = snapshot(paper)
    gh.set_control(why)
    r = issues.sync(paper, reviews(paper))
    assert isinstance(r["why"], str) and r["why"]
    assert r["new"] == [] and r["changed"] == [] and r["pushed"] == []
    assert snapshot(paper) == before


def test_sync_says_something_different_for_offline_and_signed_out(gh):
    gh.set_control("offline")
    a = issues.sync(gh.paper, reviews(gh.paper))["why"]
    gh.set_control("signed-out")
    b = issues.sync(gh.paper, reviews(gh.paper))["why"]
    assert a and b and a != b


def test_sync_with_no_cache_yet_never_raises_either(gh):
    gh.set_control("offline")
    r = issues.sync(gh.paper, reviews(gh.paper))
    assert r["why"]
    assert cache_of(gh.paper).get("issues", {}) == {}


def test_reply_posts_an_issue_comment_and_updates_the_cache_itself(gh):
    paper = gh.paper
    submitted(gh)
    mark = len(gh.calls())
    r = issues.reply(paper, "ISSUE.1", "Thanks, will do.")
    assert r["id"] == "ISSUE.1" and r["issue"]["number"] == 1
    assert r["replies"][-1]["text"] == "Thanks, will do." and r["replies"][-1]["author"] == "jsmith"
    posts = gh.matching("POST", rf"repos/{SLUG}/issues/1/comments", mark)
    assert len(posts) == 1 and "Thanks, will do." in json.dumps(posts[0])
    assert "Thanks, will do." in json.dumps(gh.comments())
    replies = cache_of(paper)["issues"]["1"]["replies"]            # no sync in between
    assert replies[-1]["text"] == "Thanks, will do." and replies[-1]["author"] == "jsmith"


def test_assign_replaces_the_assignees_and_updates_the_cache_itself(gh):
    paper = gh.paper
    submitted(gh)
    mark = len(gh.calls())
    r = issues.assign(paper, "ISSUE.1", ["mgarcia"])
    assert r["id"] == "ISSUE.1" and r["issue"]["assignees"] == ["mgarcia"]
    patches = gh.matching("PATCH", rf"repos/{SLUG}/issues/1", mark)
    assert len(patches) == 1 and "mgarcia" in json.dumps(patches[0])
    assert cache_of(paper)["issues"]["1"]["assignees"] == ["mgarcia"]
    issues.assign(paper, "ISSUE.1", ["jdoe", "jsmith"])
    assert sorted(cache_of(paper)["issues"]["1"]["assignees"]) == ["jdoe", "jsmith"]
    issues.sync(paper, reviews(paper))
    assert sorted(cache_of(paper)["issues"]["1"]["assignees"]) == ["jdoe", "jsmith"]


@pytest.mark.parametrize("fail, attr", [("offline", "offline"), ("signed-out", "signed_out")])
def test_reply_and_assign_raise_when_github_cannot_be_reached(gh, fail, attr):
    submitted(gh)
    gh.set_control(fail)
    for call in (lambda: issues.reply(gh.paper, "ISSUE.1", "Hello."),
                 lambda: issues.assign(gh.paper, "ISSUE.1", ["jdoe"])):
        with pytest.raises(SystemExit) as e:
            call()
        assert getattr(e.value, attr) is True
    assert cache_of(gh.paper)["issues"]["1"]["replies"] == []


# -- push_status -----------------------------------------------------------

def decide(gh: Gh, cid: str, status: str, response: str | None = None) -> None:
    ledger.set_fields(reviews(gh.paper), cid, status=status, **({"response": response} if response is not None else {}))


def pending_of(paper: Path, number: int):
    return (read_local(paper).get(str(number)) or {}).get("pending")


def test_push_status_without_post_holds_the_change_and_sends_nothing(gh):
    paper = gh.paper
    submitted(gh)
    issues.sync(paper, reviews(paper))
    decide(gh, "ISSUE.1", "declined", "We keep this wording.")
    mark = len(gh.calls())
    r = issues.push_status(paper, reviews(paper), "ISSUE.1", post=False)
    assert gh.writes(mark) == []
    assert pending_of(paper, 1) == "held"
    assert r["id"] == "ISSUE.1" and r["status"] == "declined"
    assert r["issue"]["pending"] == "held" and r["issue"]["state"] == "open"
    c = one(loaded(paper), "ISSUE.1")
    assert c["status"] == "declined" and c["issue"]["pending"] == "held" and c["issue"]["state"] == "open"
    assert gh.issue(1)["state"] == "open"


@pytest.mark.parametrize("status, reason", [("applied", "completed"), ("answered", "completed"),
                                            ("noted", "completed"), ("declined", "not_planned"),
                                            ("duplicate", "not_planned")])
def test_push_status_post_closes_with_the_right_reason_and_posts_the_response(gh, status, reason):
    paper = gh.paper
    submitted(gh)
    issues.sync(paper, reviews(paper))
    decide(gh, "ISSUE.1", status, "Our answer, in words.")
    r = issues.push_status(paper, reviews(paper), "ISSUE.1", post=True)
    i = gh.issue(1)
    assert (i["state"], i["state_reason"]) == ("closed", reason)
    assert len(gh.comments()) == 1 and "Our answer, in words." in json.dumps(gh.comments())
    assert pending_of(paper, 1) is None
    assert (r["issue"]["state"], r["issue"]["state_reason"], r["issue"]["pending"]) == ("closed", reason, None)
    cached = cache_of(paper)["issues"]["1"]                     # no sync in between
    assert (cached["state"], cached["state_reason"]) == ("closed", reason)
    t = json.loads((round_dir(paper) / "1.json").read_text(encoding="utf-8"))
    assert t["posted"] and {"comment_id", "sha1"} <= set(t["posted"])
    assert gh.issue(2)["state"] == "open"


def test_push_status_with_no_response_closes_without_a_comment(gh):
    paper = gh.paper
    submitted(gh)
    issues.sync(paper, reviews(paper))
    decide(gh, "ISSUE.1", "applied", "")
    issues.push_status(paper, reviews(paper), "ISSUE.1", post=True)
    assert gh.issue(1)["state"] == "closed" and gh.comments() == []


def test_push_status_posts_the_response_once_edits_it_later_and_reopens_for_an_open_status(gh):
    paper = gh.paper
    submitted(gh)
    issues.sync(paper, reviews(paper))
    decide(gh, "ISSUE.1", "declined", "First answer.")
    issues.push_status(paper, reviews(paper), "ISSUE.1", post=True)
    assert len(gh.comments()) == 1
    mark = len(gh.calls())
    issues.push_status(paper, reviews(paper), "ISSUE.1", post=True)                 # nothing new to say
    assert len(gh.comments()) == 1
    assert gh.matching("POST", rf"repos/{SLUG}/issues/1/comments", mark) == []
    decide(gh, "ISSUE.1", "partial")                                               # any non-closed status reopens
    r = issues.push_status(paper, reviews(paper), "ISSUE.1", post=True)
    assert gh.issue(1)["state"] == "open" and len(gh.comments()) == 1
    assert r["issue"]["state"] == "open" and cache_of(paper)["issues"]["1"]["state"] == "open"
    mark = len(gh.calls())
    decide(gh, "ISSUE.1", "applied", "Revised answer.")
    issues.push_status(paper, reviews(paper), "ISSUE.1", post=True)
    i = gh.issue(1)
    assert (i["state"], i["state_reason"]) == ("closed", "completed")
    assert len(gh.comments()) == 1, "the posted comment is edited, not repeated"
    assert "Revised answer." in json.dumps(gh.comments()) and "First answer." not in json.dumps(gh.comments())
    assert gh.matching("PATCH", rf"repos/{SLUG}/issues/comments/\d+", mark)
    assert gh.matching("POST", rf"repos/{SLUG}/issues/1/comments", mark) == []


def test_a_failed_post_sets_retry_and_why_and_sync_retries_it_but_never_sends_a_held_one(gh):
    paper = gh.paper
    submitted(gh)
    issues.sync(paper, reviews(paper))
    decide(gh, "ISSUE.1", "applied", "Done.")
    decide(gh, "ISSUE.2", "declined", "No.")
    issues.push_status(paper, reviews(paper), "ISSUE.2", post=False)
    gh.set_control("offline")
    r = issues.push_status(paper, reviews(paper), "ISSUE.1", post=True)          # does not raise
    assert r["id"] == "ISSUE.1" and r["issue"]["pending"] == "retry"
    assert isinstance(r["issue"]["pending_why"], str) and r["issue"]["pending_why"]
    assert pending_of(paper, 1) == "retry" and pending_of(paper, 2) == "held"
    assert read_local(paper)["1"]["pending_why"] == r["issue"]["pending_why"]
    assert one(loaded(paper), "ISSUE.1")["issue"]["pending_why"] == r["issue"]["pending_why"]
    assert gh.issue(1)["state"] == "open"
    gh.set_control(None)
    r = issues.sync(paper, reviews(paper))
    assert r["pushed"] == [1] and r["why"] is None
    assert gh.issue(1)["state"] == "closed" and "Done." in json.dumps(gh.comments())
    assert pending_of(paper, 1) is None
    assert one(loaded(paper), "ISSUE.1")["issue"]["pending_why"] is None
    assert gh.issue(2)["state"] == "open" and pending_of(paper, 2) == "held"
    again = issues.sync(paper, reviews(paper))
    assert again["pushed"] == [] and gh.issue(2)["state"] == "open"
    shown = one(loaded(paper), "ISSUE.2")
    assert shown["status"] == "declined" and shown["issue"]["pending"] == "held"


def test_a_response_written_without_a_status_change_sets_no_pending(gh):
    paper = gh.paper
    submitted(gh)
    issues.sync(paper, reviews(paper))
    ledger.set_fields(reviews(paper), "ISSUE.1", response="Working on it.")
    assert pending_of(paper, 1) is None
    assert one(loaded(paper), "ISSUE.1")["issue"]["pending"] is None

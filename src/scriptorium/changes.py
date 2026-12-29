"""What was changed for each review comment, and whether that change still stands.

A comment in the ledger can carry `changes`: the words that were taken out and
the words that were put in for it, each with a little of the text around it.
They are kept as text, not as commits, because the author's work is often not
committed and checkpoints are pruned.

From those records and the paper as it is now, this module answers:

- does a comment's change still stand, was it edited later, or is it gone;
- which other comment's change replaced it;
- which passages more than one comment has touched (the overlaps of a round);
- would an edit that is about to be made rewrite text changed for another comment;
- which changes since the baseline are not tied to any comment yet.

The comparisons are of words, not lines, and ignore how the text is wrapped: a
paragraph may be one long line, and two comments may each change a few of its
words without either replacing the other.
"""

from __future__ import annotations

import hashlib
import re
import secrets
from datetime import datetime, timezone
from difflib import SequenceMatcher
from pathlib import Path

from rapidfuzz import fuzz

from . import ledger as L
from ._fs import rel_posix

CONTEXT = 60                      # letters of the text kept on each side of a change
# The paper's prose. Not the .bib: a refresh from Zotero rewrites entries no comment asked for.
TEXT_SUFFIXES = (".qmd", ".md", ".tex", ".rmd")
LARGEST = 4000                    # letters: a turn's change longer than this is not kept as a comment's change
BASELINE_REF = "refs/scriptorium/baseline"
# White space, a number with its decimals (1.1 is one word, so a changed digit is a changed number),
# a word with its hyphens and apostrophes, or one other character.
TOKEN = re.compile(r"\s+|\d+(?:[.,]\d+)+|\w+(?:[-'\u2019]\w+)*|[^\w\s]")
SPACE = re.compile(r"\s+")

STANDS = 65     # how alike the text around a found change must be to its record
PUT_BACK = 85   # how alike the text must be to "the deleted words are back"


# ---------------------------------------------------------------------------
# Text
# ---------------------------------------------------------------------------

def squash(text: str | None) -> str:
    """The text with every run of white space as one space, none at the ends."""
    return " ".join((text or "").split())


def squash_map(text: str) -> tuple[str, list[int]]:
    """`text` with every run of white space as one space, and for each character
    of the result its offset in `text` (with one more entry, for the end)."""
    out: list[str] = []
    at: list[int] = []
    space = False
    for i, ch in enumerate(text):
        if ch.isspace():
            if not space:
                out.append(" ")
                at.append(i)
            space = True
        else:
            out.append(ch)
            at.append(i)
            space = False
    at.append(len(text))
    return "".join(out), at


def line_of(text: str, offset: int) -> int:
    return text.count("\n", 0, max(0, offset)) + 1


def now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def is_text(path: str) -> bool:
    return path.lower().endswith(TEXT_SUFFIXES)


# ---------------------------------------------------------------------------
# The changes between two versions of a file, word by word
# ---------------------------------------------------------------------------

def _tokens(text: str, start: int, end: int) -> list[tuple[str, int]]:
    return [(m.group(), m.start()) for m in TOKEN.finditer(text, start, end)]


def _key(token: str) -> str:
    return " " if token.isspace() else token


def spans(old: str, new: str, gap: int = 2) -> list[dict]:
    """The changes from `old` to `new`, each as the words taken out and the words
    put in: `{old, new, before, after, line, old_start, old_end, new_start, new_end}`.

    `before` and `after` are the text on each side of the change in `new`, white
    space collapsed. Changes with at most `gap` unchanged words between them are
    one change. A difference of white space alone (a rewrap) is no change."""
    if old == new:
        return []
    a_lines, b_lines = old.splitlines(keepends=True), new.splitlines(keepends=True)
    a_at, b_at = [0], [0]
    for line in a_lines:
        a_at.append(a_at[-1] + len(line))
    for line in b_lines:
        b_at.append(b_at[-1] + len(line))
    out: list[dict] = []
    # Lines first, so that a long paper costs little; then words, inside the lines that differ.
    for tag, i1, i2, j1, j2 in SequenceMatcher(None, a_lines, b_lines, autojunk=False).get_opcodes():
        if tag != "equal":
            out += _word_spans(old, a_at[i1], a_at[i2], new, b_at[j1], b_at[j2], gap)
    return out


def _open(text: str) -> int:
    """How many brackets `text` opens and does not close (negative: closes without opening)."""
    return sum(text.count(c) for c in "([{") - sum(text.count(c) for c in ")]}")


def _word_spans(old: str, a0: int, a1: int, new: str, b0: int, b1: int, gap: int) -> list[dict]:
    ta, tb = _tokens(old, a0, a1), _tokens(new, b0, b1)
    ka, kb = [_key(t) for t, _ in ta], [_key(t) for t, _ in tb]
    groups: list[list[int]] = []
    for tag, i1, i2, j1, j2 in SequenceMatcher(None, ka, kb, autojunk=False).get_opcodes():
        if tag == "equal":
            continue
        if groups and sum(1 for k in ka[groups[-1][1]:i1] if k != " ") <= gap:
            groups[-1][1], groups[-1][3] = i2, j2
        else:
            groups.append([i1, i2, j1, j2])
    out = []
    for i1, i2, j1, j2 in groups:
        while i1 < i2 and ka[i1] == " ":
            i1 += 1
        while i2 > i1 and ka[i2 - 1] == " ":
            i2 -= 1
        while j1 < j2 and kb[j1] == " ":
            j1 += 1
        while j2 > j1 and kb[j2 - 1] == " ":
            j2 -= 1
        os_ = ta[i1][1] if i1 < len(ta) else a1
        oe = ta[i2 - 1][1] + len(ta[i2 - 1][0]) if i2 > i1 else os_
        ns = tb[j1][1] if j1 < len(tb) else b1
        ne = tb[j2 - 1][1] + len(tb[j2 - 1][0]) if j2 > j1 else ns
        if squash(old[os_:oe]) == squash(new[ns:ne]):
            continue
        # "(n = 42)" replaced by "(Table 2)" differs up to the last bracket, which both share: a change
        # shown as "(n = 42" reads as a mistake. Take a shared bracket in when it closes one inside.
        while oe < a1 and ne < b1 and old[oe] == new[ne] and old[oe] in ")]}" \
                and (_open(old[os_:oe]) > 0 or _open(new[ns:ne]) > 0):
            oe, ne = oe + 1, ne + 1
        while os_ > a0 and ns > b0 and old[os_ - 1] == new[ns - 1] and old[os_ - 1] in "([{" \
                and (_open(old[os_:oe]) < 0 or _open(new[ns:ne]) < 0):
            os_, ns = os_ - 1, ns - 1
        out.append({
            "old": old[os_:oe], "new": new[ns:ne],
            "before": SPACE.sub(" ", new[max(0, ns - 4 * CONTEXT):ns])[-CONTEXT:],
            "after": SPACE.sub(" ", new[ne:ne + 4 * CONTEXT])[:CONTEXT],
            "line": line_of(new, ns),
            "old_start": os_, "old_end": oe, "new_start": ns, "new_end": ne,
        })
    return out


# ---------------------------------------------------------------------------
# Does a recorded change still stand?
# ---------------------------------------------------------------------------

def _around(s: str, p0: int, p1: int, before: str, after: str) -> float:
    """How alike the text on each side of s[p0:p1] is to the recorded sides, 0 to 100.
    One side that matches well is enough: a change at the start of a paragraph that
    was moved has new text before it and the same text after it."""
    sides = []
    if before:
        sides.append(fuzz.ratio(before, s[max(0, p0 - len(before)):p0]))
    if after:
        sides.append(fuzz.ratio(after, s[p1:p1 + len(after)]))
    if not sides:
        return 100.0
    return max(sum(sides) / len(sides), max(sides) - 10)


SENTENCE_END = re.compile(r"[.!?]\s")


def _sentence_is_there(before: str, after: str, s: str, whole: float) -> bool:
    """The sentence a change was made in is still in `s`, going by the recorded text
    on each side that belongs to that sentence. (The text beyond the sentence does
    not count: when a paragraph is deleted, its neighbours are still there.)"""
    ends = [m.end() for m in SENTENCE_END.finditer(before)]
    own_before = before[ends[-1]:] if ends else before
    end = SENTENCE_END.search(after + " ")
    own_after = after[:end.start()] if end else after
    own = max((own_before, own_after), key=lambda t: len(t.strip()))
    if len(own.strip()) < 15:
        return whole >= 60   # too little of the sentence was recorded to go by
    return fuzz.partial_ratio(own.strip(), s) >= 75


def _found(text: str, at: list[int], p0: int, p1: int, state: str) -> dict:
    start = at[min(p0, len(at) - 1)]
    end = at[p1 - 1] + 1 if p1 > p0 else start
    return {"state": state, "line": line_of(text, start), "start": start, "end": end}


def state(record: dict, text: str | None) -> dict:
    """Whether the change `record` made is still in `text`, its file as it is now:
    `{state, line, start, end}` with state "stands", "edited" (the place is there,
    the change is not as it was made) or "gone" (the passage is not there).

    When in doubt it says "edited": telling the author a change stands when it
    does not is the worse mistake."""
    nowhere = {"state": "gone", "line": None, "start": None, "end": None}
    if text is None:
        return nowhere
    s, at = squash_map(text)
    old, new = squash(record.get("old")), squash(record.get("new"))
    before, after = record.get("before") or "", record.get("after") or ""

    if new:
        hits = []
        p = s.find(new)
        while p != -1:
            hits.append((_around(s, p, p + len(new), before, after), p))
            p = s.find(new, p + 1)
        if hits:
            score, p = max(hits, key=lambda h: (h[0], -h[1]))
            # Long words found once are the change itself, whatever is around them now.
            if score >= STANDS or (len(hits) == 1 and len(new) >= 25):
                return _found(text, at, p, p + len(new), "stands")
        where = fuzz.partial_ratio_alignment(before + new + after, s)
        if where is not None and s and _sentence_is_there(before, after, s, where.score):
            p = min(where.dest_start + len(before), len(s))
            return _found(text, at, p, p, "edited")
        return nowhere

    # Words were taken out and nothing put in: it stands while they stay out.
    if not old:
        return nowhere
    joined = (before.rstrip() + " " + after.lstrip()) if (before.endswith(" ") or after.startswith(" ")) else before + after
    back = fuzz.partial_ratio_alignment(before + old + after, s)
    out = fuzz.partial_ratio_alignment(joined, s) if joined.strip() else None
    if back is not None and back.score >= PUT_BACK and (out is None or back.score > out.score):
        p = min(back.dest_start + len(before), len(s))
        return _found(text, at, p, p, "edited")
    if out is not None and out.score >= STANDS:
        p = min(out.dest_start + len(before.rstrip()), len(s))
        return _found(text, at, p, p, "stands")
    if len(old) >= 15 and old not in s:
        return {"state": "stands", "line": None, "start": None, "end": None}
    for side in (before, after):
        if len(side) >= 15 and fuzz.partial_ratio(side, s) >= 80:
            return {"state": "edited", "line": None, "start": None, "end": None}
    return nowhere


def editor_position(st: dict, text: str | None) -> dict:
    """CodeMirror uses UTF-16 offsets and a half-open range. Never persist these offsets."""
    start, end = st["start"], st["end"]
    if text is None or start is None or end is None:
        return {"line": None, "end_line": None, "from": None, "to": None}
    def units(value: str) -> int:
        return len(value.encode("utf-16-le", errors="surrogatepass")) // 2

    pos = units(text[:start])
    return {"line": st["line"], "end_line": line_of(text, max(start, end - 1)),
            "from": pos, "to": pos + units(text[start:end])}


def _same_place(a: dict, b: dict) -> bool:
    """The text around two changes is the same passage."""
    return max(fuzz.partial_ratio(a.get("before") or "", b.get("before") or ""),
               fuzz.partial_ratio(a.get("after") or "", b.get("after") or "")) >= 60


def replaced_by(record: dict, later: list[dict]) -> dict | None:
    """The first of `later` (records made after `record`, in its file) that changed
    the words `record` put in, or put back the words it took out."""
    mine = squash(record.get("new"))
    for other in sorted(later, key=lambda r: r.get("at") or ""):
        if mine:
            theirs = squash(other.get("old"))
        else:
            mine_out, theirs = squash(record.get("old")), squash(other.get("new"))
            if not mine_out or not theirs or fuzz.partial_ratio(mine_out, theirs) < 80:
                continue
            if min(len(mine_out), len(theirs)) >= 12 or _same_place(record, other):
                return other
            continue
        if not theirs or min(len(mine), len(theirs)) < 3 or fuzz.partial_ratio(mine, theirs) < 80:
            continue
        if min(len(mine), len(theirs)) >= 12 or _same_place(record, other):
            return other
    return None


# ---------------------------------------------------------------------------
# The records in the ledger
# ---------------------------------------------------------------------------

def _buffer_text(file: str, buffers: dict[str, str] | None) -> str | None:
    if buffers:
        if file in buffers:
            return buffers[file]
        return next((text for path, text in buffers.items() if rel_posix(path) == file), None)
    return None


def _read(path: str | Path, buffers: dict[str, str] | None = None) -> str | None:
    file = rel_posix(path)
    text = _buffer_text(file, buffers)
    if text is not None:
        return text
    try:
        return Path(file).read_text(errors="replace", encoding="utf-8")
    except OSError:
        return None


def all_records(reviews_dir: Path) -> list[tuple[dict, dict]]:
    """Every recorded change with its comment, oldest first, with normalized ledger paths."""
    out = [(c, r) for _, _, c in L.all_comments(reviews_dir) for r in c.get("changes") or []]
    return sorted(out, key=lambda cr: cr[1].get("at") or "")


def add_records(reviews_dir: Path, cid: str, found: list[dict], *, by: str, turn: str | None = None) -> list[dict]:
    """Record `found` (as `spans` gives them, each with its `file`) as changes made
    for comment `cid`. One the comment already has is not recorded twice."""
    rd, data, c = L.locate_id(reviews_dir, cid)
    def identity(r: dict) -> tuple:
        return (rel_posix(r["file"]), squash(r.get("old")), squash(r.get("new")),
                squash(r.get("before")), squash(r.get("after")))

    have = {identity(r) for r in c.get("changes") or []}
    added = []
    for f in found:
        file = rel_posix(f["file"])
        key = identity(f)
        if key in have or not (key[1] or key[2]):
            continue
        have.add(key)
        added.append({"id": secrets.token_hex(3), "file": file, "old": f.get("old") or "", "new": f.get("new") or "",
                      "before": f.get("before") or "", "after": f.get("after") or "",
                      "at": now(), "by": by, "turn": turn})
    if added:
        c.setdefault("changes", []).extend(added)
        L.save(rd, data)
    return added


def record_edit(reviews_dir: Path, cid: str, file: str, old_text: str | None, new_text: str | None, *,
                by: str, turn: str | None = None) -> list[dict]:
    """Record what going from `old_text` to `new_text` changed in `file`, for comment `cid`."""
    found = [{**s, "file": file} for s in spans(old_text or "", new_text or "")]
    return add_records(reviews_dir, cid, found, by=by, turn=turn)


def forget(reviews_dir: Path, *, cid: str | None = None, record: str | None = None, turn: str | None = None,
           files: list[str] | None = None) -> int:
    """Drop recorded changes: one (`cid` and `record`), or those a turn made (in
    `files` only, when given). Returns how many."""
    only = None if files is None else {rel_posix(f) for f in files}
    dropped = 0
    for rd in L.rounds(reviews_dir):
        data = L.load(rd)
        touched = False
        for c in data["comments"]:
            if cid and c["id"].lower() != cid.lower():
                continue
            keep = [r for r in c.get("changes") or []
                    if not ((record and r.get("id") == record)
                            or (turn and r.get("turn") == turn and (only is None or r["file"] in only)))]
            if len(keep) != len(c.get("changes") or []):
                dropped += len(c["changes"]) - len(keep)
                c["changes"] = keep
                touched = True
        if touched:
            L.save(rd, data)
    return dropped


# ---------------------------------------------------------------------------
# Each comment's change, as it is now
# ---------------------------------------------------------------------------

def states(reviews_dir: Path, buffers: dict[str, str] | None = None) -> dict[str, dict]:
    """For every comment with recorded changes: `{state, by, records}`.

    `records` are the comment's changes, each with its `state`, its `line` now and
    `replaced_by` (the ID of the comment whose change replaced it, if one did). A
    change the comment's own later change took the place of has state "revised"
    and does not count below.
    `state` is "stands" when every change stands, "gone" when none of the passages
    is there any more, otherwise "edited"; `by` lists the comments that replaced any."""
    records = all_records(reviews_dir)
    texts: dict[str, str | None] = {}
    out: dict[str, dict] = {}
    for c, r in records:
        if r["file"] not in texts:
            texts[r["file"]] = _read(r["file"], buffers)
        st = state(r, texts[r["file"]])
        kind, other = st["state"], None
        if kind != "stands":
            later = [(c2, r2) for c2, r2 in records
                     if r2 is not r and r2["file"] == r["file"] and (r2.get("at") or "") >= (r.get("at") or "")]
            if replaced_by(r, [r2 for c2, r2 in later if c2["id"] == c["id"]]):
                kind = "revised"   # the comment's own later change took its place: nothing to tell the author
            else:
                hit = replaced_by(r, [r2 for c2, r2 in later if c2["id"] != c["id"]])
                other = next((c2["id"] for c2, r2 in later if r2 is hit), None) if hit else None
        entry = out.setdefault(c["id"], {"state": "stands", "by": [], "records": []})
        entry["records"].append({**r, **editor_position(st, texts[r["file"]]), "state": kind, "replaced_by": other})
        if other and other not in entry["by"]:
            entry["by"].append(other)
    for entry in out.values():
        kinds = {r["state"] for r in entry["records"]} - {"revised"}
        entry["state"] = "stands" if kinds <= {"stands"} else "gone" if kinds == {"gone"} and not entry["by"] else "edited"
    return out


def note(cid: str, entry: dict | None) -> str:
    """A sentence for the response to comment `cid`, when its change was replaced:
    it names the comment the later change was made for and leaves the reason to the author."""
    if not entry or entry["state"] == "stands":
        return ""
    by = entry.get("by") or []
    if not by:
        return "This passage was revised again later."
    names = by[0] if len(by) == 1 else ", ".join(by[:-1]) + " and " + by[-1]
    return f"This passage was revised again later, in response to {'comment' if len(by) == 1 else 'comments'} {names}."


def layers(reviews_dir: Path, cid: str, record: str | None = None,
           buffers: dict[str, str] | None = None) -> list[dict]:
    """A passage layer by layer, oldest first: the text before the first recorded change to it,
    then the text after each change that took the place of the one before, whichever comment
    each was made for. The passage is the one `record` (a record of comment `cid`) changed;
    without `record`, the comment's first change that no longer stands, else its first.

    Each layer is `{comment, record, at, by, file, text, old, new, state, line}`: `text` is the
    passage as it read then (a little context, the words, a little context), `state` and `line`
    say whether that layer's words are in the text now and where. The first layer has no
    comment: its `new` is the words before any change."""
    records = all_records(reviews_dir)
    mine = [r for c, r in records if c["id"] == cid]
    if not mine:
        return []
    texts: dict[str, str | None] = {}

    def text_of(file: str) -> str | None:
        if file not in texts:
            texts[file] = _read(file, buffers)
        return texts[file]

    if record:
        target = next((r for r in mine if r.get("id") == record), None)
        if target is None:
            raise SystemExit(f"{cid} has no recorded change {record}")
    else:
        target = next((r for r in mine if state(r, text_of(r["file"]))["state"] != "stands"), mine[0])
    same = [(c, r) for c, r in records if r["file"] == target["file"]]
    owner = {id(r): c["id"] for c, r in same}

    def later_than(r: dict) -> list[dict]:
        return [o for _, o in same if o is not r and (o.get("at") or "") >= (r.get("at") or "")]

    chain = [target]
    cur = target
    while True:                     # the changes that took the place of this one, in turn
        nxt = replaced_by(cur, later_than(cur))
        if nxt is None or any(nxt is r for r in chain):
            break
        chain.append(nxt)
        cur = nxt
    cur = target
    while True:                     # and the ones this one took the place of
        prev = next((p for _, p in reversed(same)
                     if p is not cur and not any(p is r for r in chain)
                     and (p.get("at") or "") <= (cur.get("at") or "")
                     and replaced_by(p, later_than(p)) is cur), None)
        if prev is None:
            break
        chain.insert(0, prev)
        cur = prev

    first = chain[0]
    out = [{"comment": None, "record": None, "at": None, "by": None, "file": first["file"],
            "text": first.get("before", "") + first.get("old", "") + first.get("after", ""),
            "old": "", "new": first.get("old", ""), "state": None, "line": None}]
    for r in chain:
        st = state(r, text_of(r["file"]))
        out.append({"comment": owner.get(id(r)), "record": r.get("id"), "at": r.get("at"), "by": r.get("by"),
                    "file": r["file"], "text": r.get("before", "") + r.get("new", "") + r.get("after", ""),
                    "old": r.get("old", ""), "new": r.get("new", ""), "state": st["state"], "line": st["line"]})
    return out


def touching(reviews_dir: Path, file: str, before: str, after: str, *, but: str | None = None) -> list[dict]:
    """The comments whose standing changes an edit of `file` from `before` to
    `after` would rewrite, each once: `{id, reviewer, response, old, new}`.
    `but` is the comment the edit is being made for, which is not reported."""
    file = rel_posix(file)
    edits = spans(before, after)
    if not edits:
        return []
    out: dict[str, dict] = {}
    for c, r in all_records(reviews_dir):
        if r["file"] != file or (but and c["id"].lower() == but.lower()) or c["id"] in out:
            continue
        st = state(r, before)
        if st["state"] != "stands" or st["start"] is None:
            continue
        for e in edits:
            a0, a1 = e["old_start"], e["old_end"]
            # Words inside the change taken out or replaced, or words put in the middle of it.
            hit = (a0 < st["end"] and a1 > st["start"]) if a1 > a0 else (st["start"] < a0 < st["end"])
            if hit:
                out[c["id"]] = {"id": c["id"], "reviewer": c.get("author") or "", "response": c.get("response") or "",
                                "old": r["old"], "new": r["new"]}
                break
    return list(out.values())


def turn_touched(repo: Path, reviews_dir: Path, before: str, after: str, *, but: str | None = None,
                 skip: tuple[str, ...] = ()) -> list[dict]:
    """The comments whose standing changes a turn rewrote, worked out after it from its two
    checkpoints: as `touching`, each once, with the `file`. For an assistant that edits without
    asking, where there was no moment before the edit to warn in."""
    from . import history
    out: list[dict] = []
    seen: set[str] = set()
    for f in history.changed(repo, before, after, skip=skip):
        path = f["path"]
        if f.get("binary") or f.get("state") != "modified" or not is_text(path):
            continue
        old, new = history.text_at(repo, before, path), history.text_at(repo, after, path)
        if old is None or new is None:
            continue
        for t in touching(reviews_dir, path, old, new, but=but):
            if t["id"] not in seen:
                seen.add(t["id"])
                out.append({**t, "file": path})
    return out


def overlaps(reviews_dir: Path, round_filter: str | None = None, buffers: dict[str, str] | None = None) -> list[dict]:
    """The passages more than one comment has to do with, in document order. Each is
    `{kind, file, line, comments, replaced, by, text}` with kind

    - "replaced": the change made for `replaced` was changed again for `by`;
    - "together": the comments' changes both stand in one paragraph;
    - "conflict": triage linked the comments as conflicting, and nothing above says how it went.

    With `round_filter`, only passages a comment of that round is part of."""
    st = states(reviews_dir, buffers)
    comments = {c["id"]: (data["round"]["prefix"], rd.name, c) for rd, data, c in L.all_comments(reviews_dir)}
    out: list[dict] = []
    seen: set[frozenset] = set()

    def excerpt(r: dict) -> str:
        return squash(r.get("new") or r.get("old"))[:80]

    for cid, entry in st.items():
        for r in entry["records"]:
            other = r.get("replaced_by")
            if not other or frozenset((cid, other)) in seen:
                continue
            seen.add(frozenset((cid, other)))
            theirs = next((x for x in st.get(other, {}).get("records", []) if x["file"] == r["file"] and x.get("line")), None)
            out.append({"kind": "replaced", "file": r["file"], "line": (theirs or r).get("line"), "comments": [cid, other],
                        "replaced": cid, "by": other, "text": excerpt(theirs or r)})

    # Changes that both stand in one paragraph.
    places: dict[tuple[str, int], dict[str, dict]] = {}
    for cid, entry in st.items():
        for r in entry["records"]:
            if r["state"] == "stands" and r.get("line"):
                first, _ = _paragraph(r["file"], r["line"], buffers)
                places.setdefault((r["file"], first), {}).setdefault(cid, r)
    for (file, _), by_comment in places.items():
        ids = sorted(by_comment)
        if len(ids) < 2 or any(frozenset(pair) in seen for pair in _pairs(ids)):
            continue
        seen.update(frozenset(pair) for pair in _pairs(ids))
        first = min(by_comment.values(), key=lambda r: r["line"])
        out.append({"kind": "together", "file": file, "line": first["line"], "comments": ids,
                    "replaced": None, "by": None, "text": excerpt(first)})

    for cid, (_, _, c) in comments.items():
        for other in (c.get("links") or {}).get("conflicts") or []:
            if other not in comments or frozenset((cid, other)) in seen:
                continue
            seen.add(frozenset((cid, other)))
            file, line = L.where(c)
            out.append({"kind": "conflict", "file": file, "line": line, "comments": sorted((cid, other)),
                        "replaced": None, "by": None, "text": squash(c.get("quote"))[:80]})

    if round_filter:
        out = [o for o in out if any(round_filter in comments[i][:2] for i in o["comments"] if i in comments)]
    files = L.source_files()
    return sorted(out, key=lambda o: (L.file_rank(o["file"] or "", files), o["file"] or "", o["line"] or 0))


def _pairs(ids: list[str]) -> list[tuple[str, str]]:
    return [(a, b) for i, a in enumerate(ids) for b in ids[i + 1:]]


def _paragraph(file: str, line: int, buffers: dict[str, str] | None) -> tuple[int, int]:
    text = _read(file, buffers)
    if text is None:
        return (line, line)
    lines = text.splitlines()
    if not 0 < line <= len(lines):
        return (line, line)
    lo = hi = line
    while lo > 1 and lines[lo - 2].strip():
        lo -= 1
    while hi < len(lines) and lines[hi].strip():
        hi += 1
    return (lo, hi)


# ---------------------------------------------------------------------------
# Changes not tied to a comment yet
# ---------------------------------------------------------------------------
#
# The baseline is a checkpoint of the paper from when the author last had nothing
# left to tie to a comment (or first opened the paper with this feature). What
# differs between it and the paper now, less what the records since explain, is
# what the author is offered when a comment is marked applied.

def baseline(repo: Path) -> str | None:
    from . import history
    return history.git(repo, "rev-parse", "-q", "--verify", BASELINE_REF, check=False) or None


def set_baseline(repo: Path) -> str:
    """Move the baseline to the paper as it is now. Returns the checkpoint's id."""
    from . import history
    cp = history.checkpoint(repo, kind="baseline", label="Nothing left to tie to a comment")
    history.git(repo, "update-ref", BASELINE_REF, cp["commit"])
    return cp["id"]


def ensure_baseline(repo: Path) -> str:
    """The baseline's commit, set to the paper as it is now when there is none yet."""
    if not baseline(repo):
        set_baseline(repo)
    return baseline(repo) or ""


def _layered(old: str, earlier: list[dict]) -> str:
    """`old` (text of the baseline) as it stood after the `earlier` recorded changes
    to it, so that a change made on top of another names the words it replaced."""
    text = squash(old)
    for r in earlier:
        was, became = squash(r.get("old")), squash(r.get("new"))
        if was and was in text and was != became:
            text = text.replace(was, became, 1)
    return text


def candidates(repo: Path, reviews_dir: Path, cid: str | None = None, buffers: dict[str, str] | None = None) -> list[dict]:
    """The changes since the baseline that no recorded change accounts for, in
    document order: `{key, file, line, old, new, before, after, near, touches}`.

    `old` is the text the change replaced, as it stood after any recorded change
    under it. `near` says the change is in the paragraph comment `cid` is about;
    `touches` lists comments whose recorded changes it overlaps without being
    one of them."""
    from . import history
    base = baseline(repo)
    if not base:
        return []
    since = datetime.fromtimestamp(int(history.git(repo, "log", "-1", "--format=%ct", base)), timezone.utc)
    since_text = since.strftime("%Y-%m-%dT%H:%M:%SZ")
    protect = _relative(reviews_dir, repo)
    records = [(c, r) for c, r in all_records(reviews_dir) if (r.get("at") or "") >= since_text]
    near_file, near_lines = None, (0, 0)
    if cid:
        _, _, c = L.locate_id(reviews_dir, cid)
        file, line = L.where(c)
        if file and line:
            near_file, near_lines = file, _paragraph(file, line, buffers)

    out = []
    for ch in history.changed(repo, base, None, skip=(protect,) if protect else ()):
        path = rel_posix(ch["path"])
        if not is_text(path) or ch.get("binary"):
            continue
        was = history.text_at(repo, base, path) or ""
        is_now = _buffer_text(path, buffers)
        if is_now is None:
            is_now = _read(repo / path) or ""
        mine = [(c, r) for c, r in records if r["file"] == path]
        standing = [(c, r, st) for c, r in mine if (st := state(r, is_now))["state"] == "stands"]
        for sp in spans(was, is_now):
            layered = _layered(sp["old"], [r for _, r in mine])
            covered: set[int] = set()
            touches: list[str] = []
            explained = False
            for c, r, st in standing:
                if not sp["new"]:
                    # Words taken out: a record that took the same words out, at this place, explains it.
                    if not squash(r["new"]) and squash(r["old"]) in (squash(sp["old"]), layered) \
                            and (st["start"] is None or abs(st["start"] - sp["new_start"]) <= 3):
                        explained = True
                        break
                    continue
                if st["start"] is None:
                    continue
                lo, hi = max(st["start"], sp["new_start"]), min(st["end"], sp["new_end"])
                if lo < hi:
                    covered.update(range(lo, hi))
                    if c["id"] not in touches:
                        touches.append(c["id"])
            # Words put in: explained when recorded changes that stand cover every one of them.
            if explained or (sp["new"] and all(i in covered for i in range(sp["new_start"], sp["new_end"])
                                               if not is_now[i].isspace())):
                continue
            # Separate identical replacements in different passages on the checklist.
            key = hashlib.sha1(f"{path}\0{sp['new_start']}\0{squash(sp['old'])}\0{squash(sp['new'])}".encode()).hexdigest()[:12]
            out.append({"key": key, "file": path, "line": sp["line"],
                        "old": layered if layered != squash(sp["old"]) else sp["old"], "new": sp["new"],
                        "before": sp["before"], "after": sp["after"],
                        "near": bool(near_file == path and near_lines[0] - 1 <= sp["line"] <= near_lines[1] + 1),
                        "touches": [t for t in touches if not cid or t.lower() != cid.lower()]})
    files = L.source_files()
    return sorted(out, key=lambda o: (L.file_rank(o["file"], files), o["file"], o["line"]))


def attribute(repo: Path, reviews_dir: Path, cid: str, keys: list[str], *, by: str = "hand",
              buffers: dict[str, str] | None = None) -> dict:
    """Tie the candidates with `keys` to comment `cid`. When none is left afterwards,
    the baseline moves to now. Returns `{added, left}`."""
    picked = [c for c in candidates(repo, reviews_dir, cid, buffers) if c["key"] in set(keys)]
    added = add_records(reviews_dir, cid, picked, by=by)
    left = candidates(repo, reviews_dir, cid, buffers)
    if not left:
        set_baseline(repo)
    return {"added": added, "left": len(left)}


def _relative(path: Path, repo: Path) -> str | None:
    try:
        return path.resolve().relative_to(repo.resolve()).as_posix()
    except ValueError:
        return None


def record_turn(repo: Path, reviews_dir: Path, cid: str, before: str, after: str, *, by: str, turn: str) -> list[dict]:
    """Record, for comment `cid`, what the paper's text files changed between two checkpoints."""
    from . import history
    protect = _relative(reviews_dir, repo)
    added: list[dict] = []
    for ch in history.changed(repo, before, after, skip=(protect,) if protect else ()):
        if is_text(ch["path"]) and not ch.get("binary"):
            found = [{**s, "file": ch["path"]}
                     for s in spans(history.text_at(repo, before, ch["path"]) or "", history.text_at(repo, after, ch["path"]) or "")
                     if len(s["old"]) <= LARGEST and len(s["new"]) <= LARGEST]   # a whole new file is not "a change"
            added += add_records(reviews_dir, cid, found, by=by, turn=turn)
    return added

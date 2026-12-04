"""Review-comment ledger: the one record of every reviewer comment and its fate.

    scriptorium ledger summary                 counts per round
    scriptorium ledger list [--status open] [--round R] [--json]
    scriptorium ledger show WJ3.08 [--json]    one comment, with the source line as it reads now
    scriptorium ledger set WJ3.08 --status applied --response "..." [--resolved-in HEAD]
    scriptorium ledger link WJ3.08 --related DM2.37 --conflicts DM2.63
    scriptorium ledger anchor WJ3.08 --file sections/_methods.qmd --line 122
    scriptorium ledger groups [--round R]      open comments grouped by paragraph, in document order
    scriptorium ledger view [--round R]        regenerate each round's comments.md
    scriptorium ledger letter WJ3 [--out FILE] the point-by-point letter, by section (letter.md)
    scriptorium ledger migrate                 rewrite every round in the current schema

Standard library only, so the review pane and any agent can run it cheaply. Each round lives in `<reviews-dir>/<round>/comments.json`;
`comments.md` beside it is generated from that file and never edited by hand.

Comment IDs are `<initials><round>.<seq>` (`WJ3.08`), assigned once in page
(or document) order at intake and never renumbered.

Schema 2 (schema 1 rounds are upgraded as they load; `migrate` writes that out):
each round has `source` (pdf, docx or gdoc) and `send_id` (the send it came back
on); each comment has `source_ref` (the PDF annotation's xref, the Word comment's
id, the Google comment's id), and `page`, `rect` and `crop` are null for Word and
Google Docs, which have no pages. Line numbers are a convenience that
`scriptorium locate` refreshes; the durable key is the quoted text.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
from datetime import date
from pathlib import Path

from ._fs import rel_posix
from .project import find_root, settings, source_files, source_hash  # noqa: F401  (re-exported)

STATUSES = ("open", "applied", "partial", "answered", "declined", "deferred", "duplicate", "noted")
CLOSED = {"applied", "answered", "declined", "duplicate", "noted"}
SCHEMA = 2
SOURCES = ("pdf", "docx", "gdoc")
KINDS = ("typo", "wording", "clarity", "content", "structure", "question", "figure",
         "citation", "praise", "other")


# ---------------------------------------------------------------------------
# Manuscript sources
# ---------------------------------------------------------------------------

def file_rank(path: str, files: list[Path]) -> int:
    norm = rel_posix(path)
    for i, p in enumerate(files):
        if p.as_posix() == norm:
            return i
    return len(files)


def read_line(path: str, line: int) -> str:
    try:
        lines = Path(path).read_text(errors="ignore", encoding="utf-8").splitlines()
    except OSError:
        return ""
    return lines[line - 1] if 0 < line <= len(lines) else ""


def paragraph_of(path: str, line: int) -> tuple[int, int]:
    """The blank-line-delimited block holding `line`, as (first, last)."""
    try:
        lines = Path(path).read_text(errors="ignore", encoding="utf-8").splitlines()
    except OSError:
        return (line, line)
    if not 0 < line <= len(lines):
        return (line, line)
    lo = hi = line
    while lo > 1 and lines[lo - 2].strip():
        lo -= 1
    while hi < len(lines) and lines[hi].strip():
        hi += 1
    return (lo, hi)


# ---------------------------------------------------------------------------
# Loading and saving
# ---------------------------------------------------------------------------

def rounds(reviews_dir: Path) -> list[Path]:
    return sorted(p.parent for p in reviews_dir.glob("*/comments.json"))


def load(round_dir: Path) -> dict:
    data = upgrade(json.loads((round_dir / "comments.json").read_text(encoding="utf-8")))
    rnd = data["round"]
    if not rnd.get("initials") and rnd.get("prefix"):
        rnd["initials"] = re.sub(r"\d+$", "", rnd["prefix"])
    _normalize_paths(data)
    return data


def _normalize_paths(data: dict) -> None:
    """Use one spelling for paths, including those in older Windows ledgers."""
    for c in data.get("comments", []):
        anchor = c.get("anchor") or {}
        places = (anchor, c.get("current"), c.get("proposal"),
                  *(anchor.get("candidates") or []), *(c.get("changes") or []))
        for place in places:
            if isinstance(place, dict) and isinstance(place.get("file"), str):
                place["file"] = rel_posix(place["file"])


def upgrade(data: dict) -> dict:
    """Schema 1 -> 2, in place: every schema 1 round came from a PDF. (`migrate`
    also fills in send_id, from the send registry.)"""
    if data.get("schema", 1) >= SCHEMA:
        return data
    rnd = data["round"]
    rnd.setdefault("source", "pdf")
    rnd.setdefault("send_id", None)
    for c in data.get("comments", []):
        c.setdefault("source_ref", c.get("xref"))
    data["schema"] = SCHEMA
    return data


def save(round_dir: Path, data: dict) -> None:
    """Atomic write, so the pane never reads half a file."""
    _normalize_paths(data)
    path = round_dir / "comments.json"
    fd, tmp = tempfile.mkstemp(dir=round_dir, prefix=".comments.", suffix=".json")
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(data, fh, indent=1, ensure_ascii=False)
        fh.write("\n")
    os.replace(tmp, path)
    write_view(round_dir, data)


def find_round(reviews_dir: Path, ref: str) -> Path | None:
    """A round's folder, by its prefix (WJ3, any case) or its folder name."""
    for rd in rounds(reviews_dir):
        if ref == rd.name or ref.upper() == load(rd)["round"]["prefix"].upper():
            return rd
    return None


def all_comments(reviews_dir: Path, round_filter: str | None = None):
    for rd in rounds(reviews_dir):
        data = load(rd)
        if round_filter and round_filter not in (rd.name, data["round"]["prefix"]):
            continue
        for c in data["comments"]:
            yield rd, data, c


def locate_id(reviews_dir: Path, cid: str):
    for rd, data, c in all_comments(reviews_dir):
        if c["id"].lower() == cid.lower():
            return rd, data, c
    sys.exit(f"error: no comment {cid} under {reviews_dir}/")


def initials_of(name: str) -> str:
    """WJ for Willem Jespers, DM for David L. Mobley: the letters comment IDs start with."""
    parts = [p for p in re.split(r"[\s.]+", name) if p and p[0].isupper()]
    return (parts[0][0] + parts[-1][0]).upper() if len(parts) >= 2 else (name[:2] or "RV").upper()


def sent_commit(rnd: dict) -> str | None:
    """The commit a round's reviewer read: the stamp on their PDF, or --commit at intake."""
    if rnd.get("sent"):
        return rnd["sent"]
    m = rnd.get("matched_against") or {}
    return m.get("commit") if str(m.get("describe", "")).startswith("the sources at commit") else None


def where(c: dict) -> tuple[str | None, int | None]:
    cur = c.get("current") or {}
    anc = c.get("anchor") or {}
    file = cur.get("file") or anc.get("file")
    return (rel_posix(file) if file else file, cur.get("line") or anc.get("line"))


def doc_key(c: dict, files: list[Path]):
    f, line = where(c)
    return (file_rank(f, files) if f else len(files) + 1, line or 0, c.get("page") or 0, c["seq"])


# ---------------------------------------------------------------------------
# The generated markdown view
# ---------------------------------------------------------------------------

def cell(text: str | None, limit: int = 0) -> str:
    t = re.sub(r"\s+", " ", text or "").strip().replace("|", "\\|")
    if limit and len(t) > limit:
        t = t[: limit - 1].rstrip() + "…"
    return t


def links_text(c: dict) -> str:
    out = []
    lk = c.get("links") or {}
    if lk.get("duplicate_of"):
        out.append(f"dup of {lk['duplicate_of']}")
    if lk.get("repeat_of"):
        out.append(f"repeat of {lk['repeat_of']}")
    for r in lk.get("related") or []:
        out.append(f"↔ {r}")
    for r in lk.get("conflicts") or []:
        out.append(f"⚠ {r}")
    return "; ".join(out)


def write_view(round_dir: Path, data: dict) -> None:
    r = data["round"]
    files = source_files()
    cs = sorted(data["comments"], key=lambda c: doc_key(c, files))
    counts: dict[str, int] = {}
    for c in cs:
        counts[c["status"]] = counts.get(c["status"], 0) + 1

    built = r.get("matched_against") or {}
    lines = [
        f"# Review {r['prefix']}: {r['reviewer']}, round {r['round']} (received {r.get('received', '?')})",
        "",
        "<!-- Generated by Scriptorium from comments.json. Change it with `scriptorium ledger`, not by hand. -->",
        "",
        f"Source: `{r['pdf']}` ({r.get('pages', '?')} pp., sha256 `{r.get('pdf_sha256', '')[:12]}…`), "
        f"{len(cs)} comments. Anchored against {built.get('describe', 'the working tree')}.",
        "",
        "| Status | Count |",
        "|---|---|",
        *[f"| {s} | {counts[s]} |" for s in STATUSES if s in counts],
        "",
    ]
    current_file = object()
    for c in cs:
        f, line = where(c)
        if f != current_file:
            current_file = f
            lines += ["", f"## {f or 'Not located'}", "",
                      "| ID | p. | Comment | On | Line | Kind | Status | Response · links |",
                      "|---|---|---|---|---|---|---|---|"]
        state = (c.get("current") or {}).get("state")
        loc = f":{line}" if line else "?"
        if state and state not in ("same", "anchored"):
            loc += f" ({state})"
        resp = cell(c.get("response"))
        lk = links_text(c)
        lines.append(
            f"| {c['id']} | {c.get('page') or '-'} | {cell(c['comment'] or '(highlight only)', 220)} | "
            f"{cell(c.get('quote'), 80)} | {loc} | {c.get('kind') or ''} | **{c['status']}** | "
            f"{resp}{' · ' if resp and lk else ''}{lk} |")
    (round_dir / "comments.md").write_text("\n".join(lines) + "\n", encoding="utf-8")


# ---------------------------------------------------------------------------
# Commands
# ---------------------------------------------------------------------------

def git_head() -> str:
    try:
        return subprocess.run(["git", "rev-parse", "--short", "HEAD"], capture_output=True,
                              text=True, check=True).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        return ""


def cmd_summary(a) -> None:
    rows = []
    for rd in rounds(a.reviews_dir):
        d = load(rd)
        n = len(d["comments"])
        open_n = sum(1 for c in d["comments"] if c["status"] not in CLOSED)
        by: dict[str, int] = {}
        for c in d["comments"]:
            by[c["status"]] = by.get(c["status"], 0) + 1
        rows.append({"round": rd.name, "prefix": d["round"]["prefix"], "by_status": by,
                     "reviewer": d["round"]["reviewer"], "total": n, "open": open_n,
                     "needs_review": sum(1 for c in d["comments"]
                                         if "needs_review" in (c.get("flags") or []))})
    if a.json:
        print(json.dumps(rows, indent=1))
        return
    if not rows:
        print(f"no rounds under {a.reviews_dir}/")
    for r in rows:
        extra = f", {r['needs_review']} need a location check" if r["needs_review"] else ""
        print(f"{r['prefix']:<6} {r['reviewer']:<24} {r['open']:>3} open / {r['total']:<3}{extra}  ({r['round']})")
        print("       " + ", ".join(f"{k} {v}" for k, v in sorted(r["by_status"].items())))


def cmd_list(a) -> None:
    files = source_files()
    items = [(rd, c) for rd, _, c in all_comments(a.reviews_dir, a.round)
             if (not a.status or c["status"] == a.status)
             and (not a.open or c["status"] not in CLOSED)
             and (not a.file or (where(c)[0] or "").endswith(rel_posix(a.file)))]
    items.sort(key=lambda t: doc_key(t[1], files))
    if a.json:
        print(json.dumps([c for _, c in items], indent=1, ensure_ascii=False))
        return
    for _, c in items:
        f, line = where(c)
        print(f"{c['id']:<8} {c['status']:<9} {(c.get('kind') or ''):<9} "
              f"{(f or '?')}:{line or '?'}  {cell(c['comment'] or '(highlight only)', 90)}")


def cmd_show(a) -> None:
    rd, _, c = locate_id(a.reviews_dir, a.id)
    f, line = where(c)
    now = read_line(f, line) if f and line else ""
    if a.json:
        print(json.dumps({**c, "round_dir": str(rd), "source_now": now}, indent=1, ensure_ascii=False))
        return
    print(f"{c['id']}  {'p.' + str(c['page']) if c.get('page') else (c.get('document') or '')}  {c['status']}  "
          f"{c.get('kind') or ''}  {links_text(c)}")
    print(f"comment: {c['comment'] or '(highlight only)'}")
    if c.get("quote"):
        print(f"on:      “{c['quote']}”")
    if c.get("replies"):
        for r in c["replies"]:
            print(f"reply:   {r.get('author') or '?'}: {r['text']}")
    if c.get("suggestion"):
        print(f"suggested: “{c['suggestion']['old']}”\n       -> “{c['suggestion']['new']}”")
    print(f"source:  {f}:{line}  [{(c.get('current') or {}).get('state', '')}]")
    if f and line:
        lo, hi = paragraph_of(f, line)
        src = Path(f).read_text(errors="ignore", encoding="utf-8").splitlines()
        for n in range(max(lo, line - 2), min(hi, line + 2) + 1):
            print(f"  {'>' if n == line else ' '} {n:>4}  {src[n - 1]}")
    prop = c.get("proposal")
    if isinstance(prop, str):
        try:
            prop = json.loads(prop)
        except json.JSONDecodeError:
            prop = None
    if prop:
        print(f"proposal: {prop.get('file')}:{prop.get('line')}  “{prop.get('old')}” -> “{prop.get('new')}”")
    if c.get("response"):
        print(f"response: {c['response']}")
    if c.get("crop"):
        print(f"crop:    {rd / c['crop']}")


UNSET = object()   # "leave this field alone", where None means "clear it"


def set_fields(reviews_dir: Path, cid: str, *, status: str | None = None, kind: str | None = None,
               response: str | None = None, group=UNSET, proposal=UNSET, resolved_in: str | None = None,
               flag: list[str] | tuple = (), unflag: list[str] | tuple = ()) -> dict:
    """Change one comment's fields and save its round. Returns the comment."""
    rd, data, c = locate_id(reviews_dir, cid)
    if status:
        if status not in STATUSES:
            sys.exit(f"error: status must be one of {', '.join(STATUSES)}")
        c["status"] = status
    if kind:
        if kind not in KINDS:
            sys.exit(f"error: kind must be one of {', '.join(KINDS)}")
        c["kind"] = kind
    if response is not None:
        c["response"] = response
    if group is not UNSET:
        c["group"] = group or None
    if proposal is not UNSET:
        c["proposal"] = proposal or None
    if resolved_in:
        c["resolved_in"] = git_head() if resolved_in == "HEAD" else resolved_in
    if flag:
        c["flags"] = sorted(set(c.get("flags") or []) | set(flag))
    if unflag:
        c["flags"] = [f for f in c.get("flags") or [] if f not in unflag]
    c["updated"] = date.today().isoformat()
    save(rd, data)
    return c


def cmd_set(a) -> None:
    proposal = UNSET
    if a.proposal is not None:
        try:
            proposal = json.loads(a.proposal) if a.proposal else None
        except json.JSONDecodeError:
            sys.exit('error: --proposal takes JSON: {"file": ..., "line": N, "old": "...", "new": "..."}')
    c = set_fields(a.reviews_dir, a.id, status=a.status, kind=a.kind, response=a.response,
                   group=UNSET if a.group is None else a.group, proposal=proposal,
                   resolved_in=a.resolved_in, flag=a.flag or (), unflag=a.unflag or ())
    print(f"{c['id']}: {c['status']}{' · ' + c['kind'] if c.get('kind') else ''}")


def cmd_link(a) -> None:
    rd, data, c = locate_id(a.reviews_dir, a.id)
    lk = c.setdefault("links", {})
    for k in ("duplicate_of", "repeat_of"):
        v = getattr(a, k)
        if v is not None:
            lk[k] = v or None
    for k in ("related", "conflicts"):
        for v in getattr(a, k) or []:
            lst = lk.setdefault(k, [])
            if v not in lst:
                lst.append(v)
    if a.duplicate_of:
        c["status"] = "duplicate"
    save(rd, data)
    print(f"{c['id']}: {links_text(c)}")


def set_anchor(reviews_dir: Path, cid: str, file: str, line: int, method: str = "manual") -> dict:
    """Pin a comment to a source line, by hand. Returns the comment."""
    rd, data, c = locate_id(reviews_dir, cid)
    file = rel_posix(file)
    text = read_line(file, line)
    if not text:
        sys.exit(f"error: {file}:{line} does not exist")
    c["anchor"] = {"file": file, "line": line, "text": text,
                   "score": None, "method": method}
    c["current"] = {"file": file, "line": line, "state": "same",
                    "checked": date.today().isoformat()}
    c["flags"] = [f for f in c.get("flags") or [] if f != "needs_review"]
    save(rd, data)
    return c


def cmd_anchor(a) -> None:
    c = set_anchor(a.reviews_dir, a.id, a.file, a.line, a.method)
    print(f"{c['id']} → {c['anchor']['file']}:{a.line}")


def cmd_groups(a) -> None:
    files = source_files()
    groups: dict[tuple, list] = {}
    for rd, _, c in all_comments(a.reviews_dir, a.round):
        if c["status"] in CLOSED:
            continue
        f, line = where(c)
        if c.get("group"):
            key = ("g", c["group"])
        elif f and line:
            key = ("p", f, *paragraph_of(f, line))
        else:
            key = ("?", c["id"])
        groups.setdefault(key, []).append(c)
    ordered = sorted(groups.items(), key=lambda kv: min(doc_key(c, files) for c in kv[1]))
    if a.json:
        print(json.dumps([{"key": list(k), "ids": [c["id"] for c in v]} for k, v in ordered], indent=1))
        return
    print("Open comments in document order: by paragraph (file:lines), or by the triager's named group.")
    for k, v in ordered:
        label = (f"{k[1]}:{k[2]}-{k[3]}" if k[0] == "p" else
                 f"group {k[1]}" if k[0] == "g" else "not located")
        print(f"{label}:  {', '.join(c['id'] for c in sorted(v, key=lambda c: doc_key(c, files)))}")


def status_key(data: dict) -> str:
    """A fingerprint of every comment's status in a round. A diff PDF colours each
    ID by status, so it is behind once this differs from the one it was marked with."""
    return hashlib.sha1("\n".join(f"{c['id']}:{c['status']}" for c in data["comments"]).encode()).hexdigest()[:12]


def diff_where(c: dict, data: dict) -> str:
    """'diff p. 5, line 12' for a comment located in the round's diff PDF, else ''."""
    d = c.get("diff")
    if not d or not data["round"].get("diff"):
        return ""
    at = f"diff p. {d['page']}" + (f", line {d['line']}" if d.get("line") else "")
    return at + (", removed text shown struck" if d.get("view") == "removed" else "")


def diff_ref(c: dict, data: dict) -> str:
    w = diff_where(c, data)
    return f" ({w})" if w else ""


def section_title(path: str) -> str:
    try:
        for line in Path(path).read_text(errors="ignore", encoding="utf-8").splitlines():
            m = re.match(r"^#{1,2}\s+(.+?)\s*(\{.*\})?\s*$", line)
            if m:
                return m.group(1)
    except OSError:
        pass
    return Path(path).stem.lstrip("_").replace("-", " ").title()


def cmd_letter(a) -> None:
    rd = find_round(a.reviews_dir, a.round)
    if rd is None:
        sys.exit(f"error: no round {a.round} under {a.reviews_dir}/")
    data = load(rd)
    r = data["round"]
    files = source_files()
    cs = sorted(data["comments"], key=lambda c: doc_key(c, files))
    counts: dict[str, int] = {}
    for c in cs:
        counts[c["status"]] = counts.get(c["status"], 0) + 1
    head = git_head()
    dirty = subprocess.run(["git", "status", "--porcelain", "--untracked-files=no"],
                           capture_output=True, text=True).stdout.strip() if head else ""
    when = date.today().isoformat()
    basis = (f"the revised source as of {when}" + (f" (last commit `{head}`" + (", plus uncommitted edits)" if dirty else ")")
                                                  if head else ""))
    dups: dict[str, list[str]] = {}
    for c in cs:
        orig = (c.get("links") or {}).get("duplicate_of")
        if orig:
            dups.setdefault(orig, []).append(c["id"])
    shown = [c for c in cs if not (c.get("links") or {}).get("duplicate_of")]
    dd = r.get("diff")
    out = [f"# Response to {r['reviewer']}, round {r['round']}", "",
           f"{len(shown)} comments ({len(cs) - len(shown)} repeated note{'' if len(cs) - len(shown) == 1 else 's'} folded in): "
           + ", ".join(f"{n} {s}" for s, n in counts.items() if s != "duplicate")
           + ("." if dd else f". Locations refer to {basis}."), ""]
    if dd:
        if dd.get("sources") != source_hash():
            print(f"warning: the sources changed after {dd['pdf']} was built ({dd['built']}), so its page and line "
                  f"numbers may be off. Rebuild it: scriptorium diff {r['prefix']}", file=sys.stderr)
        out += [f"Changes since the version you read are marked in `{dd['pdf']}`: added text is blue, deleted text "
                f"is red and in [brackets]. Line numbers in its left margin restart on each page. Each comment's ID "
                f"sits in its right margin beside the passage it concerns, in red while the comment is still open. "
                f"(Built from `{dd['base']}` to `{dd['new']}`: {dd['added']} additions, {dd['deleted']} deletions.)", "",
                "| ID | Status | Where |", "|---|---|---|"]
        for c in shown:
            out.append(f"| {c['id']} | {c['status']} | {diff_where(c, data) or '-'} |")
        out.append("")
    current = object()
    for c in shown:
        f, line = where(c)
        if f != current:
            current = f
            root = find_root()
            title = ("Title and abstract" if root and f and Path(f).resolve() == root.resolve()
                     else section_title(f) if f else "General")
            out += [f"## {title}", ""]
        q = cell(c.get("quote"), 90)
        quote = (f' on "{q}"' if c.get("quote_kind") == "highlight" else f' beside "{q}"') if q else ""
        also = f"; also {', '.join(dups[c['id']])}" if c["id"] in dups else ""
        where_ = (f"p. {c['page']}" if c.get("page") else "") + quote
        out.append(f"**{c['id']}**{also} ({where_.strip()}): {cell(c['comment']) or '(highlight only)'}")
        out.append("")
        out.append("> " + (c.get("response") or f"*No response yet ({c['status']}).*"))
        if dd and c.get("diff"):
            out.append(f">\n> See {diff_where(c, data)}.")
        elif f and line and c["status"] in ("applied", "partial"):
            out.append(f">\n> Now at `{f}:{line}`.")
        out.append("")
    dest = Path(a.out) if a.out else rd / "letter.md"
    dest.write_text("\n".join(out) + "\n", encoding="utf-8")
    print(f"wrote {dest}")


def cmd_view(a) -> None:
    for rd in rounds(a.reviews_dir):
        d = load(rd)
        if a.round and a.round not in (rd.name, d["round"]["prefix"]):
            continue
        write_view(rd, d)
        print(f"wrote {rd / 'comments.md'}")


def cmd_migrate(a) -> None:
    from . import sends as S
    registry = S.load_registry(a.reviews_dir)["sends"]
    n = 0
    for rd in rounds(a.reviews_dir):
        raw = json.loads((rd / "comments.json").read_text(encoding="utf-8"))
        before, sid = raw.get("schema", 1), raw["round"].get("send_id")
        data = upgrade(raw)
        if data["round"].get("send_id") is None:
            s = S.round_send(data["round"], registry)
            data["round"]["send_id"] = s["id"] if s else None
        if before < SCHEMA or data["round"]["send_id"] != sid:
            save(rd, data)
            n += 1
            print(f"  {data['round']['prefix']}: schema {before} -> {SCHEMA}"
                  + (f", came back on {data['round']['send_id']}" if data["round"]["send_id"] else ""))
    print(f"{n} round(s) rewritten" + ("; commit reviews/ to keep them" if n else ""))


def default_reviews_dir() -> Path:
    return Path(os.environ.get("SCRIPTORIUM_REVIEWS_DIR") or os.environ.get("MK_REVIEWS_DIR")
                or settings().get("reviews_dir") or "reviews")


def main(argv: list[str] | None = None, prog: str | None = None) -> int:
    ap = argparse.ArgumentParser(prog=prog, description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--reviews-dir", type=Path, default=default_reviews_dir())
    sub = ap.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("summary"); p.add_argument("--json", action="store_true"); p.set_defaults(fn=cmd_summary)

    p = sub.add_parser("list")
    p.add_argument("--round"); p.add_argument("--status"); p.add_argument("--file")
    p.add_argument("--open", action="store_true", help="every status not yet closed")
    p.add_argument("--json", action="store_true"); p.set_defaults(fn=cmd_list)

    p = sub.add_parser("show"); p.add_argument("id"); p.add_argument("--json", action="store_true")
    p.set_defaults(fn=cmd_show)

    p = sub.add_parser("set"); p.add_argument("id")
    p.add_argument("--status"); p.add_argument("--kind"); p.add_argument("--response")
    p.add_argument("--group"); p.add_argument("--proposal")
    p.add_argument("--resolved-in", help="a commit, or HEAD")
    p.add_argument("--flag", action="append"); p.add_argument("--unflag", action="append")
    p.set_defaults(fn=cmd_set)

    p = sub.add_parser("link"); p.add_argument("id")
    p.add_argument("--duplicate-of"); p.add_argument("--repeat-of")
    p.add_argument("--related", nargs="+"); p.add_argument("--conflicts", nargs="+")
    p.set_defaults(fn=cmd_link)

    p = sub.add_parser("anchor"); p.add_argument("id")
    p.add_argument("--file", required=True); p.add_argument("--line", type=int, required=True)
    p.add_argument("--method", default="manual"); p.set_defaults(fn=cmd_anchor)

    p = sub.add_parser("groups"); p.add_argument("--round"); p.add_argument("--json", action="store_true")
    p.set_defaults(fn=cmd_groups)

    p = sub.add_parser("view"); p.add_argument("--round"); p.set_defaults(fn=cmd_view)

    p = sub.add_parser("letter"); p.add_argument("round"); p.add_argument("--out")
    p.set_defaults(fn=cmd_letter)

    p = sub.add_parser("migrate", help="rewrite every round in the current schema")
    p.set_defaults(fn=cmd_migrate)

    a = ap.parse_args(argv)
    a.fn(a)
    return 0

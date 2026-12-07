"""The reply to a round of comments, kept in a Google Doc while the answers are
written. This is what the desktop app's Reply pane runs.

`scriptorium publish` builds the whole reply (the response files, the diff PDF)
and then puts the table in a Doc. Here only the table goes up, so it is quick
enough to follow each answer:

    update    build the table from the ledger as it is, replace the Doc's text in
              place (same link), and record what the Doc now says; a diff PDF
              built since the last update goes up with it, linked from the table
    diff      build the round's diff PDF: what changed since the version the
              reviewer read, each comment's ID in the margin beside its passage
    share     give people access by email address; Google emails them the link
    html      the Doc as Google has it, to show in the app
    access    who can open it, as Google has it
    threads   the comments people have made in the Doc, each with the row it is about
    comment   add a comment to the Doc, about one row or about the whole reply
    answer    reply to a comment there, and resolve it or open it again

The ledger stays the record: the Doc's text is written, never read back into it.
A response is changed in the ledger, and the Doc follows. Comments are the one
thing that lives in the Doc alone: they are Google's, and are read from it.

Neither Google nor a render is waited for with the caller's lock held. `lock`
guards only the reads and writes of the ledger, so answering comments never
waits for the network or for LaTeX.
"""

from __future__ import annotations

import contextlib
import copy
import re
import shutil
import threading
from datetime import date, datetime
from html import unescape
from pathlib import Path

from . import gdocs as G
from . import ledger as L
from . import respond as R
from . import sends

DIFF_LOCK = threading.Lock()   # one diff at a time: they share a worktree and the folder they render in
EMAIL = re.compile(r"[^@\s<>,;:\"'()]+@[^@\s<>,;:\"'()]+\.[^@\s<>,;:\"'().]+")


class Gone(SystemExit):
    """The round's Google Doc is no longer in Drive: deleted there, or in the bin."""
    kind = "gone"


def gone(t: R.Target) -> Gone:
    return Gone(f"error: the Google Doc for {t.name} is no longer in your Drive (deleted there, or in the bin)")


def round_of(ref: str, reviews_dir: Path) -> R.Target:
    t = R.resolve(ref, reviews_dir)
    if t.kind != "round":
        raise SystemExit(f"error: {ref} is not a round of comments")
    return t


def local_diff(rd: Path, data: dict) -> Path | None:
    """The round's diff PDF, if one was built and the ledger knows its pages."""
    pdf = rd / "diff.pdf"
    return pdf if data["round"].get("diff") and pdf.exists() else None


def diff_link(rd: Path, data: dict) -> str | None:
    """The link of the diff PDF the table points to: the one in Drive, while the
    round still has the diff it was uploaded from."""
    url = ((data["round"].get("publish") or {}).get("diff") or {}).get("url")
    return url if url and local_diff(rd, data) else None


def diff_state(rd: Path, data: dict) -> dict | None:
    """The round's diff PDF as the app shows it: when it was built, whether the text
    or the statuses have changed since, and whether this build is the one in Drive."""
    pdf = local_diff(rd, data)
    if pdf is None:
        return None
    built = data["round"]["diff"]
    up = (data["round"].get("publish") or {}).get("diff") or {}
    behind = ("text" if built.get("sources") != L.source_hash() else
              "status" if built.get("marked") not in (None, L.status_key(data)) else None)
    return {"path": str(pdf.resolve()), "built": built.get("built"), "behind": behind,
            "uncommitted": str(built.get("new") or "").endswith("+dirty"),
            "url": up.get("url"), "uploaded": bool(up.get("url")) and up.get("stamp") == G.file_stamp(pdf)}


def initials(rnd: dict) -> str:
    return (rnd.get("initials") or rnd["prefix"].rstrip("0123456789")).upper()


def state_of(p: R.Paper, registry: dict, rd: Path, data: dict) -> dict:
    """Where one round's reply stands: its Doc, whether the Doc still says what the
    ledger says, who it is shared with, and which comments have no answer yet."""
    r = data["round"]
    rec = r.get("publish") or {}
    doc = rec.get("doc") if (rec.get("doc") or {}).get("id") else None
    t = R.Target("round", [(rd, data)], sends.round_send(r, registry["sends"]), registry)
    link = diff_link(rd, data)
    diff = diff_state(rd, data)
    sections = R.Sections(p.docs, p.repo)
    rs = R.rows([data], sections, bool(link))
    shown = [c for c in data["comments"] if not (c.get("links") or {}).get("duplicate_of")]
    base = L.sent_commit(r)
    return {
        "prefix": r["prefix"],
        "reviewer": r.get("reviewer") or "",
        "initials": initials(r),
        "doc": {"id": doc["id"], "url": doc.get("url")} if doc else None,
        "diff": diff,
        # the version the reviewer read: without it there is nothing to build a diff against
        "base": base[:10] if base else None,
        "published": rec.get("published") if doc else None,
        # behind when the table would read differently, or a diff built since has not gone up
        "stale": bool(doc) and (rec.get("key") != R.content_key(t, sections, bool(link), link, rs)
                                or bool(diff and not diff["uploaded"])),
        # the table's rows, in the Doc's order: the comment each is for, and the repeats folded into it
        "rows": [{"id": r["cid"], "also": r["also"], "page": r["page"], "section": r["section"], "now": r["now"]}
                 for r in rs],
        "shared": [{"who": who, "email": v.get("email"), "role": v.get("role"), "date": v.get("date")}
                   for who, v in (rec.get("shared") or {}).items()] if doc else [],
        "total": len(shown),
        "unanswered": [c["id"] for c in shown if not (c.get("response") or "").strip()],
        "open": [c["id"] for c in shown if c["status"] not in L.CLOSED],
    }


def states(reviews_dir: Path, root: str | None = None) -> dict:
    """Every round's reply, oldest round first, and the people the paper knows an address for."""
    p = R.Paper(reviews_dir, root)
    registry = sends.load_registry(p.reviews_dir)
    people = sends.coauthors(p.cfg, p.repo, p.root)
    loaded = [(rd, L.load(rd)) for rd in L.rounds(p.reviews_dir)]
    return {
        # GitHub issues are answered on GitHub: this round has no reply table or Doc
        "rounds": [state_of(p, registry, rd, data) for rd, data in loaded if data["round"].get("source") != "github"],
        "people": [{"initials": ini, "name": v.get("name"), "email": v["email"]}
                   for ini, v in people.items() if v.get("email")],
    }


def state(ref: str, reviews_dir: Path, root: str | None = None) -> dict:
    p = R.Paper(reviews_dir, root)
    rd, _ = round_of(ref, reviews_dir).rounds[0]
    return state_of(p, sends.load_registry(p.reviews_dir), rd, L.load(rd))


def share_quietly(d: "G.Drive", fid: str, email: str, role: str) -> None:
    """Give access without an email of its own. Google insists on sending one to an
    address that has no Google account; then it is sent."""
    try:
        d.share(fid, email, role, notify=False)
    except (G.SignInNeeded, G.Unreachable):
        raise
    except SystemExit:
        d.share(fid, email, role)


def update(ref: str, reviews_dir: Path, *, create: bool = False, lock=None, root: str | None = None) -> dict:
    """Put the round's response table, as the ledger has it now, in its Google Doc.
    A diff PDF built since the last update goes up first, so the table links it and
    cites its pages. The Doc is made only with `create`; one that has gone from
    Drive is not made again without it. Returns the round's state."""
    lock = lock or contextlib.nullcontext()
    d = G.Drive.signed_in()
    with lock:
        p = R.Paper(reviews_dir, root)
        t = round_of(ref, reviews_dir)
        rd, data = t.rounds[0]
        rec = copy.deepcopy(data["round"].get("publish") or {})
        had = (rec.get("doc") or {}).get("id")
        if not had and not create:
            raise SystemExit(f"error: there is no Google Doc for {t.name} yet")
        doc_name, diff_name = G.names_for(t, p.title)
        pdf = local_diff(rd, data)
        up = rec.get("diff") or {}
        stamp = G.file_stamp(pdf) if pdf else None
        send_diff = pdf is not None and not (up.get("url") and up.get("stamp") == stamp)
        if send_diff:   # a copy, so the one that goes up is the one the stamp is of
            staged_pdf = p.work / "publish" / f"{R.safe_name(t.name)}-diff.pdf"
            staged_pdf.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(pdf, staged_pdf)

    old = d.get(had)
    if old is None and had and not create:
        raise gone(t)
    old_diff = d.get(up.get("id")) if send_diff else None
    parent = None
    if old is None or (send_diff and old_diff is None):
        parent = G.paper_folder(d, sends.load_registry(p.reviews_dir), p.reviews_dir, p.title)["id"]
    if send_diff:
        f = d.put(staged_pdf, diff_name, G.PDF, parent=parent, fid=old_diff["id"] if old_diff else None)
        up = {"id": f["id"], "url": f.get("webViewLink"), "stamp": stamp}
        if old_diff is None and old is not None:   # whoever has the Doc needs the diff it links
            for person in (rec.get("shared") or {}).values():
                if person.get("email"):
                    share_quietly(d, f["id"], person["email"], person.get("role") or "commenter")

    with lock:   # the table, from the ledger as it is now
        t = round_of(ref, reviews_dir)
        rd, data = t.rounds[0]
        link = up.get("url") if local_diff(rd, data) else None
        key = R.content_key(t, R.Sections(p.docs, p.repo), bool(link), link)
        md = p.work / "publish" / f"{R.safe_name(t.name)}.md"
        md.parent.mkdir(parents=True, exist_ok=True)
        md.write_text(R.markdown(t, p.title, p.repo, p.reviews_dir, p.docs, "diff.pdf" if link else None, diff_link=link), encoding="utf-8")
        docx = R.to_docx(md, md.with_suffix(".docx"), p.work)
        if not docx:
            raise SystemExit("error: the table could not be made into a Word file for Google; that needs Quarto "
                             "(or pandoc) on PATH")
    f = d.put(docx, doc_name, R.DOCX_MIME, parent=parent, as_doc=True, fid=old["id"] if old else None)

    with lock:   # the ledger may have changed meanwhile: record into it as it is now
        data = L.load(rd)
        rec = data["round"].setdefault("publish", {})
        if old is None:
            rec.pop("shared", None)   # a new Doc is nobody's yet
        rec["doc"] = {"id": f["id"], "url": f.get("webViewLink")}
        if send_diff:
            rec["diff"] = up
        rec["published"] = datetime.now().isoformat(timespec="seconds")
        rec["commit"] = sends.git(p.repo, "rev-parse", "--short=10", "HEAD", check=False) or None
        rec["key"] = key
        L.save(rd, data)
        return state_of(p, sends.load_registry(p.reviews_dir), rd, data)


def diff(ref: str, reviews_dir: Path, *, render_in: Path | None = None, rebuild: bool = False, lock=None,
         root: str | None = None) -> dict:
    """Build the round's diff PDF: the changes since the version its reviewer read,
    with each comment's ID in the margin, coloured by its status. Nothing is built
    again when neither the text nor the version read has changed; then only the IDs
    are marked afresh. The text is rendered in `render_in`, a copy of the paper, when
    one is given, so the paper's own .tex and PDF are left alone. The ledger is read
    again once the render is done, so answers written meanwhile are kept. Returns
    the round's state."""
    from . import review
    lock = lock or contextlib.nullcontext()
    with lock:
        p = R.Paper(reviews_dir, root)
        t = round_of(ref, reviews_dir)
        rd, data = t.rounds[0]
        base = L.sent_commit(data["round"])
    if not base:
        raise SystemExit(f"error: {t.name} does not record which version its reviewer read (their PDF had no "
                         f"Scriptorium stamp), so there is nothing to compare with. In a terminal, "
                         f"`scriptorium diff {t.name} --since COMMIT` builds the diff from a commit you name.")
    if not p.can_diff():
        from .texdiff import MISSING_LATEXDIFF
        raise SystemExit(f"error: {MISSING_LATEXDIFF}")
    with DIFF_LOCK:
        plain = review.plain_diff(base, p.repo, p.cfg, p.root, p.docs, p.reviews_dir, rebuild=rebuild,
                                  render_in=render_in)
        with lock:
            data = L.load(rd)
            review.record_diff(rd, data, plain)
            return state_of(p, sends.load_registry(p.reviews_dir), rd, data)


def clean_emails(emails) -> list[str]:
    """The addresses, each once, or an error naming the one that is not an address."""
    out: list[str] = []
    for e in emails or []:
        e = str(e).strip()
        if not EMAIL.fullmatch(e):
            raise SystemExit(f"error: {e!r} is not an email address")
        if e.lower() not in (o.lower() for o in out):
            out.append(e)
    if not out:
        raise SystemExit("error: whom to share with? Give at least one email address")
    return out


def record(ref: str, reviews_dir: Path) -> tuple[R.Target, dict]:
    """The round, and its publish record with a Doc in it."""
    t = round_of(ref, reviews_dir)
    rec = copy.deepcopy(t.rounds[0][1]["round"].get("publish") or {})
    if not (rec.get("doc") or {}).get("id"):
        raise SystemExit(f"error: there is no Google Doc for {t.name} yet")
    return t, rec


def share(ref: str, reviews_dir: Path, emails, *, role: str = "commenter", message: str | None = None,
          notify: bool = True, lock=None, root: str | None = None) -> dict:
    """Give each address access to the round's Doc (and the diff PDF it links).
    With `notify`, Google emails them the link, with `message`. Returns the round's state."""
    lock = lock or contextlib.nullcontext()
    emails = clean_emails(emails)
    if role not in G.ROLES:
        raise SystemExit(f"error: access is one of {', '.join(G.ROLES)}, not {role!r}")
    d = G.Drive.signed_in()
    with lock:
        p = R.Paper(reviews_dir, root)
        t, rec = record(ref, reviews_dir)
        rd = t.rounds[0][0]
        people = sends.coauthors(p.cfg, p.repo, p.root)
    text = (message or "").strip() or f"Responses to your comments on “{G.short(p.title, 120)}”."
    done: list[str] = []
    failed: SystemExit | None = None
    for email in emails:
        try:
            for key in ("doc", "diff"):
                if (rec.get(key) or {}).get("id"):
                    d.share(rec[key]["id"], email, role, text if key == "doc" else None, notify=notify)
        except SystemExit as e:
            failed = e
            break
        done.append(email)
    with lock:
        data = L.load(rd)
        if done:
            shared = data["round"].setdefault("publish", {}).setdefault("shared", {})
            known = {(v.get("email") or "").lower(): ini for ini, v in people.items() if v.get("email")}
            for email in done:   # under a coauthor's initials, as `publish --share` records it; else under the address
                for who in [w for w, v in shared.items() if (v.get("email") or "").lower() == email.lower()]:
                    del shared[who]
                shared[known.get(email.lower(), email.lower())] = {"email": email, "role": role,
                                                                   "date": date.today().isoformat()}
            L.save(rd, data)
        if failed:
            before = f" (shared with {', '.join(done)} before that)" if done else ""
            raise type(failed)(f"{failed.code}{before}")
        return state_of(p, sends.load_registry(p.reviews_dir), rd, data)


def html(ref: str, reviews_dir: Path) -> dict:
    """The round's Doc as a web page, exported by Google: what it says there now."""
    d = G.Drive.signed_in()
    t, rec = record(ref, reviews_dir)
    if d.get(rec["doc"]["id"]) is None:   # a Doc in the bin still exports: say it is gone rather than show it
        raise gone(t)
    return {"html": d.export(rec["doc"]["id"], "text/html").decode("utf-8", "replace"), "url": rec["doc"].get("url")}


def access(ref: str, reviews_dir: Path) -> list[dict]:
    """Who can open the round's Doc, as Google has it: the owner first."""
    d = G.Drive.signed_in()
    t, rec = record(ref, reviews_dir)
    people = [{"email": p.get("emailAddress"), "name": p.get("displayName"), "role": p.get("role"), "type": p.get("type")}
              for p in d.permissions(rec["doc"]["id"])]
    return sorted(people, key=lambda p: (p["role"] != "owner", (p["email"] or "").lower()))


# ---------------------------------------------------------------------------
# Comments in the Doc
# ---------------------------------------------------------------------------

CELLS = ("id", "page", "section", "comment", "response", "status", "now")
MARKS = re.compile(r"[\\*_`]")
LEADING_ID = re.compile(r"\s*\[?([A-Za-z]+\d*\.\d+)\]?\s*[:,–-]")
ACTIONS = ("resolve", "reopen")


def squash(text: str | None) -> str:
    """Words near enough as they read in the Doc to be compared: markdown's marks
    dropped, spaces evened out."""
    return re.sub(r"\s+", " ", MARKS.sub("", text or "")).strip()


def about(quoted: str, content: str, rs: list[dict]) -> str | None:
    """Which row of the table a comment in the Doc is about. A comment made in the
    app quotes its row's ID and starts with it. One made in Google Docs quotes the
    words it was made on: the row is the one that holds them, or, when several do,
    the one whose ID is among them. None when it cannot be told."""
    ids = {i: r["cid"] for r in rs for i in (r["cid"], *r["also"])}
    q = squash(quoted)
    if q in ids:
        return ids[q]
    m = LEADING_ID.match(content or "")
    if m and m.group(1) in ids:
        return ids[m.group(1)]
    if not q:
        return None
    hits = {r["cid"] for r in rs if q in squash(" ".join(r[k] for k in CELLS))}
    if len(hits) != 1:
        hits = {cid for i, cid in ids.items() if re.search(rf"(?<![\w.]){re.escape(i)}(?!\d)", q)}
    return hits.pop() if len(hits) == 1 else None


def thread_view(c: dict, rs: list[dict]) -> dict:
    """A comment in the Doc and its replies, as the app shows them."""
    def who(x: dict) -> dict:
        a = x.get("author") or {}
        return {"author": a.get("displayName") or "", "mine": bool(a.get("me"))}

    quoted = unescape((c.get("quotedFileContent") or {}).get("value") or "").strip()
    content = (c.get("content") or "").strip()
    return {
        "id": c["id"], **who(c), "content": content, "created": c.get("createdTime"),
        "resolved": bool(c.get("resolved")), "quoted": quoted or None, "about": about(quoted, content, rs),
        "replies": [{"id": r.get("id"), **who(r), "content": (r.get("content") or "").strip(),
                     "created": r.get("createdTime"), "action": r.get("action") if r.get("action") in ACTIONS else None}
                    for r in c.get("replies") or []
                    if not r.get("deleted") and ((r.get("content") or "").strip() or r.get("action") in ACTIONS)],
    }


def doc_and_rows(ref: str, reviews_dir: Path, root: str | None = None) -> tuple["G.Drive", str, R.Target, list[dict]]:
    """The round's Doc, which must still be in Drive, and the rows of its table."""
    d = G.Drive.signed_in()
    t, rec = record(ref, reviews_dir)
    if d.get(rec["doc"]["id"]) is None:
        raise gone(t)
    p = R.Paper(reviews_dir, root)
    rd, data = t.rounds[0]
    return d, rec["doc"]["id"], t, R.rows([data], R.Sections(p.docs, p.repo), bool(diff_link(rd, data)))


def threads(ref: str, reviews_dir: Path, root: str | None = None) -> list[dict]:
    """The comments made in the round's Doc, as Google has them now, oldest first,
    each with the row of the table it is about."""
    d, fid, _, rs = doc_and_rows(ref, reviews_dir, root)
    return sorted((thread_view(c, rs) for c in d.comments(fid) if not c.get("deleted")),
                  key=lambda c: c["created"] or "")


def comment(ref: str, reviews_dir: Path, text: str, on: str | None = None, root: str | None = None) -> dict:
    """Add a comment to the round's Doc: about the row for comment `on`, or about the
    whole reply. Google shows a comment made this way in the Doc's list of comments,
    not beside the text, so one about a row starts with the row's ID. Everyone the
    Doc is shared with can read it. Returns the comment."""
    text = (text or "").strip()
    if not text:
        raise SystemExit("error: the comment has no words")
    d, fid, t, rs = doc_and_rows(ref, reviews_dir, root)
    if on is not None and on not in {r["cid"] for r in rs}:
        raise SystemExit(f"error: {on} has no row in the reply to {t.name}")
    return thread_view(d.add_comment(fid, f"{on}: {text}" if on else text, quoted=on), rs)


def answer(ref: str, reviews_dir: Path, thread: str, text: str | None = None, action: str | None = None,
           root: str | None = None) -> dict:
    """Reply to a comment in the round's Doc; `action` "resolve" closes the thread
    and "reopen" opens it again, with words or without. Returns the comment as it
    then stands."""
    text = (text or "").strip() or None
    if action is not None and action not in ACTIONS:
        raise SystemExit(f"error: a reply can {' or '.join(ACTIONS)} a comment, not {action!r}")
    if not text and not action:
        raise SystemExit("error: the reply has no words")
    d, fid, _, rs = doc_and_rows(ref, reviews_dir, root)
    d.add_reply(fid, thread, text, action)
    return thread_view(d.comment(fid, thread), rs)

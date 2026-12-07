"""Answer a round of comments, or everyone's comments on one send.

    scriptorium respond JS3 [--no-diff] [--no-docx] [--author NAME] [--rebuild]
    scriptorium respond 2026-11-05     every round that came back on that send, in one table

For a round, respond refreshes the diff PDF (as `scriptorium diff JS3` does: added
text blue, deleted text red, each comment's ID in the margin coloured by its
status; when nothing has changed the diff is reused and only the IDs are
recoloured), then writes beside the round's comments:

    response.md     the comment/response table: ID, page, section, comment, response,
                    status, and where the change is now (page and line in the diff)
    response.docx   the same in Word, landscape, through Quarto's pandoc
    replied.pdf     the reviewer's PDF, each comment numbered and answered in a reply

When more than one coauthor's comments came back on the same send, it also writes
`reviews/responses-<send>.md` and .docx: every comment on that version, in
document order, with one diff (`responses-<send>-diff.pdf`) carrying all their IDs.

`scriptorium publish` puts a table in a Google Doc. The narrative letter, by
section, is still `scriptorium ledger letter JS3` (letter.md).
"""

from __future__ import annotations

import argparse
import copy
import hashlib
import os
import re
import shutil
import subprocess
import sys
import zipfile
from datetime import date
from pathlib import Path

from . import ledger as L
from . import sends, texdiff
from ._fs import rel_posix
from .project import walk_includes

# (header, relative width): pandoc takes a pipe table's column widths from the
# dashes under its header when a row is wider than the page.
COLUMNS = (("ID", 9), ("p.", 3), ("Section", 13), ("Comment", 34), ("Response", 34), ("Status", 8), ("Now at", 11))
REFERENCE_DOCX = "response-reference-1.docx"   # bump the number when patch_reference changes
TEXT_WIDTH = 15840 - 2 * 1080   # twips: a landscape Letter page less its 0.75 in margins
DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"


# ---------------------------------------------------------------------------
# Targets: a round, or a send and the rounds that came back on it
# ---------------------------------------------------------------------------

class Target:
    """What a response covers: one round (`rounds` has one entry) or a send."""

    def __init__(self, kind: str, rounds: list[tuple[Path, dict]], send: dict | None, registry: dict):
        self.kind, self.rounds, self.send, self.registry = kind, rounds, send, registry

    @property
    def name(self) -> str:
        return self.rounds[0][1]["round"]["prefix"] if self.kind == "round" else self.send["id"]


def rounds_on(send: dict, reviews_dir: Path, registry: dict) -> list[tuple[Path, dict]]:
    """Every round of comments that came back on `send`, in prefix order."""
    out = []
    for rd in L.rounds(reviews_dir):
        d = L.load(rd)
        if d["round"].get("source") == "github":
            continue   # answered on GitHub
        s = sends.round_send(d["round"], registry["sends"])
        if s and s["id"] == send["id"]:
            out.append((rd, d))
    return sorted(out, key=lambda t: t[1]["round"]["prefix"])


def resolve(ref: str, reviews_dir: Path) -> Target:
    registry = sends.load_registry(reviews_dir)
    rd = L.find_round(reviews_dir, ref)
    if rd is not None:
        data = L.load(rd)
        if data["round"].get("source") == "github":
            raise SystemExit(f"error: {data['round']['prefix']} is the comments from GitHub issues. They are answered on "
                             "GitHub: set a comment's status and the app posts the response to its issue.")
        return Target("round", [(rd, data)], sends.round_send(data["round"], registry["sends"]), registry)
    send = sends.find_send(registry["sends"], ref) if re.match(r"^(sent/)?\d{4}-\d{2}-\d{2}", ref) else None
    if send is None:
        raise SystemExit(f"error: {ref} is neither a round (JS3) under {reviews_dir}/ nor a send in {sends.REGISTRY}")
    found = rounds_on(send, reviews_dir, registry)
    if not found:
        raise SystemExit(f"error: no comments have come back on the version sent {send['id']} yet")
    return Target("send", found, send, registry)


# ---------------------------------------------------------------------------
# Where a comment is: its section, and its place in the diff
# ---------------------------------------------------------------------------

HEADING = re.compile(r"^(#{1,6})\s+(.+?)\s*(\{[^}]*\})?\s*#*\s*$")


def headings_at(path: str, line: int) -> list[str] | None:
    """The headings (level 1 to 3) a line sits under, outermost first, skipping code
    blocks. None when the line is in the file's YAML front matter."""
    try:
        lines = Path(path).read_text(errors="ignore", encoding="utf-8").splitlines()
    except OSError:
        return []
    start = 0
    if lines and lines[0].strip() == "---":
        end = next((i for i in range(1, len(lines)) if lines[i].strip() in ("---", "...")), None)
        if end is not None:
            if line <= end + 1:
                return None
            start = end + 1
    stack: list[tuple[int, str]] = []
    fence = ""
    for text in lines[start:line]:
        s = text.lstrip()
        m = re.match(r"(`{3,}|~{3,})", s)
        if m and (not fence or (m.group(1)[0] == fence[0] and len(m.group(1)) >= len(fence)
                                and not s[len(m.group(1)):].strip())):
            fence = "" if fence else m.group(1)
            continue
        if fence:
            continue
        h = HEADING.match(text)
        if h and len(h.group(1)) <= 3:
            level = len(h.group(1))
            while stack and stack[-1][0] >= level:
                stack.pop()
            stack.append((level, h.group(2).strip()))
    return [t for _, t in stack]


class Sections:
    """Names the part of the paper a source line is in: "Methods", "Results › Benchmark",
    "SI: S1 Additional methods", or "Title and abstract" for the root's front matter."""

    def __init__(self, docs: list[Path], repo: Path):
        self.main = {rel_posix(os.path.relpath(f, repo)) for f in walk_includes(docs[0], resolve=True)} \
            if docs else set()
        self.other = set()
        for d in docs[1:]:
            self.other |= {rel_posix(os.path.relpath(f, repo)) for f in walk_includes(d, resolve=True)}
        self.other -= self.main
        self.roots = {rel_posix(os.path.relpath(d.resolve(), repo)) for d in docs}

    def __call__(self, path: str | None, line: int | None) -> str:
        if not path:
            return "General"
        path = rel_posix(path)
        hs = headings_at(path, line or 1)
        if hs is None:
            label = "Title and abstract" if path in self.roots else "Front matter"
        elif not hs:
            label = L.section_title(path)
        else:
            label = hs[0] if len(hs) == 1 else f"{hs[0]} › {hs[-1]}"
        return f"SI: {label}" if path in self.other else label


def now_at(c: dict, with_diff: bool) -> str:
    d = c.get("diff") if with_diff else None
    if d:
        return f"diff p. {d['page']}" + (f", l. {d['line']}" if d.get("line") else "") + \
            (" (removed)" if d.get("view") == "removed" else "")
    if c["status"] not in ("applied", "partial"):
        return "-"
    if (c.get("current") or {}).get("state") == "gone":
        return "removed"
    f, line = L.where(c)
    return f"{f}:{line}" if f and line else "-"


# ---------------------------------------------------------------------------
# The table
# ---------------------------------------------------------------------------

ESCAPE = re.compile(r"([\\`*_\[\]<>$|~^@])")


def esc(text: str | None, limit: int = 0) -> str:
    """A reviewer's words as literal text in a markdown table cell."""
    t = re.sub(r"\s+", " ", text or "").strip()
    if limit and len(t) > limit:
        t = t[: limit - 1].rstrip() + "…"
    return ESCAPE.sub(r"\\\1", t)


def md_cell(text: str | None) -> str:
    """Your own markdown (a response) in a table cell: one line, pipes escaped."""
    return re.sub(r"\s+", " ", text or "").strip().replace("|", "\\|")


def comment_cell(c: dict) -> str:
    body = esc(c.get("comment")) or "(highlight only)"
    q = esc(c.get("quote"), 100)
    if not q:
        return body
    return f"{body} *({'on' if c.get('quote_kind') == 'highlight' else 'beside'} “{q}”)*"


def rows(datas: list[dict], sections: Sections, with_diff: bool) -> list[dict]:
    """One row per comment, repeats folded into the comment they repeat, in document order."""
    files = L.source_files()
    cs = [c for d in datas for c in d["comments"]]
    dups: dict[str, list[str]] = {}
    for c in cs:
        orig = (c.get("links") or {}).get("duplicate_of")
        if orig:
            dups.setdefault(orig, []).append(c["id"])
    shown = sorted((c for c in cs if not (c.get("links") or {}).get("duplicate_of")),
                   key=lambda c: (*L.doc_key(c, files)[:3], c["id"]))
    out = []
    for c in shown:
        f, line = L.where(c)
        out.append({"id": c["id"] + (f" (also {', '.join(dups[c['id']])})" if c["id"] in dups else ""),
                    "cid": c["id"], "also": dups.get(c["id"], []),
                    "page": str(c.get("page") or "-"), "section": sections(f, line), "comment": comment_cell(c),
                    "response": md_cell(c.get("response")) or "*No response yet.*",
                    "status": c["status"], "now": now_at(c, with_diff)})
    return out


def table(rs: list[dict]) -> list[str]:
    keys = ("id", "page", "section", "comment", "response", "status", "now")
    lines = ["| " + " | ".join(h for h, _ in COLUMNS) + " |",
             "|" + "|".join("-" * w for _, w in COLUMNS) + "|"]
    for r in rs:
        lines.append("| " + " | ".join(esc(r[k]) if k == "section" else r[k] for k in keys) + " |")
    return lines


def counts_text(datas: list[dict]) -> str:
    cs = [c for d in datas for c in d["comments"]]
    shown = [c for c in cs if c["status"] != "duplicate"]
    by: dict[str, int] = {}
    for c in shown:
        by[c["status"]] = by.get(c["status"], 0) + 1
    order = [s for s in L.STATUSES if s in by]
    text = f"{len(shown)} comment{'' if len(shown) == 1 else 's'}: " + ", ".join(f"{by[s]} {s}" for s in order)
    folded = len(cs) - len(shown)
    return text + (f" (and {folded} repeated note{'' if folded == 1 else 's'}, folded in)." if folded else ".")


def content_key(t: "Target", sections: Sections, with_diff: bool, diff_link: str | None = None,
                rs: list[dict] | None = None) -> str:
    """A fingerprint of what a response table says: its tally, its rows and the diff
    it points to. The date in the header is left out, so the same answers give the
    same key on another day. `rs` is the table's rows, if they are already worked out."""
    datas = [d for _, d in t.rounds]
    body = [counts_text(datas), diff_link or "", *table(rows(datas, sections, with_diff) if rs is None else rs)]
    return hashlib.sha1("\n".join(body).encode()).hexdigest()[:16]


def head_state(repo: Path, reviews_dir: Path, docs: list[Path]) -> str:
    head = sends.git(repo, "rev-parse", "--short=10", "HEAD", check=False)
    if not head:
        return ""
    try:
        dirty = bool(sends.unsent_changes(repo, reviews_dir, docs))
    except SystemExit:
        dirty = False
    return f" (commit `{head}`{', with edits not yet committed' if dirty else ''})"


def markdown(t: Target, title: str, repo: Path, reviews_dir: Path, docs: list[Path],
             diff_name: str | None, diff_link: str | None = None) -> str:
    """The response document: a short header, then the table. `diff_name` is the
    diff PDF beside it (None: no diff); `diff_link`, a URL to it, replaces the name."""
    datas = [d for _, d in t.rounds]
    s = t.send
    when = f" (commit `{s['short']}`)" if s else ""
    lines: list[str] = []
    if t.kind == "round":
        r = datas[0]["round"]
        lines += [f"# Responses to {r['reviewer']}, round {r['round']}", "", f"*{esc(title)}*", ""]
        on = (f"on the version sent {s['id']}{when}" if s else
              f"on the version built from commit `{L.sent_commit(r)[:10]}`" if L.sent_commit(r) else "")
        lines.append(f"Your comments {on}{', ' if on else ''}received {r.get('received', '?')}. "
                     f"Responses as of {date.today().isoformat()}{head_state(repo, reviews_dir, docs)}.")
        reader = "you"
    else:
        who = [f"{d['round']['reviewer']} ({d['round']['prefix']}, received {d['round'].get('received', '?')})"
               for d in datas]
        joined = who[0] if len(who) == 1 else ", ".join(who[:-1]) + " and " + who[-1]
        lines += [f"# Responses to comments on the version sent {s['id']}", "", f"*{esc(title)}*", "",
                  f"Comments from {joined} on the version sent {s['id']}{when}. "
                  f"Responses as of {date.today().isoformat()}{head_state(repo, reviews_dir, docs)}."]
        reader = "you all"
    lines += ["", counts_text(datas), ""]
    if diff_name:
        where = f"[the diff PDF]({diff_link})" if diff_link else f"`{diff_name}`"
        lines += [f"Changes since the version {reader} read are marked in {where}: added text is blue, deleted "
                  "text red and in [brackets], and each comment's ID sits in the right margin beside its passage "
                  "(red while open, amber partly done or deferred, green resolved, grey declined). "
                  "*p.* is the page in the version you read; *Now at* is the page and line in the diff.", ""]
    else:
        lines += ["*p.* is the page in the version you read; *Now at* is the source file and line of each change.", ""]
    lines += table(rows(datas, Sections(docs, repo), with_diff=bool(diff_name)))
    return "\n".join(lines) + "\n"


# ---------------------------------------------------------------------------
# Word
# ---------------------------------------------------------------------------

def pandoc_cmd() -> list[str] | None:
    """Quarto's bundled pandoc, else one on PATH."""
    q = shutil.which("quarto")
    if q:
        return [q, "pandoc"]
    p = shutil.which("pandoc")
    return [p] if p else None


TABLE_BORDERS = ("<w:tblBorders>"
                 + "".join(f'<w:{edge} w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>'
                           for edge in ("top", "left", "bottom", "right", "insideH", "insideV"))
                 + "</w:tblBorders>")


def patch_reference(src: Path, dst: Path) -> None:
    """Pandoc's default Word styles, made fit for a wide table: landscape pages
    with narrow margins, 10 pt text, and ruled table cells."""
    tmp = dst.with_suffix(".tmp")
    with zipfile.ZipFile(src) as zin, zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as zout:
        for item in zin.infolist():
            data = zin.read(item.filename)
            if item.filename == "word/document.xml":
                data = data.decode().replace(
                    "<w:sectPr>", '<w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/>'
                    '<w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080" w:header="720" '
                    'w:footer="720" w:gutter="0"/>', 1).encode()
            elif item.filename == "word/styles.xml":
                s = data.decode()
                s = re.sub(r'(<w:style w:type="table" w:default="1" w:styleId="Table">.*?<w:tblPr>)',
                           lambda m: m.group(1) + TABLE_BORDERS, s, count=1, flags=re.S)
                s = re.sub(r'(<w:rPrDefault>.*?<w:sz w:val=")\d+("\s*/>\s*<w:szCs w:val=")\d+',
                           r"\g<1>20\g<2>20", s, count=1, flags=re.S)
                data = s.encode()
            zout.writestr(item, data)
    os.replace(tmp, dst)


def widen_tables(docx: Path) -> None:
    """Pandoc sizes table columns for a 5.5 in text width, whatever the page; scale
    them to the landscape page, keeping their proportions."""
    def grid(m: re.Match) -> str:
        ws = [int(w) for w in re.findall(r'w:w="(\d+)"', m.group(0))]
        total = sum(ws) or 1
        return "<w:tblGrid>" + "".join(f'<w:gridCol w:w="{round(w * TEXT_WIDTH / total)}" />' for w in ws) \
            + "</w:tblGrid>"
    tmp = docx.with_name(docx.name + ".wide")
    with zipfile.ZipFile(docx) as zin, zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as zout:
        for item in zin.infolist():
            data = zin.read(item.filename)
            if item.filename == "word/document.xml":
                xml = re.sub(r"<w:tblGrid>.*?</w:tblGrid>", grid, data.decode(), flags=re.S)
                # Quick Look does not inherit the rules from the reference table style.
                data = xml.replace("<w:tblLayout", TABLE_BORDERS + "<w:tblLayout").encode()
            zout.writestr(item, data)
    os.replace(tmp, docx)


WORD_NEEDS_QUARTO = "Word needs Quarto or pandoc on PATH."


def to_docx(md: Path, out: Path, work: Path) -> Path | None:
    """`md` as a Word document at `out`; None (with a note) when there is no pandoc."""
    cmd = pandoc_cmd()
    if not cmd:
        print(f"  {out.name} was not written. {WORD_NEEDS_QUARTO}")
        return None
    ref = work / REFERENCE_DOCX
    if not ref.exists():
        work.mkdir(parents=True, exist_ok=True)
        raw = work / "pandoc-reference.docx"
        r = subprocess.run([*cmd, "-o", str(raw), "--print-default-data-file", "reference.docx"],
                           capture_output=True, text=True)
        if r.returncode != 0:
            print(f"  no {out.name}: pandoc failed: {r.stderr.strip()[:300]}")
            return None
        patch_reference(raw, ref)
    tmp = out.with_name(out.name + ".tmp.docx")
    # Citations off: an @ in a response is an @, not a reference to look up.
    r = subprocess.run([*cmd, str(md), "-f", "markdown-citations", "-t", "docx", "--reference-doc", str(ref),
                        "-o", str(tmp)], capture_output=True, text=True)
    if r.returncode != 0:
        tmp.unlink(missing_ok=True)
        print(f"  no {out.name}: pandoc failed: {r.stderr.strip()[:300]}")
        return None
    widen_tables(tmp)
    os.replace(tmp, out)
    return out


# ---------------------------------------------------------------------------
# respond
# ---------------------------------------------------------------------------

class Paper:
    """The paper respond works on: its settings, documents and folders."""

    def __init__(self, reviews_dir: Path, root: str | None = None):
        self.repo = Path.cwd()
        self.cfg = L.settings()
        self.root = sends.root_document(self.cfg, self.repo, root)
        self.docs = sends.documents(self.cfg, self.repo, self.root)
        self.reviews_dir = reviews_dir.resolve()
        self.work = self.repo / self.cfg.get("work_dir", ".scriptorium")
        self.title = sends.paper_title(self.repo, self.root)

    def can_diff(self) -> bool:
        if texdiff.latexdiff(texdiff.tex_env()):
            return True
        print(f"  {texdiff.MISSING_LATEXDIFF} *Now at* gives source lines; --no-diff skips this note.")
        return False

    def lead_author(self) -> str | None:
        people = sends.coauthors(self.cfg, self.repo, self.root)
        return next((p["name"] for p in people.values() if p.get("author") == 1), None)


def write_round(p: Paper, rd: Path, data: dict, *, diff: bool, docx: bool, author: str | None,
                rebuild: bool) -> dict:
    """Everything for one round. Returns {md, docx, diff, replied} (paths or None)."""
    from . import review
    out: dict = {"md": rd / "response.md", "docx": None, "diff": None, "replied": None}
    r = data["round"]
    if diff and not p.can_diff():
        diff = False
    if diff:
        if review.diff_round(rd, data, p.repo, p.cfg, p.root, p.docs, p.reviews_dir, rebuild=rebuild, quiet=True):
            out["diff"] = rd / "diff.pdf"
        else:
            print(f"  {r['prefix']}: no diff, so *Now at* gives source lines")
    elif review.relocate_comments(data, review.working_index(p.repo, p.root, p.docs), every=True):
        L.save(rd, data)
    registry = sends.load_registry(p.reviews_dir)
    t = Target("round", [(rd, data)], sends.round_send(r, registry["sends"]), registry)
    has_diff = bool(out["diff"] or (not diff and r.get("diff") and (rd / "diff.pdf").exists()))
    out["md"].write_text(markdown(t, p.title, p.repo, p.reviews_dir, p.docs, "diff.pdf" if has_diff else None), encoding="utf-8")
    out["target"] = t
    if not has_diff:
        out["diff"] = None
    elif not out["diff"]:
        out["diff"] = rd / "diff.pdf"
    if docx:
        out["docx"] = to_docx(out["md"], rd / "response.docx", p.work)
    if r.get("source", "pdf") == "pdf" and (rd / r.get("pdf", "annotated.pdf")).exists():
        out["missing"] = review.write_reply_pdf(rd, data, author or p.lead_author() or "Author response")
        out["replied"] = rd / "replied.pdf"
    return out


def write_send(p: Paper, t: Target, *, diff: bool, docx: bool, rebuild: bool) -> dict:
    """The combined table for everyone who commented on one send, with one diff
    carrying all their IDs. Only the source locations are updated in each ledger."""
    from . import review
    stem = f"responses-{t.send['id']}"
    out: dict = {"md": p.reviews_dir / f"{stem}.md", "docx": None, "diff": None}
    index = review.working_index(p.repo, p.root, p.docs)
    for rd, data in t.rounds:
        if review.relocate_comments(data, index, every=True):
            L.save(rd, data)
    datas = [copy.deepcopy(d) for _, d in t.rounds]
    diff_name = None
    if diff and p.can_diff():
        pl = review.plain_diff(t.send["id"], p.repo, p.cfg, p.root, p.docs, p.reviews_dir, rebuild=rebuild)
        out["diff"] = p.reviews_dir / f"{stem}-diff.pdf"
        review.mark_diff(pl["pdf"], datas, out["diff"], pl["label"])
        diff_name = out["diff"].name
    combined = Target("send", [(rd, d) for (rd, _), d in zip(t.rounds, datas)], t.send, t.registry)
    out["md"].write_text(markdown(combined, p.title, p.repo, p.reviews_dir, p.docs, diff_name), encoding="utf-8")
    out["target"] = combined
    if docx:
        out["docx"] = to_docx(out["md"], p.reviews_dir / f"{stem}.docx", p.work)
    return out


def safe_name(ref: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]+", "-", ref).strip("-") or "responses"


def report(label: str, out: dict, folder: Path, datas: list[dict]) -> None:
    names = [v.name for k, v in out.items() if isinstance(v, Path) and k != "md"]
    print(f"{label}: {out['md'].name}{', ' + ', '.join(names) if names else ''} -> {os.path.relpath(folder)}/")
    print(f"  {counts_text(datas)}")
    opened = [c["id"] for d in datas for c in d["comments"] if c["status"] not in L.CLOSED]
    if opened:
        print(f"  no final response yet ({len(opened)}): {', '.join(opened)}")


def respond(ref: str, reviews_dir: Path, *, diff: bool = True, docx: bool = True, author: str | None = None,
            rebuild: bool = False, root: str | None = None) -> tuple[Target, dict]:
    """Write the response files for a round (and its send's combined table, when
    others commented on the same version) or for a send. Returns the target and
    the files of the thing named."""
    p = Paper(reviews_dir, root)
    t = resolve(ref, reviews_dir)
    if t.kind == "round":
        rd, data = t.rounds[0]
        out = write_round(p, rd, data, diff=diff, docx=docx, author=author, rebuild=rebuild)
        report(data["round"]["prefix"], out, rd, [data])
        if t.send:
            others = rounds_on(t.send, p.reviews_dir, t.registry)
            if len(others) > 1:
                both = Target("send", others, t.send, t.registry)
                combined = write_send(p, both, diff=diff, docx=docx, rebuild=False)
                out["combined"] = combined
                report(f"everyone on {t.send['id']}", combined, p.reviews_dir, [d for _, d in others])
        t.rounds = [(rd, L.load(rd))]
        return t, out
    out = write_send(p, t, diff=diff, docx=docx, rebuild=rebuild)
    report(f"everyone on {t.send['id']}", out, p.reviews_dir, [d for _, d in t.rounds])
    return t, out


def cmd_respond(a) -> int:
    respond(a.what, a.reviews_dir, diff=not a.no_diff, docx=not a.no_docx, author=a.author,
            rebuild=a.rebuild, root=a.root)
    return 0


def main(argv: list[str] | None = None, prog: str | None = None) -> int:
    ap = argparse.ArgumentParser(prog=prog, description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--reviews-dir", type=Path, default=L.default_reviews_dir())
    ap.add_argument("--root", help="the root .qmd (default: manuscript.qmd, or the one with includes)")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("respond", help="the comment/response table, its Word copy, the diff and the replied PDF")
    p.add_argument("what", help="a round (JS3), or a send (2026-11-05) for everyone who commented on it")
    p.add_argument("--no-diff", action="store_true", help="leave the diff PDF as it is; Now at gives source lines")
    p.add_argument("--no-docx", action="store_true", help="markdown only")
    p.add_argument("--author", help="the name on the replies in replied.pdf (default: the paper's first author)")
    p.add_argument("--rebuild", action="store_true", help="build the diff again even if nothing has changed")
    p.set_defaults(fn=cmd_respond)
    a = ap.parse_args(argv)
    try:
        return a.fn(a)
    except subprocess.CalledProcessError as e:
        print(f"error: {' '.join(map(str, e.cmd))} failed", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())

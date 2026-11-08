"""Word (.docx) files: the stamp `send` puts in a copy, and the comments and
tracked changes a coauthor puts back.

A copy sent as Word carries its build in custom document properties
(scriptorium-build, -send, -document), which Word keeps through edits and
saves. Reading one back gives:

- every comment (word/comments.xml) with the text it is anchored to
  (commentRangeStart/End in the body), its replies (commentsExtended.xml, the
  threads Word 2013+ writes) and whether it was marked done;
- every tracked change (w:ins, w:del, moves), grouped by author and sentence
  into one suggestion each: the sentence as sent and as the coauthor would
  have it.

Text positions are offsets into each paragraph's text *as sent* (deletions
kept, insertions left out), which is the text the sources are matched against.
Google Docs exported as Word read the same way.
"""

from __future__ import annotations

import io
import re
import zipfile
from dataclasses import dataclass, field
from pathlib import Path
from xml.etree import ElementTree as ET

W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
W14 = "http://schemas.microsoft.com/office/word/2010/wordml"
W15 = "http://schemas.microsoft.com/office/word/2012/wordml"
CUSTOM = "http://schemas.openxmlformats.org/officeDocument/2006/custom-properties"
VT = "http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"
PKG_REL = "http://schemas.openxmlformats.org/package/2006/relationships"
CT = "http://schemas.openxmlformats.org/package/2006/content-types"
CUSTOM_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties"
CUSTOM_CT = "application/vnd.openxmlformats-officedocument.custom-properties+xml"
FMTID = "{D5CDD505-2E9C-101B-9397-08002B2CF9AE}"   # the one Office uses for user-defined properties
PREFIX = "scriptorium-"


def q(ns: str, tag: str) -> str:
    return f"{{{ns}}}{tag}"


# ---------------------------------------------------------------------------
# The stamp: custom document properties
# ---------------------------------------------------------------------------

def stamp(path: Path, props: dict[str, str]) -> None:
    """Set scriptorium-<key> custom properties on the .docx at `path`, in place."""
    with zipfile.ZipFile(path) as z:
        parts = {i.filename: z.read(i.filename) for i in z.infolist()}
    root = ET.fromstring(parts["docProps/custom.xml"]) if "docProps/custom.xml" in parts else \
        ET.Element(q(CUSTOM, "Properties"))
    ET.register_namespace("", CUSTOM)
    ET.register_namespace("vt", VT)
    have = {p.get("name"): p for p in root.findall(q(CUSTOM, "property"))}
    pid = max([int(p.get("pid", "1")) for p in have.values()] + [1])
    for k, v in props.items():
        name = PREFIX + k
        p = have.get(name)
        if p is None:
            pid += 1
            p = ET.SubElement(root, q(CUSTOM, "property"), fmtid=FMTID, pid=str(pid), name=name)
        for child in list(p):
            p.remove(child)
        ET.SubElement(p, q(VT, "lpwstr")).text = str(v)
    parts["docProps/custom.xml"] = ET.tostring(root, xml_declaration=True, encoding="UTF-8")

    ct = parts["[Content_Types].xml"].decode()
    if "/docProps/custom.xml" not in ct:
        ct = ct.replace("</Types>", f'<Override PartName="/docProps/custom.xml" ContentType="{CUSTOM_CT}"/></Types>')
        parts["[Content_Types].xml"] = ct.encode()
    rels = parts.get("_rels/.rels", b"").decode()
    if CUSTOM_REL not in rels:
        rid = "rIdScriptorium"
        rels = rels.replace("</Relationships>",
                            f'<Relationship Id="{rid}" Type="{CUSTOM_REL}" Target="docProps/custom.xml"/></Relationships>')
        parts["_rels/.rels"] = rels.encode()
    tmp = path.with_name(path.name + ".tmp")
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as z:
        for name, data in parts.items():
            z.writestr(name, data)
    tmp.replace(path)


def read_stamp(src: Path | bytes) -> dict[str, str]:
    """The scriptorium-<key> custom properties of a .docx, without the prefix."""
    with zipfile.ZipFile(io.BytesIO(src) if isinstance(src, bytes) else src) as z:
        if "docProps/custom.xml" not in z.namelist():
            return {}
        root = ET.fromstring(z.read("docProps/custom.xml"))
    out = {}
    for p in root.findall(q(CUSTOM, "property")):
        name = p.get("name") or ""
        if name.startswith(PREFIX):
            out[name[len(PREFIX):]] = "".join(p.itertext()).strip()
    return out


# ---------------------------------------------------------------------------
# Reading the body
# ---------------------------------------------------------------------------

@dataclass
class Change:
    kind: str           # "ins" or "del"
    author: str
    date: str | None
    para: int
    start: int          # offset in the paragraph's text as sent
    text: str


@dataclass
class Para:
    """A paragraph as segments of (kind, text): kind None for text as sent and
    kept, "del" for text the coauthor deleted, "ins" for text they inserted."""
    segs: list = field(default_factory=list)
    sent: str = ""      # the text as sent: deletions kept, insertions out
    now: str = ""       # the text as the coauthor left it

    def add(self, kind: str | None, text: str) -> None:
        if self.segs and self.segs[-1][0] == kind:
            self.segs[-1] = (kind, self.segs[-1][1] + text)
        else:
            self.segs.append((kind, text))
        if kind != "ins":
            self.sent += text
        if kind != "del":
            self.now += text

    def now_span(self, a: int, b: int) -> str:
        """The coauthor's version of sent[a:b]: what they kept of it, and what they
        inserted inside it or at either end."""
        out, pos = [], 0
        for kind, text in self.segs:
            if kind == "ins":
                if a <= pos <= b:
                    out.append(text)
                continue
            lo, hi = max(a, pos), min(b, pos + len(text))
            if kind is None and lo < hi:
                out.append(text[lo - pos:hi - pos])
            pos += len(text)
        return "".join(out)


@dataclass
class Comment:
    id: str
    author: str
    date: str | None
    text: str
    para_id: str | None = None
    parent: str | None = None
    done: bool = False
    start: tuple[int, int] | None = None   # (paragraph, offset in its text as sent)
    end: tuple[int, int] | None = None
    replies: list = field(default_factory=list)


@dataclass
class Docx:
    paras: list[Para]
    comments: list[Comment]
    changes: list[Change]
    stamp: dict


def _date(s: str | None) -> str | None:
    return s[:16] if s else None


def _text_of(el) -> str:
    out = []
    for e in el.iter():
        if e.tag in (q(W, "t"), q(W, "delText")):
            out.append(e.text or "")
        elif e.tag in (q(W, "tab"), q(W, "br"), q(W, "cr")):
            out.append(" ")
        elif e.tag == q(W, "noBreakHyphen"):
            out.append("-")
    return "".join(out)


def read(src: Path | bytes) -> Docx:
    with zipfile.ZipFile(io.BytesIO(src) if isinstance(src, bytes) else src) as z:
        names = set(z.namelist())
        body = ET.fromstring(z.read("word/document.xml")).find(q(W, "body"))
        cxml = ET.fromstring(z.read("word/comments.xml")) if "word/comments.xml" in names else None
        cext = ET.fromstring(z.read("word/commentsExtended.xml")) if "word/commentsExtended.xml" in names else None
    st = read_stamp(src)

    comments: dict[str, Comment] = {}
    for c in (cxml.findall(q(W, "comment")) if cxml is not None else []):
        ps = c.findall(q(W, "p"))
        text = "\n".join(t for t in (_text_of(p).strip() for p in ps) if t)
        last = ps[-1].get(q(W14, "paraId")) if ps else None
        comments[c.get(q(W, "id"))] = Comment(c.get(q(W, "id")), c.get(q(W, "author")) or "", _date(c.get(q(W, "date"))),
                                              text, para_id=last)
    by_para = {c.para_id: c for c in comments.values() if c.para_id}
    for e in (cext.findall(q(W15, "commentEx")) if cext is not None else []):
        c = by_para.get(e.get(q(W15, "paraId")))
        if c:
            c.done = e.get(q(W15, "done")) == "1"
            parent = by_para.get(e.get(q(W15, "paraIdParent")))
            c.parent = parent.id if parent else None

    paras: list[Para] = []
    changes: list[Change] = []
    SKIP = {q(W, "pPr"), q(W, "rPr"), q(W, "drawing"), q(W, "pict"), q(W, "object"), q(W, "footnoteReference"),
            q(W, "endnoteReference"), q(W, "fldChar"), q(W, "instrText"), q(W, "p")}

    def walk_para(p) -> Para:
        para = Para()
        pi = len(paras)

        def add(text: str, mode: str | None, author: str, date: str | None) -> None:
            if not text:
                return
            if mode is not None:
                last = changes[-1] if changes else None
                at = len(para.sent)
                if last and last.kind == mode and last.para == pi and last.author == author and \
                        (last.start + len(last.text) == at if mode == "del" else last.start == at):
                    last.text += text
                else:
                    changes.append(Change(mode, author, date, pi, at, text))
            para.add(mode, text)

        def walk(el, mode: str | None, author: str, date: str | None) -> None:
            for ch in el:
                tag = ch.tag
                if tag in SKIP:
                    continue
                if tag in (q(W, "ins"), q(W, "moveTo")):
                    walk(ch, "ins", ch.get(q(W, "author")) or "", _date(ch.get(q(W, "date"))))
                elif tag in (q(W, "del"), q(W, "moveFrom")):
                    walk(ch, "del", ch.get(q(W, "author")) or "", _date(ch.get(q(W, "date"))))
                elif tag == q(W, "commentRangeStart"):
                    c = comments.get(ch.get(q(W, "id")))
                    if c and c.start is None:
                        c.start = (pi, len(para.sent))
                elif tag == q(W, "commentRangeEnd"):
                    c = comments.get(ch.get(q(W, "id")))
                    if c:
                        c.end = (pi, len(para.sent))
                elif tag == q(W, "commentReference"):
                    c = comments.get(ch.get(q(W, "id")))
                    if c and c.start is None:
                        c.start = c.end = (pi, len(para.sent))
                elif tag == q(W, "r"):
                    for rc in ch:
                        if rc.tag in (q(W, "t"), q(W, "delText")):
                            add(rc.text or "", mode, author, date)
                        elif rc.tag in (q(W, "tab"), q(W, "br"), q(W, "cr")):
                            add(" ", mode, author, date)
                        elif rc.tag == q(W, "noBreakHyphen"):
                            add("-", mode, author, date)
                        elif rc.tag == q(W, "commentReference"):
                            c = comments.get(rc.get(q(W, "id")))
                            if c and c.start is None:
                                c.start = c.end = (pi, len(para.sent))
                else:   # hyperlinks, smart tags, simple fields, content controls: their runs count
                    walk(ch, mode, author, date)

        walk(p, None, "", None)
        return para

    if body is not None:
        for p in body.iter(q(W, "p")):
            paras.append(walk_para(p))

    top = []
    for c in comments.values():
        if c.parent and c.parent in comments:
            root = comments[c.parent]
            while root.parent and root.parent in comments:
                root = comments[root.parent]
            root.replies.append({"author": c.author, "text": c.text, "date": c.date})
        else:
            top.append(c)
    return Docx(paras, top, changes, st)


# ---------------------------------------------------------------------------
# Sentences, and what a coauthor's marks become
# ---------------------------------------------------------------------------

ABBREV = {"e.g.", "i.e.", "fig.", "figs.", "eq.", "eqs.", "sec.", "ref.", "refs.", "al.", "vs.", "cf.",
          "approx.", "no.", "resp.", "etc.", "ca.", "dr.", "prof."}


def sentence_spans(text: str) -> list[tuple[int, int]]:
    """(start, end) of each sentence in `text`, the way the PDF reader splits them."""
    spans, start = [], 0
    toks = list(re.finditer(r"\S+", text))
    for k, m in enumerate(toks):
        w = m.group()
        prev = toks[k - 1].group().lower() if k else ""
        nxt = toks[k + 1].group() if k + 1 < len(toks) else ""
        ends = re.search(r"[.?!][\"'”’)\]]*$", w) and w.lower() not in ABBREV and not re.fullmatch(r"[A-Z]\.", w) \
            and not (re.fullmatch(r"S?\d+[.:]", w) and prev in ("figure", "fig.", "table", "scheme"))
        if (ends and (not nxt or re.match(r"[A-Z0-9(\[“\"]", nxt))) or not nxt:
            spans.append((start, m.end()))
            start = toks[k + 1].start() if nxt else m.end()
    return spans or ([(0, len(text))] if text.strip() else [])


def sentences_over(text: str, a: int, b: int) -> list[tuple[int, int]]:
    """The sentences of `text` that the span [a, b] touches (a point touches the one it is in)."""
    spans = sentence_spans(text)
    hit = [s for s in spans if s[0] <= max(a, b - 1) and a <= s[1] and (b > a or s[0] <= a <= s[1])]
    if not hit and spans:
        hit = [min(spans, key=lambda s: min(abs(s[0] - a), abs(s[1] - a)))]
    return hit


def comment_items(doc: Docx, author: str | None = None) -> list[dict]:
    """One intake item per comment: its text, the words it is anchored to and the
    sentences around them (as sent), in document order."""
    out = []
    for c in doc.comments:
        if author and c.author and c.author != author:
            continue
        item = {"type": "Comment", "author": c.author, "created": c.date, "comment": c.text, "replies": c.replies,
                "source_ref": c.id, "flags": ["resolved_in_source"] if c.done else []}
        place(doc, item, c.start, c.end)
        out.append(item)
    return out


def place(doc: Docx, item: dict, start: tuple[int, int] | None, end: tuple[int, int] | None) -> None:
    """Fill quote, quote_kind, context and the order key of `item` from a range in `doc`."""
    if start is None:
        item.update(quote="", quote_kind="none", context=[], order=(len(doc.paras), 0))
        return
    end = end or start
    (pa, a), (pb, b) = sorted([start, end])
    context, parts = [], []
    for pi in range(pa, pb + 1):
        t = doc.paras[pi].sent
        lo, hi = (a if pi == pa else 0), (b if pi == pb else len(t))
        parts.append(t[lo:hi])
        context += [t[x:y] for x, y in sentences_over(t, lo, hi)]
    quote = " ".join(x.strip() for x in parts if x.strip())
    kind = "highlight"
    if not quote and (pa, a) != (pb, b):   # a comment only on text the coauthor inserted
        quote = doc.paras[pa].now_span(a, b if pb == pa else len(doc.paras[pa].sent)).strip()
    if not quote:                          # a comment on a point: it is about the sentence there
        quote, kind = " ".join(context), "line"
    item.update(quote=re.sub(r"\s+", " ", quote), quote_kind=kind, context=context, order=(pa, a))


def suggestion_items(doc: Docx, author: str | None = None) -> list[dict]:
    """Tracked changes, one item per author and sentence: the sentence as sent and
    as they would have it. Word marks every keystroke; a coauthor means a sentence."""
    by: dict[tuple[int, str], list] = {}
    for ch in doc.changes:
        if author and ch.author and ch.author != author:
            continue
        text = doc.paras[ch.para].sent
        spans = sentences_over(text, ch.start, ch.start + (len(ch.text) if ch.kind == "del" else 0))
        if spans:
            by.setdefault((ch.para, ch.author), []).append((spans[0][0], spans[-1][1], ch))
    out = []
    for (pi, who), found in sorted(by.items()):
        groups: list[list] = []
        for s, e, ch in sorted(found, key=lambda x: (x[0], x[1])):
            if groups and s < groups[-1][1]:   # the same sentence, or one a change runs into
                groups[-1][1] = max(groups[-1][1], e)
                groups[-1][2].append(ch)
            else:
                groups.append([s, e, [ch]])
        para = doc.paras[pi]
        for s, e, chs in groups:
            old, new = para.sent[s:e].strip(), para.now_span(s, e).strip()
            if re.sub(r"\s+", " ", old) == re.sub(r"\s+", " ", new):
                continue
            dates = sorted(d for d in (ch.date for ch in chs) if d)
            item = {"type": "Suggestion", "author": who, "created": dates[-1] if dates else None,
                    "comment": f"(suggested) {new}" if new else "(delete)", "replies": [],
                    "source_ref": f"changes@{pi}:{s}", "flags": [], "suggestion": {"old": old, "new": new}}
            item.update(quote=re.sub(r"\s+", " ", old), quote_kind="highlight", context=[old], order=(pi, s))
            out.append(item)
    return sorted(out, key=lambda i: i["order"])


def find(doc: Docx, quote: str) -> tuple[tuple[int, int], tuple[int, int]] | None:
    """Where `quote` (a Google comment's quoted text) sits in `doc`: exactly, else
    the closest match of at least 85 %."""
    if not quote.strip():
        return None
    norm = lambda s: re.sub(r"\s+", " ", s.replace("’", "'").replace("“", '"').replace("”", '"'))  # noqa: E731
    qn = norm(quote).strip()
    for pi, p in enumerate(doc.paras):
        for text in (p.sent, p.now):
            t = norm(text)
            if len(t) != len(text):   # whitespace collapsed: positions shift; fall through to fuzzy
                continue
            k = t.find(qn)
            if k >= 0:
                return (pi, k), (pi, k + len(qn))
    from rapidfuzz import fuzz
    best = None
    for pi, p in enumerate(doc.paras):
        if not p.sent.strip():
            continue
        m = fuzz.partial_ratio_alignment(qn, p.sent, score_cutoff=85)
        if m and (best is None or m.score > best[0]):
            best = (m.score, pi, m.dest_start, m.dest_end)
    if best:
        return (best[1], best[2]), (best[1], best[3])
    return None

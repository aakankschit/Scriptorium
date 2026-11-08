"""Word files for the tests: a plain one, laid out as `quarto render --to docx`
lays out prose (a paragraph per source paragraph, text in runs), and what a
coauthor does to one in Word: comments (with replies, marked done or not) and
tracked changes. Edits find their words inside a run and split it, so they work
on Quarto's own files too."""

from __future__ import annotations

import copy
import io
import re
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

from scriptorium.wordfile import W, W14, W15

CT_MAIN = "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"
CT_COMMENTS = "application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"
CT_CEXT = "application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml"
REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
SPACE = "{http://www.w3.org/XML/1998/namespace}space"


def q(ns, tag):
    return f"{{{ns}}}{tag}"


def make(path: Path, paragraphs: list[str]) -> Path:
    body = "".join(f'<w:p><w:r><w:t xml:space="preserve">{_esc(t)}</w:t></w:r></w:p>' for t in paragraphs)
    parts = {
        "[Content_Types].xml": '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.'
        'openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/'
        'vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
        f'<Override PartName="/word/document.xml" ContentType="{CT_MAIN}"/></Types>',
        "_rels/.rels": '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.'
        'openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.'
        'org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
        "word/_rels/document.xml.rels": '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships '
        'xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>',
        "word/document.xml": f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="{W}" '
        f'xmlns:w14="{W14}"><w:body>{body}</w:body></w:document>',
    }
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        for name, data in parts.items():
            z.writestr(name, data)
    return path


def _esc(t: str) -> str:
    return t.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def text(path: Path | bytes) -> str:
    """Every paragraph's text, a line each, as Word shows it."""
    with zipfile.ZipFile(io.BytesIO(path) if isinstance(path, bytes) else path) as z:
        root = ET.fromstring(z.read("word/document.xml"))
    return "\n".join("".join(t.text or "" for t in p.iter(q(W, "t"))) for p in root.iter(q(W, "p")))


class Reviewer:
    """Open a .docx, mark it up as a coauthor would, save it under a new name."""

    def __init__(self, src: Path | bytes, author: str = "Willem Jespers", date: str = "2026-11-07T09:30:00Z"):
        raw = src if isinstance(src, bytes) else Path(src).read_bytes()
        with zipfile.ZipFile(io.BytesIO(raw)) as z:
            self.parts = {i.filename: z.read(i.filename) for i in z.infolist()}
        xml = self.parts["word/document.xml"].decode()
        for prefix, uri in re.findall(r'xmlns:(\w+)="([^"]+)"', xml):
            ET.register_namespace(prefix, uri)
        ET.register_namespace("w14", W14)
        ET.register_namespace("w15", W15)
        self.doc = ET.fromstring(self.parts["word/document.xml"])
        self.comments = ET.Element(q(W, "comments"))
        self.ext = ET.Element(q(W15, "commentsEx"))
        self.author, self.date = author, date
        self.n = 100

    def _next(self) -> str:
        self.n += 1
        return str(self.n)

    def _parents(self):
        return {c: p for p in self.doc.iter() for c in p}

    def _split(self, words: str):
        """The run holding exactly `words`, split out of the run it was in."""
        parents = self._parents()
        for r in self.doc.iter(q(W, "r")):
            if parents[r].tag in (q(W, "del"), q(W, "ins")):
                continue
            ts = r.findall(q(W, "t"))
            if len(ts) != 1 or words not in (ts[0].text or ""):
                continue
            t = ts[0].text
            k = t.index(words)
            parent = parents[r]
            at = list(parent).index(r)
            pieces = [p for p in (t[:k], words, t[k + len(words):])]
            runs = []
            for piece in pieces:
                nr = copy.deepcopy(r)
                nr.find(q(W, "t")).text = piece
                nr.find(q(W, "t")).set(SPACE, "preserve")
                runs.append(nr)
            parent.remove(r)
            for j, nr in enumerate(x for x, piece in zip(runs, pieces) if piece):
                parent.insert(at + j, nr)
            return parent, runs[1]
        raise AssertionError(f"no run holds {words!r}")

    def comment(self, words: str, note: str, replies: tuple = (), done: bool = False) -> "Reviewer":
        parent, run = self._split(words)
        ids = [self._next() for _ in range(1 + len(replies))]
        at = list(parent).index(run)
        for k, cid in enumerate(ids):
            parent.insert(at + k, ET.Element(q(W, "commentRangeStart"), {q(W, "id"): cid}))
        at = list(parent).index(run) + 1
        for k, cid in enumerate(ids):
            parent.insert(at + 2 * k, ET.Element(q(W, "commentRangeEnd"), {q(W, "id"): cid}))
            ref = ET.Element(q(W, "r"))
            ET.SubElement(ref, q(W, "commentReference"), {q(W, "id"): cid})
            parent.insert(at + 2 * k + 1, ref)
        bodies = [(self.author, note)] + list(replies)
        para_ids = []
        for cid, (who, body) in zip(ids, bodies):
            c = ET.SubElement(self.comments, q(W, "comment"), {q(W, "id"): cid, q(W, "author"): who,
                                                               q(W, "date"): self.date, q(W, "initials"): "X"})
            pid = f"{int(cid):08X}"
            para_ids.append(pid)
            p = ET.SubElement(c, q(W, "p"), {q(W14, "paraId"): pid})
            ET.SubElement(ET.SubElement(p, q(W, "r")), q(W, "t")).text = body
        for k, pid in enumerate(para_ids):
            attrs = {q(W15, "paraId"): pid, q(W15, "done"): "1" if done else "0"}
            if k:
                attrs[q(W15, "paraIdParent")] = para_ids[0]
            ET.SubElement(self.ext, q(W15, "commentEx"), attrs)
        return self

    def _change(self, kind: str, words: str, run_like) -> ET.Element:
        el = ET.Element(q(W, kind), {q(W, "id"): self._next(), q(W, "author"): self.author, q(W, "date"): self.date})
        r = copy.deepcopy(run_like)
        t = r.find(q(W, "t"))
        if kind == "del":
            t.tag = q(W, "delText")
        t.text = words
        t.set(SPACE, "preserve")
        el.append(r)
        return el

    def replace(self, old: str, new: str) -> "Reviewer":
        parent, run = self._split(old)
        at = list(parent).index(run)
        parent.remove(run)
        parent.insert(at, self._change("del", old, run))
        if new:
            parent.insert(at + 1, self._change("ins", new, run))
        return self

    def delete(self, words: str) -> "Reviewer":
        return self.replace(words, "")

    def insert(self, after: str, new: str) -> "Reviewer":
        parent, run = self._split(after)
        parent.insert(list(parent).index(run) + 1, self._change("ins", new, run))
        return self

    def save(self, out: Path) -> Path:
        parts = dict(self.parts)
        parts["word/document.xml"] = ET.tostring(self.doc, xml_declaration=True, encoding="UTF-8")
        if len(self.comments):
            parts["word/comments.xml"] = ET.tostring(self.comments, xml_declaration=True, encoding="UTF-8")
            parts["word/commentsExtended.xml"] = ET.tostring(self.ext, xml_declaration=True, encoding="UTF-8")
            ct = parts["[Content_Types].xml"].decode()
            if "/word/comments.xml" not in ct:
                ct = ct.replace("</Types>", f'<Override PartName="/word/comments.xml" ContentType="{CT_COMMENTS}"/>'
                                f'<Override PartName="/word/commentsExtended.xml" ContentType="{CT_CEXT}"/></Types>')
                parts["[Content_Types].xml"] = ct.encode()
            rels = parts.get("word/_rels/document.xml.rels", b"").decode()
            if "comments.xml" not in rels and rels:
                rels = rels.replace("</Relationships>",
                                    f'<Relationship Id="rIdC1" Type="{REL}/comments" Target="comments.xml"/>'
                                    '<Relationship Id="rIdC2" Type="http://schemas.microsoft.com/office/2011/'
                                    'relationships/commentsExtended" Target="commentsExtended.xml"/></Relationships>')
                parts["word/_rels/document.xml.rels"] = rels.encode()
        with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
            for name, data in parts.items():
                z.writestr(name, data)
        return out

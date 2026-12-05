"""Turn a reviewer's comments into a numbered, source-anchored ledger.

    scriptorium intake annotated.pdf --from JS [--round 3]
    scriptorium intake manuscript.docx SI.docx --from JS      Word copies sent back
    scriptorium intake --gdoc --from JS                       the Google Docs sent to JS
    scriptorium intake https://docs.google.com/document/d/... [--from JS]
    scriptorium locate [--round JS3] [--all]
    scriptorium reply-pdf JS3 [--author "A. Author"]
    scriptorium diff JS3 | --for JS | --since REF  [-o OUT]

`intake` reads every annotation (highlights and their comments, sticky notes,
free text, carets, strike-outs, ink, reply threads), pairs each sticky note
with the highlight beside it, numbers the comments in page order
(`JS3.01`, `JS3.02`, ...), crops the page around each one to a PNG, and
anchors each to the source line it refers to. With one sentence per line,
that line is the sentence the reviewer marked.

Anchoring matches the marked sentence on the page against every prose line of
the sources. Struck-out text in a latexdiff PDF is recognised by its colour
and left out, margin line numbers are ignored, and the page's position in the
document breaks ties between near-identical sentences. Anything uncertain is
flagged `needs_review` with its top candidates, for an agent or a person.

Word copies (from `send --formats docx`) give each comment with the words it
is anchored to, its replies, and every tracked change, grouped into one
suggestion per sentence (the sentence as sent and as the coauthor would have
it). Google Docs (from `send --formats gdoc`) give their comments the same way,
and their suggested edits through the Doc's Word export. Neither has pages, so
there are no crops; each comment is anchored within its own document (the
manuscript or the SI), at the commit the copy was made from.

`locate` moves every anchor to where its sentence sits now, after edits, and
marks it `same`, `moved`, `edited` or `gone`.

`reply-pdf` writes the reviewer's own PDF back with every comment prefixed by
its ID and your response threaded under it as a reply, as PDF viewers show
replies.

`diff` builds the latexdiff PDF of every change, in the manuscript and the SI,
since an earlier version (added text blue, deleted text red in brackets, line
numbers in the margin). For a round (`diff JS3`) that is the version the
reviewer read, and it finds each comment in the diff and writes the comment's
ID in the margin beside it, coloured by status, so open comments show where
rework remains; the letter and the replied PDF then cite "diff p. 5, line 12".
`--for JS` diffs since the version last sent to JS (see `scriptorium send`), and
`--since` since any send, tag or commit.

Run from the manuscript repository's root. `--commit` anchors against the
sources as they stood at that commit (the version the reviewer read), then
carries each anchor forward to the working tree. A PDF made by
`scriptorium send` carries that commit in a stamp, which intake reads itself.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import unicodedata
import zipfile
from contextlib import nullcontext, redirect_stderr, redirect_stdout
from dataclasses import dataclass, field
from datetime import date, datetime
from pathlib import Path
from types import SimpleNamespace
from xml.etree import ElementTree as ET

try:
    import pymupdf
    from rapidfuzz import fuzz, process
except ImportError:
    sys.exit("scriptorium's review commands need PyMuPDF and RapidFuzz: reinstall scriptorium, "
             "or `pip install pymupdf rapidfuzz numpy`.")

from . import __version__ as VERSION
from . import ledger as L
from . import sends, texdiff
from ._fs import rel_posix
from .ledger import initials_of, sent_commit  # noqa: F401  (used here and re-exported)
from .project import output_dir, walk_includes

MARKUP = {"Highlight", "Underline", "Squiggly", "StrikeOut"}
POINT = {"Text", "FreeText", "Caret"}
PAIR_REACH = 80.0  # points: how far a sticky note may sit from the highlight it explains
SKIP = {"Popup", "Link", "Widget"}
FRONT_MATTER_PROSE = {"title", "subtitle", "abstract", "keywords", "author", "authors",
                      "affiliations", "description", "summary", "thanks", "funding"}
MARGIN_ID = re.compile(r"^[A-Z]{1,4}\d+\.\d{2,3}$")  # comment IDs written into a diff PDF's margin
ABBREV = {"e.g.", "i.e.", "fig.", "figs.", "eq.", "eqs.", "sec.", "ref.", "refs.", "al.",
          "vs.", "cf.", "approx.", "no.", "resp.", "etc.", "ca.", "dr.", "prof."}


# ---------------------------------------------------------------------------
# Text normalisation: markdown source and PDF text folded to the same alphabet
# ---------------------------------------------------------------------------

def fold(s: str) -> str:
    s = unicodedata.normalize("NFKD", s)
    s = "".join(ch for ch in s if not unicodedata.combining(ch)).lower()
    return " ".join(re.findall(r"[a-z0-9]+", s))


# A citation group: `[@a]`, `[-@a]`, `[@a; @b, p. 3]`, `[see @a]` (a short prefix
# only, so a figure caption that happens to hold an `@` is never mistaken for one).
CITE_BRACKET = re.compile(r"\[[^\[\]@]{0,30}-?@[\w:.-]+[^\[\]]*\]")
CROSSREF = re.compile(r"-?@(?:fig|tbl|sec|eq|lst|thm|lem|cor|prp|def|exm|exr)-[\w-]+")
BARE_CITE = re.compile(r"(?<![\w.])-?@[\w:.-]+")


def md_text(s: str, front_matter: bool = False) -> str:
    """The words a markdown line puts on the page, near enough to match."""
    s = re.sub(r"<!--.*?-->", " ", s)
    s = re.sub(r"\{\{<.*?>\}\}", " ", s)
    s = CROSSREF.sub(" ", s)
    s = CITE_BRACKET.sub(" ", s)
    s = BARE_CITE.sub(" ", s)
    s = re.sub(r"\{[#.][^}]*\}", " ", s)
    s = re.sub(r"\]\([^)]*\)", "]", s)
    s = re.sub(r"\\[a-zA-Z]+", " ", s)
    s = re.sub(r"<[^>]+>", " ", s)
    if front_matter:
        s = re.sub(r"^\s*-?\s*[\w-]+:\s*[|>]?", " ", s)
    return s


# ---------------------------------------------------------------------------
# Source index
# ---------------------------------------------------------------------------

@dataclass
class Src:
    file: str
    line: int
    raw: str
    text: str
    pos: int


def read_at(commit: str | None):
    def reader(path: Path) -> str | None:
        if not commit:
            try:
                return path.read_text(errors="ignore", encoding="utf-8")
            except OSError:
                return None
        r = subprocess.run(["git", "show", f"{commit}:{path.as_posix()}"], capture_output=True, text=True,
                           encoding="utf-8" if sys.platform == "win32" else None)
        return r.stdout if r.returncode == 0 else None
    return reader


def build_index(files: list[Path], reader) -> list[Src]:
    out: list[Src] = []
    for f in files:
        text = reader(f)
        if text is None:
            continue
        file = f.as_posix()
        lines = text.splitlines()
        fm = bool(lines) and lines[0].strip() == "---"
        fm_key = None
        in_code = in_comment = False
        for i, raw in enumerate(lines, 1):
            st = raw.strip()
            if fm:
                if i > 1 and st == "---":
                    fm = False
                    continue
                m = re.match(r"([\w-]+):", raw)
                if m:
                    fm_key = m.group(1)
                if fm_key not in FRONT_MATTER_PROSE:
                    continue
            if st.startswith("```") or st.startswith("~~~"):
                in_code = not in_code
                continue
            if in_code:
                continue
            body = raw
            if in_comment:
                if "-->" not in body:
                    continue
                body, in_comment = body.split("-->", 1)[1], False
            if "<!--" in body and "-->" not in body.split("<!--", 1)[1]:
                body, in_comment = body.split("<!--", 1)[0], True
            t = fold(md_text(body, front_matter=fm))
            if len(t.split()) < 2:
                continue
            out.append(Src(file, i, raw, t, len(out)))
    return out


# ---------------------------------------------------------------------------
# PDF pages: words in reading order, struck text and margin numbers marked
# ---------------------------------------------------------------------------

@dataclass
class Word:
    rect: pymupdf.Rect
    text: str
    block: int
    line: int
    deleted: bool = False


@dataclass
class Page:
    words: list[Word]                 # everything, for quoting
    stream: list[int]                 # indices of kept words, reading order
    sentences: list[tuple[int, int]]  # spans over `stream`, inclusive


def is_struck_red(color: int) -> bool:
    r, g, b = (color >> 16) & 255, (color >> 8) & 255, color & 255
    return r > 150 and g < 90 and b < 90


def diff_mode(doc) -> bool:
    """latexdiff output: a meaningful share of red text beside blue text."""
    red = blue = total = 0
    for page in list(doc)[: min(len(doc), 8)]:
        for b in page.get_text("dict")["blocks"]:
            for ln in b.get("lines", []):
                for s in ln["spans"]:
                    n = len(s["text"].strip())
                    total += n
                    c = s["color"]
                    if is_struck_red(c):
                        red += n
                    elif (c & 255) > 150 and ((c >> 16) & 255) < 90:
                        blue += n
    return total > 0 and red / total > 0.005 and blue / total > 0.005


FLAGS = pymupdf.TEXT_DEHYPHENATE | pymupdf.TEXT_MEDIABOX_CLIP


def furniture_key(text: str, y: float) -> tuple[str, int]:
    return (re.sub(r"\d+", "#", fold(text)), round(y / 6))


def page_furniture(doc) -> set[tuple[str, int]]:
    """Running heads and feet: lines that recur near the same edge on many pages."""
    seen: dict[tuple[str, int], set[int]] = {}
    for page in doc:
        H = page.rect.height
        lines: dict[tuple[int, int], list] = {}
        for x0, y0, x1, y1, w, bno, lno, _ in page.get_text("words", flags=FLAGS):
            if y1 < 0.11 * H or y0 > 0.9 * H:
                lines.setdefault((bno, lno), []).append((y0, w))
        for ws in lines.values():
            seen.setdefault(furniture_key(" ".join(w for _, w in ws), ws[0][0]), set()).add(page.number)
    need = max(2, int(0.3 * len(doc)))
    return {k for k, pages in seen.items() if len(pages) >= need and k[0].strip()}


def read_page(page, diff: bool, furniture: set | None = None) -> Page:
    flags = FLAGS
    red: list[pymupdf.Rect] = []
    if diff:
        for b in page.get_text("dict", flags=flags)["blocks"]:
            for ln in b.get("lines", []):
                for s in ln["spans"]:
                    if is_struck_red(s["color"]) and s["text"].strip():
                        red.append(pymupdf.Rect(s["bbox"]))
    words: list[Word] = []
    for x0, y0, x1, y1, w, bno, lno, _ in page.get_text("words", flags=flags):
        w = re.sub(r":{2,}", " ", w).strip()  # latexdiff's wavy underline, extracted as colons
        if not w:
            continue
        r = pymupdf.Rect(x0, y0, x1, y1)
        centre = pymupdf.Point((x0 + x1) / 2, (y0 + y1) / 2)
        words.append(Word(r, w, bno, lno, deleted=any(centre in rr for rr in red)))
    width = page.rect.width
    skip: set[int] = set()
    if furniture:
        lines: dict[tuple[int, int], list[int]] = {}
        for i, w in enumerate(words):
            lines.setdefault((w.block, w.line), []).append(i)
        for ids in lines.values():
            key = furniture_key(" ".join(words[i].text for i in ids), words[ids[0]].rect.y0)
            if key in furniture:
                skip.update(ids)
    stream = [i for i, w in enumerate(words)
              if not w.deleted and i not in skip
              and not (w.text.isdigit() and (w.rect.x1 < 0.12 * width or w.rect.x0 > 0.9 * width))
              and not (MARGIN_ID.match(w.text) and w.rect.x0 > 0.7 * width)]
    sentences, start = [], 0
    for k, i in enumerate(stream):
        w = words[i].text
        prev = words[stream[k - 1]].text.lower() if k else ""
        ends = re.search(r"[.?!][\"'”’)\]]*$", w) and w.lower() not in ABBREV \
            and not re.fullmatch(r"[A-Z]\.", w) \
            and not (re.fullmatch(r"S?\d+[.:]", w) and prev in ("figure", "fig.", "table", "scheme"))
        nxt_i = stream[k + 1] if k + 1 < len(stream) else None
        nxt = words[nxt_i].text if nxt_i is not None else ""
        new_block = False
        if nxt_i is not None and words[nxt_i].block != words[i].block:
            a, b = words[i].rect, words[nxt_i].rect
            h = max(a.height, 1.0)
            new_block = abs(b.height - a.height) / h > 0.15 or (b.y0 - a.y1) > 0.9 * h
        if (ends and (not nxt or re.match(r"[A-Z0-9(\[“\"]", nxt))) or new_block or nxt_i is None:
            sentences.append((start, k))
            start = k + 1
    return Page(words, stream, sentences)


def words_in(page: Page, rects: list[pymupdf.Rect]) -> list[int]:
    """Words under a highlight. Highlights are often thinner than a word's box, so
    test horizontal cover and whether the mark crosses the word's middle."""
    hit = []
    for i, w in enumerate(page.words):
        r = w.rect
        mid = (r.y0 + r.y1) / 2
        for q in rects:
            cover = min(r.x1, q.x1) - max(r.x0, q.x0)
            if cover >= 0.5 * max(r.width, 1.0) and q.y0 - 1 <= mid <= q.y1 + 1:
                hit.append(i)
                break
    return hit


def line_at(page: Page, y: float) -> list[int]:
    """The stream words of the text line whose middle is nearest `y`."""
    lines: dict[tuple[int, int], list[int]] = {}
    for i in page.stream:
        w = page.words[i]
        lines.setdefault((w.block, w.line), []).append(i)
    if not lines:
        return []
    best = min(lines.values(),
               key=lambda ids: abs((page.words[ids[0]].rect.y0 + page.words[ids[0]].rect.y1) / 2 - y))
    return best


def context_for(page: Page, word_ids: list[int]) -> list[str]:
    """The sentences that the marked words fall in, as text."""
    pos = {i: k for k, i in enumerate(page.stream)}
    ks = sorted(pos[i] for i in word_ids if i in pos)
    if not ks and word_ids:
        # every marked word was struck: take the sentence nearest it
        y = page.words[word_ids[0]].rect.y0
        ks = [min(range(len(page.stream)), key=lambda k: abs(page.words[page.stream[k]].rect.y0 - y))] \
            if page.stream else []
    if not ks:
        return []
    out = []
    for a, b in page.sentences:
        if b >= ks[0] and a <= ks[-1]:
            out.append(" ".join(page.words[page.stream[k]].text for k in range(a, b + 1)))
    return out


# ---------------------------------------------------------------------------
# Matching
# ---------------------------------------------------------------------------

def page_ranges(pages: list[Page], index: list[Src]) -> dict[int, tuple[int, int]]:
    """Which stretch of the sources each page shows, from its confidently matched sentences."""
    texts = [s.text for s in index]
    found: dict[int, list[int]] = {}
    for pno, pg in enumerate(pages):
        sents = [fold(" ".join(pg.words[pg.stream[k]].text for k in range(a, b + 1)))
                 for a, b in pg.sentences]
        sents = [s for s in sents if len(s.split()) >= 8]
        if not sents or not texts:
            continue
        m = process.cdist(sents, texts, scorer=fuzz.ratio, workers=-1)
        for row in m:
            j = int(row.argmax())
            if row[j] >= 88:
                found.setdefault(pno, []).append(index[j].pos)
    ranges: dict[int, tuple[int, int]] = {}
    for pno, ps in found.items():
        ps.sort()
        # drop a lone stray match far from the rest of the page
        med = ps[len(ps) // 2]
        ps = [p for p in ps if abs(p - med) <= 120] or ps
        ranges[pno] = (0 if pno == 0 else ps[0] - 8, ps[-1] + 8)
    return ranges


def expected(ranges: dict[int, tuple[int, int]], pno: int) -> tuple[int, int] | None:
    near = [ranges[p] for p in (pno - 1, pno, pno + 1) if p in ranges]
    if not near:
        known = sorted(ranges)
        if not known:
            return None
        before = [p for p in known if p < pno]
        after = [p for p in known if p > pno]
        lo = ranges[before[-1]][1] if before else 0
        hi = ranges[after[0]][0] if after else 10 ** 9
        return (lo, hi)
    return (min(r[0] for r in near) - 3, max(r[1] for r in near) + 3)


def lenfactor(needle: str, line: str) -> float:
    """Penalise only a source line shorter than the text it is matched to: a short
    line can sit inside almost any sentence, while a sentence sitting inside a long
    line (a figure caption, a sentence split by an abbreviation) is a real match."""
    ln, ll = len(needle), len(line)
    if not ln or not ll:
        return 0.0
    if ll >= ln:
        return 1.0
    return 0.6 + 0.4 * min(1.0, (ll / ln) / 0.7)


def score_lines(index: list[Src], sentences: list[str], quote: str, window) -> list[tuple[float, int]]:
    texts = [s.text for s in index]
    sents = [fold(s) for s in sentences if len(fold(s)) >= 20]
    q = fold(quote)
    totals = [0.0] * len(index)
    per_sentence_best: list[int] = []
    if sents:
        m = process.cdist(sents, texts, scorer=fuzz.partial_ratio, workers=-1)
        for si, row in enumerate(m):
            best_j, best_v = 0, -1.0
            for j, v in enumerate(row):
                v = float(v) * lenfactor(sents[si], texts[j])
                if v > totals[j]:
                    totals[j] = v
                if v > best_v:
                    best_v, best_j = v, j
            per_sentence_best.append(best_j)
    if q:
        if len(q) >= 12:
            qs = process.cdist([q], texts, scorer=fuzz.partial_ratio, workers=-1)[0]
        else:
            qs = [100.0 if f" {q} " in f" {t} " else 0.0 for t in texts]
        wq = 0.5 if len(q) >= 40 else 0.2 if len(q) >= 12 else 0.1
        totals = [(1 - wq) * t + wq * float(v) if sents else float(v) * lenfactor(q, texts[j])
                  for j, (t, v) in enumerate(zip(totals, qs))]
    raw = list(totals)
    if window:
        lo, hi = window
        totals = [t + 6.0 if lo <= index[j].pos <= hi else t - 12.0 for j, t in enumerate(totals)]
    # exact ties go to the earlier line in document order (the main text before an SI)
    ranked = sorted(((t - index[j].pos * 1e-6, j) for j, t in enumerate(totals)), reverse=True)
    return ranked, per_sentence_best, raw


def anchor_for(index, sentences, quote, window) -> tuple[dict | None, list[str]]:
    if not index or not (sentences or quote):
        return None, ["needs_review", "no_text"]
    ranked, per_sentence, raw = score_lines(index, sentences, quote, window)
    (best, j), flags = ranked[0], []
    second = next(((t, k) for t, k in ranked[1:]
                   if index[k].file != index[j].file or abs(index[k].line - index[j].line) > 1), (0.0, -1))
    # Confidence rests on the text match alone; page position only breaks ties.
    if raw[j] < 80 or best - second[0] < 3:
        flags.append("needs_review")
    s = index[j]
    end = None
    same_file = [index[k].line for k in per_sentence if index[k].file == s.file]
    if same_file and max(same_file) > s.line and max(same_file) - s.line <= 4:
        end = max(same_file)
    cands = []
    for t, k in ranked[:6]:
        c = {"file": index[k].file, "line": index[k].line, "score": round(min(t, 100.0), 1)}
        if (c["file"], c["line"]) not in {(x["file"], x["line"]) for x in cands}:
            cands.append(c)
    return ({"file": s.file, "line": s.line, "end_line": end, "text": s.raw,
             "score": round(min(raw[j], 100.0), 1), "method": "fuzzy", "candidates": cands[:3]}, flags)


def relocate(anchor: dict, index: list[Src]) -> dict:
    """Where the anchored sentence sits in `index` now."""
    file, line = rel_posix(anchor["file"]), anchor["line"]
    target = fold(md_text(anchor.get("text") or ""))
    if not target or not index:
        return {"file": file, "line": line, "state": "gone"}
    best = None
    for s in index:
        r = fuzz.ratio(target, s.text)
        bonus = (2.0 if s.file == file else 0.0) - min(4.0, abs(s.line - line) / 25)
        key = r + bonus
        if best is None or key > best[0]:
            best = (key, r, s)
    _, r, s = best
    if r >= 97:
        state = "same" if (s.file, s.line) == (file, line) else "moved"
    elif r >= 65:
        state = "edited"
    else:
        return {"file": file, "line": line, "state": "gone"}
    return {"file": s.file, "line": s.line, "state": state}


# ---------------------------------------------------------------------------
# Annotations
# ---------------------------------------------------------------------------

def pdf_date(s: str | None) -> str | None:
    m = re.match(r"D:(\d{4})(\d{2})(\d{2})(\d{2})?(\d{2})?", s or "")
    if not m:
        return None
    y, mo, d, h, mi = m.groups()
    return f"{y}-{mo}-{d}" + (f"T{h}:{mi or '00'}" if h else "")


def quads_of(a) -> list[pymupdf.Rect]:
    v = a.vertices or []
    out = []
    for i in range(0, len(v) - 3, 4):
        out.append(pymupdf.Quad(v[i], v[i + 1], v[i + 2], v[i + 3]).rect)
    return out or [a.rect]


@dataclass
class Raw:
    xref: int
    page: int
    type: str
    rect: pymupdf.Rect
    quads: list
    content: str
    author: str
    created: str | None
    irt: int | None
    replies: list = field(default_factory=list)
    paired: "Raw | None" = None
    extra: list = field(default_factory=list)
    used: bool = False


def read_annotations(doc, author: str | None) -> list[Raw]:
    raws: list[Raw] = []
    for page in doc:
        for a in page.annots():
            t = a.type[1]
            if t in SKIP:
                continue
            info = a.info or {}
            who = (info.get("title") or "").strip()
            if author and who and who != author:
                continue
            irt = doc.xref_get_key(a.xref, "IRT")
            irt_x = int(irt[1].split()[0]) if irt[0] == "xref" else None
            raws.append(Raw(a.xref, page.number, t, pymupdf.Rect(a.rect),
                            quads_of(a) if t in MARKUP else [pymupdf.Rect(a.rect)],
                            (info.get("content") or "").strip(), who,
                            pdf_date(info.get("modDate") or info.get("creationDate")), irt_x))
    by_x = {r.xref: r for r in raws}
    top = []
    for r in raws:
        parent = by_x.get(r.irt) if r.irt else None
        if parent:
            while parent.irt and parent.irt in by_x:
                parent = by_x[parent.irt]
            parent.replies.append({"author": r.author, "text": r.content, "date": r.created})
        else:
            top.append(r)
    # Pair each sticky note with the bare highlight beside it, nearest pairs first.
    notes = [n for n in top if n.type in POINT]
    # Only marks that point at text pair with a note; a strike-out is its own
    # comment ("delete this") even when it carries no words.
    bare = [h for h in top if h.type in MARKUP - {"StrikeOut"} and not h.content]

    def gap(n: Raw, h: Raw) -> float:
        if h.rect.y0 - 6 <= n.rect.y0 <= h.rect.y1 + 6:
            return 0.0
        return min(abs(h.rect.y0 - n.rect.y0), abs(h.rect.y1 - n.rect.y0))

    pairs = sorted((gap(n, h), i, j) for i, n in enumerate(notes) for j, h in enumerate(bare)
                   if n.page == h.page and gap(n, h) <= PAIR_REACH)
    for _, i, j in pairs:
        if notes[i].paired is None and not bare[j].used:
            notes[i].paired, bare[j].used = bare[j], True
    # A bare highlight left over belongs to the nearest note (a note over two
    # highlights); with none near, it stands alone as a highlight-only comment.
    for h in bare:
        if h.used:
            continue
        near = [n for n in notes if n.page == h.page and gap(n, h) <= PAIR_REACH]
        if near:
            min(near, key=lambda n: gap(n, h)).extra.append(h)
            h.used = True
    # An empty sticky note with nothing under it is a stray click.
    for n in notes:
        if not n.content and not n.replies and n.paired is None:
            n.used = True
    return [r for r in top if not r.used]


# ---------------------------------------------------------------------------
# intake
# ---------------------------------------------------------------------------

def git_describe(commit: str | None) -> dict:
    def run(*args):
        r = subprocess.run(["git", *args], capture_output=True, text=True)
        return r.stdout.strip() if r.returncode == 0 else ""
    if commit:
        sha = run("rev-parse", "--short", commit) or commit
        return {"commit": sha, "dirty": False, "describe": f"the sources at commit `{sha}`"}
    head = run("rev-parse", "--short", "HEAD")
    dirty = bool(run("status", "--porcelain", "--untracked-files=no"))
    return {"commit": head or None, "dirty": dirty,
            "describe": f"the working tree at `{head}`" + (" (with uncommitted edits)" if dirty else "")
            if head else "the working tree"}


def crop(doc, c: dict, raw: Raw, word_rects: list, out: Path, zoom: float = 2.5) -> list[int]:
    page = doc[raw.page]
    W, H = page.rect.width, page.rect.height
    marks = word_rects or raw.quads
    ys = [r.y0 for r in marks] + [r.y1 for r in marks] + [raw.rect.y0, raw.rect.y1]
    y0, y1 = max(0, min(ys) - 34), min(H, max(ys) + 34)
    if y1 - y0 < 110:
        pad = (110 - (y1 - y0)) / 2
        y0, y1 = max(0, y0 - pad), min(H, y1 + pad)
    clip = pymupdf.Rect(18, y0, W - 18, y1) & page.rect
    box = pymupdf.Rect(marks[0])
    for r in marks[1:]:
        box |= r
    box = box + (-2, -2, 2, 2)
    added = [page.add_rect_annot(box)]
    if raw.type in POINT and not (raw.rect & page.rect).is_empty:
        added.append(page.add_rect_annot(pymupdf.Rect(raw.rect) + (-1, -1, 1, 1)))
    for a in added:
        a.set_colors(stroke=(0.85, 0.1, 0.1))
        a.set_border(width=1.4)
        a.update()
    try:
        pix = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), clip=clip)
        pix.save(out)
        return [pix.width, pix.height]
    finally:
        for a in added:
            page.delete_annot(a)


GDOC_URL = re.compile(r"https://docs\.google\.com/document/d/([\w-]+)")


def cmd_intake(a) -> int:
    srcs = list(a.sources or [])
    if a.gdoc is not None or any(GDOC_URL.match(x) for x in srcs):
        from . import gdocs
        return intake_text(a, gdocs.fetch_for_intake(a, srcs))
    if srcs and all(x.lower().endswith(".docx") for x in srcs):
        return intake_text(a, word_sources(a, [Path(x).expanduser() for x in srcs]))
    if len(srcs) == 1 and srcs[0].lower().endswith(".pdf"):
        return intake_pdf(a, Path(srcs[0]).expanduser())
    print("error: give one annotated PDF, the Word files a coauthor sent back (manuscript.docx SI.docx), "
          "Google Doc links, or --gdoc for the Google Docs sent to them", file=sys.stderr)
    return 1


# -- shared by every source ---------------------------------------------------

def round_details(a, authors: list[str], dates: list[str], fallback_received: str) -> dict:
    """Who the comments are from, their round number and folder."""
    initials, reviewer = a.initials, a.reviewer
    if a.from_:
        root = (Path(a.root) if a.root else L.find_root() or Path("manuscript.qmd")).resolve()
        person = sends.coauthors(L.settings(), Path.cwd(), root).get(a.from_.upper()) or {}
        initials = initials or a.from_
        reviewer = reviewer or person.get("name")
    reviewer = reviewer or next((x for x in authors if x), "") or initials or "Reviewer"
    initials = (initials or initials_of(reviewer)).upper()
    prior = [d for d in (L.load(p) for p in L.rounds(a.reviews_dir)) if d["round"]["initials"] == initials]
    rnd = a.round or (max((d["round"]["round"] for d in prior), default=0) + 1)
    prefix = f"{initials}{rnd}"
    received = a.received or (sorted(dates)[-1][:10] if dates else fallback_received)
    last = re.sub(r"[^a-z0-9]+", "-", fold(reviewer.split()[-1])) if reviewer.split() else "reviewer"
    rd = a.reviews_dir / (a.name or f"{received}_{last}")
    if not a.name and (rd / "comments.json").exists() and L.load(rd)["round"]["prefix"] != prefix:
        rd = a.reviews_dir / f"{received}_{last}-r{rnd}"   # another round on the same day
    return {"rd": rd, "prefix": prefix, "round": rnd, "reviewer": reviewer, "initials": initials,
            "received": received}


def open_round(a, authors: list[str], dates: list[str], fallback_received: str) -> dict | None:
    """Return the round, or refuse to rebuild it without --force."""
    target = getattr(a, "round_target", None) or round_details(a, authors, dates, fallback_received)
    rd = target["rd"]
    if (rd / "comments.json").exists() and not a.force:
        print(f"error: {rd}/comments.json exists; pass --force to rebuild it", file=sys.stderr)
        return None
    return target


def number(items: list[dict], prefix: str) -> None:
    """IDs in order, and near-verbatim repeats of a nearby comment marked as such.
    The copy that is off the page (or, failing that, the later one) is the
    duplicate, and it takes the original's anchor. `_near` is the page, or the
    paragraph for sources without pages."""
    width = 2 if len(items) < 100 else 3
    for n, c in enumerate(items, 1):
        c["seq"] = n
        c["id"] = f"{prefix}.{n:0{width}d}"
    for i, c in enumerate(items):
        for p in items[:i]:
            if abs(p["_near"] - c["_near"]) > 1 or len(c["comment"]) < 15 or \
                    fuzz.ratio(fold(p["comment"]), fold(c["comment"])) < 85:
                continue
            off = "off_page" in c["flags"] or "off_page" in p["flags"]
            if not (off or not c["quote"] or fuzz.ratio(fold(p["quote"]), fold(c["quote"])) >= 90):
                continue
            dup, orig = (p, c) if "off_page" in p["flags"] and "off_page" not in c["flags"] else (c, p)
            if (dup.get("links") or {}).get("duplicate_of"):
                continue
            dup["links"] = {"duplicate_of": orig["id"]}
            dup["flags"] = [f for f in dup["flags"] if f not in ("needs_review", "no_text")] + ["duplicate"]
            if orig["anchor"]:
                dup["anchor"] = {**orig["anchor"], "method": "duplicate"}
            break


def record(c: dict, worktree: list[Src] | None, **extra) -> dict:
    """The ledger entry for an intake item."""
    anc = c["anchor"]
    current = None
    if anc:
        cur = relocate(anc, worktree) if worktree is not None else \
            {"file": rel_posix(anc["file"]), "line": anc["line"], "state": "same"}
        current = {**cur, "checked": date.today().isoformat()}
    dup = (c.get("links") or {}).get("duplicate_of")
    out = {"id": c["id"], "seq": c["seq"], "page": c.get("page"), "type": c["type"],
           "source_ref": c.get("source_ref"), **extra,
           "author": c["author"], "created": c["created"], "comment": c["comment"],
           "quote": c["quote"], "quote_kind": c["quote_kind"], "context": c["context"],
           "replies": c["replies"], "rect": c.get("rect"), "crop": c.get("crop"), "crop_size": c.get("crop_size"),
           "anchor": anc, "current": current,
           "kind": None, "status": "duplicate" if dup else "open", "response": "",
           "links": c.get("links") or {}, "group": None, "proposal": None,
           "resolved_in": None, "flags": c["flags"]}
    if c.get("suggestion"):
        out["suggestion"] = c["suggestion"]
    if c.get("document"):
        out["document"] = c["document"]
    return out


def report(prefix: str, out: list[dict], rd: Path, where: str) -> None:
    types: dict[str, int] = {}
    for c in out:
        types[c["type"]] = types.get(c["type"], 0) + 1
    review = [c["id"] for c in out if "needs_review" in c["flags"]]
    print(f"{prefix}: {len(out)} comments from {where} -> {rd}/")
    print("  " + ", ".join(f"{k} {v}" for k, v in sorted(types.items())))
    for flag, label in (("duplicate", "near-verbatim repeats"), ("off_page", "off the page edge"),
                        ("on_deleted_text", "on struck text only"),
                        ("resolved_in_source", "marked resolved by the coauthor")):
        ids = [c["id"] for c in out if flag in c["flags"]]
        if ids:
            print(f"  {len(ids)} {label}: {', '.join(ids)}")
    print(f"  {len(out) - len(review)} anchored confidently; "
          f"{len(review)} need a location check{': ' + ', '.join(review) if review else ''}")


def commit_known(commit: str) -> bool:
    return subprocess.run(["git", "cat-file", "-e", f"{commit}^{{commit}}"], capture_output=True).returncode == 0


# -- annotated PDFs -------------------------------------------------------------

def pdf_build(doc) -> str | None:
    if not len(doc):
        return None
    stamp = re.search(r"(?:scriptorium|manuscript-kit) build ([0-9a-f]{7,40}(?:\+dirty)?)", doc[0].get_text())
    return stamp.group(1) if stamp else None


def build_version(build: str | None) -> tuple[str | None, bool, bool]:
    """The stamped SHA, whether its build was dirty, and whether git has it."""
    if not build:
        return None, False, False
    sha = build.removesuffix("+dirty")
    return sha, build.endswith("+dirty"), commit_known(sha)


def intake_pdf(a, pdf: Path) -> int:
    doc = pymupdf.open(pdf)
    diff = diff_mode(doc) if a.diff == "auto" else a.diff == "on"
    if not a.commit:
        sha, dirty, known = build_version(pdf_build(doc))
        if sha:
            if dirty:
                print(f"  stamped build {sha}+dirty: built from uncommitted text, so anchoring "
                      "against the working tree")
            elif known:
                a.commit = sha
                print(f"  stamped build {a.commit}: anchoring against the text the reviewer read")
            else:
                print(f"  stamped build {sha} is not in this repository; anchoring against the working tree")
    raws = read_annotations(doc, a.author)
    if not raws:
        print("no annotations found", file=sys.stderr)
        return 1
    dates = sorted(d for d in (r.created for r in raws) if d)
    r0 = open_round(a, [r.author for r in raws], dates,
                    datetime.fromtimestamp(pdf.stat().st_mtime).date().isoformat())
    if r0 is None:
        return 1
    rd, prefix, initials = r0["rd"], r0["prefix"], r0["initials"]
    sent = sends.find_send(sends.load_registry(a.reviews_dir)["sends"], a.commit) if a.commit else None
    if sent:
        print(f"  sent {sent['id']} to {', '.join(sent['to'])}"
              + ("" if initials in sent["to"] else f"; these comments are by {initials} (pass --from to correct)"))
    (rd / "crops").mkdir(parents=True, exist_ok=True)
    if pdf.resolve() != (rd / "annotated.pdf").resolve():
        shutil.copy2(pdf, rd / "annotated.pdf")

    files = L.source_files(getattr(a, "anchor_root", None) or (Path(a.root) if a.root else None))
    index = build_index(files, read_at(a.commit))
    furniture = page_furniture(doc)
    pages = [read_page(p, diff, furniture) for p in doc]
    ranges = page_ranges(pages, index)
    worktree = build_index(files, read_at(None)) if a.commit else None

    items = []
    for r in raws:
        pg = pages[r.page]
        mark = r.paired or (r if r.type in MARKUP or r.type == "Ink" else None)
        flags = []
        if (r.rect & doc[r.page].rect).is_empty:
            flags.append("off_page")
        ids, kind = [], "none"
        if mark:
            ids = words_in(pg, mark.quads + [q for h in r.extra for q in h.quads])
            kind = "highlight"
        if not ids and "off_page" not in flags:
            ids = line_at(pg, r.rect.y0 + min(r.rect.height / 2, 8))
            kind = "line"
        quote = " ".join(pg.words[i].text for i in ids)
        kept = [i for i in ids if not pg.words[i].deleted]
        if ids and not kept:
            flags.append("on_deleted_text")
        sentences = context_for(pg, ids)
        match_quote = " ".join(pg.words[i].text for i in kept) or quote
        anchor, aflags = anchor_for(index, sentences, match_quote, expected(ranges, r.page))
        y = min((pg.words[i].rect.y0 for i in ids), default=r.rect.y0)
        comment = r.content
        if r.type == "StrikeOut" and not comment:
            comment = "(delete)"
        if r.type == "Caret" and comment:
            comment = f"(insert) {comment}"
        if "off_page" in flags and "needs_review" not in aflags:
            aflags.append("needs_review")
        items.append({"_raw": r, "_rects": [pg.words[i].rect for i in ids], "_y": y, "_x": r.rect.x0,
                      "_near": r.page, "page": r.page + 1, "type": r.type + ("+Highlight" if r.paired else ""),
                      "source_ref": r.xref, "author": r.author, "created": r.created, "comment": comment,
                      "quote": quote, "quote_kind": kind, "context": " ".join(sentences),
                      "replies": r.replies, "rect": [round(v, 1) for v in r.rect],
                      "anchor": anchor, "flags": flags + aflags})

    items.sort(key=lambda c: (c["page"], round(c["_y"]), c["_x"]))
    number(items, prefix)
    out = []
    for c in items:
        raw, rects = c.pop("_raw"), c.pop("_rects")
        if not a.no_crops:
            c["crop_size"] = crop(doc, c, raw, rects, rd / "crops" / f"{c['id']}.png")
            c["crop"] = f"crops/{c['id']}.png"
        out.append(record(c, worktree, xref=raw.xref))

    data = {"schema": L.SCHEMA, "round": {
        "prefix": prefix, "reviewer": r0["reviewer"], "initials": initials, "round": r0["round"],
        "received": r0["received"], "source": "pdf", "pdf": "annotated.pdf", "original": str(pdf),
        "pdf_sha256": hashlib.sha256(pdf.read_bytes()).hexdigest(), "pages": len(doc),
        "diff_pdf": diff, "matched_against": git_describe(a.commit), "sent": a.commit,
        "send_id": sent["id"] if sent else None,
        "created": date.today().isoformat(), "tool": f"scriptorium {VERSION}"},
        "comments": out}
    L.save(rd, data)
    report(prefix, out, rd, f"{len(doc)} pages")
    if diff:
        print("  diff PDF: struck (red) text ignored when anchoring")
    return 0


# -- Word files and Google Docs -----------------------------------------------

def word_sources(a, paths: list[Path]) -> dict:
    """The Word files a coauthor sent back, read, with the version they were sent
    as: from each file's stamp, else its name (<paper>-<send>-<document>.docx)."""
    from . import wordfile
    registry = sends.load_registry(a.reviews_dir)["sends"]
    files, builds, send = [], set(), None
    for path in paths:
        if not path.exists():
            raise SystemExit(f"error: no file {path}")
        data = path.read_bytes()
        try:
            doc = wordfile.read(data)
        except (KeyError, zipfile.BadZipFile, ET.ParseError) as e:
            raise SystemExit(f"error: {path.name} is not a Word document Scriptorium can read ({e})")
        st = doc.stamp
        s = sends.find_send(registry, st.get("send")) if st.get("send") else None
        stem = st.get("document")
        if not st:
            for cand in reversed(registry):
                for dstem, info in (cand.get("documents") or {}).items():
                    if info.get("docx") and path.stem.startswith(Path(info["docx"]).stem):
                        s, stem = cand, dstem
                        break
                if s:
                    break
        if st.get("build"):
            builds.add(st["build"])
        elif s:
            builds.add(s["short"] + ("+dirty" if s.get("dirty") else ""))
        send = send or s
        files.append({"stem": stem, "doc": doc, "data": data, "original": str(path), "gdoc": None,
                      "comments": None})
    return {"source": "docx", "send": send, "builds": builds, "files": files}


def text_files(send: dict | None, stem: str | None, root: Path) -> tuple[str, list[Path]]:
    """The document a Word or Google copy was made from, and its source files."""
    docs = (send or {}).get("documents") or {}
    if stem and stem in docs:
        src = Path(docs[stem]["source"])
    elif stem and Path(f"{stem}.qmd").exists():
        src = Path(f"{stem}.qmd")
    else:
        src, stem = root, root.stem
    return stem, walk_includes(src)


def text_build(builds: set[str]) -> str | None:
    if len(builds) > 1:
        raise SystemExit("error: these files were made from different versions (" + ", ".join(sorted(builds))
                         + "); take them in one at a time")
    return next(iter(builds), None)


def order_text_files(files: list[dict], send: dict | None, root: Path) -> None:
    order = list(((send or {}).get("documents") or {}).keys())
    for f in files:
        f["stem"], f["src"] = text_files(send, f["stem"], root)
    files.sort(key=lambda f: order.index(f["stem"]) if f["stem"] in order else len(order))
    stems = [f["stem"] for f in files]
    if len(set(stems)) < len(stems):
        raise SystemExit("error: two of these files are copies of the same document (" + ", ".join(stems) + ")")


def intake_text(a, got: dict, *, desktop_round_number: bool = False) -> int:
    """A round from Word files or Google Docs: one per document of the paper (the
    manuscript, the SI), each comment and tracked change anchored to the source
    files of its own document, at the commit the copy was made from."""
    from . import wordfile
    root = getattr(a, "anchor_root", None) or (Path(a.root) if a.root else L.find_root() or Path("manuscript.qmd"))
    send = got.get("send")
    builds = got.get("builds") or set()
    commit, dirty = a.commit, False
    if not commit and builds:
        build = text_build(builds)
        sha, dirty, known = build_version(build)
        if dirty:
            print(f"  stamped build {build}: made from uncommitted text, so anchoring against the working tree")
        elif known:
            commit = sha
            print(f"  stamped build {sha}: anchoring against the text the coauthor read")
        else:
            print(f"  stamped build {sha} is not in this repository; anchoring against the working tree")
    elif not commit:
        print("  no Scriptorium stamp (not a copy `send` made?): anchoring against the working tree")
    send = send or (sends.find_send(sends.load_registry(a.reviews_dir)["sends"], commit) if commit else None)

    files = got["files"]
    order_text_files(files, send, root)

    items = []
    for k, f in enumerate(files):
        doc = f["doc"]
        cs = f["comments"] if f["comments"] is not None else wordfile.comment_items(doc, a.author)
        for it in cs + wordfile.suggestion_items(doc, a.author):
            it.update(document=f["stem"], _doc=k, _near=it["order"][0] + 10_000 * k)
            items.append(it)
    if not items:
        print("no comments or tracked changes found", file=sys.stderr)
        return 1
    dates = [i["created"] for i in items if i.get("created")]
    authors = [i["author"] for i in items]
    received = date.today().isoformat()
    if desktop_round_number:
        a.round_target = desktop_round(a, authors, dates, received)
    r0 = open_round(a, authors, dates, received)
    if r0 is None:
        return 1
    rd, prefix, initials = r0["rd"], r0["prefix"], r0["initials"]
    if send:
        print(f"  sent {send['id']} to {', '.join(send['to'])}"
              + ("" if initials in send["to"] else f"; these comments are by {initials} (pass --from to correct)"))
    rd.mkdir(parents=True, exist_ok=True)
    kept = []
    for f in files:
        name = f"{f['stem']}.docx"
        destination = rd / name
        if not getattr(a, "round_target", None) or not destination.exists() or not destination.samefile(f["original"]):
            destination.write_bytes(f["data"])
        kept.append({"document": f["stem"], "file": name, "original": f["original"],
                     "sha256": hashlib.sha256(f["data"]).hexdigest(), **({"gdoc": f["gdoc"]} if f["gdoc"] else {})})

    indexes = {f["stem"]: build_index(f["src"], read_at(commit)) for f in files}
    worktrees = {f["stem"]: build_index(f["src"], read_at(None)) for f in files} if commit else None
    for it in items:
        anchor, aflags = anchor_for(indexes[it["document"]], it["context"], it["quote"], None)
        it["anchor"] = anchor
        it["flags"] = it.get("flags", []) + aflags
        it["context"] = " ".join(it["context"])
    items.sort(key=lambda c: (c["_doc"], c["order"]))
    number(items, prefix)
    out = [record(c, worktrees[c["document"]] if worktrees else None) for c in items]

    data = {"schema": L.SCHEMA, "round": {
        "prefix": prefix, "reviewer": r0["reviewer"], "initials": initials, "round": r0["round"],
        "received": r0["received"], "source": got["source"], "files": kept, "pdf": None, "pages": None,
        "diff_pdf": False, "matched_against": git_describe(commit), "sent": commit,
        "send_id": send["id"] if send else None,
        "created": date.today().isoformat(), "tool": f"scriptorium {VERSION}"},
        "comments": out}
    L.save(rd, data)
    what = {"docx": "Word", "gdoc": "Google Docs"}[got["source"]]
    report(prefix, out, rd, f"{what} ({', '.join(f['stem'] for f in files)})")
    n = sum(c["type"] == "Suggestion" for c in out)
    if n:
        print(f"  {n} suggested edits (tracked changes), one per sentence: `ledger show` gives the sentence "
              "as sent and as suggested")
    return 0


# -- Desktop inspection and intake --------------------------------------------

def suggested_coauthor(people: dict, authors: list[str], sent: dict | None) -> str | None:
    matches = set()
    for author in filter(None, map(fold, authors)):
        exact = {ini for ini, person in people.items()
                 if author in (fold(person.get("name") or ""), fold(ini))}
        candidates = exact or {ini for ini, person in people.items()
                               if author in fold(person.get("name") or "").split()}
        if len(candidates) == 1:
            matches.update(candidates)
    recipients = (sent or {}).get("to", [])
    if len(recipients) == 1:
        ini = recipients[0]
        if ini in people or any(ini in (author.upper(), initials_of(author)) for author in authors):
            return ini
    return next(iter(matches)) if len(matches) == 1 else None


def matching_import(reviews_dir: Path, source: str, hashes: list[str], paths: list[Path]) -> tuple[Path, dict] | None:
    """Find a round made from these same files, even if they were renamed or moved."""
    incoming = {p.resolve() for p in paths}
    for rd in reversed(L.rounds(reviews_dir)):
        r = L.load(rd)["round"]
        if r["source"] != source:
            continue
        saved = [r.get("pdf_sha256") or ""] if source == "pdf" else sorted(
            f.get("sha256") or "" for f in r.get("files", []))
        copies = [r.get("pdf")] if source == "pdf" else [f.get("file") for f in r.get("files", [])]
        if saved == hashes or incoming == {(rd / name).resolve() for name in copies if name}:
            return rd, r
    return None


def desktop_round(a, authors: list[str], dates: list[str], fallback_received: str) -> dict:
    target = round_details(a, authors, dates, fallback_received)
    # A prefix identifies an existing round even if this copy was annotated on a different day.
    existing = L.find_round(a.reviews_dir, target["prefix"])
    if existing:
        target["rd"] = existing
    else:
        base = target["rd"]
        n = 2
        while (target["rd"] / "comments.json").exists():
            target["rd"] = base.with_name(f"{base.name}-{n}")
            n += 1
    return target


def inspect_sources(paths: list[Path], reviews_dir: Path, root: Path | None = None) -> dict:
    """Describe the returned review files and the round they would create."""
    if not paths:
        raise SystemExit("error: choose one annotated PDF or one or more Word files")
    for path in paths:
        if not path.is_file():
            raise SystemExit(f"error: no file {path}")
    kinds = {path.suffix.lower() for path in paths}
    if kinds != {".docx"} and (kinds != {".pdf"} or len(paths) != 1):
        raise SystemExit("error: choose one annotated PDF or one or more Word files (.docx)")

    root_path = (root or L.find_root() or Path("manuscript.qmd")).resolve()
    people = sends.coauthors(L.settings(), Path.cwd(), root_path)
    registry = sends.load_registry(reviews_dir)["sends"]
    args = SimpleNamespace(reviews_dir=reviews_dir, root=str(root_path), from_=None, reviewer=None,
                           initials=None, round=None, received=None, name=None)
    source = paths[0].suffix.lower()[1:]
    if source == "pdf":
        pdf = paths[0]
        try:
            with pymupdf.open(pdf) as doc:
                if doc.needs_pass:
                    raise SystemExit(f"error: unlock {pdf.name} before importing it")
                if not doc.is_pdf:
                    raise SystemExit(f"error: {pdf.name} is not a PDF")
                pages, diff_pdf, build = len(doc), diff_mode(doc), pdf_build(doc)
                raws = read_annotations(doc, None)
        except pymupdf.FileDataError as e:
            raise SystemExit(f"error: could not read {pdf.name} as a PDF ({e})")
        authors = [r.author for r in raws if r.author]
        dates = [r.created for r in raws if r.created]
        comments, suggestions = len(raws), 0
        fallback_received = datetime.fromtimestamp(pdf.stat().st_mtime).date().isoformat()
        commit, dirty, known = build_version(build)
        sent = sends.find_send(registry, commit)
        with pdf.open("rb") as f:
            hashes = [hashlib.file_digest(f, "sha256").hexdigest()]
    else:
        from . import wordfile
        got = word_sources(args, paths)
        commit, dirty, known = build_version(text_build(got["builds"]))
        sent = got["send"] or (sends.find_send(registry, commit) if known and not dirty else None)
        for f in got["files"]:
            if re.search(r"[/\\\x00-\x1f]", f["stem"] or ""):
                raise SystemExit(f"error: invalid Word document name in {Path(f['original']).name}")
        order_text_files(got["files"], sent, root_path)
        comments, suggestions, authors, dates = 0, 0, [], []
        for f in got["files"]:
            remarks, edits = wordfile.comment_items(f["doc"]), wordfile.suggestion_items(f["doc"])
            comments += len(remarks)
            suggestions += len(edits)
            authors.extend(c["author"] for c in remarks + edits if c.get("author"))
            dates.extend(c["created"] for c in remarks + edits if c.get("created"))
        pages, diff_pdf, fallback_received = None, False, date.today().isoformat()
        hashes = sorted(hashlib.sha256(f["data"]).hexdigest() for f in got["files"])

    args.from_ = suggested_coauthor(people, authors, sent)
    r0 = desktop_round(args, authors, dates, fallback_received)
    if existing := matching_import(reviews_dir, source, hashes, paths):
        rd, prior = existing
        r0 = {key: prior[key] for key in ("reviewer", "initials", "round", "prefix", "received")}
        r0["rd"] = rd
        args.from_ = prior["initials"] if prior["initials"] in people else None
    rd = r0.pop("rd")
    return {"source": source, "files": [str(p) for p in paths], "pages": pages,
            "annotations": comments + suggestions, "comments": comments, "suggestions": suggestions,
            "authors": sorted(set(authors)), "diff_pdf": diff_pdf, "commit": commit, "dirty": dirty,
            "commit_known": known, "sent": {"id": sent["id"], "to": sent["to"]} if sent else None,
            "coauthors": [{"initials": ini, "name": p.get("name") or ini, "email": p.get("email")}
                          for ini, p in people.items()],
            "suggested": {**r0, "from_initials": args.from_, "folder": rd.name,
                          "exists": (rd / "comments.json").exists()}}


def intake_sources(paths: list[Path], reviews_dir: Path, root: Path | None = None, from_: str | None = None,
                   reviewer: str | None = None, initials: str | None = None, round_num: int | None = None,
                   force: bool = False) -> dict:
    """Import returned review files and describe the new ledger round."""
    root_path = (root or L.find_root() or Path("manuscript.qmd")).resolve()
    inspection = inspect_sources(paths, reviews_dir, root_path)
    suggested = inspection["suggested"]
    if not (from_ or reviewer or initials):
        from_, reviewer, initials = suggested["from_initials"], suggested["reviewer"], suggested["initials"]
    ns = argparse.Namespace(sources=[str(p) for p in paths], reviews_dir=reviews_dir, root=str(root_path),
                            from_=from_, reviewer=reviewer, initials=initials, round=round_num, force=force,
                            diff="auto", commit=None, author=None, name=None, received=None, no_crops=False, gdoc=None,
                            anchor_root=Path(os.path.relpath(root_path)))
    received = suggested["received"]
    target = desktop_round(ns, inspection["authors"], [], received)
    if round_num is None and suggested["exists"] and target["initials"] == suggested["initials"]:
        ns.round = suggested["round"]
        target = desktop_round(ns, inspection["authors"], [], received)
    if re.search(r"[/\\\x00-\x1f]", target["initials"]):
        raise SystemExit("error: initials cannot contain slashes or control characters")
    ns.round_target = target
    stdout, stderr = io.StringIO(), io.StringIO()
    with redirect_stdout(stdout), redirect_stderr(stderr):
        code = cmd_intake(ns)
    if code:
        raise SystemExit(stderr.getvalue().strip() or stdout.getvalue().strip() or "Import failed.")

    return intake_result(target["rd"], (stdout.getvalue() + stderr.getvalue()).strip())


def intake_gdocs(reviews_dir: Path, send: str, initials: str, lock=None) -> dict:
    from . import gdocs

    if not sends.INITIALS.fullmatch(initials) or not send.strip():
        raise SystemExit("Choose a coauthor and a sent version.")
    ns = argparse.Namespace(reviews_dir=reviews_dir, from_=initials, gdoc=send, root=None, author=None,
                            commit=None, reviewer=None, initials=None, round=None, received=None, name=None, force=False)
    got = gdocs.fetch_for_intake(ns, [])
    # A slow Google download need not hold up edits to the ledger. Allocate the
    # new round only after the downloads finish, under the same lock as file intake.
    with lock if lock is not None else nullcontext():
        if intake_text(ns, got, desktop_round_number=True):
            raise SystemExit("No comments or suggested edits found. Check the coauthor and sent version.")
        return intake_result(ns.round_target["rd"], "")


def intake_result(rd: Path, output: str) -> dict:
    data = L.load(rd)
    r, comments = data["round"], data["comments"]
    needs_review = sum("needs_review" in c["flags"] for c in comments)
    duplicates = sum("duplicate" in c["flags"] for c in comments)
    anchored = sum(not {"needs_review", "duplicate"}.intersection(c["flags"]) for c in comments)
    return {"prefix": r["prefix"], "folder": rd.name, "reviewer": r["reviewer"], "initials": r["initials"],
            "round": r["round"], "source": r["source"], "total": len(comments), "anchored": anchored,
            "needs_review": needs_review, "duplicates": duplicates, "diff_pdf": bool(r.get("diff_pdf")),
            "sent": r.get("sent"), "output": output}


# ---------------------------------------------------------------------------
# locate
# ---------------------------------------------------------------------------

def working_index(repo: Path, root: Path, docs: list[Path]) -> list[Src]:
    """Working-tree sources with the relative paths used by the ledger."""
    files = L.source_files(Path(os.path.relpath(root, repo)))
    for doc in docs[1:]:
        walk_includes(Path(os.path.relpath(doc, repo)), order=files)
    return build_index(files, read_at(None))


def relocate_comments(data: dict, index: list[Src], every: bool = False) -> list[dict]:
    """Refresh the comments in memory and return the locations that changed."""
    moved = []
    for c in data["comments"]:
        if not c.get("anchor") or (not every and c["status"] in L.CLOSED):
            continue
        cur = relocate(c["anchor"], index)
        old = c.get("current") or {}
        if old.get("file"):
            old = {**old, "file": rel_posix(old["file"])}
        if all(old.get(k) == v for k, v in cur.items()):
            continue
        c["current"] = {**cur, "checked": date.today().isoformat()}
        moved.append({"id": c["id"], "from": {"file": old.get("file"), "line": old.get("line")},
                      "to": {"file": cur["file"], "line": cur["line"]}, "state": cur["state"]})
    return moved


def locate(reviews_dir: Path, root: Path | None = None, round_ref: str | None = None,
           every: bool = False) -> list[dict]:
    """Move each anchor to where its sentence sits now, and save the rounds touched.
    Closed comments are left alone unless `every`. Returns the anchors that changed."""
    index = build_index(L.source_files(Path(os.path.relpath(root)) if root else None), read_at(None))
    moved = []
    for rd in L.rounds(reviews_dir):
        data = L.load(rd)
        if round_ref and round_ref not in (rd.name, data["round"]["prefix"]):
            continue
        changed = relocate_comments(data, index, every=every)
        if changed:
            L.save(rd, data)
            moved.extend(changed)
    return moved


def cmd_locate(a) -> int:
    moved = locate(a.reviews_dir, Path(a.root) if a.root else None, a.round, a.all)
    for m in moved:
        print(f"  {m['id']}: {m['from']['file']}:{m['from']['line']} -> "
              f"{m['to']['file']}:{m['to']['line']} ({m['state']})")
    print(f"{len(moved)} anchor(s) changed")
    return 0


def cmd_reply_pdf(a) -> int:
    rd = L.find_round(a.reviews_dir, a.round)
    if rd is None:
        print(f"error: no round {a.round} under {a.reviews_dir}/", file=sys.stderr)
        return 1
    data = L.load(rd)
    if data["round"].get("source", "pdf") != "pdf":
        print(f"{data['round']['prefix']} came from {data['round']['source']}, not a PDF: there is no PDF to reply in "
              "(`scriptorium respond` writes the table)", file=sys.stderr)
        return 1
    write_reply_pdf(rd, data, a.author)
    return 0


def write_reply_pdf(rd: Path, data: dict, author: str) -> list[str]:
    doc = pymupdf.open(rd / data["round"]["pdf"])
    replied = 0
    missing = []
    for c in data["comments"]:
        if not c.get("page") or not 1 <= c["page"] <= len(doc):
            missing.append(c["id"])
            continue
        page = doc[c["page"] - 1]
        xref = c.get("xref")
        if xref not in {an.xref for an in page.annots()}:
            # older ledgers carry no xref: find the annotation by its rectangle
            xref = next((an.xref for an in page.annots()
                         if c.get("rect") and all(abs(u - v) <= 1.0 for u, v in zip(an.rect, c["rect"]))), None)
        if xref is None:
            missing.append(c["id"])
            continue
        annot = page.load_annot(xref)
        body = (annot.info or {}).get("content") or ""
        if not body.startswith(f"[{c['id']}]"):
            annot.set_info(content=f"[{c['id']}] {body}".strip())
            annot.update()
        text = c["status"] + (f": {c['response']}" if c.get("response") else "") + L.diff_ref(c, data)
        r = annot.rect & page.rect if not (annot.rect & page.rect).is_empty else pymupdf.Rect(page.rect.x1 - 30, 20, page.rect.x1 - 10, 40)
        reply = page.add_text_annot(pymupdf.Point(min(r.x1, page.rect.x1 - 24), max(r.y0, 4)), text, icon="Comment")
        reply.set_info(title=author, content=text)
        reply.update()
        doc.xref_set_key(reply.xref, "IRT", f"{xref} 0 R")
        doc.xref_set_key(reply.xref, "RT", "/R")
        replied += 1
    out = rd / "replied.pdf"
    doc.save(out, garbage=3, deflate=True)
    doc.close()
    print(f"{data['round']['prefix']}: {replied} comments numbered and answered -> {out}")
    if missing:
        print(f"  not found in the PDF: {', '.join(missing)}")
    return missing


# ---------------------------------------------------------------------------
# diff: the marked-up PDF of every change since the version the reviewer read
# ---------------------------------------------------------------------------

STATUS_RGB = {"open": (0.78, 0.0, 0.0), "partial": (0.8, 0.45, 0.0), "deferred": (0.8, 0.45, 0.0),
              "applied": (0.0, 0.5, 0.15), "answered": (0.0, 0.5, 0.15), "noted": (0.0, 0.5, 0.15),
              "declined": (0.45, 0.45, 0.45)}
LEGEND = ("Changes since {base}, the version reviewed: added text blue, deleted text red in [brackets]. "
          "Margin IDs mark review comments: red open, amber partial or deferred, green resolved, grey declined.")


def git_out(*args: str, cwd: Path | None = None) -> str:
    r = subprocess.run(["git", *args], capture_output=True, text=True, cwd=cwd)
    return r.stdout.strip() if r.returncode == 0 else ""


def colour_rects(page, test) -> list[pymupdf.Rect]:
    return [pymupdf.Rect(s["bbox"]) for b in page.get_text("dict", flags=FLAGS)["blocks"]
            for ln in b.get("lines", []) for s in ln["spans"] if s["text"].strip() and test(s["color"])]


def is_added_blue(color: int) -> bool:
    r, g, b = (color >> 16) & 255, (color >> 8) & 255, color & 255
    return b > 150 and r < 90 and g < 90


def margin_numbers(page) -> list[tuple[float, int]]:
    """lineno's numbers: small digits wholly left of the text block (superscript
    citation numbers are small too, but sit inside it). (y centre, number)."""
    spans = [s for b in page.get_text("dict", flags=FLAGS)["blocks"] for ln in b.get("lines", []) for s in ln["spans"]]
    body = sorted(s["size"] for s in spans if len(s["text"].strip()) > 3)
    if not body:
        return []
    size = body[len(body) // 2]
    starts = sorted(s["bbox"][0] for s in spans if s["size"] >= 0.9 * size and len(s["text"].strip()) > 1)
    left = starts[len(starts) // 20] if starts else 0.15 * page.rect.width
    return [((s["bbox"][1] + s["bbox"][3]) / 2, int(s["text"].strip())) for s in spans
            if s["text"].strip().isdigit() and s["size"] < 0.8 * size and s["bbox"][2] < left - 2]


class DiffText:
    """The diff PDF's words in reading order, each marked added, deleted or kept, as
    three streams: as now (no red), as reviewed (no blue), and only red."""

    def __init__(self, doc):
        self.words: list[tuple[int, pymupdf.Rect, str, str]] = []  # page, rect, folded text, kind
        self.numbers: list[list[tuple[float, int]]] = []
        self.right: list[float] = []
        self.left: list[float] = []
        furniture = page_furniture(doc)
        for page in doc:
            red, blue = colour_rects(page, is_struck_red), colour_rects(page, is_added_blue)
            pg = read_page(page, False, furniture)
            numbers = margin_numbers(page)
            for i in pg.stream:
                w = pg.words[i]
                t = fold(w.text.strip("[]"))
                is_number = w.text.isdigit() and w.rect.x1 < page.rect.width / 4 and \
                    any(abs((w.rect.y0 + w.rect.y1) / 2 - y) < 1 for y, _ in numbers)
                if not t or is_number:
                    continue
                c = pymupdf.Point((w.rect.x0 + w.rect.x1) / 2, (w.rect.y0 + w.rect.y1) / 2)
                kind = "del" if any(c in r for r in red) else "add" if any(c in r for r in blue) else "same"
                self.words.append((page.number, w.rect, t, kind))
            H = page.rect.height
            body = [pg.words[i].rect for i in pg.stream if 0.06 * H < pg.words[i].rect.y0 < 0.94 * H]
            self.right.append(max((r.x1 for r in body), default=page.rect.width * 0.85))
            self.left.append(min((r.x0 for r in body), default=page.rect.width * 0.15))
            self.numbers.append(numbers)
        self.views = {}
        for name, drop in (("now", "del"), ("reviewed", "add"), ("removed", None)):
            keep = [k for k, w in enumerate(self.words)
                    if (w[3] != drop if drop else w[3] == "del")]
            text, at = [], []
            for k in keep:
                at.extend([k] * (len(self.words[k][2]) + 1))
                text.append(self.words[k][2])
            self.views[name] = (" ".join(text), at)

    def find(self, sentence: str, view: str) -> tuple[float, int] | None:
        target = fold(md_text(sentence))
        text, at = self.views[view]
        if len(target) < 12 or not text:
            return None
        m = fuzz.partial_ratio_alignment(target, text, score_cutoff=80)
        if not m:
            return None
        start = min(m.dest_start, len(at) - 1)
        # The best-scoring window can begin a word or two early (in a heading just above,
        # say): start at the sentence's own first word when it is there.
        first, near = target.split()[0], []
        for pos in range(start, min(m.dest_end, len(at))):
            if not near or near[-1] != at[pos]:
                near.append(at[pos])
            if len(near) > 6:
                break
        return (m.score, next((k for k in near if self.words[k][2] == first), at[start]))

    def line_of(self, k: int) -> int | None:
        page, rect, _, _ = self.words[k]
        y = (rect.y0 + rect.y1) / 2
        near = min(self.numbers[page], key=lambda n: abs(n[0] - y), default=None)
        return near[1] if near and abs(near[0] - y) < rect.height else None


def safe_label(ref: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]+", "-", Path(ref).stem if ref.endswith(".tex") else ref).strip("-") or "base"


def text_key(repo: Path, docs: list[Path]) -> str:
    """Fingerprint of the text a render reads: each document with its includes, and
    the project files beside them (metadata, bibliography, preamble). Figures are
    not in it: after changing only a figure, rebuild a diff with --rebuild."""
    files: list[Path] = []
    for d in docs:
        files += [f for f in walk_includes(d, resolve=True) if f not in files]
    files += sorted(p.resolve() for p in repo.iterdir() if p.suffix in (".yml", ".yaml", ".bib", ".csl"))
    files += sorted(p.resolve() for p in (repo / "tex").glob("*.tex")) if (repo / "tex").is_dir() else []
    h = hashlib.sha256()
    for f in files:
        if f.is_file():
            h.update(Path(os.path.relpath(f, repo)).as_posix().encode() + b"\0" + f.read_bytes() + b"\0")
    return h.hexdigest()[:16]


def plain_diff(base: str, repo: Path, cfg: dict, root: Path, docs: list[Path], reviews_dir: Path,
               lineno: bool = True, rebuild: bool = False, render_in: Path | None = None) -> dict:
    """The latexdiff PDF of the manuscript and SI since `base` (a send, tag, commit
    or .tex), before any legend or margin IDs. It is kept in the work folder under
    the base, the version and the text, so asking for the same diff again (respond
    after diff, or a second reviewer of the same send) reuses it.

    The text as it is now is rendered in the paper's own folder, which rewrites
    the .tex and PDF there. `render_in` names a copy of the paper to render in
    instead (the desktop app keeps one), so the paper's own outputs are left alone.

    Returns {pdf, key, label, tag, base_commit, dirty, added, deleted, documents,
    tex_errors, built, reused}."""
    work = repo / cfg.get("work_dir", ".scriptorium")
    b = sends.baseline(base, repo, reviews_dir, docs, work / "tex", cfg)
    for n in b["notes"]:
        print(f"  baseline: {n}")
    head = git_out("rev-parse", "HEAD", cwd=repo)
    # The ledger itself is not the manuscript: edits under reviews/ do not make the text dirty.
    dirty = bool(sends.unsent_changes(repo, reviews_dir, docs)) if head else False
    tag = (head[:10] or "working-tree") + ("+dirty" if dirty else "")
    h = hashlib.sha256(f"{tag}\0{text_key(repo, docs)}\0{lineno}".encode())
    for stem in sorted(b["texs"]):   # the baseline itself, so one rendered again is not mistaken for the one kept
        h.update(f"\0{stem}\0".encode() + Path(b["texs"][stem]).read_bytes())
    key = h.hexdigest()[:16]
    pdf = work / "diff" / f"plain-{key}.pdf"
    meta = pdf.with_suffix(".json")
    if not rebuild and pdf.exists() and meta.exists():
        print(f"  reusing the diff built {json.loads(meta.read_text(encoding="utf-8"))['built']} (nothing has changed since)")
        return {**json.loads(meta.read_text(encoding="utf-8")), "pdf": pdf, "reused": True}

    new: dict[str, tuple[Path, Path]] = {}
    engine = None
    for d in docs:
        if d.stem not in b["texs"]:
            continue
        print(f"  rendering {d.name} as it is now ({tag}) ...", flush=True)
        where = Path(render_in).resolve() if render_in else repo
        tex, eng = texdiff.render(where, where / d.resolve().relative_to(repo.resolve()), python=cfg.get("python"))
        engine = engine or eng
        kept = work / "diff" / f"new-{d.stem}.tex"
        kept.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(tex, kept)
        new[d.stem] = (kept, tex.parent)
    stamp = f"scriptorium build {tag} {date.today().isoformat()} diff from {b['label']}"
    titles = {d.stem: sends.title_of(d, root) for d in docs}
    counts = sends.build_diff(b["texs"], new, pdf, work / "diff", titles, engine=engine or "lualatex",
                              stamp=stamp, lineno=lineno)
    print(f"  latexdiff: {counts['added']} additions, {counts['deleted']} deletions"
          + (f" ({', '.join(counts['documents'])})" if len(counts["documents"]) > 1 else ""))
    for e in counts["tex_errors"][:3]:
        print(f"  TeX: {e}")
    if head and not dirty:   # the baseline for a later diff against this commit, if this one goes out
        sends.cache_texs(work / "tex", head, {stem: t for stem, (t, _) in new.items()})
    info = {"key": key, "label": b["label"], "tag": tag, "base_commit": b["commit"], "dirty": dirty,
            "added": counts["added"], "deleted": counts["deleted"], "documents": counts["documents"],
            "tex_errors": counts["tex_errors"][:3], "built": datetime.now().isoformat(timespec="seconds")}
    meta.write_text(json.dumps(info, indent=1) + "\n", encoding="utf-8")
    for old in sorted(pdf.parent.glob("plain-*.pdf"), key=lambda p: p.stat().st_mtime)[:-8]:
        old.unlink(missing_ok=True)   # keep the last few
        old.with_suffix(".json").unlink(missing_ok=True)
    return {**info, "pdf": pdf, "reused": False}


def mark_diff(plain: Path, datas: list[dict], out: Path, base_label: str) -> list[tuple[list, list]]:
    """Find each comment of each round in the diff (its sentence as it reads now, else
    as the reviewer read it), record where in `c["diff"]`, and write the diff to
    `out` with every ID in the right margin beside its line, coloured by status.
    Returns (located, missing) for each round."""
    doc = pymupdf.open(plain)
    dt = DiffText(doc)
    results, located_all = [], []
    for data in datas:
        located, missing = [], []
        for c in data["comments"]:
            c["diff"] = None
            anc, cur = c.get("anchor"), c.get("current") or {}
            if not anc:
                continue
            hit, view = None, "now"
            if cur.get("state") not in (None, "gone"):
                hit = dt.find(L.read_line(cur["file"], cur["line"]), "now")
            if not hit and anc.get("text"):
                for view in ("reviewed", "removed"):
                    hit = dt.find(anc["text"], view)
                    if hit:
                        break
            if not hit:
                missing.append(c["id"])
                continue
            k = hit[1]
            removed = view == "removed" or (view == "reviewed" and dt.words[k][3] == "del")
            r = dt.words[k][1]
            c["diff"] = {"page": dt.words[k][0] + 1, "line": dt.line_of(k), "view": "removed" if removed else "now",
                         "y": round((r.y0 + r.y1) / 2, 1)}
            located.append(c)
        results.append((located, missing))
        located_all += located

    by_line: dict[tuple[int, float], list[dict]] = {}
    for c in located_all:
        if c["status"] == "duplicate":
            continue
        k = next((key for key in by_line if key[0] == c["diff"]["page"] and abs(key[1] - c["diff"]["y"]) < 4), None)
        by_line.setdefault(k or (c["diff"]["page"], c["diff"]["y"]), []).append(c)
    for (pno, y), cs in by_line.items():
        page = doc[pno - 1]
        x0 = min(dt.right[pno - 1] + 6, page.rect.width - 30)
        x = x0
        for c in cs:
            label = c["id"]
            wdt = pymupdf.get_text_length(label, fontname="helv", fontsize=6.5)
            if x > x0 and x + wdt > page.rect.width - 4:
                x, y = x0, y + 7.5
            page.insert_text((x, y + 2.3), label, fontsize=6.5, fontname="helv",
                             color=STATUS_RGB.get(c["status"], STATUS_RGB["open"]))
            x += wdt + 3
    first = doc[0]
    first.insert_textbox(pymupdf.Rect(dt.left[0], 14, first.rect.width - dt.left[0], 40),
                         LEGEND.format(base=base_label), fontsize=6.5, fontname="helv", color=(0.3, 0.3, 0.3))
    out.parent.mkdir(parents=True, exist_ok=True)
    doc.save(str(out) + ".tmp", garbage=3, deflate=True)
    doc.close()
    os.replace(str(out) + ".tmp", out)
    return results


def record_diff(rd: Path, data: dict, p: dict, *, locations_changed: bool = False) -> tuple[list, list]:
    """Mark a round's comments in the plain diff `p`, write the result to the round's
    diff.pdf, and record the diff and each comment's place in it in the ledger.
    Returns the comments found in it and the IDs of those that were not."""
    rnd = data["round"]
    old_diff = rnd.get("diff")
    old_locations = [c.get("diff") for c in data["comments"]]
    ((located, missing),) = mark_diff(p["pdf"], [data], rd / "diff.pdf", p["label"])
    rnd["diff"] = {"pdf": "diff.pdf", "base": p["label"], "new": p["tag"], "built": p["built"],
                   "added": p["added"], "deleted": p["deleted"], "documents": p["documents"],
                   "sources": L.source_hash(), "key": p["key"], "marked": L.status_key(data)}
    if locations_changed or old_diff != rnd["diff"] or old_locations != [c.get("diff") for c in data["comments"]]:
        L.save(rd, data)
    return located, missing


def diff_round(rd: Path, data: dict, repo: Path, cfg: dict, root: Path, docs: list[Path], reviews_dir: Path,
               since: str | None = None, lineno: bool = True, rebuild: bool = False, quiet: bool = False) -> bool:
    """`diff JS3`: the diff since the version the round's reviewer read, IDs in the
    margin, written to the round's diff.pdf; each comment's place in it goes in the
    ledger. False when the round does not record that version."""
    rnd = data["round"]
    moved = relocate_comments(data, working_index(repo, root, docs), every=True)
    base = since or sent_commit(rnd)
    if not base:
        if moved:
            L.save(rd, data)
        print(f"error: {rnd['prefix']} does not record which commit the reviewer read (its PDF had no "
              "Scriptorium stamp). Pass --since COMMIT, or --since path/to/the-sent.tex.", file=sys.stderr)
        return False
    p = plain_diff(base, repo, cfg, root, docs, reviews_dir, lineno=lineno, rebuild=rebuild)
    located, missing = record_diff(rd, data, p, locations_changed=bool(moved))

    live = [c for c in data["comments"] if c["status"] != "duplicate"]
    print(f"{rnd['prefix']}: diff.pdf -> {rd}/diff.pdf; {len([c for c in located if c['status'] != 'duplicate'])} "
          f"of {len(live)} comments marked in its margin")
    opened = [c for c in live if c["status"] not in L.CLOSED]
    if opened and not quiet:
        print(f"  still to rework ({len(opened)}): " + ", ".join(
            c["id"] + (f" p.{c['diff']['page']}" if c.get("diff") else "") for c in opened))
    if missing:
        print(f"  not found in the diff (no location in the letter): {', '.join(missing)}")
    if p["dirty"]:
        print("  built from uncommitted edits: commit and build again before sending, so the next "
              "round's comments anchor to a commit")
    return True


def cmd_diff(a) -> int:
    repo = Path.cwd()
    cfg = L.settings()
    root = (Path(a.root) if a.root else L.find_root() or Path("manuscript.qmd")).resolve()
    docs = sends.documents(cfg, repo, root)
    reviews_dir = a.reviews_dir.resolve()
    if a.round:
        rd = L.find_round(a.reviews_dir, a.round)
        if rd is None:
            print(f"error: no round {a.round} under {a.reviews_dir}/", file=sys.stderr)
            return 1
        ok = diff_round(rd, L.load(rd), repo, cfg, root, docs, reviews_dir, since=a.since,
                        lineno=not a.no_lineno, rebuild=a.rebuild)
        return 0 if ok else 1
    if a.for_:
        ini = a.for_.upper()
        prev = sends.last_send_to(sends.load_registry(reviews_dir)["sends"], ini)
        if prev is None:
            print(f"error: nothing has been sent to {ini} ({a.reviews_dir}/{sends.REGISTRY}); "
                  "`scriptorium diff --since COMMIT` diffs against any commit", file=sys.stderr)
            return 1
        base = prev["id"]
        out = Path(a.out) if a.out else output_dir(repo) / f"diff-for-{ini}.pdf"
    elif a.since:
        base = a.since
        out = Path(a.out) if a.out else output_dir(repo) / f"diff-since-{safe_label(a.since)}.pdf"
    else:
        print("error: diff what? Give a round (JS3), --for JS (since what JS last read) or --since REF "
              "(a send, tag or commit)", file=sys.stderr)
        return 1

    head = git_out("rev-parse", "HEAD")
    if head and not base.endswith(".tex") and not sends.unsent_changes(repo, reviews_dir, docs):
        b = sends.find_send(sends.load_registry(reviews_dir)["sends"], base)
        old = b["commit"] if b else git_out("rev-parse", "--verify", "-q", f"{base}^{{commit}}")
        if old and not sends.text_changed(repo, old, head, reviews_dir):
            print(f"nothing has changed since {b['id'] if b else old[:10]}: the text is the same as the current commit's")
            return 0
    p = plain_diff(base, repo, cfg, root, docs, reviews_dir, lineno=not a.no_lineno, rebuild=a.rebuild)
    doc = pymupdf.open(p["pdf"])
    sends.put_legend(doc[0], sends.DIFF_LEGEND.format(base=p["label"], who=f"{a.for_.upper()} last"
                                                      if a.for_ else "you"))
    out.parent.mkdir(parents=True, exist_ok=True)
    doc.save(str(out) + ".tmp", garbage=3, deflate=True)
    doc.close()
    os.replace(str(out) + ".tmp", out)
    print(f"diff since {p['label']} -> {os.path.relpath(out)}")
    if p["dirty"]:
        print("  built from uncommitted edits")
    return 0


def main(argv: list[str] | None = None, prog: str | None = None) -> int:
    ap = argparse.ArgumentParser(prog=prog, description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--reviews-dir", type=Path, default=L.default_reviews_dir())
    ap.add_argument("--root", help="the root .qmd (default: manuscript.qmd, or the one with includes)")
    sub = ap.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("intake", help="number and anchor a coauthor's comments: annotated PDF, Word or Google Docs")
    p.add_argument("sources", nargs="*", metavar="FILE",
                   help="an annotated PDF; or the Word files sent back (manuscript.docx SI.docx); or Google Doc links")
    p.add_argument("--gdoc", nargs="?", const="", metavar="SEND",
                   help="the Google Docs sent to --from (the latest send, or this one)")
    p.add_argument("--from", dest="from_", metavar="INITIALS",
                   help="the coauthor, by initials (JS); the name comes from _authors.yml or [coauthors]")
    p.add_argument("--reviewer", help="full name (default: the annotations' author)")
    p.add_argument("--initials", help="ID prefix letters (default: from the name)")
    p.add_argument("--round", type=int, help="this reviewer's round number (default: next)")
    p.add_argument("--received", help="YYYY-MM-DD (default: the newest annotation's date)")
    p.add_argument("--commit", help="the commit the reviewer's PDF was built from")
    p.add_argument("--author", help="keep only annotations by this author")
    p.add_argument("--diff", choices=("auto", "on", "off"), default="auto",
                   help="treat red text as struck latexdiff text")
    p.add_argument("--name", help="round folder name (default: <received>_<lastname>)")
    p.add_argument("--no-crops", action="store_true")
    p.add_argument("--force", action="store_true", help="rebuild an existing round")
    p.set_defaults(fn=cmd_intake)

    p = sub.add_parser("reply-pdf", help="the reviewer's PDF with IDs and your replies threaded in")
    p.add_argument("round", help="round prefix (JS3) or folder name")
    p.add_argument("--author", default="Author response", help="name shown on the replies")
    p.set_defaults(fn=cmd_reply_pdf)

    p = sub.add_parser("diff", help="latexdiff PDF of the manuscript and SI since an earlier version")
    p.add_argument("round", nargs="?", help="a round (JS3): since the version its reviewer read, comment IDs in the margin")
    p.add_argument("--for", dest="for_", metavar="INITIALS", help="since the version last sent to this coauthor")
    p.add_argument("--since", "--base", dest="since", metavar="REF",
                   help="since a send (2026-11-05), tag, commit, or a kept .tex")
    p.add_argument("-o", "--out", help="where the PDF goes (default: _output/diff-for-JS.pdf, diff-since-REF.pdf; "
                   "a round's own folder for a round)")
    p.add_argument("--no-lineno", action="store_true", help="no line numbers in the margin")
    p.add_argument("--rebuild", action="store_true",
                   help="build it again even if nothing has changed (after changing only a figure, say)")
    p.set_defaults(fn=cmd_diff)

    p = sub.add_parser("locate", help="refresh every anchor against the working tree")
    p.add_argument("--round")
    p.add_argument("--all", action="store_true", help="closed comments too")
    p.set_defaults(fn=cmd_locate)

    a = ap.parse_args(argv)
    return a.fn(a)

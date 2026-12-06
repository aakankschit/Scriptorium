"""PDF geometry, positioned text, annotation intake and page markup.

Public coordinates are unrotated points from the visible page's upper left.
PDFium owns native handles only within the locked operation that creates them.
"""
from __future__ import annotations

import ctypes
import io
import math
import threading
from functools import cached_property
from itertools import groupby
from pathlib import Path
from typing import NamedTuple

import pypdfium2 as pdfium
import pypdfium2.raw as raw
from PIL import ImageDraw
from pypdf import PageObject, PdfReader, PdfWriter
from pypdf._codecs.core_font_metrics import CORE_FONT_METRICS
from pypdf.annotations import Text
from pypdf.generic import DictionaryObject, NameObject, StreamObject, TextStringObject

_pdfium_lock = threading.Lock()


class Rect(NamedTuple):
    x0: float
    y0: float
    x1: float
    y1: float

    @property
    def width(self):
        return self.x1 - self.x0

    @property
    def height(self):
        return self.y1 - self.y0

    @property
    def is_empty(self):
        return self.width <= 0 or self.height <= 0

    def __and__(self, other):
        return Rect(max(self.x0, other.x0), max(self.y0, other.y0),
                    min(self.x1, other.x1), min(self.y1, other.y1))

    def __or__(self, other):
        return Rect(min(self.x0, other.x0), min(self.y0, other.y0),
                    max(self.x1, other.x1), max(self.y1, other.y1))

    def covers(self, point):
        x, y = point
        return self.x0 <= x <= self.x1 and self.y0 <= y <= self.y1

    def padded(self, pad):
        return Rect(self.x0 - pad, self.y0 - pad, self.x1 + pad, self.y1 + pad)


def bounds(rects):
    it = iter(rects)
    box = next(it)
    for r in it:
        box |= r
    return box


class Glyph(NamedTuple):
    text: str
    rect: Rect
    color: int
    size: float
    font: str


class Annotation(NamedTuple):
    obj: DictionaryObject
    xref: int
    rect: Rect
    quads: list[Rect]
    index: int

    def string(self, key):
        # PDF strings can themselves be indirect objects.
        return str(self.obj[key]) if key in self.obj else ''

    @property
    def parent(self):
        ref = self.obj.get('/IRT')
        return getattr(ref, 'idnum', None)


def visible_box(page):
    return Rect(*map(float, page.cropbox)) & Rect(*map(float, page.mediabox))


class Page:
    def __init__(self, doc, number):
        self.doc = doc
        self.number = number
        self.obj = doc.reader.pages[number]
        self.box = visible_box(self.obj)
        self.rect = Rect(0, 0, self.box.width, self.box.height)

    def local(self, rect):
        l, b, r, t = map(float, rect)
        return Rect(l - self.box.x0, self.box.y1 - t, r - self.box.x0, self.box.y1 - b)

    @cached_property
    def annotations(self):
        result = []
        for index, ref in enumerate(self.obj.annotations or []):
            obj = ref.get_object()
            if '/Rect' not in obj or obj.get('/Subtype') in ('/Popup', '/Link', '/Widget'):
                continue
            rect = self.local(obj['/Rect'])
            v = obj['/QuadPoints'] if '/QuadPoints' in obj else []
            quads = []
            for i in range(0, len(v) - 7, 8):
                xs, ys = v[i:i + 8:2], v[i + 1:i + 8:2]
                quads.append(self.local((min(xs), min(ys), max(xs), max(ys))))
            result.append(Annotation(obj, getattr(ref, 'idnum', -(index + 1)), rect, quads or [rect], index))
        return result

    def _read_lines(self):
        lines, line = [], []
        with _pdfium_lock, pdfium.PdfDocument(self.doc.data) as native:
            pg = native[self.number]
            tp = pg.get_textpage()
            rgba = [ctypes.c_uint() for _ in range(4)]
            fonts = {}
            for i in range(tp.count_chars()):
                ch = chr(raw.FPDFText_GetUnicode(tp, i))
                if ch in '\r\n':
                    if line:
                        lines.append(line)
                        line = []
                    continue
                if ch in ('\ufffe', '\u0002') or raw.FPDFText_IsHyphen(tp, i) == 1:
                    ch = '-'
                rect = self.local(tp.get_charbox(i, loose=True))
                if (rect & self.rect).is_empty and not ch.isspace():
                    continue
                size = raw.FPDFText_GetFontSize(tp, i)
                obj = raw.FPDFText_GetTextObject(tp, i)
                key = ctypes.cast(obj, ctypes.c_void_p).value
                if key not in fonts:
                    flags = ctypes.c_int()
                    buf = ctypes.create_string_buffer(256)
                    n = raw.FPDFText_GetFontInfo(tp, i, buf, len(buf), flags)
                    fonts[key] = buf.value.decode(errors='replace') if 0 < n <= len(buf) else ''
                color = 0
                if raw.FPDFText_GetFillColor(tp, i, *rgba):
                    color = (rgba[0].value << 16) | (rgba[1].value << 8) | rgba[2].value
                if line and not ch.isspace():
                    prev = next((g for g in reversed(line) if not g.text.isspace()), None)
                    if prev and (rect.y0 > prev.rect.y1 or rect.y1 < prev.rect.y0 or
                                 rect.x0 - prev.rect.x1 > max(size, prev.size) * 2):
                        lines.append(line)
                        line = []
                line.append(Glyph(ch, rect, color, size, fonts[key]))
            if line:
                lines.append(line)
        # PDFium sometimes puts a line break after a superscript affiliation
        # number, even when the following punctuation touches it on the page.
        joined = []
        for line in lines:
            if joined and line[0].text in ",.;:!?)]":
                prev, cur = joined[-1][-1].rect, line[0].rect
                if (prev.y0 < cur.y1 and prev.y1 > cur.y0
                        and abs(cur.x0 - prev.x1) < line[0].size * 0.25):
                    joined[-1].extend(line)
                    continue
            joined.append(line)
        return joined

    @cached_property
    def layout(self):
        # Keep only the word and span summaries once glyph positions are grouped.
        # A large manuscript can have hundreds of thousands of glyphs.
        words, spans, text = [], [], []
        for number, line in enumerate(self._read_lines()):
            text.append(''.join(g.text for g in line))
            for space, group in groupby(line, key=lambda g: g.text.isspace()):
                if not space:
                    chars = list(group)
                    words.append((*bounds(g.rect for g in chars), ''.join(g.text for g in chars),
                                  number, 0, len(words)))
            for (color, size, font), group in groupby(line, key=lambda g: (g.color, g.size, g.font)):
                chars = list(group)
                boxes = [g.rect for g in chars if not g.text.isspace()]
                if boxes:
                    spans.append(dict(text=''.join(g.text for g in chars), color=color, size=size,
                                      font=font, bbox=bounds(boxes)))
        return words, spans, '\n'.join(text)

    @property
    def words(self):
        return self.layout[0]

    @property
    def spans(self):
        return self.layout[1]

    @property
    def text(self):
        return self.layout[2]

    def crop(self, clip, outlines, scale, out):
        left, top = math.floor(clip.x0 * scale), math.floor(clip.y0 * scale)
        right, bottom = math.ceil(clip.x1 * scale), math.ceil(clip.y1 * scale)
        crop = (left, math.ceil(self.rect.height * scale) - bottom,
                math.ceil(self.rect.width * scale) - right, top)
        with _pdfium_lock, pdfium.PdfDocument(self.doc.data) as native:
            pg = native[self.number]
            pg.set_rotation(0)
            # PDFium rounds each crop inward. Request exact whole-pixel margins.
            bitmap = pg.render(scale=scale, crop=[max(0, n - 0.001) / scale for n in crop], draw_annots=True)
            try:
                img = bitmap.to_pil().convert('RGB')
            finally:
                bitmap.close()
        draw = ImageDraw.Draw(img)
        for box in outlines:
            draw.rectangle((box.x0 * scale - left, box.y0 * scale - top,
                            box.x1 * scale - left, box.y1 * scale - top),
                           outline=(217, 26, 26), width=max(1, round(1.4 * scale)))
        img.save(out)
        return list(img.size)

    def label(self, point, text, size, color):
        draw_text(self.doc.writer.pages[self.number], point, text, size, color)

    def textbox(self, box, text, size, color):
        y = box.y0 + 1.075 * size
        for paragraph in text.splitlines():
            line = ''
            for word in paragraph.split():
                candidate = f'{line} {word}' if line else word
                if line and text_width(candidate, size) > box.width:
                    if y > box.y1:
                        return
                    self.label((box.x0, y), line, size, color)
                    y += 1.374 * size
                    line = word
                else:
                    line = candidate
            if y <= box.y1:
                self.label((box.x0, y), line, size, color)
            y += 1.374 * size

    def reply(self, annot, prefix, point, text, author):
        writer = self.doc.writer
        page = writer.pages[self.number]
        parent = page['/Annots'][annot.index].get_object()
        body = annot.string('/Contents')
        if not body.startswith(prefix):
            parent[NameObject('/Contents')] = TextStringObject((prefix + ' ' + body).strip())
        x = self.box.x0 + point[0]
        y = self.box.y1 - point[1]
        note = Text(rect=(x, y - 16, x + 16, y), text=text)
        note[NameObject('/Name')] = NameObject('/Comment')
        note[NameObject('/T')] = TextStringObject(author)
        reply = writer.add_annotation(page, note)
        ref = getattr(parent, 'indirect_reference', None)
        if ref is None:
            ref = writer._add_object(parent)
            page['/Annots'][annot.index] = ref
        reply[NameObject('/IRT')] = ref
        reply[NameObject('/RT')] = NameObject('/R')


class Document:
    def __init__(self, path):
        self.data = Path(path).read_bytes()
        self.reader = PdfReader(io.BytesIO(self.data))

    @cached_property
    def writer(self):
        return PdfWriter(clone_from=self.reader)

    @cached_property
    def pages(self):
        return [Page(self, i) for i in range(len(self.reader.pages))]

    def __len__(self):
        return len(self.reader.pages)

    def __getitem__(self, i):
        return self.pages[i]

    def save(self, path):
        self.writer.write(path)


def text_width(text, size):
    metrics = CORE_FONT_METRICS['Helvetica'].character_widths
    return sum(metrics.get(ch, metrics['default']) for ch in text) * size / 1000


def draw_text(page, point, text, size, color):
    """Merge one isolated, WinAnsi Helvetica text run onto a writable PDF page."""
    box = visible_box(page)
    x, y = box.x0 + point[0], box.y1 - point[1]
    overlay = PageObject.create_blank_page(width=page.mediabox.width, height=page.mediabox.height)
    overlay.cropbox = page.cropbox
    font = DictionaryObject({NameObject('/Type'): NameObject('/Font'), NameObject('/Subtype'): NameObject('/Type1'),
                             NameObject('/BaseFont'): NameObject('/Helvetica'), NameObject('/Encoding'): NameObject('/WinAnsiEncoding')})
    overlay['/Resources'][NameObject('/Font')] = DictionaryObject({NameObject('/F1'): font})
    rgb = ' '.join(f'{v:.5f}' for v in color)
    encoded = text.encode('cp1252', errors='replace').hex()
    stream = StreamObject()
    stream.set_data(f'BT /F1 {size:.5f} Tf {rgb} rg 1 0 0 1 {x:.5f} {y:.5f} Tm <{encoded}> Tj ET'.encode())
    overlay[NameObject('/Contents')] = stream
    page.merge_page(overlay)

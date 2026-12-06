"""Write small annotated test PDFs in standard PDF user-space coordinates."""
from pathlib import Path

import pypdfium2 as pdfium
from pypdf import PdfWriter
from pypdf.annotations import FreeText, Highlight, Text
from pypdf.generic import ArrayObject, FloatObject, NameObject, TextStringObject

from scriptorium.pdf import Rect, bounds, draw_text


def paper(path, lines, title=None):
    writer = PdfWriter()
    page = writer.add_blank_page(595, 842)
    for point, text, size, color in lines:
        draw_text(page, point, text, size, color)
    if title:
        writer.add_outline_item(title, 0)
    writer.write(path)


def find(path, phrase):
    with pdfium.PdfDocument(path) as doc:
        for i in range(len(doc)):
            text = doc[i].get_textpage()
            hit = text.search(phrase).get_next()
            if hit:
                count = text.count_rects(*hit)
                return i, [Rect(*text.get_rect(n)) for n in range(count)]
    raise ValueError(f'{phrase!r} not found in {path}')


def mark(writer, page, kind, boxes, content, author, date=None):
    box = bounds(boxes)
    if kind in ('Highlight', 'StrikeOut', 'Underline'):
        coords = [v for l,b,r,t in boxes for v in (l,t,r,t,l,b,r,b)]
        annot = Highlight(rect=box, quad_points=ArrayObject(FloatObject(v) for v in coords),
                          highlight_color='ffff00')
        annot[NameObject('/Subtype')] = NameObject('/' + kind)
    elif kind == 'Text':
        annot = Text(rect=box, text=content)
        annot[NameObject('/Name')] = NameObject('/Comment')
    else:
        assert kind == 'FreeText'
        annot = FreeText(rect=box, text=content)
    annot[NameObject('/Contents')] = TextStringObject(content)
    annot[NameObject('/T')] = TextStringObject(author)
    if date:
        annot[NameObject('/CreationDate')] = TextStringObject(date)
    return writer.add_annotation(page, annot)


def highlight(src, dst, phrase, note, author, date=None):
    page, boxes = find(src, phrase)
    writer = PdfWriter(clone_from=src)
    mark(writer, page, 'Highlight', boxes, note, author, date)
    writer.write(dst)


def review_fixture(path, sentence, note, phrase, author, stamp=None):
    lines = [((72, 72), sentence, 11, (0, 0, 0))]
    if stamp:
        lines.append(((72, 730), f'scriptorium build {stamp}', 8, (0, 0, 0)))
    paper(path, lines)
    if note:
        highlight(path, path, phrase, note, author, "D:20261128100500+00'00'")
    return Path(path)

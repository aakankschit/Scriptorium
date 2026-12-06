"""Geometry and object references in PDFs returned by external reviewers."""
from concurrent.futures import ThreadPoolExecutor

from pypdf import PdfReader, PdfWriter
from pypdf.generic import NameObject, RectangleObject, TextStringObject

import pdfkit
from scriptorium import review
from scriptorium.pdf import Document, Rect


def test_indirect_annotation_fields_and_legacy_reply_on_rotated_crop(tmp_path):
    src = tmp_path / 'annotated.pdf'
    writer = PdfWriter()
    page = writer.add_blank_page(595, 842)
    page.cropbox = RectangleObject((40, 80, 500, 700))
    page.rotate(90)
    annot = pdfkit.mark(writer, 0, 'Highlight', [Rect(60, 640, 110, 655), Rect(60, 610, 120, 625)],
                        'Which sample?', 'Jane Doe')
    for key in ('/QuadPoints', '/Contents', '/T'):
        annot[NameObject(key)] = writer._add_object(annot[key])
    page[NameObject('/Annots')] = writer._add_object(page['/Annots'])
    writer.write(src)

    doc = Document(src)
    mark, = review.read_annotations(doc, 'Jane Doe')
    assert mark.content == 'Which sample?'
    assert mark.quads == [Rect(20, 45, 70, 60), Rect(20, 75, 80, 90)]
    assert doc[0].rect == Rect(0, 0, 460, 620)
    data = {'round': {'prefix': 'JD1', 'pdf': src.name},
            'comments': [{'id': 'JD1.01', 'page': 1, 'rect': list(mark.rect),
                          'status': 'answered', 'response': 'The first group.'}]}
    assert review.write_reply_pdf(tmp_path, data, 'John Smith') == []
    page = PdfReader(tmp_path / 'replied.pdf').pages[0]
    parent, note = [ref.get_object() for ref in page.annotations]
    assert note.raw_get('/IRT') == parent.indirect_reference
    assert note['/RT'] == '/R' and note['/T'] == 'John Smith'
    assert parent['/Contents'] == '[JD1.01] Which sample?'
    assert note['/Rect'] == [120, 639, 136, 655]
    assert page.rotation == 90


def test_independent_review_requests_can_read_and_crop_the_same_pdf(tmp_path):
    path = pdfkit.review_fixture(tmp_path / 'marks.pdf', 'The window widens.', 'Which window?', 'window', 'Jane Doe')

    def read(i):
        page = Document(path)[0]
        result = page.crop(Rect(10, 30, 200, 100), [page.annotations[0].rect], 2, tmp_path / f'{i}.png')
        return page.text, result

    with ThreadPoolExecutor(max_workers=4) as pool:
        assert list(pool.map(read, range(8))) == [('The window widens.', [380, 140])] * 8

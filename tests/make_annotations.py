#!/usr/bin/env python3
"""Annotate a rendered fixture-paper PDF the way reviewers do, for the review tests.

    uv run python tests/make_annotations.py in.pdf out.pdf

Leaves seven comments (plus a reply and a stray click) and prints, as JSON,
the sentence each comment is about, so a test can check where intake anchors it.
"""

import json
import sys

from pypdf import PdfWriter
from pypdf.generic import NameObject
from pdfkit import Rect, find as search, mark

AUTHOR = "Ada Lovelace"
src, dst = sys.argv[1:3]
doc = PdfWriter(clone_from=src)
expect = []


def find(text):
    return search(src, text)


def note(page, x, y, text):
    return mark(doc, page, "Text", [Rect(x, y-18, x+18, y)], text, AUTHOR)


def margin_note(page, y, text):
    return note(page, float(doc.pages[page].cropbox.right)-40, y, text)


# 1. a highlight carrying its own comment, with a reply thread under it
page, q = find("The advantage grows as the recovery window widens")
mark(doc, page, "Highlight", q, "By how much? Give the number.", AUTHOR)
expect.append({"comment": "By how much? Give the number.", "sentence": "The advantage grows as the recovery window widens"})

# 2. a strike-out with no comment
page, q = find("exhaustively")
mark(doc, page, "StrikeOut", q, "", AUTHOR)
expect.append({"comment": "(delete)", "sentence": "Each library was scored exhaustively"})

# 3. a highlight with a comment, and a reply to it
page, q = find("The evaluation budget is the number of products")
h = mark(doc, page, "Highlight", q, "Say how the budget compares with the library size.", AUTHOR)
reply = note(page, q[-1].x1, q[-1].y1, "Also give the unit.")
reply[NameObject("/IRT")] = h.indirect_reference
expect.append({"comment": "Say how the budget compares", "sentence": "The evaluation budget is the number of products",
               "reply": "Also give the unit."})

# 4. a sticky note in the margin beside a bare highlight
page, q = find("which products they choose")
mark(doc, page, "Highlight", q, "", AUTHOR)
margin_note(page, q[0].y1, "Is this the only source of the difference?")
expect.append({"comment": "Is this the only source", "sentence": "Both methods spend the same budget on every library"})

# 5. a sticky note beside a line, with nothing highlighted
page, q = find("A warmup phase scores a small random sample")
margin_note(page, q[0].y1, "How large is the warmup sample?")
expect.append({"comment": "How large is the warmup sample?", "sentence": "A warmup phase scores a small random sample"})

# 6. the same note again, dropped off the page edge
note(page, float(doc.pages[page].cropbox.right)+30, q[0].y1, "How large is the warmup sample?")
expect.append({"comment": "How large is the warmup sample?", "duplicate": True})

# 7. free text typed onto the page above a sentence
page, q = find("Recovery rises as the window widens")
r = q[0]
right = float(doc.pages[page].cropbox.right)
mark(doc, page, "FreeText", [Rect(right-150, r.y0-1, right-10, r.y1+1)], "Name the two methods here.", AUTHOR)
expect.append({"comment": "Name the two methods here.", "sentence": "Recovery rises as the window widens"})

# a stray click: an empty note on nothing
note(page, 60, float(doc.pages[page].cropbox.top)-60, "")

doc.write(dst)
print(json.dumps(expect))

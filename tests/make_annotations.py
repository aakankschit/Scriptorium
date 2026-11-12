#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.10"
# dependencies = ["pymupdf>=1.24"]
# ///
"""Annotate a rendered fixture-paper PDF the way reviewers do, for the review tests.

    uv run make_annotations.py in.pdf out.pdf

Leaves seven comments (plus a reply and a stray click) and prints, as JSON,
the sentence each comment is about, so a test can check where intake anchors it.
"""

import json
import sys

import pymupdf

AUTHOR = "Ada Reviewer"
src, dst = sys.argv[1], sys.argv[2]
doc = pymupdf.open(src)
expect = []


def find(text):
    for page in doc:
        quads = page.search_for(text, quads=True)
        if quads:
            return page, quads
    raise SystemExit(f"not in the PDF: {text}")


def sign(annot, content):
    annot.set_info(title=AUTHOR, content=content)
    annot.update()
    return annot


def margin_note(page, y, text):
    return sign(page.add_text_annot(pymupdf.Point(page.rect.width - 40, y), text), text)


# 1. a highlight carrying its own comment, with a reply thread under it
page, q = find("The advantage grows as the recovery window widens")
sign(page.add_highlight_annot(q), "By how much? Give the number.")
expect.append({"comment": "By how much? Give the number.", "sentence": "The advantage grows as the recovery window widens"})

# 2. a strike-out with no comment
page, q = find("exhaustively")
sign(page.add_strikeout_annot(q), "")
expect.append({"comment": "(delete)", "sentence": "Each library was scored exhaustively"})

# 3. a highlight with a comment, and a reply to it
page, q = find("The evaluation budget is the number of products")
h = sign(page.add_highlight_annot(q), "Say how the budget compares with the library size.")
reply = sign(page.add_text_annot(pymupdf.Point(h.rect.x1, h.rect.y0), "Also give the unit."), "Also give the unit.")
doc.xref_set_key(reply.xref, "IRT", f"{h.xref} 0 R")
expect.append({"comment": "Say how the budget compares", "sentence": "The evaluation budget is the number of products",
               "reply": "Also give the unit."})

# 4. a sticky note in the margin beside a bare highlight
page, q = find("which products they choose")
sign(page.add_highlight_annot(q), "")
margin_note(page, q[0].rect.y0, "Is this the only source of the difference?")
expect.append({"comment": "Is this the only source", "sentence": "Both methods spend the same budget on every library"})

# 5. a sticky note beside a line, with nothing highlighted
page, q = find("A warmup phase scores a small random sample")
margin_note(page, q[0].rect.y0, "How large is the warmup sample?")
expect.append({"comment": "How large is the warmup sample?", "sentence": "A warmup phase scores a small random sample"})

# 6. the same note again, dropped off the page edge
off = page.add_text_annot(pymupdf.Point(page.rect.width + 30, q[0].rect.y0), "How large is the warmup sample?")
sign(off, "How large is the warmup sample?")
expect.append({"comment": "How large is the warmup sample?", "duplicate": True})

# 7. free text typed onto the page above a sentence
page, q = find("Recovery rises as the window widens")
r = q[0].rect
ft = page.add_freetext_annot(pymupdf.Rect(page.rect.width - 150, r.y0 - 1, page.rect.width - 10, r.y1 + 1),
                             "Name the two methods here.")
sign(ft, "Name the two methods here.")
expect.append({"comment": "Name the two methods here.", "sentence": "Recovery rises as the window widens"})

# a stray click: an empty note on nothing
page.add_text_annot(pymupdf.Point(60, 60), "")

doc.save(dst)
print(json.dumps(expect))

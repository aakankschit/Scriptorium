"""Detect typed section numbers that the paper's own PDF would number again."""

from __future__ import annotations

import re
from pathlib import Path

from .project import INCLUDE_RE
from .sends import front_matter, yaml_file


def _pdf_numbers_sections(folder: Path, doc: Path) -> bool:
    # As in the app's pdfNumbersSections: document before project, PDF before general.
    for meta in (front_matter(doc), yaml_file(folder / "_quarto.yml")):
        if not isinstance(meta, dict):
            continue
        formats = meta.get("format")
        pdf = formats.get("pdf") if isinstance(formats, dict) else None
        for options in (pdf, meta):
            if isinstance(options, dict) and isinstance(options.get("number-sections"), bool):
                return options["number-sections"]
    return False


def _headings(doc: Path, parents: tuple[Path, ...] = ()):
    """ATX headings in reading order, following includes at the point of use."""
    if not doc.is_file() or doc.resolve() in parents:
        return
    text = doc.read_text(encoding="utf-8", errors="replace")
    text = re.sub(r"\A---[ \t]*\n.*?^(?:---|\.\.\.)[ \t]*$", "", text, count=1, flags=re.S | re.M)
    fence = ""
    comment = False
    for line in text.splitlines():
        if fence:
            if re.fullmatch(rf" {{0,3}}{fence}{fence[0]}*[ \t]*", line):
                fence = ""
            continue
        if not comment and (opening := re.match(r"^ {0,3}(`{3,}|~{3,})", line)):
            fence = opening[1]
            continue
        if comment:
            _, end, line = line.partition("-->")
            comment = not end
        line = re.sub(r"<!--.*?-->", "", line)
        if "<!--" in line:
            line = line.partition("<!--")[0]
            comment = True
        if include := INCLUDE_RE.fullmatch(line.strip()):
            yield from _headings(doc.parent / include[1], (*parents, doc.resolve()))
        elif heading := re.match(r"^ {0,3}(#{1,6})[ \t]+(.+)", line):
            yield len(heading[1]), heading[2]


def preprint_heading_note(folder: Path, doc: Path, *, si: bool = False) -> str | None:
    if not _pdf_numbers_sections(folder, doc):
        return None
    section = 0
    for level, title in _headings(doc):
        attrs = re.search(r"\{([^{}]*)\}\s*#*\s*$", title)
        if attrs:
            if {"-", ".unnumbered"}.intersection(attrs[1].split()):
                continue
            title = title[:attrs.start()].rstrip()
        if level == 1:
            section += 1
        # Match the prefix recognized by the journal filter in shared/early.lua.
        si_label = si and title.startswith("S")
        prefix = re.match(r"([0-9]+(?:\.[0-9]+)*)(\.?)\s+\S", title[1:] if si_label else title)
        if (prefix and prefix[1].count(".") + 1 == level
                and (si_label or level > 1 or prefix[2] or prefix[1] == str(section))):
            return (f"“{title}” in {doc.name} will have two section numbers in the paper's own PDF. "
                    "Remove the typed section numbers or turn off automatic numbering "
                    "for the paper's own PDF with `number-sections: false`.")
    return None

"""Read the code cells and figure labels out of Quarto .qmd files. Standard library only.

A figure is known by its label: `#| label: fig-x` inside a cell, or the id of
the div around it (`::: {#fig-x}` ... `:::`), or an image's `{#fig-x}`.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path

FENCE_OPEN = re.compile(r"^(`{3,})\s*\{(python|r|julia)[^}]*\}\s*$")
DIV_OPEN = re.compile(r"^(:{3,})\s*\{([^}]*)\}\s*$")
DIV_CLOSE = re.compile(r"^(:{3,})\s*$")
OPTION = re.compile(r"^#\|\s*([\w-]+)\s*:\s*(.*?)\s*$")
FIG_ID = re.compile(r"\{#((?:fig|tbl)-[\w-]+)[^}]*\}")


@dataclass
class Cell:
    file: str
    start: int            # line of the opening fence (1-based)
    end: int              # line of the closing fence
    lang: str
    source: str           # code without the #| option lines
    options: dict = field(default_factory=dict)
    div: str | None = None  # id of the enclosing fig-/tbl- div, if any

    @property
    def label(self) -> str | None:
        return self.options.get("label") or self.div

    @property
    def is_setup(self) -> bool:
        """The cell that loads the figure helpers. It carries no label: Quarto needs
        labels unique across the stitched document, and every partial has one."""
        return "from figlib import" in self.source or (self.options.get("label") or "").startswith("setup")


def cells(path: str | Path) -> list[Cell]:
    lines = Path(path).read_text(errors="ignore", encoding="utf-8").splitlines()
    out: list[Cell] = []
    divs: list[tuple[int, str | None]] = []
    i = 0
    while i < len(lines):
        line = lines[i]
        m = FENCE_OPEN.match(line)
        if m:
            fence, lang = m.group(1), m.group(2)
            j = i + 1
            while j < len(lines) and not re.match(rf"^{fence}\s*$", lines[j]):
                j += 1
            body = lines[i + 1:j]
            opts, code = {}, []
            for b in body:
                om = OPTION.match(b)
                if om and not code:
                    opts[om.group(1)] = om.group(2).strip("'\"")
                else:
                    code.append(b)
            div = next((d for _, d in reversed(divs) if d), None)
            out.append(Cell(str(path), i + 1, j + 1, lang, "\n".join(code), opts, div))
            i = j + 1
            continue
        m = DIV_OPEN.match(line)
        if m:
            idm = re.search(r"#((?:fig|tbl)-[\w-]+)", m.group(2))
            divs.append((len(m.group(1)), idm.group(1) if idm else None))
        elif DIV_CLOSE.match(line) and divs:
            divs.pop()
        i += 1
    return out


def figure_labels(path: str | Path) -> list[tuple[str, int]]:
    """Every figure label defined in the file, in order, with its line."""
    found: list[tuple[str, int]] = []
    in_code = False
    for n, line in enumerate(Path(path).read_text(errors="ignore", encoding="utf-8").splitlines(), 1):
        if line.lstrip().startswith("```"):
            in_code = not in_code
            continue
        if in_code:
            om = OPTION.match(line.strip())
            if om and om.group(1) == "label" and om.group(2).startswith("fig-"):
                found.append((om.group(2).strip("'\""), n))
            continue
        for m in FIG_ID.finditer(line):
            if m.group(1).startswith("fig-"):
                found.append((m.group(1), n))
    seen, out = set(), []
    for lab, n in found:
        if lab not in seen:
            seen.add(lab)
            out.append((lab, n))
    return out

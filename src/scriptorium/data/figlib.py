"""Figure helpers for this manuscript (from Scriptorium's figure-cell template).

Every section partial with figures starts with the `setup` cell, which puts this
folder on the path and runs `from figlib import *`. A figure cell then reads:

    df = load("recovery_summary")                       # a small summary table
    fig, ax = plt.subplots(figsize=size("double", aspect=0.45))
    ...
    export(fig, "fig-recovery-topn")                    # figures/fig-recovery-topn.*

Settings (journal column widths, dpi, formats, data folders) come from
`scriptorium.toml` at the repository root. This file belongs to the paper:
put its palette, method names and shared plotting helpers here.
"""

from __future__ import annotations

import json
import os
import time
import tomllib
import warnings
from pathlib import Path

import matplotlib.pyplot as plt
import numpy as np
import pandas as pd

__all__ = ["plt", "np", "pd", "load", "size", "export", "PALETTE", "ROOT"]


_CONFIG_NAMES = ("scriptorium.toml", "manuscript-kit.toml")


def _find_root() -> Path:
    for start in (Path.cwd(), Path(__file__).resolve().parent):
        for p in (start, *start.parents):
            if any((p / n).exists() for n in _CONFIG_NAMES):
                return p
    return Path.cwd()


ROOT = _find_root()
_CFG_PATH = next((ROOT / n for n in _CONFIG_NAMES if (ROOT / n).exists()), None)
_CFG = tomllib.loads(_CFG_PATH.read_text(encoding="utf-8")) if _CFG_PATH else {}
_WORK = ".manuscript-kit" if _CFG_PATH and _CFG_PATH.name == "manuscript-kit.toml" else ".scriptorium"
_FIG = {"dir": "figures", "formats": ["pdf", "png"], "data_dirs": [], **_CFG.get("figures", {})}
_JOURNAL = (_CFG.get("journal_profile") or {}).get("figure", {})

SINGLE_CM = float(_JOURNAL.get("single_column_cm", 8.5))
DOUBLE_CM = float(_JOURNAL.get("double_column_cm", 17.0))
DPI = int(_JOURNAL.get("dpi", 300))
SUBMISSION_FORMAT = _JOURNAL.get("submission_format")
FONT_PT = float(_JOURNAL.get("font_size_pt", 8))

# One colour per method or series, used by every figure so they read as a set.
PALETTE: dict[str, str] = {}

plt.rcParams.update({
    "font.size": FONT_PT,
    "axes.labelsize": FONT_PT,
    "axes.titlesize": FONT_PT + 1,
    "xtick.labelsize": FONT_PT - 1,
    "ytick.labelsize": FONT_PT - 1,
    "legend.fontsize": FONT_PT - 1,
    "axes.spines.top": False,
    "axes.spines.right": False,
    "figure.dpi": 150,
    # Constrained layout sizes panels to fit labels without changing the figure's
    # width. Code that calls tight_layout() needs fig.set_layout_engine("tight").
    "figure.constrained_layout.use": True,
    "pdf.fonttype": 42,  # embed TrueType, as journals ask
    "ps.fonttype": 42,
    "svg.hashsalt": "figlib",  # fixed SVG element ids, so an unchanged figure is unchanged bytes
})

_cache: dict[tuple[str, float], pd.DataFrame] = {}


def load(name: str, **kwargs) -> pd.DataFrame:
    """A summary table, by name (looked up in the configured data folders, as
    .parquet, .csv, .feather or .json) or by a path relative to the repository.
    Cached by file and modification time, so re-running a cell is instant."""
    p = Path(name)
    if p.suffix:
        hits = [c for c in (ROOT / p, *(ROOT / d / p for d in _FIG["data_dirs"])) if c.exists()]
    else:
        hits = [ROOT / d / f"{name}{ext}" for d in _FIG["data_dirs"]
                for ext in (".parquet", ".csv", ".feather", ".json")]
        hits = [c for c in hits if c.exists()]
    if not hits:
        raise FileNotFoundError(f"no table {name!r} in {[str(ROOT / d) for d in _FIG['data_dirs']] or 'the repository'}")
    if len(hits) > 1 and not p.suffix:
        raise FileNotFoundError(f"{name!r} is ambiguous: {[str(h.relative_to(ROOT)) for h in hits]}; give a path")
    path = hits[0]
    key = (str(path), path.stat().st_mtime)
    if key not in _cache:
        reader = {".parquet": pd.read_parquet, ".csv": pd.read_csv,
                  ".feather": pd.read_feather, ".json": pd.read_json}[path.suffix]
        _cache[key] = reader(path, **kwargs)
    return _cache[key].copy()


def size(width: str | float = "single", aspect: float = 0.62, height_cm: float | None = None) -> tuple[float, float]:
    """A figure size in inches for `plt.subplots(figsize=...)`: `width` is
    "single", "double" or a width in cm; height is `aspect` x width unless given."""
    w = SINGLE_CM if width == "single" else DOUBLE_CM if width == "double" else float(width)
    h = height_cm if height_cm is not None else w * aspect
    return (w / 2.54, h / 2.54)


_UNDATED = {"pdf": {"CreationDate": None}, "svg": {"Date": None}, "eps": {"CreationDate": None},
            "ps": {"CreationDate": None}}


def export(fig, label: str, formats: list[str] | None = None) -> None:
    """Write the figure as figures/<label>.<format> for every configured format,
    plus the journal's submission format at its dpi. Under run_cell (preview)
    it writes to .scriptorium/preview/ instead, leaving figures/ alone."""
    preview = bool(os.environ.get("SCRIPTORIUM_PREVIEW") or os.environ.get("MK_PREVIEW"))
    out = ROOT / (f"{_WORK}/preview" if preview else _FIG["dir"])
    out.mkdir(parents=True, exist_ok=True)
    fmts = list(formats or _FIG["formats"])
    if SUBMISSION_FORMAT and SUBMISSION_FORMAT not in fmts and not preview:
        fmts.append(SUBMISSION_FORMAT)
    for fmt in fmts:
        kw: dict = {"dpi": DPI}
        if fmt in ("tif", "tiff"):
            kw["pil_kwargs"] = {"compression": "tiff_lzw"}
        if fmt in _UNDATED:
            # No creation date: the same figure gives the same bytes, so re-rendering
            # leaves git clean instead of showing every PDF as changed.
            kw["metadata"] = dict(_UNDATED[fmt])
        fig.savefig(out / f"{label}.{fmt}", **kw)
    w_in, h_in = fig.get_size_inches()
    meta = {"label": label, "width_cm": round(w_in * 2.54, 2), "height_cm": round(h_in * 2.54, 2),
            "dpi": DPI, "formats": fmts, "written": time.strftime("%Y-%m-%dT%H:%M:%S")}
    side = ROOT / _WORK / ("preview-exports" if preview else "exports")
    side.mkdir(parents=True, exist_ok=True)
    (side / f"{label}.json").write_text(json.dumps(meta, indent=1), encoding="utf-8")
    if not any(abs(meta["width_cm"] - w) <= 0.3 for w in (SINGLE_CM, DOUBLE_CM)):
        warnings.warn(f"{label}: {meta['width_cm']} cm wide; the journal's columns are "
                      f"{SINGLE_CM} and {DOUBLE_CM} cm (use size('single'|'double'))", stacklevel=2)

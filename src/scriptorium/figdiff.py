"""Compare a figure with the one it is meant to reproduce.

    scriptorium fig diff figures/old.png .scriptorium/preview/fig-x.png [--out diff.png]

Both images are flattened onto white, converted to grey and brought to the old
image's size. Prints JSON: aspect ratios, the correlation of the two images,
the share of pixels that differ visibly, and a verdict. Writes a diff image
with the differences in red over a faded copy of the old figure.

Two comparisons are made. The pixel one (`pixels_differing`, and the diff
image) is exact. The verdict comes from a tolerant one: both images reduced to
800 px wide, lightly blurred, and aligned by the best shift within a few pixels,
so a figure drawn from the same data but laid out a few pixels differently
(another bbox, a resized legend) still reads as the same picture.

Verdicts on the aligned correlation: `same` (>= 0.97), `close` (>= 0.85), `different`.
A missing series, another axis range or a different layout is `different`; when the
aspect ratios differ the output says so, since no pixel comparison can pass then.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
from PIL import Image


def aligned_correlation(old: np.ndarray, new: np.ndarray, width: int = 800, reach: int = 6) -> tuple[float, tuple[int, int]]:
    """Correlation after reducing, blurring and the best small shift of `new`."""
    from PIL import ImageFilter
    h = max(1, round(old.shape[0] * width / old.shape[1]))

    def prep(a: np.ndarray) -> np.ndarray:
        im = Image.fromarray((a * 255).astype(np.uint8)).resize((width, h), Image.LANCZOS)
        return np.asarray(im.filter(ImageFilter.GaussianBlur(2)), dtype=np.float32)

    a, b = prep(old), prep(new)
    best, shift = -1.0, (0, 0)
    for dy in range(-reach, reach + 1):
        for dx in range(-reach, reach + 1):
            aa = a[max(0, dy):h + min(0, dy), max(0, dx):width + min(0, dx)]
            bb = b[max(0, -dy):h + min(0, -dy), max(0, -dx):width + min(0, -dx)]
            x, y = aa - aa.mean(), bb - bb.mean()
            c = float((x * y).sum() / (np.sqrt((x * x).sum() * (y * y).sum()) or 1.0))
            if c > best:
                best, shift = c, (dx, dy)
    return best, shift


def grey(path: Path, size: tuple[int, int] | None = None) -> tuple[np.ndarray, tuple[int, int]]:
    im = Image.open(path)
    if im.mode in ("RGBA", "LA", "P"):
        im = im.convert("RGBA")
        bg = Image.new("RGBA", im.size, (255, 255, 255, 255))
        im = Image.alpha_composite(bg, im)
    im = im.convert("L")
    native = im.size
    if size and im.size != size:
        im = im.resize(size, Image.LANCZOS)
    return np.asarray(im, dtype=np.float32) / 255.0, native


def main(argv: list[str] | None = None, prog: str | None = None) -> int:
    ap = argparse.ArgumentParser(prog=prog, description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("old")
    ap.add_argument("new")
    ap.add_argument("--out", help="diff image path (default: <new>.diff.png)")
    a = ap.parse_args(argv)

    old, old_size = grey(Path(a.old))
    new, new_size = grey(Path(a.new), size=old_size)
    ink = (old < 0.9) | (new < 0.9)
    diff = np.abs(old - new)
    differs = (diff > 0.25) & ink
    o, n = old - old.mean(), new - new.mean()
    corr = float((o * n).sum() / (np.sqrt((o * o).sum() * (n * n).sum()) or 1.0))
    share = float(differs.sum() / max(ink.sum(), 1))
    aligned, shift = aligned_correlation(old, new)
    verdict = "same" if aligned >= 0.97 else "close" if aligned >= 0.85 else "different"
    aspect_gap = abs(old_size[0] / old_size[1] - new_size[0] / new_size[1]) / (old_size[0] / old_size[1])
    note = None
    if aspect_gap > 0.03:
        note = (f"layouts differ (aspect ratio off by {aspect_gap:.0%}), so pixels cannot match; "
                "keep the original's figsize, legend and layout calls (and run_cell --tight if it was "
                "saved with bbox_inches='tight'), or compare the two images by eye")

    base = (255 - (255 - old * 255) * 0.35).astype(np.uint8)
    rgb = np.stack([base, base, base], axis=-1)
    rgb[differs] = (220, 30, 30)
    out = Path(a.out) if a.out else Path(a.new).with_suffix(".diff.png")
    Image.fromarray(rgb).save(out)

    print(json.dumps({
        "old_size": old_size, "new_size": new_size,
        "aspect_old": round(old_size[0] / old_size[1], 3), "aspect_new": round(new_size[0] / new_size[1], 3),
        "correlation_exact": round(corr, 4), "pixels_differing": round(share, 4),
        "correlation_aligned": round(aligned, 4), "best_shift_px_at_800": shift,
        "verdict": verdict, "note": note, "diff_image": str(out),
    }))
    return 0

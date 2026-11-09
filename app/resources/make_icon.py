"""Make the app's icons from resources/logo.png.

    uv run python app/resources/make_icon.py      (from the repository root; needs Pillow, and macOS for iconutil)

Writes icon.png (1024 px: the logo in the rounded square macOS app icons use,
with the margin the Dock expects) and icon.icns, which electron-builder picks up.
"""

import subprocess
import tempfile
from pathlib import Path

from PIL import Image

HERE = Path(__file__).resolve().parent
CANVAS = 1024
BODY = 824        # Apple's icon grid: the shape is 824 px on a 1024 px canvas
EXPONENT = 5      # a superellipse of this power is close to Apple's corner
SCALE = 4         # the mask is drawn larger and shrunk, for a smooth edge


def squircle(size: int) -> Image.Image:
    big = size * SCALE
    half = big / 2
    mask = Image.new("L", (big, big), 0)
    px = mask.load()
    for y in range(big):
        dy = abs((y + 0.5 - half) / half) ** EXPONENT
        if dy > 1:
            continue
        reach = (1 - dy) ** (1 / EXPONENT) * half
        for x in range(int(half - reach), int(half + reach) + 1):
            if 0 <= x < big:
                px[x, y] = 255
    return mask.resize((size, size), Image.LANCZOS)


def main() -> None:
    logo = Image.open(HERE / "logo.png").convert("RGB").resize((BODY, BODY), Image.LANCZOS)
    icon = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
    at = (CANVAS - BODY) // 2
    icon.paste(logo, (at, at), squircle(BODY))
    icon.save(HERE / "icon.png")

    with tempfile.TemporaryDirectory() as tmp:
        iconset = Path(tmp) / "icon.iconset"
        iconset.mkdir()
        for size in (16, 32, 128, 256, 512):
            icon.resize((size, size), Image.LANCZOS).save(iconset / f"icon_{size}x{size}.png")
            icon.resize((size * 2, size * 2), Image.LANCZOS).save(iconset / f"icon_{size}x{size}@2x.png")
        subprocess.run(["iconutil", "-c", "icns", str(iconset), "-o", str(HERE / "icon.icns")], check=True)
    print(f"wrote {HERE / 'icon.png'} and {HERE / 'icon.icns'}")


if __name__ == "__main__":
    main()

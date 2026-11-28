"""Make the app's icons from resources/logo.png.

Run from the repository root:

    uv run python app/resources/make_icon.py            # regenerate all icons on macOS
    uv run python app/resources/make_icon.py --ico-only  # regenerate icon.ico from icon.png

Full regeneration writes a 1024 px icon.png and uses macOS iconutil to build icon.icns.
"""

import argparse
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


def make_mac_icons() -> None:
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


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate the app icons.")
    parser.add_argument(
        "--ico-only", action="store_true", help="Generate icon.ico from the existing icon.png."
    )
    args = parser.parse_args()

    if not args.ico_only:
        make_mac_icons()

    ico_path = HERE / "icon.ico"
    with Image.open(HERE / "icon.png") as icon:
        icon.save(
            ico_path,
            format="ICO",
            sizes=[(16, 16), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
        )
    print(f"wrote {ico_path}")


if __name__ == "__main__":
    main()

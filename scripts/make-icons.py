#!/usr/bin/env python3
"""Render the notification bell (same design as icon.svg) to icon.png / icon.ico.

    python scripts/make-icons.py

Needs Pillow. Outputs:
    assets/icon.png  512x512 RGBA - used as the toast image
    assets/icon.ico  16..256 px   - used as the Start Menu shortcut icon
    assets/icon-256.png          - preview (optional)
"""
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "assets"
S = 16  # SVG viewBox 64 -> 1024 px drawing canvas


def p(*coords):
    return [c * S for c in coords]


def render_master() -> Image.Image:
    size = 64 * S
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    # Blue rounded square (#2f6fed, rx 14).
    d.rounded_rectangle(p(0, 0, 64, 64), radius=14 * S, fill="#2f6fed")

    # Bell body: dome + straight sides + flared skirt.
    white = "#ffffff"
    d.ellipse(p(19, 19, 45, 45), fill=white)
    d.rectangle(p(19, 32, 45, 38), fill=white)
    d.polygon([tuple(p(19, 38)), tuple(p(45, 38)), tuple(p(49, 43)),
               tuple(p(49, 45)), tuple(p(15, 45)), tuple(p(15, 43))], fill=white)
    # Knob on top.
    d.ellipse(p(27.5, 14.5, 36.5, 23.5), fill=white)
    d.rectangle(p(27.5, 19, 36.5, 26), fill=white)
    # Clapper (bottom half-disc).
    d.pieslice(p(27, 42.6, 37, 53.4), start=0, end=180, fill=white)

    # Red alert dot with a white ring.
    d.ellipse(p(39, 11, 53, 25), fill="#ffffff")
    d.ellipse(p(42.5, 14.5, 49.5, 21.5), fill="#ff5b5b")
    return img


def main() -> None:
    ASSETS.mkdir(parents=True, exist_ok=True)
    master = render_master()
    png = master.resize((512, 512), Image.Resampling.LANCZOS)
    png.save(ASSETS / "icon.png", optimize=True)
    master.resize((256, 256), Image.Resampling.LANCZOS).save(ASSETS / "icon-256.png", optimize=True)
    master.resize((256, 256), Image.Resampling.LANCZOS).save(
        ASSETS / "icon.ico", format="ICO",
        sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
    )
    print("wrote", ASSETS / "icon.png", ASSETS / "icon.ico")


if __name__ == "__main__":
    main()

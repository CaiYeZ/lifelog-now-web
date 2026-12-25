"""Generate the small set of PWA icons from a simple vector-like drawing."""
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "public"
OUT.mkdir(parents=True, exist_ok=True)


def draw_icon(size: int, maskable: bool = False) -> Image.Image:
    scale = size / 64
    image = Image.new("RGB", (size, size), "#a9482f")
    draw = ImageDraw.Draw(image)

    # A quiet paper glow in the corner, then the three "lines of a page" and a dot.
    draw.ellipse(
        (int(26 * scale), int(-18 * scale), int(84 * scale), int(40 * scale)),
        fill="#b8583b",
    )
    inset = 1.2 if maskable else 0
    def p(x: float, y: float) -> tuple[int, int]:
        return (int((x + inset) * scale), int((y + inset) * scale))

    stroke = max(3, round(4.7 * scale))
    color = "#f8f0df"
    radius = stroke // 2
    for y, end_x in ((21, 46), (32, 40), (43, 33)):
        x1, yy = p(18, y)
        x2, _ = p(end_x, y)
        draw.line((x1, yy, x2, yy), fill=color, width=stroke)
        draw.ellipse((x1 - radius, yy - radius, x1 + radius, yy + radius), fill=color)
        draw.ellipse((x2 - radius, yy - radius, x2 + radius, yy + radius), fill=color)
    cx, cy = p(45, 43)
    r = round(3.8 * scale)
    draw.ellipse((cx - r, cy - r, cx + r, cy + r), fill="#f1c56d")
    return image


draw_icon(192).save(OUT / "icon-192.png", optimize=True)
draw_icon(512).save(OUT / "icon-512.png", optimize=True)
draw_icon(512, maskable=True).save(OUT / "icon-maskable-512.png", optimize=True)
print("icons written to", OUT)

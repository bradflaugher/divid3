from __future__ import annotations

import os
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]

BLACK = (0, 0, 0, 255)
WHITE = (255, 255, 255, 255)
TRANSPARENT = (0, 0, 0, 0)
MUTED = (148, 148, 148, 255)

SVG_ICON = '''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" role="img" aria-labelledby="title desc">
  <title id="title">divid3 icon</title>
  <desc id="desc">A minimal white division mark on a dark rounded square.</desc>
  <rect x="20" y="20" width="984" height="984" rx="216" fill="#0b0b0e" stroke="#2c2c34" stroke-width="40"/>
  <path d="M220 512H804" fill="none" stroke="#fff" stroke-width="124" stroke-linecap="round"/>
  <circle cx="512" cy="272" r="82" fill="#fff"/>
  <circle cx="512" cy="752" r="82" fill="#fff"/>
</svg>
'''

SVG_MARK = '''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" role="img" aria-labelledby="title desc">
  <title id="title">divid3 division mark</title>
  <desc id="desc">A standalone division mark for divid3.</desc>
  <path d="M220 512H804" fill="none" stroke="currentColor" stroke-width="124" stroke-linecap="round"/>
  <circle cx="512" cy="272" r="82" fill="currentColor"/>
  <circle cx="512" cy="752" r="82" fill="currentColor"/>
</svg>
'''

SVG_MASK = '''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
  <path d="M220 512H804" fill="none" stroke="#000" stroke-width="124" stroke-linecap="round"/>
  <circle cx="512" cy="272" r="82" fill="#000"/>
  <circle cx="512" cy="752" r="82" fill="#000"/>
</svg>
'''


def save_svg_assets() -> None:
    (ROOT / "favicon.svg").write_text(SVG_ICON, encoding="utf-8")
    (ROOT / "divid3-icon.svg").write_text(SVG_ICON, encoding="utf-8")
    (ROOT / "divid3-mark.svg").write_text(SVG_MARK, encoding="utf-8")
    (ROOT / "safari-pinned-tab.svg").write_text(SVG_MASK, encoding="utf-8")


def rounded_rect(draw: ImageDraw.ImageDraw, xy, radius, fill):
    draw.rounded_rectangle(xy, radius=radius, fill=fill)


def slash_bbox(size: int):
    # Horizontal division bar matching SVG M220 512H804.
    return (0.21484375 * size, 0.5 * size, 0.78515625 * size, 0.5 * size)


def draw_slash(draw: ImageDraw.ImageDraw, size: int, fill=WHITE, scale: float = 1.0):
    x1, y1, x2, y2 = slash_bbox(size)
    cx = cy = size / 2
    x1 = cx + (x1 - cx) * scale
    y1 = cy + (y1 - cy) * scale
    x2 = cx + (x2 - cx) * scale
    y2 = cy + (y2 - cy) * scale
    width = max(1, int(round(size * 0.121 * scale)))
    r = width / 2
    draw.rounded_rectangle((x1 - r, y1 - r, x2 + r, y2 + r), radius=r, fill=fill)
    dot_r = max(1.0, size * 0.080 * scale)
    for dy in (-0.234375, 0.234375):
        py = cy + dy * size * scale
        draw.ellipse((cx - dot_r, py - dot_r, cx + dot_r, py + dot_r), fill=fill)


def icon(size: int, bg=BLACK, fg=WHITE, radius_ratio=0.21875, transparent_bg=False, slash_scale=1.0) -> Image.Image:
    ss = 4 if size <= 512 else 2
    big = size * ss
    img = Image.new("RGBA", (big, big), TRANSPARENT)
    draw = ImageDraw.Draw(img)
    if not transparent_bg:
        radius = int(big * radius_ratio)
        fill_bg = (11, 11, 14, 255) if bg == BLACK else bg
        border = (44, 44, 52, 255) if bg == BLACK else None
        inset = max(1, int(big * 0.02)) if border else 0
        bw = max(1, int(big * 0.039)) if border else 0
        draw.rounded_rectangle((inset, inset, big - inset - 1, big - inset - 1), radius=radius, fill=fill_bg, outline=border, width=bw)
    draw_slash(draw, big, fill=fg, scale=slash_scale)
    return img.resize((size, size), Image.Resampling.LANCZOS)


def maskable_icon(size: int, bg=BLACK, fg=WHITE) -> Image.Image:
    ss = 4 if size <= 512 else 2
    big = size * ss
    img = Image.new("RGBA", (big, big), (11, 11, 14, 255) if bg == BLACK else bg)
    draw = ImageDraw.Draw(img)
    draw_slash(draw, big, fill=fg, scale=0.80)
    return img.resize((size, size), Image.Resampling.LANCZOS)


def mono_icon(size: int, fg=WHITE) -> Image.Image:
    ss = 4 if size <= 512 else 2
    big = size * ss
    img = Image.new("RGBA", (big, big), TRANSPARENT)
    draw = ImageDraw.Draw(img)
    draw_slash(draw, big, fill=fg, scale=0.80)
    return img.resize((size, size), Image.Resampling.LANCZOS)


def find_font(size: int, weight: str = "regular"):
    candidates = [
        "/usr/share/fonts/liberation/LiberationSans-Regular.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
        "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf",
        "/usr/share/fonts/opentype/noto/NotoSansCJKsc-Regular.otf",
    ]
    if weight == "bold":
        candidates = [
            "/usr/share/fonts/liberation/LiberationSans-Bold.ttf",
            "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
            "/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf",
            "/usr/share/fonts/opentype/noto/NotoSansCJKsc-Bold.otf",
        ] + candidates
    for path in candidates:
        if os.path.exists(path):
            return ImageFont.truetype(path, size)
    return ImageFont.load_default()


def text_size(draw, text, font):
    box = draw.textbbox((0, 0), text, font=font)
    return box[2] - box[0], box[3] - box[1]


def make_social(width: int, height: int, out: str, twitter: bool = False) -> None:
    img = Image.new("RGBA", (width, height), BLACK)
    draw = ImageDraw.Draw(img)

    # Subtle orbital dividers / echoes of the slash to keep it simple but distinctive.
    overlay = Image.new("RGBA", (width, height), TRANSPARENT)
    od = ImageDraw.Draw(overlay)
    for i, alpha in enumerate([30, 22, 16, 10]):
        x = int(width * (0.15 + i * 0.18))
        od.line((x + 280, -80, x - 80, height + 80), fill=(255, 255, 255, alpha), width=3)
    img = Image.alpha_composite(img, overlay)
    draw = ImageDraw.Draw(img)

    # Icon block.
    block = int(min(width, height) * 0.36)
    bx = int(width * 0.09)
    by = int((height - block) / 2)
    badge = icon(block, bg=BLACK, fg=WHITE, radius_ratio=0.22, slash_scale=0.95)
    # Add crisp white outline for social contexts.
    outline = Image.new("RGBA", (block, block), TRANSPARENT)
    od = ImageDraw.Draw(outline)
    od.rounded_rectangle((2, 2, block-2, block-2), radius=int(block*0.22), outline=(255,255,255,48), width=max(2, block//96))
    badge = Image.alpha_composite(badge, outline)
    img.alpha_composite(badge, (bx, by))

    # Wordmark and short proposition.
    title_font = find_font(int(height * 0.19), "bold")
    desc_font = find_font(int(height * 0.058))
    small_font = find_font(int(height * 0.036), "bold")
    tx = bx + block + int(width * 0.06)
    title = "divid3"
    desc = "private search routing, on device"
    kicker = "divide the query · route the result"
    draw.text((tx, int(height * 0.23)), title, font=title_font, fill=WHITE)
    draw.text((tx + 6, int(height * 0.50)), desc, font=desc_font, fill=(221, 221, 221, 255))
    draw.text((tx + 7, int(height * 0.65)), kicker.upper(), font=small_font, fill=(145, 145, 145, 255))

    # A tiny slash at the far right as a finishing cue.
    dd = ImageDraw.Draw(img)
    sx = width - int(width * 0.11)
    sy = int(height * 0.23)
    dd.line((sx + 52, sy, sx, height - sy), fill=(255, 255, 255, 92), width=14)
    dd.ellipse((sx + 45, sy-7, sx+59, sy+7), fill=(255, 255, 255, 92))
    dd.ellipse((sx-7, height-sy-7, sx+7, height-sy+7), fill=(255, 255, 255, 92))

    img.convert("RGB").save(ROOT / out, optimize=True, quality=94)


def generate() -> None:
    save_svg_assets()

    for size in [16, 32, 48, 96, 144, 180, 192, 256, 384, 512, 1024]:
        icon(size).save(ROOT / f"favicon-{size}x{size}.png") if size in [16, 32, 48, 96, 144] else None
        icon(size).save(ROOT / f"icon-{size}.png")

    # Apple touch icons and variants. iOS rounds the icon itself; these are full-bleed and legible.
    for size in [120, 152, 167, 180, 192, 512, 1024]:
        icon(size).save(ROOT / f"apple-touch-icon-{size}x{size}.png")
    icon(180).save(ROOT / "apple-touch-icon.png")
    icon(180, bg=WHITE, fg=BLACK).save(ROOT / "apple-touch-icon-light.png")
    maskable_icon(180, bg=BLACK, fg=WHITE).save(ROOT / "apple-touch-icon-dark.png")
    mono_icon(180, fg=WHITE).save(ROOT / "apple-touch-icon-tinted.png")

    # PWA adaptive purposes.
    for size in [192, 512, 1024]:
        maskable_icon(size).save(ROOT / f"icon-maskable-{size}.png")
        mono_icon(size, fg=WHITE).save(ROOT / f"icon-monochrome-{size}.png")

    # Microsoft tiles / legacy pinned surfaces.
    icon(70).save(ROOT / "mstile-70x70.png")
    icon(150).save(ROOT / "mstile-150x150.png")
    icon(310).save(ROOT / "mstile-310x310.png")
    Image.new("RGBA", (310, 150), BLACK).save(ROOT / "mstile-310x150.png")
    tile = Image.open(ROOT / "mstile-310x150.png")
    tile.alpha_composite(icon(112), (99, 19))
    tile.save(ROOT / "mstile-310x150.png")

    # ICO with multiple embedded bitmap sizes.
    ico_sizes = [16, 32, 48, 64, 128, 256]
    base = icon(256)
    base.save(ROOT / "favicon.ico", sizes=[(s, s) for s in ico_sizes])

    make_social(1200, 630, "og-image.png")
    make_social(1200, 628, "twitter-card.png", twitter=True)
    make_social(1200, 1200, "og-image-square.png")


if __name__ == "__main__":
    generate()

from __future__ import annotations

import os
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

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
    ss = 2
    W, H = width * ss, height * ss
    img = Image.new("RGBA", (W, H), (6, 6, 8, 255))

    # Subtle architectural grid + soft radial highlight behind the brand mark.
    overlay = Image.new("RGBA", (W, H), TRANSPARENT)
    od = ImageDraw.Draw(overlay)
    step = 64 * ss
    for gx in range(step, W, step):
        od.line((gx, 0, gx, H), fill=(255, 255, 255, 9), width=ss)
    for gy in range(step, H, step):
        od.line((0, gy, W, gy), fill=(255, 255, 255, 9), width=ss)

    is_square = abs(width - height) < 40
    glow = Image.new("RGBA", (W, H), TRANSPARENT)
    gd = ImageDraw.Draw(glow)
    glow_cx = int(W * (0.5 if is_square else 0.21))
    glow_cy = int(H * (0.30 if is_square else 0.34))
    r = int(min(W, H) * 0.30)
    gd.ellipse((glow_cx - r, glow_cy - r, glow_cx + r, glow_cy + r), fill=(255, 255, 255, 28))
    glow = glow.filter(ImageFilter.GaussianBlur(radius=90 * ss))
    img = Image.alpha_composite(img, overlay)
    img = Image.alpha_composite(img, glow)
    draw = ImageDraw.Draw(img)

    if is_square:
        badge_sz = int(W * 0.24)
        badge = icon(badge_sz, bg=BLACK, fg=WHITE, radius_ratio=0.22, slash_scale=0.96)
        bx = (W - badge_sz) // 2
        by = int(H * 0.14)
        img.alpha_composite(badge, (bx, by))

        title_font = find_font(int(H * 0.095), "bold")
        sub_font = find_font(int(H * 0.036))
        pill_font = find_font(int(H * 0.023), "bold")
        mono_font = find_font(int(H * 0.026))

        tw, _ = text_size(draw, "divid3", title_font)
        draw.text(((W - tw) // 2, int(H * 0.43)), "divid3", font=title_font, fill=WHITE)

        sub = "Private search routing, on device."
        sw, _ = text_size(draw, sub, sub_font)
        draw.text(((W - sw) // 2, int(H * 0.56)), sub, font=sub_font, fill=(210, 210, 218, 255))

        # Status badge pill
        pill_txt = "ON-DEVICE  ·  ZERO TRACKING"
        pw, ph = text_size(draw, pill_txt, pill_font)
        dot_gap = 18 * ss
        pad_x, pad_y = 22 * ss, 11 * ss
        box_w = pw + dot_gap + pad_x * 2
        box_h = ph + pad_y * 2
        px0 = (W - box_w) // 2
        py0 = int(H * 0.65)
        draw.rounded_rectangle((px0, py0, px0 + box_w, py0 + box_h), radius=box_h // 2,
                               fill=(18, 22, 20, 255), outline=(64, 150, 96, 150), width=ss)
        dr = 5 * ss
        dcx = px0 + pad_x + dr
        dcy = py0 + box_h // 2
        draw.ellipse((dcx - dr, dcy - dr, dcx + dr, dcy + dr), fill=(118, 224, 148, 255))
        draw.text((dcx + dr + 10 * ss, py0 + pad_y - 2 * ss), pill_txt, font=pill_font, fill=(195, 240, 208, 255))

        # Compact routing strip
        card_w = int(W * 0.84)
        card_h = int(H * 0.11)
        cx0 = (W - card_w) // 2
        cy0 = int(H * 0.76)
        draw.rounded_rectangle((cx0, cy0, cx0 + card_w, cy0 + card_h), radius=18 * ss,
                               fill=(14, 14, 18, 255), outline=(44, 44, 54, 255), width=ss)
        route_txt = "ramen near me  →  Maps    ·    why is the sky blue  →  AI"
        rw, rh = text_size(draw, route_txt, mono_font)
        draw.text(((W - rw) // 2, cy0 + (card_h - rh) // 2 - 2 * ss), route_txt, font=mono_font, fill=(224, 224, 232, 255))

        foot = "divid3.com"
        fw, _ = text_size(draw, foot, pill_font)
        draw.text(((W - fw) // 2, int(H * 0.915)), foot, font=pill_font, fill=(130, 130, 142, 255))
    else:
        # Wide 1200x630 / 1200x628 layout: left brand identity, right live routing preview card.
        pad_l = int(W * 0.068)
        badge_sz = int(H * 0.21)
        badge = icon(badge_sz, bg=BLACK, fg=WHITE, radius_ratio=0.22, slash_scale=0.96)
        by = int(H * 0.145)
        img.alpha_composite(badge, (pad_l, by))

        title_font = find_font(int(H * 0.155), "bold")
        sub_font = find_font(int(H * 0.048))
        pill_font = find_font(int(H * 0.027), "bold")
        foot_font = find_font(int(H * 0.030), "bold")

        draw.text((pad_l + badge_sz + 24 * ss, by + int(badge_sz * 0.08)), "divid3", font=title_font, fill=WHITE)

        # On-device status pill
        pill_txt = "ON-DEVICE  ·  ZERO TRACKING"
        pw, ph = text_size(draw, pill_txt, pill_font)
        dot_r = 5 * ss
        p_pad_x, p_pad_y = 16 * ss, 9 * ss
        p_w = pw + dot_r * 2 + 12 * ss + p_pad_x * 2
        p_h = ph + p_pad_y * 2
        px0, py0 = pad_l, int(H * 0.435)
        draw.rounded_rectangle((px0, py0, px0 + p_w, py0 + p_h), radius=p_h // 2,
                               fill=(16, 22, 18, 255), outline=(66, 152, 98, 160), width=ss)
        dcx, dcy = px0 + p_pad_x + dot_r, py0 + p_h // 2
        draw.ellipse((dcx - dot_r, dcy - dot_r, dcx + dot_r, dcy + dot_r), fill=(118, 224, 148, 255))
        draw.text((dcx + dot_r + 10 * ss, py0 + p_pad_y - 2 * ss), pill_txt, font=pill_font, fill=(196, 240, 210, 255))

        # Subtitle
        draw.text((pad_l, int(H * 0.545)), "Private search routing,", font=sub_font, fill=(235, 235, 242, 255))
        draw.text((pad_l, int(H * 0.625)), "right in your browser.", font=sub_font, fill=(166, 166, 178, 255))

        # Footer domain
        draw.line((pad_l, int(H * 0.785), int(W * 0.44), int(H * 0.785)), fill=(44, 44, 54, 255), width=ss)
        draw.text((pad_l, int(H * 0.825)), "divid3.com", font=foot_font, fill=(215, 215, 225, 255))
        draw.text((pad_l + 148 * ss, int(H * 0.829)), "·  embeds locally, routes privately", font=pill_font, fill=(125, 125, 138, 255))

        # Right side: sleek dark UI routing preview card
        cx0 = int(W * 0.495)
        cy0 = int(H * 0.13)
        cx1 = int(W * 0.935)
        cy1 = int(H * 0.87)
        draw.rounded_rectangle((cx0, cy0, cx1, cy1), radius=24 * ss,
                               fill=(13, 13, 17, 255), outline=(46, 46, 56, 255), width=int(1.5 * ss))

        # Card header: simulated search input
        in_x0, in_x1 = cx0 + 34 * ss, cx1 - 34 * ss
        in_y = cy0 + 42 * ss
        q_font = find_font(int(H * 0.052))
        row_q_font = find_font(int(H * 0.036))
        row_d_font = find_font(int(H * 0.028), "bold")
        lbl_font = find_font(int(H * 0.024), "bold")

        draw.text((in_x0, in_y), "ramen near me", font=q_font, fill=WHITE)
        # Blinking caret
        qw, _ = text_size(draw, "ramen near me", q_font)
        draw.rectangle((in_x0 + qw + 4 * ss, in_y + 4 * ss, in_x0 + qw + 7 * ss, in_y + 34 * ss), fill=(118, 224, 148, 255))
        # Hairline rule under search input
        rule_y = in_y + 54 * ss
        draw.line((in_x0, rule_y, in_x1, rule_y), fill=(72, 72, 84, 255), width=int(1.5 * ss))

        draw.text((in_x0, rule_y + 20 * ss), "LIVE ON-DEVICE ROUTING", font=lbl_font, fill=(120, 120, 134, 255))

        rows = [
            ("ramen near me", "Maps", 0.94, True),
            ("why is the sky blue", "AI Answers", 0.91, False),
            ("used thinkpad x230", "Shopping", 0.88, False),
        ]
        ry = rule_y + 56 * ss
        row_h = 74 * ss
        row_gap = 16 * ss
        for query, dest, score, active in rows:
            bg_c = (24, 26, 32, 255) if active else (17, 17, 22, 255)
            out_c = (90, 96, 112, 255) if active else (34, 34, 44, 255)
            draw.rounded_rectangle((in_x0, ry, in_x1, ry + row_h), radius=14 * ss,
                                   fill=bg_c, outline=out_c, width=ss)
            draw.text((in_x0 + 18 * ss, ry + 14 * ss), query, font=row_q_font,
                      fill=WHITE if active else (196, 196, 208, 255))

            # Score bar underneath query
            bar_x0 = in_x0 + 18 * ss
            bar_y = ry + 51 * ss
            bar_w = int((in_x1 - in_x0) * 0.48)
            draw.rounded_rectangle((bar_x0, bar_y, bar_x0 + bar_w, bar_y + 6 * ss), radius=3 * ss,
                                   fill=(36, 36, 46, 255))
            draw.rounded_rectangle((bar_x0, bar_y, bar_x0 + int(bar_w * score), bar_y + 6 * ss), radius=3 * ss,
                                   fill=(118, 224, 148, 255) if active else (142, 142, 158, 255))

            # Destination pill on right
            dw, dh = text_size(draw, dest, row_d_font)
            dp_x, dp_y = 14 * ss, 8 * ss
            pill_w = dw + dp_x * 2
            pill_h = dh + dp_y * 2
            dpx0 = in_x1 - 18 * ss - pill_w
            dpy0 = ry + (row_h - pill_h) // 2
            draw.rounded_rectangle((dpx0, dpy0, dpx0 + pill_w, dpy0 + pill_h), radius=pill_h // 2,
                                   fill=WHITE if active else (30, 30, 38, 255),
                                   outline=None if active else (62, 62, 74, 255), width=ss)
            draw.text((dpx0 + dp_x, dpy0 + dp_y - 2 * ss), dest, font=row_d_font,
                      fill=BLACK if active else (225, 225, 235, 255))
            ry += row_h + row_gap

    out_img = img.resize((width, height), Image.Resampling.LANCZOS)
    out_img.convert("RGB").save(ROOT / out, optimize=True, quality=95)


def generate() -> None:
    save_svg_assets()

    for size in [16, 32, 48, 96, 144, 180, 192, 256, 384, 512, 1024]:
        icon(size).save(ROOT / f"favicon-{size}x{size}.png") if size in [16, 32, 48, 96, 144] else None
        icon(size).save(ROOT / f"icon-{size}.png")

    # Apple touch icons and variants. iOS clips icons to a squircle itself, so full-bleed opaque backgrounds avoid black corner fringes.
    for size in [120, 152, 167, 180, 192, 512, 1024]:
        maskable_icon(size, bg=BLACK, fg=WHITE).convert("RGB").save(ROOT / f"apple-touch-icon-{size}x{size}.png")
    maskable_icon(180, bg=BLACK, fg=WHITE).convert("RGB").save(ROOT / "apple-touch-icon.png")
    maskable_icon(180, bg=WHITE, fg=BLACK).convert("RGB").save(ROOT / "apple-touch-icon-light.png")
    maskable_icon(180, bg=BLACK, fg=WHITE).convert("RGB").save(ROOT / "apple-touch-icon-dark.png")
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

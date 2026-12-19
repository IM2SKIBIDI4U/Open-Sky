"""Build the three CrazyGames cover images for Open Sky.

Rules (docs.crazygames.com/requirements/game-covers):
- sizes 1920x1080, 800x1200, 800x800
- text: only the game title, no borders, no logos
- keep the top-left label zone free of important detail
"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

HERE = Path(__file__).resolve().parent
FONT_TITLE = HERE / "fonts" / "Anton-Regular.ttf"
FONT_LOGO = HERE / "fonts" / "RussoOne-Regular.ttf"

ORANGE = (255, 122, 26)
CREAM = (255, 250, 240)
DARK = (10, 20, 34)
TAG = "COMBAT PATROL"


def fit(path: Path, w: int, h: int) -> Image.Image:
    """Cover-crop the art to w x h."""
    im = Image.open(path).convert("RGB")
    sw, sh = im.size
    scale = max(w / sw, h / sh)
    nw, nh = round(sw * scale), round(sh * scale)
    im = im.resize((nw, nh), Image.LANCZOS)
    left = (nw - w) // 2
    top = 0 if nh == h else int((nh - h) * 0.35)
    return im.crop((left, top, left + w, top + h))


def measure(text, font_path, size, tracking=0):
    d = ImageDraw.Draw(Image.new("RGB", (8, 8)))
    font = ImageFont.truetype(str(font_path), size)
    return int(sum(d.textlength(ch, font=font) + tracking for ch in text) - tracking)


def draw_tracked(draw, x, y, text, font_path, size, fill, tracking=0):
    font = ImageFont.truetype(str(font_path), size)
    for ch in text:
        draw.text((x, y), ch, font=font, fill=fill)
        x += draw.textlength(ch, font=font) + tracking
    return x - tracking


def build_logo(k: float):
    """Lay the logo out on a transparent 2-pixel-per-unit canvas.

    k = px height of the orange OS badge. Returns (art, silhouette, badge_box)
    where badge_box is (x0, y0, x1, y1) in canvas pixels. Draw big (k = 100)
    and downscale, so small covers keep crisp edges.
    """
    K = max(100.0, k)
    s = K / 100.0
    cap = 100 * s                      # cap height of the title letters
    fs = int(cap / 0.73)               # Anton font size
    track = int(fs * 0.012)
    lead = int(10 * s)                 # gap between OPEN and SKY
    sub_fs = int(100 * s * 0.19)
    gap = int(16 * s)
    badge = 100 * s
    dx = int(24 * s)
    w1 = measure("OPEN", FONT_TITLE, fs, track)
    w2 = measure("SKY", FONT_TITLE, fs, track)
    word_w = max(w1, w2)
    tag_w = measure(TAG, FONT_LOGO, sub_fs)
    ttrack = (word_w + fs * 0.062 - tag_w) / (len(TAG) - 1)  # tag spans the full wordmark width
    asc_off = int(fs * 0.045)          # Anton sits low in its box
    ant_drop = int(fs * 0.30)          # Anton's extra descender room below SKY
    sub_y = int(cap * 2 + lead + gap + fs * 0.115)  # tag baseline clear of the SKY descender
    h = int(sub_y + sub_fs * 1.2 + ant_drop)
    w = int(badge + dx + word_w + fs * 0.062)
    pad = int(max(24, 14 * s))
    cw, ch = w + pad * 2, h + pad * 2

    def draw(colors):
        layer = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
        d = ImageDraw.Draw(layer)
        bx, by, b = pad, pad, badge
        m = b * 0.22
        pts = [(bx + m, by), (bx + b - m, by), (bx + b, by + m), (bx + b, by + b - m),
               (bx + b - m, by + b), (bx + m, by + b), (bx, by + b - m), (bx, by + m)]
        d.polygon(pts, fill=colors["badge"])
        os_fs = int(b * 0.50)
        osw = measure("OS", FONT_TITLE, os_fs, 0)
        d.text((bx + (b - osw) / 2, by + b / 2 - os_fs * 0.60), "OS",
               font=ImageFont.truetype(str(FONT_TITLE), os_fs), fill=colors["badge_text"])
        tx = bx + b + dx
        draw_tracked(d, tx, by - asc_off, "OPEN", FONT_TITLE, fs, colors["l1"], track)
        draw_tracked(d, tx, by + cap + lead - asc_off, "SKY", FONT_TITLE, fs, colors["l2"], track)
        draw_tracked(d, tx, by + sub_y, TAG, FONT_LOGO, sub_fs, colors["tag"], ttrack)
        return layer

    art = draw({"badge": ORANGE + (255,), "badge_text": DARK + (255,), "l1": CREAM + (255,),
                "l2": ORANGE + (255,), "tag": CREAM + (255,)})
    sil = draw({"badge": (0, 0, 0, 255), "badge_text": (0, 0, 0, 0), "l1": (0, 0, 0, 255),
                "l2": (0, 0, 0, 255), "tag": (0, 0, 0, 255)})
    f = k / K
    if f < 1:
        size = (max(1, round(cw * f)), max(1, round(ch * f)))
        art = art.resize(size, Image.LANCZOS)
        sil = sil.resize(size, Image.LANCZOS)
        pad = pad * f
    return art, sil, (pad, pad, pad + badge * f, pad + badge * f)


def place_logo(base: Image.Image, x: float, y: float, k: float) -> Image.Image:
    """Put the logo so that its badge box top-left is exactly at (x, y)."""
    art, sil, box = build_logo(k)
    pad = box[0]
    ox, oy = int(round(x - pad)), int(round(y - pad))
    off_dy = int(max(2, k * 0.07))
    blur = max(3, k * 0.045)
    # shadow: the silhouette alpha, toned down, blurred, pushed down a little
    alpha = sil.split()[3].point(lambda v: int(v * 0.70)).filter(ImageFilter.GaussianBlur(blur))
    shadow = Image.new("RGBA", art.size, (0, 0, 0, 0))
    shadow.putalpha(alpha)
    base = base.convert("RGBA")
    bg = Image.new("RGBA", base.size, (0, 0, 0, 0))
    bg.paste(shadow, (ox, oy + off_dy))
    base = Image.alpha_composite(base, bg)
    fg = Image.new("RGBA", base.size, (0, 0, 0, 0))
    fg.paste(art, (ox, oy))
    return Image.alpha_composite(base, fg).convert("RGB")


def soft_fill(im, mask, color, alpha):
    layer = Image.new("RGBA", im.size, color + (0,))
    layer.putalpha(mask.point(lambda v: int(v * alpha)))
    return Image.alpha_composite(im.convert("RGBA"), layer)


def bottom_shade(im, start_frac, alpha):
    w, h = im.size
    mask = Image.new("L", (w, h), 0)
    m = ImageDraw.Draw(mask)
    top = int(h * start_frac)
    for y in range(top, h):
        m.line([(0, y), (w, y)], fill=int(255 * (((y - top) / (h - top)) ** 1.5)))
    return soft_fill(im, mask, (6, 14, 26), alpha)


def left_shade(im, end_frac, alpha):
    w, h = im.size
    mask = Image.new("L", (w, h), 0)
    m = ImageDraw.Draw(mask)
    end = int(w * end_frac)
    for x in range(0, end):
        m.line([(x, 0), (x, h)], fill=int(255 * ((1 - x / end) ** 1.4)))
    return soft_fill(im, mask, (6, 14, 26), alpha)


def top_shade(im, end_frac, alpha):
    w, h = im.size
    mask = Image.new("L", (w, h), 0)
    m = ImageDraw.Draw(mask)
    end = int(h * end_frac)
    for y in range(0, end):
        m.line([(0, y), (w, y)], fill=int(255 * ((1 - y / end) ** 1.3)))
    return soft_fill(im, mask, (6, 14, 26), alpha)


def make_landscape():
    """Logo bottom-left; the label zone (top-left) stays clear sky and clouds."""
    w, h = 1920, 1080
    im = fit(HERE / "raw" / "land.jpg", w, h)
    im = bottom_shade(im, 0.50, 0.88)
    im = left_shade(im, 0.42, 0.68)
    return place_logo(im, 84, 700, 118)


def make_portrait():
    """Logo centred at the top; the badge sits right of the 10% label zone corner."""
    w, h = 800, 1200
    im = fit(HERE / "raw" / "port.jpg", w, h)
    im = top_shade(im, 0.40, 0.48)
    return place_logo(im, 100, 46, 106)


def make_square():
    """Logo centred at the top; the badge clears the 10% label zone corner."""
    w, h = 800, 800
    im = fit(HERE / "raw" / "sq.jpg", w, h)
    im = top_shade(im, 0.42, 0.60)
    return place_logo(im, 100, 36, 100)


if __name__ == "__main__":
    import gc, sys
    jobs = {"landscape": make_landscape, "portrait": make_portrait, "square": make_square}
    names = sys.argv[1:] or list(jobs)
    for name in names:
        im = jobs[name]()
        im.save(HERE / f"opensky-cover-{name}-{im.width}x{im.height}.jpg", quality=92, subsampling=0)
        print(name, im.size)
        # preview with the CrazyGames label zone marked (magenta box = top-left 10%)
        p = im.copy()
        d = ImageDraw.Draw(p)
        d.rectangle([0, 0, int(p.width * 0.1), int(p.height * 0.1)], outline=(255, 0, 255), width=4)
        p.thumbnail((900, 900))
        p.save(HERE / f"preview-{name}.jpg", quality=80)
        del im, p
        gc.collect()

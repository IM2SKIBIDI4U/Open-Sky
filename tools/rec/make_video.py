"""Build one CrazyGames preview video from the cover, a menu still and the
captured game frames.

  python3 tools/rec/make_video.py landscape
  python3 tools/rec/make_video.py portrait

Rules kept: first frame is the static cover, no black screens, no sound,
15-20 s, 50 MB max, 1920x1080 (16:9) and 1080x1620 (2:3).
"""
import glob
import os
import subprocess
import sys

from PIL import Image
import imageio_ffmpeg

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
VID = os.path.join(ROOT, "cover", "video")
FPS = 30

MODES = {
    "landscape": {
        "size": (1920, 1080),
        "cover": os.path.join(ROOT, "cover", "opensky-cover-landscape-1920x1080.jpg"),
        "menu": os.path.join(VID, "menu-landscape.jpg"),
        "raw": os.path.join(VID, "raw-landscape"),
        "out": os.path.join(ROOT, "cover", "opensky-preview-landscape-1920x1080.mp4"),
        "skip": 1,          # first raw frames to drop (still menu / transition)
        "flight": 360,      # raw frames to use (12.0 s at 30 fps)
    },
    "portrait": {
        "size": (1080, 1620),
        "cover": os.path.join(ROOT, "cover", "opensky-cover-portrait-800x1200.jpg"),
        "menu": os.path.join(VID, "menu-portrait.jpg"),
        "raw": os.path.join(VID, "raw-portrait"),
        "out": os.path.join(ROOT, "cover", "opensky-preview-portrait-1080x1620.mp4"),
        "skip": 1,
        "flight": 360,
    },
}

COVER_S = 2.0        # static cover hold with a slow push-in
MENU_S = 1.6         # menu still with a slow push-in
XFADE = 0.35         # crossfade between parts
END_FADE = 0.45      # crossfade from the last game frame back to the cover


def zoom(im, target, k):
    """Scale im to cover target size, zoomed by k, centre crop."""
    w, h = target
    sw, sh = im.size
    s = max(w / sw, h / sh) * k
    cw, ch = w / s, h / s
    x = (sw - cw) / 2
    y = (sh - ch) / 2
    return im.resize((w, h), Image.LANCZOS, box=(x, y, x + cw, y + ch)).convert("RGB")


def fit(im, target):
    w, h = target
    sw, sh = im.size
    s = max(w / sw, h / sh)
    cw, ch = w / s, h / s
    x = (sw - cw) / 2
    y = (sh - ch) / 2
    return im.resize((w, h), Image.LANCZOS, box=(x, y, x + cw, y + ch)).convert("RGB")


def build(name):
    cfg = MODES[name]
    W, H = cfg["size"]
    cover_src = Image.open(cfg["cover"]).convert("RGB")
    menu_src = Image.open(cfg["menu"]).convert("RGB")
    cover = fit(cover_src, (W, H))
    raw = sorted(glob.glob(os.path.join(cfg["raw"], "f*.jpg")))
    raw = raw[cfg["skip"]:]
    raw = raw[:cfg["flight"]]
    if not raw:
        raise SystemExit("no raw frames in " + cfg["raw"])
    print(name, "raw frames:", len(raw), "size", cover.size, flush=True)

    def cover_frame(i, n):
        k = 1.0 + 0.045 * (i / max(1, n - 1))
        return cover if k <= 1.0 else zoom(cover_src, (W, H), k)

    def menu_frame(i, n):
        k = 1.0 + 0.035 * (i / max(1, n - 1))
        return zoom(menu_src, (W, H), k)

    n_cover = round(COVER_S * FPS)
    n_menu = round(MENU_S * FPS)
    n_x = round(XFADE * FPS)
    n_end = round(END_FADE * FPS)
    n_fly = len(raw)
    total = n_cover + n_x + n_menu + n_x + n_fly + n_end
    print(name, f"total {total} frames = {total / FPS:.2f} s", flush=True)

    ffm = imageio_ffmpeg.get_ffmpeg_exe()
    cmd = [
        ffm, "-y", "-hide_banner", "-loglevel", "error",
        "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
        "-c:v", "libx264", "-preset", "slow", "-crf", "19", "-pix_fmt", "yuv420p",
        "-profile:v", "high", "-level", "4.1", "-movflags", "+faststart", "-an", cfg["out"],
    ]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    last_fly = None

    def emit(img):
        proc.stdin.write(img.tobytes())

    # 1. cover (first frame is exactly the static cover)
    for i in range(n_cover):
        emit(cover_frame(i, n_cover))
    # 2. crossfade cover -> menu
    for i in range(n_x):
        a = (i + 1) / (n_x + 1)
        emit(Image.blend(cover_frame(n_cover - 1, n_cover), menu_frame(0, n_menu), a))
    # 3. menu
    for i in range(n_menu):
        emit(menu_frame(i, n_menu))
    # 4. crossfade menu -> first game frames
    for i in range(n_x):
        a = (i + 1) / (n_x + 1)
        first = Image.open(raw[0]).convert("RGB").resize((W, H), Image.LANCZOS)
        emit(Image.blend(menu_frame(n_menu - 1, n_menu), first, a))
    # 5. game frames
    for idx, path in enumerate(raw):
        img = Image.open(path).convert("RGB").resize((W, H), Image.LANCZOS)
        last_fly = img
        emit(img)
        if idx % 60 == 0:
            print(name, "frame", idx, flush=True)
    # 6. crossfade last game frame -> cover
    for i in range(n_end):
        a = (i + 1) / n_end
        emit(Image.blend(last_fly, cover, a))

    proc.stdin.close()
    rc = proc.wait()
    print(name, "ffmpeg exit", rc, "size", os.path.getsize(cfg["out"]) if os.path.exists(cfg["out"]) else None, flush=True)
    probe = subprocess.run([ffm, "-hide_banner", "-i", cfg["out"]], capture_output=True, text=True).stderr
    for line in probe.splitlines():
        if "Duration" in line or "Stream" in line:
            print("  ", line.strip(), flush=True)


if __name__ == "__main__":
    build(sys.argv[1])

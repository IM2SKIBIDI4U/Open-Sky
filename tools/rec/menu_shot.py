"""Take one still of the arena home menu for the preview videos.

  python3 tools/rec/menu_shot.py landscape   -> cover/video/menu-landscape.jpg (1500x844)
  python3 tools/rec/menu_shot.py portrait    -> cover/video/menu-portrait.jpg  (1080x1620)
"""
import os
import sys
import time

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
FAKE = open(os.path.join(ROOT, "tools/rec/fake_sdk.js")).read()
OUT = os.path.join(ROOT, "cover", "video")

MODES = {
    "landscape": (1500, 844, 1, False),
    "portrait": (540, 810, 2, True),
}


def run(name):
    vw, vh, dsf, touch = MODES[name]
    with sync_playwright() as p:
        b = p.chromium.launch(channel="chromium", args=[
            "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
            "--ignore-gpu-blocklist", "--autoplay-policy=no-user-gesture-required",
        ])
        ctx = b.new_context(viewport={"width": vw, "height": vh}, device_scale_factor=dsf, has_touch=touch)
        ctx.add_init_script(
            "try{localStorage.setItem('tr-graphics-quality','low');"
            "localStorage.setItem('tr-adaptive-resolution','0');}catch(e){}"
        )
        page = ctx.new_page()
        page.route("**/sdk.crazygames.com/**",
                   lambda r: r.fulfill(status=200, content_type="application/javascript", body=FAKE))
        page.goto("http://127.0.0.1:3003/index.html?useLocalSdk=true&cb=rec&env=local", wait_until="domcontentloaded")
        page.wait_for_selector("text=FREE FLIGHT", timeout=120000)
        page.wait_for_timeout(1500)
        os.makedirs(OUT, exist_ok=True)
        dest = os.path.join(OUT, f"menu-{name}.jpg")
        page.screenshot(path=dest, type="jpeg", quality=95)
        print(name, "saved", dest, flush=True)
        b.close()


if __name__ == "__main__":
    run(sys.argv[1])

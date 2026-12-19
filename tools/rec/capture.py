"""Capture raw game frames for the CrazyGames preview videos.

Uses the Chromium DevTools screencast: every frame the game draws is saved as
one JPEG. The game caps its frame step at 0.04 s, so one drawn frame is 0.04 s
of game time. Shown at 30 fps, one frame stays 0.033 s, so the video plays at
near real speed and stays smooth when headless rendering is slow.

  python3 tools/rec/capture.py landscape out.json
  python3 tools/rec/capture.py portrait  out.json

out.json: {"frames": 360, "timeout": 240, "query": "...", "actions": [[frame, kind, ...]]}
kinds: down KEY, up KEY, press KEY, eval JS, click TEXT, wait MS
"""
import base64
import json
import os
import shutil
import sys
import time

from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:3003/index.html"
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
FAKE = open(os.path.join(ROOT, "tools/rec/fake_sdk.js")).read()
OUT = os.path.join(ROOT, "cover", "video")

MODES = {
    # name: (viewport w, h, device scale factor, touch)
    "landscape": (1500, 844, 1, False),
    "portrait": (540, 810, 2, True),
}


def run(name, plan_path):
    cfg = json.load(open(plan_path))
    vw, vh, dsf, touch = MODES[name]
    outdir = os.path.join("/tmp", "cap-" + name)
    shutil.rmtree(outdir, ignore_errors=True)
    os.makedirs(outdir, exist_ok=True)
    actions = {}
    for a in cfg.get("actions", []):
        actions.setdefault(int(a[0]), []).append(a[1:])
    want = int(cfg.get("frames", 360))
    timeout = float(cfg.get("timeout", 240))
    url = BASE + "?useLocalSdk=true&cb=rec&env=local&" + cfg.get("query", "")
    frames = 0
    t0 = time.time()
    last = [0.0]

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
        page.goto(url, wait_until="domcontentloaded")
        page.wait_for_selector("text=FREE FLIGHT", timeout=120000)
        try:
            page.evaluate("window.__arenaUI && window.__arenaUI.reportRoom()")
        except Exception:
            pass
        page.wait_for_timeout(900)
        entry = cfg.get("entry", "freeflight")
        if entry == "hangar":
            page.get_by_text("HANGAR", exact=True).first.click()
        elif entry == "missions":
            page.get_by_text("MISSIONS", exact=True).first.click()
        elif entry == "menu":
            pass
        elif entry == "arena":
            # Wait for the city world, then start an air spawn match directly.
            page.evaluate("(()=>{const u=document.getElementById('arena-ui'); if(u) u.style.display='none';})()")
            started = False
            nxt = 0
            while time.time() - t0 < float(cfg.get("ready_timeout", 240)):
                try:
                    if page.evaluate("(()=>{try{return window.__openSky && window.__openSky.startArena({mode:'1v1',spawnIndex:0})===true}catch(e){return false}})()"):
                        started = True
                        break
                except Exception:
                    pass
                if time.time() - t0 > nxt:
                    nxt = time.time() - t0 + 10
                    try:
                        print(f"[{name}] waiting for city {time.time() - t0:.0f}s", page.evaluate("window.__cityFrames||0"), file=sys.stderr, flush=True)
                    except Exception:
                        pass
                page.wait_for_timeout(800)
            print(f"[{name}] arena started={started} at {time.time() - t0:.1f}s", file=sys.stderr, flush=True)
        else:
            page.get_by_text("FREE FLIGHT", exact=True).first.click()
        print(f"[{name}] entry {entry} at {time.time() - t0:.1f}s", file=sys.stderr, flush=True)

        if cfg.get("capture") == "shots":
            # One screenshot per drawn frame, at full device resolution.
            last_draw = [-1]
            while frames < want and time.time() - t0 < timeout + 60:
                try:
                    drawn = page.evaluate("window.__cityFrames || 0")
                except Exception:
                    drawn = last_draw[0]
                if drawn == last_draw[0]:
                    page.wait_for_timeout(15)
                    continue
                last_draw[0] = drawn
                frames += 1
                page.screenshot(path=os.path.join(outdir, f"f{frames:05d}.jpg"), type="jpeg", quality=95)
                if frames % 10 == 1:
                    print(f"[{name}] shot {frames} at {time.time() - t0:.1f}s", file=sys.stderr, flush=True)
                for act in actions.get(frames, []):
                    kind = act[0]
                    try:
                        if kind == "down":
                            page.keyboard.down(act[1])
                        elif kind == "up":
                            page.keyboard.up(act[1])
                        elif kind == "press":
                            page.keyboard.down(act[1])
                            page.wait_for_timeout(120)
                            page.keyboard.up(act[1])
                        elif kind == "eval":
                            print(f"[{name}] eval {frames}:", page.evaluate(act[1]), file=sys.stderr, flush=True)
                        elif kind == "click":
                            page.get_by_text(act[1], exact=True).first.click(timeout=500)
                    except Exception as e:
                        print(f"[{name}] action {act} failed: {e}", file=sys.stderr, flush=True)
            try:
                print(f"[{name}] info:", page.evaluate("({screen: document.body.dataset.cgScreen, frames: window.__cityFrames})"), file=sys.stderr, flush=True)
            except Exception:
                pass
            b.close()
            dest = os.path.join(OUT, "raw-" + name)
            shutil.rmtree(dest, ignore_errors=True)
            os.makedirs(OUT, exist_ok=True)
            shutil.move(outdir, dest)
            print(f"[{name}] DONE {frames} frames in {time.time() - t0:.1f}s -> {dest}", file=sys.stderr, flush=True)
            return

        cdp = ctx.new_cdp_session(page)
        state = {"paused": False}

        def on_frame(ev):
            nonlocal frames
            try:
                cdp.send("Page.screencastFrameAck", {"sessionId": ev["sessionId"]})
            except Exception:
                pass
            if state["paused"]:
                return
            frames += 1
            with open(os.path.join(outdir, f"f{frames:05d}.jpg"), "wb") as f:
                f.write(base64.b64decode(ev["data"]))
            now = time.time()
            if frames % 10 == 1:
                print(f"[{name}] frame {frames} at {now - t0:.1f}s", file=sys.stderr, flush=True)
            last[0] = now
            for act in actions.get(frames, []):
                kind = act[0]
                try:
                    if kind == "down":
                        page.keyboard.down(act[1])
                    elif kind == "up":
                        page.keyboard.up(act[1])
                    elif kind == "press":
                        page.keyboard.down(act[1])
                        page.wait_for_timeout(120)
                        page.keyboard.up(act[1])
                    elif kind == "eval":
                        print(f"[{name}] eval {frames}:", page.evaluate(act[1]), file=sys.stderr, flush=True)
                    elif kind == "click":
                        page.get_by_text(act[1], exact=True).first.click(timeout=500)
                    elif kind == "move":
                        page.mouse.move(act[1], act[2])
                    elif kind == "wait":
                        page.wait_for_timeout(act[1])
                except Exception as e:
                    print(f"[{name}] action {act} failed: {e}", file=sys.stderr, flush=True)
            if frames >= want or now - t0 > timeout + 60:
                state["paused"] = True

        cdp.on("Page.screencastFrame", on_frame)
        cdp.send("Page.startScreencast", {
            "format": "jpeg", "quality": 92, "maxWidth": int(cfg.get("maxw", 1920)),
            "maxHeight": int(cfg.get("maxh", 1080)), "everyNthFrame": 1,
        })
        start = time.time()
        while frames < want and time.time() - start < timeout:
            page.wait_for_timeout(250)
        try:
            cdp.send("Page.stopScreencast")
        except Exception:
            pass
        try:
            print(f"[{name}] info:", page.evaluate(
                "({screen: document.body.dataset.cgScreen, room: document.body.dataset.cgRoom,"
                " vis: document.visibilityState, frames: window.__cityFrames})"), file=sys.stderr, flush=True)
        except Exception as e:
            print("[{0}] info failed {1}".format(name, e), file=sys.stderr)
        b.close()

    dest = os.path.join(OUT, "raw-" + name)
    shutil.rmtree(dest, ignore_errors=True)
    os.makedirs(OUT, exist_ok=True)
    shutil.move(outdir, dest)
    dt = time.time() - t0
    print(f"[{name}] DONE {frames} frames in {dt:.1f}s -> {dest}", file=sys.stderr, flush=True)


if __name__ == "__main__":
    run(sys.argv[1], sys.argv[2])

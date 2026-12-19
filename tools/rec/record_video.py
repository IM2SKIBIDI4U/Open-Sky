"""Record the CrazyGames preview videos (landscape 1920x1080, portrait 1080x1620)
from the real game in headless Chromium with a fake CrazyGames SDK.

Run one video per process:  python3 tools/rec/record_video.py portrait_lo plan.json
"""
import json, os, shutil, subprocess, sys, tempfile, time
from urllib.parse import quote
from PIL import Image
import imageio_ffmpeg
from playwright.sync_api import sync_playwright

BASE = "http://localhost:3003/index.html"
FAKE = open("tools/rec/fake_sdk.js").read()
OUT = os.path.join("cover", "video")
RAW_FPS = 8


def load_plan(path):
    plan = json.load(open(path))
    msg = json.dumps(plan.get("msgs", []))
    q = plan["query"]
    plan["url"] = BASE + "?useLocalSdk=true&cb=rec" + plan.get("cb", "") + "&" + q + "&msg=" + quote(msg)
    return plan


def run(name, out_w, out_h, css_w, css_h, scale, plan):
    tmp = tempfile.mkdtemp(prefix="rec-")
    frames = []
    t0 = time.time()
    t1 = t0
    with sync_playwright() as p:
        flags = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"]
        if plan.get("headless", True) is False:
            flags = ["--headless=new"] + flags
        b = p.chromium.launch(channel="chromium", args=flags)
        ctx = b.new_context(viewport={"width": css_w, "height": css_h}, device_scale_factor=scale)
        page = ctx.new_page()
        errs = []

        def stub(route):
            route.fulfill(status=200, content_type="application/javascript", body=FAKE)

        page.route("**/sdk.crazygames.com/**", stub)
        page.on("pageerror", lambda e: errs.append(str(e)))
        page.on("console", lambda m: print("   console:", m.text[:200], file=sys.stderr) if m.type in ("error", "warning") else None)

        def shot(tag):
            path = os.path.join(tmp, f"f{len(frames):05d}.jpg")
            page.screenshot(path=path, type="jpeg", quality=97)
            frames.append((tag, path, date_ms()))
            if len(frames) % 5 == 1:
                print("   fps", round(len(frames) / max(0.01, time.time() - t1), 1), "frames", len(frames), file=sys.stderr)

        def date_ms():
            return int((time.time() - t0) * 1000)

        def wait_fn(js, seconds=40):
            end = time.time() + seconds
            while time.time() < end:
                try:
                    if page.evaluate(js):
                        return True
                except Exception:
                    pass
                time.sleep(0.15)
            return False

        t1 = time.time()
        page.goto(plan["url"], wait_until="domcontentloaded")
        print("   gl:", page.evaluate("(() => { const c = document.createElement('canvas'); let gl = null; try { gl = c.getContext('webgl2') || c.getContext('webgl'); } catch (e) {} if (!gl) return 'none'; const d = gl.getExtension('WEBGL_debug_renderer_info'); return d ? gl.getParameter(d.UNMASKED_RENDERER_WEBGL) : 'gl'; })()"), file=sys.stderr)
        for step in plan["steps"]:
            kind = step[0]
            if kind == "wait_fn":
                ok = wait_fn(step[1], step[2] if len(step) > 2 else 40)
                print("   wait_fn", step[1][:60], "->", ok, f"{time.time() - t0:.1f}s", file=sys.stderr)
            elif kind == "hold":
                end = time.time() + step[1] / 1000
                while time.time() < end:
                    shot("hold")
                    time.sleep(max(0, 1 / RAW_FPS - 0.02))
            elif kind == "until":
                # hold frames until the condition is true, or the time runs out
                end = time.time() + (step[2] if len(step) > 2 else 20)
                ok = False
                while time.time() < end:
                    shot("until")
                    try:
                        if page.evaluate(step[1]):
                            ok = True
                            break
                    except Exception:
                        pass
                    time.sleep(max(0, 1 / RAW_FPS - 0.02))
                print("   until", step[1][:60], "->", ok, f"{time.time() - t0:.1f}s", file=sys.stderr)
            elif kind == "click":
                page.locator(step[1]).first.click(timeout=8000)
                page.wait_for_timeout(step[2] if len(step) > 2 else 600)
            elif kind == "click_text":
                page.get_by_text(step[1], exact=True).first.click(timeout=8000)
                page.wait_for_timeout(step[2] if len(step) > 2 else 600)
            elif kind == "press":
                page.keyboard.press(step[1])
                page.wait_for_timeout(step[2] if len(step) > 2 else 500)
            elif kind == "wait":
                page.wait_for_timeout(step[1])
            elif kind == "eval":
                print("   eval:", page.evaluate(step[1]), file=sys.stderr)
            elif kind == "shot":
                page.screenshot(path=os.path.join("/tmp", f"{name}_{step[1]}.jpg"), type="jpeg", quality=90)
            elif kind == "move":
                page.mouse.move(step[1], step[2])
            elif kind == "click_while":
                end = time.time() + (step[3] if len(step) > 3 else 30)
                while time.time() < end:
                    try:
                        if page.evaluate(step[2]):
                            break
                    except Exception:
                        pass
                    try:
                        page.locator(step[1]).first.click(timeout=1500)
                    except Exception:
                        pass
                    time.sleep(0.25)
        try:
            print("   info:", page.evaluate("({screen: document.body.dataset.cgScreen, room: document.body.dataset.cgRoom, vis: document.visibilityState})"), file=sys.stderr)
            logs = page.evaluate("window.__cgLogs")
            print("   logs:", [(l["type"], l["data"]) for l in logs][:30], file=sys.stderr)
        except Exception as e:
            print("   info failed", e, file=sys.stderr)
        print("   errors:", errs[:5], file=sys.stderr)
        b.close()
    print(f"   captured {len(frames)} frames in {time.time() - t0:.1f}s", file=sys.stderr)
    if frames:
        encode(name, out_w, out_h, frames)
    shutil.rmtree(tmp, ignore_errors=True)


def encode(name, w, h, frames):
    os.makedirs(OUT, exist_ok=True)
    # Every frame is shown for the time the game was in that state, so slow
    # headless rendering does not speed the game up. Cap the longest wait.
    durs = []
    for i, (_, _, ms) in enumerate(frames):
        nxt = frames[i + 1][2] if i + 1 < len(frames) else ms + int(1000 / RAW_FPS)
        durs.append(min(max((nxt - ms) / 1000, 3 / RAW_FPS), 0.5))
    total = sum(durs)
    print(f"   timeline {total:.1f}s", file=sys.stderr)
    if total > 19.6:
        k = 19.6 / total
        durs = [d * k for d in durs]
    lst = os.path.join(OUT, f"{name}.txt")
    with open(lst, "w") as f:
        for (_, path, _), d in zip(frames, durs):
            f.write(f"file '{os.path.abspath(path)}'\nduration {d:.4f}\n")
        f.write(f"file '{os.path.abspath(frames[-1][1])}'\n")
    ffm = imageio_ffmpeg.get_ffmpeg_exe()
    mp4 = os.path.join(OUT, f"opensky-preview-{name}.mp4")
    vf = f"scale={w}:{h}:flags=lanczos,fps=30,format=yuv420p"
    cmd = [ffm, "-y", "-hide_banner", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", lst, "-vf", vf,
           "-c:v", "libx264", "-preset", "slow", "-crf", "21", "-profile:v", "high", "-level", "4.1",
           "-movflags", "+faststart", "-r", "30", "-an", mp4]
    r = subprocess.run(cmd, capture_output=True, text=True)
    print("   encode:", r.returncode, r.stderr[-400:], os.path.getsize(mp4) if os.path.exists(mp4) else None, file=sys.stderr)
    probe = subprocess.run([ffm, "-hide_banner", "-i", mp4], capture_output=True, text=True).stderr
    for line in probe.splitlines():
        if "Duration" in line or "Stream" in line:
            print("  ", line.strip(), file=sys.stderr)
    os.remove(lst)


if __name__ == "__main__":
    which = sys.argv[1]
    plan = load_plan(sys.argv[2])
    if which == "landscape":
        run("landscape", 1920, 1080, 1920, 1080, 1, plan)
    elif which == "portrait_lo":
        run("portrait", 1080, 1620, 540, 810, 2, plan)
    elif which == "portrait":
        run("portrait", 1080, 1620, 1080, 1620, 1, plan)

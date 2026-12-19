"""Room-data check with a slow fake SDK: updateRoom must never come before init."""
import json, sys, time
from playwright.sync_api import sync_playwright

BASE = "http://localhost:3003/index.html"
FAKE = open("tools/rec/fake_sdk.js").read()
# Delay init by 1.5 s, like the real portal.
SLOW = FAKE.replace("init: async () => { log('init'); }", "init: () => new Promise((r) => setTimeout(() => { log('init'); r(); }, 1500))")


def run(name, url, fn=None):
    with sync_playwright() as p:
        b = p.chromium.launch(args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
        ctx = b.new_context(viewport={"width": 1280, "height": 720})
        page = ctx.new_page()
        errs = []
        page.on("pageerror", lambda e: errs.append(str(e)))
        page.route("**/sdk.crazygames.com/**", lambda r: r.fulfill(status=200, content_type="application/javascript", body=SLOW))
        page.goto(url, wait_until="domcontentloaded")
        page.wait_for_timeout(9000)
        if fn:
            fn(page)
        logs = page.evaluate("window.__cgLogs")
        state = page.evaluate("(() => { try { return { d: document.body.dataset.cgRoom, party: document.querySelector('.arena-queue')?.dataset.partyRoom, active: document.querySelector('.arena-screen.is-active')?.dataset.screen }; } catch (e) { return String(e); } })()")
        print("==", name)
        print("  logs:", [(l["type"], l["data"]) for l in logs])
        print("  dom:", json.dumps(state), "errors:", errs[:3])
        b.close()


run("hub boot (slow init)", BASE + "?useLocalSdk=true&cb=1")
run("invite params {roomName:123}", BASE + "?useLocalSdk=true&cb=2&" + "inviteParams=" + "%7B%22roomName%22%3A%22123%22%7D")
run("instant join", BASE + "?useLocalSdk=true&cb=3&instantJoin=true")
run("party link ?room=abc&mode=hub", BASE + "?useLocalSdk=true&cb=4&room=abc&mode=hub")
run("party link ?room=p-abc (1v1)", BASE + "?useLocalSdk=true&cb=5&room=p-abc")

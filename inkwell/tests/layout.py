"""Capture local layouts in an isolated, headless browser without sending a turn."""
from pathlib import Path
import os
from playwright.sync_api import sync_playwright

OUT = Path("test-results")
OUT.mkdir(exist_ok=True)
URL = os.environ.get("INKWELL_URL", "http://127.0.0.1:4321/")

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True, channel="chrome")
    try:
        page = browser.new_page(viewport={"width": 1440, "height": 940})
        page.on("pageerror", lambda error: print("ERROR", error))
        page.on("console", lambda msg: print(msg.type, msg.text[:160]) if msg.type in ["warning", "error"] else None)
        page.goto(URL)
        page.wait_for_load_state("networkidle")
        for element in [".cm-content", ".cm-scroller", ".chat"]:
            print(element, page.locator(element).bounding_box())
        content = page.locator(".cm-content").bounding_box()
        scroller = page.locator(".cm-scroller").bounding_box()
        assert content["x"] - scroller["x"] > 40
        page.screenshot(path=OUT / "first.png")
        page.locator(".cm-content").wait_for(timeout=5000)
        page.set_viewport_size({"width": 1100, "height": 740})
        page.get_by_role("button", name="深色模式").click()
        page.screenshot(path=OUT / "night.png", animations="disabled")
        page.get_by_role("button", name="浅色模式").click()
        page.get_by_role("button", name="剧本", exact=True).click()
        page.get_by_role("button", name="场景头").wait_for(timeout=6000)
        page.get_by_role("button", name="专注模式", exact=True).click()
        page.screenshot(path=OUT / "focus.png", animations="disabled")
    finally:
        browser.close()

"""Shut down just the test server, edit offline, close the tab, restart, recover."""
from pathlib import Path
import os
import subprocess
from playwright.sync_api import expect, sync_playwright
from browser_support import URL, HOME, RESULTS, button, chapter, end, STORY, THIRD

env = dict(os.environ, INKWELL_PORT="4321", INKWELL_HOME=str(HOME), INKWELL_NO_OPEN="1")


def boot():
    subprocess.run(["node", "scripts/launch.mjs"], check=True, env=env, timeout=40)


with sync_playwright() as p:
    browser = p.chromium.launch(headless=True, channel="chrome")
    ctx = browser.new_context(viewport={"width": 1340, "height": 820})
    try:
        page = ctx.new_page()
        page.goto(URL)
        page.wait_for_load_state("networkidle")
        page.locator(".book").click()
        root = Path(page.locator(".directory p").inner_text())
        assert root.resolve().parent == HOME and root.name == "雾港来信"
        button(page, "关闭").click()
        path = chapter(page)
        failed = []
        page.on("requestfailed", lambda r: failed.append(r.url))
        subprocess.run(["node", "scripts/stop.mjs"], check=True, env=env, timeout=10)
        try:
            end(page, THIRD)
            page.keyboard.insert_text("即使断线，落笔仍有回声。")
            expect(page.locator(".save")).to_have_text("保存失败")
            assert URL + "api/save" in failed
            assert path.read_text() == STORY
            page.close(run_before_unload=False)
        finally:
            boot()
        restored = ctx.new_page()
        restored.goto(URL)
        restored.wait_for_load_state("networkidle")
        button(restored, "查看草稿").click()
        expect(restored.locator(".compare")).to_contain_text("即使断线，落笔仍有回声。")
        restored.screenshot(path=RESULTS / "recovery.png")
        button(restored, "恢复草稿").click()
        expect(restored.get_by_role("dialog")).to_have_count(0)
        assert path.read_text() == STORY + "即使断线，落笔仍有回声。"
        restored.reload()
        restored.wait_for_load_state("networkidle")
        expect(restored.locator(".cm-content")).to_contain_text("即使断线，落笔仍有回声。")
        expect(button(restored, "查看草稿")).to_have_count(0)
        print("PASS stopped backend, failed save, forced tab close, restart, draft recovery and second reload")
    finally:
        browser.close()

"""Opt-in model checks. Submit a one-line artificial connection test to Google, a sandbox episode to Codex."""
import json
import os
from pathlib import Path
import subprocess
from playwright.sync_api import expect, sync_playwright
from browser_support import button, RESULTS
from workflow_suite import StudioTest

fixture = StudioTest()
fixture.setUp()
try:
    fixture.start(count=1)
    fixture.scenes()
    fixture.confirm()
    fixture.confirm(constraints=["夜间停航", "甲是一名信使", "以海雾升起收尾"])
    root = fixture.root
    storage = root.parent / "app-data"
    port = "4324"
    env = dict(os.environ, INKWELL_PORT=port, INKWELL_HOME=str(storage), INKWELL_NO_OPEN="1", INKWELL_PROJECT=str(root))
    url = "http://127.0.0.1:" + port + "/"
    # This is a non-story test string in its own reading area.
    probe = root / "参考资料" / "连接检查.md"
    probe.parent.mkdir(exist_ok=True)
    probe.write_text("Inkwell ping", encoding="utf8")
    subprocess.run(["node", "scripts/launch.mjs"], env=env, check=True)
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True, channel="chrome")
            try:
                page = browser.new_page(viewport={"width": 1460, "height": 930})
                page.goto(url)
                page.wait_for_load_state("networkidle")
                events = []
                page.on("response", lambda r: events.append(r) if r.url == url + "api/chat" else None)
                if os.environ.get("VERIFY_GOOGLE") == "1":
                    button(page, "参考资料 / 连接检查").click()
                    expect(page.locator(".cm-content")).to_have_text("Inkwell ping")
                    button(page, "设置").click()
                    button(page, "Google").click()
                    expect(page.get_by_label("Gemini 模型")).to_be_visible(timeout=65000)
                    page.get_by_role("checkbox").check()
                    page.screenshot(path=RESULTS / "google-options.png")
                    button(page, "使用 Antigravity CLI").click()
                    expect(page.get_by_role("dialog")).to_have_count(0)
                    expect(page.locator(".provider")).to_contain_text("Gemini")
                    page.get_by_label("给 AI 的请求").fill("文本工具连通检查。请给一条编辑，把小写 ping 改成大写 PONG，只在 reply 中简短说明。")
                    expect(button(page, "发送")).to_be_enabled(timeout=8000)
                    button(page, "发送").click()
                    expect(button(page, "停止生成")).to_be_visible()
                    expect(button(page, "停止生成")).to_have_count(0, timeout=180000)
                    result = [json.loads(value) for value in events[-1].body().splitlines()]
                    assert result[-1]["type"] == "result", result[-1]
                    assert result[-1]["model"].startswith("gemini-")
                    assert any(e["type"] == "context" and not e["docs"] for e in result)
                    assert "PONG" in page.locator(".proposal").inner_text()
                    button(page, "接受").click()
                    expect(page.locator(".after-edit")).to_contain_text("PONG")
                    expect(page.locator(".save")).to_have_text("已保存")
                    assert probe.read_text() == "Inkwell PONG"
                    print("PASS agy automatic structured edit", result[-1]["model"], result[-1]["deltas"], "deltas. No story or references.")
                    page.reload()
                    page.wait_for_load_state("networkidle")
                if os.environ.get("VERIFY_CODEX") == "1":
                    page.locator(".file-row[title='正文/第001集.md']").click()
                    expect(page.locator(".save")).to_have_attribute("title", "正文/第001集.md · ⌘S")
                    expect(page.locator(".cm-content")).to_have_attribute("contenteditable", "true")
                    expect(page.locator(".provider")).to_contain_text("Codex")
                    page.get_by_label("给 AI 的请求").fill("只写第一场，约六十字，用写作包与已确认分场的准确场景头，台词多于动作，最后写海雾。当前稿件为空，给一条插入建议。")
                    expect(button(page, "发送")).to_be_enabled(timeout=8000)
                    button(page, "发送").click()
                    expect(button(page, "停止生成")).to_be_visible()
                    expect(button(page, "停止生成")).to_have_count(0, timeout=160000)
                    result = [json.loads(value) for value in events[-1].body().splitlines()]
                    assert events[-1].request.post_data_json["path"] == "正文/第001集.md"
                    assert result[-1]["type"] == "result" and result[-1]["deltas"] > 1, result[-1]
                    assert any(e["type"] == "context" and e["docs"] == ["写作包/第001集.md", "分集大纲/第001集_分场.md"] for e in result)
                    expect(page.locator(".proposal")).to_contain_text("1-1 日 外 码头")
                    button(page, "接受").click()
                    expect(page.locator(".review.accepted")).to_be_visible()
                    expect(page.locator(".save")).to_have_text("已保存")
                    assert "【本集读取回执】" in (root / "正文/第001集.md").read_text()
                    page.screenshot(path=RESULTS / "codex-episode.png")
                    print("PASS real Codex writing from approved scene+pack, original receipt survived", result[-1]["deltas"], "deltas")
            except Exception:
                page.screenshot(path=RESULTS / "provider-failure.png")
                raise
            finally:
                browser.close()
    finally:
        subprocess.run(["node", "scripts/stop.mjs"], env=env, check=True)
finally:
    fixture.doCleanups()

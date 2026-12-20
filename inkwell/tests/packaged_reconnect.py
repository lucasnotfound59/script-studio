"""Stop a real subscription response, lose only the test server's Codex child, then reconnect."""
from pathlib import Path
from tempfile import TemporaryDirectory
import json
import os
import sys

from playwright.sync_api import expect, sync_playwright
from browser_support import button, read_required, end, FIRST, THIRD, STORY, write
from memory_app import packaged, PAST

if os.environ.get("VERIFY_CODEX") != "1":
    raise SystemExit("Set VERIFY_CODEX=1 for three isolated subscription turns, two interrupted.")


def exercise(page, client, path):
    calls, outside = [], []
    page.on("response", lambda r: calls.append(r) if r.url == client.origin + "/api/chat" else None)
    page.on("request", lambda r: outside.append(r.url) if not r.url.startswith(client.origin + "/") else None)
    page.goto(client.origin)
    expect(page.locator(".connection.online")).to_be_visible(timeout=80000)
    read_required(page)
    write(page, path)
    assert not calls
    page.get_by_label("协作方式").select_option("advice")

    def submit(prompt):
        page.get_by_label("给 AI 的请求").fill(prompt)
        button(page, "发送").click()
        expect(button(page, "停止生成")).to_be_visible()
        expect(page.locator(".entries article").last.locator(".reply")).to_be_visible(timeout=120000)

    submit("从不同角度提十二条具体建议，每条给简短理由。只讨论，不改稿。")
    button(page, "停止生成").click()
    expect(page.locator(".entries article").last.locator(".author")).to_contain_text("已停止")
    end(page, THIRD)
    page.keyboard.insert_text("写作没有中断。")
    expect(page.locator(".save")).to_have_text("已保存")
    assert path.read_text() == STORY + "写作没有中断。"
    print("PASS stop a live stream, retain the manuscript, save new words.", flush=True)

    submit("请列出十五种观察码头的叙事角度并简要解释各自的特点。")
    expect(button(page, "停止生成")).to_be_visible()
    assert client.call("disconnect")["disconnected"]
    expect(page.locator(".entries article").last.locator(".error")).to_contain_text("断开")
    end(page, THIRD)
    page.keyboard.insert_text("墨迹未干。")
    expect(page.locator(".save")).to_have_text("已保存")
    expected = STORY + "写作没有中断。墨迹未干。"
    assert path.read_text() == expected
    print("PASS disconnect only this isolated process during a real response and continue editing.", flush=True)

    submit("请仅回答当前稿件最后四个汉字，勿改稿。")
    expect(button(page, "停止生成")).to_have_count(0, timeout=100000)
    assert len(calls) == 3 and not outside
    for call in calls:
        assert call.request.post_data_json["provider"] == "codex"
        assert "custom" not in call.request.post_data_json
    events = [json.loads(line) for line in calls[-1].body().splitlines()]
    last = events[-1]
    assert last["type"] == "result" and last["deltas"] > 1 and "墨迹未干" in last["answer"]["reply"]
    assert not last["answer"]["edits"]
    assert path.read_text() == expected and path.read_text().startswith(FIRST)
    assert not client.mem("jobs")
    print("PASS subscription recovered on latest text", last["model"], last["deltas"], "deltas", flush=True)


with TemporaryDirectory(prefix="inkwell-rag-reconnect-") as temp:
    home = Path(temp).resolve()
    with packaged(sys.argv[1], home, True) as c, sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True, channel="chrome")
        try:
            ctx = browser.new_context(viewport={"width": 1440, "height": 920}, locale="zh-CN")
            ctx.add_cookies([{"url": c.origin + "/", "name": "InkwellWindow",
                              "value": c.headers["Cookie"].split("=", 1)[1], "httpOnly": True}])
            exercise(ctx.new_page(), c, home / "雾港来信" / PAST)
        finally:
            browser.close()

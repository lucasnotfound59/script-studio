"""Use real Codex turns to exercise cancellation, forced disconnect and recovery."""
from playwright.sync_api import expect
from browser_support import browser_test, button, chapter, end, THIRD, STORY, RESULTS


def ask(page, prompt):
    page.get_by_label("给 AI 的请求").fill(prompt)
    button(page, "发送").click()
    expect(button(page, "停止生成")).to_be_visible()


with browser_test("reconnect") as page:
    path = chapter(page)
    page.get_by_label("协作方式").select_option("advice")
    ask(page, "按 1 到 20 列出二十条不同的改进建议，每条具体说明原因。只讨论。")
    expect(page.locator("article .reply").first).to_be_visible(timeout=100000)
    button(page, "停止生成").click()
    expect(page.locator("article .author small")).to_have_text("已停止")
    end(page, THIRD)
    page.keyboard.insert_text("写作没有中断。")
    expect(page.locator(".save")).to_have_text("已保存")
    assert path.read_text() == STORY + "写作没有中断。"
    print("PASS real stop after streamed text, editor and autosave remain available", flush=True)
    ask(page, "请再提供 15 条改善叙述视角的建议，按条解释。")
    expect(page.locator("article").last.locator(".reply")).to_be_visible(timeout=100000)
    expect(button(page, "停止生成")).to_be_visible()
    # Simulate loss of only this app's stdio child via its own disconnect endpoint.
    page.evaluate("""async () => {
        const res = await fetch('/api/disconnect', {method:'POST', headers:{'X-Inkwell':'local','Content-Type':'application/json'},body:'{}'})
        if (!res.ok) throw Error('disconnect failed')
    }""")
    expect(page.locator("article").last.locator(".error")).to_contain_text("断开")
    end(page, THIRD)
    page.keyboard.insert_text("墨迹未干。")
    expect(page.locator(".save")).to_have_text("已保存")
    assert path.read_text() == STORY + "写作没有中断。墨迹未干。"
    page.screenshot(path=RESULTS / "disconnect.png")
    print("PASS forced in-flight stdio loss, failed request surfaced with preserved edits", flush=True)
    ask(page, "请只回答本章现在的最后四个汉字。")
    expect(button(page, "停止生成")).to_have_count(0, timeout=100000)
    expect(page.locator("article").last.locator(".reply")).to_contain_text("墨迹未干")
    assert path.read_text() == STORY + "写作没有中断。墨迹未干。"
    print("PASS real recovery and next turn after disconnect", flush=True)

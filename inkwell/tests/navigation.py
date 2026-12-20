"""Layout, keyboard and local-only access checks without any model turn."""
from playwright.sync_api import expect
from browser_support import browser_test, button, URL, read_required

with browser_test("navigation") as page:
    read_required(page)
    sent = []
    page.on("request", lambda req: sent.append(req.url) if req.url.endswith("/api/chat") else None)
    left, right = page.locator(".library"), page.locator(".chat")
    for locator, grip, delta in [(left, "调整目录宽度", 44), (right, "调整对话宽度", -65)]:
        before = locator.bounding_box()["width"]
        separator = page.get_by_role("separator", name=grip)
        pos = separator.bounding_box()
        page.mouse.move(pos["x"] + 4, 250)
        page.mouse.down()
        page.mouse.move(pos["x"] + 4 + delta, 250, steps=10)
        page.mouse.up()
        assert abs(locator.bounding_box()["width"] - before - abs(delta)) < 2
        separator.dblclick()
        assert abs(locator.bounding_box()["width"] - before) < 2
    button(page, "专注模式").click()
    expect(left).not_to_be_visible()
    expect(right).not_to_be_visible()
    page.keyboard.press("Escape")
    expect(left).to_be_visible()
    expect(right).to_be_visible()
    button(page, "深色模式").click()
    expect(page.locator("html")).to_have_attribute("data-theme", "dark")
    page.reload()
    page.wait_for_load_state("networkidle")
    expect(page.locator("html")).to_have_attribute("data-theme", "dark")
    button(page, "浅色模式").click()
    button(page, "第一章 退潮以前").click()
    expect(page.locator(".cm-content")).to_contain_text("渡船")
    button(page, "查找与替换 ⌘F").click()
    page.locator(".cm-search input").first.fill("外公")
    # CodeMirror commits a search on change or keyup. Playwright fill alone
    # emits input, so submit the actual search through its "next" button.
    button(page, "下一个").click()
    expect(page.locator(".cm-searchMatch").first).to_be_visible()
    expect(page.locator(".selection")).to_have_attribute("title", "外公")
    page.keyboard.press("Escape")
    button(page, "只给建议").click()
    expect(page.get_by_label("协作方式")).to_have_value("advice")
    page.get_by_label("给 AI 的请求").press("Shift+Enter")
    assert not sent
    # Verify that an outside web page cannot post to this local service.
    context = page.context.request
    for headers in [{}, {"Origin": "https://example.org", "X-Inkwell": "local"},
                    {"Origin": URL.rstrip("/"), "X-Inkwell": "invalid"}]:
        response = context.post(URL + "api/initial", headers=headers, data={})
        assert response.status == 403
    print("PASS drag both columns, reset, focus/escape, dark preference, search, no implicit AI and local origin checks")

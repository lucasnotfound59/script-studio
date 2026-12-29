"""Exact, local search in an isolated novel. No model or account is needed."""
from playwright.sync_api import expect
from browser_support import RESULTS, button, end, read_required
from isolated_browser import isolated_editor


def exercise(page, url, home):
    root = home / "雾港来信"
    requests = []
    page.on("request", lambda request: requests.append(request.url))
    page.goto(url)
    page.wait_for_load_state("networkidle")
    expect(page.locator(".book")).to_have_attribute("title", str(root))
    if button(page, "关闭").is_visible():
        button(page, "关闭").click()
    first = root / "正文/第一章 退潮以前.md"
    original = first.read_text()
    word = "晚钟.*"
    fourth = "正文/第四章 午夜.md"
    fifth = "正文/第五章 清晨.md"
    files = {
        fourth: "# 午夜\n" + "".join(f"第{i}次{word}。\n" for i in range(41)),
        fifth: "# 清晨\n\n🌙第一次" + word + "，第二次" + word + "。",
        "资料/记录.md": "创作资料里的" + word,
        "参考资料/手记.md": "参考资料里的" + word,
        "审稿/历史版本/旧稿.md": word,
        "_备份/第四章.md": word,
    }
    for path, text in files.items():
        target = root / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text)
    button(page, "刷新文件列表").click()
    expect(button(page, "第五章 清晨")).to_be_visible()
    read_required(page)
    expect(page.locator(".cm-content")).to_have_attribute("contenteditable", "true")

    dialog = page.get_by_role("dialog", name="全书查找", exact=True)
    query = dialog.get_by_label("查找内容", exact=True)
    scope = dialog.get_by_label("查找范围", exact=True)
    summary = dialog.locator(".book-search-summary")
    hits = dialog.locator(".book-search-hit")

    def enter(text):
        button(page, "全书查找").click()
        expect(query).to_be_focused()
        expect(scope).to_have_value("body")
        query.fill(text)
        query.press("Enter")

    # Keep an edit pending long enough to demonstrate that the in-memory version
    # is searched instead of the saved file. Release the real save afterwards.
    pending = []
    page.route(url + "api/save", lambda route: pending.append(route))
    end(page, "渡船靠岸")
    page.keyboard.insert_text("还没有落盘的钟声。")
    expect(page.locator(".cm-content")).to_contain_text("还没有落盘的钟声。")
    enter("落盘的钟声")
    expect(hits).to_have_count(1)
    expect(dialog).to_contain_text("编辑器草稿")
    assert first.read_text() == original
    page.keyboard.press("Escape")
    expect(dialog).not_to_be_visible()
    page.unroute(url + "api/save")
    for route in pending:
        route.continue_()
    expect(page.locator(".save")).to_have_text("已保存")
    assert "还没有落盘的钟声。" in first.read_text()
    requests.clear()

    enter(word)
    expect(summary).to_contain_text("2 份文稿，共 43 处")
    expect(hits).to_have_count(40)
    expect(hits.first.locator("mark")).to_have_text(word)
    expect(hits.first.locator("small")).to_have_text("第 2 行")
    expect(hits.first.locator("span")).to_have_text("第0次" + word + "。")
    page.screenshot(path=RESULTS / "book-search.png", animations="disabled")
    button(dialog, "下一页").click()
    expect(hits).to_have_count(3)
    expect(hits.first.locator("small")).to_have_text("第 42 行")
    page.set_viewport_size({"width": 980, "height": 660})
    for selector in [".book-search-form", ".book-search-list", ".dialog-body"]:
        assert dialog.locator(selector).evaluate("el => el.scrollWidth <= el.clientWidth + 1")
    for name, count, snippet in [
        ("notes", 1, "创作资料里的"), ("references", 1, "参考资料里的"),
        ("writing", 44, "第0次"), ("body", 43, "第0次")
    ]:
        scope.select_option(name)
        button(dialog, "查找").click()
        expect(summary).to_contain_text(f"共 {count} 处")
        expect(hits.first).to_contain_text(snippet)
    page.set_viewport_size({"width": 1280, "height": 820})
    dialog.get_by_label("命中文稿").select_option(fifth)
    expect(hits).to_have_count(2)
    dialog.locator(".book-search-compare").last.click()
    expect(dialog).not_to_be_visible()
    expect(page.locator(".cm-content")).to_be_focused()
    expect(page.locator(".cm-content")).to_contain_text("还没有落盘的钟声。")
    expect(page.locator(".side-reader mark")).to_have_text(word)
    expect(page.get_by_label("匹配位置")).to_have_text("2/2")
    page.screenshot(path=RESULTS / "search-compare.png", animations="disabled")
    enter(word)
    dialog.get_by_label("命中文稿").select_option(fifth)
    dialog.locator(".book-search-compare").first.click()
    expect(page.get_by_label("匹配位置")).to_have_text("1/2")
    expect(page.locator(".cm-content")).to_contain_text("还没有落盘的钟声。")
    button(page, "返回对话").click()
    enter(word)
    dialog.get_by_label("命中文稿").select_option(fifth)
    expect(hits).to_have_count(2)
    hits.last.click()
    expect(dialog).not_to_be_visible()
    expect(page.locator(".cm-content")).to_be_focused()
    expect(page.locator(".cm-content")).to_contain_text("第二次" + word)
    expect(page.locator(".selection")).to_have_attribute("title", word)
    expect(page.locator(".selection-toggle")).to_have_attribute("aria-pressed", "false")
    expect(page.locator(".selection-popover")).not_to_be_visible()
    page.wait_for_function("""word => {
        const selection = window.getSelection()
        if (selection?.toString() !== word) return false
        const before = selection.getRangeAt(0).cloneRange()
        before.collapse(true)
        before.setStart(document.querySelector(".cm-content"), 0)
        return before.toString().endsWith('第二次')
    }""", arg=word, timeout=4000)

    # A stale hit must never quietly select another occurrence after a disk change.
    page.keyboard.press("Meta+Alt+f")
    expect(query).to_have_value(word)
    query.fill("长" * 257)
    expect(button(dialog, "查找")).to_be_disabled()
    expect(dialog.get_by_role("alert")).to_contain_text("过长")
    query.fill(word)
    query.press("Enter")
    expect(hits).to_have_count(40)
    assert all((root / path).read_text() == text for path, text in files.items())
    (root / fourth).write_text("此页已被重写。")
    hits.first.click()
    expect(dialog.get_by_role("alert")).to_be_visible()
    expect(dialog).to_be_visible()
    dialog.locator(".book-search-compare").first.click()
    expect(page.locator(".side-reader").get_by_role("alert")).to_contain_text("原文位置已变化")
    expect(page.locator(".side-reader mark")).to_have_count(0)
    expect(page.locator(".cm-content")).to_contain_text("第二次" + word)
    assert url + "api/book-search" in requests
    assert not any(r in requests for r in (url + "api/save", url + "api/chat"))
    print("PASS draft visibility, exact matches, scope, paging, comparison, selection, changed file and local-only search")


if __name__ == "__main__":
    with isolated_editor("book-search") as context:
        exercise(*context)

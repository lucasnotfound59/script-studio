"""Exercise the local side reader against an isolated sample project."""
from playwright.sync_api import expect

from browser_support import button, end, read_required
from isolated_browser import isolated_editor


FIRST = "正文/第一章 退潮以前.md"
SECOND = "正文/第二章 无人投递.md"
THIRD = "正文/第三章 灯塔守夜人.md"
PROMPT = "暂存的讨论草稿，不发送。"
PASSAGE = "开头的灯[1]。\n\n" + "她合上书，等下一班渡船。\n\n" * 80 + "末尾的灯[1]。"


def exercise(page, url, home):
    writes, unexpected = [], []

    def guard_request(route):
        req = route.request
        api = req.url.removeprefix(url + "api/")
        if api == "save":
            writes.append(req.post_data_json["path"])
        if api in {"chat", "script-read", "handoff"} or (
            api == "memory" and req.post_data_json["action"] in {"queue", "put", "delete"}
        ):
            unexpected.append(api)
            return route.abort()
        route.fallback()

    def row(path):
        return page.locator(f'.file-entry .file-row[title="{path}"]')

    page.route(url + "api/*", guard_request)
    page.goto(url)
    page.wait_for_load_state("networkidle")
    root = home / "雾港来信"
    expect(page.locator(".book")).to_have_attribute("title", str(root))
    if button(page, "关闭").is_visible():
        button(page, "关闭").click()
    read_required(page)
    (root / SECOND).write_text(PASSAGE)
    original = (root / FIRST).read_text()
    untouched = (root / THIRD).read_bytes()

    prompt = page.get_by_label("给 AI 的请求", exact=True)
    prompt.fill(PROMPT)
    button(page, "引用资料").click()
    page.get_by_role("checkbox", name=THIRD, exact=True).check()
    button(page, "确定引用 1 份").click()
    refs = page.locator(".chat .refs button")
    expect(refs).to_have_attribute("title", THIRD)

    row(SECOND).hover()
    compare = button(page, "对照阅读 " + SECOND)
    compare.click()
    reader = page.get_by_role("complementary", name="只读对照")
    content = reader.get_by_role("region", name="对照原文")
    source = reader.get_by_role("combobox", name="对照文稿")
    search = reader.get_by_role("searchbox", name="查找对照内容")
    refresh = button(page, "刷新对照文稿")
    expect(source).to_have_value(SECOND)
    expect(content).to_have_text(PASSAGE)
    expect(row(FIRST)).to_have_attribute("aria-current", "page")
    expect(page.locator(".cm-content")).to_have_count(1)
    assert not content.evaluate("el => el.isContentEditable")
    expect(prompt).not_to_be_visible()

    search.fill("灯[1]")
    matches = reader.get_by_label("匹配位置")
    expect(matches).to_have_text("1/2")
    search.press("Enter")
    expect(matches).to_have_text("2/2")
    expect(search).to_be_focused()
    expect(content.locator("mark")).to_be_in_viewport()
    assert content.evaluate("el => el.scrollTop > 0")
    search.press("Shift+Enter")
    expect(matches).to_have_text("1/2")
    button(page, "上一个匹配").click()
    expect(matches).to_have_text("2/2")
    button(page, "下一个匹配").click()
    expect(matches).to_have_text("1/2")
    search.fill("末尾")
    expect(matches).to_have_text("1/1")
    content.evaluate("el => { el.scrollTop = 0 }")
    search.press("Enter")
    expect(content.locator("mark")).to_be_in_viewport()

    page.set_viewport_size({"width": 920, "height": 690})
    button(page, "深色模式").click()
    expect(page.locator("html")).to_have_attribute("data-theme", "dark")
    button(page, "放大对照字号").click()
    expect(content).to_have_css("font-size", "17px")
    assert reader.bounding_box()["width"] <= 280
    assert reader.evaluate("el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight")
    button(page, "缩小对照字号").click()
    button(page, "浅色模式").click()
    page.set_viewport_size({"width": 1280, "height": 820})

    updated = PASSAGE + "\n\n从磁盘更新。"
    (root / SECOND).write_text(updated)
    refresh.click()
    expect(content).to_have_text(updated)
    assert not writes
    assert (root / FIRST).read_text() == original

    source.select_option(value=FIRST)
    expect(search).to_have_value("")
    expect(content).to_have_text(original)
    end(page, "渡船靠岸的时候，雾还没有散。")
    addition = "她在堤边站住了。"
    page.keyboard.insert_text(addition)
    expect(content).to_contain_text(addition)
    expect(reader).to_contain_text("未保存")
    expect(refresh).to_be_disabled()
    expect(page.locator(".cm-content")).to_be_focused()
    assert (root / FIRST).read_text() == original

    row(THIRD).click()
    expect(row(THIRD)).to_have_attribute("aria-current", "page")
    expect(source).to_have_value(FIRST)
    expect(content).to_contain_text(addition)
    expect(refresh).to_be_enabled()
    assert addition in (root / FIRST).read_text()
    row(FIRST).click()
    expect(row(FIRST)).to_have_attribute("aria-current", "page")
    button(page, "返回对话").click()
    expect(prompt).to_have_value(PROMPT)
    expect(refs).to_have_count(1)
    expect(refs).to_have_attribute("title", THIRD)

    row(SECOND).focus()
    compare.press("Enter")
    expect(content).to_have_text(updated)
    expect(content).to_have_css("font-size", "16px")
    button(page, "返回对话").click()
    expect(prompt).to_have_value(PROMPT)
    expect(refs).to_have_attribute("title", THIRD)
    assert (root / SECOND).read_text() == updated and (root / THIRD).read_bytes() == untouched
    assert writes == [FIRST] and not unexpected, (writes, unexpected)


if __name__ == "__main__":
    with isolated_editor("reader") as session:
        exercise(*session)
        print("PASS read-only comparison, local search, live edits, chapter switching, chat state and dark narrow layout")

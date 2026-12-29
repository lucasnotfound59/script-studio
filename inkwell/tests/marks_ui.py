"""Round-trip private notes, bookmarks and last writing position without any AI traffic."""
import json
from playwright.sync_api import expect
from browser_support import button, end, line, read_required, select, write, FIRST, SECOND, THIRD, STORY, RESULTS
from isolated_browser import isolated_editor

FIRST_PATH = "正文/第一章 退潮以前.md"
SECOND_PATH = "正文/第二章 无人投递.md"
NOTE = "倒数第二章揭示这封信的来历。"


def exercise(page, url, home):
    root = home / "雾港来信"
    events = []
    page.on("request", lambda r: events.append(r.url.removeprefix(url)))
    page.goto(url)
    page.wait_for_load_state("networkidle")
    expect(page.locator(".book")).to_have_attribute("title", str(root))
    if button(page, "关闭").is_visible():
        button(page, "关闭").click()
    read_required(page)
    path = root / FIRST_PATH
    store = root / ".inkwell" / "writing-marks.json"
    assert path.is_file() and not store.exists()
    write(page, path)
    select(page, SECOND)
    button(page, "添加批注").click()
    dialog = page.get_by_role("dialog")
    expect(dialog).to_contain_text(SECOND)
    button(dialog, "伏笔").click()
    note = dialog.get_by_label("批注内容", exact=True)
    note.fill(NOTE)
    button(dialog, "保存书签").click()
    mark = page.locator(".editor .ink-mark")
    expect(mark).to_have_text(SECOND)
    expect(mark).to_have_attribute("title", "伏笔 · " + NOTE)
    assert json.loads(store.read_text())["items"][0]["note"] == NOTE
    assert path.read_text() == STORY

    # Place the caret and type in an earlier paragraph. The annotation must move,
    # but the last writing location must not follow a trip to other material.
    end(page, FIRST)
    phrase = "她走下甲板。"
    page.keyboard.insert_text(phrase)
    expect(page.locator(".save")).to_have_text("已保存")
    expect(mark).to_have_text(SECOND)
    written = STORY.replace(FIRST, FIRST + phrase)
    assert path.read_text() == written
    button(page, "第二章 无人投递").click()
    expect(page.locator(f'.file-row[title="{SECOND_PATH}"]')).to_have_attribute("aria-current", "page")
    button(page, "回到上次写作").click()
    expect(page.locator(".cm-content")).to_contain_text(phrase)
    expect(page.locator(".cm-content")).to_be_focused()
    assert page.evaluate("""s => {
        const sel = window.getSelection()
        return sel.isCollapsed && sel.anchorNode?.textContent?.slice(0, sel.anchorOffset).endsWith(s)
    }""", phrase)
    line(page, THIRD).click()
    page.keyboard.press("Meta+ArrowRight")
    button(page, "回到上次写作").click()
    expect(page.locator(".cm-content")).to_be_focused()
    assert page.evaluate("""s => {
        const sel = window.getSelection()
        return sel.isCollapsed && sel.anchorNode?.textContent?.slice(0, sel.anchorOffset).endsWith(s)
    }""", phrase)
    button(page, "第二章 无人投递").click()
    expect(page.locator(f'.file-row[title="{SECOND_PATH}"]')).to_have_attribute("aria-current", "page")
    page.reload()
    page.wait_for_load_state("networkidle")
    button(page, "书签与批注").click()
    expect(dialog.locator(".marks-row")).to_have_count(1)
    expect(dialog).to_contain_text(NOTE)
    button(dialog, "待改").click()
    expect(dialog.locator(".marks-row")).to_have_count(0)
    button(dialog, "伏笔").click()
    dialog.get_by_label("查找书签").fill("揭示")
    row = dialog.locator(".marks-jump")
    expect(row).to_have_count(1)
    page.screenshot(path=RESULTS / "marks-list.png", animations="disabled")
    row.click()
    expect(page.locator(".cm-content")).to_be_focused()
    expect(page.locator(".selection")).to_have_attribute("title", SECOND)
    expect(page.locator(".selection-popover")).to_have_count(0)
    expect(page.locator(".selection-toggle")).to_have_attribute("aria-pressed", "false")

    button(page, "书签与批注").click()
    button(dialog, "标为完成").click()
    expect(dialog.locator(".marks-row")).to_have_count(0)
    button(dialog, "已完成").click()
    button(dialog, "重新打开书签").click()
    button(dialog, "全部").click()
    expect(row).to_have_count(1)
    button(dialog, "关闭").click()
    expect(mark).to_have_text(SECOND)
    select(page, SECOND)
    page.keyboard.insert_text("钟走慢了三分钟。")
    expect(page.locator(".save")).to_have_text("已保存")
    expect(mark).to_have_count(0)
    button(page, "撤销 ⌘Z").click()
    expect(mark).to_have_text(SECOND)
    expect(page.locator(".selection-popover")).to_have_count(0)
    button(page, "重做 ⇧⌘Z").click()
    expect(mark).to_have_count(0)
    expect(page.locator(".save")).to_have_text("已保存")
    button(page, "书签与批注").click()
    expect(dialog).to_contain_text("原文需核对")
    row.click()
    expect(dialog.get_by_role("alert")).to_be_visible()
    button(dialog, "关闭").click()
    select(page, THIRD)
    button(page, "书签与批注").click()
    button(dialog, "编辑书签").click()
    button(dialog, "重新关联到当前选区").click()
    expect(dialog.locator("blockquote")).to_have_text(THIRD)
    button(dialog, "保存修改").click()
    expect(row).to_contain_text(THIRD)
    button(dialog, "关闭").click()
    expect(mark).to_have_text(THIRD)

    # The shortcut adds a mark from the caret alone. A private draft can be
    # cancelled without altering text or sending it to memory or a model.
    end(page, FIRST)
    page.keyboard.press("Meta+Shift+m")
    expect(dialog.locator("blockquote")).to_contain_text(phrase)
    button(dialog, "待改").click()
    note.fill("再想想节奏。")
    button(dialog, "取消").click()
    expect(dialog.get_by_role("alert")).to_contain_text("放弃")
    button(dialog, "返回编辑").click()
    expect(note).to_have_value("再想想节奏。")
    button(dialog, "保存书签").click()
    expect(mark).to_have_count(2)
    page.set_viewport_size({"width": 920, "height": 650})
    button(page, "深色模式").click()
    button(page, "书签与批注").click()
    expect(row).to_have_count(2)
    page.screenshot(path=RESULTS / "marks-dark.png", animations="disabled")
    button(dialog, "待改").click()
    button(dialog, "编辑书签").click()
    button(dialog, "删除书签").click()
    button(dialog, "确认删除").click()
    expect(row).to_have_count(0)
    button(dialog, "关闭").click()
    assert path.read_text() == written.replace(SECOND, "钟走慢了三分钟。")
    assert len(json.loads(store.read_text())["items"]) == 1
    # A second client saves the same note first. Keep both authors' words.
    button(page, "书签与批注").click()
    button(dialog, "编辑书签").click()
    note.fill("本窗口写下的改动。")
    other = page.context.new_page()

    other.on("request", lambda r: events.append(r.url.removeprefix(url)))
    other.route("**/api/account", lambda route: route.fulfill(json={}))
    other.route("**/api/{chat,script-read,handoff}", lambda route: route.abort())
    try:
        other.goto(url)
        other.wait_for_load_state("networkidle")
        expect(other.locator(".book")).to_have_attribute("title", str(root))
        if button(other, "关闭").is_visible():
            button(other, "关闭").click()
        button(other, "书签与批注").click()
        button(other, "编辑书签").click()
        other.get_by_label("批注内容", exact=True).fill("另一窗口写下的不同改动。")
        button(other, "保存修改").click()
        expect(other.locator(".marks-row")).to_contain_text("另一窗口写下的不同改动。")
    finally:
        other.close()
    button(dialog, "保存修改").click()
    expect(dialog.get_by_role("alert")).to_contain_text("另一窗口写下的不同改动。")
    expect(note).to_have_value("本窗口写下的改动。")
    expect(button(dialog, "删除书签")).to_have_count(0)
    button(dialog, "另存为新书签").click()
    expect(row).to_have_count(2)
    saved = json.loads(store.read_text())["items"]
    assert {item["note"] for item in saved} == {"本窗口写下的改动。", "另一窗口写下的不同改动。"}
    assert len({item["id"] for item in saved}) == 2
    assert path.read_text() == written.replace(SECOND, "钟走慢了三分钟。")
    assert not any(name in events for name in ["api/chat", "api/script-read", "api/handoff"])
    print("PASS anchored marks, re-link, filters, completion, local-only privacy, writing position, undo and two-window conflict")


if __name__ == "__main__":
    with isolated_editor("marks") as context:
        exercise(*context)

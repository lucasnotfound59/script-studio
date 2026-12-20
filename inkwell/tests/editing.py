"""Local editing and composition. No AI turns."""
from playwright.sync_api import expect
from browser_support import browser_test, button, chapter, end, select, line, STORY, FIRST, THIRD

with browser_test("editing", expected_conflicts=1) as page:
    path = chapter(page)
    end(page, THIRD)
    cdp = page.context.new_cdp_session(page)
    for value in ["z", "zh", "zhong", "中文"]:
        cdp.send("Input.imeSetComposition", {"text": value, "selectionStart": len(value), "selectionEnd": len(value)})
    cdp.send("Input.insertText", {"text": "中文输入，标点。"})
    expect(page.locator(".save")).to_have_text("已保存")
    expected = STORY + "中文输入，标点。"
    assert path.read_text() == expected, repr(path.read_text())
    page.reload()
    page.wait_for_load_state("networkidle")
    expect(line(page, "中文输入，标点。")).to_be_visible()
    print("PASS Chinese IME composition, punctuation, Markdown persistence, reload", flush=True)
    select(page, FIRST)
    button(page, "加粗 ⌘B").click()
    expect(page.locator(".save")).to_have_text("已保存")
    assert path.read_text().startswith("**" + FIRST + "**")
    button(page, "撤销 ⌘Z").click()
    expect(page.locator(".save")).to_have_text("已保存")
    assert path.read_text() == expected
    button(page, "重做 ⇧⌘Z").click()
    expect(page.locator(".save")).to_have_text("已保存")
    assert path.read_text().startswith("**")
    button(page, "撤销 ⌘Z").click()
    page.get_by_label("段落样式").select_option("h2")
    expect(page.locator(".save")).to_have_text("已保存")
    assert path.read_text().startswith("## ")
    page.get_by_label("段落样式").select_option("body")
    expect(page.locator(".save")).to_have_text("已保存")
    assert path.read_text() == expected
    print("PASS selection, bold/undo/redo, heading and body", flush=True)
    button(page, "版本历史").click()
    button(page, "保留当前版本").click()
    expect(page.locator(".reading")).to_contain_text("中文输入，标点。")
    button(page, "关闭").click()
    end(page, THIRD)
    page.keyboard.insert_text("额外的一句。")
    expect(page.locator(".save")).to_have_text("已保存")
    button(page, "版本历史").click()
    button(page, "恢复此版本").click()
    expect(page.get_by_role("dialog")).to_have_count(0)
    assert path.read_text() == expected
    print("PASS snapshots and restore", flush=True)
    end(page, THIRD)
    page.keyboard.insert_text("我的段落。")
    path.write_text("另一位编辑写的版本。")
    button(page, "对比两版").click(timeout=9000)
    expect(page.locator(".compare")).to_contain_text("我的段落。")
    expect(page.locator(".compare")).to_contain_text("另一位编辑写的版本。")
    button(page, "保留编辑器版本").click()
    expect(page.get_by_role("dialog")).to_have_count(0)
    assert path.read_text() == expected + "我的段落。"
    print("PASS external file conflict review", flush=True)

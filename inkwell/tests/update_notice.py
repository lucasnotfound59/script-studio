"""Exercise the desktop UI bridge using a disposable local server and a test version."""
from isolated_browser import isolated_editor
from playwright.sync_api import expect
from browser_support import button, read_required, RESULTS


def exercise(page, url):
    # The test invokes the same JS bridge as App.swift without starting a model.
    page.add_init_script("""
      localStorage.setItem("ink-didStart", "true");
      window.appMessages = [];
      window.webkit = { messageHandlers: { inkwell: {
        postMessage(m) { window.appMessages.push(m) }
      } } };
    """)
    page.goto(url)
    page.wait_for_load_state("networkidle")
    expect(page.locator(".book")).to_contain_text("示例")
    if button(page, "关闭").is_visible():
        button(page, "关闭").click()
    read_required(page)
    editor = page.locator(".cm-content")
    editor.focus()
    assert page.evaluate("appMessages.some(m => m.action === 'ready' && m.value === 'online')")
    notice = button(page, "查看更新")
    badge = button(page, "有新版本 0.10.1")
    page.evaluate("window.inkwellWindow.updateNotice('0.10.1')")
    expect(badge).to_be_visible()
    expect(notice).to_be_visible(timeout=2500)
    expect(editor).to_be_focused()
    page.screenshot(path=RESULTS / "update-notice.png")
    notice.click()
    assert page.evaluate("appMessages.at(-1).action") == "updates"
    expect(notice).not_to_be_visible()
    expect(badge).to_be_visible()
    page.evaluate("window.inkwellWindow.updateNotice('0.10.1')")
    expect(notice).to_have_count(0)
    page.reload()
    page.wait_for_load_state("networkidle")
    page.evaluate("window.inkwellWindow.updateNotice('0.10.1')")
    expect(badge).to_be_visible()
    expect(notice).to_have_count(0)
    button(page, "专注模式").click()
    page.evaluate("window.inkwellWindow.updateNotice('0.9.2')")
    expect(notice).to_have_count(0)
    button(page, "退出专注模式").click()
    expect(notice).to_be_visible()
    button(page, "稍后查看新版").click()
    expect(notice).to_have_count(0)
    expect(button(page, "有新版本 0.9.2")).to_be_visible()
    page.evaluate("window.inkwellWindow.updateNotice('')")
    expect(button(page, "有新版本 0.9.2")).to_have_count(0)
    page.evaluate("window.inkwellWindow.updateNotice('0.10.1')")
    expect(badge).to_be_visible()
    expect(notice).to_have_count(0)
    for version, trigger in [("0.9.3", "设置"), ("0.9.4", "新对话")]:
        button(page, trigger).click()
        expect(page.locator("dialog[open]")).to_be_visible()
        page.evaluate("version => window.inkwellWindow.updateNotice(version)", version)
        expect(page.locator(".library")).to_contain_text(version)
        expect(page.locator(".toast-stack")).not_to_contain_text(version)
        page.keyboard.press("Escape")
        expect(notice).to_be_visible()
        button(page, "稍后查看新版").click()
    print("PASS non-modal update notice, persistent badge, open, deduplication, focus mode, dismissal and clearing")


if __name__ == "__main__":
    with isolated_editor("notice") as (page, url, _):
        exercise(page, url)

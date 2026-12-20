"""Playwright helpers for the isolated local test server only."""
from contextlib import contextmanager
from pathlib import Path
from uuid import uuid4
from playwright.sync_api import expect, sync_playwright

RESULTS = Path("test-results")
RESULTS.mkdir(exist_ok=True)
HOME = Path(".runtime/web-home").resolve()
URL = "http://127.0.0.1:4321/"
FIRST = "雨很大，码头很安静。"
SECOND = "候船室的钟停在九点。"
THIRD = "她在窗边等人。"
STORY = "\n\n".join((FIRST, SECOND, THIRD))
POLISH = "只润色选中的第一段。保留码头和大雨的意象，改成新的一句，给一条替换，简述修改理由。"


def button(page, name):
    return page.get_by_role("button", name=name, exact=True)


def line(page, text):
    return page.locator(".cm-line").filter(has_text=text).first


def select(page, text):
    item = line(page, text)
    item.click()
    item.select_text()
    expect(page.locator(".selection")).to_have_attribute("title", text)


def end(page, text):
    line(page, text).click()
    page.keyboard.press("Meta+ArrowRight")


def write(page, path, content=STORY):
    view = page.locator(".cm-content")
    view.click()
    page.keyboard.press("Meta+a")
    page.keyboard.insert_text(content)
    expect(page.locator(".save")).to_have_text("已保存")
    assert path.read_text() == content, repr(path.read_text())


def read_required(page):
    if not button(page, "查看必读").is_visible():
        return
    button(page, "查看必读").click()
    expect(page.locator(".reader-layout")).to_be_visible()
    while button(page, "阅读下一份").is_visible():
        button(page, "阅读下一份").click()
    button(page, "我已核读，开始写作").click(timeout=5000)
    expect(page.locator(".cm-content")).to_have_attribute("contenteditable", "true")


def chapter(page):
    name = "测试稿" + uuid4().hex[:6]
    button(page, "新建章节").last.click()
    page.get_by_label("文件名", exact=True).fill(name)
    button(page, "新建").click()
    expect(page.locator(".cm-content")).to_contain_text(name)
    path = HOME / "雾港来信" / "正文" / (name + ".md")
    assert path.is_file()
    read_required(page)
    write(page, path)
    return path


@contextmanager
def browser_test(label, expected_conflicts=0, empty_pdfs=0):
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, channel="chrome")
        page = browser.new_page(viewport={"width": 1440, "height": 920})
        errors, network, conflicts, blank_pdfs = [], [], [], []
        def on_response(response):
            if response.status == 409 and response.url == URL + "api/save":
                conflicts.append(response.status)
            if response.status == 400 and response.url == URL + "api/extract/pdf":
                blank_pdfs.append(response.status)
        page.on("response", on_response)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda msg: errors.append(msg.text) if msg.type == "error" else None)
        page.on("request", lambda req: network.append(req.url) if not req.url.startswith(URL) else None)
        try:
            page.goto(URL)
            page.wait_for_load_state("networkidle")
            expect(page.locator(".book")).to_contain_text("示例")
            page.locator(".book").click()
            root = page.locator(".directory p").inner_text()
            assert Path(root).resolve().parent == HOME, "Refuse to change a non-test project"
            button(page, "关闭").click()
            yield page
            assert not network, "Unexpected non-local browser request"
            assert len(conflicts) == expected_conflicts, conflicts
            assert len(blank_pdfs) == empty_pdfs, blank_pdfs
            expected = ["Failed to load resource: the server responded with a status of 409 (Conflict)"] * expected_conflicts
            expected += ["Failed to load resource: the server responded with a status of 400 (Bad Request)"] * empty_pdfs
            assert sorted(errors) == sorted(expected), errors
        except Exception:
            print("Browser errors:", errors)
            if not page.is_closed():
                page.screenshot(path=RESULTS / (label + "-failure.png"))
            raise
        finally:
            browser.close()

"""Read and fork real local checkpoints without sending old versions to a model."""
from http.server import ThreadingHTTPServer
from threading import Event, Thread
import json

from playwright.sync_api import expect
from browser_support import button, line, read_required, select, write, FIRST, SECOND, STORY, RESULTS
from cowrite_ui import LocalScene, DRAFT, QUOTE, BLIND
from isolated_browser import isolated_editor


def exercise(page, url, home, fixture):
    book = home / "雾港来信"
    manuscript = book / "正文" / "第一章 退潮以前.md"
    archive = book / ".fiction-cowrite"
    service = f"http://127.0.0.1:{fixture.server_port}/v1"
    requests = []

    def local_only(route):
        data = route.request.post_data_json
        requests.append(data.get("scene", {}).get("action"))
        if data.get("custom", {}).get("base", "").rstrip("/") != service:
            return route.abort()
        return route.fallback()

    page.route(url + "api/chat", local_only)

    def open_book():
        page.goto(url)
        page.wait_for_load_state("networkidle")
        expect(page.locator(".book")).to_have_attribute("title", str(book))
        if button(page, "关闭").is_visible():
            button(page, "关闭").click()
        read_required(page)

    def send(label):
        button(page, label).click()
        button(page, "确认发送").click()

    def capture(name):
        page.screenshot(path=RESULTS / ("scene-history-" + name + ".png"), animations="disabled")
        assert page.locator(".scene-panel").evaluate("el => el.scrollWidth <= el.clientWidth + 1")

    open_book()
    button(page, "设置").click()
    button(page, "自定义 API").click()
    page.get_by_label("服务地址").fill(service)
    page.get_by_label("模型名称").fill("本地历史版本测试")
    page.get_by_role("dialog").get_by_role("checkbox").check()
    button(page, "使用自定义 API").click()
    expect(page.locator(".connection.custom")).to_be_visible()
    write(page, manuscript)
    select(page, FIRST)
    button(page, "共写一场").click()
    page.get_by_label("以选中的", exact=False).check()
    page.get_by_label("本场要求").fill("只试开头，留住雨。")
    send("试写选段")
    trial = page.get_by_label("场景试读稿", exact=True)
    expect(trial).to_have_value(DRAFT)
    page.get_by_label("本场要求").fill("第①处改冷一点")
    send("只改第①处")
    options = page.locator(".scene-option p")
    expect(options).to_have_count(4)
    order = options.all_text_contents()
    assert set(order) == set(BLIND)
    button(page, "用①").click()
    chosen = DRAFT.replace(QUOTE, order[0])
    expect(trial).to_have_value(chosen)
    button(page, "过，确认整场").click()
    expect(button(page, "送入正文审阅")).to_be_enabled()
    source, = archive.glob("iw-*")
    before = {f.name: f.read_bytes() for f in source.glob("*.json")}
    assert len(before) == 5

    picker = page.get_by_role("combobox", name="历史版本")
    historical = page.get_by_label("历史试读稿", exact=True)
    fork = button(page, "另存为试读稿")
    button(page, "历史版本").click()
    expect(picker.locator("option")).to_have_count(4)
    expect(picker).to_have_value("5")
    picker.select_option("3")
    expect(historical).to_have_value(DRAFT)
    assert historical.get_attribute("readonly") is not None
    expect(page.locator(".scene-versions .delta.removed")).to_contain_text(order[0])
    expect(page.locator(".scene-versions .delta.added")).to_contain_text(QUOTE)
    page.get_by_text("查看这一轮的 4 个盲选版本", exact=True).click()
    expect(page.locator(".scene-versions details").first).to_contain_text(order[1])
    capture("comparison")
    button(page, "返回工作稿").click()
    expect(trial).to_have_value(chosen)
    assert {f.name: f.read_bytes() for f in source.glob("*.json")} == before
    assert len(list(archive.glob("iw-*"))) == 1 and len(fixture.seen) == 2

    button(page, "历史版本").click()
    picker.select_option("3")
    expect(historical).to_have_value(DRAFT)
    fork.click()
    expect(options).to_have_text(order)
    expect(button(page, "过，确认整场")).to_have_count(0)
    button(page, "用②").click()
    expect(trial).to_have_value(DRAFT.replace(QUOTE, order[1]))
    button(page, "搁置此稿").click()
    expect(button(page, "另起一场")).to_be_visible()
    button(page, "历史版本").click()
    expect(picker.locator("option:checked")).to_contain_text("已搁置")
    button(page, "返回工作稿").click()
    assert len(list(archive.glob("iw-*"))) == 2 and len(fixture.seen) == 2
    assert manuscript.read_text() == STORY

    button(page, "另起一场").click()
    send("试写一场")
    expect(trial).to_have_value(DRAFT)
    assert all(s not in json.dumps(fixture.seen[-1], ensure_ascii=False) for s in BLIND)
    direction = page.get_by_label("本场要求")
    direction.fill("暂时还没送出的想法。")
    button(page, "历史版本").click()
    expect(fork).to_be_disabled()
    button(page, "返回工作稿").click()
    expect(direction).to_have_value("暂时还没送出的想法。")
    new_text = FIRST + "\n\n" + STORY + "\n"
    write(page, manuscript, new_text)
    button(page, "历史版本").click()
    expect(fork).to_be_disabled()
    page.get_by_label("确认接在当前章末").check()
    expect(fork).to_be_disabled()
    page.get_by_label("放弃尚未提交的手写内容和本场要求").check()
    fork.click()
    expect(direction).to_have_value("")
    expect(button(page, "过，确认整场")).to_be_enabled()
    forks = [json.loads(f.read_text())["inkwell"]["sheet"] for f in archive.glob("iw-*/00000002.json")]
    assert any(s.get("forkedFrom") and s["origin"]["prefix"] == "\n" for s in forks)
    assert manuscript.read_text() == new_text

    # Reopen without credentials. The original quote occurs twice. No guess is safe.
    open_book()
    button(page, "共写一场").click()
    page.locator(".scene-history button").filter(has_text="已通过").click()
    expect(button(page, "送入正文审阅")).to_be_disabled()
    button(page, "历史版本").click()
    picker.select_option("2")
    expect(historical).to_have_value(DRAFT)
    line(page, SECOND).select_text()
    expect(fork).to_have_count(0)
    matches = page.locator(".cm-line").filter(has_text=FIRST)
    expect(matches).to_have_count(2)
    matches.first.select_text()
    expect(fork).to_be_disabled()
    page.get_by_label("确认使用正文第 1 行的选段").check()
    expect(fork).to_be_enabled()
    matches.last.select_text()
    expect(fork).to_be_disabled()
    page.get_by_label("确认使用正文第 3 行的选段").check()
    page.set_viewport_size({"width": 920, "height": 690})
    button(page, "深色模式").click()
    capture("selection")
    fork.click()
    expect(trial).to_have_value(DRAFT)
    expect(button(page, "送入正文审阅")).to_have_count(0)
    page.set_viewport_size({"width": 1280, "height": 820})
    button(page, "过，确认整场").click()
    button(page, "送入正文审阅").click()
    expect(page.locator(".review.pending")).to_have_count(1)
    assert manuscript.read_text() == new_text
    button(page, "接受").click()
    expect(page.locator(".review.accepted")).to_have_count(1)
    expect(page.locator(".save")).to_have_text("已保存")
    assert manuscript.read_text() == FIRST + "\n\n" + STORY.replace(FIRST, DRAFT) + "\n"
    button(page, "撤销 ⌘Z").click()
    expect(page.locator(".save")).to_have_text("已保存")
    assert manuscript.read_text() == new_text
    assert {f.name: f.read_bytes() for f in source.glob("*.json")} == before

    (source / "00000006.json").write_text("{")
    button(page, "继续试读").click()
    button(page, "另起一场").click()
    page.locator(".scene-history button").filter(has_text="查看历史版本").click()
    expect(historical).to_have_value(chosen)
    expect(picker.locator("option").first).to_be_disabled()
    assert requests == ["draft", "blind", "draft"]
    assert len(fixture.seen) == 3
    assert manuscript.read_text() == new_text
    print("PASS history, blind fork, shelf, chapter end, explicit duplicate selection, undo, damaged head", flush=True)


if __name__ == "__main__":
    with isolated_editor("scene-history") as context, ThreadingHTTPServer(("127.0.0.1", 0), LocalScene) as fixture:
        fixture.seen, fixture.paused, fixture.resume = [], Event(), Event()
        fixture.resume.set()
        thread = Thread(target=fixture.serve_forever, daemon=True)
        thread.start()
        try:
            exercise(*context, fixture)
        finally:
            fixture.shutdown()
            thread.join()

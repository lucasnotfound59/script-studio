"""An isolated author session using the production chat endpoint and a local SSE fixture."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Event, Thread
import json
from playwright.sync_api import expect
from isolated_browser import isolated_editor
from browser_support import button, read_required, write, end, line, select, STORY, FIRST, THIRD, RESULTS

QUOTE = "他把票塞回衣袋。"
DRAFT = "雨停了。" + QUOTE + "\n\n“下一班呢？”\n\n她没看时刻表。"
ALTERNATE = "他把票折好了，夹在指间。"
BLIND = ["他攥着那张票。", "他没把票递过去。", "票角被他捻软了。", "他收起船票。"]


class LocalScene(BaseHTTPRequestHandler):
    def do_POST(self):
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        messages = data["messages"]
        assert len(messages) == 2, "scene should not bring in unrelated chat history"
        req = json.loads(messages[-1]["content"])
        self.server.seen.append(req)
        task = req["workingScene"]
        value = {"version": req["version"]}
        if task["action"] == "audit":
            value.update(reply="两处都用时刻表收尾。保留第二处，前面可以平过去。")
        elif task["action"] == "blind":
            value.update(question="", options=[{"text": s, "effect": "只换落笔，不改动机。"} for s in BLIND])
        elif "先解决" in req["author"]:
            value.update(question="提前相认会改变下一场。要推迟吗？", draft="", note="", points=[])
        else:
            value.update(draft=DRAFT, question="", note="末句留给她。", points=[
                {"quote": QUOTE, "options": [{"text": ALTERNATE, "effect": "让票仍在手上。"}]},
                {"quote": "她没看时刻表。", "options": [{"text": "她没抬头。", "effect": "把视线留在两人之间。"}]}
            ])
        encoded = json.dumps(value, ensure_ascii=False)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        for start in range(0, len(encoded), 12):
            chunk = {"choices": [{"delta": {"content": encoded[start:start+12]}}]}
            self.wfile.write(("data: " + json.dumps(chunk) + "\n\n").encode())
            self.wfile.flush()
            if start == 84:
                self.server.paused.set()
                assert self.server.resume.wait(timeout=16)
        self.wfile.write(b"data: [DONE]\n\n")


def exercise(page, url, home, fixture):
    def open_book():
        page.goto(url)
        page.wait_for_load_state("networkidle")
        expect(page.locator(".book")).to_have_attribute("title", str(home / "雾港来信"))
        if button(page, "关闭").is_visible():
            button(page, "关闭").click()
        read_required(page)
        button(page, "设置").click()
        button(page, "自定义 API").click()
        page.get_by_label("服务地址").fill(f"http://127.0.0.1:{fixture.server_port}/v1")
        page.get_by_label("模型名称").fill("本地试读测试")
        page.get_by_role("dialog").get_by_role("checkbox").check()
        button(page, "使用自定义 API").click()
        expect(page.locator(".connection.custom")).to_be_visible()

    def send(action):
        count = len(fixture.seen)
        button(page, action).click()
        expect(button(page, "确认发送")).to_be_enabled()
        assert len(fixture.seen) == count
        button(page, "确认发送").click()

    def capture(name):
        page.screenshot(path=RESULTS / ("cowrite-" + name + ".png"), animations="disabled")
        assert page.locator(".scene-panel").evaluate("el => el.scrollWidth <= el.clientWidth + 1")

    open_book()
    root = home / "雾港来信"
    file = root / "正文" / "第一章 退潮以前.md"
    archive = root / ".fiction-cowrite"
    assert file.is_file()
    write(page, file)
    page.get_by_label("协作方式").select_option("direct")
    select(page, FIRST)
    button(page, "共写一场").click()
    expect(page.get_by_label("以选中的", exact=False)).not_to_be_checked()
    page.get_by_label("以选中的", exact=False).check()
    instruction = page.get_by_label("本场要求")
    instruction.fill("先解决视角和知情范围。")
    capture("start")
    assert not archive.exists()
    send("试写选段")
    expect(page.locator(".scene-panel")).to_contain_text("提前相认")
    assert not archive.exists()
    instruction.fill("只检查文字中的重复。")
    send("只审读")
    expect(page.locator(".scene-panel")).to_contain_text("两处都用时刻表")
    assert not archive.exists() and file.read_text() == STORY
    instruction.fill("不提前相认。保留码头和大雨。")
    fixture.paused.clear()
    fixture.resume.clear()
    send("试写选段")
    expect(button(page, "停止生成")).to_be_visible()
    assert fixture.paused.wait(4)
    end(page, THIRD)
    page.keyboard.insert_text("她把门关上了。")
    expect(page.locator(".save")).to_have_text("已保存")
    fixture.resume.set()
    latest = STORY + "她把门关上了。"
    trial = page.get_by_label("场景试读稿", exact=True)
    expect(trial).to_have_value(DRAFT)
    assert file.read_text() == latest
    assert fixture.seen[-1]["selection"] == FIRST
    assert len(list(archive.glob("*/????????.json"))) == 2
    capture("draft")
    instruction.fill("第①处改冷一点")
    button(page, "只改第①处").click()
    expect(page.locator(".scene-preview")).to_contain_text("局部盲选")
    expect(page.locator(".scene-preview .scene-note")).to_contain_text(QUOTE)
    capture("scope")
    button(page, "确认发送").click()
    options = page.locator(".scene-option p")
    expect(options).to_have_count(4)
    expect(page.locator(".scene-effects[open]")).to_have_count(0)
    order = options.all_text_contents()
    assert set(order) == set(BLIND)
    task = fixture.seen[-1]["workingScene"]
    assert task["quote"] == QUOTE and task["work"] == DRAFT and task["count"] == 4
    assert task["brief"] == "不提前相认。保留码头和大雨。"
    assert fixture.seen[-1]["author"] == "改冷一点"
    assert ALTERNATE not in json.dumps(fixture.seen[-1], ensure_ascii=False)
    assert file.read_text() == latest and len(fixture.seen) == 4
    expect(button(page, "过，确认整场")).to_have_count(0)
    capture("blind")
    page.set_viewport_size({"width": 920, "height": 690})
    button(page, "深色模式").click()
    capture("dark")
    button(page, "浅色模式").click()
    page.set_viewport_size({"width": 1280, "height": 820})
    send("都不要，换一组")
    expect(page.locator(".scene-panel")).to_contain_text("与上一组重复")
    expect(options).to_have_text(order)
    assert len(list(archive.glob("*/????????.json"))) == 3
    button(page, "对话").click()
    button(page, "新对话").click()
    page.get_by_label("对话名称").fill("台词")
    button(page, "创建对话").click()
    button(page, "继续试读").click()
    expect(options).to_have_text(order)
    open_book()
    button(page, "共写一场").click()
    page.locator(".scene-history button").first.click()
    expect(options).to_have_text(order)
    assert len(fixture.seen) == 5
    button(page, "拼合 / 自写").click()
    button(page, "插入②").click()
    merged = page.get_by_label("拼合或自写")
    expect(merged).to_have_value(order[1])
    merged.fill(order[1] + "  他没走。")
    button(page, "放回试读稿").click()
    chosen = DRAFT.replace(QUOTE, order[1] + "  他没走。")
    expect(trial).to_have_value(chosen)
    expect(page.locator(".scene-points button")).to_have_count(1)
    expect(page.locator(".scene-points button")).to_contain_text("②")
    assert file.read_text() == latest
    send("整场审读")
    expect(page.locator(".scene-note")).to_contain_text("两处都用时刻表")
    assert fixture.seen[-1]["workingScene"]["work"] == chosen
    assert file.read_text() == latest
    instruction.fill("这种模式很好")
    instruction.press("Enter")
    expect(button(page, "送入正文审阅")).to_have_count(0)
    instruction.fill("过")
    instruction.press("Enter")
    expect(button(page, "送入正文审阅")).to_be_enabled()
    assert file.read_text() == latest
    assert len(fixture.seen) == 6
    button(page, "送入正文审阅").click()
    expect(page.locator(".review.pending")).to_have_count(1)
    assert file.read_text() == latest
    button(page, "接受").click()
    expect(page.locator(".review.accepted")).to_have_count(1)
    expect(page.locator(".save")).to_have_text("已保存")
    assert file.read_text() == latest.replace(FIRST, chosen)
    button(page, "撤销 ⌘Z").click()
    expect(page.locator(".save")).to_have_text("已保存")
    assert file.read_text() == latest
    button(page, "继续试读").click()
    button(page, "另起一场").click()
    send("试写一场")
    expect(trial).to_have_value(DRAFT)
    instruction.fill("第②处换成第①句，其余过。")
    button(page, "换用此句并通过整场").click()
    expect(button(page, "送入正文审阅")).to_be_enabled()
    appended = DRAFT.replace("她没看时刻表。", "她没抬头。")
    expect(trial).to_have_value(appended)
    assert file.read_text() == latest
    button(page, "送入正文审阅").click()
    button(page, "接受").click()
    expect(page.locator(".save")).to_have_text("已保存")
    assert file.read_text() == latest + "\n\n" + appended
    button(page, "撤销 ⌘Z").click()
    expect(page.locator(".save")).to_have_text("已保存")
    assert file.read_text() == latest

    button(page, "继续试读").click()
    button(page, "另起一场").click()
    line(page, FIRST).select_text()
    expect(page.get_by_label("以选中的", exact=False)).not_to_be_checked()
    page.get_by_label("以选中的", exact=False).check()
    page.get_by_label("盲选数量").select_option("2")
    fixture.paused.clear()
    fixture.resume.clear()
    send("盲选这段")
    expect(button(page, "停止生成")).to_be_visible()
    assert fixture.paused.wait(4)
    assert fixture.seen[-1]["selection"] == FIRST
    end(page, FIRST)
    page.keyboard.insert_text("有人敲门。")
    fixture.resume.set()
    expect(options).to_have_count(2)
    button(page, "用①").click()
    expect(button(page, "过，确认整场")).to_be_disabled()
    expect(page.locator(".scene-panel")).to_contain_text("手动核对")
    expect(page.locator(".save")).to_have_text("已保存")
    assert file.read_text() == latest.replace(FIRST, FIRST + "有人敲门。")
    assert len(fixture.seen) == 8
    button(page, "对话").click()
    button(page, "剧本").click()
    expect(button(page, "剧本")).to_have_attribute("aria-pressed", "true")
    expect(page.locator(".cowrite-link")).to_have_count(0)
    print("PASS one trial, local directions, resume, combine, audit, exact approval, chapter append, undo and conflict", flush=True)


if __name__ == "__main__":
    with isolated_editor("cowrite") as context, ThreadingHTTPServer(("127.0.0.1", 0), LocalScene) as fixture:
        fixture.seen, fixture.paused, fixture.resume = [], Event(), Event()
        fixture.resume.set()
        thread = Thread(target=fixture.serve_forever, daemon=True)
        thread.start()
        try:
            exercise(*context, fixture)
        finally:
            fixture.resume.set()
            fixture.shutdown()
            thread.join()

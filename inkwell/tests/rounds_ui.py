"""Creator-driven plan, paragraph and whole-scene transitions, with a loopback SSE fixture."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Event, Thread
import json
from playwright.sync_api import expect
from browser_support import button, end, read_required, write, FIRST, THIRD, STORY, RESULTS
from isolated_browser import isolated_editor


PLANS = ["迟到的船带回一封空信。", "有人替她取走了信。", "船上没有她等的人。"]
OPTIONS = ["他抬头去找售票处的灯。", "她把车票按在玻璃上。", "有人问她还走不走。", "他在袖口擦了擦手。"]
ALTERNATES = ["他把空信封翻了个面。", "她问售票员借了支笔。", "她沿着木栏慢慢走。"]
REST = "她把票收回去。\n\n“再等一班。”"
NOTE = "我偏爱这里把决定留给她。"
PRIVATE = "下次检查围巾的颜色。"


class LocalRounds(BaseHTTPRequestHandler):
    def do_POST(self):
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        assert len(data["messages"]) == 2
        req = json.loads(data["messages"][-1]["content"])
        self.server.seen.append(req)
        task = req["workingScene"]
        action = task["action"]
        response = {"version": req["version"]}
        if "先核对" in req["author"] and not task.get("clarification"):
            response.update(question="她认得船夫吗？①认识，②不认识。", options=[])
        elif action == "audit":
            response.update(reply="开头谈车票，末句又重复了一次。可以删减后面那句。")
        elif action in ("plan", "paragraph"):
            texts = PLANS if action == "plan" else ALTERNATES if "换一种思路" in req["author"] or task.get("clarification") else OPTIONS
            response.update(question="", options=[{"text": t, "effect": f"第{i+1}种后果，推迟相认。"} for i,t in enumerate(texts)])
        elif action == "draft":
            response.update(question="", draft=REST, note="放慢结尾。", points=[
                {"quote": "她把票收回去。", "options": [{"text": "她把票揣好。", "effect": "稍快一点。"}]}
            ])
        else:
            raise AssertionError(action)
        encoded = json.dumps(response, ensure_ascii=False)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        for i in range(0,len(encoded),17):
            block = json.dumps({"choices":[{"delta":{"content":encoded[i:i+17]}}]})
            self.wfile.write(("data: "+block+"\n\n").encode())
            self.wfile.flush()
            if i == 34 and action == "paragraph":
                self.server.paused.set()
                assert self.server.resume.wait(18)
        self.wfile.write(b"data: [DONE]\n\n")


def exercise(page, url, home, fixture):
    root = home / "雾港来信"
    chapter = root / "正文/第一章 退潮以前.md"
    archive = root / ".fiction-cowrite"
    endpoint = f"http://127.0.0.1:{fixture.server_port}/v1"
    def only_local(route):
        data = route.request.post_data_json
        if data.get("custom", {}).get("base", "").rstrip("/") != endpoint:
            return route.abort()
        route.fallback()

    page.route(url + "api/chat", only_local)
    def start():
        page.goto(url)
        page.wait_for_load_state("networkidle")
        expect(page.locator(".book")).to_have_attribute("title", str(root))
        if button(page, "关闭").is_visible():
            button(page, "关闭").click()
        read_required(page)
        button(page, "设置").click()
        button(page, "自定义 API").click()
        page.get_by_label("服务地址").fill(endpoint)
        page.get_by_label("模型名称").fill("本地共写测试")
        page.get_by_role("dialog").get_by_role("checkbox").check()
        button(page, "使用自定义 API").click()
        expect(page.locator(".connection.custom")).to_be_visible()

    def send(label):
        before = len(fixture.seen)
        button(page, label).click()
        expect(button(page, "确认发送")).to_be_enabled()
        assert len(fixture.seen) == before
        button(page, "确认发送").click()

    def capture(label):
        page.screenshot(path=RESULTS / ("rounds-"+label+".png"), animations="disabled")
        assert page.locator(".scene-scroll").evaluate("el => el.scrollWidth <= el.clientWidth + 1")

    def latest():
        source, = archive.glob("cw-*")
        return json.loads(sorted(source.glob("*.json"))[-1].read_text())

    start()
    write(page,chapter)
    button(page,"共写一场").click()
    direction = page.get_by_label("本场要求")
    direction.fill("在码头等最后一班船。推迟相认。")
    capture("start")
    assert not archive.exists()
    send("先选构思")
    options = page.locator(".scene-option p")
    expect(options).to_have_count(3)
    assert set(options.all_text_contents()) == set(PLANS)
    plan = options.nth(1).inner_text()
    assert page.locator(".scene-option small").count() == 3
    capture("plans")
    direction.fill("选②")
    direction.press("Enter")
    expect(button(page,"盲选下一段")).to_be_visible()
    head = latest()["state"]
    assert head["confirmed"][0]["kind"] == "plan" and head["confirmed"][0]["text"] == plan
    assert chapter.read_text() == STORY
    direction.fill("先让人物做一件小事。")
    send("盲选下一段")
    expect(options).to_have_count(4)
    order = options.all_text_contents()
    assert set(order) == set(OPTIONS)
    seq = fixture.seen[-1]["workingScene"]["sequence"]
    assert seq["plans"] == [plan] and seq["prefix"] == ""
    assert all(t not in json.dumps(fixture.seen[-1],ensure_ascii=False) for t in PLANS if t != plan)
    assert latest()["state"]["pending"]["options"]["1"]["text"] == order[0]
    expect(button(page,"过，确认整场")).to_have_count(0)
    capture("paragraph")
    button(page,"对话").click()
    button(page,"新对话").click()
    page.get_by_label("对话名称").fill("另一位编辑")
    button(page,"创建对话").click()
    button(page,"继续共写").click()
    expect(options).to_have_text(order)
    start()
    button(page,"共写一场").click()
    page.locator(".round-resume button").filter(has_text="待选段落").click()
    expect(options).to_have_text(order)
    assert len(fixture.seen) == 2
    button(page,"拼合 / 自写").click()
    button(page,"插入③").click()
    manual = page.get_by_label("自写或拼合内容")
    expect(manual).to_have_value(order[2])
    chosen = "  " + order[2] + " 天色尚早。  "
    manual.fill(chosen)
    page.get_by_text("记下理由和下次提示（可选）", exact=True).click()
    page.get_by_label("本轮取舍理由").fill(NOTE)
    page.get_by_label("下次提示").fill(PRIVATE)
    button(page,"确认这一段").click()
    expect(button(page, "盲选下一段")).to_be_visible()
    assert latest()["state"]["confirmed"][1]["choice"] == "merge"
    assert latest()["feedback"] == NOTE and latest()["state"]["next"] == PRIVATE
    assert latest()["state"]["confirmed"][1]["text"] == chosen
    capture("confirmed")
    send("整场审读")
    expect(page.locator(".scene-panel")).to_contain_text("开头谈车票")
    assert fixture.seen[-1]["workingScene"]["work"] == chosen
    for item in [*OPTIONS, NOTE, PRIVATE]:
        if item != order[2]:
            assert item not in json.dumps(fixture.seen[-1],ensure_ascii=False)
    send("盲选下一段")
    expect(options).to_have_count(4)
    previous = latest()
    direction.fill("先核对两人是否认识。")
    send("都不要，换一组")
    reply = page.get_by_label("补充回答")
    expect(reply).to_be_visible()
    reply.fill("2")
    reply.press("Enter")
    expect(options).to_have_count(4)
    assert latest() == previous
    reply.fill("2")
    button(page,"带着回答继续").click()
    expect(page.locator(".scene-preview")).to_contain_text("她认得船夫吗")
    expect(page.locator(".scene-preview")).to_contain_text("先核对两人是否认识")
    button(page,"确认发送").click()
    expect(options).to_have_count(3)
    assert fixture.seen[-1]["author"] == "2"
    assert "先核对" in fixture.seen[-1]["workingScene"]["clarification"]["request"]
    assert set(options.all_text_contents()) == set(ALTERNATES)
    button(page,"选①").click()
    expect(button(page,"拼成试读稿")).to_be_enabled()
    page.get_by_text("退回之前的选择",exact=True).click()
    expect(button(page,"确认退回")).to_be_disabled()
    page.get_by_label("已核对退回范围").check()
    button(page,"确认退回").click()
    expect(page.locator(".round-panel")).to_contain_text("确认记录 · 2 项")
    assert latest()["action"] == "rewind"
    send("试写余下整场")
    trial = page.get_by_label("场景试读稿",exact=True)
    combined = chosen + "\n\n" + REST
    expect(trial).to_have_value(combined)
    seq = fixture.seen[-1]["workingScene"]["sequence"]
    assert seq["prefix"] == chosen and seq["plans"] == [plan]
    assert all(t not in json.dumps(fixture.seen[-1],ensure_ascii=False) for t in ALTERNATES)
    assert chapter.read_text() == STORY
    direction.fill("换成①的第一句，其余过")
    button(page,"换用此句并通过整场").click()
    decided = combined.replace("她把票收回去。","她把票揣好。")
    expect(trial).to_have_value(decided)
    button(page,"送入正文审阅").click()
    expect(page.locator(".review.pending")).to_have_count(1)
    assert chapter.read_text() == STORY
    button(page,"接受").click()
    expect(page.locator(".save")).to_have_text("已保存")
    assert chapter.read_text() == STORY + "\n\n" + decided
    button(page,"撤销 ⌘Z").click()
    expect(page.locator(".save")).to_have_text("已保存")
    assert chapter.read_text() == STORY
    button(page,"继续试读").click()
    button(page,"另起一场").click()
    view = page.locator(".cm-content")
    view.click()
    page.keyboard.press("Meta+a")
    selected = page.get_by_label("以选中的",exact=False)
    selected.check()
    send("逐段盲选")
    expect(options).to_have_count(4)
    assert fixture.seen[-1]["workingScene"]["sequence"]["original"] == FIRST
    button(page,"保留原文").click()
    expect(page.locator(".round-panel")).to_contain_text("原稿第 2 段")
    send("盲选当前段")
    expect(options).to_have_count(4)
    button(page,"删这一段").click()
    button(page,"确认删段").click()
    expect(page.locator(".round-panel")).to_contain_text("原稿第 3 段")
    button(page,"拼成试读稿").click()
    expect(trial).to_have_value(FIRST + "\n\n" + THIRD)
    assert chapter.read_text() == STORY

    button(page,"场景记录").click()
    view.click()
    page.keyboard.press("Meta+a")
    selected.check()
    fixture.paused.clear()
    fixture.resume.clear()
    send("逐段盲选")
    expect(button(page,"停止生成")).to_be_visible()
    assert fixture.paused.wait(5)
    end(page, THIRD)
    page.keyboard.insert_text("她改了主意。")
    expect(page.locator(".save")).to_have_text("已保存")
    fixture.resume.set()
    expect(options).to_have_count(4)
    button(page,"选①").click()
    expect(button(page,"拼成试读稿")).to_be_disabled()
    expect(page.locator(".round-panel").get_by_role("alert")).to_be_visible()
    assert chapter.read_text() == STORY + "她改了主意。"
    assert [t["workingScene"]["action"] for t in fixture.seen] == [
        "plan", "paragraph", "audit", "paragraph", "paragraph", "paragraph", "draft", "paragraph", "paragraph", "paragraph"]
    print("PASS plan, paragraph SSE, resume, private feedback, merge, retry, rewind, locked prefix, review, undo, delete and conflict", flush=True)


if __name__ == "__main__":
    with isolated_editor("rounds") as context, ThreadingHTTPServer(("127.0.0.1",0), LocalRounds) as fixture:
        fixture.seen,fixture.paused,fixture.resume=[],Event(),Event()
        fixture.resume.set()
        thread=Thread(target=fixture.serve_forever,daemon=True)
        thread.start()
        try:
            exercise(*context,fixture)
        finally:
            fixture.resume.set()
            fixture.shutdown()
            thread.join()

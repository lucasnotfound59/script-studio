"""Exercise real editor transactions and local SSE with a deterministic loopback model fixture."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from hashlib import sha256
import json
from threading import Event, Thread

from playwright.sync_api import expect
from browser_support import button, read_required, write, select, end, FIRST, THIRD, STORY, RESULTS
from isolated_browser import isolated_editor


VERSIONS = [
    ("留白", "留给读者想象。", "雨落下来。码头空着。"),
    ("听觉", "用雨声托出静。", "大雨敲着铁皮棚，码头上只剩这一种声音。"),
    ("动作", "让画面动起来。", "雨脚一紧，缆绳在空码头上晃了晃。"),
    ("远景", "拉开距离。", "隔着一江大雨，码头像一条伏在岸边的船。"),
    ("短句", "快慢有别。", "雨大。码头静。"),
]
IDEAS = [
    {"title": "让她先走", "detail": "把等人的动作交给空椅子，下一场再揭开她的去向。"},
    {"title": "延迟相认", "detail": "让她先认出那柄伞，再认出拿伞的人。"},
    {"title": "放过这班船", "detail": "她把票折好，任由汽笛响过。"},
]


class Fixture(BaseHTTPRequestHandler):
    def do_POST(self):
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        request = json.loads(data["messages"][-1]["content"])
        self.server.requests.append(request)
        count = request.get("choiceCount", 3)
        choices = VERSIONS[:count]
        edit = {"line": 1, "original": FIRST, "replacement": choices[0][2], "title": choices[0][0],
                "reason": choices[0][1], "alternatives": [
                    {"title": t, "reason": r, "text": s} for t, r, s in choices[1:]]}
        value = {"reply": "试着让雨声说话。", "version": request["version"], "edits": [edit], "ideas": []}
        if "下一场" in request["author"]:
            value.update(reply="可以从她的决定入手。", ideas=IDEAS)
            # Deliberately leave an edit in a discussion response.
        if "过期" in request["author"]:
            value["version"] = "expired"
        if "长方案" in request["author"]:
            value["ideas"] = [{"title": "长方案", "detail": "候" * 6100}, *IDEAS[1:]]
        if "旧格式" in request["author"]:
            value["edits"] = [{k: edit[k] for k in ("line", "original", "replacement")}]
        if "两处" in request["author"]:
            value["edits"].append({"line": 5, "original": THIRD, "replacement": "她守着窗。", "title": "收紧",
                                  "reason": "省掉一个动词。", "alternatives": [
                                      {"title": "迟疑", "reason": "留一个停顿。", "text": "她在窗前站了站，没走。"},
                                      {"title": "侧写", "reason": "用物件交代等待。", "text": "窗台上，她的茶已经凉了。"}
                                  ]})
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        payload = json.dumps(value, ensure_ascii=False)
        for i in range(0, len(payload), 16):
            chunk = {"choices": [{"delta": {"content": payload[i:i + 16]}}]}
            self.wfile.write(("data: " + json.dumps(chunk) + "\n\n").encode())
            self.wfile.flush()
            if i == 32 and not self.server.release.wait(timeout=12):
                raise TimeoutError("The test did not release the stream")
        self.wfile.write(b"data: [DONE]\n\n")


def exercise(page, url, home, fixture):
    changes, proposed, decisions = [], [], []

    def track_write(req):
        if req.url == url + "api/save":
            changes.extend(req.post_data_json["changes"])

    def record_plugin(route):
        event = route.request.post_data_json["event"]
        if event["type"] == "suggestion.proposed":
            proposed.append(event)
        if event["type"] == "suggestion.decided":
            decisions.append(event)
        route.fulfill(json={"ok": True, "delivered": 1})

    page.on("request", track_write)
    # Capture events for an opted-in test plugin. No plugin or real user grant is installed.
    project_id = sha256(str(home / "雾港来信").encode()).hexdigest()
    page.route("**/api/plugins/list", lambda route: route.fulfill(json={"apiVersion": 1, "plugins": [{
        "enabled": True, "compatible": True, "manifest": {}, "projectGrants": {project_id: {"subscribe": True}},
        "grantedPermissions": ["editing.subscribe", "suggestions.read"]
    }]}))
    page.route("**/api/plugins/event", record_plugin)

    def setup():
        page.goto(url)
        page.wait_for_load_state("networkidle")
        expect(page.locator(".book")).to_contain_text("示例")
        expect(page.locator(".book")).to_have_attribute("title", str(home / "雾港来信"))
        if button(page, "关闭").is_visible():
            button(page, "关闭").click()
        read_required(page)
        button(page, "设置").click()
        button(page, "自定义 API").click()
        page.get_by_label("服务地址").fill("http://127.0.0.1:" + str(fixture.server_port) + "/v1")
        page.get_by_label("模型名称").fill("本地测试")
        page.get_by_role("dialog").get_by_role("checkbox").check()
        button(page, "使用自定义 API").click()
        expect(page.locator(".connection.custom")).to_be_visible()

    def send(prompt):
        page.get_by_label("给 AI 的请求").fill(prompt)
        button(page, "发送").click()
        expect(page.locator("article").last).to_contain_text(prompt)

    def check_saved(text):
        expect(page.locator(".save")).to_have_text("已保存")
        assert path.read_text() == text, path.read_text()

    setup()
    path = home / "雾港来信" / "正文" / "第一章 退潮以前.md"
    assert path.is_file()
    write(page, path)
    quantity = page.get_by_label("方案数量", exact=True)
    expect(quantity).to_have_value("3")
    select(page, FIRST)
    button(page, "润色文段").click()
    assert not fixture.requests
    button(page, "发送").click()
    expect(page.locator(".reply")).to_contain_text("试着让雨声")
    expect(page.locator(".proposal")).to_have_count(0)
    end(page, THIRD)
    page.keyboard.insert_text("门开了。")
    latest = STORY + "门开了。"
    check_saved(latest)
    fixture.release.set()
    proposal = page.locator(".proposal")
    expect(proposal).to_have_text(VERSIONS[0][2])
    assert len(fixture.requests) == 1
    assert fixture.requests[0]["selection"] == FIRST and fixture.requests[0]["choiceCount"] == 3
    expect(page.locator(".review.pending")).to_have_count(1)
    page.locator(".review.pending").get_by_role("button", name="听觉").click()
    expect(proposal).to_have_text(VERSIONS[1][2])
    check_saved(latest)
    expect(page.locator(".review.pending").get_by_role("button", name="听觉")).to_have_attribute("aria-pressed", "true")
    page.screenshot(path=RESULTS / "choice-edit.png", animations="disabled")
    button(page, "审阅修改").click()
    dialog = page.get_by_role("dialog")
    expect(dialog).to_contain_text("用雨声托出静。")
    dialog.get_by_role("button", name="动作").click()
    button(page, "关闭").click()
    expect(proposal).to_have_text(VERSIONS[2][2])
    button(page, "接受").click()
    revised = latest.replace(FIRST, VERSIONS[2][2])
    check_saved(revised)
    first_options = proposed[0]["reviews"]
    assert [r["replacement"] for r in first_options] == [v[2] for v in VERSIONS[:3]]
    assert len({r["id"] for r in first_options}) == 3
    assert changes[-1]["proposal"] == first_options[2]["id"] == decisions[-1]["suggestionId"]
    assert decisions[-1]["decision"] == "accepted"
    assert not any(d["decision"] == "rejected" for d in decisions)
    expect(page.locator(".review.accepted")).to_have_count(1)
    expect(proposal).to_have_count(0)
    button(page, "撤销 ⌘Z").click()
    check_saved(latest)
    button(page, "重做 ⇧⌘Z").click()
    check_saved(revised)
    button(page, "撤销 ⌘Z").click()
    check_saved(latest)

    quantity.select_option("5")
    send("再润色第一句。")
    expect(proposal).to_have_text(VERSIONS[0][2])
    page.locator(".review.pending").get_by_role("button", name="短句").click()
    expect(proposal).to_have_text(VERSIONS[4][2])
    setup()
    expect(quantity).to_have_value("5")
    expect(proposal).to_have_text(VERSIONS[4][2])
    button(page, "拒绝").click()
    expect(proposal).to_have_count(0)
    check_saved(latest)
    assert decisions[-1]["decision"] == "rejected"
    assert decisions[-1]["afterText"] == FIRST
    assert decisions[-1]["suggestionId"] == proposed[-1]["reviews"][4]["id"]
    assert len(fixture.requests) == 2

    quantity.select_option("3")
    page.get_by_label("协作方式").select_option("advice")
    send("下一场怎么写？只给我建议。")
    article = page.locator("article").last
    expect(article).to_contain_text("延迟相认")
    expect(article.locator(".review")).to_have_count(0)
    expect(proposal).to_have_count(0)
    check_saved(latest)
    page.screenshot(path=RESULTS / "choice-ideas.png")
    article.get_by_role("button", name="存为作者决定").nth(1).click()
    expect(dialog.get_by_label("记忆内容")).to_have_value(IDEAS[1]["detail"])
    button(page, "关闭").click()
    draft = page.get_by_label("给 AI 的请求")
    draft.fill("保留这句。")
    article.get_by_role("button", name="沿这个方向继续").nth(1).click()
    assert "保留这句。" in draft.input_value() and "延迟相认" in draft.input_value()
    assert len(fixture.requests) == 3

    page.get_by_label("协作方式").select_option("direct")
    send("润色第一段，直接改。")
    expect(article.locator(".review.accepted")).to_have_count(1)
    check_saved(latest.replace(FIRST, VERSIONS[0][2]))
    article.locator(".review-title").click()
    expect(article.locator(".other-versions summary")).to_have_count(2)
    article.locator(".other-versions summary").first.click()
    expect(article.locator(".other-versions")).to_contain_text(VERSIONS[1][2])
    check_saved(latest.replace(FIRST, VERSIONS[0][2]))
    button(page, "撤销 ⌘Z").click()
    check_saved(latest)
    page.get_by_label("协作方式").select_option("suggest")
    quantity.select_option("1")
    send("旧格式，只改一处。")
    expect(proposal).to_have_text(VERSIONS[0][2])
    assert fixture.requests[-1]["choiceCount"] == 1
    button(page, "拒绝").click()
    check_saved(latest)

    quantity.select_option("3")
    fixture.release.clear()
    send("检查同段冲突。")
    expect(article.locator(".reply")).to_contain_text("试着让雨声")
    end(page, FIRST)
    page.keyboard.insert_text("他来了。")
    concurrent = latest.replace(FIRST, FIRST + "他来了。")
    check_saved(concurrent)
    fixture.release.set()
    conflict = article.locator(".review.conflict")
    expect(conflict).to_be_visible()
    conflict.get_by_role("button", name="听觉").click()
    expect(conflict).to_contain_text("用雨声托出静。")
    expect(conflict.get_by_role("button", name="接受")).to_have_count(0)
    check_saved(concurrent)
    assert len(fixture.requests) == 6
    page.screenshot(path=RESULTS / "choice-conflict.png", animations="disabled")
    button(page, "审阅修改").click()
    dialog.get_by_role("button", name="保留我的版本").click()
    expect(dialog).to_contain_text("暂时没有待处理")
    button(page, "关闭").click()
    assert decisions[-1]["decision"] == "conflict"
    assert decisions[-1]["suggestionId"] == proposed[-1]["reviews"][1]["id"]
    check_saved(concurrent)

    quantity.select_option("5")
    button(page, "新对话").click()
    dialog.get_by_label("对话名称").fill("对白")
    button(page, "创建对话").click()
    expect(quantity).to_have_value("3")
    draft.fill("旧格式，换个角度。")
    page.locator(".context-link").click()
    button(page, "采用本次上下文").click()
    expect(page.locator(".context-link")).to_contain_text("已核对")
    quantity.select_option("5")
    expect(page.locator(".context-link")).to_contain_text("预览已过期")
    button(page, "发送").click()
    expect(dialog).to_contain_text("创作方案数量")
    assert len(fixture.requests) == 6
    button(page, "采用本次上下文").click()
    send("旧格式，换个角度。")
    expect(article).to_contain_text("本次方案少于 5 个")
    button(page, "补充思路").click()
    assert "只讨论" in draft.input_value()
    assert len(fixture.requests) == 7
    button(page, "拒绝").click()
    quantity.select_option("1")
    button(page, "切换对话").click()
    dialog.get_by_text("主对话", exact=True).click()
    expect(quantity).to_have_value("5")
    check_saved(concurrent)

    button(page, "剧本").click()
    expect(button(page, "剧本")).to_have_attribute("aria-pressed", "true")
    read_required(page)
    expect(quantity).to_have_value("3")
    send("两处都按剧本节奏改写。")
    expect(article.locator(".review.pending")).to_have_count(2)
    assert "电视剧" in fixture.requests[-1]["genre"]
    article.get_by_role("button", name="听觉").click()
    article.get_by_role("button", name="侧写").click()
    expect(proposal).to_have_text([VERSIONS[1][2], "窗台上，她的茶已经凉了。"])
    article.get_by_role("button", name="全部接受 (2)").click()
    expect(article.locator(".review.accepted")).to_have_count(2)
    expected = concurrent.replace(FIRST, VERSIONS[1][2]).replace(THIRD, "窗台上，她的茶已经凉了。")
    check_saved(expected)
    assert len(fixture.requests) == 8
    selected_id = changes[-1]["proposal"]
    assert selected_id == next(r["id"] for r in proposed[-1]["reviews"] if r["replacement"] == "窗台上，她的茶已经凉了。")

    page.get_by_label("协作方式").select_option("advice")
    send("讨论下一场，过期回复测试。")
    expect(article).to_contain_text("仅供对照")
    expect(article.get_by_role("button", name="基于最新正文重试")).to_be_visible()
    expect(article.locator(".idea-actions")).to_have_count(0)
    send("讨论下一场，长方案测试。")
    article.get_by_role("button", name="存为作者决定").first.click()
    expect(dialog).to_contain_text("精简至 6000 字符")
    expect(button(page, "确认记忆")).to_be_disabled()
    expect(button(page, "留待核对")).to_be_disabled()
    dialog.get_by_label("记忆内容").fill("只留下已确认的细节。")
    expect(button(page, "确认记忆")).to_be_enabled()
    button(page, "关闭").click()

    # The editor retains its undo stack when changing the model, the chat does not.
    button(page, "设置").click()
    dialog.get_by_label("模型名称").fill("另一台本地测试模型")
    dialog.get_by_role("checkbox").check()
    button(page, "使用自定义 API").click()
    expect(page.locator(".entries article")).to_have_count(0)
    button(page, "撤销 ⌘Z").click()
    check_saved(concurrent.replace(FIRST, VERSIONS[1][2]))
    assert changes[-1]["proposal"] == selected_id == decisions[-1]["suggestionId"]
    assert decisions[-1]["decision"] == "undone"
    button(page, "重做 ⇧⌘Z").click()
    check_saved(expected)
    assert changes[-1]["proposal"] == selected_id == decisions[-1]["suggestionId"]
    assert decisions[-1]["decision"] == "redone"
    assert len(fixture.requests) == 10
    print("PASS local SSE, variants, one request, concurrent edits, review, undo/redo, reload, advice, direct and conflict")


if __name__ == "__main__":
    with isolated_editor("choices") as context, ThreadingHTTPServer(("127.0.0.1", 0), Fixture) as fixture:
        fixture.requests = []
        fixture.release = Event()
        thread = Thread(target=fixture.serve_forever, daemon=True)
        thread.start()
        try:
            exercise(*context, fixture)
        finally:
            fixture.release.set()
            fixture.shutdown()
            thread.join()

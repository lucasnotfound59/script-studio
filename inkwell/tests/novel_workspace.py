"""New editing controls, independent bios, strict reading, prompt injection and parallel review."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread, Event
from uuid import uuid4
import json

from playwright.sync_api import expect
from browser_support import browser_test, button, chapter, read_required, end, select, write, RESULTS, FIRST, SECOND, THIRD, STORY

requests = {}
ready = {name: Event() for name in ["润色测试", "剧情测试", "后台测试", "交叉甲", "交叉乙"]}
release = {name: Event() for name in ready}


class LocalWriter(BaseHTTPRequestHandler):
    def do_POST(self):
        raw = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        data = json.loads(raw["messages"][-1]["content"])
        name = data["author"]
        requests[name] = data
        ready[name].set()
        assert release[name].wait(40)
        change = {"line": data["selectionLine"], "original": data["selection"], "replacement": name + "的修订。"}
        answer = {"version": data["version"], "reply": name + "的回复", "edits": [change]}
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps({"choices": [{"message": {"content": json.dumps(answer)}}]}).encode())


def start_chat(page, name, role):
    button(page, "新对话").click()
    page.get_by_label("对话名称").fill(name)
    page.get_by_label("分工说明").fill(role)
    button(page, "创建对话").click()
    expect(button(page, "切换对话")).to_contain_text(name)


def switch(page, name):
    button(page, "切换对话").click()
    page.locator(".dialogue-row strong").get_by_text(name, exact=True).first.click()
    expect(button(page, "切换对话")).to_contain_text(name)


def request(page, name, text):
    select(page, text)
    page.get_by_label("给 AI 的请求").fill(name)
    button(page, "发送").click()
    assert ready[name].wait(10), "Server did not see " + name


def finish(page, name):
    release[name].set()
    expect(page.locator("article .reply").last).to_have_text(name + "的回复")


def run(page, host):
    path = chapter(page)
    people = ["人物" + uuid4().hex[:5], "人物" + uuid4().hex[:5]]
    for i, name in enumerate(people):
        button(page, "新建人物小传").click()
        page.get_by_label("人物名", exact=True).fill(name)
        expect(page.get_by_label("人物代号（拼音大写）")).to_have_count(0)
        button(page, "新建").click()
        expect(page.locator(".cm-content")).to_contain_text("欲望与困境")
        bio = path.parent.parent / "人物" / (name + ".md")
        write(page, bio, "# " + name + "\n\n## 身份与来历\n" + ("渡船邮差" if i == 0 else "木匠"))
    assert "木匠" not in (path.parent.parent / "人物" / (people[0] + ".md")).read_text()
    page.locator(".file-row").filter(has_text=path.stem).click()
    expect(page.locator(".cm-content")).to_have_attribute("contenteditable", "false")
    expect(button(page, "发送")).to_be_disabled()
    button(page, "查看必读").click()
    expect(page.locator(".reader-layout")).to_contain_text(people[0])
    page.screenshot(path=RESULTS / "reading.png")
    button(page, "关闭").click()
    read_required(page)
    page.locator(".file-row").filter(has_text=people[0]).click()
    expect(page.locator(".cm-content")).to_contain_text("渡船邮差")
    end(page, "渡船邮差")
    page.keyboard.insert_text("，习惯带伞。")
    expect(page.locator(".save")).to_have_text("已保存")
    page.locator(".file-row").filter(has_text=path.stem).click()
    expect(button(page, "查看必读")).to_be_visible()
    read_required(page)
    print("PASS two independent character files and revision-bound prerequisite reading")

    button(page, "写作设置").click()
    page.get_by_label("提示词内容").fill("本书用短句，暗号为河岸。")
    button(page, "保存写作设置").click()
    expect(page.get_by_role("dialog")).to_have_count(0)
    button(page, "排版").click()
    page.get_by_label("正文字体").select_option("kai")
    page.get_by_label("字号", exact=True).fill("22")
    page.get_by_label("小说首行缩进").check()
    button(page, "完成").click()
    expect(page.locator(".cm-content")).to_have_css("font-size", "22px")
    assert path.read_text() == STORY
    select(page, FIRST)
    button(page, "更多格式").click()
    button(page, "删除线").click()
    expect(page.locator(".save")).to_have_text("已保存")
    assert path.read_text().startswith("~~" + FIRST + "~~")
    button(page, "撤销 ⌘Z").click()
    expect(page.locator(".save")).to_have_text("已保存")
    assert path.read_text() == STORY
    print("PASS typography is separate from Markdown, formatting and undo")

    button(page, "设置").click()
    button(page, "自定义 API").click()
    page.get_by_label("服务地址").fill(host + "/v1")
    page.get_by_label("模型名称").fill("local-writer")
    page.get_by_role("checkbox").check()
    button(page, "使用自定义 API").click()
    start_chat(page, "文笔", "只管语气")
    request(page, "润色测试", FIRST)
    start_chat(page, "逻辑", "核实前后情节")
    request(page, "剧情测试", SECOND)
    assert "暗号为河岸" in requests["剧情测试"]["writingRules"]
    assert requests["润色测试"]["assignment"] == "只管语气"
    assert requests["剧情测试"]["assignment"] == "核实前后情节"
    assert any("习惯带伞" in d["text"] for d in requests["润色测试"]["requiredDocuments"])
    end(page, THIRD)
    page.keyboard.insert_text("我在第三段续写。")
    finish(page, "剧情测试")
    button(page, "接受").click()
    expect(page.locator(".review.accepted")).to_have_count(1)
    switch(page, "文笔")
    finish(page, "润色测试")
    button(page, "接受").click()
    expect(page.locator(".save")).to_have_text("已保存")
    expected = STORY.replace(FIRST, "润色测试的修订。").replace(SECOND, "剧情测试的修订。") + "我在第三段续写。"
    assert path.read_text() == expected, path.read_text()
    print("PASS concurrent conversations, prompt injection, per-role routing and independent selection mapping")
    button(page, "审阅修改").click()
    button(page, "AI").click()
    expect(page.locator(".timeline .snapshots")).to_contain_text("文笔")
    expect(page.locator(".timeline .snapshots")).to_contain_text("逻辑")
    expect(page.locator(".delta.added")).to_have_count(1)
    page.screenshot(path=RESULTS / "diff.png")
    button(page, "我").click()
    expect(page.locator(".delta.added")).to_contain_text("我在第三段续写。")
    button(page, "版本对比").click()
    expect(page.locator(".delta.added").first).to_be_visible()
    button(page, "关闭").click()
    print("PASS trace separates author from two AI sessions even within a save; version comparison")

    current = "润色测试的修订。"
    request(page, "交叉甲", current)
    switch(page, "逻辑")
    request(page, "交叉乙", current)
    finish(page, "交叉乙")
    button(page, "接受").click()
    expect(page.locator(".review.accepted")).to_have_count(2)
    switch(page, "文笔")
    finish(page, "交叉甲")
    expect(page.locator(".review.conflict")).to_have_count(1)
    expect(page.locator(".save")).to_have_text("已保存")
    assert path.read_text().startswith("交叉乙的修订。")
    button(page, "保留我的版本").click()
    print("PASS concurrent agents editing one paragraph produce a conflict")

    request(page, "后台测试", "交叉乙的修订。")
    page.locator(".file-row").filter(has_text=people[1]).click()
    expect(page.locator(".cm-content")).to_contain_text("木匠")
    release["后台测试"].set()
    expect(page.locator(".toast")).to_contain_text("协作回复已就绪")
    page.locator(".file-row").filter(has_text=path.stem).click()
    expect(page.locator(".review.pending .plus")).to_have_text("后台测试的修订。")
    button(page, "切换对话").click()
    page.screenshot(path=RESULTS / "chats.png")
    button(page, "关闭").click()
    print("PASS background job completes in its own chapter, reviews persist")


with ThreadingHTTPServer(("127.0.0.1", 0), LocalWriter) as fixture:
    thread = Thread(target=fixture.serve_forever, daemon=True)
    thread.start()
    try:
        with browser_test("workspace") as page:
            page.set_default_timeout(6600)
            run(page, "http://127.0.0.1:" + str(fixture.server_address[1]))
    finally:
        for gate in release.values():
            gate.set()
        fixture.shutdown()
        thread.join()

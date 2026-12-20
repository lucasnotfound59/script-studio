"""Two real subscribed threads work on different passages. Explicit opt-in only."""
import json
from playwright.sync_api import expect
from browser_support import browser_test, button, chapter, select, end, FIRST, SECOND, THIRD, STORY, URL, RESULTS


def chat(page, name, role):
    button(page, "新对话").click()
    page.get_by_label("对话名称").fill(name)
    page.get_by_label("分工说明").fill(role)
    button(page, "创建对话").click()
    expect(button(page, "切换对话")).to_contain_text(name)


def ask(page, original, prompt):
    select(page, original)
    page.get_by_label("给 AI 的请求").fill(prompt)
    button(page, "发送").click()
    expect(button(page, "停止生成")).to_be_visible()


def switch(page, name):
    button(page, "切换对话").click()
    page.locator(".dialogue-row strong").get_by_text(name, exact=True).first.click()
    expect(button(page, "切换对话")).to_contain_text(name)


with browser_test("multi-real") as page:
    expect(page.locator(".connection.online")).to_be_visible(timeout=20000)
    button(page, "写作设置").click()
    button(page, "恢复本项默认").click()
    button(page, "保存写作设置").click()
    expect(page.get_by_role("dialog")).to_have_count(0)
    path = chapter(page)
    responses = []
    outgoing = []
    page.on("response", lambda r: responses.append(r) if r.url == URL + "api/chat" else None)
    page.on("request", lambda r: outgoing.append(r.post_data_json) if r.url == URL + "api/chat" else None)

    chat(page, "环境描写", "你负责环境描写。用雨点声表现寂静。")
    ask(page, FIRST, "只替换选中的整句，保留码头与雨。给一条建议，用两句话解释为何这样写。")
    chat(page, "叙事节奏", "你只负责时间和节奏，时刻要用中文。")
    ask(page, SECOND, "只替换选中的整句，保留候船室和九点。给一条建议，解释改动。")
    expect(button(page, "切换对话")).to_contain_text("另有")
    end(page, THIRD)
    page.keyboard.insert_text("她抬头看了看窗外。")
    expect(page.locator(".proposal")).to_have_count(2, timeout=160000)
    assert len(responses) == 2 and len(outgoing) == 2
    assert outgoing[0]["conversation"] != outgoing[1]["conversation"]
    assert all(req["provider"] == "codex" and "custom" not in req for req in outgoing)
    events = [[json.loads(s) for s in r.body().splitlines()] for r in responses]
    for turn in events:
        result = turn[-1]
        assert result["type"] == "result" and result["deltas"] > 1
        assert any(e["type"] == "context" and "资料/故事大纲.md" in e["docs"] for e in turn)
        print("PASS real Codex", result["model"], "deltas", result["deltas"], "stage context attached")
    second = page.locator(".review.pending .plus").inner_text()
    button(page, "接受").click()
    expect(page.locator(".review.accepted")).to_be_visible()
    switch(page, "环境描写")
    first = page.locator(".review.pending .plus").inner_text()
    button(page, "接受").click()
    expect(page.locator(".review.accepted")).to_be_visible()
    expect(page.locator(".save")).to_have_text("已保存")
    assert path.read_text() == STORY.replace(FIRST, first).replace(SECOND, second) + "她抬头看了看窗外。"
    button(page, "审阅修改").click()
    expect(page.locator(".timeline .snapshots")).to_contain_text("环境描写")
    expect(page.locator(".timeline .snapshots")).to_contain_text("叙事节奏")
    expect(page.locator(".timeline .snapshots")).to_contain_text("我")
    page.screenshot(path=RESULTS / "real-multi-review.png")
    button(page, "关闭").click()
    page.reload()
    page.wait_for_load_state("networkidle")
    expect(button(page, "切换对话")).to_contain_text("环境描写")
    switch(page, "叙事节奏")
    expect(page.locator(".review.accepted")).to_be_visible()
    print("PASS two actual parallel threads, both replacements and third-paragraph typing preserved, log attribution after reload")

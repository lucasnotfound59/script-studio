"""Real subscription only. Run explicitly, never as part of npm test."""
import json
from playwright.sync_api import expect
from browser_support import browser_test, button, chapter, end, select, line, RESULTS, URL, FIRST, THIRD, STORY, POLISH


def send(page, prompt=POLISH):
    page.get_by_label("给 AI 的请求").fill(prompt)
    button(page, "发送").click()
    expect(button(page, "停止生成")).to_be_visible()


def settled(page, responses):
    expect(button(page, "停止生成")).to_have_count(0, timeout=150000)
    response = responses[-1]
    body = response.request.post_data_json
    assert body["provider"] == "codex" and "custom" not in body
    events = [json.loads(raw) for raw in response.body().splitlines()]
    end_event = events[-1]
    assert end_event["type"] == "result", end_event
    assert end_event["deltas"] > 1
    previews = [e for e in events if e["type"] == "preview"]
    assert len(previews) > 1
    print("Real turn", end_event["model"], "deltas", end_event["deltas"], "previews", len(previews), flush=True)
    return end_event["answer"], events


with browser_test("collaboration") as page:
    expect(page.locator(".connection.online")).to_be_visible(timeout=15000)
    path = chapter(page)
    responses = []
    page.on("response", lambda r: responses.append(r) if r.url == URL + "api/chat" else None)
    select(page, FIRST)
    send(page, POLISH + "这轮的暗号是青檐，请记住，不用在这条回复中写出来。")
    end(page, THIRD)
    page.keyboard.insert_text("潮水慢慢上涨。")
    expect(button(page, "停止生成")).to_be_visible()
    answer, _ = settled(page, responses)
    expect(page.locator(".proposal")).to_have_count(1)
    proposed = page.locator(".proposal").inner_text()
    assert proposed == answer["edits"][0]["replacement"] and proposed != FIRST
    expected = STORY + "潮水慢慢上涨。"
    assert path.read_text() == expected
    print("PASS writing third paragraph while Codex polished first; original pending", flush=True)
    page.screenshot(path=RESULTS / "suggestion.png")
    button(page, "接受").click()
    expect(page.locator(".after-edit")).to_have_text(proposed)
    expect(page.locator(".save")).to_have_text("已保存")
    assert path.read_text() == expected.replace(FIRST, proposed)
    button(page, "撤销 ⌘Z").click()
    expect(page.locator(".save")).to_have_text("已保存")
    assert path.read_text() == expected
    expect(page.locator(".review.undone")).to_have_count(1)
    button(page, "重做 ⇧⌘Z").click()
    expect(page.locator(".save")).to_have_text("已保存")
    assert path.read_text() == expected.replace(FIRST, proposed)
    button(page, "撤销 ⌘Z").click()
    expect(page.locator(".save")).to_have_text("已保存")
    assert path.read_text() == expected
    button(page, "版本历史").click()
    expect(page.locator(".snapshots")).to_contain_text("AI修改前")
    expect(page.locator(".reading")).to_contain_text("潮水慢慢上涨。")
    button(page, "关闭").click()
    print("PASS accept / undo / redo isolated to AI transaction; pre-edit snapshot includes latest typing", flush=True)

    select(page, FIRST)
    send(page, POLISH + "换一种写法。")
    settled(page, responses)
    button(page, "拒绝").click()
    expect(page.locator(".review.rejected")).to_have_count(1)
    expect(page.locator(".proposal")).to_have_count(0)
    assert path.read_text() == expected
    print("PASS reject without modifying manuscript", flush=True)

    page.get_by_label("协作方式").select_option("direct")
    select(page, FIRST)
    send(page, POLISH + "再试一次，用具体细节表现寂静。")
    end(page, FIRST)
    page.keyboard.insert_text("我加了一句。")
    expect(button(page, "停止生成")).to_be_visible()
    answer, _ = settled(page, responses)
    expect(page.locator(".review.conflict")).to_have_count(1)
    expect(page.locator(".review.conflict")).to_contain_text("我加了一句。")
    expect(page.locator(".review.conflict .plus")).to_have_text(answer["edits"][0]["replacement"])
    expected = expected.replace(FIRST, FIRST + "我加了一句。")
    assert path.read_text() == expected
    page.screenshot(path=RESULTS / "conflict.png")
    button(page, "保留我的版本").click()
    print("PASS real same-paragraph conflict preserves both versions, blocks direct replacement", flush=True)

    select(page, FIRST + "我加了一句。")
    send(page, "把选中整段合成一个简洁的句子，保留码头和雨的意象。给一个替换。")
    end(page, THIRD)
    page.keyboard.insert_text("她握紧船票。")
    expect(button(page, "停止生成")).to_be_visible()
    answer, _ = settled(page, responses)
    expect(page.locator(".save")).to_have_text("已保存")
    expected = expected.replace(answer["edits"][0]["original"], answer["edits"][0]["replacement"]) + "她握紧船票。"
    assert path.read_text() == expected
    page.keyboard.insert_text("远处传来汽笛。")
    expect(page.locator(".save")).to_have_text("已保存")
    expected += "远处传来汽笛。"
    assert path.read_text() == expected
    print("PASS direct edit, latest paragraph preserved, caret retained", flush=True)

    button(page, "设置").click()
    button(page, "断开本编辑器的 Codex").click()
    expect(button(page, "重新连接")).to_be_visible()
    button(page, "关闭").click()
    page.reload()
    page.wait_for_load_state("networkidle")
    expect(page.locator(".entries article")).to_have_count(4)
    button(page, "引用资料").click()
    expect(page.locator(".automatic")).to_contain_text("故事大纲")
    page.get_by_label("正文/第二章 无人投递.md").check()
    button(page, "确定引用 1 份").click()
    page.get_by_label("协作方式").select_option("advice")
    page.get_by_label("给 AI 的请求").fill("请依次告诉我第一轮约好的暗号、当前文稿最后的四个汉字，以及大纲里信件的数量。只回答，不修改。")
    end(page, THIRD)
    page.keyboard.insert_text("白帆远去。")
    button(page, "发送").click()
    expect(button(page, "停止生成")).to_be_visible()
    assert not path.read_text().endswith("白帆远去。"), "The draft should still be unsaved at request time"
    answer, events = settled(page, responses)
    assert any(e.get("message") == "正在恢复上次对话…" for e in events)
    assert "青檐" in answer["reply"] and "白帆远去" in answer["reply"]
    assert "三十七" in answer["reply"] or "37" in answer["reply"]
    assert not answer["edits"]
    assert path.read_text() == expected + "白帆远去。"
    print("PASS thread/resume after closing child, transcript, references, unsaved text and advice-only", answer["reply"], flush=True)

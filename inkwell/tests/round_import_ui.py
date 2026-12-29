"""Round-trip original skill files, without writing to them or connecting to AI."""
from pathlib import Path
import json
import os
import subprocess

from playwright.sync_api import expect
from browser_support import RESULTS, button, read_required, write, STORY
from isolated_browser import isolated_editor

NAME = "ch04-s02"
PLAN = "让她晚一点才知道信是谁寄的。"
OPEN = "  天快亮了，她才等到第一班船。"
DRAFT = "她没有上船。\n\n船夫把绳子解开。"
QUOTE = "她没有上船。"
OLD = ["  她把船票折好。  ", "她侧过身，让后面的人先走。", "“我等下一趟。”"]


def seed(book):
    # Run the user's actual scene.py only if a test tool is explicitly provided.
    # Default CI uses the same public JSON structure in a fresh demo project.
    folder = book / ".fiction-cowrite" / NAME
    tool = os.environ.get("INKWELL_TEST_SCENE_TOOL")
    if tool:
        states = []
        def run(action, payload):
            command = ["python3", "-I", "-B", str(Path(tool).resolve(strict=True)), NAME, action, str(len(states))]
            states.append(json.loads(subprocess.check_output(command, input=json.dumps(payload).encode(), cwd=book)))
        run("start", {"brief":"码头，第一班船。"})
        run("direct", {"kind":"plan", "text":PLAN})
        run("direct", {"kind":"prose", "text":OPEN})
        run("offer", {"kind":"prose", "focus":"下一段", "options":[
            {"text":"候选甲。", "effect":"提速"}, {"text":"候选乙。", "effect":"留白"}]})
        run("draft", {"focus":"调整拒绝的方式", "draft":DRAFT, "local":OLD, "points":["保留沉默，或让她开口。"],
                      "next":"留住最后一句", "feedback":"要更像她自己。"})
        return folder, states[-1]
    folder.mkdir(parents=True)
    state = {"scene":NAME,"rev":4,"brief":"码头，第一班船。","confirmed":[
        {"kind":"plan","round":2,"choice":"author","text":PLAN},
        {"kind":"prose","round":3,"choice":"author","text":OPEN}
    ], "pending":{"kind":"prose","focus":"下一段","options":{
        "1":{"text":"候选甲。","effect":"提速"}, "2":{"text":"候选乙。","effect":"留白"}}}}
    (folder/"00000004.json").write_text(json.dumps({"state":state,"action":"offer"}))
    state = {**state,"rev":5,"next":"留住最后一句","pending":{
        "kind":"prose","focus":"调整拒绝的方式","draft":DRAFT,"options":{},"source_round":4,
        "local":{str(i+1):v for i,v in enumerate(OLD)},"points":["保留沉默，或让她开口。"]}}
    (folder/"00000005.json").write_text(json.dumps({"state":state,"action":"draft","feedback":"要更像她自己。"}))
    return folder, state


def exercise(page,url,home):
    project = home / "雾港来信"
    manuscript = project / "正文" / "第一章 退潮以前.md"
    requests = []
    def guard(route):
        if route.request.url.endswith(("/api/chat","/api/handoff","/api/script-read")):
            requests.append("unexpected model request")
            return route.abort()
        route.fallback()
    page.route(url + "api/*",guard)
    page.goto(url)
    page.wait_for_load_state("networkidle")
    expect(page.locator(".book")).to_have_attribute("title",str(project))
    if button(page,"关闭").is_visible(): button(page,"关闭").click()
    read_required(page)
    write(page,manuscript)
    parent = project / ".fiction-cowrite"
    button(page,"共写一场").click()
    panel = page.locator(".scene-panel")
    panel.get_by_text("盲选与存档",exact=True).click()
    panel.get_by_label("本场临时试写，不保存共写记录").check()
    button(page,"自己起笔").click()
    manual = page.get_by_label("自写或拼合内容")
    manual.fill("  一份仅在本窗口保留的临时稿。")
    button(page,"确认这一段").click()
    button(page,"拼成试读稿").click()
    trial = page.get_by_label("场景试读稿",exact=True)
    expect(trial).to_have_value("  一份仅在本窗口保留的临时稿。")
    button(page,"第二章 无人投递").click()
    expect(page.locator(".cm-content")).to_contain_text("雨很大")
    expect(trial).to_be_visible()
    assert not parent.exists()
    button(page,"场景记录").click()
    button(page,"留下继续").click()
    button(page,"场景记录").click()
    button(page,"放弃并离开").click()
    expect(button(page,"接续存档")).to_be_visible()
    assert not parent.exists()

    folder, expected = seed(project)
    old = {path:path.read_bytes() for path in folder.glob("*.json")}
    button(page,"接续存档").click()
    dialog = page.get_by_role("dialog",name="接续存档",exact=True)
    selector = dialog.get_by_label("选择存档场景")
    expect(selector.locator("option")).to_have_count(2)
    selector.select_option(NAME)
    expect(dialog).to_contain_text("留住最后一句")
    expect(dialog).to_contain_text("要更像她自己。")
    expect(dialog).to_contain_text(PLAN)
    expect(dialog).to_contain_text("接自第 4 轮")
    expect(button(dialog,"另存并接续")).to_be_disabled()
    button(dialog,"上一轮").click()
    expect(dialog).to_contain_text("候选甲。")
    button(dialog,"最新一轮").click()
    expect(dialog).to_contain_text("留住最后一句")
    page.screenshot(path=RESULTS/"skill-archive.png",animations="disabled")
    assert len(list(parent.glob("*/"))) == 1 and manuscript.read_text() == STORY
    dialog.get_by_label("接在当前章末",exact=True).check()
    button(dialog,"另存并接续").click()
    work = page.get_by_label("接续的试读正文")
    expect(work).to_have_value(DRAFT)
    expect(button(page,"恢复局部盲选")).to_be_disabled()
    # The skill records candidate text but no verified original range.
    work.scroll_into_view_if_needed()
    box = work.bounding_box()
    x, y = box["x"] + 13, box["y"] + 25
    page.mouse.move(x,y)
    page.mouse.down()
    page.mouse.move(x + 16 * len(QUOTE),y, steps=12)
    page.mouse.up()
    selection = work.evaluate("el => el.value.slice(el.selectionStart, el.selectionEnd)")
    assert selection == QUOTE, repr(selection)
    expect(panel).to_contain_text("将替换「" + QUOTE + "」")
    expect(button(page,"恢复局部盲选")).to_be_enabled()
    button(page,"恢复局部盲选").click()
    options = panel.locator(".scene-option p")
    expect(options).to_have_count(len(OLD))
    order = list(expected["pending"]["local"].values())
    assert options.all_text_contents() == order
    button(page,"用②").click()
    combined = OPEN+"\n\n"+DRAFT.replace(QUOTE,order[1])
    expect(trial).to_have_value(combined)
    assert PLAN not in combined and not requests
    button(page,"过，确认整场").click()
    button(page,"送入正文审阅").click()
    expect(page.locator(".review.pending")).to_have_count(1)
    assert manuscript.read_text() == STORY
    button(page,"接受").click()
    expect(page.locator(".save")).to_have_text("已保存")
    assert manuscript.read_text() == STORY+"\n\n"+combined
    button(page,"撤销 ⌘Z").click()
    expect(page.locator(".save")).to_have_text("已保存")
    assert manuscript.read_text() == STORY and not requests
    assert {path:path.read_bytes() for path in folder.glob("*.json")} == old
    assert len(list(parent.glob("cw-*"))) == 1 and len(list(parent.glob("iw-*"))) == 1
    if os.environ.get("INKWELL_TEST_SCENE_TOOL"):
        for branch in [*parent.glob("cw-*"), *parent.glob("iw-*")]:
            state = json.loads(subprocess.check_output(["python3","-I","-B",str(Path(os.environ["INKWELL_TEST_SCENE_TOOL"]).resolve()),
                                                        branch.name,"show"],cwd=project))
            if branch.name.startswith("cw-"):
                assert state["pending"] == expected["pending"] and state["confirmed"] == expected["confirmed"]
            else:
                assert state["pending"] is None
                assert "".join(row["text"] for row in state["confirmed"] if row["kind"]=="prose") == combined
        print("PASS actual scene.py seeded and read both kinds of new branch")
    button(page,"继续试读").click()
    button(page,"另起一场").click()
    page.locator(".cm-line").first.select_text()
    page.get_by_label("以选中的",exact=False).check()
    button(page,"自己起笔").click()
    manual.fill("我亲手写下的开头。")
    button(page,"对话").click()
    page.locator(".cm-line").last.select_text()
    button(page,"共写一场").click()
    expect(manual).to_have_value("我亲手写下的开头。")
    button(page,"确认这一段").click()
    button(page,"拼成试读稿").click()
    expect(trial).to_have_value("我亲手写下的开头。")
    button(page,"过，确认整场").click()
    button(page,"送入正文审阅").click()
    expect(page.locator(".selection-popover")).to_have_count(0)
    expect(page.locator(".selection")).to_have_attribute("title",STORY.splitlines()[-1])
    button(page,"接受").click()
    expect(page.locator(".save")).to_have_text("已保存")
    assert manuscript.read_text() == STORY.replace(STORY.splitlines()[0],"我亲手写下的开头。")
    assert not requests
    print("PASS temporary workflow, immutable import, explicit local selection, undo and hand-written target across chat")


if __name__ == "__main__":
    with isolated_editor("round-import") as session:
        exercise(*session)

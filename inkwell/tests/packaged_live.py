"""Opt-in test. One actual ChatGPT subscription turn on a disposable chapter."""
from pathlib import Path
from tempfile import TemporaryDirectory
import json
import os
import subprocess
import sys

from playwright.sync_api import expect, sync_playwright
from browser_support import button, end, select, read_required, write, FIRST, THIRD, STORY, POLISH


def collaborate(page, origin, home):
    calls, outside = [], []
    page.on("response", lambda r: calls.append(r) if r.url == origin + "api/chat" else None)
    page.on("request", lambda r: outside.append(r.url) if not r.url.startswith(origin) else None)
    page.goto(origin)
    expect(page.locator(".book")).to_contain_text("示例")
    expect(page.locator(".connection.online")).to_be_visible(timeout=80000)
    page.locator(".book").click()
    selected = Path(page.locator(".directory p").inner_text()).resolve()
    assert selected == home / "雾港来信", "Refusing to write outside the isolated test project"
    button(page, "关闭").click()
    path = selected / "正文/第一章 退潮以前.md"
    read_required(page)
    write(page, path)
    assert not calls
    select(page, FIRST)
    page.get_by_label("给 AI 的请求").fill(POLISH)
    button(page, "发送").click()
    stop = button(page, "停止生成")
    expect(stop).to_be_visible()
    end(page, THIRD)
    page.keyboard.insert_text("潮水慢慢上涨。")
    expect(stop).to_be_visible()
    expect(stop).to_have_count(0, timeout=160000)
    assert len(calls) == 1
    request = calls[0].request.post_data_json
    assert request["provider"] == "codex" and "custom" not in request
    assert request["text"] == STORY and request["selection"] == {"from": 0, "to": len(FIRST)}
    events = [json.loads(line) for line in calls[0].body().splitlines()]
    result = events[-1]
    assert result["type"] == "result", result.get("message", "Missing result")
    previews = sum(event["type"] == "preview" for event in events)
    assert result["deltas"] > 1 and previews > 1
    print("PASS ChatGPT subscription, one real turn", result["model"], result["deltas"], "deltas", previews, "previews", flush=True)
    mark = page.locator(".proposal")
    expect(mark).to_have_count(1)
    proposal = mark.inner_text()
    assert proposal == result["answer"]["edits"][0]["replacement"] and proposal != FIRST
    expected = STORY + "潮水慢慢上涨。"
    expect(page.locator(".save")).to_have_text("已保存")
    assert path.read_text() == expected
    button(page, "接受").click()
    expect(page.locator(".after-edit")).to_have_text(proposal)
    expect(page.locator(".save")).to_have_text("已保存")
    assert path.read_text() == expected.replace(FIRST, proposal)
    button(page, "撤销 ⌘Z").click()
    expect(page.locator(".save")).to_have_text("已保存")
    assert path.read_text() == expected
    assert not outside and len(calls) == 1
    print("PASS overlapping writing, accept and undo with the third paragraph preserved", flush=True)
    if os.environ.get("VERIFY_REVIEW") == "1":
        verify_review(page,path,calls,expected)
        assert not outside


def verify_review(page,path,calls,expected):
    def request(text):
        page.get_by_label("给 AI 的请求").fill(text)
        button(page,"发送").click()
        expect(button(page,"停止生成")).to_be_visible()

    def complete():
        expect(button(page,"停止生成")).to_have_count(0,timeout=160000)
        rows=[json.loads(s) for s in calls[-1].body().splitlines()]
        assert rows[-1]["type"]=="result" and rows[-1]["deltas"]>1
        assert calls[-1].request.post_data_json["provider"]=="codex"
        print("PASS subscription response",rows[-1]["model"],rows[-1]["deltas"],flush=True)
        return rows[-1]["answer"]

    button(page,"重做 ⇧⌘Z").click()
    expect(page.locator(".review.accepted")).to_have_count(1)
    expect(page.locator(".save")).to_have_text("已保存")
    button(page,"撤销 ⌘Z").click()
    expect(page.locator(".save")).to_have_text("已保存")
    select(page,FIRST)
    request(POLISH+"请换一种写法。")
    complete()
    button(page,"拒绝").click()
    expect(page.locator(".review.rejected")).to_have_count(1)
    assert path.read_text()==expected
    page.get_by_label("协作方式").select_option("direct")
    select(page,FIRST)
    request(POLISH+"试着用一个声音细节。")
    end(page,FIRST)
    page.keyboard.insert_text("我加了一句。")
    expect(button(page,"停止生成")).to_be_visible()
    answer=complete()
    expect(page.locator(".review.conflict")).to_contain_text("我加了一句。")
    expect(page.locator(".review.conflict .plus")).to_have_text(answer["edits"][0]["replacement"])
    button(page,"保留我的版本").click()
    expect(page.locator(".save")).to_have_text("已保存")
    expected=expected.replace(FIRST,FIRST+"我加了一句。")
    assert path.read_text()==expected
    button(page,"作品记忆").click()
    button(page,"近期修改").click()
    entries=page.get_by_role("dialog").locator(".memory-entry")
    expect(entries.filter(has_text="拒绝建议")).to_have_count(2)
    expect(entries.filter(has_text="采纳建议")).to_have_count(1)
    expect(entries.filter(has_text="采纳建议")).to_contain_text("已撤销")
    expect(entries.filter(has_text="采纳建议")).to_contain_text("codex")
    expect(entries.filter(has_text="重做")).to_have_count(1)
    button(page,"关闭").click()
    print("PASS actual rejection, redo and same-paragraph overlap. Saved current text and attributed memory",flush=True)
    page.get_by_label("协作方式").select_option("advice")
    request("具体列出十二种文学编辑可能提出的不同问题，逐条解释。只讨论。")
    expect(page.locator(".entries article").last.locator(".reply")).to_be_visible(timeout=100000)
    expect(button(page,"停止生成")).to_be_visible()
    page.evaluate("""async () => {
        const req=await fetch('/api/disconnect',{method:'POST',headers:{'Content-Type':'application/json','X-Inkwell':'local'},body:'{}'})
        if(!req.ok)throw Error('Unable to disconnect test server')
    }""")
    expect(page.locator(".entries article").last.locator(".error")).to_contain_text("断开")
    end(page,THIRD)
    page.keyboard.insert_text("墨迹未干。")
    expect(page.locator(".save")).to_have_text("已保存")
    assert path.read_text()==expected+"墨迹未干。"
    request("请只回答当前文稿结尾的最后四个汉字，不修改。")
    assert "墨迹未干" in complete()["reply"]
    assert len(calls)==5
    print("PASS app-only real disconnect during streaming, edits retained, reconnected reply includes latest words",flush=True)


if os.environ.get("VERIFY_CODEX") != "1":
    raise SystemExit("Set VERIFY_CODEX=1 to spend one subscription turn on the isolated test chapter.")
bundle = Path(sys.argv[1]).resolve(strict=True)
subprocess.run(["codesign", "--verify", "--deep", "--strict", bundle], check=True)
binary = bundle / "Contents/Helpers/InkwellNode"
entry = bundle / "Contents/Resources/Support/inkwell/server/main.mjs"
with TemporaryDirectory(prefix="inkwell-live-app-") as tmp:
    directory = Path(tmp).resolve()
    env = {k: os.environ[k] for k in ("PATH", "HOME", "USER", "SHELL", "TMPDIR", "LANG", "CODEX_HOME") if k in os.environ}
    env["INKWELL_HOME"] = str(directory)
    with subprocess.Popen([binary, "--jitless", entry, "--desktop", "0"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          env=env, cwd=directory) as child:
        try:
            ready = json.loads(child.stdout.readline())
            assert ready["event"] == "ready"
            origin = "http://127.0.0.1:" + str(ready["port"]) + "/"
            with sync_playwright() as p:
                browser = p.chromium.launch(headless=True, channel="chrome")
                try:
                    context = browser.new_context(viewport={"width": 1440, "height": 920}, locale="zh-CN")
                    context.add_cookies([{"url": origin, "name": "InkwellWindow", "value": ready["secret"], "httpOnly": True}])
                    collaborate(context.new_page(), origin, directory)
                finally:
                    browser.close()
        finally:
            child.stdin.close()
            child.wait(timeout=15)

"""An alternate branch starts from the same premise; only approved prose may carry forward."""
from http.server import ThreadingHTTPServer
from threading import Event, Thread
import json
from playwright.sync_api import expect
from browser_support import button, read_required, write, RESULTS, STORY
from isolated_browser import isolated_editor
from rounds_ui import LocalRounds, REST, OPTIONS

BRIEF = "让她在码头做一个决定，始终留在她的视角。"
CUSTOM = "船靠岸了。  她却没有走。"


def exercise(page, url, home, fixture):
    root=home/"雾港来信"
    path=root/"正文/第一章 退潮以前.md"
    endpoint=f"http://127.0.0.1:{fixture.server_port}/v1"
    def guard(route):
        if route.request.post_data_json.get("custom",{}).get("base","").rstrip("/") != endpoint:
            return route.abort()
        route.fallback()
    page.route(url+"api/chat",guard)
    page.goto(url)
    page.wait_for_load_state("networkidle")
    expect(page.locator(".book")).to_have_attribute("title",str(root))
    if button(page,"关闭").is_visible():
        button(page,"关闭").click()
    read_required(page)
    button(page,"设置").click()
    button(page,"自定义 API").click()
    page.get_by_label("服务地址").fill(endpoint)
    page.get_by_label("模型名称").fill("本地试写")
    page.get_by_role("dialog").get_by_role("checkbox").check()
    button(page,"使用自定义 API").click()
    expect(page.locator(".connection.custom")).to_be_visible()
    write(page,path)
    button(page,"共写一场").click()
    direction=page.get_by_label("本场要求")
    button(page,"理清这一场").click()
    brief=page.get_by_role("dialog",name="理清这一场")
    expect(button(brief,"放入本场要求")).to_be_disabled()
    brief.get_by_label("从哪里开始",exact=True).fill("码头上等船。")
    brief.get_by_label("到哪里停",exact=True).fill("她做决定。")
    button(brief,"返回").click()
    button(brief,"继续编辑").click()
    button(brief,"放入本场要求").click()
    expect(direction).to_have_value("从哪里开始　码头上等船。\n到哪里停　她做决定。")
    assert not (root/".fiction-cowrite").exists() and not fixture.seen
    direction.fill(BRIEF)
    button(page,"第二章 无人投递").click()
    expect(direction).to_have_value(BRIEF)
    expect(page.locator(".file-row[aria-current=page]")).to_contain_text("第一章")
    button(page,"试写一场").click()
    button(page,"确认发送").click()
    trial=page.get_by_label("场景试读稿",exact=True)
    expect(trial).to_have_value(REST)
    page.locator(".scene-points button").first.click()
    button(page,"拼合 / 自写").click()
    page.get_by_label("拼合或自写").fill("这句我还没有写好。")
    expect(button(page,"返回整场")).to_be_disabled()
    expect(button(page,"搁置此稿")).to_be_disabled()
    expect(button(page,"只盲选这一处")).to_be_disabled()
    button(page,"放弃自写").click()
    button(page,"继续编辑").click()
    expect(page.get_by_label("拼合或自写")).to_have_value("这句我还没有写好。")
    button(page,"放弃自写").click()
    button(page,"确认清除").click()
    button(page,"返回整场").click()
    page.get_by_text("同一起点，换种写法",exact=True).click()
    button(page,"从同一起点逐段写").click()
    expect(page.locator(".round-panel")).to_contain_text("同场另一稿")
    assert len(fixture.seen)==1
    button(page,"盲选下一段").click()
    button(page,"确认发送").click()
    opts=page.locator(".scene-option p")
    expect(opts).to_have_count(4)
    req=fixture.seen[-1]
    assert REST not in json.dumps(req,ensure_ascii=False) and "她把票揣好。" not in json.dumps(req,ensure_ascii=False)
    assert req["workingScene"]["brief"]==BRIEF and req["workingScene"]["sequence"]["prefix"]==""
    choice=opts.nth(2).inner_text()
    button(page,"选③").click()
    button(page,"拼成试读稿").click()
    expect(trial).to_have_value(choice)
    button(page,"同场盲读").click()
    dialog=page.get_by_role("dialog",name="同场盲读",exact=True)
    expect(button(dialog,"开始盲读")).to_be_enabled()
    button(dialog,"开始盲读").click()
    expect(dialog.get_by_role("region",name="甲稿正文")).to_be_visible()
    assert {dialog.get_by_role("region",name=name).inner_text() for name in ("甲稿正文","乙稿正文")}=={REST,choice}
    button(dialog,"关闭").click()
    page.get_by_text("记下理由和下次提示（可选）",exact=True).click()
    page.get_by_label("本轮取舍理由").fill("因为这里她还不愿露面。")
    page.get_by_label("下次提示").fill("只给作者看的伏笔提醒。")
    direction.fill("这场就这样")
    direction.press("Enter")
    expect(page.locator(".scene-panel")).to_contain_text("只给作者看的伏笔提醒。")
    button(page,"历史版本").click()
    expect(page.locator(".scene-versions")).to_contain_text("因为这里她还不愿露面。")
    button(page,"返回工作稿").click()
    button(page,"接着写下一场").click()
    expect(page.locator(".round-panel")).to_contain_text("上一场已通过")
    assert len(fixture.seen)==2 and path.read_text()==STORY
    button(page,"自己写一段").click()
    page.get_by_label("自写或拼合内容").fill(CUSTOM)
    button(page,"确认这一段").click()
    button(page,"试写余下整场").click()
    expect(page.locator(".scene-preview")).to_contain_text(CUSTOM)
    button(page,"确认发送").click()
    lead=choice+"\n\n"+CUSTOM
    expect(trial).to_have_value(lead+"\n\n"+REST)
    scene=fixture.seen[-1]["workingScene"]
    assert scene["sequence"]["prefix"]==lead and scene["sequence"]["plans"]==[]
    assert "因为这里她还不愿露面" not in json.dumps(fixture.seen,ensure_ascii=False)
    assert "只给作者看的伏笔提醒" not in json.dumps(fixture.seen,ensure_ascii=False)
    assert all(opt not in json.dumps(fixture.seen[-1],ensure_ascii=False) for opt in OPTIONS if opt!=choice)
    assert path.read_text()==STORY and len(fixture.seen)==3
    page.set_viewport_size({"width":920,"height":680})
    button(page,"深色模式").click()
    page.screenshot(path=RESULTS/"rounds-continuation.png",animations="disabled")
    assert page.locator(".scene-panel").evaluate("n=>n.scrollWidth<=n.clientWidth+1")
    print("PASS alternate premise without draft leakage, personal edits protected, comparison, continued exact prefix and offline author control")


if __name__ == "__main__":
    with isolated_editor("round-branches") as context, ThreadingHTTPServer(("127.0.0.1",0),LocalRounds) as fixture:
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

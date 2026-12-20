"""Packaged editor UI with a loopback provider. VERIFY_CODEX opts into actual subscription requests."""
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread, Event
from secrets import token_hex
import json
import os
import sys
import sqlite3
from playwright.sync_api import expect, sync_playwright
from browser_support import button, RESULTS, read_required, select
from memory_app import seed, packaged, clone_model, until, NOW, PHRASE, HERE, TWIST, PAST

live = os.environ.get("VERIFY_CODEX")=="1"
provider_key = token_hex(16)
network = []
response_ready = Event()
proceed = Event()


class Fixture(BaseHTTPRequestHandler):
    def do_POST(self):
        assert self.path == "/v1/chat/completions"
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        assert self.headers["Authorization"]=="Bearer "+provider_key
        packet = json.loads(body["messages"][-1]["content"])
        network.append(packet)
        if "required" in packet:
            reply={"version":packet["version"],"reply":"已阅读测试稿。",
                   "items":[{"kind":"剧情事件","title":"路灯","text":"桥上的路灯熄灭。",
                    "quote":"桥上的灯忽然灭了。","character":"王初","location":"青石门",
                    "reveal":0,"knownBy":[],"inferred":False}]}
        else:
            if "等我" in packet["author"]:
                response_ready.set()
                assert proceed.wait(18)
            reply={"version":packet["version"],"reply":"照应本章。","edits":[]}
            if packet["selection"]:
                reply["edits"]=[{"line":packet["selectionLine"],"original":packet["selection"],"replacement":"石门前，他把暗号念得很轻。"}]
        self.send_response(200)
        self.send_header("Content-Type","application/json")
        self.end_headers()
        self.wfile.write(json.dumps({"choices":[{"message":{"content":json.dumps(reply)}}]}).encode())


@contextmanager
def provider():
    if live:
        yield None
        return
    with ThreadingHTTPServer(("127.0.0.1",0),Fixture) as web:
        thread=Thread(target=web.serve_forever,daemon=True)
        thread.start()
        try:
            yield "http://127.0.0.1:"+str(web.server_port)+"/v1"
        finally:
            proceed.set()
            web.shutdown()
            thread.join()


def check(page,c,home,project,url):
    chat,upload,other,errors=[],[],[],[]
    page.set_default_timeout(12000)
    page.on("response",lambda r:chat.append(r) if r.url.endswith("/api/chat") else None)
    page.on("request",lambda r:upload.append(r.url) if r.url.endswith("/api/script-read") else None)
    page.on("request",lambda r:other.append(r.url) if not r.url.startswith(c.origin+"/") else None)
    page.on("pageerror",lambda e:errors.append(str(e)))
    if not live:
        page.add_init_script("localStorage.setItem('ink-offline','true')")
    page.goto(c.origin)
    expect(page.locator(".book")).to_contain_text("示例")
    page.locator(".file-row",has_text="第三章 青石路").click()
    expect(page.locator(".cm-content")).to_contain_text("青石门")
    read_required(page)
    c.synced()
    if live:
        expect(page.locator(".connection.online")).to_be_visible(timeout=65000)
    dialog=page.get_by_role("dialog").first
    if not live:
        button(page,"智能导入").click()
        folder=home/"测试材料"
        (folder/"小传").mkdir(parents=True)
        (folder/"小传/王初.md").write_text("王初，修表匠。")
        (folder/"片段.txt").write_text("脚步声停下来了。")
        (folder/"副本.txt").write_text("脚步声停下来了。")
        (folder/".不发送.md").write_text("不得进入原稿选择。")
        (folder/"附件.bin").write_bytes(b"junk")
        with page.expect_file_chooser() as picker:
            button(page,"选择资料文件夹").click()
        picker.value.set_files(folder)
        expect(dialog.locator(".source-list")).to_contain_text("王初.md")
        expect(dialog.locator(".source-list")).not_to_contain_text("不发送")
        expect(dialog).to_contain_text("1 份重复原文")
        assert not upload
        button(page,"稍后继续").click()
        print("PASS directory upload, hidden-file rejection, duplicates, no implicit agent request",flush=True)
    page.get_by_role("complementary", name="作品目录").get_by_role("button", name="设置", exact=True).click()
    dialog.get_by_role("button",name="作品记忆设置").click()
    expect(dialog).to_contain_text("知识库已同步")
    expect(dialog.get_by_label("返回片段数")).to_have_value("7")
    button(dialog,"本地模型").click()
    expect(dialog).to_contain_text("Qwen3-Embedding-0.6B")
    expect(dialog).to_contain_text("639.2 MB")
    button(dialog,"校验文件").click()
    expect(dialog).to_contain_text("文件校验通过",timeout=30000)
    button(dialog,"加载模型").click()
    expect(dialog).to_contain_text("Metal",timeout=30000)
    page.screenshot(path=RESULTS/"memory-model.png")
    button(dialog,"完成").click()
    page.get_by_role("button",name="作品记忆模式：轻量模式").click()
    mode_dialog=page.get_by_role("dialog",name="作品记忆模式")
    expect(mode_dialog).to_contain_text("标准模式")
    expect(mode_dialog).to_contain_text("轻量模式")
    mode_dialog.get_by_role("radio").first.click()
    mode_dialog.get_by_role("button",name="应用这个模式").click()
    expect(page.get_by_role("button",name="作品记忆模式：标准模式")).to_be_visible()
    page.get_by_role("complementary", name="作品目录").get_by_role("button", name="设置", exact=True).click()
    dialog=page.get_by_role("dialog").first
    dialog.get_by_role("button",name="作品记忆设置").click()
    button(dialog,"同步与分析").click()
    dialog.get_by_label("空闲后更新向量").fill("0")
    dialog.get_by_label("自动保存 · 秒").fill("15")
    expect(dialog.get_by_label("空闲时用 Codex 分析改动过的正文")).not_to_be_checked()
    button(dialog,"保存设置").click()
    expect(dialog).to_contain_text("已应用到当前作品")
    button(dialog,"完成").click()
    c.synced(True)
    assert not chat and not network
    print("PASS controls, local Metal, adjustable sync, no chat while indexing",flush=True)

    button(page,"作品记忆").click()
    button(dialog,"人物档案").click()
    expect(dialog.locator(".memory-body")).to_contain_text("26岁")
    button(dialog,"新建记忆").click()
    create=page.get_by_role("dialog",name="新建记忆")
    create.get_by_label("类别").select_option("作者决定")
    create.get_by_label("标题").fill("叙事约束")
    create.get_by_label("记忆内容").fill("作者约定，叙述者的代号必须是白鹭六号。")
    create.get_by_label("固定记忆").check()
    button(create,"确认记忆").click()
    expect(dialog.locator(".memory-body")).to_contain_text("白鹭六号")
    button(dialog,"检索原文").click()
    dialog.get_by_label("检索问题").fill("末班火车为什么没能准时到达？")
    dialog.get_by_role("combobox",name="方式").select_option("semantic")
    expect(dialog.locator(".memory-entry").first).to_contain_text("铁轨",timeout=20000)
    expect(dialog.locator(".memory-entry").first).to_contain_text("语义")
    page.screenshot(path=RESULTS/"memory-search.png")
    button(dialog,"记忆目录").click()
    button(dialog,"作者决定").click()
    expect(dialog.locator(".memory-body")).to_contain_text("白鹭六号")
    button(dialog,"作品记忆设置").click()
    button(dialog,"备份与维护").click()
    page.wait_for_timeout(500)
    assert dialog.locator(".knowledge-scroll").evaluate("el => el.scrollTop > 0"), "侧边导航没有滚动到备份区块"
    button(dialog,"立即备份").click()
    expect(button(dialog,"恢复此版本").first).to_be_visible()
    with page.expect_download() as downloaded:
        button(dialog,"导出记忆").click()
    saved=home/"backup.json"
    downloaded.value.save_as(saved)
    copied=json.loads(saved.read_text())
    assert copied["project"]==c.state()["uuid"] and "白鹭六号" in copied["items"][0]["text"]
    button(dialog,"完成").click()
    if not live:
        button(page,"作品记忆").click()
        button(dialog,"作者决定").click()
        button(dialog,"删除").first.click()
        button(dialog,"确认移除").click()
        expect(dialog.locator(".memory-body")).not_to_contain_text("白鹭六号")
        button(dialog,"作品记忆设置").click()
        button(dialog,"备份与维护").click()
        dialog.locator("input[type=file]").set_input_files(saved)
        button(dialog,"确认恢复").click()
        expect(dialog).to_contain_text("操作已完成")
        button(dialog,"完成").click()
        assert c.mem("list",filter={"q":"白鹭六号"})["items"]
        page.get_by_role("complementary", name="作品目录").get_by_role("button", name="设置", exact=True).click()
        button(page,"自定义 API").click()
        page.get_by_label("服务地址").fill(url)
        page.get_by_label("模型名称").fill("memory-protocol-fixture")
        page.get_by_label("API Key").fill(provider_key)
        page.get_by_role("checkbox").check()
        button(page,"使用自定义 API").click()
        expect(page.locator(".connection.custom")).to_be_visible()
    assert not chat and not network
    print("PASS author confirmation, pin, export and provenance; live mode",live,flush=True)

    # Never save or put this string into any other chapter, prompt or memory.
    view=page.locator(".cm-content")
    view.click()
    page.keyboard.press("Meta+a")
    page.keyboard.insert_text(HERE+"\n\n他临时改用的联络代号是绿茶四九。")
    expect(page.locator(".save")).to_have_text("待保存")
    assert (project/NOW).read_text()==HERE
    page.get_by_label("协作方式").select_option("advice")
    page.get_by_label("给 AI 的请求").fill("只回答三个短语，依次是较早章节中的青石门通行暗号、王初最新的临时联络代号、作者决定里叙述者的代号。请逐字照抄，不要推理和改稿。")
    page.locator(".context-link").click()
    expect(dialog).to_contain_text("含尚未落盘的输入")
    expect(dialog).to_contain_text("白鹭六号")
    expect(dialog).to_contain_text("松塔七三五")
    expect(dialog).not_to_contain_text("玉米二二七")
    expect(dialog).not_to_contain_text(TWIST)
    if not live:
        toggle=dialog.get_by_label("包含 叙事约束")
        toggle.uncheck()
        expect(dialog.locator(".ctx-part.omitted")).to_contain_text("白鹭六号")
        expect(toggle).to_be_enabled()
        toggle.check()
        expect(dialog.locator(".ctx-part.omitted")).to_have_count(0)
    page.screenshot(path=RESULTS/"memory-context.png",animations="disabled")
    button(dialog,"采用本次上下文").click()
    assert not network and not chat and (project/NOW).read_text()==HERE
    button(page,"发送").click()
    expect(button(page,"停止生成")).to_have_count(0,timeout=170000)
    assert len(chat)==1,(len(chat),page.locator(".reply").last.inner_text())
    events=[json.loads(x) for x in chat[0].body().splitlines()]
    assert events[-1]["type"]=="result",events[-1]
    packet=next(e for e in events if e["type"]=="context")["bundle"]
    assert any(p["path"]==PAST for p in packet["trace"])
    assert chat[0].request.post_data_json["context"]["dirty"]
    feedback_article=page.locator(".entries article").last
    feedback_article.get_by_label("有帮助").click()
    feedback_dialog=page.get_by_role("dialog",name="给这条回复反馈")
    feedback_dialog.get_by_text("有帮助").count()
    feedback_dialog.get_by_label("补充说明（可选）").fill("这条回复的来源和范围很清楚。")
    button(feedback_dialog,"保存反馈").click()
    expect(feedback_dialog).to_have_count(0, timeout=8000)
    feedback_file=project/".inkwell/feedback.jsonl"
    assert feedback_file.is_file()
    feedback_text=feedback_file.read_text()
    assert "这条回复的来源和范围很清楚" in feedback_text
    assert "绿茶四九" not in feedback_text and "松塔七三五" not in feedback_text
    print("PASS thumbs feedback, local-only record and no manuscript content",flush=True)
    if live:
        assert chat[0].request.post_data_json["provider"]=="codex"
        assert "custom" not in chat[0].request.post_data_json
        result=events[-1]
        reply=result["answer"]["reply"]
        assert result["deltas"]>1 and sum(e["type"]=="preview" for e in events)>1
        assert all(code in reply for code in ("松塔七三五","绿茶四九","白鹭六号")),reply
        assert "玉米二二七" not in reply
        print("PASS actual subscription, automatic retrieval + unsaved input + decision",reply,result["model"],result["deltas"],"deltas",flush=True)
    else:
        assert len(network)==1
        effective=json.dumps(network[-1],ensure_ascii=False)
        assert all(code in effective for code in ("松塔七三五","绿茶四九","白鹭六号"))
        assert "玉米二二七" not in effective and TWIST not in effective
        print("PASS loopback envelope matches preview, excludes future and secret",flush=True)
    button(page,"保存文稿").click()
    expect(page.locator(".save")).to_have_text("已保存")
    assert "绿茶四九" in (project/NOW).read_text()
    c.synced(True)
    button(page,"作品记忆").click()
    button(dialog,"近期修改").click()
    expect(dialog).to_contain_text("绿茶四九")
    page.screenshot(path=RESULTS/"memory-edits.png")
    button(dialog,"深度分析").click()
    dialog.get_by_label("同意把以上").check()
    button(dialog,"确认分析").click()
    job=until(lambda:c.mem("jobs"),lambda rows:rows and rows[0]["state"] not in ("queued","running"),180)[0]
    assert job["state"]=="done",job
    button(dialog,"查看候选记忆").click()
    expect(dialog.locator(".memory-entry").first).to_contain_text("候选")
    page.screenshot(path=RESULTS/"memory-candidates.png")
    button(dialog,"确认").first.click()
    until(lambda:c.mem("list",filter={"q":"","status":"确认"}),lambda r:r["total"]>=2)
    button(dialog,"关闭").click()
    assert (project/NOW).read_text().endswith("绿茶四九。")
    print("PASS explicitly queued chapter analysis, source-anchored candidate and author approval",job["provider"],flush=True)
    assert not other and not errors,(other,errors)
    assert not upload
    if not live:
        assert len(network)==2
        assert provider_key not in page.evaluate("JSON.stringify([localStorage,sessionStorage])")
        for f in (project/".inkwell").rglob("*"):
            if f.is_file():
                assert provider_key.encode() not in f.read_bytes(), f.name
        print("PASS fixture credential not in project memory or browser storage",flush=True)
        # Hold a real HTTP response at the local fixture, mutate only a cited
        # chapter and verify that the proposed edit becomes unusable.
        unchanged=(project/NOW).read_text()
        page.get_by_label("协作方式").select_option("direct")
        select(page,HERE.splitlines()[0])
        page.get_by_label("给 AI 的请求").fill("等我，按青石门暗号改写这段。")
        button(page,"发送").click()
        assert response_ready.wait(10)
        assert any(m.get("path")==PAST for m in network[-1]["memories"])
        older=(project/PAST).read_text()
        (project/PAST).write_text(older.replace("松塔七三五","蓝莓六一"))
        proceed.set()
        expect(page.locator(".entries .review.invalid")).to_have_count(1)
        expect(page.locator(".entries article").last).to_contain_text("生成期间发生变化")
        assert (project/NOW).read_text()==unchanged
        c.mem("scan")
        c.synced(True)
        page.get_by_label("协作方式").select_option("suggest")
        select(page,HERE.splitlines()[0])
        page.get_by_label("给 AI 的请求").fill("根据早先的通行暗号再改写一次。")
        # Selection is local by default. Explicitly choose to send this selection.
        page.locator(".selection-popover .primary").click()
        button(page,"发送").click()
        expect(page.locator(".review.pending")).to_have_count(1)
        assert "蓝莓六一" in json.dumps(network[-1],ensure_ascii=False)
        assert "松塔七三五" not in json.dumps(network[-1],ensure_ascii=False)
        (project/PAST).write_text(older)
        button(page,"接受").click()
        expect(page.locator(".entries .review.invalid")).to_have_count(2)
        assert (project/NOW).read_text()==unchanged
        assert len(network)==4 and not errors and not other
        print("PASS cited chapter changed during generation and before manual acceptance; both stale edits blocked",flush=True)
    db=sqlite3.connect((project/".inkwell/memory.sqlite").as_uri()+"?mode=ro",uri=True)
    assert db.execute("SELECT count(*) FROM short_term_memory").fetchone()[0]>=1
    assert db.execute("SELECT count(*) FROM retrieval_history").fetchone()[0]>=1
    db.close()


with TemporaryDirectory(prefix="inkwell-rag-ui-") as tmp,provider() as url:
    home=Path(tmp).resolve()
    project=seed(home)
    clone_model(home)
    with packaged(sys.argv[1],home,live) as c, sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True,channel="chrome")
        context=browser.new_context(viewport={"width":1440,"height":920},locale="zh-CN")
        context.add_cookies([{"url":c.origin+"/","name":"InkwellWindow","value":c.headers["Cookie"].split("=",1)[1],"httpOnly":True}])
        page=context.new_page()
        try:
            check(page,c,home,project,url)
        except Exception:
            page.screenshot(path=RESULTS/"memory-failure.png")
            raise
        finally:
            browser.close()

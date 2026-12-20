"""Packaged import UI. Local protocol fixture by default, one real turn only with VERIFY_CODEX=1."""
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from contextlib import contextmanager
from xml.sax.saxutils import escape
import json
import os
import subprocess
import sys
import zipfile

from playwright.sync_api import expect, sync_playwright
from browser_support import button, RESULTS

bundle = Path(sys.argv[1]).resolve(strict=True)
live = os.getenv("VERIFY_CODEX") == "1"
people = ["明月", "陈树"]
chapters = [
    ["《雨停之后》", "明月是售票员，常年住在镇上。", "陈树是摄影师，儿时离开小镇。", "第一集 站台", "1-1 日 外 车站", "人物：明月、陈树", "△雨落在铁轨上。",
     "明月：车已经走了，你还等什么？", "陈树：我等一个带蓝伞的人。", "【编剧笔记】第二版要留意这场的节奏。", "1-2 夜 内 候车室", "人物：明月",
     "明月：蓝伞，蓝伞。我好像也见过。"],
    ["第二集 空伞", "2-1 夜 外 站台", "人物：陈树、明月", "陈树：伞还在，人却走了。",
     "明月：你把它收起来吧，总有人会回来拿。"]
]


class ImportFixture(BaseHTTPRequestHandler):
    requests = []

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        assert self.path == "/v1/chat/completions"
        assert body["model"] == "reader-local" and len(body["messages"]) == 2
        doc = json.loads(body["messages"][1]["content"])
        assert "渡船靠岸" not in json.dumps(doc, ensure_ascii=False)
        self.requests.append(doc["filename"])
        if len(self.requests) == 2:
            self.send_error(429, "Local fixture, retry manually")
            return
        assert "slices" in body["messages"][0]["content"] and "episodeHint" not in doc
        found = []
        number = 2 if "第二集" in doc["filename"] else 1
        for line, text in doc["lines"]:
            category, title, cast = "扉页", text, []
            if text.startswith(("1-1 ", "1-2 ", "2-1 ")):
                category, title, cast = "剧本正文", text[4:], people
            elif text.startswith(("明月是", "陈树是")):
                category, title = "人物小传", text[:2]
            elif text.startswith("【编剧笔记】"):
                category, title = "创作笔记", "场次节奏"
            elif not text.startswith(("第一集","第二集","《")):
                continue
            found.append({"line": line, "anchor": text, "cast": cast, "title": title, "category": category,
                          "goal": "等人。" if cast else "", "episode": number if cast else 0, "uncertain": False, "continuation": False})
        actors = [{"name": name, "code": key, "identity": "等待的人", "personality": "谨慎", "voice": "短句",
                   "relations": "同行", "habits": ""} for name, key in zip(people, ("MINGYUE", "CHENSHU"))]
        reading = {"reply": "本地协议检查", "version": doc["version"], "people": actors, "name": "雨停之后",
                   "story": "等带伞的人。", "world": "车站", "style": "短句", "questions": [], "clues": [],
                   "format": "剧本", "slices": found,
                   "episodes": [{"number": number, "title": "等车", "summary": "站台等人", "hook": "蓝伞还在。"}]}
        if doc["filename"].startswith("散稿"):
            sections = [("扉页", "云上"), ("故事大纲", "回家"), ("人物小传", "何欣"),
                        ("小说正文", "抵达"), ("创作笔记", "时序"), ("小说正文", "雨声"), ("参考资料", "气候")]
            reading.update({"name": "云上", "format": "小说", "people": [], "episodes": [], "story": "一场雨。",
                            "slices": [{"line": n, "anchor": text, "title": title, "category": kind,
                                        "episode": {4:1,6:2}.get(n,0), "cast": [], "goal": "", "continuation": False,
                                        "uncertain": n==7} for (n,text),(kind,title) in zip(doc["lines"],sections)]})
        result = {"choices": [{"message": {"content": json.dumps(reading)}}]}
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps(result).encode())


@contextmanager
def local_service():
    if live:
        yield ""
        return
    with ThreadingHTTPServer(("127.0.0.1", 0), ImportFixture) as server:
        worker = Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            yield "http://127.0.0.1:" + str(server.server_address[1]) + "/v1"
        finally:
            server.shutdown()
            worker.join()


def choose(page, endpoint):
    button(page, "选择阅读服务").click()
    button(page, "自定义 API").click()
    page.get_by_label("服务地址").fill(endpoint)
    page.get_by_label("模型名称").fill("reader-local")
    page.get_by_label("我同意发送时").check()
    button(page, "使用自定义 API").click()


def test(page, root, origin, endpoint):
    draft = root / "雨停之后.docx"
    raw = chapters[0] + chapters[1] if live else chapters[0]
    with zipfile.ZipFile(draft, "x") as archive:
        xml = "".join("<w:p><w:r><w:t>" + escape(t) + "</w:t></w:r></w:p>" for t in raw)
        archive.writestr("word/document.xml", '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' + xml + "</w:body></w:document>")
    files = [draft]
    if not live:
        second = root / "第二集.txt"
        second.write_text("\n".join(chapters[1]), encoding="utf8")
        files.append(second)
    originals = [file.read_bytes() for file in files]
    responses, errors, other = [], [], []
    page.on("response", lambda r: responses.append(r) if r.url == origin + "api/script-read" else None)
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("request", lambda req: other.append(req.url) if not req.url.startswith(origin) else None)
    page.goto(origin)
    welcome = page.get_by_role("dialog", name="欢迎使用 Inkwell")
    expect(welcome).to_be_visible()
    if live:
        expect(welcome).to_contain_text("Codex 已连接", timeout=84000)
    welcome.get_by_role("button", name="智能导入").click()
    dialog = page.get_by_role("dialog", name="智能导入")
    dialog.locator("input[type=file]").set_input_files(files)
    expect(dialog.locator(".source-name")).to_have_count(len(files))
    # Cancelling a second file picker must not dismiss the outer import dialog.
    dialog.locator("input[type=file]").dispatch_event("cancel", {"bubbles": True, "cancelable": False})
    expect(dialog).to_be_visible()
    expect(dialog.locator(".source-name")).to_have_count(len(files))
    dialog.locator(".source-name").first.click()
    expect(dialog.locator("pre")).to_contain_text("带蓝伞的人")
    dialog.locator(".source-name").first.click()
    if not live:
        choose(page, endpoint)
    expect(button(page, "开始阅读并整理")).to_be_disabled()
    assert not responses
    page.screenshot(path=RESULTS / "script-import-input.png", animations="disabled")
    dialog.get_by_label("我同意把以上").check()
    button(page, "开始阅读并整理").click()
    if not live:
        expect(dialog.get_by_role("alert")).to_contain_text("429")
        assert len(ImportFixture.requests) == 2
        page.reload()
        welcome.get_by_role("button", name="智能导入").click()
        expect(dialog).to_contain_text("已完成 1 / 2 批")
        expect(button(page, "继续阅读")).to_be_disabled()
        choose(page, endpoint)
        dialog.get_by_label("我同意把剩余批次").check()
        button(page, "继续阅读").click()
        expect(dialog.locator(".import-preview")).to_be_visible()
        assert ImportFixture.requests == [draft.name, files[1].name, files[1].name]
        print("PASS local fixture, second batch failure, explicit resume without repeating completed data", flush=True)
    else:
        expect(dialog.locator(".import-preview, [role=alert]").first).to_be_visible(timeout=240000)
        if dialog.get_by_role("alert").count():
            raise AssertionError(dialog.get_by_role("alert").inner_text())
        assert len(responses) == 1
        req = responses[0].request.post_data_json
        assert req["provider"] == "codex" and "custom" not in req and "google" not in req
        events = [json.loads(row) for row in responses[0].body().splitlines()]
        result = events[-1]["reading"]
        assert result["deltas"] > 1 and len([e for e in events if e["type"] == "preview"]) > 1
        print("PASS real subscription import", result["model"], result["deltas"], "deltas", flush=True)
    expect(dialog).to_contain_text("2 集 · 3 场 · 2 人")
    expect(dialog.get_by_label("剧名", exact=True)).to_have_value("雨停之后")
    expect(dialog.get_by_role("navigation",name="原稿片段")).to_contain_text("剧本正文")
    dialog.locator(".slice-left nav button").filter(has_text="剧本正文").first.click()
    expect(dialog.get_by_label("片段原文")).to_contain_text("带蓝伞的人")
    expect(dialog.get_by_label("片段原文")).not_to_contain_text("第二版要留意")
    page.screenshot(path=RESULTS / "script-slices.png", animations="disabled")
    dialog.get_by_label("按类别筛选片段").select_option("创作笔记")
    expect(dialog.get_by_label("片段原文")).to_contain_text("第二版要留意")
    expect(dialog.get_by_label("片段原文")).not_to_contain_text("夜 内 候车室")
    page.screenshot(path=RESULTS / "script-slices-note.png", animations="disabled")
    if not live:
        button(dialog,"调整分界").click()
        location = dialog.get_by_label("设置片段分界")
        location.focus()
        location.press("Home")
        for _ in range(6):
            location.press("ArrowRight")
        button(dialog,"在此拆分").click()
        button(page,"更新预览").click()
        expect(dialog.locator(".slice-left nav")).to_contain_text("手动拆分")
        dialog.locator(".slice-left nav button",has_text="手动拆分").first.click()
        button(dialog,"调整分界").click()
        button(dialog,"并入上一个片段").click()
        button(page,"更新预览").click()
        expect(dialog.locator(".slice-left nav")).not_to_contain_text("手动拆分")
        dialog.get_by_label("按类别筛选片段").select_option("创作笔记")
        expect(dialog.get_by_label("片段原文")).to_contain_text("第二版要留意")
        assert len(ImportFixture.requests)==3
        dialog.get_by_label("片段分类").select_option("审稿意见")
        button(page,"更新预览").click()
        expect(dialog.get_by_role("navigation")).to_contain_text("审稿意见")
        assert len(ImportFixture.requests) == 3
    dialog.get_by_role("button", name="归档文件").click()
    expect(dialog.get_by_role("navigation")).to_contain_text("人物/明月.md")
    button(page, "正文/第001集.md").click()
    expect(dialog.get_by_label("文件预览")).to_contain_text("陈树：我等一个带蓝伞的人。")
    assert not (root / "雨停之后").exists()
    dialog.get_by_label("剧名", exact=True).fill("雨停之后 · 整理稿")
    dialog.get_by_label("单集分钟").fill("42")
    dialog.get_by_label("严格审稿").check()
    dialog.locator("summary").first.click()
    dialog.get_by_label("标题 1").fill("空站台")
    dialog.locator("summary").first.click()
    button(page, "更新预览").click()
    expect(button(page, "确认并选择存放位置")).to_be_enabled()
    button(page, "分集大纲/总览.md").click()
    expect(dialog.get_by_label("文件预览")).to_contain_text("空站台")
    expect(dialog.get_by_role("columnheader", name="出场人物")).to_be_visible()
    button(page, "查看源文件").click()
    expect(dialog.get_by_label("文件预览")).to_contain_text("【校验:OVERVIEW")
    button(page, "阅读视图").click()
    page.screenshot(path=RESULTS / "script-import-preview.png", animations="disabled")
    assert not (root / "雨停之后 · 整理稿").exists()
    button(page, "确认并选择存放位置").click()
    expect(page.get_by_role("dialog", name="新手教程")).to_be_visible(timeout=40000)
    button(page, "结束教程").click()
    expect(page.locator(".cm-content")).to_contain_text("导入清单")
    target = root / "雨停之后 · 整理稿"
    assert "空站台" in (target / "分集大纲/第001集.md").read_text()
    assert "夜 内 候车室" in (target / "分集大纲/第001集_分场.md").read_text()
    assert "42分钟" in (target / "设定/项目配置.md").read_text()
    for n, expected in enumerate(chapters, 1):
        text = (target / f"正文/第{n:03d}集.md").read_text()
        assert "读取回执" not in text
        for line in expected:
            if line.startswith(("明月：", "陈树：", "△")):
                assert text.count(line) == 1, line
    for name in people:
        assert (target / "人物" / (name + ".md")).is_file()
    assert not (target / "前情/第001集_摘要.md").exists()
    status = (target / "进度.md").read_text()
    assert "第二版要留意" in (target / ("资料/创作笔记.md" if live else "资料/审稿意见.md")).read_text()
    assert "第二版要留意" not in (target / "正文/第001集.md").read_text()
    assert "1-1 立项与设定 | 待做" in status and "2-2审" in status and "已完成" not in status
    assert originals == [file.read_bytes() for file in files]
    document = page.locator(".file-row[title='正文/第001集.md']")
    document.click()
    expect(page.locator(".cm-content")).to_contain_text("带蓝伞的人", timeout=10000)
    expect(page.locator(".cm-content")).to_have_attribute("contenteditable", "false")
    button(page, "工作台进度").click()
    expect(page.get_by_role("dialog")).to_contain_text("开始立项与设定", timeout=14000)
    button(page, "关闭").click()
    button(page, "作品首页").click()
    welcome.get_by_role("button", name="智能导入").click()
    expect(dialog.locator(".import-drop")).to_be_visible()
    expect(dialog.locator(".source-name")).to_have_count(0)
    if not live:
        button(page, "粘贴文字").click()
        page.get_by_label("粘贴原稿文字").fill("这句还不知道该放在哪一场。")
        page.reload()
        page.locator(".book").click()
        page.get_by_role("dialog", name="作品文件夹").get_by_role("button", name="智能导入").click()
        expect(page.get_by_label("粘贴原稿文字")).to_have_value("这句还不知道该放在哪一场。")
        button(page, "取消粘贴").click()
        expect(dialog.locator(".source-name")).to_have_count(0)
        print("PASS unsent paste draft survives window reload and stays local", flush=True)
    assert not errors and not other, (errors, other)
    assert len(responses) == (1 if live else 3)
    print("PASS import preview, title change, per-person files, untouched originals, transcript, queue and reading protection", flush=True)


def test_novel_and_library(page, root, endpoint):
    dialog = page.get_by_role("dialog", name="智能导入")
    text = "《云上》\n何欣回乡找寻祖父的笔记。\n何欣，修表匠，住在江边。\n回家的那天，雾气浓得如同一杯牛奶。\n提醒自己查一查下雨的时间。\n半夜，她听见了雨。\n湿度记录，来源不明。"
    source = root / "散稿.txt"
    source.write_text(text,encoding="utf-8")
    read_count = len(ImportFixture.requests)
    dialog.locator("input[type=file]").set_input_files(source)
    choose(page,endpoint)
    dialog.get_by_label("我同意把以上").check()
    button(page,"开始阅读并整理").click()
    expect(dialog).to_contain_text("2 章 · 1 人")
    expect(dialog.get_by_label("书名",exact=True)).to_have_value("云上")
    dialog.get_by_label("按类别筛选片段").select_option("待核对")
    expect(dialog.get_by_label("片段原文")).to_contain_text("湿度记录")
    dialog.get_by_label("片段分类").select_option("参考资料")
    button(page,"更新预览").click()
    expect(button(page, "确认并选择存放位置")).to_be_enabled()
    expect(dialog.get_by_role("navigation")).to_contain_text("参考资料")
    page.screenshot(path=RESULTS / "novel-slices.png", animations="disabled")
    button(page,"确认并选择存放位置").click()
    expect(page.locator(".book")).to_contain_text("云上")
    assert len(ImportFixture.requests) == read_count + 1
    chapter = root / "云上/正文/第001章 抵达.md"
    original = chapter.read_text()
    assert "雾气浓" in original and "提醒自己" not in original
    assert "修表匠" in (root / "云上/人物/何欣.md").read_text()
    assert "来源不明" in (root / "云上/参考资料/气候.md").read_text()
    button(page,"参考资料库").click()
    library = page.get_by_role("dialog",name="参考资料库")
    library.locator("input[type=file]").set_input_files(source)
    expect(library.get_by_label("资料名称")).to_have_value("散稿")
    button(page,"Agent 自动切片分类").click()
    ref = page.get_by_role("dialog",name="参考资料 · 智能分类")
    expect(ref.locator(".source-name")).to_have_count(1)
    assert len(ImportFixture.requests) == read_count + 1
    choose(page,endpoint)
    ref.get_by_label("我同意把以上").check()
    button(page,"开始阅读并整理").click()
    ref.get_by_label("资料夹名称").fill("摘录")
    button(page,"更新预览").click()
    button(page,"确认存入参考资料库").click()
    expect(ref).to_have_count(0)
    archive = root / "云上/参考资料/摘录"
    assert (archive / "导入清单.md").is_file() and (archive / "导入原件/001.txt").read_text() == text
    assert len(list((archive / "小说正文").glob("*.md"))) == 2
    assert len(list((archive / "待核对").glob("*.md"))) == 1
    assert chapter.read_text() == original and source.read_text() == text
    assert len(ImportFixture.requests) == read_count + 2
    print("PASS novel and scoped reference import, uncertainty, correction and untouched chapters", flush=True)


with TemporaryDirectory(prefix="inkwell-import-test-") as tmp, local_service() as endpoint:
    root = Path(tmp).resolve()
    env = {"PATH": "/usr/bin:/bin", "HOME": str(root), "TMPDIR": str(root), "INKWELL_HOME": str(root / "support")}
    if live:
        env.update({k: os.environ[k] for k in ("PATH","HOME","USER","SHELL","TMPDIR","LANG","CODEX_HOME") if k in os.environ})
    subprocess.run(["codesign", "--verify", "--deep", "--strict", bundle], check=True)
    with subprocess.Popen([bundle / "Contents/Helpers/InkwellNode", "--jitless",
                           bundle / "Contents/Resources/Support/inkwell/server/main.mjs", "--desktop", "0"],
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, cwd=root, env=env) as child:
        def folders():
            for raw in child.stdout:
                data = json.loads(raw)
                assert data["event"] == "folder" and data["kind"] in ("script","novel")
                child.stdin.write(json.dumps({"id": data["id"], "path": str(root)}) + "\n")
                child.stdin.flush()

        try:
            first = json.loads(child.stdout.readline())
            origin = "http://127.0.0.1:" + str(first["port"]) + "/"
            Thread(target=folders, daemon=True).start()
            with sync_playwright() as engine:
                browser = engine.chromium.launch(headless=True, channel="chrome")
                try:
                    context = browser.new_context(viewport={"width": 1380, "height": 900}, locale="zh-CN")
                    context.add_cookies([{"url": origin, "name": "InkwellWindow", "value": first["secret"], "httpOnly": True}])
                    page = context.new_page()
                    page.add_init_script("window.webkit={messageHandlers:{inkwell:{postMessage(){}}}}")
                    page.set_default_timeout(10000)
                    test(page, root, origin, endpoint)
                    if not live:
                        test_novel_and_library(page,root,endpoint)
                except Exception:
                    page.screenshot(path=RESULTS / "desktop-import-failure.png", animations="disabled")
                    raise
                finally:
                    browser.close()
        finally:
            child.stdin.close()
            child.wait(timeout=15)

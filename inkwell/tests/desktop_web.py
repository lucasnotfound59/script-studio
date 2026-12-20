"""Packaged frontend test. The folder panel returns a disposable test folder."""
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import json
import subprocess
import sys

from playwright.sync_api import expect, sync_playwright
from browser_support import button, RESULTS, read_required, select

bundle = Path(sys.argv[1]).resolve(strict=True) / "Contents"
binary = bundle / "Helpers/InkwellNode"
entry = bundle / "Resources/Support/inkwell/server/main.mjs"


def exercise(browser, origin, secret, root):
    def session(native):
        context = browser.new_context(viewport={"width": 1380, "height": 870}, locale="zh-CN")
        context.add_cookies([{"url": origin, "name": "InkwellWindow", "value": secret, "httpOnly": True}])
        page = context.new_page()
        if native:
            # Only used to test the desktop-specific React controls in Chromium.
            # The separate mac_window test uses a real AppKit WKWebView instance.
            page.add_init_script("window.appMessages=[];window.webkit={messageHandlers:{inkwell:{postMessage(data){window.appMessages.push(data)}}}}")
        page.goto(origin)
        page.wait_for_load_state("networkidle")
        return page

    page = session(True)
    page.set_default_timeout(9000)
    sent = []
    page.on("request", lambda request: sent.append(request.url) if request.url.endswith(("/api/chat", "/api/script-read")) else None)
    try:
        welcome = page.get_by_role("dialog", name="欢迎使用 Inkwell")
        expect(welcome).to_be_visible()
        page.screenshot(path=RESULTS / "desktop-welcome.png", animations="disabled")
        welcome.screenshot(path=RESULTS / "welcome-panel.png", animations="disabled")
        button(page, "软件更新").click()
        assert page.evaluate("appMessages.at(-1).action") == "updates"
        page.evaluate("window.inkwellWindow.updateNotice('0.6.0')")
        expect(button(page, "新版本 0.6.0")).to_be_visible()
        page.evaluate("window.inkwellWindow.updateNotice('')")
        expect(button(page, "软件更新")).to_be_visible()
        expect(welcome).to_contain_text("新手教程")
        button(page, "试读示例").click()
        expect(page.locator(".book")).to_contain_text("雾港来信")
        expect(page.locator(".cm-content")).to_contain_text("渡船靠岸的时候，雾还没有散。")
        tutorial = page.get_by_role("dialog", name="新手教程")
        expect(tutorial).to_be_visible()
        tutorial.get_by_label("正文字体").select_option("kai")
        tutorial.get_by_label("字号").press("ArrowRight")
        tutorial.get_by_role("button", name="深色", exact=True).click()
        expect(page.locator("html")).to_have_attribute("data-theme", "dark")
        button(page, "下一步").click()
        tutorial.get_by_role("button", name="纯本地写作").click()
        expect(tutorial.get_by_role("button", name="纯本地写作")).to_have_attribute("aria-pressed", "true")
        checks = []
        page.on("request", lambda req: checks.append(req.url) if req.url.endswith("/api/account") else None)
        page.reload()
        page.wait_for_load_state("networkidle")
        expect(tutorial).to_contain_text("纯本地写作")
        assert page.evaluate("appMessages.some(m=>m.action==='ready'&&m.value==='offline')")
        assert not checks
        button(page, "上一步").click()
        expect(tutorial.get_by_label("正文字体")).to_have_value("kai")
        expect(tutorial.get_by_label("字号")).to_have_value("20")
        tutorial.get_by_label("正文字体").select_option("song")
        tutorial.get_by_label("字号").press("ArrowLeft")
        tutorial.get_by_role("button", name="暖白").click()
        tutorial.screenshot(path=RESULTS / "tutorial.png", animations="disabled")
        button(page, "下一步").click()
        tutorial.get_by_role("button", name="Google 或自定义 API").click()
        button(page, "自定义 API").click()
        expect(page.get_by_label("服务地址")).to_be_visible()
        button(page, "取消").click()
        button(page, "下一步").click()
        button(page, "设置提示词与必读资料").click()
        button(page, "写作前必读").click()
        expect(page.locator(".choices")).to_contain_text("故事大纲")
        button(page, "取消").click()
        button(page, "接受建议").click()
        expect(tutorial.locator(".practice-sentence")).not_to_contain_text("雾很大")
        button(page, "撤销练习").click()
        button(page, "保留原文").click()
        expect(tutorial.locator(".practice-sentence")).not_to_contain_text("还没有散")
        button(page, "开始写作").click()
        expect(tutorial).to_have_count(0)
        page.evaluate("window.inkwellWindow.updateNotice('0.6.0')")
        expect(button(page, "有新版本 0.6.0")).to_be_visible()
        page.evaluate("window.inkwellWindow.updateNotice('')")
        print("PASS Mac update controls, offline preference and non-blocking version notification", flush=True)
        assert not sent
        assert "渡船靠岸的时候，雾还没有散。" in (root / "studio/雾港来信/正文/第一章 退潮以前.md").read_text()
        print("PASS first use, resume, font, dark, offline choice, provider, rules and local practice", flush=True)
        expect(page.get_by_role("dialog", name="写作前核读")).to_be_visible()
        expect(page.locator(".reader-layout")).to_be_visible()
        button(page, "关闭").click()
        read_required(page)
        page.screenshot(path=RESULTS / "desktop-sample.png", animations="disabled")
        button(page, "深色模式").click()
        button(page, "专注模式").click()
        expect(page.locator(".focused")).to_be_visible()
        page.screenshot(path=RESULTS / "desktop-focus.png", animations="disabled")
        button(page, "退出专注模式").click()
        button(page, "浅色模式").click()
        select(page, "渡船靠岸的时候，雾还没有散。")
        page.keyboard.insert_text("渡船挨上了石阶。雾还没有散。")
        expect(page.locator(".save")).to_have_text("已保存")
        button(page, "审阅修改").click()
        expect(page.locator(".delta.removed")).to_contain_text("渡船靠岸")
        expect(page.locator(".delta.added")).to_contain_text("挨上了石阶")
        page.screenshot(path=RESULTS / "desktop-review.png", animations="disabled")
        button(page, "关闭").click()
        button(page, "作品首页").click()
        expect(welcome).to_be_visible()
        print("PASS offline sample, night focus, revision diff and return to welcome", flush=True)
        welcome.get_by_role("button", name="新建小说").click()
        page.get_by_label("书名", exact=True).fill("春天的渡口")
        page.get_by_label("一句话大纲").fill("小渡口来了一只白鹭。")
        button(page, "选择存放位置").click()
        expect(page.locator(".book")).to_contain_text("春天的渡口")
        expect(page.locator(".cm-content")).to_contain_text("小渡口来了一只白鹭。")
        project = root / "春天的渡口"
        assert (project / "资料/故事大纲.md").read_text().endswith("小渡口来了一只白鹭。\n")
        button(page, "第一章").click()
        expect(button(page, "查看必读")).to_be_visible()
        read_required(page)
        page.locator(".cm-content").click()
        page.keyboard.press("Meta+a")
        page.keyboard.insert_text("# 第一章　远客\n\n春天的第一场雾从河面升起。")
        expect(page.locator(".save")).to_have_text("已保存")
        assert (project / "正文/第一章.md").read_text().endswith("升起。")
        page.reload()
        page.wait_for_load_state("networkidle")
        expect(welcome).to_have_count(0)
        expect(page.locator(".cm-content")).to_contain_text("春天的第一场雾")
        page.screenshot(path=RESULTS / "desktop-novel.png", animations="disabled")
        print("PASS novice start, new novel, prerequisite reading, offline writing and restore", flush=True)

        # Simulate a personal browser profile exporting its own local draft.
        source = session(False)
        source.locator(".file-row[title='正文/第一章.md']").click()
        expect(source.locator(".cm-content")).to_contain_text("春天的第一场雾")
        button(source, "新对话").click()
        source.get_by_label("对话名称").fill("原来的对话")
        source.get_by_label("分工说明").fill("只看节奏")
        button(source, "创建对话").click()
        source.get_by_label("给 AI 的请求").fill("这一段能再慢一些吗？")
        source.locator(".book").click()
        button(source, "迁移项目对话").click()
        with source.expect_download() as backup:
            button(source, "导出对话").click()
        path = root / "message.inkwell.json"
        backup.value.save_as(path)
        content = json.loads(path.read_bytes())
        assert len(content["pages"]) == 1
        assert content["pages"][0]["draft"] == "这一段能再慢一些吗？"
        assert set(content["pages"][0]) == {"path", "mode", "name", "messages", "draft"}
        page.locator(".book").click()
        button(page, "迁移项目对话").click()
        page.locator("dialog input[type=file]").set_input_files(path)
        expect(page.get_by_role("status")).to_contain_text("已导入 1 条对话")
        button(page, "关闭").click()
        button(page, "切换对话").click()
        expect(page.locator(".session-list")).to_contain_text("主对话")
        page.get_by_text("导入 · 原来的对话", exact=True).click()
        expect(page.get_by_label("给 AI 的请求")).to_have_value("这一段能再慢一些吗？")
        assert (project / "正文/第一章.md").read_text().endswith("升起。")
        source.close()
        print("PASS export and import between isolated profiles, no credentials or active edits, existing chats intact", flush=True)
        button(page, "作品首页").click()
        welcome.get_by_role("button", name="新建剧本").click()
        page.get_by_label("剧名", exact=True).fill("三场春雨")
        page.get_by_label("集数", exact=True).fill("3")
        page.get_by_label("单集时长（分钟）").fill("35")
        button(page, "选择存放位置").click()
        expect(page.locator(".book")).to_contain_text("三场春雨", timeout=20000)
        button(page, "工作台进度").click()
        expect(page.get_by_role("dialog")).to_contain_text("开始立项与设定", timeout=14000)
        button(page, "进度 0/9").click()
        expect(page.locator(".toast")).to_have_count(0, timeout=9500)
        page.screenshot(path=RESULTS / "desktop-script.png", animations="disabled")
        assert not sent
        assert "第3集" in (root / "三场春雨/进度.md").read_text()
        print("PASS new series wizard and the original episode queue from the application package", flush=True)
    except Exception:
        page.screenshot(path=RESULTS / "desktop-web-failure.png")
        raise
    finally:
        page.close()


with TemporaryDirectory(prefix="inkwell-profiles-") as tmp:
    root = Path(tmp).resolve()
    env = {"PATH": "/usr/bin:/bin", "HOME": str(root), "TMPDIR": str(root), "INKWELL_HOME": str(root / "studio")}
    with subprocess.Popen([binary, "--jitless", entry, "--desktop", "0"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          text=True, env=env, cwd=root) as child:
        def folders():
            for line in child.stdout:
                event = json.loads(line)
                assert event["event"] == "folder"
                child.stdin.write(json.dumps({"id": event["id"], "path": str(root)}) + "\n")
                child.stdin.flush()

        try:
            ready = json.loads(child.stdout.readline())
            thread = Thread(target=folders, daemon=True)
            thread.start()
            with sync_playwright() as p:
                browser = p.chromium.launch(headless=True, channel="chrome")
                try:
                    exercise(browser, "http://127.0.0.1:" + str(ready["port"]) + "/", ready["secret"], root)
                finally:
                    browser.close()
        finally:
            child.stdin.close()
            child.wait(timeout=12)

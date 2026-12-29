"""An isolated official script project on its own localhost instance."""
import os
from pathlib import Path
from tempfile import mkdtemp
import subprocess
from playwright.sync_api import expect, sync_playwright
from browser_support import button, RESULTS

storage = Path(mkdtemp(prefix="inkwell-studio-"))
book = storage / "分集测试"
env = dict(os.environ, INKWELL_PORT="0", INKWELL_HOME=str(storage), INKWELL_NO_OPEN="1", INKWELL_PROJECT=str(book))
subprocess.run(["node", "--input-type=module", "-e", """
import {newStudio} from "./server/files.ts"
import {planEpisodes} from "./server/studio.ts"
const name = "分集测试"
const project = newStudio(process.env.INKWELL_HOME, name, {name,episodes:1,minutes:45,strict:true})
await planEpisodes(project)
"""], env=env, check=True)
progress = (book / "进度.md").read_bytes()
server = subprocess.Popen(["node", "server/main.ts"], stdout=subprocess.PIPE, text=True, env=env)
try:
    url = server.stdout.readline().strip().split()[-1]
    assert url.startswith("http://127.0.0.1:")
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, channel="chrome")
        try:
            page = browser.new_page(viewport={"width": 1410, "height": 900})
            page.route(url + "api/account", lambda route: route.fulfill(json={}))
            page.goto(url)
            page.wait_for_load_state("networkidle")
            expect(page.locator(".book")).to_contain_text("分集测试")
            page.set_default_timeout(10000)
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            dialog = page.get_by_role("dialog")
            def press(name):
                button(page, name).click()
            def workbench():
                press("工作台进度")
                expect(dialog).to_contain_text("当前任务")
                expect(page.locator(".flow-header")).to_be_visible()
            def dismiss():
                press("关闭")
                expect(dialog).to_have_count(0)
            def choose(path):
                page.locator(".file-row[title='" + path + "']").click()
                expect(page.locator(".save")).to_have_attribute("title", path + " · ⌘S")
            def replace(value):
                content = page.locator(".cm-content")
                expect(content).to_have_attribute("contenteditable", "true")
                content.click()
                page.keyboard.press("Meta+a")
                page.keyboard.insert_text(value)
                expect(page.locator(".save")).to_have_text("已保存")
            def submit():
                workbench()
                press("提交本步验收")
                press("确认并完成任务")
                expect(page.locator(".approval")).to_have_count(0)
            def starting(name, step):
                press("开始" + name)
                expect(page.locator(".stage-line .on")).to_have_text(step)
                dismiss()

            expect(page.locator(".cm-content")).to_contain_text("45分钟")
            expect(page.locator(".cm-content")).not_to_contain_text("CONFIG-r")
            expect(page.locator(".cm-content")).to_have_attribute("contenteditable", "false")
            # A freshly mounted header must not accept a click while the first
            # local inspection is still replacing the placeholder layout.
            initial = []
            page.route(url + "api/workflow", initial.append, times=1)
            with page.expect_request(url + "api/workflow"):
                workbench()
            progress_tab = page.locator(".flow-header button").filter(has_text="进度")
            expect(progress_tab).to_be_disabled()
            expect(progress_tab).to_have_text("进度")
            assert initial[0].request.post_data_json["action"] == "inspect"
            initial[0].continue_()
            expect(progress_tab).to_have_text("进度 0/8")
            progress_tab.click()
            expect(progress_tab).to_have_attribute("aria-pressed", "true")
            expect(page.locator(".tasks")).to_contain_text("第1集审稿")
            page.locator(".task > button").first.click()
            page.screenshot(path=RESULTS / "studio-queue.png")
            assert (book / "进度.md").read_bytes() == progress
            press("当前任务")
            starting("立项与设定", "立项")
            choose("设定/世界观与主线.md")
            replace("# 世界观与主线\n## 世界观\n一座小岛。\n## 硬规则\n- 夜里停航。\n## 主线\n信使等船。\n")
            choose("文风/规范.md")
            replace("# 文风\n## 硬规则\n- 对白占比下限：70%\n- 单段动作最多行数：2\n- 每场必须有场景头：是\n## 软规则\n口语化\n## 范例片段\n无\n")
            submit()
            starting("人物小传", "人物")
            press("新建人物小传")
            page.get_by_label("人物名", exact=True).fill("甲")
            page.get_by_label("人物代号（拼音大写）").fill("JIA")
            press("新建")
            expect(page.locator(".cm-content")).to_contain_text("状态日志")
            replace("# 甲\n## 固定设定\n- 身份：信使\n## 台词样例\n- 甲：天亮了。\n- 甲：雾散了。\n- 甲：船来了吗？\n## 状态日志\n")
            submit()
            starting("分集大纲", "大纲")
            expect(page.locator(".cm-content")).to_contain_text("分集大纲总览")
            replace("# 分集大纲总览\n| 集 | 标题 | 出场人物 | 关联伏笔 | 场景 |\n|---|---|---|---|---|\n| 1 | 雾 | 甲 | — | 长堤 |\n")
            workbench()
            page.locator(".flow-files button").filter(has_text="分集大纲/第001集.md").first.click()
            press("新建")
            expect(page.locator(".cm-content")).to_contain_text("结尾钩子")
            replace("# 第001集 雾\n## 梗概\n等船。\n## 场景\n- 1-1 夜 外 长堤：盼着天亮\n## 结尾钩子\n海雾升起。\n")
            submit()
            press("开始第1集写作")
            press("生成写作包与分场表")
            expect(page.locator(".stage-line .on")).to_have_text("分场")
            dismiss()
            expect(page.locator(".cm-content")).to_contain_text("场号")
            replace("# 第001集 分场表\n| 场号 | 场景头 | 出场人物 | 本场任务 | 预计长度 |\n|---|---|---|---|---|\n| 1-1 | 夜 外 长堤 | 甲 | 等人 | 50字 |\n")
            workbench()
            press("预览并确认分场")
            press("确认这版分场")
            expect(page.locator(".approval")).to_contain_text("核读写作")
            press("阅读下一份")
            page.screenshot(path=RESULTS / "studio-prerequisites.png")
            expect(button(page, "核读完成，开始写作")).to_be_disabled()
            assert not (book / "正文" / "第001集.md").exists()
            for i, rule in enumerate(["夜里停航", "信使等船", "最后起雾"]):
                page.get_by_label("约束 " + str(i+1)).fill(rule)
            press("核读完成，开始写作")
            expect(page.locator(".stage-line .on")).to_have_text("写作")
            dismiss()
            expect(page.locator(".save")).to_have_attribute("title", "正文/第001集.md · ⌘S")
            text_file = book / "正文" / "第001集.md"
            assert "【本集读取回执】" in text_file.read_text()
            expect(page.locator(".cm-content")).not_to_contain_text("【本集读取回执】")
            replace("1-1 夜 外 长堤\n人物：甲\n△起雾。\n甲：灯塔亮了一整夜，说好要来的人，怎么偏偏又没来呢？\n")
            assert text_file.read_text().startswith("【校验:TXT001-r2】\n【本集读取回执】")
            before_export = text_file.read_bytes(), (book / "进度.md").read_bytes()
            press("全书查找")
            query = dialog.get_by_label("查找内容")
            query.fill("灯塔亮了一整夜")
            query.press("Enter")
            expect(dialog.locator(".book-search-hit")).to_have_count(1)
            dialog.locator(".book-search-compare").click()
            expect(page.locator(".reader-text mark")).to_have_text("灯塔亮了一整夜")
            expect(page.locator(".reader-text")).not_to_contain_text("读取回执")
            press("返回对话")
            press("合稿导出")
            expect(dialog.get_by_role("checkbox")).to_have_count(1)
            expect(dialog.get_by_role("checkbox", name="正文/第001集.md")).to_be_checked()
            dialog.get_by_label("导出格式").select_option("txt")
            with page.expect_download() as saving:
                press("导出纯文本")
            output = storage / "交稿.txt"
            saving.value.save_as(output)
            exported = output.read_text(encoding="utf-8-sig")
            assert "灯塔亮了一整夜" in exported and "读取回执" not in exported and "校验:" not in exported
            assert (text_file.read_bytes(), (book / "进度.md").read_bytes()) == before_export
            dismiss()
            press("检查文风")
            expect(page.locator(".reading")).to_contain_text("对白占比")
            expect(page.locator(".reading")).not_to_contain_text("违规")
            dismiss()
            page.screenshot(path=RESULTS / "studio.png")
            workbench()
            press("提交写作验收")
            press("完成写作，交给独立审稿")
            starting("第1集审稿", "审稿")
            expect(page.locator(".cm-content")).to_contain_text("第1轮")
            review = book / "审稿" / "第001集.md"
            report = review.read_text()
            import re
            report = re.sub(r"^(- [^：\n]+：)$", r"\1通过", report, flags=re.M)
            replace(report)
            workbench()
            press("检查并提交正文验收")
            press("验收正文并归档")
            expect(page.locator(".stage-line .on")).to_have_text("更新前情")
            dismiss()
            assert "读取回执" not in text_file.read_text()
            assert "归档凭据：" in review.read_text()
            expect(page.locator(".cm-content")).to_contain_text("剧情摘要")
            replace("# 第001集摘要\n## 剧情摘要\n甲在长堤等船，海雾升起。\n## 状态变化\n- 甲：到达长堤\n## 伏笔变动\n无\n## 秘密变动\n无\n")
            workbench()
            press("预览前情与状态更新")
            expect(page.locator(".approval")).to_contain_text("更新对比")
            page.screenshot(path=RESULTS / "studio-preview.png")
            press("写入已核对的更新")
            press("确认并完成任务")
            expect(dialog).to_contain_text("下一步　主线检查")
            dismiss()
            assert "截至集：1\n摘要依据：sha256:" in (book / "前情" / "全剧前情.md").read_text()
            assert "- 第1集：到达长堤" in (book / "人物" / "甲.md").read_text()
            assert "2-1审 第1集审稿 | 已完成" in (book / "进度.md").read_text()
            page.reload()
            page.wait_for_load_state("networkidle")
            workbench()
            expect(dialog).to_contain_text("下一步　主线检查")
            assert not errors, errors
            print("PASS script setup to approved recap, lookup, comparison, receipt-free export and progress reload")
        except Exception:
            page.screenshot(path=RESULTS / "studio-failure.png")
            raise
        finally:
            browser.close()
finally:
    server.terminate()
    server.wait(timeout=10)

"""Import, excerpt selection and isolated app handoff, with no outbound model usage."""
from uuid import uuid4
from zipfile import ZipFile
from pathlib import Path
import json

from playwright.sync_api import expect
from browser_support import browser_test, button, chapter, HOME, RESULTS, FIRST, STORY, select, end, THIRD

suffix = uuid4().hex[:6]
folder = RESULTS / ("reference-inputs-" + suffix)
folder.mkdir()
base = "参考" + suffix
text = "不要带上的开头。\n只引这一行。\n也不要带上结尾。"
for ext, body in [("md", text), ("txt", "河岸留下潮汐的痕迹。"), ("csv", "人物,地点\n甲,码头"),
                  ("srt", "1\n00:00:00,000 --> 00:00:09,000\n窗外下着雨。"),
                  ("html", "<html><body><h1>Inside</h1><p>reference text</p></body></html>")]:
    (folder / (base + ext + "." + ext)).write_text(body, encoding="gb18030" if ext == "txt" else "utf-8")
with ZipFile(folder / (base + "docx.docx"), "w") as package:
    package.writestr("word/document.xml", """<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
    <w:body><w:p><w:r><w:t>文字版文档</w:t></w:r></w:p></w:body></w:document>""")
with ZipFile(folder / (base + "epub.epub"), "w") as package:
    package.writestr("OEBPS/book.opf", """<package><manifest><item id="c1" href="chapter.xhtml"/></manifest>
    <spine><itemref idref="c1"/></spine></package>""")
    package.writestr("OEBPS/chapter.xhtml", """<html xmlns="http://www.w3.org/1999/xhtml"><body><p>书页上的字</p></body></html>""")

with browser_test("references", empty_pdfs=1) as page:
    page.set_default_timeout(15000)
    path = chapter(page)
    maker = page.context.browser.new_page()
    maker.set_content("<html><body><p>可提取的中文资料</p></body></html>")
    maker.pdf(path=folder / (base + "pdf.pdf"))
    maker.set_content("<html><body></body></html>")
    blank = RESULTS / (base + "-blank.pdf")
    maker.pdf(path=blank)
    maker.close()
    inputs = {file: file.read_bytes() for file in folder.iterdir()}
    button(page, "参考资料库").click()
    page.locator(".ref-drop input[type=file]").set_input_files(list(inputs))
    expect(page.locator(".ref-name")).to_have_count(len(inputs), timeout=15000)
    expect(page.locator(".reference-entries .error")).to_have_count(0)
    button(page, "导入参考资料").click()
    expect(page.locator(".flow-message")).to_contain_text("已保存 " + str(len(inputs)))
    assert all(p.read_bytes() == before for p, before in inputs.items())
    library = path.parent.parent / "参考资料"
    for ext, expected in [("pdf", "可提取的中文资料"), ("txt", "河岸"), ("epub", "书页上的字"), ("html", "reference text"),
                          ("docx", "文字版文档"), ("srt", "窗外下着雨"), ("csv", "甲,码头"), ("md", text)]:
        assert expected in (library / (base + ext + ".md")).read_text(), ext
    page.screenshot(path=RESULTS / "references.png")
    page.locator(".ref-drop input[type=file]").set_input_files(blank)
    expect(page.locator(".reference-entries .error")).to_contain_text("OCR")
    button(page, "关闭").click()
    print("PASS 8 local formats, including PDF/GB18030/EPUB, empty PDF reported, original bytes unchanged")

    button(page, "设置").click()
    button(page, "Google").click()
    page.get_by_label("Google 接入方式").select_option("gemini-app")
    page.get_by_role("checkbox").check()
    expect(button(page, "使用桌面交接")).to_be_enabled(timeout=60000)
    button(page, "使用桌面交接").click()
    expect(page.locator(".provider")).to_contain_text("Gemini App")
    button(page, "引用资料").click()
    page.get_by_label("搜索资料").fill(base + "md")
    button(page, "节选").click()
    target = page.get_by_label("选择节选文字")
    target.focus()
    target.press("Meta+ArrowUp")
    target.press("ArrowDown")
    target.press("Meta+Shift+ArrowRight")
    assert target.evaluate("(t) => t.value.slice(t.selectionStart,t.selectionEnd)") == "只引这一行。"
    button(page, "只引用节选").click()
    button(page, "确定引用 1 份").click()
    select(page, FIRST)
    page.get_by_label("给 AI 的请求").fill("请根据节选改写第一段。")
    button(page, "发送").click()
    expect(page.locator(".handoff")).to_be_visible()
    task = max((HOME / "books").glob("*/handoffs/*/任务.md"), key=lambda p: p.stat().st_mtime_ns)
    body = task.read_text()
    assert "只引这一行。" in body and "不要带上的开头" not in body and "也不要带上结尾" not in body
    assert "资料/故事大纲.md" in body
    version = body.splitlines()[0].split(" · ")[-1]
    end(page, THIRD)
    page.keyboard.insert_text("新写的一句。")
    page.screenshot(path=RESULTS / "gemini-handoff.png")
    reply = {"version": version, "reply": "本机文件协议测试", "edits": [
        {"line": 1, "original": FIRST, "replacement": "测试回传的新句。"}
    ]}
    (task.parent / "回复.json").write_text(json.dumps(reply), encoding="utf8")
    expect(page.locator(".proposal")).to_have_text("测试回传的新句。")
    button(page, "接受").click()
    expect(page.locator(".after-edit")).to_have_text("测试回传的新句。")
    expect(page.locator(".save")).to_have_text("已保存")
    assert path.read_text() == STORY.replace(FIRST, "测试回传的新句。") + "新写的一句。"
    print("PASS explicit Gemini App file round trip (fixture reply only), precise excerpt and concurrent third paragraph")

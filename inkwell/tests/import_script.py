"""Import a temporary DOCX fixture and edit a script episode in the test project."""
from zipfile import ZipFile
from uuid import uuid4
from playwright.sync_api import expect
from browser_support import browser_test, button, chapter, line, RESULTS, HOME, FIRST

with browser_test("import") as page:
    path = chapter(page)
    name = "导入测试" + uuid4().hex[:6]
    docx = RESULTS / (name + ".docx")
    with ZipFile(docx, "w") as package:
        package.writestr("word/document.xml", """<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
        <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>雨季</w:t></w:r></w:p>
        <w:p><w:r><w:t>雨落在窗上。</w:t></w:r><w:r><w:t>风起。</w:t></w:r></w:p>
        </w:body></w:document>""")
    original = docx.read_bytes()
    page.locator('input[type=file]').set_input_files(docx)
    button(page, "导入").click()
    expect(page.locator(".cm-content")).to_contain_text("雨落在窗上。风起。")
    assert (path.parent / (name + ".md")).read_text() == "# 雨季\n\n雨落在窗上。风起。\n"
    assert docx.read_bytes() == original
    page.locator(".file-row").filter(has_text=path.stem).click()
    expect(line(page, FIRST)).to_be_visible()
    print("PASS DOCX text, heading, originals untouched; chapter switching", flush=True)
    button(page, "剧本").click()
    button(page, "新建分集").click()
    episode = 1
    while (HOME / "雾港来信" / "正文" / f"第{episode:03d}集.md").exists():
        episode += 1
    page.get_by_label("集号").fill(str(episode))
    button(page, "新建").click()
    expect(page.locator(".scene")).to_contain_text(f"{episode}-1")
    button(page, "台词").click()
    page.keyboard.insert_text("客人")
    expect(page.locator(".save")).to_have_text("已保存")
    script = (path.parent / f"第{episode:03d}集.md").read_text()
    assert script.startswith(f"{episode}-1 日 内 地点\n人物：")
    assert script.endswith("\n客人：")
    button(page, "场景头").click()
    page.keyboard.insert_text("码头")
    expect(page.locator(".save")).to_have_text("已保存")
    assert (path.parent / f"第{episode:03d}集.md").read_text().endswith(f"\n{episode}-2 日 内 码头")
    page.screenshot(path=RESULTS / "script.png")
    print("PASS script mode, new episode, dialogue", flush=True)

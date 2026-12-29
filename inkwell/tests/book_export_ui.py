"""Export real browser downloads from a temporary book with one synthetic pending edit."""
import json
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from playwright.sync_api import expect

from browser_support import FIRST, RESULTS, STORY, THIRD, button, end, read_required, write
from isolated_browser import isolated_editor


ONE = "正文/第一章 退潮以前.md"
TWO = "正文/第二章 无人投递.md"
THREE = "正文/第三章 灯塔守夜人.md"
OPTIONAL = "正文/雨停以后.md"
PRIVATE = ("写作笔记.md", "正文/写作笔记.md", "资料/收信人.md", "参考资料/正文/第四章 山雨.md")
TITLE = "雾港/校样"
PENDING = "乌云压在空旷的码头上。"
LATEST = "她写下「3 < 5 & 7 > 2」。"
BEFORE = "塔顶没有点灯。"
AFTER = "塔顶又亮了一次。"
EXCLUDED = "这封信被寄回了原处。"
NOTE_TEXT = "只留给作者的校对标记"


def document_text(path, forbidden):
    word = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
    with ZipFile(path) as package:
        assert package.testzip() is None
        assert {"[Content_Types].xml", "_rels/.rels", "word/document.xml"} <= set(package.namelist())
        for name in package.namelist():
            raw = package.read(name)
            assert not any(marker.encode() in raw for marker in forbidden), name
            if name.endswith((".xml", ".rels")):
                ET.fromstring(raw)
        doc = ET.fromstring(package.read("word/document.xml"))
        assert doc.tag == word + "document"
        assert len(doc.findall(".//" + word + "pageBreakBefore")) == 1
        return "\n".join("".join(t.text or "" for t in p.iter(word + "t"))
                         for p in doc.iter(word + "p"))


def exercise(page, url, home):
    prompts = []

    def suggest(route):
        request = route.request.post_data_json
        prompts.append(request["prompt"])
        answer = {"version": request["version"], "reply": "一条试改。", "edits": [
            {"line": 1, "original": FIRST, "replacement": PENDING}
        ]}
        result = {"type": "result", "model": "本地测试", "deltas": 1, "answer": answer}
        route.fulfill(content_type="application/x-ndjson", body=json.dumps(result) + "\n")

    page.route(url + "api/chat", suggest)
    page.goto(url)
    page.wait_for_load_state("networkidle")
    root = home / "雾港来信"
    expect(page.locator(".book")).to_have_attribute("title", str(root))
    assert root.resolve().parent == home and (root / ONE).is_file()
    for name in (*PRIVATE, OPTIONAL):
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text(NOTE_TEXT, encoding="utf8")
    (root / TWO).write_text(EXCLUDED, encoding="utf8")
    (root / THREE).write_text("# 第三章 灯塔守夜人\n\n" + BEFORE, encoding="utf8")
    originals = {p: p.read_bytes() for p in root.rglob("*.md") if not p.relative_to(root).parts[0].startswith(".")}

    page.reload()
    page.wait_for_load_state("networkidle")
    expect(page.locator(".book")).to_have_attribute("title", str(root))
    if button(page, "关闭").is_visible():
        button(page, "关闭").click()
    read_required(page)
    write(page, root / ONE)
    page.get_by_label("协作方式").select_option("suggest")
    page.get_by_label("方案数量", exact=True).select_option("1")
    page.get_by_label("给 AI 的请求").fill("试改第一段。")
    button(page, "发送").click()
    expect(page.locator(".proposal")).to_have_text(PENDING)

    # Hold one autosave so a disk-only export cannot accidentally pass on a slow machine.
    paused = []
    page.route(url + "api/save", paused.append, times=1)
    end(page, THIRD)
    with page.expect_request(url + "api/save"):
        page.keyboard.insert_text(LATEST)
    expect(page.locator(".save")).to_have_text("保存中…")
    assert len(paused) == 1 and (root / ONE).read_text() == STORY

    downloads, reads = [], []
    page.on("download", lambda item: downloads.append(item.suggested_filename))
    page.on("request", lambda req: reads.append(req.post_data_json["path"]) if req.url == url + "api/read" else None)
    button(page, "合稿导出").click()
    dialog = page.get_by_role("dialog", name="合稿导出", exact=True)
    expect(dialog).to_be_visible()

    def chapter(name):
        return dialog.get_by_role("checkbox", name=name, exact=True)

    def download(extension, label, order, obsolete):
        dialog.get_by_label("导出格式", exact=True).select_option(extension)
        with page.expect_download() as event:
            button(dialog, label).click()
        item = event.value
        assert item.suggested_filename == "雾港_校样-合稿." + extension
        path = home / item.suggested_filename
        item.save_as(path)
        forbidden = (NOTE_TEXT, PENDING, EXCLUDED, obsolete)
        text = document_text(path, forbidden) if extension == "docx" else path.read_text(encoding="utf-8-sig")
        assert all(text.count(marker) == 1 for marker in (TITLE, "第一章 退潮以前", "第三章 灯塔守夜人", *order)), text
        assert sorted(order, key=text.index) == order, text
        assert not any(marker in text for marker in forbidden), text
        if extension == "md":
            assert text.startswith("# " + TITLE)
        if extension == "txt":
            assert not any(line.startswith("#") for line in text.splitlines())

    expect(chapter(ONE)).to_be_checked()
    for path in PRIVATE:
        expect(chapter(path)).to_have_count(0)
    expect(chapter(OPTIONAL)).to_be_visible()
    expect(chapter(OPTIONAL)).not_to_be_checked()
    button(dialog, "清空").click()
    expect(button(dialog, "导出 DOCX")).to_be_disabled()
    button(dialog, "全选正文").click()
    for path in (ONE, TWO, THREE):
        expect(chapter(path)).to_be_checked()
    expect(chapter(OPTIONAL)).not_to_be_checked()
    chapter(TWO).uncheck()
    button(dialog, "上移 " + THREE).click()
    dialog.get_by_label("书名", exact=True).fill(TITLE)
    expect(dialog).to_contain_text("当前编辑器 · 未保存")
    expect(dialog.locator(".export-preview")).to_contain_text(BEFORE)
    page.screenshot(path=RESULTS / "book-export.png", animations="disabled")
    download("docx", "导出 DOCX", [BEFORE, FIRST, LATEST], AFTER)
    assert (root / ONE).read_text() == STORY

    # The first file has already been re-read when another editor changes it.
    def change_before_final_check(route):
        (root / THREE).write_text("在最后一次核对前已改变。", encoding="utf8")
        route.continue_()

    page.route(url + "api/manuscript-check", change_before_final_check, times=1)
    button(dialog, "导出 DOCX").click()
    expect(dialog).to_contain_text("正文有改动")
    assert len(downloads) == 1
    (root / THREE).write_bytes(originals[root / THREE])
    button(dialog, "重新读取").click()
    expect(dialog.locator(".export-preview")).to_contain_text(BEFORE)

    # A closed chapter changed after preview. No stale download may reach the browser.
    (root / THREE).write_text("# 第三章 灯塔守夜人\n\n" + AFTER, encoding="utf8")
    originals[root / THREE] = (root / THREE).read_bytes()
    button(dialog, "导出 DOCX").click()
    expect(dialog).to_contain_text("正文有改动")
    assert len(downloads) == 1
    button(dialog, "重新读取").click()
    expect(dialog.locator(".export-preview")).to_contain_text(AFTER)
    expect(chapter(TWO)).not_to_be_checked()
    download("md", "导出 Markdown", [AFTER, FIRST, LATEST], BEFORE)
    button(dialog, "下移 " + THREE).click()
    download("txt", "导出纯文本", [FIRST, LATEST, AFTER], BEFORE)
    assert len(downloads) == 3
    assert THREE in reads and set(reads) <= {ONE, TWO, THREE}, reads
    button(dialog, "关闭").click()
    paused[0].continue_()
    expect(page.locator(".save")).to_have_text("已保存")
    expect(page.locator(".proposal")).to_have_text(PENDING)
    originals[root / ONE] = (STORY + LATEST).encode()
    for path, expected in originals.items():
        assert path.read_bytes() == expected, path.name

    # An external change to the open editor cannot be resolved by re-reading the export.
    button(page, "合稿导出").click()
    expect(button(dialog, "导出 DOCX")).to_be_enabled()
    (root / ONE).write_text("另一窗口保留的版本。", encoding="utf8")
    expect(dialog.get_by_role("alert")).to_contain_text("编辑器与磁盘版本冲突", timeout=9500)
    button(dialog, "重新读取").click()
    expect(button(dialog, "导出 DOCX")).to_be_disabled()
    button(dialog, "关闭").click()
    expect(page.locator(".cm-content")).to_contain_text(LATEST)
    assert (root / ONE).read_text() == "另一窗口保留的版本。"
    assert len(downloads) == 3 and prompts == ["试改第一段。"]
    print("PASS DOCX, Markdown and text downloads, unsaved edits, pending proposal, private notes, order and stale preview")


if __name__ == "__main__":
    with isolated_editor("book-export") as context:
        exercise(*context)

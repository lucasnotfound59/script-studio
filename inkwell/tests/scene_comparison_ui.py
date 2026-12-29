"""Blindly compare two real, synthetic chapter checkpoints without a model."""
from playwright.sync_api import expect
from browser_support import RESULTS, button, read_required
from isolated_browser import isolated_editor


FIRST = "他在屋檐下站了一阵。\n\n船还没来。"
SECOND = "  他等到檐下的水滴尽，船才靠岸。\n\n他没有上船。"
OTHER = "她把那把伞收起来了。"
BRIEF = "第一份私有构想"
CANDIDATE = "这份备选文字不得出现在复盘里。"


def exercise(page, url, home):
    assert url.startswith("http://127.0.0.1:")
    book = home / "雾港来信"
    requests, blocked = [], []

    def local(route):
        req = route.request
        name = req.url.removeprefix(url + "api/")
        if name in {"chat", "handoff", "script-read", "custom-test", "save"}:
            blocked.append(name)
            return route.abort()
        if name == "cowrite":
            requests.append(req.post_data_json)
        route.fallback()

    page.route(url + "api/*", local)
    with page.expect_request(url + "api/gate") as opening:
        page.goto(url)
    page.wait_for_load_state("networkidle")
    expect(page.locator(".book")).to_have_attribute("title", str(book))
    if button(page, "关闭").is_visible():
        button(page, "关闭").click()
    read_required(page)
    ref = opening.value.post_data_json
    assert ref["path"] == "正文/第一章 退潮以前.md" and book.resolve().parent == home

    # Make the sample data through the editor's own append-only archive.
    def post(name, **payload):
        result = page.request.post(url + "api/" + name, data={**ref, **payload},
                                   headers={"Origin": url.rstrip("/"), "X-Inkwell": "local",
                                            "Content-Type": "application/json"})
        assert result.ok, (name, result.status, result.text())
        return result.json()

    gate, current = post("gate"), post("read")
    assert gate["open"]
    length = len(current["text"].encode("utf-16-le")) // 2
    initial = dict(scene="", rev=0, brief=BRIEF, text=FIRST, phase="draft", note="工作稿私有说明",
                   origin={"from": length, "to": length, "original": "", "prefix": "\n",
                           "identity": gate["identity"], "hash": current["hash"], "refs": []},
                   points=[{"number": 1, "from": 0, "to": 1, "quote": FIRST[0],
                            "options": [{"text": CANDIDATE, "effect": "不带入复盘"}]}])
    first = post("cowrite", op="save", sheet=initial)
    second = post("cowrite", op="save", sheet={**first, "text": SECOND, "points": []})
    post("cowrite", op="save", sheet={**second, "phase": "confirmed"})
    other = post("cowrite", op="save", sheet={**initial, "brief": "另一个前提", "text": OTHER, "points": []})
    archive = book / ".fiction-cowrite"
    manuscript = book / ref["path"]
    before = {p: p.read_bytes() for p in [manuscript, *archive.rglob("*.json")]}

    button(page, "共写一场").click()
    button(page, "同场盲读").click()
    dialog = page.get_by_role("dialog", name="同场盲读", exact=True)
    start = button(dialog, "开始盲读")
    reveal = button(dialog, "揭晓来源")

    def field(label):
        return dialog.get_by_label(label, exact=True)

    field("第一份场景").select_option(first["scene"])
    field("第二份场景").select_option(first["scene"])
    field("第一份轮次").select_option("3")
    field("第二份轮次").select_option("3")
    expect(start).to_be_disabled()
    field("第二份轮次").select_option("4")
    start.click()
    expect(dialog.get_by_role("alert")).to_contain_text("正文相同")
    field("第一份轮次").select_option("2")
    field("第二份轮次").select_option("3")
    dialog.locator("summary").click()
    field("共同前提").fill("渡口等船。")
    field("差异备注").fill("第二份下过雨。")
    start.click()
    expect(reveal).to_be_disabled()
    drafts = dialog.locator(".comparison-prose")
    expect(drafts).to_have_count(2)
    pair = drafts.all_text_contents()
    assert set(pair) == {FIRST, SECOND}
    assert not any(s in dialog.inner_text() for s in [BRIEF, CANDIDATE, first["scene"], "第二份", "工作稿私有说明"])
    assert not dialog.locator('[aria-pressed="true"]').count()
    expect(button(dialog, "导出复盘")).to_have_count(0)
    page.screenshot(path=RESULTS / "scene-comparison.png", animations="disabled")
    for question, choice in [
        ("读起来更自然", "甲稿"), ("更像自己的作品", "乙稿"), ("更能激发新想法", "一样"),
        ("愿意长期投入这样的精力", "都不选")
    ]:
        button(dialog.get_by_role("group", name=question), choice).click()
    field("盲读随记").fill("只留下风声。\n保留空行。")
    page.keyboard.press("Escape")
    expect(button(dialog, "确认关闭")).to_be_visible()
    button(dialog, "返回盲读").click()
    expect(field("盲读随记")).to_have_value("只留下风声。\n保留空行。")
    assert drafts.all_text_contents() == pair
    reveal.click()
    expect(button(dialog, "导出复盘")).to_be_visible()
    assert drafts.all_text_contents() == pair
    field("揭晓后补充").fill("再核对一次人物所知。")
    with page.expect_download() as result:
        button(dialog, "导出复盘").click()
    assert result.value.suggested_filename == "同场盲读-复盘.txt"
    report = result.value.path().read_text(encoding="utf-8-sig")
    for source, text in zip(("甲稿", "乙稿"), pair):
        provenance = "第一份 · 第 2 轮" if text == FIRST else "第二份 · 第 3 轮"
        assert source + "　" + provenance + " · " + first["scene"] in report
    assert all(s in report for s in ["渡口等船。", "第二份下过雨。", "读起来更自然　甲稿", "更像自己的作品　乙稿",
                                     "更能激发新想法　一样", "愿意长期投入这样的精力　都不选",
                                     "只留下风声。\n保留空行。", "再核对一次人物所知。"])
    assert not any(s in report for s in [FIRST, SECOND, OTHER, CANDIDATE, BRIEF, "工作稿私有说明", str(home)])

    button(dialog, "重新选稿").click()
    button(dialog, "确认重选").click()
    field("第二份场景").select_option(other["scene"])
    field("第二份轮次").select_option("2")
    start.click()
    expect(dialog).to_contain_text("参考资料有变化")
    assert set(drafts.all_text_contents()) == {FIRST, OTHER}
    expect(reveal).to_be_disabled()
    button(dialog.get_by_role("group", name="读起来更自然"), "未定").click()
    reveal.click()
    expect(dialog.locator(".comparison-vote strong")).to_have_text(["未定"] * 4)
    page.set_viewport_size({"width": 920, "height": 660})
    assert dialog.locator(".dialog-body").evaluate("el => el.scrollWidth <= el.clientWidth + 1")
    button(dialog, "关闭").click()
    button(dialog, "确认关闭").click()
    expect(dialog).to_have_count(0)
    assert not blocked, blocked
    assert {r["op"] for r in requests} == {"list", "history", "read"}
    assert all(r.get("stamp") and r.get("rev") for r in requests if r["op"] == "read")
    assert before == {p: p.read_bytes() for p in [manuscript, *archive.rglob("*.json")]}
    print("PASS blind order, distinct rounds, anonymous choices, author notes, private export, no model or manuscript writes")


if __name__ == "__main__":
    with isolated_editor("scene-comparison") as context:
        exercise(*context)

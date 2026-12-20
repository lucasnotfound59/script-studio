"""The local results page works offline and displays the same numbers as the exported rows."""
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
import json

root=Path(__file__).resolve().parents[2]
expected=json.loads((root/"docs/results/retrieval.json").read_text())["results"]
perf=json.loads((root/"docs/results/performance.json").read_text())["packaged"]
with sync_playwright() as pw:
    browser=pw.chromium.launch(headless=True,channel="chrome")
    try:
        context=browser.new_context(offline=True,locale="zh-CN",viewport={"width":1200,"height":880})
        page=context.new_page()
        issues=[]
        page.on("request",lambda r:issues.append(r.url[:20]) if not r.url.startswith("file:") else None)
        page.on("pageerror",lambda e:issues.append(str(e)))
        page.goto((root/"output/Inkwell-检索实测.html").as_uri())
        expect(page.locator("#items details")).to_have_count(24)
        page.locator("#items details").first.locator("summary").click()
        expect(page.locator("#items blockquote").first).to_contain_text("李雪")
        page.screenshot(path=root/"test-results/quality-overview.png")
        for group,key in [("独立题","独立题"),("开发题","开发题"),("","合计")]:
            page.locator("#group").select_option(group)
            for dim in ["512","1024"]:
                page.locator("#dimensions").select_option(dim)
                for k in ["1","5","10"]:
                    page.locator("#k").select_option(k)
                    result=expected[key]["hybrid"+dim]
                    expect(page.locator("#headline")).to_contain_text(f"{result['top'+k]} / {result['n']} 题")
        page.locator("#missed").check()
        expect(page.locator("#items details")).to_have_count(1)
        expect(page.locator("#items")).to_contain_text("官样公文")
        page.locator("#query").fill("蚂蚁")
        expect(page.locator("#items details")).to_have_count(1)
        page.locator("#speed").click()
        for run,data in perf.items():
            page.locator("#run").select_option(run)
            for size,m in data.items():
                page.locator("#volume").select_option(size)
                expect(page.locator("#speedTable")).to_contain_text(f"{m['context']['median']:.1f} ms")
        page.screenshot(path=root/"test-results/quality-timings.png")
        for w,h in [(1152,825),(390,850)]:
            page.set_viewport_size({"width":w,"height":h})
            for selector in ("#quality","#speed"):
                page.locator(selector).click()
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        assert not issues,issues
        print("PASS offline quality report, all hit cutoffs, original citations, timing tables and viewport widths")
    finally:
        browser.close()

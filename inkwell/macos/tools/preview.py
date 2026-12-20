"""Build a self-contained walkthrough from the isolated UI checks and verify it offline."""
from pathlib import Path
import base64
import json
import subprocess
from playwright.sync_api import sync_playwright, expect

base = Path(__file__).resolve().parents[2]
guide = base / "output/pdf/Inkwell-快速上手.pdf"
page_file = base / "output/Inkwell-应用介绍.html"
source = Path(__file__).with_suffix(".html").read_text()
example = base / "output/demo/小镇回声-前两集.txt"
example.parent.mkdir(exist_ok=True)
example.write_bytes(subprocess.check_output(["node", "--input-type=module", "-e",
    'import {demoScript} from "./tests/demo-script.ts";process.stdout.write(demoScript.text+"\\n")'], cwd=base))
assets = {
    "BRAND_ICON": ("image/svg+xml", base / "public/inkwell.svg"),
    "HARBOR_ART": ("image/svg+xml", base / "public/harbor.svg"),
    "GUIDE_PDF": ("application/pdf", guide),
    "DEMO_TEXT": ("text/plain;charset=utf-8", example),
    "SAMPLE_SCREEN": ("image/png", base / "test-results/desktop-sample.png"),
    "SCRIPT_SCREEN": ("image/png", base / "test-results/desktop-script.png"),
    "IMPORT_SCREEN": ("image/png", base / "test-results/script-slices.png"),
    "MEMORY_SCREEN": ("image/png", base / "test-results/memory-search.png"),
    "CONTEXT_SCREEN": ("image/png", base / "test-results/memory-context.png"),
    "REVIEW_SCREEN": ("image/png", base / "test-results/desktop-review.png"),
    "FOCUS_SCREEN": ("image/png", base / "test-results/desktop-focus.png")
}
for token, (mime, path) in assets.items():
    assert source.count(token) == 1
    source = source.replace(token, "data:" + mime + ";base64," + base64.b64encode(path.read_bytes()).decode())
source = source.replace("VERSION", json.loads((base / "package.json").read_text())["version"])
page_file.write_text(source, encoding="utf-8")

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True, channel="chrome")
    try:
        context = browser.new_context(offline=True, accept_downloads=True)
        page = context.new_page()
        external = []
        page.on("request", lambda req: external.append(req.url[:20]) if req.url.startswith(("http:", "https:")) else None)
        page.goto(page_file.as_uri())
        for width, height in ((1280, 860), (390, 850)):
            page.set_viewport_size({"width": width, "height": height})
            for view in ["novel", "script", "import", "review", "focus", "memory", "context"]:
                page.locator("label[for=" + view + "]").click()
                expect(page.locator("figure." + view)).to_be_visible()
                assert page.locator("figure:visible").count() == 1
                assert page.locator("figure:visible img").evaluate("img => img.complete && img.naturalWidth > 900")
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
                if view == "novel":
                    page.screenshot(path=base / "test-results" / f"introduction-{width}.png", full_page=True)
        for link, original in [("入门指南", guide), ("示例剧本", example)]:
            with page.expect_download(timeout=7000) as event:
                page.get_by_role("link", name=link).click()
            assert event.value.path().read_bytes() == original.read_bytes()
        assert not external
        print("PASS offline local tour, seven views at two sizes, identical PDF and example script downloads")
    finally:
        browser.close()

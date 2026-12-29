"""Render the Chinese guide from one portable, offline HTML file."""
from pathlib import Path
import base64
import json
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[2]
out = root / "output/pdf"
out.mkdir(parents=True, exist_ok=True)
source = Path(__file__).with_suffix(".html").read_text(encoding="utf-8")
for token, name, mime in [("BRAND_ICON", "public/inkwell.svg", "image/svg+xml"),
                          ("WELCOME_PANEL", "test-results/welcome-panel.png", "image/png")]:
    source = source.replace(token, "data:" + mime + ";base64," + base64.b64encode((root / name).read_bytes()).decode())
source = source.replace("VERSION", json.loads((root / "package.json").read_bytes())["version"])
(out / "Inkwell-快速上手.html").write_text(source, encoding="utf-8")
with sync_playwright() as p:
    browser = p.chromium.launch(headless=True, channel="chrome")
    try:
        page = browser.new_page()
        page.set_content(source)
        page.emulate_media(media="print")
        page.evaluate("document.fonts.ready")
        sections = page.locator(".page").evaluate_all("nodes => nodes.map(n => [n.scrollHeight, n.clientHeight, n.scrollWidth, n.clientWidth])")
        assert len(sections) == 2
        for index, (height, limit, width, available) in enumerate(sections, 1):
            assert height <= limit+1 and width <= available+1, f"Guide page {index} overflows: {width}x{height} vs {available}x{limit}"
        page.pdf(path=out / "Inkwell-快速上手.pdf", print_background=True, prefer_css_page_size=True, tagged=True)
    finally:
        browser.close()

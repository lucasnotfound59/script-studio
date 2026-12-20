"""Deterministic concurrency timing against the optional local API route, no Codex turns."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread, Event
import json
from playwright.sync_api import expect
from browser_support import browser_test, button, chapter, select, write, line, FIRST, THIRD

go = Event()
inflight = Event()
replacement = "天刚亮，" + "码头上的每一块石头都湿透了。" * 32
sample = FIRST + "\n\n" + "\n\n".join(f"第{i}段，" + "细雨落在远去的船帆上。" * 4 for i in range(300)) + "\n\n" + THIRD


class LocalDelay(BaseHTTPRequestHandler):
    def do_POST(self):
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        req = json.loads(data["messages"][-1]["content"])
        assert req["text"] == sample
        assert req["selection"] == FIRST
        inflight.set()
        assert go.wait(20)
        answer = {"version": req["version"], "reply": "测试长文插入。", "edits": [
            {"line": 1, "original": FIRST, "replacement": replacement}
        ]}
        body = {"choices": [{"message": {"content": json.dumps(answer, ensure_ascii=False)}}]}
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps(body).encode())


with ThreadingHTTPServer(("127.0.0.1", 0), LocalDelay) as server:
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        with browser_test("long") as page:
            path = chapter(page)
            write(page, path, sample)
            button(page, "设置").click()
            button(page, "自定义 API").click()
            page.get_by_label("服务地址").fill("http://127.0.0.1:" + str(server.server_address[1]) + "/v1")
            page.get_by_label("模型名称").fill("delayed-loopback")
            page.get_by_role("checkbox").check()
            button(page, "使用自定义 API").click()
            page.get_by_label("协作方式").select_option("direct")
            page.locator(".cm-scroller").evaluate("e => e.scrollTop = 0")
            select(page, FIRST)
            page.get_by_label("给 AI 的请求").fill("改写第一段")
            button(page, "发送").click()
            assert inflight.wait(10)
            page.locator(".cm-scroller").evaluate("e => e.scrollTop = e.scrollHeight")
            target = line(page, THIRD)
            target.click()
            page.keyboard.press("Meta+ArrowRight")
            cdp = page.context.new_cdp_session(page)
            cdp.send("Input.imeSetComposition", {"text": "chuan", "selectionStart": 5, "selectionEnd": 5})
            y = target.bounding_box()["y"]
            page.evaluate("""() => {
                const scroller=document.querySelector(".cm-scroller")
                window.positions = []
                function measure() {
                  const last=Array.from(scroller.querySelectorAll(".cm-line")).find(e=>e.textContent.includes("她在窗边"))
                  const row=[scroller.scrollTop,scroller.scrollHeight,last?.getBoundingClientRect().y,
                    last?.textContent, document.querySelector('.save').textContent,document.querySelector('.review')?.dataset.review]
                  if (JSON.stringify(row)!==JSON.stringify(window.positions.at(-1))) window.positions.push(row)
                  requestAnimationFrame(measure)
                }
                measure()
            }""")
            go.set()
            expect(page.locator(".reply")).to_have_text("测试长文插入。")
            cdp.send("Input.insertText", {"text": "船来了。"})
            expect(button(page, "停止生成")).to_have_count(0, timeout=8000)
            expect(page.locator(".save")).to_have_text("已保存")
            after = target.bounding_box()["y"]
            assert path.read_text() == sample.replace(FIRST, replacement) + "船来了。"
            if abs(after - y) >= 4:
                print("Scroll timeline", page.evaluate("positions"))
            assert abs(after - y) < 4, (y, after)
            page.keyboard.insert_text("她向前走去。")
            expect(page.locator(".save")).to_have_text("已保存")
            assert path.read_text().endswith("船来了。她向前走去。")
            print("PASS", len(sample), "character draft, delayed edit during IME, caret preserved, scroll delta", after-y)
    finally:
        go.set()
        server.shutdown()
        thread.join()

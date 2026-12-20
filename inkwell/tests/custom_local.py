"""Loopback protocol fixture only. This test never contacts a commercial provider or Codex."""
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from secrets import token_hex
from threading import Thread

from playwright.sync_api import expect
from browser_support import browser_test, button, chapter, select, FIRST, STORY, RESULTS

fixture_value = token_hex(16)
seen = []


class LocalFixture(BaseHTTPRequestHandler):
    def do_POST(self):
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        seen.append((self.path, self.headers.get("Authorization") == "Bearer " + fixture_value, data))
        req = json.loads(data["messages"][-1]["content"])
        value = {"reply": "测试建议", "version": req["version"], "edits": [
            {"line": 1, "original": FIRST, "replacement": "码头落满了雨。"}
        ]}
        if len(seen) == 2:
            value["version"] = "wrong-version"
        if len(seen) == 3:
            self.send_response(429)
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        payload = json.dumps(value, ensure_ascii=False)
        for i in range(0, len(payload), 6):
            data = {"choices": [{"delta": {"content": payload[i:i+6]}}]}
            self.wfile.write(("data: " + json.dumps(data, ensure_ascii=False) + "\r\n\r\n").encode())
        self.wfile.write(b"data: [DONE]\n\n")


with ThreadingHTTPServer(("127.0.0.1", 0), LocalFixture) as fixture:
    host = "http://127.0.0.1:" + str(fixture.server_address[1])
    thread = Thread(target=fixture.serve_forever, daemon=True)
    thread.start()
    try:
        with browser_test("custom") as page:
            path = chapter(page)
            button(page, "设置").click()
            button(page, "自定义 API").click()
            page.get_by_label("服务地址").fill(host + "/v1")
            page.get_by_label("模型名称").fill("local-fixture")
            page.get_by_label("API Key").fill(fixture_value)
            expect(button(page, "使用自定义 API")).to_be_disabled()
            page.get_by_role("checkbox").check()
            button(page, "使用自定义 API").click()
            expect(page.locator(".connection.custom")).to_be_visible()
            assert not seen
            select(page, FIRST)
            button(page, "润色文段").click()
            assert not seen, "quick action must not send"
            button(page, "发送").click()
            expect(page.locator(".proposal")).to_have_text("码头落满了雨。")
            assert path.read_text() == STORY
            assert seen[0][0:2] == ("/v1/chat/completions", True)
            assert seen[0][2]["model"] == "local-fixture"
            assert json.loads(seen[0][2]["messages"][-1]["content"])["selection"] == FIRST
            button(page, "拒绝").click()
            page.get_by_label("协作方式").select_option("direct")
            for i in range(2):
                page.get_by_label("给 AI 的请求").fill("再试一下。")
                button(page, "发送").click()
                if i == 0:
                    expect(page.locator(".review.invalid")).to_contain_text("版本号不一致")
                else:
                    expect(page.locator("article .error")).to_contain_text("429")
            assert len(seen[1][2]["messages"]) == 4
            assert path.read_text() == STORY
            assert len(seen) == 3
            assert fixture_value not in page.evaluate("JSON.stringify([localStorage,sessionStorage])")
            page.screenshot(path=RESULTS / "custom.png")
            page.reload()
            page.wait_for_load_state("networkidle")
            expect(page.locator(".provider")).to_contain_text("Codex")
            expect(page.locator(".entries article")).to_have_count(0)
            button(page, "设置").click()
            button(page, "自定义 API").click()
            expect(page.get_by_label("API Key")).to_have_value("")
            print("PASS local custom protocol fixture, explicit consent, SSE, context isolation, stale version, error and no automatic fallback", flush=True)
    finally:
        fixture.shutdown()
        thread.join()

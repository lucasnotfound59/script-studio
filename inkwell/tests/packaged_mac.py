"""Exercise only packaged resources, without an installed developer runtime on PATH."""
import argparse
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import subprocess
import threading
import http.client
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch

from workflow_suite import StudioTest

parser = argparse.ArgumentParser()
parser.add_argument("app", type=Path)
options = parser.parse_args()
app = options.app.resolve(strict=True)
contents = app / "Contents"
helpers = contents / "Helpers"
resources = contents / "Resources/Support"
studio = helpers / "InkwellStudio"
bridge = resources / "inkwell/server/workflow/bridge.py"
service = resources / "inkwell/server/main.mjs"


def check_bundle():
    subprocess.run(["codesign", "--verify", "--deep", "--strict", app], check=True)
    binaries = [p for folder in ("MacOS", "Helpers", "Frameworks") for p in (contents / folder).rglob("*") if p.is_file()]
    assert {contents / "MacOS/Inkwell", helpers / "InkwellNode", helpers / "InkwellStudio",
            helpers / "InkwellPDF", helpers / "InkwellEmbed", contents / "Frameworks/libInkPython.dylib"}.issubset(binaries)
    for path in binaries:
        architectures = subprocess.check_output(["lipo", "-archs", path], text=True).split()
        assert architectures == ["arm64"], (path.name, architectures)
        links = subprocess.check_output(["otool", "-L", path], text=True)
        for line in links.splitlines():
            if line.startswith("\t"):
                assert line.strip().startswith(("/System/Library/", "/usr/lib/", "@executable_path/", "@rpath/", "@loader_path/")), path.name
    forbidden = {"node_modules", ".runtime", ".env", ".venv", ".git", ".DS_Store", "tests", "test-results", "__pycache__"}
    assert not [file for file in app.rglob("*") if file.name in forbidden or file.is_symlink()]
    assert not [file for file in app.rglob("*") if file.suffix in {".pem", ".log", ".pyc", ".key", ".p12", ".gguf", ".sqlite", ".part"}]
    assert (resources / "inkwell/server/memory-worker.mjs").is_file()
    assert "llama.cpp" in (contents / "Resources/Notices.txt").read_text()
    for file in resources.rglob("*"):
        if file.is_file():
            assert bytes(str(Path.home()), 'utf8') not in file.read_bytes(), file.name
    print(f"PASS arm64 only ({len(binaries)} executables and libraries), local signature and portable resources", flush=True)


def exchange(child, port, headers, route, data=None, folder=None, status=200, media="application/json"):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=45)
    try:
        body = None if data is None else data if isinstance(data, bytes) else json.dumps(data).encode()
        conn.request("GET" if data is None else "POST", route, body=body, headers={**headers, "Content-Type": media})
        if folder:
            message = json.loads(child.stdout.readline())
            assert message["event"] == "folder"
            child.stdin.write((json.dumps({"id": message["id"], "path": str(folder)}) + "\n").encode())
            child.stdin.flush()
        result = conn.getresponse()
        payload = result.read()
        assert result.status == status, (route, result.status, payload[:180])
        if "application/json" in result.getheader("content-type", ""):
            return json.loads(payload)
        return payload
    finally:
        conn.close()


class LocalReply(BaseHTTPRequestHandler):
    def do_POST(self):
        assert self.path == "/v1/chat/completions"
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        assert request["model"] in ("offline-model", "sse-model")
        answer = {"version": "qa", "reply": "本机协议回读", "edits": []}
        if request["model"] == "sse-model":
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()
            for part in json.dumps(answer, ensure_ascii=False):
                delta = json.dumps({"choices": [{"delta": {"content": part}}]}, ensure_ascii=False)
                self.wfile.write(("data: " + delta + "\n\n").encode("utf8"))
            self.wfile.write(b"data: [DONE]\n\n")
            return
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps({"choices": [{"message": {"content": json.dumps(answer)}}]}).encode())


def test_transport(child, port, headers, ref, text):
    # Exercise the release runtime's HTTP client against a local fixture only.
    with ThreadingHTTPServer(("127.0.0.1", 0), LocalReply) as listener:
        worker = threading.Thread(target=listener.serve_forever, daemon=True)
        worker.start()
        try:
            url = "http://127.0.0.1:" + str(listener.server_address[1]) + "/v1"
            body = {**ref, "text": text, "prompt": "连通检查", "refs": [], "selection": {"from": 0, "to": 0},
                    "version": "qa", "conversation": "offline", "policy": "advice", "provider": "custom",
                    "custom": {"base": url, "model": "offline-model", "key": ""}}
            data = exchange(child, port, headers, "/api/chat", body)
            events = [json.loads(line) for line in data.splitlines()]
            assert events[-1]["type"] == "result", events[-1]
            assert events[-1]["answer"]["reply"] == "本机协议回读"
            body["custom"]["model"] = "sse-model"
            raw = exchange(child, port, headers, "/api/chat", body)
            updates = [json.loads(line) for line in raw.splitlines()]
            assert updates[-1]["type"] == "result", updates[-1]
            assert updates[-1]["answer"]["reply"] == "本机协议回读"
            assert updates[-1]["deltas"] > 1 and len([v for v in updates if v["type"] == "preview"]) > 1
            print("PASS embedded HTTP client and both JSON and SSE from a local fixture", flush=True)
        finally:
            listener.shutdown()
            worker.join()


def runtime_test(env, tmp):
    with subprocess.Popen([helpers / "InkwellNode", "--jitless", service, "--desktop", "0"], env=env,
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, cwd=tmp) as child:
        timeout = threading.Timer(100, lambda: child.terminate() if child.poll() is None else None)
        timeout.start()
        try:
            first = json.loads(child.stdout.readline())
            assert first["event"] == "ready", first.get("code", "no ready event")
            port = first["port"]
            origin = "http://127.0.0.1:" + str(port)
            headers = {"Origin": origin, "X-Inkwell": "local", "Cookie": "InkwellWindow=" + first["secret"]}
            get = lambda *args, **kwargs: exchange(child, port, *args, **kwargs)
            get({}, "/", status=403)
            get({"Origin": origin, "X-Inkwell": "local"}, "/api/initial", {}, status=403)
            get({**headers, "Origin": "https://example.org"}, "/api/initial", {}, status=403)
            get(headers, "/api/quit", {}, status=403)
            assert b"inkwell.svg" in get(headers, "/")
            assert b"<svg" in get(headers, "/harbor.svg")
            assert get(headers, "/_health")["version"] == json.loads(Path("package.json").read_bytes())["version"]
            assert get(headers, "/api/initial", {})["sample"]
            print("PASS authenticated window, rejected anonymous/cross-origin/remote shutdown, sample starts", flush=True)
            novel = get(headers, "/api/new-novel", {"name": "随笔", "idea": "一场春雨。"}, folder=tmp)
            assert "正文/第一章.md" in novel["files"]
            ref = {"project": novel["id"], "mode": "novel", "path": "正文/第一章.md"}
            gate = get(headers, "/api/gate", ref)
            assert not gate["open"]
            assert get(headers, "/api/ack", {**ref, "signature": gate["identity"]})["open"]
            prior = get(headers, "/api/read", ref)
            update = {**ref, "hash": prior["hash"], "text": "风起时，细雨已经落下。"}
            get(headers, "/api/save", update)
            assert (tmp / "随笔/正文/第一章.md").read_text() == update["text"]
            get(headers, "/api/new-novel", {"name": "随笔", "idea": "不能覆盖"}, folder=tmp, status=409)
            assert (tmp / "随笔/正文/第一章.md").read_text() == update["text"]
            test_transport(child, port, headers, ref, update["text"])
            book = get(headers, "/api/new-studio", {"name": "戏剧", "episodes": 2, "minutes": 45, "strict": True}, folder=tmp)
            assert book["studio"]
            state = get(headers, "/api/workflow", {"project": book["id"], "action": "inspect"})
            assert any(row["id"] == "2-2审" for row in state["tasks"])
            claimed = get(headers, "/api/workflow", {"project": book["id"], "action": "claim", "task": "1-1", "version": state["version"]})
            assert claimed["active"]["step"] == "立项"
            print("PASS create novel, read gate, duplicate refusal and installed script workflows", flush=True)
            # A minimal single-page text PDF made entirely from the test string.
            stream = b"BT /F1 18 Tf 30 720 Td (Inkwell Offline PDF) Tj ET"
            objects = [b"<< /Type /Catalog /Pages 2 0 R >>", b"<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
                       b"<< /Type /Page /Parent 2 0 R /Contents 4 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> >>",
                       b"<< /Length %d >>\nstream\n%s\nendstream" % (len(stream), stream),
                       b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
            pdf = b"%PDF-1.4\n"
            indices = []
            for i, obj in enumerate(objects, 1):
                indices.append(len(pdf))
                pdf += b"%d 0 obj\n%s\nendobj\n" % (i, obj)
            offset = len(pdf)
            pdf += b"xref\n0 6\n0000000000 65535 f \n" + b"".join(b"%010d 00000 n \n" % pos for pos in indices)
            pdf += b"trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % offset
            assert "Inkwell Offline PDF" in get(headers, "/api/extract/pdf", pdf, media="application/octet-stream")["text"]
            print("PASS bundled PDFKit text extraction", flush=True)
        finally:
            child.stdin.close()
            timeout.cancel()
            child.wait(timeout=12)
        assert child.returncode == 0
        print("PASS clean termination on pipe close", flush=True)


def embedded_workflows(env):
    def invoke(root, data):
        response = subprocess.run([studio, "-I", "-B", bridge, root], env=env, input=json.dumps(data), capture_output=True, text=True, timeout=30)
        assert response.returncode == 0, response.stderr[:500]
        answer = json.loads(response.stdout)
        if "error" in answer:
            from studio_core.mdtools import StudioError
            raise StudioError(answer["error"])
        return answer["result"]
    cases = ["test_full_workflow", "test_strict", "test_boundary_and_stale", "test_compact_source_is_specific_and_bound",
             "test_recheck_and_rework", "test_prompt_variants_and_script_gate", "test_stale_final_preview_and_reserved_decisions"]
    with patch("workflow_suite.handle", invoke):
        result = unittest.TextTestRunner(verbosity=1).run(unittest.TestSuite(StudioTest(case) for case in cases))
        assert result.wasSuccessful()
    print("PASS original script rules via the embedded Python interpreter", flush=True)


check_bundle()
with TemporaryDirectory(prefix="inkwell-native-") as scratch:
    root = Path(scratch).resolve()
    # No user configuration, subscription, external Python or Node executable on PATH.
    isolated = dict(HOME=str(root), TMPDIR=str(root), LANG="en_US.UTF-8", PATH="/usr/bin:/bin",
                    INKWELL_HOME=str(root / "离线工作台"))
    runtime_test(isolated, root)
    embedded_workflows(isolated)

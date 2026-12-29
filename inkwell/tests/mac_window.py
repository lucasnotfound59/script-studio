"""Start the dedicated QA bundle twice with no external tools or model access."""
import json
import os
from pathlib import Path
import plistlib
import subprocess
import sys
import tempfile
from xml.etree import ElementTree
from zipfile import ZipFile

app = Path(sys.argv[1]).resolve(strict=True)
info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
assert info["CFBundleIdentifier"] == "app.inkwell.writing.qa"
with tempfile.TemporaryDirectory(prefix="inkwell-ui-") as temp:
    directory = Path(temp).resolve()
    output = directory / "window-check.json"
    first = None
    for stage in ("first", "again"):
        process = subprocess.Popen([app / "Contents/MacOS/Inkwell"],
            env={**os.environ, "INKWELL_QA_HOME": str(directory), "INKWELL_QA_OFFLINE": "1", "INKWELL_QA_STAGE": stage},
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        try:
            stdout, stderr = process.communicate(timeout=55)
        except subprocess.TimeoutExpired:
            print("Timeout in stage", stage, "report:", output.read_text() if output.exists() else "pending",
                  "sample initialized:", (directory / "雾港来信").is_dir(), flush=True)
            process.terminate()
            stdout, stderr = process.communicate(timeout=12)
            print("Window startup timed out", stderr[-1000:], flush=True)
            raise
        if not output.exists():
            raise AssertionError(f"Window exited {process.returncode} without reporting: {stderr[-1000:]}")
        report = json.loads(output.read_bytes())
        print(stage, report, flush=True)
        if process.returncode != 0 or "failure" in report:
            raise AssertionError(stderr[-1200:])
        if stage == "first":
            first = report["origin"]
            assert report["saved"] and report["memory"] and report["longform"] and report["authorScene"]
            with ZipFile(directory / "qa-export.docx") as archive:
                assert archive.testzip() is None
                text = "".join(ElementTree.fromstring(archive.read("word/document.xml")).itertext())
                assert "纸页和潮声。" in text and "这个批注不进正文" not in text
            output.rename(directory / "first.json")
        else:
            assert first == report["origin"] and report["restored"] and report["sceneRestored"]
    assert "纸页和潮声。" in (directory / "雾港来信/正文/第一章 退潮以前.md").read_text()
    assert "挂钟快了" not in (directory / "雾港来信/正文/第一章 退潮以前.md").read_text()
    print("PASS WKWebView launch, editing, DOCX, plan, prose, approval and exact restore without manuscript writes", flush=True)

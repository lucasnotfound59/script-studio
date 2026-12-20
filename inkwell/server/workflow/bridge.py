"""JSON boundary for the trusted script-studio installation in this repository."""
import json
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[2] / "template" / "_工具" / "脚本"))
sys.path.insert(0, str(HERE))

from studio_core.fsops import project_lock
from studio_core.mdtools import StudioError
from common import Work, require
from engine import dispatch


def handle(root, data):
    book = Work(root)
    require(book.path("00_先读我.md").is_file() and book.path("进度.md").is_file(), "请选中剧本工作台根目录")
    if data["action"] in ("inspect", "context", "canWrite", "scan", "show", "prompts", "historySources"):
        return dispatch(book, data)
    with project_lock(book.root, "inkwell"):
        before = book._read("进度.md")
        result = dispatch(book, data)
        after = book._read("进度.md")
        if before != after:
            book.deltas.append({"path": "进度.md", "before": before, "after": after})
        result["deltas"] = book.deltas
        return result


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    try:
        result = handle(sys.argv[1], json.loads(sys.stdin.buffer.read()))
        print(json.dumps({"result": result}, ensure_ascii=False))
    except StudioError as error:
        print(json.dumps({"error": str(error)}, ensure_ascii=False))
    except (ValueError, OSError, UnicodeError) as error:
        print(json.dumps({"error": "文件内容、权限或格式异常，请检查当前项目。", "kind": type(error).__name__}, ensure_ascii=False))

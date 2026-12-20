"""End-to-end checks against a fresh, disposable copy of the repository's template."""
from pathlib import Path
from tempfile import TemporaryDirectory
import json
import re
import shutil
import subprocess
import sys
import unittest

APP = Path(__file__).resolve().parents[1]
REPO = APP.parent
sys.path.insert(0, str(APP / "server" / "workflow"))
from bridge import handle
from common import Work, CHECKS, files, versioned
from studio_core.mdtools import StudioError
from studio_core.receipt import check_receipt
from studio_core.pack import history_info


class StudioTest(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory(prefix="inkwell-flow-")
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve() / "新剧本"
        shutil.copytree(REPO / "template", self.root, ignore=shutil.ignore_patterns("__pycache__", ".DS_Store"))
        self.pr = Work(self.root)
        self.status = handle(self.root, {"action": "inspect"})

    def run_action(self, action, task=None, **extras):
        args = {"action": action, "version": self.status["version"],
                "task": task or (self.status["active"] or {}).get("id", ""), **extras}
        result = handle(self.root, args)
        if "tasks" in result:
            self.status = result
        return result

    def confirm(self, **extras):
        return self.run_action("confirm", ticket=self.status["preview"]["ticket"], **extras)

    def put(self, path, contents):
        target = self.root / path
        target.parent.mkdir(exist_ok=True, parents=True)
        old = self.pr.optional(path)
        if old and re.match(r"^【校验:(.+)-r\d+】", old) and not contents.startswith("【校验:"):
            marker = re.match(r"^【校验:(.+)-r\d+】", old)
            contents = versioned(old, marker[1], contents)
        target.write_text(contents, encoding="utf-8")

    def start(self, strict=False, count=2):
        self.run_action("claim", "1-1")
        self.put("设定/项目配置.md", f"# 项目配置\n- 剧名：新剧本\n- 剧种：长集连续剧\n- 集数：{count}\n- 单集时长：45分钟\n"
                 f"- 严格模式：{'开' if strict else '关'}\n- 分段模式：关\n- 阅读本自动生成间隔：5\n- 导入批次大小：2\n")
        self.put("设定/世界观与主线.md", "# 世界观与主线\n## 世界观\n港口小城\n## 硬规则\n- 夜晚停航。\n## 主线\n送信。\n")
        self.put("文风/规范.md", "# 文风规范\n## 硬规则\n- 对白占比下限：70%\n- 单段动作最多行数：2\n- 每场必须有场景头：是\n## 软规则\n- 口语化\n## 范例片段\n无\n")
        self.run_action("prepare")
        self.confirm()
        self.run_action("claim", "1-2")
        self.put("人物/甲.md", "【校验:R-JIA-r1】\n# 甲\n## 固定设定\n- 身份：信使\n## 台词样例\n- 甲：船来了。\n- 甲：信呢？\n- 甲：要下雨了。\n## 状态日志\n")
        self.run_action("prepare")
        self.confirm()
        self.run_action("claim", "1-3")
        for rel, lines in [
            ("分集大纲/总览.md", "".join(f"| {i} | 船 | 甲 | F01 | 码头 |\n" for i in range(1, count+1))),
            ("伏笔.md", "| F01 | 信 | 1 | 2 | 待埋 | — | — |\n"),
            ("设定/秘密.md", "| S01 | 旧信 | 甲 | 甲(2) | 3 | — | — |\n")
        ]:
            self.put(rel, self.pr._read(rel).partition("\n")[2].rstrip() + "\n" + lines)
        for n in range(1, count+1):
            self.put(files(n)["outline"], f"【校验:EP{n:03d}-r1】\n# 第{n:03d}集 船\n## 梗概\n等船。\n## 场景\n- {n}-1 日 外 码头：送信\n## 结尾钩子\n雨来了。\n")
        self.run_action("prepare")
        self.confirm()
        self.assertEqual(self.status["next"], "2-1")

    def scenes(self, n=1):
        self.run_action("claim", f"2-{n}")
        self.run_action("pack")
        path = files(n)["scenes"]
        self.put(path, self.pr._read(path).partition("\n")[2] + f"| {n}-1 | 日 外 码头 | 甲 | 等人 | 约50字 |\n")
        self.run_action("prepare")

    def write_episode(self, n=1, strict=False):
        self.confirm()
        self.assertEqual(self.status["preview"]["kind"], "核读写作")
        self.confirm(constraints=["夜晚停航", "甲是信使", "在码头等人"])
        ep = files(n)
        raw = self.pr._read(ep["text"])
        contents = f"{n}-1 日 外 码头\n人物：甲\n△起雾。\n甲：船来了，信得赶紧交到收信人手上，再晚就来不及了。\n"
        self.put(ep["text"], raw.partition("\n")[2] + contents)
        self.assertTrue(check_receipt(self.pr, n).ok)
        self.run_action("prepare")
        self.confirm()
        if strict:
            self.assertEqual(self.status["next"], f"2-{n}审")
            self.run_action("claim", f"2-{n}审")
        review = self.pr._read(ep["review"])
        for label in CHECKS:
            review = review.replace(f"- {label}：", f"- {label}：通过")
        self.put(ep["review"], review)
        self.run_action("prepare")
        self.confirm()
        self.assertTrue(check_receipt(self.pr, n, archived=True).ok)
        self.assertNotIn("回执", self.pr._read(ep["text"]))
        self.assertTrue(self.pr._read(ep["review"]).endswith("【回执结束】\n"))
        self.assertEqual(self.status["active"]["step"], "更新前情")

    def recap(self, n=1):
        ep = files(n)
        self.put(ep["recap"], f"# 第{n:03d}集摘要\n## 剧情摘要\n船到了。\n## 状态变化\n- 甲：第{n}天等船\n## 伏笔变动\n"
                 + ("- 埋下 F01：信\n" if n == 1 else "- 回收 F01\n") + "## 秘密变动\n- S01：甲得知\n")
        self.run_action("prepare")
        self.assertFalse(self.pr.path(ep["summary"]).exists())
        self.confirm()
        self.assertEqual(self.status["preview"]["kind"], "任务验收")
        self.assertIn(history_info(self.pr, n), self.pr._read("前情/全剧前情.md"))
        self.confirm()
        self.assertIn(f"- 第{n}集：第{n}天等船", self.pr._read("人物/甲.md"))
        self.assertTrue(check_receipt(self.pr, n, archived=True).ok)

    def test_full_workflow(self):
        self.start()
        for n in (1, 2):
            self.scenes(n)
            self.write_episode(n)
            self.recap(n)
        self.assertIn("已回收 | 1 | 2", self.pr._read("伏笔.md"))
        self.assertIn("甲(2) | 3 | 甲(1)", self.pr._read("设定/秘密.md"))
        self.assertEqual(self.status["next"], "3-1")
        for task, label in [("3-1", "主线检查"), ("3-2", "伏笔检查"), ("3-3", "人物检查")]:
            self.run_action("claim", task)
            self.put(f"审稿/终审_{label}.md", f"# {label}\n## 发现与依据\n无遗留问题。\n## 编剧决定\n通过。\n")
            self.run_action("prepare")
            self.confirm()
        self.assertTrue(all(t["status"] == "已完成" for t in self.status["tasks"]))

    def test_strict(self):
        self.start(strict=True)
        self.scenes()
        self.write_episode(strict=True)
        self.recap()
        self.assertEqual(self.status["next"], "2-2")

    def test_boundary_and_stale(self):
        with self.assertRaisesRegex(StudioError, "前置未完成"):
            self.run_action("claim", "1-3")
        self.start()
        self.scenes()
        with self.assertRaises(StudioError):
            self.run_action("canWrite", path="正文/第001集.md")
        path = files(1)["scenes"]
        self.put(path, self.pr._read(path).replace("约50", "约100"))
        with self.assertRaisesRegex(StudioError, "展示后"):
            self.confirm()
        self.assertFalse(self.pr.path("审稿/分场确认/第001集.md").exists())
        self.run_action("cancel")
        self.run_action("prepare")
        self.confirm()
        with self.assertRaisesRegex(StudioError, "三条"):
            self.confirm(constraints=["只填一条"])
        self.confirm(constraints=["甲", "乙", "丙"])
        ctx = self.run_action("context", path="正文/第001集.md")
        self.assertEqual([d["path"] for d in ctx["documents"]], ["写作包/第001集.md", "分集大纲/第001集_分场.md"])
        with self.assertRaisesRegex(StudioError, "不属于"):
            self.run_action("context", path="分集大纲/第002集.md")
        self.put("人物/甲.md", self.pr._read("人物/甲.md").replace("信使", "水手"))
        with self.assertRaisesRegex(StudioError, "不符"):
            self.run_action("context", path="正文/第001集.md")

    def test_recover_partial_recap_and_no_double_apply(self):
        from unittest.mock import patch
        self.start()
        self.scenes()
        self.write_episode()
        self.put(files(1)["recap"], "# 第001集摘要\n## 剧情摘要\n信已送出。\n## 状态变化\n- 甲：送信\n## 伏笔变动\n无\n## 秘密变动\n无\n")
        self.run_action("prepare")
        original = Work.write

        def fail_at_history(this, rel, updated, previous):
            if rel == "前情/全剧前情.md":
                raise StudioError("中断测试")
            original(this, rel, updated, previous)

        with patch.object(Work, "write", fail_at_history), self.assertRaisesRegex(StudioError, "中断测试"):
            self.confirm()
        self.assertTrue(self.pr.path(files(1)["summary"]).exists())
        saved = self.pr._read(files(1)["summary"])
        self.run_action("inspect")
        self.assertTrue(self.status["active"]["resume"])
        self.run_action("resume")
        self.assertEqual(saved, self.pr._read(files(1)["summary"]))
        self.assertEqual(self.pr._read("人物/甲.md").count("- 第1集：送信"), 1)
        self.confirm()
        self.assertEqual(self.status["next"], "2-2")

    def test_compact_source_is_specific_and_bound(self):
        self.start()
        self.scenes()
        self.write_episode()
        self.recap()
        self.run_action("claim", "2-2")
        source = self.run_action("historySources")
        self.assertEqual([d["path"] for d in source["docs"]], ["前情/第001集_摘要.md"])
        self.put(files(1)["summary"], self.pr._read(files(1)["summary"]).replace("船到了", "靠岸了"))
        with self.assertRaisesRegex(StudioError, "已经变化"):
            self.run_action("rebuild", text="前情", ticket=source["ticket"])
        self.assertFalse(self.pr.path("前情/截至第001集.md").exists())
        source = self.run_action("historySources")
        self.run_action("rebuild", text="靠岸了。", ticket=source["ticket"])
        self.assertIn(history_info(self.pr, 1), self.pr._read("前情/截至第001集.md"))
        self.run_action("pack")
        self.assertIn("靠岸了。", self.pr._read(files(2)["pack"]))

    def test_prompt_variants_and_script_gate(self):
        self.run_action("claim", "1-1")
        key = "_工具_我的/提示词/阶段1_立项与设定.md"
        self.put(key, "在官方版基础上追加：\n只讨论时长。")
        ctx = self.run_action("context", path="设定/项目配置.md")
        self.assertIn("只讨论时长", ctx["prompt"])
        self.assertIn("P-SETUP", ctx["prompt"])
        self.put(key, "不合规替代版")
        with self.assertRaisesRegex(StudioError, "校验码"):
            self.run_action("context", path="设定/项目配置.md")
        with self.assertRaisesRegex(StudioError, "不属于"):
            self.run_action("canWrite", path=files(1)["text"])

    def test_stale_final_preview_and_reserved_decisions(self):
        self.start()
        self.scenes()
        self.write_episode()
        original = self.pr._read(files(1)["text"])
        self.put(files(1)["recap"], "# 第001集摘要\n## 剧情摘要\n风起。\n## 状态变化\n无\n## 伏笔变动\n无\n## 秘密变动\n无\n")
        self.run_action("prepare")
        self.put(files(1)["text"], original.replace("雾", "风"))
        with self.assertRaises(StudioError):
            self.confirm()
        self.assertFalse(self.pr.path(files(1)["summary"]).exists())
        self.assertIn("待编剧确认", self.pr._read("进度.md"))

    def test_recheck_and_rework(self):
        self.start()
        self.scenes()
        self.write_episode()
        self.recap()
        self.run_action("recheck", episode=1, reason="检查状态")
        self.run_action("claim", "2-1")
        self.assertEqual(self.status["active"]["step"], "复查")
        source = self.run_action("context", path=files(1)["recap"])
        self.assertTrue(all(not x["path"].startswith("正文/") for x in source["documents"]))
        self.run_action("prepare")
        self.confirm()
        self.confirm()
        self.run_action("rework", episode=1, reason="加一句话")
        self.run_action("claim", "改-1")
        self.run_action("pack")
        self.run_action("prepare")
        self.confirm()
        self.confirm(constraints=["甲是信使", "日间送信", "场景在码头"])
        self.assertEqual(self.status["active"]["step"], "写作")
        self.assertTrue(check_receipt(self.pr, 1).ok)

    def test_json_bridge(self):
        result = subprocess.run([sys.executable, "-I", "-B", str(APP / "server/workflow/bridge.py"), str(self.root)],
                                input='{"action":"inspect"}', capture_output=True, check=True, text=True)
        self.assertEqual(json.loads(result.stdout)["result"]["next"], "1-1")


if __name__ == "__main__":
    unittest.main()

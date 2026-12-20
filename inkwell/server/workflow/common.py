"""Shared project primitives. This module is imported only from the bundled bridge."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import re
from typing import Optional

from studio_core.fsops import atomic_write
from studio_core.mdtools import StudioError, normalized_text, parse_checksum, read_raw_text
from studio_core.project import Project

TEMPLATE = Path(__file__).resolve().parents[3] / "template"
CODES = re.compile(r"^【校验:([A-Z0-9-]+)-r(\d+)】[ \t]*(?:\n|$)")
CHECKS = ["文风硬规则", "人物口吻与禁忌", "出场名单", "人物状态", "秘密禁区", "细纲和结尾钩子", "关联伏笔", "世界观硬规则", "上一集衔接"]
STEPS = {
    "立项": "阶段1_立项与设定", "人物": "阶段1_人物小传", "大纲": "阶段1_分集大纲",
    "拼包": "阶段2_拼资料包", "分场": "阶段2_分场", "写作": "阶段2_写作",
    "审稿": "阶段2_审稿", "更新前情": "阶段2_更新前情", "主线检查": "阶段3_主线检查",
    "伏笔检查": "阶段3_伏笔检查", "人物检查": "阶段3_人物检查",
    "复查": "通用_复查", "回改": "通用_回改",
}
PHASES = {"1-1": "立项", "1-2": "人物", "1-3": "大纲", "3-1": "主线检查", "3-2": "伏笔检查", "3-3": "人物检查"}


def require(condition, reason):
    if not condition:
        raise StudioError(reason)


def digest(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def fingerprint(value):
    return digest(json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")))


def versioned(old: Optional[str], code: str, body: str):
    version = 1
    if old is not None:
        marker = CODES.match(old)
        require(marker and marker[1] == code, f"预期修订号 {code}，请检查首行")
        if old[marker.end():] == body:
            return old
        version = int(marker[2]) + 1
    return f"【校验:{code}-r{version}】\n{body}"


def field(note, name):
    prefix = name + "："
    return next((part.strip()[len(prefix):] for part in note.split("；") if part.strip().startswith(prefix)), "")


def amended(note, **values):
    other = [s.strip() for s in note.split("；") if s.strip() and s.strip().partition("：")[0] not in values]
    return "；".join(other + [f"{k}：{v}" for k, v in values.items() if v])


def episode(task_id):
    match = re.fullmatch(r"(?:2-|改-)([1-9]\d*)(?:审|-\d+)?", task_id)
    return int(match[1]) if match else 0


def step_of(task):
    checkpoint = field(task.note, "检查点")
    if checkpoint:
        return checkpoint
    if task.status == "需复查":
        return "复查"
    if task.id in PHASES:
        return PHASES[task.id]
    if task.id.endswith("审"):
        return "审稿"
    if task.id.startswith("改-"):
        return "回改"
    return "拼包"


def files(n):
    ep = f"第{n:03d}集"
    return {
        "text": f"正文/{ep}.md", "scenes": f"分集大纲/{ep}_分场.md",
        "outline": f"分集大纲/{ep}.md", "review": f"审稿/{ep}.md",
        "pack": f"写作包/{ep}.md", "recap": f"审稿/{ep}_前情草案.md",
        "summary": f"前情/{ep}_摘要.md",
    }


class Work(Project):
    """Only relative, ordinary project files. Never load code from the selected folder."""

    def __init__(self, root):
        super().__init__(Path(root))
        require(self.root == self.root.resolve(strict=True), "项目路径发生变化，请重新选择")
        self.changed = []
        self.deltas = []
        self.projection = {}

    def path(self, rel):
        require(isinstance(rel, str) and "\\" not in rel and not Path(rel).is_absolute()
                and not any(part in {"", ".", ".."} for part in rel.split("/")), "只允许项目内相对路径")
        path = super().path(rel)
        require(path.resolve() == path, f"项目中存在链接，不能访问「{rel}」")
        return path

    def _read(self, rel):
        if rel in self.projection:
            return self.projection[rel]
        path = self.path(rel)
        if path.is_file():
            require(path.stat().st_size <= 8_000_000, f"文档过大：{rel}")
        return super()._read(rel)

    def optional(self, rel):
        return self._read(rel) if self.path(rel).is_file() else None

    def write(self, rel, text, expected):
        path = self.path(rel)
        require(not rel.startswith("_") and rel != "进度.md", "此路径由原工作台管理")
        raw = read_raw_text(path) if path.is_file() else None
        prior = None if raw is None else normalized_text(raw)
        if prior == text:
            return
        require(prior == expected, f"「{rel}」已被修改，未覆盖。请重新核对。")
        path.parent.mkdir(exist_ok=True, parents=True)
        encoded = text
        if raw is not None:
            if "\r\n" in raw:
                encoded = encoded.replace("\n", "\r\n")
            if raw.startswith("\ufeff"):
                encoded = "\ufeff" + encoded
            atomic_write(path, encoded.encode("utf-8"), expected=raw.encode("utf-8"))
        else:
            # Exclusive create prevents overwriting a new file made in another session.
            with path.open("xb") as stream:
                stream.write(encoded.encode("utf-8"))
        self.changed.append(rel)
        if not rel.startswith(("审稿/历史版本/", "审稿/操作记录/", "审稿/审稿起点/")):
            self.deltas.append({"path": rel, "before": prior or "", "after": text})

    def ensure(self, rel, text):
        if not self.path(rel).exists():
            self.write(rel, text, None)

    def prompts(self, step):
        name = STEPS[step] + ".md"
        rel = "_工具/提示词/" + name
        base = self.optional(rel)
        if base is None:
            base = (TEMPLATE / rel).read_text(encoding="utf-8")
        custom = self.optional("_工具_我的/提示词/" + name)
        if custom is not None:
            if custom.startswith("在官方版基础上追加："):
                base += "\n" + custom
            else:
                require(parse_checksum(custom) and parse_checksum(custom) == parse_checksum(base),
                        f"自定义提示词「{name}」缺少对应官方校验码")
                base = custom
        return base

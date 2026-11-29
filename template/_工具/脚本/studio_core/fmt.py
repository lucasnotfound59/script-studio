"""剧本格式识别：读 文风/格式.md 的正则，给每一行分类。"""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import List

from .mdtools import StudioError, parse_checksum, parse_kv_list
from .project import Project

_FORMAT_REL = "文风/格式.md"
_FORMAT_KEYS = ("场景头", "人物行", "动作行", "台词行")
_BACKTICK_RE = re.compile(r"`([^`]+)`")
_RECEIPT_START = "【本集读取回执】"
_RECEIPT_END = "【回执结束】"


@dataclass
class Format:
    scene: re.Pattern
    cast: re.Pattern
    action: re.Pattern
    dialogue: re.Pattern


def load_format(project: Project) -> Format:
    kv = parse_kv_list(project._read(_FORMAT_REL))
    patterns = {}
    for key in _FORMAT_KEYS:
        match = _BACKTICK_RE.search(kv.get(key, ""))
        if match is None:
            raise StudioError(f"{_FORMAT_REL} 缺少「{key}」的正则（写成 - {key}：`正则`）")
        try:
            patterns[key] = re.compile(match.group(1))
        except re.error as exc:
            raise StudioError(f"{_FORMAT_REL} 中「{key}」的正则无效：{exc}") from None
    return Format(patterns["场景头"], patterns["人物行"], patterns["动作行"], patterns["台词行"])


def classify(line: str, fmt: Format) -> str:
    """返回 scene / cast / action / dialogue / other / blank。"""
    if not line.strip():
        return "blank"
    for name, pattern in (
        ("scene", fmt.scene), ("cast", fmt.cast),
        ("action", fmt.action), ("dialogue", fmt.dialogue),
    ):
        if pattern.search(line):
            return name
    return "other"


def script_body(text: str, source: str = "正文") -> str:
    """去掉第一行校验码和一对独占整行的回执标记之间的内容。"""
    lines = text.split("\n")
    start = end = None
    for index, line in enumerate(lines):
        marker = line.strip()
        if marker == _RECEIPT_START:
            if start is not None:
                raise StudioError(f"{source} 第 {index + 1} 行重复出现回执开始标记 {_RECEIPT_START}")
            start = index
        elif marker == _RECEIPT_END:
            if start is None:
                raise StudioError(f"{source} 第 {index + 1} 行的 {_RECEIPT_END} 缺少对应的开始标记 {_RECEIPT_START}")
            if end is not None:
                raise StudioError(f"{source} 第 {index + 1} 行重复出现回执结束标记 {_RECEIPT_END}")
            end = index
    if start is not None:
        if end is None:
            raise StudioError(f"{source} 第 {start + 1} 行开始的回执缺少独占一行的 {_RECEIPT_END}")
        del lines[start:end + 1]
    if parse_checksum(text) is not None:
        del lines[0]
    return "\n".join(lines)


def split_scenes(text: str, fmt: Format) -> List[str]:
    """按场景头切分正文；每段以场景头开始，第一个场景头之前的内容不算。"""
    scenes: List[List[str]] = []
    for line in script_body(text).split("\n"):
        if classify(line, fmt) == "scene":
            scenes.append([line])
        elif scenes:
            scenes[-1].append(line)
    return ["\n".join(s).rstrip() for s in scenes]

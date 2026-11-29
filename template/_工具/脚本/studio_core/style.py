"""文风检查：按 文风/规范.md 的「硬规则」检查某一集正文。"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from decimal import Decimal
from fractions import Fraction
from typing import List

from .fmt import classify, load_format, script_body
from .mdtools import StudioError, parse_kv_list, read_text
from .project import Project

_STYLE_REL = "文风/规范.md"
_RATIO_KEY = "对白占比下限"
_RUN_KEY = "单段动作最多行数"
_SCENE_KEY = "每场必须有场景头"
_REQUIRED = (_RATIO_KEY, _RUN_KEY, _SCENE_KEY)
_PERCENT_RE = re.compile(r"^(\d+(?:\.\d+)?)\s*%$")
_DIALOGUE_DELIMITER = re.compile(r"^\s*>|[：:|｜]")
_FREE_TEXT_TAIL = re.compile(r"(?<!\\)\.[*+](?:\$|\\Z)\Z")


@dataclass
class StyleReport:
    dialogue_ratio: float
    violations: List[str] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return not self.violations


def _hard_rules(project: Project) -> tuple[Decimal, int, bool]:
    rules = {}
    in_section = found_section = False
    for line in project._read(_STYLE_REL).splitlines():
        if line.startswith("## "):
            in_section = line[3:].strip() == "硬规则"
            if in_section and found_section:
                raise StudioError(f"{_STYLE_REL} 中「## 硬规则」标题重复")
            found_section = found_section or in_section
        elif in_section:
            for key, value in parse_kv_list(line).items():
                if key in _REQUIRED:
                    if key in rules:
                        raise StudioError(f"{_STYLE_REL} 的「## 硬规则」中「{key}」重复")
                    rules[key] = value
    if not found_section:
        raise StudioError(f"{_STYLE_REL} 缺少「## 硬规则」标题")
    missing = [key for key in _REQUIRED if key not in rules]
    if missing:
        raise StudioError(f"{_STYLE_REL} 的「## 硬规则」缺少：{'、'.join(missing)}")

    match = _PERCENT_RE.fullmatch(rules[_RATIO_KEY])
    floor = Decimal(match.group(1)) if match else None
    if floor is None or floor > 100:
        raise StudioError(f"{_STYLE_REL} 中「{_RATIO_KEY}」应为 0% 到 100% 的百分数，现为「{rules[_RATIO_KEY]}」")
    try:
        max_run = int(rules[_RUN_KEY])
    except ValueError:
        max_run = -1
    if max_run < 0 or not re.fullmatch(r"[+-]?\d+", rules[_RUN_KEY]):
        raise StudioError(f"{_STYLE_REL} 中「{_RUN_KEY}」应为非负整数，现为「{rules[_RUN_KEY]}」")
    if rules[_SCENE_KEY] not in ("是", "否"):
        raise StudioError(f"{_STYLE_REL} 中「{_SCENE_KEY}」应填「是」或「否」，现为「{rules[_SCENE_KEY]}」")
    return floor, max_run, rules[_SCENE_KEY] == "是"


def _visible_text(line: str) -> str:
    return "".join(char for char in line if char.isprintable()).strip()


def _free_text_starts_at(pattern: re.Pattern, line: str, start: int, boundary: int) -> bool:
    """确认正则从这个分隔符后直接匹配其余文字，例如 ^>.+$ 中的句尾冒号属于台词。"""
    tail = _FREE_TEXT_TAIL.search(pattern.pattern)
    if tail is None:
        return False
    prefix = re.compile(pattern.pattern[:tail.start()], pattern.flags).match(line, start)
    return prefix is not None and prefix.end() == boundary


def _dialogue_length(line: str, pattern: re.Pattern) -> int:
    r"""前缀规则如 ^对白\| 取匹配后的台词。整行规则优先用 (?P<text>...) 指定台词，
    例如 ^〔(?P<text>.*?)〕（旁白）$。无捕获组的常见整行格式可用行首 > 或第一个冒号、
    竖线分隔；重复分隔符后的文字时，匹配应能延伸。如果整行出现多个候选分隔符，
    仅在首个分隔符后直接匹配余下全文时推断台词。复合格式如「对白|角色：台词」
    可写成 ^对白\|[^：]+：(?P<text>.*)$，也可只匹配前缀 ^对白\|[^：]+：。
    确认台词有可见内容后，按既有占比口径统计整行字数。
    """
    match = pattern.search(line)
    if match is None:
        return 0
    if "text" in pattern.groupindex:
        words = match["text"] or ""
    elif match.end() < len(line):
        words = line[match.end():]
    else:
        delimiter = _DIALOGUE_DELIMITER.search(line, match.start())
        if delimiter is None:
            return 0
        words = line[delimiter.end():]
        # 用本行原有的文字确认匹配能延伸，避免把「对白|旁白」这样的固定标记拆成台词。
        extended = pattern.match(line + words, match.start())
        if extended is not None and extended.end() == match.end():
            return 0
        if (_DIALOGUE_DELIMITER.search(line, delimiter.end()) is not None
                and not _free_text_starts_at(pattern, line, match.start(), delimiter.end())):
            raise StudioError(
                "文风/格式.md 的「台词行」匹配了含多个分隔符的整行，无法确定台词从哪里开始。"
                r"请只匹配角色前缀，或用 (?P<text>...) 标出说出的话，例如 ^对白\|[^：]+：(?P<text>.*)$"
            )
        if extended is None or extended.end() < match.end():
            return 0
    return len(_visible_text(line)) if _visible_text(words) else 0


def check_style(project: Project, n: int) -> StyleReport:
    path = project.ep_path("text", n)
    if not path.is_file():
        raise StudioError(f"找不到文件：正文/{path.name}")
    floor, max_run, require_scene = _hard_rules(project)
    fmt = load_format(project)
    source = f"正文/{path.name}"
    body = script_body(read_text(path), source)
    if not body.strip():
        raise StudioError(f"{source} 正文为空，请补写本集内容后再检查")

    violations: List[str] = []
    dialogue_chars = action_chars = 0
    scene_head = None
    run = 0
    preamble = False

    def flush_run() -> None:
        nonlocal run
        if run > max_run:
            where = scene_head or "（未标场景头）"
            violations.append(f"{where}：连续 {run} 行动作，超过上限 {max_run} 行")
        run = 0

    for line in body.split("\n"):
        kind = classify(line, fmt)
        if kind != "action":
            flush_run()
        if kind == "scene":
            scene_head = line.strip()
            continue
        if kind == "blank":
            continue
        if scene_head is None:
            preamble = True
        if kind == "action":
            content = _visible_text(line)
            if content != "△":
                action_chars += len(content)
            run += 1
        elif kind == "dialogue":
            dialogue_chars += _dialogue_length(line, fmt.dialogue)
    flush_run()

    total = dialogue_chars + action_chars
    if not total:
        raise StudioError(f"{source} 没有可统计的台词或动作内容，无法计算对白占比。请核对文风/格式.md，"
                          "自定义整行台词可用 (?P<text>...) 标出说出的话")
    if Fraction(100 * dialogue_chars, total) < floor:
        violations.append(f"对白占比低于下限 {floor:f}%（台词行 {dialogue_chars} 字，动作行 {action_chars} 字）")
    if require_scene and preamble:
        problem = "正文缺少场景头" if scene_head is None else "第一个场景头之前有内容"
        violations.append(f"{problem}：每场必须有场景头")
    return StyleReport(dialogue_chars / total, violations)

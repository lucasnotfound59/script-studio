"""项目数据加载器：把 Markdown 数据文件读成数据类。"""
from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path, PureWindowsPath
from typing import Dict, Iterator, List, Optional, Sequence, Tuple

from .mdtools import (
    Checksum, StudioError, _FENCE_RE, _SEPARATOR_CELL_RE, _split_row, parse_checksum,
    parse_kv_list, read_text, split_names,
)

_EP_DIRS = {
    "outline": ("分集大纲", "第{n:03d}集.md"),
    "scenes": ("分集大纲", "第{n:03d}集_分场.md"),
    "summary": ("前情", "第{n:03d}集_摘要.md"),
    "history": ("前情", "截至第{n:03d}集.md"),
    "text": ("正文", "第{n:03d}集.md"),
    "pack": ("写作包", "第{n:03d}集.md"),
    "review": ("审稿", "第{n:03d}集.md"),
}
_LOG_RE = re.compile(r"^- 第(\d+)集[：:]\s*(.+)$")
_EP_FILE_RE = re.compile(r"^第(\d+)集\.md$")

_OVERVIEW_COLS = ["集", "标题", "出场人物", "关联伏笔", "场景"]
_FORESHADOW_COLS = ["编号", "内容", "埋设集", "计划回收集", "状态"]
_SECRET_COLS = ["编号", "内容", "相关人物", "知情（自第几集）", "计划揭晓集"]
_FORESHADOW_ACTUAL = ["实际埋设集", "实际回收集"]
_SECRET_ACTUAL = ["实际知情（自第几集）", "实际揭晓集"]
_KNOWN_RE = re.compile(r"([^()（）]+?)[(（]([0-9]+)[)）]")


@dataclass
class OverviewRow:
    ep: int
    title: str
    cast: List[str]
    foreshadow: List[str]
    scenes: List[str]


@dataclass
class Character:
    name: str
    path: Path
    checksum: Checksum
    fixed: str
    samples: str
    log: List[Tuple[int, str]]


@dataclass
class Foreshadow:
    id: str
    content: str
    planted: int
    payoff: int
    status: str
    actual_plant: Optional[int] = None
    actual_payoff: Optional[int] = None


@dataclass
class Secret:
    id: str
    content: str
    related: List[str]
    known: str
    reveal: int
    actual_known: str = ""
    actual_reveal: Optional[int] = None

    def knowledge_before(self, n: int, *, actual: bool) -> str:
        """只显示严格早于本集的知情条目。计划和验收记录分别筛选。"""
        column = "实际知情（自第几集）" if actual else "知情（自第几集）"
        cell = self.actual_known if actual else self.known
        if cell in ("", "—", "无"):
            return ""
        entries = []
        people = set()
        for item in split_names(cell):
            match = _KNOWN_RE.fullmatch(item)
            if not match:
                raise StudioError(f"秘密.md 的 {self.id}「{column}」格式错误，请写成人物(集号)")
            name, raw = match.groups()
            if name in people:
                raise StudioError(f"秘密.md 的 {self.id}「{column}」重复登记了{name}，请核对起始集")
            people.add(name)
            try:
                ep = int(raw)
            except ValueError:
                raise StudioError(f"秘密.md 的 {self.id}「{column}」集号无效，请核对") from None
            if ep < n:
                entries.append(f"{name}({ep})")
        return "、".join(entries)


def _sections(text: str, path: Optional[Path] = None, required: Sequence[str] = ()) -> Dict[str, str]:
    """按 `## ` 标题切分，返回 {标题: 正文}（正文已去首尾空白）。"""
    result: Dict[str, List[str]] = {}
    current = None
    for line in text.split("\n"):
        if line.startswith("## "):
            current = line[3:].strip()
            if current in required and current in result:
                raise StudioError(f"{path.name if path else '文件'} 重复标题「{current}」")
            result[current] = []
        elif current is not None:
            result[current].append(line)
    missing = [key for key in required if key not in result]
    if missing:
        raise StudioError(f"{path.name if path else '文件'} 缺少二级标题：" + "、".join(missing))
    return {k: "\n".join(v).strip() for k, v in result.items()}


def _to_int(value: str, path: Path, row: Dict[str, str]) -> int:
    try:
        number = int(value)
    except ValueError:
        raise StudioError(f"{path.name} 中的「{value}」不是数字，所在行：{' | '.join(row.values())}") from None
    if not value.isdecimal() or number < 1:
        raise StudioError(f"{path.name} 的集号必须是正整数，所在行：{' | '.join(row.values())}")
    return number


def _actual_episode(row: Dict[str, str], key: str, path: Path) -> Optional[int]:
    value = row.get(key, "")
    return None if value in ("", "—") else _to_int(value, path, row)


def _rows(text: str, path: Path, base: List[str], extra: Optional[List[str]] = None) -> Iterator[Dict[str, str]]:
    """分别识别旧表头和带实际记录的新表头，空表与找不到表头有不同含义。"""
    lines = text.splitlines()
    headers = [base, base + extra] if extra else [base]
    matches = []
    fence = ""
    for index, line in enumerate(lines):
        marker = _FENCE_RE.match(line)
        if marker:
            run, tail = marker.groups()
            if not fence:
                fence = run
            elif run.startswith(fence) and not tail.strip():
                fence = ""
        elif fence:
            lines[index] = ""  # 屏蔽示例，保留断行报错所用的原行号。
        elif line.lstrip().startswith("|"):
            cells = _split_row(line)
            if cells in headers:
                matches.append((index, cells))
    if len(matches) != 1:
        raise StudioError(f"{path.name} 表头缺失或冲突，应为「{' | '.join(base)}」"
                          + (f"，可在末尾加「{' | '.join(extra)}」" if extra else ""))
    start, cols = matches[0]
    end = start + 1
    while end < len(lines) and lines[end].lstrip().startswith("|"):
        end += 1
    for index, line in enumerate(lines):
        if not start <= index < end and line.lstrip().startswith("|"):
            raise StudioError(f"{path.name} 第{index + 1}行与主表断开：{line.strip()}。请把数据行紧接在表格内")
    for line in lines[start + 1:end]:
        cells = _split_row(line)
        if len(cells) != len(cols):
            raise StudioError(f"{path.name} 的数据行需要 {len(cols)} 列：{line}")
        if all(_SEPARATOR_CELL_RE.fullmatch(c) for c in cells):
            continue
        row = dict(zip(cols, cells))
        for key in base:
            if not row[key] and key not in ("关联伏笔", "知情（自第几集）"):
                raise StudioError(f"{path.name} 的「{key}」为空，所在行：{line}")
        yield row


class Project:
    def __init__(self, root: Path) -> None:
        self.root = Path(root)
        try:
            self._resolved_root = self.root.resolve()
        except (OSError, RuntimeError, ValueError) as exc:
            raise StudioError("项目根目录无法解析，请检查路径和符号链接") from exc

    def path(self, rel: str) -> Path:
        relative = Path(rel)
        windows = PureWindowsPath(rel)
        if windows.anchor or ".." in windows.parts:
            raise StudioError(f"请使用项目内的相对路径：{rel}")
        path = self.root / relative
        try:
            path.resolve().relative_to(self._resolved_root)
        except (OSError, RuntimeError, ValueError) as exc:
            raise StudioError(f"路径越出项目目录或无法解析，请检查符号链接：{rel}") from exc
        return path

    def ep_path(self, kind: str, n: int) -> Path:
        if kind not in _EP_DIRS:
            raise StudioError(f"未知的集文件类型：{kind}")
        folder, pattern = _EP_DIRS[kind]
        if not isinstance(n, int) or n < 1:
            raise StudioError("集号必须是正整数")
        return self.path(f"{folder}/{pattern.format(n=n)}")

    def _read(self, rel: str) -> str:
        path = self.path(rel)
        if not path.is_file():
            raise StudioError(f"找不到文件：{rel}")
        return read_text(path)

    def config(self) -> Dict[str, str]:
        return parse_kv_list(self._read("设定/项目配置.md"))

    def overview(self) -> Dict[int, OverviewRow]:
        path = self.path("分集大纲/总览.md")
        rows = _rows(self._read("分集大纲/总览.md"), path, _OVERVIEW_COLS)
        result: Dict[int, OverviewRow] = {}
        for row in rows:
            ep = _to_int(row["集"], path, row)
            if ep in result:
                raise StudioError(f"{path.name} 集号重复：第{ep}集")
            result[ep] = OverviewRow(
                ep, row["标题"], split_names(row["出场人物"]),
                split_names(row["关联伏笔"]), split_names(row["场景"]),
            )
        return result

    def character_files(self) -> List[Path]:
        folder = self.path("人物")
        if not folder.is_dir():
            return []
        return sorted(
            p for p in folder.glob("*.md")
            if not p.name.startswith("_") and p.name != "说明.md"
        )

    def _load_character(self, path: Path) -> Character:
        text = self._read(path.relative_to(self.root).as_posix())
        checksum = parse_checksum(text)
        if checksum is None:
            raise StudioError(f"{path.name} 第一行没有校验码")
        secs = _sections(text, path, ["固定设定", "台词样例", "状态日志"])
        log = []
        for line in secs["状态日志"].split("\n"):
            match = _LOG_RE.match(line.strip())
            if match:
                log.append((int(match.group(1)), match.group(2).strip()))
        return Character(
            path.stem, path, checksum,
            secs["固定设定"], secs["台词样例"], log,
        )

    def character(self, name: str) -> Character:
        return self.characters([name])[0]

    def characters(self, names: List[str]) -> List[Character]:
        by_name = {p.stem: p for p in self.character_files()}
        missing = [n for n in names if n not in by_name]
        if missing:
            raise StudioError("找不到人物卡：" + "、".join(missing))
        return [self._load_character(by_name[n]) for n in names]

    def foreshadows(self) -> Dict[str, Foreshadow]:
        path = self.path("伏笔.md")
        result: Dict[str, Foreshadow] = {}
        for row in _rows(self._read("伏笔.md"), path, _FORESHADOW_COLS, _FORESHADOW_ACTUAL):
            if row["编号"] in result:
                raise StudioError(f"{path.name} 编号重复：{row['编号']}")
            plant = _actual_episode(row, "实际埋设集", path)
            payoff = _actual_episode(row, "实际回收集", path)
            if plant is not None and payoff is not None and payoff < plant:
                raise StudioError(f"{path.name} 的 {row['编号']} 实际回收集早于实际埋设集，请核对定稿")
            result[row["编号"]] = Foreshadow(
                row["编号"], row["内容"],
                _to_int(row["埋设集"], path, row),
                _to_int(row["计划回收集"], path, row),
                row["状态"], plant, payoff,
            )
        return result

    def secrets(self) -> List[Secret]:
        path = self.path("设定/秘密.md")
        result = []
        ids = set()
        for row in _rows(self._read("设定/秘密.md"), path, _SECRET_COLS, _SECRET_ACTUAL):
            if row["编号"] in ids:
                raise StudioError(f"{path.name} 编号重复：{row['编号']}")
            ids.add(row["编号"])
            result.append(Secret(
                row["编号"], row["内容"], split_names(row["相关人物"]),
                row["知情（自第几集）"], _to_int(row["计划揭晓集"], path, row),
                row.get("实际知情（自第几集）", ""), _actual_episode(row, "实际揭晓集", path),
            ))
        return result

    def written_episodes(self) -> List[int]:
        folder = self.path("正文")
        if not folder.is_dir():
            return []
        eps = []
        for p in folder.iterdir():
            match = _EP_FILE_RE.match(p.name)
            if match and p.is_file():
                eps.append(int(match.group(1)))
        return sorted(eps)

    def world_hard_rules(self) -> str:
        rel = "设定/世界观与主线.md"
        return _sections(self._read(rel), self.path(rel), ["硬规则"])["硬规则"]

"""改动指纹：记录数据文件的哈希，发现编剧的手动修改。"""
from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass
from pathlib import Path, PureWindowsPath
from typing import Dict, Iterator, List, Optional, Set, Tuple

from .fsops import atomic_write, project_lock
from .mdtools import (
    StudioError, _SEPARATOR_CELL_RE, _split_row, claimed_revision, install_revision,
    normalized_text, parse_checksum, read_raw_text, recover_revision, revised_text,
    is_revision_storage, revision_dir, sha12_text, table_span,
)
from .project import Project

TRACKED_DIRS = ["设定", "人物", "分集大纲", "文风", "前情", "正文"]
TRACKED_FILES = ["伏笔.md"]

FINGERPRINT_REL = "_工具/指纹.md"
_COLUMNS = ["文件", "校验码", "哈希"]
_HEADER = "| 文件 | 校验码 | 哈希 |"
_REWORK_PREFIXES = ("正文/", "人物/", "分集大纲/")
_PENDING = " → "


@dataclass
class Change:
    rel: str
    kind: str  # 新文件 / 已更新 / 手动修改 / 已删除 / 缺少校验码
    needs_rework: bool


@dataclass(frozen=True)
class _Fingerprint:
    checksum: str
    digest: str
    # 非空时表示已发现手改。先持久化此标记，再写作品，最后一次性确认整轮。
    before: str = ""


def _checked_path(root: Path, rel: str) -> Path:
    relative = PureWindowsPath(rel)
    if relative.anchor or ".." in relative.parts:
        raise StudioError("作品路径必须是项目内的相对路径，请检查目录和指纹表")
    path = root / rel
    actual = path.resolve()
    if not actual.is_relative_to(root):
        raise StudioError(f"「{rel}」指向项目目录外，请检查符号链接")
    if path != actual:
        dest = actual.relative_to(root)
        if (rel == FINGERPRINT_REL or not dest.parts or any(is_revision_storage(part) for part in dest.parts) or
                (dest.parts[0] not in TRACKED_DIRS and dest.as_posix() not in TRACKED_FILES)):
            raise StudioError(f"「{rel}」重定向到了其他文件或目录，请检查符号链接")
    return actual


def _eligible_name(name: str) -> bool:
    return name.endswith(".md") and not name.startswith("_") and name != "说明.md"


def _validate_name(rel: str) -> None:
    if rel.strip() != rel or "|" in rel or len(rel.splitlines()) != 1:
        display = "".join(c if c.isprintable() else ascii(c)[1:-1] for c in rel)
        raise StudioError(f"「{display}」的文件名无法写入指纹表，请重命名后再试")


def _tracked_rels(root: Path) -> Iterator[str]:
    def walk(folder: Path, parents: Set[Path]) -> Iterator[str]:
        actual = _checked_path(root, folder.relative_to(root).as_posix())
        if actual in parents:
            raise StudioError(f"「{folder.name}」存在循环符号链接，请检查目录")
        for path in folder.iterdir():
            if is_revision_storage(path.name):
                continue
            rel = path.relative_to(root).as_posix()
            if path.is_dir():
                yield from walk(path, parents | {actual})
            elif _eligible_name(path.name):
                yield rel

    for folder in TRACKED_DIRS:
        base = _checked_path(root, folder)
        if base.is_dir():
            yield from walk(root / folder, set())
        elif base.exists() or (root / folder).is_symlink():
            raise StudioError(f"「{folder}」不是有效的作品目录，请检查路径")
    for rel in TRACKED_FILES:
        path = _checked_path(root, rel)
        if path.is_file() and _eligible_name(path.name):
            yield rel
        elif path.exists() or (root / rel).is_symlink():
            raise StudioError(f"「{rel}」不是有效的作品文件，请检查路径")


class _Table:
    def __init__(self, raw: str) -> None:
        lines = raw.removeprefix("\ufeff").splitlines(keepends=True)
        span = table_span(lines, _COLUMNS)
        self.records: Dict[str, _Fingerprint] = {}
        self.newline = "\r\n" if "\r\n" in raw else "\n"
        if span is None:
            # 原有指纹行不能由于表头受损而被当作全新的基线。
            for line in lines:
                cells = _split_row(line)
                if line.lstrip().startswith("|") and (len(set(cells).intersection(_COLUMNS)) >= 2 or
                        (len(cells) == 3 and re.fullmatch(r"[0-9a-f]{12}", cells[2]))):
                    raise StudioError(f"指纹.md 的表头不完整，请恢复「{_HEADER}」")
            self.prefix = raw
            if raw and not raw.endswith("\n"):
                self.prefix += self.newline
            if lines and lines[-1].lstrip().startswith("|"):
                self.prefix += self.newline
            self.suffix = ""
            return
        start, end = span
        if table_span(lines[end:], _COLUMNS) is not None:
            raise StudioError("指纹.md 有多张指纹表，请检查并合并重复记录")
        self.prefix = ("\ufeff" if raw.startswith("\ufeff") else "") + "".join(lines[:start])
        self.suffix = "".join(lines[end:])
        separator = _split_row(lines[start + 1]) if end > start + 1 else []
        if len(separator) != len(_COLUMNS) or not all(_SEPARATOR_CELL_RE.fullmatch(c) for c in separator):
            raise StudioError("指纹.md 缺少三列的表头分隔行，请检查指纹表")
        for i in range(start + 2, end):
            cells = _split_row(lines[i])
            if len(cells) != 3:
                raise StudioError(f"指纹.md 第 {i + 1} 行列数有误，请检查指纹表")
            rel, code, digest = cells
            codes = code.split(_PENDING)
            relative = PureWindowsPath(rel)
            if relative.anchor or ".." in relative.parts:
                raise StudioError(f"指纹.md 第 {i + 1} 行应使用项目内的相对路径")
            if (not rel or len(codes) > 2 or not re.fullmatch(r"[0-9a-f]{12}", digest) or
                    not all(parse_checksum(f"【校验:{c}】") for c in codes)):
                raise StudioError(f"指纹.md 第 {i + 1} 行数据不完整或格式有误，请检查指纹表")
            if rel in self.records:
                raise StudioError(f"指纹.md 重复记录了「{rel}」，请检查指纹表")
            self.records[rel] = _Fingerprint(codes[-1], digest, codes[0] if len(codes) == 2 else "")

    def render(self, records: Dict[str, _Fingerprint]) -> str:
        rows = [_HEADER, "|---|---|---|"]
        for rel, fp in sorted(records.items()):
            code = fp.before + _PENDING + fp.checksum if fp.before else fp.checksum
            rows.append(f"| {rel} | {code} | {fp.digest} |")
        return self.prefix + self.newline.join(rows) + self.newline + self.suffix


def _read_table(path: Path) -> str:
    return read_raw_text(path) if path.exists() else ""


@dataclass
class _Scan:
    table: _Table
    raw_table: str
    prepared: Dict[str, _Fingerprint]
    final: Dict[str, _Fingerprint]
    changes: List[Change]
    writes: Dict[str, Tuple[Path, str, str]]
    recoveries: Set[Path]
    token: str


def _scan(root: Path) -> _Scan:
    path = _checked_path(root, FINGERPRINT_REL)
    raw_table = _read_table(path)
    table = _Table(raw_table)
    prepared = dict(table.records)
    final = dict(table.records)
    changes: List[Change] = []
    writes: Dict[str, Tuple[Path, str, str]] = {}
    recoveries: Set[Path] = set()
    present = set(_tracked_rels(root))
    for rel, old in table.records.items():
        if old.before:
            file = _checked_path(root, rel)
            if not (_eligible_name(file.name) and (rel in TRACKED_FILES or rel.split("/")[0] in TRACKED_DIRS)):
                raise StudioError(f"指纹.md 中的待升版路径「{rel}」不属于作品文件")
            if revision_dir(file).exists():
                recoveries.add(file)
                if claimed_revision(file).is_file():
                    present.add(rel)

    content_hashes = []

    for rel in sorted(present):
        _validate_name(rel)
        file = _checked_path(root, rel)
        source = claimed_revision(file)
        if not source.is_file() or not _eligible_name(file.name):
            raise StudioError(f"「{rel}」未指向有效的作品文件，请检查文件或符号链接")
        raw = read_raw_text(source)
        text = normalized_text(raw)
        digest = hashlib.sha256(text.encode("utf-8")).hexdigest()
        content_hashes.append((rel, digest))
        checksum = parse_checksum(text)
        old = table.records.get(rel)
        if checksum is None:
            if old and old.before:
                changes.append(Change(rel, "手动修改", rel.startswith(_REWORK_PREFIXES)))
            changes.append(Change(rel, "缺少校验码", False))
            continue
        current = _Fingerprint(str(checksum), digest[:12])
        if current == old:
            continue
        final[rel] = current
        if old is None:
            changes.append(Change(rel, "新文件", False))
            continue
        if not old.before and current.checksum != old.checksum:
            changes.append(Change(rel, "已更新", False))
            continue
        changes.append(Change(rel, "手动修改", rel.startswith(_REWORK_PREFIXES)))
        if old.before and current.checksum != old.before:
            # 已写入预期版本时只需补报。若编剧在中断后又改了同版内容，再升一次。
            if current.checksum != old.checksum or current.digest == old.digest:
                continue
        new_code, new_raw = revised_text(file, raw)
        final[rel] = _Fingerprint(str(new_code), sha12_text(new_raw))
        prepared[rel] = _Fingerprint(str(new_code), final[rel].digest, current.checksum)
        writes[rel] = (file, raw, new_raw)

    for rel in table.records.keys() - present:
        if table.records[rel].before:
            changes.append(Change(rel, "手动修改", rel.startswith(_REWORK_PREFIXES)))
        del final[rel]
        changes.append(Change(rel, "已删除", False))
    changes.sort(key=lambda change: change.rel)
    # 队列写入失败后仍可用原预览重试；手改等未处理事项按当次基线单独核对。
    identity = json.dumps(content_hashes, ensure_ascii=True, separators=(",", ":"))
    token = hashlib.sha256(identity.encode("ascii")).hexdigest()
    return _Scan(table, raw_table, prepared, final, changes, writes, recoveries, token)


def _publish(root: Path, scan: _Scan, records: Dict[str, _Fingerprint]) -> None:
    path = _checked_path(root, FINGERPRINT_REL)
    if _read_table(path) != scan.raw_table:
        raise StudioError("扫描期间指纹.md 已改变，请重新检查改动")
    updated = scan.table.render(records)
    atomic_write(path, updated.encode("utf-8"))
    scan.raw_table = updated


def _apply(root: Path, scan: _Scan) -> None:
    for path in scan.recoveries:
        if _checked_path(root, path.relative_to(root).as_posix()) != path:
            raise StudioError(f"「{path.name}」的恢复路径已改变，请检查符号链接")
        recover_revision(path)
    if scan.prepared != scan.table.records:
        _publish(root, scan, scan.prepared)
    for rel, (file, raw, updated) in scan.writes.items():
        if _checked_path(root, rel) != file:
            raise StudioError(f"扫描期间「{rel}」的路径已改变，请重新检查改动")
        if read_raw_text(file) != updated:  # 项目内的别名可能已写入相同的文件。
            install_revision(file, raw, updated)
    if scan.final != scan.prepared:
        _publish(root, scan, scan.final)


def _read_scan(root: Path) -> _Scan:
    try:
        return _scan(root)
    except (OSError, RuntimeError) as exc:
        raise StudioError("无法检查作品指纹，请检查项目目录、符号链接和读取权限后重试") from exc


def preview_acceptance(project: Project) -> Tuple[List[Change], str]:
    """只读预览本轮改动，返回绑定作品路径及内容的验收令牌。"""
    root = project.root.resolve()
    scan = _read_scan(root)
    if _read_table(_checked_path(root, FINGERPRINT_REL)) != scan.raw_table:
        raise StudioError("预览期间指纹.md 已改变，请重新预览")
    return scan.changes, scan.token


def _verify_acceptance(scan: _Scan, token: Optional[str]) -> None:
    findings = [item for item in scan.changes if item.kind not in ("新文件", "已更新")]
    if findings:
        lines = []
        for item in findings:
            lines.append(f"{item.kind}：{item.rel}")
            if item.needs_rework:
                lines.append(f"建议按回改流程处理：{item.rel}")
        raise StudioError("验收前请先运行 check-changes 并核对改动：\n" + "\n".join(lines))
    if not token:
        raise StudioError("请先运行 prepare-finish，并用 --accept 提供本次验收令牌")
    if token != scan.token:
        raise StudioError("验收预览已过期，作品路径或内容已改变，请重新运行 prepare-finish")


def accept_changes(project: Project, token: Optional[str]) -> None:
    """只发布已获确认的扫描快照；手改和删除由显式改动检查处理。"""
    root = project.root.resolve()
    # 先只读拒绝无效请求，首次验收失败也不在项目中创建锁文件。
    _verify_acceptance(_read_scan(root), token)
    with project_lock(root, "指纹"):
        scan = _read_scan(root)
        _verify_acceptance(scan, token)
        if scan.changes:
            _publish(root, scan, scan.final)


def check_changes(project: Project, dry_run: bool = False) -> List[Change]:
    if dry_run:
        return preview_acceptance(project)[0]
    try:
        root = project.root.resolve(strict=True)
        # 锁目录也可能尚未创建。非法文件名须在首次落盘前拒绝，锁内再核对实际输入。
        for rel in _tracked_rels(root):
            _validate_name(rel)
        with project_lock(root, "指纹"):
            scan = _read_scan(root)
            _apply(root, scan)
            return scan.changes
    except (OSError, RuntimeError) as exc:
        raise StudioError("无法检查作品指纹，请检查项目目录、符号链接和读写权限后重试") from exc

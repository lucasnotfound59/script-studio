"""Markdown 文本小工具：读文件、校验码、表格、键值列表、指纹。"""
from __future__ import annotations

import hashlib
import os
import re
import stat
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Optional, Tuple


class StudioError(Exception):
    """数据或用法错误。message 是给用户看的中文。"""


_CHECKSUM_RE = re.compile(
    r"^【校验:(?P<id>[A-Z0-9-]+?)-(?P<rev>r\d+|v\d+\.\d+)】\s*$"
)
_REVISION_RE = re.compile(r"^r(\d+)$")
_NAME_SEP_RE = re.compile(r"[、，,/／\s]+")
_KV_RE = re.compile(r"^\s*-\s*([^：:]+?)\s*[：:]\s*(.*?)\s*$")
_SEPARATOR_CELL_RE = re.compile(r"^:?-+:?$")
_FENCE_RE = re.compile(r"^ {0,3}(`{3,}|~{3,})(.*)$")


@dataclass(frozen=True)
class Checksum:
    id: str
    rev: str

    def __str__(self) -> str:
        return f"{self.id}-{self.rev}"


def read_raw_text(path: Path) -> str:
    """按 UTF-8 读取，保留原始换行和 BOM 供局部修改。"""
    path = Path(path)
    try:
        return path.read_bytes().decode("utf-8")
    except UnicodeDecodeError:
        raise StudioError(f"{path.name} 不是 UTF-8 编码，请用 UTF-8 重新保存后再试") from None
    except OSError as exc:
        raise StudioError(f"无法读取「{path.name}」，请检查文件是否存在以及读取权限") from exc


def normalized_text(raw: str) -> str:
    return raw.removeprefix("\ufeff").replace("\r\n", "\n")


def read_text(path: Path) -> str:
    """按 UTF-8 读取，去掉 BOM，统一 CRLF 换行。"""
    return normalized_text(read_raw_text(path))


def _first_line(text: str) -> str:
    return text.split("\n", 1)[0]


def parse_checksum(text: str) -> Optional[Checksum]:
    """只看第一行；没有校验码返回 None。"""
    match = _CHECKSUM_RE.match(_first_line(text))
    if match is None:
        return None
    return Checksum(match.group("id"), match.group("rev"))


def revised_text(path: Path, raw: str) -> Tuple[Checksum, str]:
    """只替换首行修订号，返回新校验码和待写入的完整原文。"""
    checksum = parse_checksum(normalized_text(raw))
    if checksum is None:
        raise StudioError(f"{path.name} 第一行没有校验码，无法升级修订号")
    rev = _REVISION_RE.match(checksum.rev)
    if rev is None:
        raise StudioError(f"{path.name} 的版本号 {checksum.rev} 不是修订号（rN），无法自动升级")
    new = Checksum(checksum.id, f"r{int(rev.group(1)) + 1}")
    return new, raw.replace(f"【校验:{checksum}】", f"【校验:{new}】", 1)


_BACKUP_DIR = "_升版备份"
_STAGE_PREFIX = ".studio-revision-"


def is_revision_storage(name: str) -> bool:
    return name == _BACKUP_DIR or (
        name.startswith(_STAGE_PREFIX) and re.fullmatch(r"[0-9a-f]{64}", name[len(_STAGE_PREFIX):]) is not None
    )


def revision_dir(path: Path) -> Path:
    key = hashlib.sha256(os.fsencode(path.name)).hexdigest()
    return path.parent / (_STAGE_PREFIX + key)


def claimed_revision(path: Path) -> Path:
    """中断正好发生在领取原稿后时，以原稿作为只读扫描输入。"""
    stage = revision_dir(path)
    if stage.is_symlink() or (stage / "原稿").is_symlink() or (stage / "修订稿").is_symlink():
        raise StudioError(f"「{path.name}」的修订暂存路径含符号链接，请检查项目目录")
    if not path.exists() and (stage / "原稿").is_file():
        return stage / "原稿"
    return path


def _archive_original(path: Path, saved: Path) -> Path:
    """在同一文件系统永久保留原 inode；晚到的编辑器写入仍可从这里取回。"""
    label = saved.parent / "备份名"
    if label.is_symlink():
        raise StudioError(f"「{path.name}」的备份记录含符号链接，请检查修订暂存目录")
    if not label.exists():  # 兼容旧版中断后遗留的暂存目录。
        label.write_text(f"原稿-{uuid.uuid4().hex}.bak", encoding="utf-8")
    name = read_raw_text(label)
    if not re.fullmatch(r"(?:r\d+|原稿)-[0-9a-f]{32}\.bak", name):
        raise StudioError(f"「{path.name}」的备份名无效，请检查修订暂存目录")
    container = path.parent / _BACKUP_DIR
    versions = container / path.name
    for directory in (container, versions):
        if directory.resolve() != path.parent.resolve() / directory.relative_to(path.parent):
            raise StudioError(f"「{path.name}」的升版备份目录含重定向，请检查符号链接")
        directory.mkdir(mode=0o700, exist_ok=True)
    backup = versions / name
    try:
        os.link(saved, backup, follow_symlinks=False)
    except FileExistsError:
        if backup.is_symlink() or not backup.samefile(saved):
            raise StudioError(f"「{path.name}」的升版备份名称已被占用，请保留原文件后重试") from None
    return backup


def recover_revision(path: Path) -> None:
    """恢复被领取的原稿。若原路径已由编剧另存，保留双方版本。"""
    stage = revision_dir(path)
    saved, candidate = stage / "原稿", stage / "修订稿"
    original_hash = stage / "原稿指纹"
    if stage.is_symlink() or candidate.is_symlink() or original_hash.is_symlink():
        raise StudioError(f"「{path.name}」的修订暂存路径含符号链接，请检查项目目录")
    backup = None
    if saved.exists() or saved.is_symlink():
        try:
            os.link(saved, path, follow_symlinks=False)
        except FileExistsError:
            if path.is_symlink() or saved.is_symlink() or not path.samefile(saved):
                archive = _archive_original(path, saved)
                published = not path.is_symlink() and candidate.is_file() and path.samefile(candidate)
                if (not published or saved.is_symlink() or
                        hashlib.sha256(saved.read_bytes()).digest() != original_hash.read_bytes()):
                    backup = archive.relative_to(path.parent)
        saved.unlink()
    candidate.unlink(missing_ok=True)
    original_hash.unlink(missing_ok=True)
    (stage / "备份名").unlink(missing_ok=True)
    (stage / "链接检查").unlink(missing_ok=True)
    for tmp in stage.glob(".修订稿.*.tmp"):
        tmp.unlink()
    stage.rmdir()
    if backup:
        raise StudioError(f"「{path.name}」在升版时另存过，两份内容均已保留，请核对当前文件与「{backup.as_posix()}」后重试")


def install_revision(path: Path, raw: str, updated: str) -> None:
    """原子领取原稿、验明内容，再仅向空路径发布。编剧随时另存都有自己的文件。"""
    from .fsops import atomic_write

    stage = revision_dir(path)
    saved, candidate = stage / "原稿", stage / "修订稿"
    try:
        stage.mkdir(mode=0o700)
        try:
            atomic_write(candidate, updated.encode("utf-8"))
            (stage / "原稿指纹").write_bytes(hashlib.sha256(raw.encode("utf-8")).digest())
            checksum = parse_checksum(normalized_text(raw))
            if checksum is None:
                raise StudioError(f"「{path.name}」缺少校验码，无法创建升版备份")
            (stage / "备份名").write_text(f"{checksum.rev}-{uuid.uuid4().hex}.bak", encoding="utf-8")
            # 部分文件系统不支持硬链接，在领取原稿前确认可无覆盖地发布和恢复。
            os.link(candidate, stage / "链接检查")
            os.rename(path, saved)
            if not stat.S_ISREG(saved.lstat().st_mode) or read_raw_text(saved) != raw:
                raise StudioError(f"扫描期间「{path.name}」已被修改，请重新检查改动")
            candidate.chmod(stat.S_IMODE(saved.stat().st_mode))
            _archive_original(path, saved)
            try:
                os.link(candidate, path)
            except FileExistsError:
                raise StudioError(f"「{path.name}」在升版时被另存，请重新检查改动") from None
        finally:
            recover_revision(path)
    except OSError as exc:
        raise StudioError(f"无法写入「{path.name}」，请检查修订暂存目录、硬链接支持和写入权限后重试") from exc


def bump_revision(path: Path) -> Checksum:
    """把第一行的 rN 改成 rN+1 并原子写回，返回新校验码。"""
    path = Path(path)
    if path.is_symlink():
        raise StudioError(f"「{path.name}」是符号链接，请在实际作品文件上升级修订号")
    raw = read_raw_text(path)
    new, updated = revised_text(path, raw)
    install_revision(path, raw, updated)
    return new


def _split_row(line: str) -> List[str]:
    cells = line.strip().split("|")
    if cells and cells[0].strip() == "":
        cells = cells[1:]
    if cells and cells[-1].strip() == "":
        cells = cells[:-1]
    return [c.strip() for c in cells]


def _is_table_line(line: str) -> bool:
    return line.strip().startswith("|")


def table_span(lines: List[str], columns: List[str]) -> Optional[Tuple[int, int]]:
    """返回指定表头所在表的起止行（不含结束行）。"""
    fence = ""
    for start, line in enumerate(lines):
        marker = _FENCE_RE.match(line)
        if marker:
            run, tail = marker.groups()
            if not fence:
                fence = run
            elif run.startswith(fence) and not tail.strip():
                fence = ""
            continue
        if fence:
            continue
        if _is_table_line(line) and _split_row(line) == columns:
            end = start + 1
            while end < len(lines) and _is_table_line(lines[end]):
                end += 1
            return start, end
    return None


def parse_table(text: str, columns: List[str]) -> List[Dict[str, str]]:
    """找表头恰好等于 columns 的第一张 Markdown 表，返回各数据行。找不到返回空列表。"""
    lines = text.split("\n")
    span = table_span(lines, columns)
    if span is None:
        return []
    start, end = span
    rows: List[Dict[str, str]] = []
    for line in lines[start + 1:end]:
        cells = _split_row(line)
        if cells and all(_SEPARATOR_CELL_RE.match(c) for c in cells):
            continue
        cells = (cells + [""] * len(columns))[: len(columns)]
        rows.append(dict(zip(columns, cells)))
    return rows


def parse_kv_list(text: str) -> Dict[str, str]:
    """解析 `- 键：值` 和 `- 键: 值` 行，值可以为空。"""
    result: Dict[str, str] = {}
    for line in text.split("\n"):
        match = _KV_RE.match(line)
        if match:
            result[match.group(1)] = match.group(2)
    return result


def split_names(cell: str) -> List[str]:
    """按 `、，,/／` 和空白拆分名单，去掉空项；`—` 返回空列表。"""
    cell = cell.strip()
    if cell == "—":
        return []
    return [name for name in _NAME_SEP_RE.split(cell) if name]


def sha12_text(text: str) -> str:
    """计算同一次读取的内容指纹，接受原文或已经规范化的文本。"""
    return hashlib.sha256(normalized_text(text).encode("utf-8")).hexdigest()[:12]


def sha12(path: Path) -> str:
    """read_text 结果的 UTF-8 sha256 前 12 位，BOM 和换行差异不计。"""
    return sha12_text(read_raw_text(path))


def body_chars(text: str) -> int:
    """去掉第一行校验码后的非空白字符数。"""
    if parse_checksum(text) is not None:
        text = text.split("\n", 1)[1] if "\n" in text else ""
    return sum(1 for ch in text if not ch.isspace())

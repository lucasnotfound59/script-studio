"""写作包拼装：把某一集写作需要的资料收成一个文件，并记录每份来源的校验码。"""
from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Dict, List, Optional

from .fmt import load_format, split_scenes
from .mdtools import Checksum, StudioError, body_chars, parse_checksum, sha12_text
from .project import Project

MANIFEST_TITLE = "本包校验码清单"
RECAP_LIMIT = 5000
SUMMARY_LIMIT = 800
_HISTORY_PREFIX = "摘要依据：sha256:"
_NONE_FIRST = "（无：这是第1集）"
MANUAL_SHA = "手动"  # 手动拼的包算不出哈希，清单里写（手动）
_MANIFEST_LINE_RE = re.compile(rf"^- (?P<rel>.+?)：(?P<cs>\S+)（(?P<sha>[0-9a-f]+|{MANUAL_SHA})）\s*$")


@dataclass
class ManifestEntry:
    rel: str
    checksum: Checksum
    sha: str

    def line(self) -> str:
        return f"- {self.rel}：{self.checksum}（{self.sha}）"


@dataclass
class PackResult:
    text: str
    manifest: List[ManifestEntry] = field(default_factory=list)
    warnings: List[str] = field(default_factory=list)


def _require_revision(text: str, rel: str, expected: str) -> None:
    checksum = parse_checksum(text)
    if checksum is None or checksum.id != expected or not checksum.rev.startswith("r"):
        raise StudioError(f"{rel} 首行应为 {expected} 的修订号，实际为「{checksum or '无校验码'}」，请核对来源")


def _summary_text(project: Project, n: int) -> str:
    rel = project.ep_path("summary", n).relative_to(project.root).as_posix()
    text = project._read(rel)
    _require_revision(text, rel, f"SUM{n:03d}")
    return text


def history_info(project: Project, k: int) -> str:
    """返回压缩前情第三行。按集序合并规范化全文（含修订号）的定长 SHA-256。"""
    if k < 1:
        raise StudioError("历史截止集必须是正整数")
    digest = hashlib.sha256()
    for n in range(1, k + 1):
        text = _summary_text(project, n)
        digest.update(hashlib.sha256(text.encode("utf-8")).digest())
    return _HISTORY_PREFIX + digest.hexdigest()


class _Reader(Project):
    """本次拼包的项目视图。解析、摘录、指纹都取自同一份规范化文本。"""

    def __init__(self, project: Project) -> None:
        super().__init__(project.root)
        self.project = project
        self.manifest: List[ManifestEntry] = []
        self.warnings: List[str] = []
        self._cache: Dict[str, str] = {}

    def _record(self, rel: str, text: str) -> None:
        checksum = parse_checksum(text)
        if checksum is None:
            raise StudioError(f"{rel} 第一行没有校验码")
        if any(entry.checksum.id == checksum.id for entry in self.manifest):
            raise StudioError(f"{rel} 的校验码编号 {checksum.id} 与其他来源重复")
        self.manifest.append(ManifestEntry(rel, checksum, sha12_text(text)))
        self._cache[rel] = text
        if re.fullmatch(r"前情/第[0-9]+集_摘要\.md", rel) and body_chars(text) > SUMMARY_LIMIT:
            self.warnings.append(f"{Path(rel).name} 超过 {SUMMARY_LIMIT} 字，建议精简")

    def rel(self, path: Path) -> str:
        return path.relative_to(self.root).as_posix()

    def _read(self, rel: str) -> str:
        if rel not in self._cache:
            self._record(rel, self.project._read(rel))
        return self._cache[rel]

    def read(self, path: Path, demote: bool = True, expected_id: Optional[str] = None) -> str:
        """返回去掉校验码行的正文；demote=False 时不降标题级别。"""
        rel = self.rel(path)
        text = self._read(rel)
        if expected_id is not None:
            _require_revision(text, rel, expected_id)
        body = _strip_checksum(text)
        return _demote(body) if demote else body

    def summary(self, n: int) -> str:
        text = _summary_text(self, n)
        return f"### 第{n:03d}集摘要\n\n{_demote(_strip_checksum(text))}"

    def recap(self, n: int) -> str:
        if n == 1:
            return _NONE_FIRST
        cutoff = n - 1
        archive = self.rel(self.ep_path("history", cutoff))
        basis = None
        for rel in (archive, "前情/全剧前情.md"):
            path = self.path(rel)
            if not path.is_file():
                continue
            text = self.project._read(rel)
            lines = text.split("\n", 2)
            if len(lines) != 3 or lines[1] != f"截至集：{cutoff}":
                if rel == archive:
                    raise StudioError(f"{rel} 校验码的下一行应为「截至集：{cutoff}」，请核对压缩前情")
                continue
            if re.search(r"^截至集[：:]", lines[2], re.MULTILINE):
                raise StudioError(f"{rel} 出现多个截至集，请核对正文覆盖的集数并保留唯一的截止标记")
            _require_revision(text, rel, f"HIST{cutoff:03d}" if rel == archive else "PREV")
            stamp, _, prose = lines[2].partition("\n")
            if not re.fullmatch(_HISTORY_PREFIX + "[0-9a-f]{64}", stamp):
                self.warnings.append(f"{rel} 缺少有效的摘要依据，改用其他前情来源")
                continue
            body = _demote(prose.strip())
            if not body or len(body) > RECAP_LIMIT:
                self.warnings.append(f"{rel} 的前情为空或超过 {RECAP_LIMIT} 字，改用其他前情来源")
                continue
            if basis is None:
                basis = history_info(self, cutoff)
            if stamp != basis:
                self.warnings.append(f"{rel} 的摘要依据已过期，改用其他前情来源")
                continue
            self._record(rel, text)
            return body

        blocks = []
        size = 0
        for k in range(1, n):
            block = self.summary(k)
            size += len(block) + (2 if blocks else 0)
            if size > RECAP_LIMIT:
                raise StudioError(f"前情超过 {RECAP_LIMIT} 字，请按拼包提示词的「前情超限修复」"
                                  f"只用第1至{cutoff}集的摘要分批整理「{archive}」，"
                                  f"用 history-info {cutoff} 核对摘要依据后重拼")
            blocks.append(block)
        return "\n\n".join(blocks)


_HEADING_RE = re.compile(r"^(#{1,6}\s)", re.MULTILINE)


def _demote(text: str) -> str:
    """嵌入的来源文本里的标题降两级，保证只有写作包自己的章节标题是二级。"""
    return _HEADING_RE.sub(r"##\1", text)


def _strip_checksum(text: str) -> str:
    if parse_checksum(text) is not None:
        text = text.split("\n", 1)[1] if "\n" in text else ""
    return text.strip()


def build_pack(project: Project, n: int) -> PackResult:
    if n < 1:
        raise StudioError("集号必须是正整数")
    reader = _Reader(project)
    rows = reader.overview()
    if n not in rows:
        raise StudioError(f"总览中没有第{n}集")
    row = rows[n]

    parts: List[str] = [
        f"【写作包:第{n}集】",
        f"生成于 {datetime.now().strftime('%Y-%m-%d %H:%M')}",
        f"历史资料截至第{n - 1}集，本集大纲和伏笔安排按创作计划列出。",
        "",
    ]

    def add(title: str, body: str) -> None:
        parts.extend([f"## {title}", "", body.strip(), ""])

    # 一、文风与格式
    style = reader.read(project.path("文风/规范.md"))
    fmt_text = reader.read(project.path("文风/格式.md"))
    add("一、文风规范与剧本格式", f"{style}\n\n{fmt_text}")

    # 二、世界观硬规则（清单里记整份文件的校验码）
    add("二、世界观硬规则", _demote(reader.world_hard_rules()))

    # 三、本集大纲
    overview_line = (
        f"第{row.ep}集 {row.title}｜出场人物：{'、'.join(row.cast)}"
        f"｜关联伏笔：{'、'.join(row.foreshadow) or '—'}｜场景：{'、'.join(row.scenes)}"
    )
    outline = reader.read(project.ep_path("outline", n), expected_id=f"EP{n:03d}")
    add("三、本集大纲", f"{overview_line}\n\n{outline}")

    # 四、出场人物
    chars = reader.characters(row.cast)
    blocks = []
    for c in chars:
        log = "\n".join(f"- 第{ep}集：{text}" for ep, text in c.log if ep < n) or "（无）"
        blocks.append(
            f"### {c.name}\n\n固定设定：\n{_demote(c.fixed)}\n\n台词样例：\n{_demote(c.samples)}\n\n状态日志（第{n}集之前）：\n{log}"
        )
    add("四、出场人物", "\n\n".join(blocks) if blocks else "（无）")

    # 五、前情
    if n >= 2 and not project.ep_path("summary", n - 1).is_file():
        raise StudioError(f"缺少{project.ep_path('summary', n - 1).name}，请先完成第{n - 1}集的更新前情")
    add("五、前情", reader.recap(n))

    # 六、前两集摘要
    recent = range(max(1, n - 2), n)
    add("六、前两集摘要", "\n\n".join(reader.summary(k) for k in recent) or _NONE_FIRST)

    # 七、上一集最后一场
    if n == 1:
        add("七、上一集最后一场", _NONE_FIRST)
    else:
        prev_path = project.ep_path("text", n - 1)
        prev_text = reader.read(prev_path, demote=False, expected_id=f"TXT{n - 1:03d}")
        scenes = split_scenes(prev_text, load_format(reader))
        if not scenes:
            raise StudioError(f"{reader.rel(prev_path)} 里没有识别到场景头，无法取最后一场")
        add("七、上一集最后一场", _demote(scenes[-1]))

    # 八、关联伏笔
    all_foreshadows = reader.foreshadows()
    unknown = [fid for fid in row.foreshadow if fid not in all_foreshadows]
    if unknown:
        raise StudioError("总览里的伏笔在伏笔.md 中找不到：" + "、".join(unknown))
    lines = []
    for fid in row.foreshadow:
        f = all_foreshadows[fid]
        actual = "未确认"
        if f.actual_payoff is not None and f.actual_payoff < n:
            actual = f"已回收（第{f.actual_payoff}集）"
        elif f.actual_plant is not None and f.actual_plant < n:
            actual = f"已埋（第{f.actual_plant}集）"
        lines.append(f"- {f.id}：{f.content}（计划第{f.planted}集埋设，第{f.payoff}集回收；"
                     f"截至第{n - 1}集的实际记录：{actual}）")
    add("八、关联伏笔", "\n".join(lines) or "（无）")

    # 九、本集禁区
    cast = set(row.cast)
    banned = [
        f"- {s.id}：{s.content}\n  知情安排（第{n}集之前）：{s.knowledge_before(n, actual=False) or '无记录'}"
        f"\n  已确认知情（第{n}集之前）：{s.knowledge_before(n, actual=True) or '未确认'}"
        "\n  本集不可揭晓，也不可暗示，除非细纲明确要求"
        for s in reader.secrets() if s.reveal > n and cast & set(s.related)
        and (s.actual_reveal is None or s.actual_reveal >= n)
    ]
    add("九、本集禁区", "\n".join(banned) or "（无）")

    parts.extend([f"## {MANIFEST_TITLE}", ""])
    parts.extend(e.line() for e in reader.manifest)
    return PackResult("\n".join(parts).rstrip("\n") + "\n", reader.manifest, reader.warnings)


_MANIFEST_HEADING_RE = re.compile(rf"^## {MANIFEST_TITLE}$", re.MULTILINE)


def parse_manifest(text: str) -> List[ManifestEntry]:
    """解析唯一一份清单；来源路径、校验码和指纹均须完整且无歧义。"""
    text = text.replace("\r\n", "\n")
    headings = list(_MANIFEST_HEADING_RE.finditer(text))
    if len(headings) != 1:
        raise StudioError("写作包必须有且只有一份「本包校验码清单」")
    entries: List[ManifestEntry] = []
    paths = set()
    ids = set()
    for line in text[headings[0].end():].splitlines():
        if not line.strip():
            continue
        match = _MANIFEST_LINE_RE.fullmatch(line)
        if match is None:
            raise StudioError(f"校验码清单格式不对：{line}")
        rel, code, sha = match.group("rel", "cs", "sha")
        if (rel != rel.strip() or re.search(r"[\x00-\x1f\\:]", rel)
                or any(part in ("", ".", "..") for part in rel.split("/"))):
            raise StudioError(f"清单来源必须是项目内的相对路径：{rel}")
        checksum = parse_checksum(f"【校验:{code}】")
        if checksum is None or (sha != MANUAL_SHA and not re.fullmatch(r"[0-9a-f]{12}", sha)):
            raise StudioError(f"清单校验码或指纹格式不对：{line}")
        if rel.casefold() in paths or checksum.id in ids:
            raise StudioError(f"清单来源或校验码重复：{line}")
        paths.add(rel.casefold())
        ids.add(checksum.id)
        entries.append(ManifestEntry(rel, checksum, sha))
    if not entries:
        raise StudioError("本包校验码清单为空，请重新拼包")
    return entries

"""写作回执和验收快照。所有凭据都来自本次读取的实际文件内容。"""
from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import List, Optional

from .fmt import script_body
from .fsops import atomic_write, project_lock
from .mdtools import Checksum, StudioError, parse_checksum, sha12_text, split_names
from .pack import MANUAL_SHA, ManifestEntry, build_pack, parse_manifest
from .project import Project, _EP_DIRS, _sections
from .scene_approval import confirmed_scene
from .style import check_style

_START = "【本集读取回执】"
_END = "【回执结束】"
_WRITE = "P-WRITE-v1.0"
_ARCHIVE = "归档凭据："
_DECISIONS = "留给编剧决定的问题"


@dataclass
class ReceiptReport:
    problems: List[str] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return not self.problems


class _Problems(StudioError):
    """保留每个问题的完整文字，包括可直接复制到审稿文件的决定行。"""

    def __init__(self, problems: List[str]) -> None:
        super().__init__("\n".join(problems))
        self.problems = problems


def _digest(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _block(text: str) -> Optional[str]:
    lines = text.splitlines()
    bounds = [(i, line.strip()) for i, line in enumerate(lines) if line.strip() in (_START, _END)]
    if not bounds:
        return None
    if [marker for _, marker in bounds] != [_START, _END]:
        raise StudioError("回执边界损坏：起止标记必须各自独占一行、成对且只出现一次")
    return "\n".join(lines[bounds[0][0] + 1:bounds[1][0]])


def _field(block: str, name: str) -> str:
    pattern = re.compile(rf"^\s*{name}[：:]\s*(.*?)\s*$")
    values = [m.group(1) for line in block.splitlines() if (m := pattern.fullmatch(line))]
    if len(values) != 1 or not values[0]:
        raise StudioError(f"回执必须有一行完整的「{name}」，旧回执请按写作提示重新核读")
    return values[0]


def _codes(block: str) -> List[str]:
    codes = re.split(r"\s*/\s*", _field(block, "校验码"))
    if not all(codes) or len(set(codes)) != len(codes):
        raise StudioError("回执的校验码有空项或重复项")
    return codes


def extract_receipt_codes(text: str) -> Optional[List[str]]:
    block = _block(text)
    return None if block is None else _codes(block)


def _rel(kind: str, n: int) -> str:
    # 历史检查只生成路径名称，不解析活动分场或来源文件的符号链接。
    folder, pattern = _EP_DIRS[kind]
    return folder + "/" + pattern.format(n=n)


def _version(text: str, expected_id: str, rel: str) -> Checksum:
    code = parse_checksum(text)
    if code is None or code.id != expected_id or not code.rev.startswith("r"):
        raise StudioError(f"{rel} 第一行应为本集校验码【校验:{expected_id}-r修订号】")
    return code


@dataclass
class _Pack:
    text: str
    manifest: List[ManifestEntry]

    @property
    def fingerprint(self) -> str:
        return _digest(self.text)


def _load_pack(project: Project, n: int, saved: Optional[str] = None) -> _Pack:
    if n < 1:
        raise StudioError("集号必须是正整数")
    rel = _rel("pack", n)
    if saved is None:
        if not project.path(rel).is_file():
            raise StudioError(f"未找到写作包：{rel}，请先拼包")
        text = project._read(rel)
    else:
        text = saved
    header, _, rest = text.partition("\n")
    if header != f"【写作包:第{n}集】":
        raise StudioError(f"{rel} 的包头不是第{n}集，请核对集号并重新拼包")
    if not re.fullmatch(r"生成于 [0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}", rest.partition("\n")[0]):
        raise StudioError("写作包第二行应为生成时间，请核对原包")
    manifest = parse_manifest(text)
    sections = _sections(text, Path(rel), ["三、本集大纲"])
    overview = sections.get("三、本集大纲", "").partition("\n")[0]
    cast_row = re.fullmatch(rf"第{n}集 .*?｜出场人物：(.*?)｜关联伏笔：.*?｜场景：.*", overview)
    if cast_row is None:
        raise StudioError("写作包缺少本集大纲的总览行，请重新拼包")
    paths = {entry.rel for entry in manifest}
    required = {"文风/规范.md", "文风/格式.md", "设定/世界观与主线.md", "分集大纲/总览.md",
                "伏笔.md", "设定/秘密.md", _rel("outline", n)}
    required.update(f"人物/{name}.md" for name in split_names(cast_row[1]))
    required.update(_rel("summary", k) for k in range(max(1, n - 2), n))
    if n > 1:
        required.add(_rel("text", n - 1))
    if required - paths:
        raise StudioError("清单缺少本集必需来源：" + "、".join(sorted(required - paths)))
    remaining = paths - required
    compact = set()
    if n > 1:
        compact = remaining & {"前情/全剧前情.md", _rel("history", n - 1)}
        if len(compact) > 1:
            raise StudioError("清单列入了两份互斥的压缩前情，请核对实际来源")
        remaining -= compact
    # 第 N-2 和 N-1 集已在 required 中，其余摘要必须覆盖第 1 至 N-3 集。
    legacy_compact = saved is not None and compact and not remaining
    if not legacy_compact and (len(remaining) != max(0, n - 3) or any(
        _rel("summary", k) not in remaining for k in range(1, n - 2)
    )):
        raise StudioError("清单的历史来源不完整或混入本集范围外的来源，请重新拼包")
    if any(entry.sha == MANUAL_SHA for entry in manifest):
        raise StudioError("手动包缺少来源内容指纹，只能人工核对。要建立机器回执，请重新拼包并重新核读")
    return _Pack(text, manifest)


def _verify_projection(project: Project, n: int, pack: _Pack) -> None:
    # 生成时间不是剧情来源；实际保存的时间仍计入写作回执的整包指纹。
    expected = build_pack(project, n)
    if pack.text.split("\n", 2)[2:] != expected.text.split("\n", 2)[2:]:
        raise StudioError("写作包章节内容或清单与本集实际来源不符，请重新拼包并核读")


def _scene_entry(n: int, text: str) -> ManifestEntry:
    rel = _rel("scenes", n)
    return ManifestEntry(rel, _version(text, f"SCENE{n:03d}", rel), sha12_text(text))


def _files(n: int) -> str:
    return "、".join(_rel(kind, n) for kind in ("pack", "scenes"))


def _custom_code(project: Project) -> Optional[str]:
    rel = "_工具_我的/提示词/阶段2_写作.md"
    if not project.path(rel).is_file():
        return None
    code = parse_checksum(project._read(rel))
    return str(code) if code else "我的:阶段2_写作.md"


def receipt_info(project: Project, n: int, archive: bool = False) -> str:
    """生成写作字段。--archive 在当前输入核对通过后原子保存该次验收快照。"""
    if archive:
        return _inspect(project, n, mode="seal")
    pack = _load_pack(project, n)
    _verify_projection(project, n, pack)
    live = project._read(_rel("scenes", n))
    scene = _scene_entry(n, live)
    if confirmed_scene(project, n) != live:
        raise StudioError("当前分场表与编剧确认的版本不同，请重新展示并确认分场表后核读")
    codes = [str(entry.checksum) for entry in pack.manifest] + [str(scene.checksum), _WRITE]
    custom = _custom_code(project)
    if custom and custom not in codes:
        codes.append(custom)
    return "\n".join([
        f"读取文件：{_files(n)}",
        f"写作包指纹：{pack.fingerprint}",
        f"分场表：{scene.checksum}（{scene.sha}）",
        "校验码：" + " / ".join(codes),
    ])


def _validate_block(project: Project, n: int, pack: _Pack, block: str, archived: bool) -> ManifestEntry:
    if re.search(r"^核对方式[：:].*手动", block, re.M):
        raise StudioError("回执标记为手动核对，请先重新核读、复审并验收")
    if _field(block, "读取文件") != _files(n):
        raise StudioError("回执的读取文件与本集写作包、分场表不符")
    if _field(block, "写作包指纹") != pack.fingerprint:
        raise StudioError("写作包指纹与回执不符，请核读实际使用的包并复审受影响的场")
    match = re.fullmatch(rf"(SCENE{n:03d}-r\d+)（([0-9a-f]{{12}})）", _field(block, "分场表"))
    if match is None:
        raise StudioError("回执缺少本集分场表的修订号或内容指纹")
    scene = ManifestEntry(_rel("scenes", n), parse_checksum(f"【校验:{match[1]}】"), match[2])
    codes = _codes(block)
    problems = [f"回执缺少：{e.checksum}" for e in pack.manifest + [scene] if str(e.checksum) not in codes]
    if not archived:
        allowed = {str(e.checksum) for e in pack.manifest + [scene]} | {_WRITE, "P-REWORK-v1.0"}
        custom = _custom_code(project)
        if custom:
            allowed.add(custom)
            if custom not in codes:
                problems.append(f"回执缺少自定义写作提示词校验码：{custom}")
        for extra in sorted(set(codes) - allowed):
            problems.append(f"回执混入不属于本次资料或提示词的校验码：{extra}")
    if _WRITE not in codes:
        problems.append(f"回执缺少写作提示词校验码（{_WRITE}）")
    if problems:
        raise _Problems(problems)
    return scene


def _accept(problem: str, decision: str, decisions: List[str], problems: List[str]) -> None:
    if decision not in decisions:
        problems.append(f"{problem}。如编剧明确接受此项，请在「{_DECISIONS}」记录：\n{decision}")


def _fresh(project: Project, n: int, pack: _Pack, scene: ManifestEntry,
           scope: str, decisions: List[str]) -> List[str]:
    problems = []
    pack_changed = False
    for entry in pack.manifest + [scene]:
        current = project._read(entry.rel)
        code = parse_checksum(current)
        if code is None or code.id != entry.checksum.id:
            raise StudioError(f"{entry.rel} 缺少原来源的校验码 {entry.checksum.id}，请核对文件")
        sha = sha12_text(current)
        if code == entry.checksum and sha == entry.sha:
            continue
        if entry is not scene:
            pack_changed = True
        old = f"{entry.checksum}（{entry.sha}）"
        new = f"{code}（{sha}）"
        decision = f"- 编剧决定保留现稿：{scope}；{entry.rel} {old} → {new}"
        _accept(f"资料包已过期：{entry.rel} 写作时为 {old}，现为 {new}", decision, decisions, problems)
    if not pack_changed:
        _verify_projection(project, n, pack)
    return problems


def _snapshot_rel(n: int, seal: str) -> str:
    return f"审稿/验收快照/第{n:03d}集/{seal[len(_ARCHIVE):]}.json"


def _read_snapshot(project: Project, n: int, seal: str) -> dict:
    rel = _snapshot_rel(n, seal)
    if not project.path(rel).is_file():
        raise StudioError(f"缺少验收快照：{rel}，请从该次验收备份恢复原件")
    try:
        snapshot = json.loads(project._read(rel))
    except (ValueError, RecursionError):
        raise StudioError(f"验收快照损坏：{rel}，请恢复原件") from None
    if not isinstance(snapshot, dict) or not all(isinstance(snapshot.get(k), str) for k in ("写作包", "分场表")):
        raise StudioError(f"验收快照缺少原包或已确认分场表：{rel}")
    return snapshot


def _save_snapshot(project: Project, n: int, seal: str, pack: _Pack, scene_text: str) -> None:
    rel = _snapshot_rel(n, seal)
    snapshot = {"写作包": pack.text, "分场表": scene_text}
    with project_lock(project.root, f"receipt-{n}"):
        path = project.path(rel)
        if path.exists():
            if _read_snapshot(project, n, seal) != snapshot:
                raise StudioError(f"已有验收快照内容冲突，请保留现场并核对：{rel}")
            return
        path.parent.mkdir(parents=True, exist_ok=True)
        atomic_write(path, (json.dumps(snapshot, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))


def _inspect(project: Project, n: int, mode: str) -> str:
    pack = None if mode == "archived" else _load_pack(project, n)
    draft_rel = _rel("text", n)
    draft = project._read(draft_rel)
    version = _version(draft, f"TXT{n:03d}", draft_rel)
    draft_block = _block(draft)
    review_rel = _rel("review", n)
    review = project._read(review_rel) if project.path(review_rel).is_file() else ""
    required_sections = [] if mode == "fresh" else ["读取回执", "编剧验收"]
    if f"## {_DECISIONS}" in review.splitlines():
        required_sections.append(_DECISIONS)
    sections = _sections(review, project.path(review_rel), required_sections)
    decisions = sections.get(_DECISIONS, "").splitlines()
    acceptance = ""
    if mode == "fresh":
        if draft_block is None:
            raise StudioError("本集正文未找到读取回执；历史归档请使用 check-receipt N --archived")
        block = draft_block
    else:
        if draft_block is not None:
            raise StudioError("归档前须将正文读取回执完整移入审稿文件")
        block = _block(review)
        if block is None or _block(sections.get("读取回执", "")) != block:
            raise StudioError("未找到审稿文件「读取回执」一节的完整回执")
        dates = re.findall(r"^- 编剧已验收（[0-9]{4}-[0-9]{2}-[0-9]{2}）$", sections.get("编剧验收", ""), re.M)
        if len(dates) != 1:
            raise StudioError("本集「编剧验收」下必须有一条验收日期记录")
        acceptance = dates[0]
    stamps = [line for line in sections.get("编剧验收", "").splitlines() if line.startswith(_ARCHIVE)]
    if mode == "archived":
        if len(stamps) != 1 or not re.fullmatch(_ARCHIVE + "[0-9a-f]{64}", stamps[0]):
            raise StudioError("缺少唯一、完整的归档凭据，请核对历史验收记录")
        snapshot = _read_snapshot(project, n, stamps[0])
        pack = _load_pack(project, n, saved=snapshot["写作包"])
    scene = _validate_block(project, n, pack, block, archived=mode == "archived")
    approved = snapshot["分场表"] if mode == "archived" else confirmed_scene(project, n, scene.sha)
    if scene != _scene_entry(n, approved):
        raise StudioError("回执中的分场表与已确认原件不符，请核读编剧确认的版本并复审；此项不能按来源过期豁免")
    body = script_body(draft).strip("\n")
    if not body.strip():
        raise StudioError(f"{draft_rel} 正文为空")
    scope = f"正文 {_digest(body)[:12]}，写作包 {pack.fingerprint}"
    # 验收后相同的正文、回执、决定记录及原包即可复核，不再访问活动来源。
    accepted = [line for line in decisions if line.startswith(("- 编剧决定保留现稿：", "- 编剧接受硬规则例外："))]
    seal = _ARCHIVE + _digest("\n".join([str(version), _digest(draft), scope, block, acceptance, _digest(approved)] + accepted))
    if mode == "archived":
        if stamps[0] != seal:
            raise StudioError("归档凭据缺失或与验收时的正文、回执、包或决定不符，请复核验收记录")
        return seal
    problems = _fresh(project, n, pack, scene, scope, decisions)
    if mode == "seal":
        # 同样的违规用语也可能来自已改过的规则或同一场的另一段。
        style_text = project._read("文风/规范.md")
        fmt_text = project._read("文风/格式.md")
        rules = f"规范 {sha12_text(style_text)}，格式 {sha12_text(fmt_text)}"
        violations = check_style(project, n).violations
        if (project._read(draft_rel) != draft or project._read("文风/规范.md") != style_text
                or project._read("文风/格式.md") != fmt_text):
            raise StudioError("验收核对期间正文或文风规则发生变化，请按当前版本复审")
        for index, violation in enumerate(violations, 1):
            decision = f"- 编剧接受硬规则例外：{scope}；{rules}；第{index}项 {violation}"
            _accept(violation, decision, decisions, problems)
    if problems:
        raise _Problems(problems)
    if mode == "seal":
        if stamps:
            if stamps != [seal]:
                raise StudioError("此前已归档，当前版本与验收凭据不同；请保留旧记录并为本次变动重新复审验收")
            # 已签发的凭据只能复核已有快照，不能用活动资料重建丢失的历史。
            _read_snapshot(project, n, seal)
        _save_snapshot(project, n, seal, pack, approved)
    return seal


def check_receipt(project: Project, n: int, archived: bool = False) -> ReceiptReport:
    """check-receipt N [--archived]。默认必须核对正文中的活动回执。"""
    try:
        _inspect(project, n, "archived" if archived else "fresh")
    except _Problems as err:
        return ReceiptReport(err.problems)
    except StudioError as err:
        return ReceiptReport([str(err)])
    return ReceiptReport()

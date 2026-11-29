"""保存编剧确认的分场表，供写作核对。"""
from __future__ import annotations

import hashlib
import re
from typing import Optional

from .fsops import atomic_write, project_lock
from .mdtools import StudioError, parse_checksum, read_text
from .project import Project


def _sheet(project: Project, n: int) -> str:
    path = project.ep_path("scenes", n)
    if not path.is_file():
        raise StudioError(f"找不到本集分场表：{path.name}")
    sheet = read_text(path)
    code = parse_checksum(sheet)
    if code is None or code.id != f"SCENE{n:03d}" or not code.rev.startswith("r"):
        raise StudioError(f"{path.name} 缺少本集分场表的 SCENE{n:03d} 修订号")
    return sheet


def _digest(sheet: str) -> str:
    return hashlib.sha256(sheet.encode("utf-8")).hexdigest()


def scene_info(project: Project, n: int) -> str:
    return _digest(_sheet(project, n))


def confirm_scene(project: Project, n: int, token: str) -> None:
    sheet = _sheet(project, n)
    if _digest(sheet) != token:
        raise StudioError("分场表在展示后已有变动，请重新展示有改动的场次并确认")
    with project_lock(project.root, f"scene-{n}"):
        latest = project.path(f"审稿/分场确认/第{n:03d}集.md")
        historical = project.path(f"审稿/分场确认/第{n:03d}集/{token[:12]}.md")
        historical.parent.mkdir(parents=True, exist_ok=True)
        data = sheet.encode("utf-8")
        if not historical.exists():
            atomic_write(historical, data)
        elif read_text(historical) != sheet:
            raise StudioError("同一分场指纹已有不同的确认记录，请核对验收备份")
        atomic_write(latest, data)


def confirmed_scene(project: Project, n: int, fingerprint: Optional[str] = None) -> str:
    if fingerprint is None:
        rel = f"审稿/分场确认/第{n:03d}集.md"
    else:
        if not re.fullmatch(r"[0-9a-f]{12}", fingerprint):
            raise StudioError("分场确认指纹无效，请核对原回执")
        rel = f"审稿/分场确认/第{n:03d}集/{fingerprint}.md"
    path = project.path(rel)
    if not path.is_file():
        raise StudioError("缺少编剧确认的分场表，请先按分场任务卡展示并确认本集分场")
    sheet = read_text(path)
    if fingerprint is not None and _digest(sheet)[:12] != fingerprint:
        raise StudioError("封存的分场表与其指纹不符，请核对验收备份")
    return sheet

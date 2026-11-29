"""进度队列：读取 进度.md 的任务表，认领、完成、追加任务。

写回只改动被编辑的表格行（或追加的行）和 `下一步：` 那一行，其余字节不变。
"""
from __future__ import annotations

import os
import re
import stat
import uuid
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Callable, Iterator, List, Optional

from .fsops import project_lock
from .mdtools import (
    StudioError, _FENCE_RE, _SEPARATOR_CELL_RE, _split_row, parse_table, read_raw_text,
    split_names, table_span,
)
from .project import Project

PROGRESS_FILE = "进度.md"
_COLUMNS = ["任务", "状态", "前置", "备注"]
_STAGE_ALL_RE = re.compile(r"^全部第(\d+)阶段$")
_NEXT_PREFIX = "下一步："
_PENDING = "_工具/运行时/进度发布中"
_HISTORY = "_工具/运行时/进度备份"

STATUS_TODO = "待做"
STATUS_DOING = "进行中"
STATUS_AWAITING = "待编剧确认"
STATUS_DONE = "已完成"
STATUS_RECHECK = "需复查"


@dataclass
class Task:
    id: str
    name: str
    status: str
    prereqs: List[str]
    note: str


@dataclass
class NextResult:
    task: Optional[Task]
    blocked_by: List[str] = field(default_factory=list)
    in_progress: List[Task] = field(default_factory=list)


def _is_in_progress(task: Task) -> bool:
    return task.status.startswith(STATUS_DOING)


def _tasks_from_text(text: str) -> List[Task]:
    rows = parse_table(text, _COLUMNS)
    if not rows:
        raise StudioError(f"{PROGRESS_FILE} 里没有表头为「| 任务 | 状态 | 前置 | 备注 |」的任务表")
    tasks: List[Task] = []
    seen = set()
    for row in rows:
        parts = row["任务"].split(None, 1)
        if not parts:
            raise StudioError(f"{PROGRESS_FILE} 的任务表有空任务号，请补全或删除该行")
        if parts[0] in seen:
            raise StudioError(f"{PROGRESS_FILE} 的任务号「{parts[0]}」重复，请为每个任务使用唯一任务号")
        seen.add(parts[0])
        if not row["状态"]:
            raise StudioError(f"{PROGRESS_FILE} 的任务「{parts[0]}」缺少状态，请补全该行")
        tasks.append(Task(
            parts[0], parts[1] if len(parts) > 1 else "",
            row["状态"], split_names(row["前置"]), row["备注"],
        ))
    return tasks


def load_queue(project: Project) -> List[Task]:
    pending = _runtime_path(project, _PENDING)
    # 普通只读项目无需建锁文件。若读到领取原稿后的空档，等写者退出再恢复。
    if not pending.exists():
        try:
            raw = read_raw_text(project.path(PROGRESS_FILE))
        except StudioError as exc:
            if not isinstance(exc.__cause__, FileNotFoundError):
                raise
        else:
            if not pending.exists():
                return _tasks_from_text(raw.removeprefix("\ufeff"))
    with project_lock(project.root, "queue"):
        _recover_queue(project)
        return _tasks_from_text(read_raw_text(project.path(PROGRESS_FILE)).removeprefix("\ufeff"))


def resolve_prereqs(task: Task, tasks: List[Task]) -> List[str]:
    """展开 `全部第K阶段`；`—` 或空表示没有前置。"""
    result: List[str] = []
    for name in task.prereqs:
        match = _STAGE_ALL_RE.match(name)
        if match:
            prefix = f"{match.group(1)}-"
            result.extend(t.id for t in tasks if t.id.startswith(prefix) and t.id != task.id)
        elif name != "—":
            result.append(name)
    return result


def _unmet(task: Task, tasks: List[Task]) -> List[str]:
    done = {t.id for t in tasks if t.status == STATUS_DONE}
    return [p for p in resolve_prereqs(task, tasks) if p not in done]


def _find(tasks: List[Task], task_id: str) -> Task:
    for task in tasks:
        if task.id == task_id:
            return task
    raise StudioError(f"进度表中没有任务 {task_id}")


def next_task(tasks: List[Task], requested: Optional[str] = None) -> NextResult:
    """点名时只检查该任务；没点名取第一个可做的任务。

    点名的任务正在进行、前置未完成、或状态不是待做/需复查时，task 为 None。
    """
    in_progress = [t for t in tasks if _is_in_progress(t)]
    claimable = (STATUS_TODO, STATUS_RECHECK)
    if requested is not None:
        task = _find(tasks, requested)
        blocked = _unmet(task, tasks)
        if blocked or _is_in_progress(task) or task.status not in claimable:
            return NextResult(None, blocked, in_progress)
        return NextResult(task, [], in_progress)
    for task in tasks:
        if task.status in claimable and not _unmet(task, tasks):
            return NextResult(task, [], in_progress)
    return NextResult(None, [], in_progress)


# ---------- 写回 ----------

class _Doc:
    """进度.md 的原文：保留 BOM 和换行风格，按 \\n 切行编辑。"""

    def __init__(self, raw: str) -> None:
        self.bom = raw.startswith("﻿")
        # 按 LF 定位，与 parse_table 一致，同时留下每行原有的换行符。
        self.lines = re.split(r"(?<=\n)", raw.removeprefix("\ufeff"))
        span = table_span(self.lines, _COLUMNS)
        if span is None:
            raise StudioError(f"{PROGRESS_FILE} 里没有表头为「| 任务 | 状态 | 前置 | 备注 |」的任务表")
        self.start, self.end = span
        self.newline = "\r\n" if self.lines[self.start].endswith("\r\n") else "\n"

    def text(self) -> str:
        return "".join(self.lines)

    def render(self) -> str:
        return ("﻿" if self.bom else "") + self.text()

    def set_status(self, task_id: str, status: str, note: Optional[str] = None) -> None:
        for i in range(self.start + 1, self.end):
            line = self.lines[i].rstrip("\r\n")
            cells = line.split("|")
            if cells[1].split(None, 1)[:1] == [task_id]:
                if all(_SEPARATOR_CELL_RE.fullmatch(c) for c in _split_row(line)):
                    continue
                updates = {2: status}
                if note is not None:
                    updates[4] = note
                for column, value in updates.items():
                    while len(cells) <= column:
                        cells.append("")
                    old = cells[column]
                    lead = old[: len(old) - len(old.lstrip())] or " "
                    trail = old[len(old.rstrip()):] or " "
                    cells[column] = f"{lead}{value}{trail}"
                self.lines[i] = "|".join(cells) + self.lines[i][len(line):]
                return
        raise StudioError(f"进度表中没有任务 {task_id}")

    def set_next_line(self, hint: str) -> None:
        new = f'{_NEXT_PREFIX}请新开一个对话，说"{hint}"'
        fence = ""
        for i, line in enumerate(self.lines):
            marker = _FENCE_RE.match(line)
            if marker:
                run, tail = marker.groups()
                if not fence:
                    fence = run
                elif run.startswith(fence) and not tail.strip():
                    fence = ""
            elif not fence and line.startswith(_NEXT_PREFIX):
                self.lines[i] = new + line[len(line.rstrip("\r\n")):]
                return
        self.lines[:0] = [new + self.newline, self.newline]

    def append_rows(self, rows: List[str]) -> None:
        if not rows:
            return
        added = [row + self.newline for row in rows]
        if self.end == len(self.lines):  # 原文件末尾没有换行。
            self.lines[-1] += self.newline
            added[-1] = rows[-1]
        self.lines[self.end:self.end] = added


def _runtime_path(project: Project, rel: str) -> Path:
    path = project.path(rel).resolve()
    if path != project.root.resolve() / rel:
        raise StudioError(f"「{rel}」含路径重定向，请检查队列运行目录")
    return path


def _recover_queue(project: Project) -> None:
    """在队列锁内恢复。暂存稿名也是本次备份目录名，原 inode 始终保留在备份中。"""
    pending = _runtime_path(project, _PENDING)
    if not pending.exists():
        return
    try:
        entries = list(pending.iterdir())
        if not entries:  # 建目录后或清理最后一步之前中断。
            pending.rmdir()
            return
        if len(entries) != 1 or not re.fullmatch(r"[0-9a-f]{32}\.md", entries[0].name):
            raise StudioError(f"「{_PENDING}」含无法识别的文件，请核对暂存内容后重试")
        candidate = entries[0]
        if not stat.S_ISREG(candidate.lstat().st_mode):
            raise StudioError(f"「{_PENDING}」里的暂存稿异常，请检查后重试")
        archive = _runtime_path(project, f"{_HISTORY}/{candidate.stem}")
        saved = archive / PROGRESS_FILE
        path = project.root / PROGRESS_FILE
        conflict = False
        if os.path.lexists(saved):
            if not os.path.lexists(path):
                try:
                    os.link(saved, path, follow_symlinks=False)
                except FileExistsError:
                    pass  # 检查空路径后编剧又另存，下面按实际文件判断。
            current = path.lstat()
            conflict = not any(os.path.samestat(current, p.lstat()) for p in (candidate, saved))
        (archive / "链接检查").unlink(missing_ok=True)
        if archive.exists() and not os.path.lexists(saved):
            archive.rmdir()
        candidate.unlink()
        pending.rmdir()
        if conflict:
            rel = saved.relative_to(project.root.resolve())
            raise StudioError(f"「{PROGRESS_FILE}」已被另存，当前文件和「{rel}」中的原稿均已保留，请核对后重试")
    except OSError as exc:
        raise StudioError(f"无法恢复「{PROGRESS_FILE}」，请检查「{_PENDING}」和目录写入权限后重试") from exc


def _publish_queue(project: Project, expected: bytes, data: bytes) -> None:
    path = project.path(PROGRESS_FILE)
    pending = _runtime_path(project, _PENDING)
    history = _runtime_path(project, _HISTORY)
    try:
        history.mkdir(mode=0o700, exist_ok=True)
        token = uuid.uuid4().hex
        archive = history / token
        if os.path.lexists(archive):
            raise StudioError(f"「{PROGRESS_FILE}」备份目录重名，请重试")
        pending.mkdir(mode=0o700)
        try:
            candidate = pending / f"{token}.md"
            with candidate.open("xb") as stream:
                stream.write(data)
                stream.flush()
                os.fsync(stream.fileno())
            archive.mkdir(mode=0o700)
            saved = archive / PROGRESS_FILE
            # 先确认硬链接可用，再把实际占用原路径的文件原子移入独占的备份目录。
            probe = archive / "链接检查"
            os.link(candidate, probe)
            probe.unlink()
            try:
                os.rename(path, saved)
            except FileNotFoundError:
                raise StudioError(f"「{PROGRESS_FILE}」已被移走，请核对最新内容后重试") from None
            mode = saved.lstat().st_mode
            if not stat.S_ISREG(mode) or saved.read_bytes() != expected:
                raise StudioError(f"「{PROGRESS_FILE}」已被修改，请核对最新内容后重试")
            if os.name != "nt":
                candidate.chmod(stat.S_IMODE(mode))
            elif not mode & stat.S_IWRITE:
                raise StudioError(f"「{PROGRESS_FILE}」为只读，请检查写入权限后重试")
            os.link(candidate, path)  # 若此时有编剧另存，保留其文件并进入恢复流程。
        finally:
            _recover_queue(project)
    except OSError as exc:
        raise StudioError(f"无法写入「{PROGRESS_FILE}」，请检查目录写入权限、文件占用和同卷硬链接支持后重试") from exc


@contextmanager
def _edit(project: Project) -> Iterator[_Doc]:
    """同一把项目锁保护读取、校验、编辑及有改动时的原子写回。"""
    with project_lock(project.root, "queue"):
        _recover_queue(project)
        path = project.path(PROGRESS_FILE)
        raw = read_raw_text(path)
        doc = _Doc(raw)
        yield doc
        rendered = doc.render()
        if rendered != raw:
            try:
                data = rendered.encode("utf-8")
            except UnicodeEncodeError:
                raise StudioError(f"{PROGRESS_FILE} 的新内容含无效字符，请检查输入后再试") from None
            _publish_queue(project, raw.encode("utf-8"), data)


def claim(project: Project, task_id: str, now: datetime) -> Task:
    with _edit(project) as doc:
        tasks = _tasks_from_text(doc.text())
        task = _find(tasks, task_id)
        if _is_in_progress(task):
            raise StudioError(f"任务 {task_id} 已经是「{task.status}」，别的对话可能正在做")
        if task.status not in (STATUS_TODO, STATUS_RECHECK):
            raise StudioError(f"任务 {task_id} 的状态是「{task.status}」，不能认领")
        unmet = _unmet(task, tasks)
        if unmet:
            raise StudioError(f"任务 {task_id} 的前置未完成：{'、'.join(unmet)}")
        recheck = task.status == STATUS_RECHECK
        if recheck:
            fields = [s for s in task.note.split("；") if s.strip() and not s.strip().startswith("检查点：")]
            task.note = "；".join(fields + ["检查点：复查"])
        task.status = f"{STATUS_DOING} {now.strftime('%Y-%m-%d %H:%M')}"
        doc.set_status(task_id, task.status, task.note if recheck else None)
        return task


def finish(
    project: Project, task_id: str, next_hint: str,
    before_finish: Optional[Callable[[], None]] = None,
) -> Task:
    """验证状态后在队列锁内调用 before_finish；回调成功后才写入完成状态和下一步。"""
    with _edit(project) as doc:
        task = _find(_tasks_from_text(doc.text()), task_id)
        if not (_is_in_progress(task) or task.status == STATUS_AWAITING):
            raise StudioError(
                f"任务 {task_id} 的状态是「{task.status}」，只有「进行中」或「待编剧确认」的任务才能标记完成"
            )
        if before_finish is not None:
            before_finish()
        task.status = STATUS_DONE
        doc.set_status(task_id, STATUS_DONE)
        doc.set_next_line(next_hint)
        return task


def _episode_rows(count: int, strict: bool) -> List[Task]:
    rows: List[Task] = []
    prev = "1-3"
    for n in range(1, count + 1):
        rows.append(Task(f"2-{n}", f"第{n}集写作" if strict else f"第{n}集", STATUS_TODO, [prev], ""))
        prev = f"2-{n}"
        if strict:
            rows.append(Task(f"2-{n}审", f"第{n}集审稿", STATUS_TODO, [prev], ""))
            prev = f"2-{n}审"
    for i, name in enumerate(["主线检查", "暗线伏笔检查", "人物一致性检查"], start=1):
        rows.append(Task(f"3-{i}", name, STATUS_TODO, ["全部第2阶段"], ""))
    return rows


def add_episode_tasks(project: Project, count: int, strict: bool = False) -> int:
    """追加第 2 阶段的集任务和第 3 阶段的检查任务；已有 id 跳过，返回新增行数。"""
    if count < 1:
        raise StudioError("集数必须是正整数")
    with _edit(project) as doc:
        existing = {t.id for t in _tasks_from_text(doc.text())}
        new_lines = [
            f"| {t.id} {t.name} | {t.status} | {' '.join(t.prereqs)} | |"
            for t in _episode_rows(count, strict) if t.id not in existing
        ]
        doc.append_rows(new_lines)
        return len(new_lines)

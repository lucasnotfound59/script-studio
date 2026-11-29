import multiprocessing
import os
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from unittest.mock import Mock, patch

import pytest

from conftest import write_text
from studio_core import fsops
from studio_core.mdtools import StudioError, read_text
from studio_core.project import Project
from studio_core.queue import (
    add_episode_tasks, claim, finish, load_queue, next_task, resolve_prereqs,
)

NOW = datetime(2026, 11, 29, 14, 20)


def by_id(p, task_id):
    return {t.id: t for t in load_queue(Project(p))}[task_id]


def test_next_is_ep4(project):
    assert next_task(load_queue(Project(project))).task.id == "2-4"


def test_requested_blocked(project):
    assert next_task(load_queue(Project(project)), "2-5").blocked_by == ["2-4"]


def test_stage3_waits_for_all_stage2(project):
    tasks = load_queue(Project(project))
    blocked = next_task(tasks, "3-1").blocked_by
    assert "2-4" in blocked and "2-5" in blocked
    assert "2-1" not in blocked
    assert "2-4" in resolve_prereqs(tasks[-1], tasks)


def test_unknown_task_raises(project):
    with pytest.raises(StudioError, match="没有任务 9-9"):
        next_task(load_queue(Project(project)), "9-9")
    with pytest.raises(StudioError, match="没有任务 9-9"):
        claim(Project(project), "9-9", NOW)


def test_claim_then_second_claim_fails(project):
    p = Project(project)
    assert claim(p, "2-4", NOW).status == "进行中 2026-11-29 14:20"
    assert by_id(project, "2-4").status == "进行中 2026-11-29 14:20"
    with pytest.raises(StudioError, match="进行中"):
        claim(p, "2-4", NOW)
    assert [t.id for t in next_task(load_queue(p)).in_progress] == ["2-4"]


def test_claim_unmet_prereq_fails(project):
    with pytest.raises(StudioError, match="2-4"):
        claim(Project(project), "2-5", NOW)


def test_finish_updates_next_line(project):
    p = Project(project)
    claim(p, "2-4", NOW)
    assert finish(p, "2-4", "继续").status == "已完成"
    text = read_text(project / "进度.md")
    assert '下一步：请新开一个对话，说"继续"' in text.split("\n")[0]
    assert by_id(project, "2-4").status == "已完成"


def test_finish_requires_in_progress(project):
    with pytest.raises(StudioError):
        finish(Project(project), "2-5", "继续")


def test_add_episode_tasks_idempotent(project):
    p = Project(project)
    assert add_episode_tasks(p, 6) == 3
    assert add_episode_tasks(p, 6) == 0
    assert by_id(project, "2-6").prereqs == ["2-5"]
    ids = [t.id for t in load_queue(p)]
    assert ids[-4:] == ["3-1", "2-6", "3-2", "3-3"]  # 新行紧接在最后一行之后
    assert by_id(project, "3-3").prereqs == ["全部第2阶段"]


def test_add_episode_tasks_strict(project):
    write_text(project, "进度.md", (
        "下一步：请新开一个对话，说\"继续\"\n\n"
        "| 任务 | 状态 | 前置 | 备注 |\n|---|---|---|---|\n"
        "| 1-1 立项与设定 | 已完成 | — | |\n"
        "| 1-2 人物小传 | 已完成 | 1-1 | |\n"
        "| 1-3 分集大纲 | 已完成 | 1-2 | |\n"
    ))
    p = Project(project)
    assert add_episode_tasks(p, 2, strict=True) == 7
    tasks = load_queue(p)
    assert [t.id for t in tasks] == [
        "1-1", "1-2", "1-3", "2-1", "2-1审", "2-2", "2-2审", "3-1", "3-2", "3-3"]
    assert by_id(project, "2-2").prereqs == ["2-1审"]
    assert by_id(project, "2-1审").prereqs == ["2-1"]
    assert by_id(project, "2-1").prereqs == ["1-3"]


def test_other_text_preserved(project):
    path = project / "进度.md"
    original = path.read_bytes()
    tail = "\n\n## 备注\n随手记一笔 | 不是表格\n"
    path.write_bytes(original + tail.encode("utf-8"))
    claim(Project(project), "2-4", NOW)
    after = path.read_bytes().decode("utf-8")
    assert after.endswith(tail)
    before_lines = (original.decode("utf-8") + tail).split("\n")
    after_lines = after.split("\n")
    changed = [i for i, (a, b) in enumerate(zip(before_lines, after_lines)) if a != b]
    assert len(before_lines) == len(after_lines) and len(changed) == 1
    assert after_lines[changed[0]] == "| 2-4 第4集 | 进行中 2026-11-29 14:20 | 2-3 | |"


def test_crlf_and_bom_preserved(project):
    path = project / "进度.md"
    raw = path.read_bytes().decode("utf-8").replace("\n", "\r\n")
    path.write_bytes(("﻿" + raw).encode("utf-8"))
    claim(Project(project), "2-4", NOW)
    out = path.read_bytes().decode("utf-8")
    assert out.startswith("﻿") and "\r\n" in out and "\n" not in out.replace("\r\n", "")


def test_no_extra_files_left_behind(project):
    p = Project(project)
    before = sorted(x.name for x in project.iterdir())
    claim(p, "2-4", NOW)
    lock = project / "_工具" / "运行时" / "锁-queue.lock"
    inode = lock.stat().st_ino
    finish(p, "2-4", "继续")
    add_episode_tasks(p, 6)
    add_episode_tasks(p, 6)
    assert sorted(x.name for x in project.iterdir()) == before
    assert lock.stat().st_ino == inode


def test_add_zero_rows_does_not_write(project):
    path = project / "进度.md"
    add_episode_tasks(Project(project), 5)
    mtime = path.stat().st_mtime_ns
    backups = _backups(project)
    assert add_episode_tasks(Project(project), 5) == 0
    assert path.stat().st_mtime_ns == mtime
    assert _backups(project) == backups


def _backups(project):
    return sorted((project / "_工具/运行时/进度备份").glob("*/进度.md"))


def _claim_worker(root, task_id, start):
    from studio_core import queue

    original = queue._tasks_from_text

    def slow_parse(text):
        # 扩大已读出旧进度、尚未写回的窗口，不改变任务判断。
        time.sleep(0.05)
        return original(text)

    with patch.object(queue, "_tasks_from_text", slow_parse):
        start.wait(timeout=15)
        try:
            claim(Project(root), task_id, NOW)
        except StudioError as exc:
            if "已经是「进行中" not in str(exc):
                raise
            sys.exit(2)


@pytest.mark.parametrize("task_ids, expected_codes", [
    (["2-4"] * 6, [0, 2, 2, 2, 2, 2]),
    (["2-4", "2-5"], [0, 0]),
])
def test_concurrent_claims(project, task_ids, expected_codes):
    path = project / "进度.md"
    example = (
        "~~~markdown\n下一步：示例口令\n\n| 任务 | 状态 | 前置 | 备注 |\n"
        "|---|---|---|---|\n| 2-4 示例甲 | 待做 | — | |\n"
        "| 2-5 示例乙 | 待做 | — | |\n~~~\n\n"
    ).replace("\n", "\r\n").encode()
    path.write_bytes(example + path.read_bytes().replace(
        "| 待做 | 2-4 |".encode(), "| 待做 | 2-3 |".encode(),
    ))
    ctx = multiprocessing.get_context("spawn")
    start = ctx.Barrier(len(task_ids))
    workers = [ctx.Process(target=_claim_worker, args=(project, task, start)) for task in task_ids]
    try:
        for worker in workers:
            worker.start()
        for worker in workers:
            worker.join(20)
            assert worker.exitcode is not None
        assert sorted(worker.exitcode for worker in workers) == expected_codes
    finally:
        for worker in workers:
            if worker.is_alive():
                worker.kill()
                worker.join(5)
    assert {t.id for t in load_queue(Project(project)) if t.status.startswith("进行中")} == set(task_ids)
    assert path.read_bytes().startswith(example)
    finish(Project(project), "2-4", "正式口令")
    assert by_id(project, "2-4").status == "已完成"
    assert add_episode_tasks(Project(project), 6) == 3
    assert by_id(project, "2-6").prereqs == ["2-5"]
    assert path.read_bytes().startswith(example + '下一步：请新开一个对话，说"正式口令"'.encode())


def _finish_worker(root, started, in_callback, hold):
    def before_finish():
        if not hold:
            in_callback.set()
        with fsops.project_lock(root, "changes"):
            if hold:
                in_callback.set()
                time.sleep(30)

    started.set()
    finish(Project(root), "2-4", "写第5集", before_finish=before_finish)


def test_killed_finish_releases_locks_for_waiting_retry(project):
    claim(Project(project), "2-4", NOW)
    path = project / "进度.md"
    before = path.read_bytes()
    ctx = multiprocessing.get_context("spawn")
    holder_started, holder_ready, retry_started, retry_ready = (ctx.Event() for _ in range(4))
    holder = ctx.Process(target=_finish_worker, args=(project, holder_started, holder_ready, True))
    retry = ctx.Process(target=_finish_worker, args=(project, retry_started, retry_ready, False))
    try:
        holder.start()
        assert holder_ready.wait(15)
        retry.start()
        assert retry_started.wait(15)
        assert not retry_ready.wait(0.15)
        assert path.read_bytes() == before
        holder.kill()
        holder.join(5)
        assert retry_ready.wait(10)
        retry.join(5)
        assert retry.exitcode == 0
    finally:
        for worker in (holder, retry):
            if worker.is_alive():
                worker.kill()
                worker.join(5)
    assert by_id(project, "2-4").status == "已完成"
    assert "写第5集" in read_text(path).splitlines()[0]


def test_finish_validates_before_callback_and_preserves_queue_on_callback_failure(project):
    p = Project(project)
    callback = Mock(side_effect=StudioError("验收未完成"))
    with pytest.raises(StudioError, match="才能标记完成"):
        finish(p, "2-4", "继续", before_finish=callback)
    callback.assert_not_called()
    claim(p, "2-4", NOW)
    path = project / "进度.md"
    before = path.read_bytes()
    with pytest.raises(StudioError, match="验收未完成"):
        finish(p, "2-4", "继续", before_finish=callback)
    callback.assert_called_once_with()
    assert path.read_bytes() == before
    assert finish(p, "2-4", "继续").status == "已完成"


def test_finish_preserves_note_edited_while_waiting_for_fingerprint_lock(project):
    p = Project(project)
    claim(p, "2-4", NOW)
    path = project / "进度.md"
    waiting = threading.Event()

    def before_finish():
        waiting.set()
        with fsops.project_lock(project, "指纹"):
            pass

    with ThreadPoolExecutor(max_workers=1) as pool:
        with fsops.project_lock(project, "指纹"):
            pending = pool.submit(finish, p, "2-4", "下一集", before_finish)
            assert waiting.wait(5)
            edited = path.read_bytes().replace(b"| 2-3 | |", "| 2-3 | 编剧刚加的备注 |".encode())
            path.write_bytes(edited)
        with pytest.raises(StudioError, match="进度.md.*重试"):
            pending.result(timeout=5)
    assert path.read_bytes() == edited
    assert by_id(project, "2-4").note == "编剧刚加的备注"
    assert finish(p, "2-4", "下一集").note == "编剧刚加的备注"


def test_queue_rechecks_raw_bytes_after_staging(project, monkeypatch):
    path = project / "进度.md"
    edited = path.read_bytes().replace(b"\n", b"\r\n")
    sync = os.fsync

    def edit_during_sync(fd):
        sync(fd)
        path.write_bytes(edited)

    entries = set(project.iterdir())
    monkeypatch.setattr(fsops.os, "fsync", edit_during_sync)
    with pytest.raises(StudioError, match="进度.md.*重试"):
        claim(Project(project), "2-4", NOW)
    assert path.read_bytes() == edited
    assert set(project.iterdir()) == entries


def test_recheck_claim_records_one_checkpoint_preserving_reason(project):
    path = project / "进度.md"
    before = read_text(path).replace(
        "第4集 | 待做 | 2-3 | |",
        "第4集 | 需复查 | 2-3 | 第2集回改：右臂没受伤；检查点：写作；检查点：复查 |",
    )
    path.write_text(before, encoding="utf-8")
    expected_note = "第2集回改：右臂没受伤；检查点：复查"
    task = claim(Project(project), "2-4", NOW)
    assert task.note == by_id(project, "2-4").note == expected_note
    after = path.read_bytes()
    with pytest.raises(StudioError, match="进行中"):
        claim(Project(project), "2-4", NOW)
    assert path.read_bytes() == after


def test_duplicate_task_id_rejected_before_edit(project):
    path = project / "进度.md"
    with path.open("ab") as stream:
        stream.write("| 2-4 第4集回改 | 待做 | — | |\n".encode())
    before = path.read_bytes()
    with pytest.raises(StudioError, match="2-4.*重复"):
        claim(Project(project), "2-4", NOW)
    assert path.read_bytes() == before


def _run_cli(project, *args):
    script = Path(fsops.__file__).resolve().parents[1] / "studio.py"
    return subprocess.run(
        [sys.executable, str(script), "--root", str(project), *args],
        capture_output=True, text=True, encoding="utf-8", timeout=10,
    )


@pytest.mark.parametrize("args", [("status",), ("claim", "2-4"), ("init-episodes",)])
def test_invalid_queue_encoding_reports_actionable_cli_error(project, args):
    path = project / "进度.md"
    raw = path.read_text(encoding="utf-8").encode("gb18030")
    path.write_bytes(raw)
    result = _run_cli(project, *args)
    assert result.returncode == 2
    assert "进度.md" in result.stderr and "请用 UTF-8 重新保存" in result.stderr
    assert "Traceback" not in result.stderr
    assert path.read_bytes() == raw


def test_readonly_directory_reports_actionable_cli_error(project, monkeypatch, capfd):
    import errno
    import studio

    path = project / "进度.md"
    before = path.read_bytes()
    readonly = OSError(errno.EROFS, "只读文件系统")
    monkeypatch.setattr(os, "rename", Mock(side_effect=readonly))
    assert studio.main(["--root", str(project), "claim", "2-4"]) == 2
    err = capfd.readouterr().err
    assert "进度.md" in err and "写入权限" in err
    assert "Traceback" not in err
    assert path.read_bytes() == before


def test_atomic_writes_stage_independent_bytes(tmp_path, monkeypatch):
    path = tmp_path / "文稿.md"
    staged = threading.Barrier(2)
    replace = os.replace
    writes = {}

    def simultaneous_replace(source, destination):
        if source not in writes:
            writes[source] = source.read_bytes()
            staged.wait(timeout=5)
        replace(source, destination)

    monkeypatch.setattr(fsops.os, "replace", simultaneous_replace)
    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(lambda data: fsops.atomic_write(path, data), (b"one", b"two")))
    assert sorted(writes.values()) == [b"one", b"two"]
    assert path.read_bytes() in (b"one", b"two")
    assert list(tmp_path.iterdir()) == [path]


def test_failed_atomic_replace_preserves_queue_and_cleans_own_temp(project, monkeypatch):
    path = project / "进度.md"
    before = path.read_bytes()
    unrelated = path.with_suffix(".md.tmp")
    unrelated.write_bytes(b"other writer")
    entries = set(project.iterdir())
    monkeypatch.setattr(os, "replace", Mock(side_effect=PermissionError()))
    with pytest.raises(StudioError, match="进度.md.*写入权限"):
        fsops.atomic_write(path, b"new")
    assert path.read_bytes() == before
    assert unrelated.read_bytes() == b"other writer"
    assert set(project.iterdir()) == entries


def test_missing_hardlink_support_fails_before_capture(project, monkeypatch):
    import errno

    path = project / "进度.md"
    before = path.stat()
    rename = Mock(side_effect=AssertionError("预检失败后仍然领取原稿"))
    monkeypatch.setattr(os, "rename", rename)
    monkeypatch.setattr(os, "link", Mock(side_effect=OSError(errno.ENOTSUP, "没有硬链接支持")))
    with pytest.raises(StudioError, match="进度.md.*硬链接"):
        claim(Project(project), "2-4", NOW)
    rename.assert_not_called()
    assert os.path.samestat(path.stat(), before)
    assert by_id(project, "2-4").status == "待做"
    assert not (project / "_工具/运行时/进度发布中").exists()
    assert not _backups(project)


@pytest.mark.parametrize("save_at", ["领取前", "发布前"])
def test_external_rename_save_keeps_actual_inode(project, tmp_path, monkeypatch, save_at):
    path = project / "进度.md"
    before = path.read_bytes()
    edited = before + "\n编剧的另存内容".encode()
    editor = tmp_path / "编辑器的新版本"
    editor.write_bytes(edited)
    editor_stat = editor.stat()
    original_stat = path.stat()
    rename, link = os.rename, os.link

    def save_before_capture(src, dst):
        if src == path:
            os.replace(editor, path)
        return rename(src, dst)

    def save_before_publish(src, dst, **kwargs):
        if dst == path and editor.exists():
            os.replace(editor, path)
        return link(src, dst, **kwargs)

    if save_at == "领取前":
        monkeypatch.setattr(os, "rename", save_before_capture)
    else:
        monkeypatch.setattr(os, "link", save_before_publish)
    with pytest.raises(StudioError, match="进度.md.*重试"):
        claim(Project(project), "2-4", NOW)
    assert path.read_bytes() == edited
    assert os.path.samestat(path.stat(), editor_stat)
    saved, = _backups(project)
    assert os.path.samestat(saved.stat(), editor_stat if save_at == "领取前" else original_stat)
    assert saved.read_bytes() == (edited if save_at == "领取前" else before)
    assert by_id(project, "2-4").status == "待做"


def _open_editor_handle(path):
    if os.name != "nt":
        return path.open("r+b", buffering=0)
    # Windows 编辑器允许其他进程重命名时，会同时指定 FILE_SHARE_DELETE。
    import ctypes
    import msvcrt
    from ctypes import wintypes

    create = ctypes.WinDLL("kernel32", use_last_error=True).CreateFileW
    create.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.LPVOID,
                       wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
    create.restype = wintypes.HANDLE
    handle = create(str(path), 0xC0000000, 7, None, 3, 0x80, None)
    if handle == wintypes.HANDLE(-1).value:
        raise ctypes.WinError(ctypes.get_last_error())
    fd = msvcrt.open_osfhandle(handle, os.O_RDWR | os.O_BINARY)
    return os.fdopen(fd, "r+b", buffering=0)


def test_late_open_handle_write_survives_subsequent_publications(project):
    path = project / "进度.md"
    before = path.read_bytes()
    with _open_editor_handle(path) as editor:
        claim(Project(project), "2-4", NOW)
        saved, = _backups(project)
        finish(Project(project), "2-4", "继续")
        assert by_id(project, "2-4").status == "已完成"
        editor.seek(0, os.SEEK_END)
        editor.write("\n编辑器稍后保存".encode())
        os.fsync(editor.fileno())
        assert os.path.samestat(saved.stat(), os.fstat(editor.fileno()))
    assert saved.read_bytes() == before + "\n编辑器稍后保存".encode()
    assert "编辑器稍后保存" not in read_text(path)


def _interrupted_claim(root, point, reached, proceed):
    path = root / "进度.md"
    rename, link = os.rename, os.link

    def checkpoint():
        reached.set()
        if not proceed.wait(timeout=15):
            raise RuntimeError("等待测试进程超时")
        os._exit(37)

    def capture(src, dst):
        rename(src, dst)
        if point == "领取后" and src == path:
            checkpoint()

    def publish(src, dst, **kwargs):
        link(src, dst, **kwargs)
        if point == "发布后" and dst == path:
            checkpoint()

    with patch.object(os, "rename", capture), patch.object(os, "link", publish):
        claim(Project(root), "2-4", NOW)


@pytest.mark.parametrize("point,other_save", [("领取后", False), ("发布后", False), ("领取后", True)])
def test_status_recovers_interrupted_publication(project, point, other_save, monkeypatch, capfd):
    import studio
    from studio_core import queue

    path = project / "进度.md"
    original = path.read_bytes()
    entries = set(project.iterdir())
    ctx = multiprocessing.get_context("spawn")
    reached, proceed = ctx.Event(), ctx.Event()
    worker = ctx.Process(target=_interrupted_claim, args=(project, point, reached, proceed))
    worker.start()
    try:
        assert reached.wait(10)
        assert path.exists() == (point == "发布后")
        if other_save:
            link = os.link

            def save_before_restore(src, dst, **kwargs):
                if dst == path:
                    with path.open("xb") as stream:
                        stream.write(original + "\n另存版本".encode())
                return link(src, dst, **kwargs)

            monkeypatch.setattr(os, "link", save_before_restore)
        waiting = threading.Event()

        def observe_lock(root, name):
            waiting.set()
            return fsops.project_lock(root, name)

        monkeypatch.setattr(queue, "project_lock", observe_lock)
        with ThreadPoolExecutor(max_workers=1) as pool:
            status = pool.submit(studio.main, ["--root", str(project), "status"])
            try:
                assert waiting.wait(5)
            finally:
                proceed.set()  # status 已看见暂存目录，此时写者跳过 finally 退出。
            assert status.result(timeout=10) == (2 if other_save else 0)
        out, err = capfd.readouterr()
        worker.join(5)
        assert worker.exitcode == 37
        if other_save:
            assert "进度备份" in err
            assert path.read_bytes() == original + "\n另存版本".encode()
        else:
            assert "2-4" in out
            assert by_id(project, "2-4").status.startswith("进行中" if point == "发布后" else "待做")
        assert _run_cli(project, "status").returncode == 0
        saved, = _backups(project)
        assert saved.read_bytes() == original
        assert set(project.iterdir()) == entries
        assert not (project / "_工具/运行时/进度发布中").exists()
        assert not list(project.rglob("*.tmp"))
    finally:
        if worker.is_alive():
            worker.kill()
            worker.join(5)

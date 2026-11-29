"""跨进程的项目锁和单文件原子写入。"""
from __future__ import annotations

import errno
import os
import stat
import tempfile
import time
from contextlib import ExitStack, contextmanager
from pathlib import Path
from typing import Iterator, Optional

from .mdtools import StudioError


@contextmanager
def project_lock(root: Path, name: str) -> Iterator[None]:
    """等待项目内的同名独占锁。锁文件永久保留，操作系统在进程退出时释放锁。"""
    if not name or not all(c.isalnum() or c in "_-" for c in name):
        raise StudioError("项目锁名只能包含字母、数字、下划线和连字符")
    with ExitStack() as stack:
        try:
            root = root.resolve(strict=True)
            path = root / "_工具" / "运行时" / f"锁-{name}.lock"
            if path.resolve() != path:
                raise StudioError("项目锁路径含重定向，请检查 _工具/运行时 及其中的锁文件")
            path.parent.mkdir(parents=True, exist_ok=True)
            lock = stack.enter_context(path.open("a+b"))
            if os.name == "nt":
                import msvcrt

                # 从第 0 字节起锁定；锁区可超过文件末尾，空文件也适用。
                lock.seek(0)
                while True:
                    try:
                        msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
                        break
                    except OSError as exc:
                        if exc.errno != errno.EACCES:
                            raise
                        time.sleep(0.05)
                stack.callback(msvcrt.locking, lock.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                import fcntl

                fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
        except (OSError, RuntimeError) as exc:
            raise StudioError(f"无法取得项目锁「{name}」，请检查 _工具/运行时 的路径和读写权限") from exc
        yield


def _replace(tmp: Path, path: Path, expected: Optional[bytes]) -> None:
    # Windows 上只读进程短暂打开目标文件时，系统也可能拒绝替换。
    deadline = time.monotonic() + 1
    while True:
        try:
            if expected is not None:
                try:
                    current = path.read_bytes()
                except FileNotFoundError:
                    current = None
                if current != expected:
                    raise StudioError(f"「{path.name}」已被修改或移除，请核对最新内容后重试")
            os.replace(tmp, path)
            return
        except PermissionError as exc:
            if getattr(exc, "winerror", None) not in (5, 32, 33) or time.monotonic() >= deadline:
                raise
            time.sleep(0.02)


def atomic_write(path: Path, data: bytes, *, expected: Optional[bytes] = None) -> None:
    """用独立临时文件原子替换，异常时清理。指定 expected 时，每次替换前核对原字节。"""
    try:
        with ExitStack() as cleanup:
            with tempfile.NamedTemporaryFile(
                dir=path.parent, prefix=f".{path.name}.", suffix=".tmp", delete=False,
            ) as stream:
                tmp = Path(stream.name)
                cleanup.callback(tmp.unlink, missing_ok=True)
                stream.write(data)
                stream.flush()
                os.fsync(stream.fileno())
            if os.name != "nt":
                try:
                    mode = path.stat().st_mode
                except FileNotFoundError:
                    pass
                else:
                    tmp.chmod(stat.S_IMODE(mode))
            _replace(tmp, path, expected)
            cleanup.pop_all()
    except OSError as exc:
        raise StudioError(f"无法写入「{path.name}」，请检查目录写入权限、磁盘空间或文件占用情况") from exc

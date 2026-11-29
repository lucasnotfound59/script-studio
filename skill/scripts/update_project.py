"""手动检查或升级一个已有剧本项目的官方工具。需要 Python 3.9 或以上。"""
import argparse
from contextlib import contextmanager
from dataclasses import dataclass
import json
import os
from pathlib import Path
import re
import runpy
import stat
import sys
import tempfile
from typing import Optional

# Load the sibling installer by path, including under python -I on a read-only skill mount.
SKILL = Path(__file__).resolve().parents[1]
_installer = runpy.run_path(str(SKILL / "scripts/create_project.py"))
manifest_pairs = _installer["manifest_pairs"]
sha256 = _installer["sha256"]


VERSION = "_工具/版本.md"
GUIDES = {"00_先读我.md", "AGENTS.md", "CLAUDE.md", "GEMINI.md"}
# Shipped and upgraded like the guides, but older templates may lack it.
WRITER_GUIDE = "00_编剧先看这里.txt"
TOOL_DIRS = ("_工具/提示词/", "_工具/脚本/")
BACKUPS = "_备份"


def owned(key):
    return key in GUIDES or key in (WRITER_GUIDE, VERSION) or key.startswith(TOOL_DIRS)


def checked(path, *, directory=False):
    """Reject links (including Windows junctions), special files and bad ancestors."""
    for entry in (*reversed(path.parents), path):
        try:
            info = entry.lstat()
        except FileNotFoundError:
            return path
        linked = getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
        kind = stat.S_ISDIR if entry != path or directory else stat.S_ISREG
        if linked or not kind(info.st_mode):
            raise ValueError(f"路径含链接或条目类型错误：{entry}")
    return path


def read_current(path):
    checked(path)
    try:
        return path.read_bytes()
    except FileNotFoundError:
        return None


def read_manifest(path):
    hashes = json.loads(checked(path).read_bytes(), object_pairs_hook=manifest_pairs)
    if not isinstance(hashes, dict) or not hashes:
        raise ValueError(f"需要平铺的 SHA-256 文件清单：{path}")
    return hashes


def template_files():
    assets = SKILL / "assets"
    template = checked(assets / "template", directory=True)
    hashes = read_manifest(assets / "manifest.json")
    files, _ = _installer["inventory"](template)
    _installer["check_file_list"](files, hashes)
    missing = (_installer["REQUIRED"] | GUIDES | {VERSION}).difference(hashes)
    if missing:
        raise ValueError(f"模板缺少 {min(missing)}")
    result = {}
    for key, path in files.items():
        data = checked(path).read_bytes()
        if sha256(data) != hashes[key]:
            raise ValueError(f"模板 SHA-256 校验失败：{key}")
        if owned(key):
            result[key] = data
    return result


def released_baseline(version):
    folder = SKILL / "assets/baselines"
    index = read_manifest(folder / "index.json")
    if version not in index:
        raise ValueError(f"技能包没有已发布版本 {version} 的基线，无法核对本地修改")
    path = folder / f"{version}.json"
    data = checked(path).read_bytes()
    if sha256(data) != index[version]:
        raise ValueError(f"{version} 基线 SHA-256 校验失败")
    hashes = json.loads(data, object_pairs_hook=manifest_pairs)
    if not isinstance(hashes, dict) or VERSION not in hashes:
        raise ValueError(f"{version} 基线缺少 {VERSION}")
    return hashes


def versions(data):
    if data is None:
        raise ValueError(f"所选目录缺少 {VERSION}")
    lines = data.decode("utf-8-sig").splitlines()

    def field(name, pattern):
        prefix = re.compile(rf"^-\s+{name}\s*[：:]\s*")
        values = [prefix.sub("", line).strip() for line in lines if prefix.match(line)]
        if len(values) != 1 or not re.fullmatch(pattern, values[0], re.ASCII):
            raise ValueError(f"{VERSION} 的「{name}」缺失、重复或无效")
        return values[0]

    number = r"(?:0|[1-9][0-9]*)"
    return field("工具版本", rf"{number}\.{number}\.{number}"), field("数据格式版本", number)


@dataclass
class Change:
    key: str
    before: Optional[bytes]
    after: bytes


def plan(project, incoming):
    old = read_current(project / VERSION)
    version, schema = versions(old)
    target, target_schema = versions(incoming[VERSION])
    print(f"项目工具版本 {version} → 模板 {target}（数据格式 {schema} → {target_schema}）")
    if schema != target_schema:
        raise ValueError("数据格式版本不兼容，需要单独迁移")
    if tuple(map(int, version.split("."))) > tuple(map(int, target.split("."))):
        raise ValueError("项目版本较新，拒绝降级")
    if version == target:
        for key, data in sorted(incoming.items()):
            if read_current(project / key) != data:
                print(f"保留本地差异　{key}")
        print("已是同一版本，无需升级")
        return version, []
    baseline = released_baseline(version)
    changes, conflicts = [], []
    # Commit the version marker only after all other tool files are installed.
    for key in sorted(incoming, key=lambda k: (k == VERSION, k)):
        before = old if key == VERSION else read_current(project / key)
        after = incoming[key]
        if before == after:
            continue
        previous = baseline.get(key)
        local = sha256(before) if before is not None else None
        if previous == local:
            changes.append(Change(key, before, after))
            print(f"{'新增' if before is None else '更新'}　{key}")
        elif previous == sha256(after):
            print(f"保留本地{'删除' if before is None else '修改'}　{key}")
        else:
            conflicts.append(key)
    if conflicts:
        raise ValueError("本地改动与新版冲突。请先另存个人修改，将下列文件恢复为旧版或新版官方内容后重试：\n"
                         + "\n".join(conflicts))
    return version, changes


@contextmanager
def update_lock(project):
    folder = checked(project / BACKUPS, directory=True)
    folder.mkdir(exist_ok=True)
    path = checked(folder / ".升级锁")
    # The OS releases the lock after a crash. Keep its inode stable for other callers.
    with path.open("a+b") as stream:
        try:
            if os.name == "nt":
                import msvcrt
                stream.seek(0)
                msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            raise ValueError("另一个升级正在进行，请稍后重试") from exc
        yield folder


def replace_file(path, expected, data):
    """Publish a complete file, preserving mode and refusing stale inputs."""
    if read_current(path) != expected:
        raise ValueError(f"文件已变动：{path}")
    stream = tempfile.NamedTemporaryFile(dir=path.parent, prefix=".upgrade-", delete=False)
    temp = Path(stream.name)
    try:
        with stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        if expected is not None:
            temp.chmod(stat.S_IMODE(checked(path).stat().st_mode))
        if read_current(path) != expected:
            raise ValueError(f"文件已变动：{path}")
        if expected is None and os.name == "nt":
            temp.rename(path)  # Windows rename fails if a concurrent save took the name.
        elif expected is None:
            os.link(temp, path)  # Atomic create; never replace a concurrent author's file.
        else:
            os.replace(temp, path)
    finally:
        checked(temp).unlink(missing_ok=True)


def apply_changes(project, version, changes, folder):
    backup = Path(tempfile.mkdtemp(dir=folder, prefix=f"v{version}-"))
    report = {}
    for change in changes:
        path = project / change.key
        if read_current(path) != change.before:
            raise ValueError(f"备份前文件已变动：{path}")
        digest = None
        if change.before is not None:
            original = checked(backup / change.key)
            original.parent.mkdir(parents=True, exist_ok=True)
            with original.open("xb") as stream:
                stream.write(change.before)
            if original.read_bytes() != change.before:
                raise ValueError(f"备份校验失败：{original}")
            digest = sha256(change.before)
        report[change.key] = {"before": digest, "after": sha256(change.after)}
    with checked(backup / "恢复清单.json").open("x", encoding="utf-8") as stream:
        json.dump(report, stream, ensure_ascii=False, indent=2)
    print(f"升级备份：{backup}（恢复清单中 before 为空表示升级时新增）", flush=True)

    published, created = [], []
    try:
        for change in changes:
            path = checked(project / change.key)
            for directory in reversed(path.relative_to(project).parents):
                dest = checked(project / directory, directory=True)
                if not dest.exists():
                    dest.mkdir()
                    created.append(dest)
            replace_file(path, change.before, change.after)
            published.append(change)
        for change in published:
            if read_current(project / change.key) != change.after:
                raise ValueError(f"写入后校验失败：{change.key}")
    except BaseException:
        errors = []
        for change in reversed(published):
            try:
                path = checked(project / change.key)
                if change.before is None:
                    if read_current(path) != change.after:
                        raise ValueError(f"保留升级期间的修改：{path}")
                    path.unlink()
                else:
                    replace_file(path, change.after, change.before)
            except (ValueError, OSError) as exc:
                errors.append(str(exc))
        for directory in reversed(created):
            try:
                checked(directory, directory=True).rmdir()
            except OSError:
                pass  # Concurrent files may now occupy a directory we added.
            except ValueError as exc:
                errors.append(str(exc))
        if errors:
            raise ValueError(f"部分文件需手动恢复，备份：{backup}\n" + "\n".join(errors))
        print("已回滚本次写入", file=sys.stderr)
        raise


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", required=True, metavar="PATH", help="要检查的已有项目目录")
    parser.add_argument("--apply", action="store_true", help="备份并实际升级，默认只检查")
    args = parser.parse_args(argv)
    try:
        project = checked(Path(args.project).expanduser().absolute(), directory=True).resolve(strict=True)
        if not args.project.strip() or project == SKILL or SKILL in project.parents or project in SKILL.parents:
            raise ValueError("请选择技能包外的独立作品目录")
        incoming = template_files()
        version, changes = plan(project, incoming)
        if changes and args.apply:
            with update_lock(project) as folder:
                apply_changes(project, version, changes, folder)
            print("工具升级完成")
        elif changes:
            print("以上为检查结果。要实际升级，请加 --apply")
    except (OSError, ValueError, RuntimeError) as exc:
        print(f"升级失败：{exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

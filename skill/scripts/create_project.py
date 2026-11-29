"""从当前技能包创建可编辑的剧本项目。需要 Python 3.9 或以上。"""
import argparse
import errno
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unicodedata


SKILL = Path(__file__).resolve().parents[1]
CONFIG = "设定/项目配置.md"
STUDIO = "_工具/脚本/studio.py"
DEFAULT = "未命名剧本"
REQUIRED = {CONFIG, STUDIO, "00_先读我.md", "进度.md", "_工具/提示词/阶段1_立项与设定.md"}
DEVICE = re.compile(r"(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[1-9¹²³])", re.ASCII | re.I)


def nfc(text):
    return unicodedata.normalize("NFC", text)


def valid_component(text):
    return (bool(text.strip()) and not text.endswith((".", " "))
            and not any(c in '<>:"/\\|?*' for c in text)
            and not DEVICE.fullmatch(text.partition(".")[0].rstrip(" "))
            and all(unicodedata.category(c) not in ("Cc", "Cs", "Zl", "Zp") for c in text))


def author_folder(raw):
    if not raw:
        raise ValueError("请选择保存作品的父目录")
    path = Path(raw).expanduser().absolute()
    if not path.is_dir():
        # Linux 上解压或挂载的目录可能保留 macOS 的分解拼写。
        current = Path(path.anchor)
        for part in path.parts[1:]:
            child = current / part
            if not child.is_dir():
                matches = [p for p in current.iterdir() if nfc(p.name) == nfc(part) and p.is_dir()]
                if len(matches) != 1:
                    raise ValueError(f"无法定位作品目录「{raw}」，请选择当前环境中已有的文件夹")
                child = matches[0]
            current = child
        path = current
    path = path.resolve(strict=True)
    if any(p.samefile(SKILL) for p in (path, *path.parents)):
        raise ValueError("作品目录在技能包内，请选择技能包外的文件夹")
    return path


def manifest_pairs(pairs):
    result = {}
    for key, digest in pairs:
        key = nfc(key)
        if (key in result or not all(valid_component(p) for p in key.split("/"))
                or not isinstance(digest, str) or not re.fullmatch("[0-9a-fA-F]{64}", digest)):
            raise ValueError(f"模板清单条目无效或重名：{key}")
        result[key] = digest.lower()
    return result


def inventory(root):
    files, dirs = {}, set()

    def visit(directory):
        for path in directory.iterdir():
            if path.name == ".DS_Store" and not path.is_symlink() and path.is_file():
                continue
            key = nfc(path.relative_to(root).as_posix())
            if (path.is_symlink() or not valid_component(path.name)
                    or key in files or key in dirs):
                raise ValueError(f"模板路径含链接、非法字符或重名：{key}")
            if path.is_dir():
                dirs.add(key)
                visit(path)
            elif path.is_file():
                files[key] = path
            else:
                raise ValueError(f"模板条目不是普通文件或目录：{key}")

    visit(root)
    return files, dirs


def titled_config(data, name):
    raw = data.decode("utf-8")
    rev = re.match(r"\ufeff?【校验:CONFIG-r([0-9]+)】[ \t]*(?=\r?$)", raw, re.MULTILINE)
    if not rev:
        raise ValueError(f"{CONFIG} 首行缺少 CONFIG 修订号")
    raw = raw[:rev.start(1)] + str(int(rev[1]) + 1) + raw[rev.end(1):]
    raw, count = re.subn(r"^(-[ \t]+剧名[：:][ \t]*)[^\r\n]*", lambda m: m[1] + name,
                         raw, flags=re.MULTILINE)
    if count != 1:
        raise ValueError(f"{CONFIG} 应当只有一个剧名字段")
    return raw.encode("utf-8")


def check_file_list(files, hashes):
    difference = files.keys() ^ hashes.keys()
    if difference:
        raise ValueError(f"文件列表与模板清单不一致：{min(difference)}")


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def prepare(stage, name):
    assets = SKILL / "assets"
    template, manifest = assets / "template", assets / "manifest.json"
    if any(p.is_symlink() for p in (assets, template, manifest)):
        raise ValueError("技能包资源路径含符号链接")
    if not template.is_dir() or not manifest.is_file():
        raise ValueError("技能包缺少 assets/template 或 assets/manifest.json，请检查安装包")
    hashes = json.loads(manifest.read_text(encoding="utf-8"), object_pairs_hook=manifest_pairs)
    if not isinstance(hashes, dict):
        raise ValueError("模板清单应为文件路径到 SHA-256 的字典")
    missing = REQUIRED.difference(hashes)
    if missing:
        raise ValueError(f"模板清单缺少启动文件：{min(missing)}")
    files, dirs = inventory(template)
    check_file_list(files, hashes)
    for key in sorted(dirs):
        (stage / key).mkdir()
    for key, source in files.items():
        data = source.read_bytes()
        if sha256(data) != hashes[key]:
            raise ValueError(f"模板 SHA-256 校验失败：{key}")
        if key == CONFIG and name is not None:
            data = titled_config(data, name)
            hashes[key] = sha256(data)
        # 不继承只读技能挂载的权限、扩展属性或时间戳。
        with (stage / key).open("xb") as output:
            output.write(data)

    def verify():
        written, written_dirs = inventory(stage)
        check_file_list(written, hashes)
        if written_dirs != dirs:
            raise ValueError("写入后的目录结构与模板不一致")
        for key, path in written.items():
            if sha256(path.read_bytes()) != hashes[key]:
                raise ValueError(f"写入后 SHA-256 校验失败：{key}")

    verify()
    status = subprocess.run([sys.executable, "-I", "-B", STUDIO, "status"], cwd=stage,
                            capture_output=True, encoding="utf-8", errors="replace")
    if status.returncode:
        raise ValueError(f"工作台 status 自检失败（退出码 {status.returncode}）{status.stderr.strip()}")
    verify()
    return status.stdout.strip()


def publish(stage, parent, name):
    used = {nfc(p.name) for p in parent.iterdir()}
    number = 1
    while True:
        label = nfc(name or DEFAULT) if number == 1 else f"{DEFAULT}-{number}"
        dest = parent / label
        if label not in used:
            try:
                if os.name == "nt":
                    stage.rename(dest)  # Windows 的 rename 遇到现有目标会失败。
                    return dest
                dest.mkdir()  # POSIX rename 会覆盖空目录，先独占这个名字。
            except FileExistsError:
                pass
            else:
                try:
                    stage.replace(dest)
                except BaseException:
                    try:
                        dest.rmdir()  # 保留预留后由编剧写入的任何内容。
                    except OSError as exc:
                        if exc.errno not in (errno.ENOTEMPTY, errno.EEXIST, errno.ENOENT):
                            raise
                    raise
                return dest
        if name is not None:
            raise ValueError(f"「{label}」已存在，请换一个剧名")
        number += 1


def main(argv=None):
    parser = argparse.ArgumentParser(description="把剧本模板安装到编剧的作品目录")
    parser.add_argument("--parent", required=True, metavar="DIR", help="已有的作品目录")
    parser.add_argument("--name", metavar="NAME", help="剧名，省略时使用未命名剧本并自动避开重名")
    args = parser.parse_args(argv)
    try:
        if args.name is not None and not valid_component(args.name):
            raise ValueError('请换一个可用的剧名。文件夹名不能留空、使用设备保留名、以点或空格结尾，'
                             '或包含控制字符及 <>:"/\\|?*')
        parent = author_folder(args.parent)
        with tempfile.TemporaryDirectory(dir=parent, prefix=".script-studio-") as tmp:
            stage = Path(tmp) / "项目"
            stage.mkdir()
            status = prepare(stage, args.name)
            project = publish(stage, parent, args.name)
    except (OSError, ValueError, RuntimeError) as exc:
        print(f"创建失败：{exc}", file=sys.stderr)
        return 1
    print(f"已创建项目：{project}\n文件校验通过。{status}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

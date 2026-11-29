import hashlib
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import unicodedata
from concurrent.futures import ThreadPoolExecutor

import pytest


REPO = Path(__file__).resolve().parents[1]
INSTALLER = Path("scripts/create_project.py")
CONFIG = "设定/项目配置.md"
STUDIO = "_工具/脚本/studio.py"
DEFAULT = "未命名剧本"


def contents(root):
    return {
        unicodedata.normalize("NFC", p.relative_to(root).as_posix()): p.read_bytes()
        for p in root.rglob("*") if p.is_file()
    }


def manifest(bundle):
    files = contents(bundle / "assets/template")
    hashes = {key: hashlib.sha256(data).hexdigest() for key, data in files.items()}
    (bundle / "assets/manifest.json").write_text(json.dumps(hashes), encoding="utf-8")
    return hashes


@pytest.fixture
def bundle(tmp_path):
    skill = tmp_path / "已安装的技能"
    (skill / "scripts").mkdir(parents=True)
    shutil.copyfile(REPO / "skill" / INSTALLER, skill / INSTALLER)
    template = skill / "assets/template"
    shutil.copytree(REPO / "template", template,
                    ignore=shutil.ignore_patterns("__pycache__", "*.pyc", ".DS_Store"))
    (template / "Cafe\u0301").mkdir()
    (template / "Cafe\u0301" / "原件.bin").write_bytes(b"\xff\x00\r\n")
    (template / "空目录").mkdir()
    manifest(skill)
    return skill


@pytest.fixture
def parent(tmp_path):
    path = tmp_path / "作者's 作品"
    path.mkdir()
    return path


def run(bundle, parent, name=None, *, cwd=None):
    args = [sys.executable, str(bundle / INSTALLER), "--parent", str(parent)]
    if name is not None:
        args += ["--name", name]
    return subprocess.run(args, cwd=cwd, capture_output=True, encoding="utf-8", timeout=30)


def failed(result):
    assert result.returncode != 0, result.stdout
    assert result.stderr and "Traceback" not in result.stderr
    assert not result.stdout


def test_named_project_from_readonly_bundle(bundle, parent):
    template = bundle / "assets/template"
    config = template / CONFIG
    raw = b"\xef\xbb\xbf" + config.read_bytes().replace(b"\n", b"\r\n").replace(b"CONFIG-r1", b"CONFIG-r9")
    config.write_bytes(raw)
    manifest(bundle)
    config.chmod(0o444)
    expected = contents(template)
    name = "海港 Café $(echo 甲) & 夜"
    result = run(bundle, ".", name, cwd=parent)
    assert result.returncode == 0, result.stderr
    project = parent / name
    assert name in result.stdout and "1-1" in result.stdout
    expected[CONFIG] = raw.replace(b"CONFIG-r9", b"CONFIG-r10", 1).replace(
        "- 剧名：\r\n".encode(), f"- 剧名：{name}\r\n".encode(), 1)
    assert contents(project) == expected
    assert (project / "空目录").is_dir()
    assert config.read_bytes() == raw
    assert (project / CONFIG).stat().st_mode & 0o200
    with (project / CONFIG).open("ab") as stream:
        stream.write("作者可编辑".encode())


def test_default_and_explicit_default_collision(bundle, parent):
    (parent / DEFAULT).write_text("作者原稿", encoding="utf-8")
    (parent / f"{DEFAULT}-2").symlink_to(parent / "不存在")
    result = run(bundle, parent)
    assert result.returncode == 0, result.stderr
    assert contents(parent / f"{DEFAULT}-3") == contents(bundle / "assets/template")
    result = run(bundle, parent, DEFAULT)
    failed(result)
    assert "换" in result.stderr or "新名称" in result.stderr
    assert (parent / DEFAULT).read_text(encoding="utf-8") == "作者原稿"
    assert (parent / f"{DEFAULT}-2").is_symlink()


@pytest.mark.parametrize("explicit", [True, False])
def test_concurrent_requests(bundle, parent, explicit):
    names = ["Café", "Cafe\u0301"] * 2 if explicit else [None] * 4
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(lambda name: run(bundle, parent, name), names))
    expected = {"Café"} if explicit else {DEFAULT, *(f"{DEFAULT}-{i}" for i in range(2, 5))}
    assert {unicodedata.normalize("NFC", p.name) for p in parent.iterdir()} == expected
    assert sum(r.returncode == 0 for r in results) == len(expected)
    for result in results:
        if result.returncode:
            failed(result)
            assert "已存在" in result.stderr


def test_existing_decomposed_author_paths(bundle, parent):
    folder = parent / "Cafe\u0301"
    folder.mkdir()
    (folder / "Re\u0301cit").mkdir()
    failed(run(bundle, parent / "Café", "Récit"))
    result = run(bundle, parent / "Café", "第二部")
    assert result.returncode == 0, result.stderr
    assert {unicodedata.normalize("NFC", p.name) for p in folder.iterdir()} == {"Récit", "第二部"}


@pytest.mark.parametrize("name", ["", "  ", ".", "..", "../逃逸", "子/项目", r"..\逃逸",
                                  "/根目录", r"C:\项目", "剧名\n- 集数：9", "CON", "aUx.txt",
                                  "NUL .md", "lpt9", "COM¹.log", "CONOUT$", "结尾.", "结尾 ",
                                  *("甲" + c + "乙" for c in '<>:"|?*')])
def test_invalid_name(bundle, parent, name):
    failed(run(bundle, parent, name))
    assert not list(parent.iterdir())


def test_existing_parent_outside_skill(bundle, parent):
    alias = parent / "别名"
    alias.symlink_to(bundle / "assets/template", target_is_directory=True)
    for invalid in (bundle, alias, parent / "尚未挂载"):
        failed(run(bundle, invalid, "误建"))
        assert not (invalid / "误建").exists()
    assert not (parent / "尚未挂载").exists()


@pytest.mark.parametrize("defect", ["hash", "extra", "missing", "traversal", "duplicate",
                                    "symlink", "config", "status", "changed_by_status"])
def test_failed_install_leaves_author_folder_intact(bundle, parent, defect):
    template = bundle / "assets/template"
    hashes = manifest(bundle)
    recipe = bundle / "assets/manifest.json"
    if defect == "hash":
        (template / CONFIG).write_bytes(b"changed")
    elif defect == "extra":
        (template / "未列入清单").touch()
    elif defect == "missing":
        (template / CONFIG).unlink()
    elif defect == "traversal":
        hashes["../配置"] = hashes.pop(CONFIG)
        recipe.write_text(json.dumps(hashes), encoding="utf-8")
    elif defect == "duplicate":
        hashes["Cafe\u0301/原件.bin"] = hashes["Café/原件.bin"]
        recipe.write_text(json.dumps(hashes), encoding="utf-8")
    elif defect == "symlink":
        (template / "外部").symlink_to(parent, target_is_directory=True)
    elif defect == "config":
        (template / CONFIG).write_text("【校验:CONFIG-r1】\n", encoding="utf-8")
        manifest(bundle)
    elif defect == "status":
        (template / STUDIO).write_text("raise SystemExit(17)\n", encoding="utf-8")
        manifest(bundle)
    elif defect == "changed_by_status":
        (template / STUDIO).write_text(
            "from pathlib import Path\nPath('进度.md').write_bytes(b'')\n", encoding="utf-8")
        manifest(bundle)
    (parent / "已有作品").mkdir()
    result = run(bundle, parent, "新项目")
    failed(result)
    if defect == "status":
        assert "status" in result.stderr and "17" in result.stderr
    if defect == "changed_by_status":
        assert "进度.md" in result.stderr and "SHA-256" in result.stderr
    assert list(parent.iterdir()) == [parent / "已有作品"]


@pytest.mark.parametrize("rel", ["00_先读我.md", "进度.md", "_工具/提示词/阶段1_立项与设定.md"])
def test_missing_startup_asset_even_if_manifest_agrees(bundle, parent, rel):
    (bundle / "assets/template" / rel).unlink()
    manifest(bundle)
    result = run(bundle, parent)
    failed(result)
    assert rel in result.stderr and not list(parent.iterdir())


@pytest.mark.parametrize("author_wrote", [False, True])
def test_publish_failure_preserves_author_files(bundle, parent, monkeypatch, author_wrote):
    main = runpy.run_path(str(bundle / INSTALLER))["main"]

    def failed_replace(stage, dest):
        if author_wrote:
            dest.mkdir(exist_ok=True)
            (dest / "我的笔记").write_bytes(b"keep")
        raise PermissionError("发布被拒绝")

    monkeypatch.setattr(Path, "rename" if os.name == "nt" else "replace", failed_replace)
    assert main(["--parent", str(parent), "--name", "新项目"]) != 0
    if author_wrote:
        assert contents(parent) == {"新项目/我的笔记": b"keep"}
    else:
        assert not list(parent.iterdir())

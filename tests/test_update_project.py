import hashlib
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import zipfile

import pytest


ROOT = Path(__file__).resolve().parents[1]
VERSION = "_工具/版本.md"
PROMPT = "_工具/提示词/写作.md"
SCRIPT = "_工具/脚本/新增/工具.py"
ENTRY = "00_先读我.md"
UPDATER = "scripts/update_project.py"
PROTECTED = ["_工具/指纹.md", "_工具/运行时/锁", "_工具_我的/提示词/写作.md",
             "进度.md", "正文/第001集.md", "设定/项目配置.md"]


def put(root, key, data):
    path = root / key
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return path


def digest(data):
    return hashlib.sha256(data).hexdigest()


def manifest(files):
    return json.dumps({k: digest(v) for k, v in files.items()},
                      ensure_ascii=False, sort_keys=True).encode()


def snapshot(root):
    return {p.relative_to(root).as_posix(): p.read_bytes() if p.is_file() else None
            for p in root.rglob("*")}


def metadata(version, schema=2):
    return f"- 工具版本：{version}\r\n- 数据格式版本：{schema}\r\n".encode()


def baseline(skill, version, raw):
    dest = skill / "assets/baselines"
    index = dest / "index.json"
    hashes = json.loads(index.read_bytes()) if index.is_file() else {}
    hashes[version] = digest(raw)
    put(dest, version + ".json", raw)
    put(dest, "index.json", json.dumps(hashes).encode())


@pytest.fixture
def installation(tmp_path):
    skill, project = tmp_path / "skill", tmp_path / "作者's 项目"
    shutil.copytree(ROOT / "skill/scripts", skill / "scripts", ignore=shutil.ignore_patterns("__pycache__"))
    previous = {
        VERSION: metadata("1.1.0"), ENTRY: b"old entry\n", PROMPT: b"original\n",
        "_工具/脚本/studio.py": b"# studio\n", "_工具/提示词/阶段1_立项与设定.md": b"start\n",
        "AGENTS.md": b"old agent", "CLAUDE.md": b"old claude", "GEMINI.md": b"old gemini",
        **dict.fromkeys(PROTECTED, b"template initial content"),
    }
    latest = {
        **previous, VERSION: metadata("1.2.0"), ENTRY: b"new entry\n", SCRIPT: b"# new\n",
        "AGENTS.md": b"agent", "CLAUDE.md": b"claude", "GEMINI.md": b"gemini",
        **dict.fromkeys(PROTECTED, b"template changed"),
    }
    for key, data in previous.items():
        put(project, key, data)
    for key, data in latest.items():
        put(skill / "assets/template", key, data)
    put(skill / "assets", "manifest.json", manifest(latest))
    baseline(skill, "1.1.0", manifest(previous))
    return skill, project


def run(skill, project, *args):
    return subprocess.run([sys.executable, "-I", str(skill / UPDATER), "--project", str(project), *args],
                          cwd=skill.parent, capture_output=True, text=True, timeout=30)


def test_preview_then_apply_and_retry(installation):
    skill, project = installation
    for key in PROTECTED + [PROMPT, "_工具/脚本/my_extra.py"]:
        put(project, key, "作者原稿".encode())
    (project / "GEMINI.md").chmod(0o750)
    before = snapshot(project)
    preview = run(skill, project)
    assert preview.returncode == 0, preview.stderr
    assert ENTRY in preview.stdout and "保留本地修改" in preview.stdout
    assert snapshot(project) == before
    applied = run(skill, project, "--apply")
    assert applied.returncode == 0, applied.stderr
    for key in PROTECTED + [PROMPT, "_工具/脚本/my_extra.py"]:
        assert (project / key).read_bytes() == before[key]
    for key in (ENTRY, VERSION, SCRIPT, "AGENTS.md", "CLAUDE.md", "GEMINI.md"):
        assert (project / key).read_bytes() == (skill / "assets/template" / key).read_bytes()
    if os.name != "nt":
        assert (project / "GEMINI.md").stat().st_mode & 0o777 == 0o750
    backup, = (project / "_备份").glob("v1.1.0-*")
    report = json.loads((backup / "恢复清单.json").read_bytes())
    assert report[SCRIPT]["before"] is None
    for key in (ENTRY, VERSION, "AGENTS.md", "CLAUDE.md", "GEMINI.md"):
        assert (backup / key).read_bytes() == before[key]
        assert report[key]["before"] == digest(before[key])
    current = snapshot(project)
    retry = run(skill, project, "--apply")
    assert retry.returncode == 0 and "同一版本" in retry.stdout
    assert snapshot(project) == current


@pytest.mark.parametrize(("version", "schema", "reason"), [
    ("1.10.0", 2, "降级"), ("1.2.0", 3, "不兼容"), ("1.1.0", 1, "不兼容"),
    ("1.0.1", 2, "基线"), ("1.1.bad", 2, "无效"),
])
def test_incompatible_project_is_untouched(installation, version, schema, reason):
    skill, project = installation
    put(project, VERSION, metadata(version, schema))
    before = snapshot(project)
    result = run(skill, project, "--apply")
    assert result.returncode and reason in result.stderr
    assert snapshot(project) == before


def test_same_version_keeps_differences_even_with_apply(installation):
    skill, project = installation
    put(project, VERSION, metadata("1.2.0"))
    before = snapshot(project)
    result = run(skill, project, "--apply")
    assert result.returncode == 0 and ENTRY in result.stdout
    assert snapshot(project) == before


@pytest.mark.parametrize("kind", ["edit", "deletion", "collision"])
def test_conflict_prevents_entire_upgrade(installation, kind):
    skill, project = installation
    if kind == "deletion":
        (project / ENTRY).unlink()
    else:
        put(project, SCRIPT if kind == "collision" else ENTRY, b"user change")
    before = snapshot(project)
    result = run(skill, project, "--apply")
    assert result.returncode and "冲突" in result.stderr
    assert snapshot(project) == before


def test_preserve_local_deletion_when_upstream_is_unchanged(installation):
    skill, project = installation
    (project / PROMPT).unlink()
    result = run(skill, project, "--apply")
    assert result.returncode == 0 and "保留本地删除" in result.stdout
    assert not (project / PROMPT).exists()


@pytest.mark.parametrize("rel", [ENTRY, "_工具", "_工具/脚本", "_备份", "_备份/.升级锁"])
def test_symlink_in_write_path(installation, tmp_path, rel):
    skill, project = installation
    path = project / rel
    external = tmp_path / "外部"
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        path.rename(external)
    path.symlink_to(external, target_is_directory=rel in {"_工具", "_工具/脚本", "_备份"})
    expected = snapshot(external) if external.is_dir() else None
    result = run(skill, project, "--apply")
    assert result.returncode and "链接" in result.stderr
    assert path.is_symlink() and (project / VERSION).read_bytes() == metadata("1.1.0")
    if expected is not None:
        assert snapshot(external) == expected
    elif external.is_file():
        assert external.read_bytes() == b"old entry\n"
    else:
        assert not external.exists()


def test_project_root_link_or_skill_target(installation, tmp_path):
    skill, project = installation
    alias = tmp_path / "alias"
    alias.symlink_to(project.parent, target_is_directory=True)
    for target in [alias / project.name, skill / "assets/template", tmp_path / "missing"]:
        assert run(skill, target, "--apply").returncode
    assert not (project / "_备份").exists()


@pytest.mark.parametrize("bad", ["asset", "manifest", "history", "link", "history-link"])
def test_bad_package_rejected_before_writes(installation, bad):
    skill, project = installation
    assets = skill / "assets"
    if bad == "asset":
        put(assets / "template", "正文/第001集.md", b"x")
    elif bad == "manifest":
        put(assets, "manifest.json", json.dumps({"../escape": "2" * 64}).encode())
    elif bad == "history":
        put(assets / "baselines", "1.1.0.json", b"{}")
    else:
        path = assets / ("template" if bad == "link" else "baselines")
        path.rename(skill / "redirect")
        path.symlink_to(skill / "redirect", target_is_directory=True)
    before = snapshot(project)
    result = run(skill, project, "--apply")
    assert result.returncode and "Traceback" not in result.stderr
    assert snapshot(project) == before


@pytest.mark.parametrize("edited_during_apply", [False, True])
def test_late_write_failure_rolls_back(installation, monkeypatch, edited_during_apply):
    skill, project = installation
    main = runpy.run_path(str(skill / UPDATER))["main"]
    replace = os.replace

    def fail_version(src, dst):
        if dst == project / VERSION:
            if edited_during_apply:
                (project / ENTRY).write_bytes(b"saved during apply")
            raise PermissionError("version write failed")
        return replace(src, dst)

    monkeypatch.setattr(os, "replace", fail_version)
    before = snapshot(project)
    assert main(["--project", str(project), "--apply"]) != 0
    if edited_during_apply:
        before[ENTRY] = b"saved during apply"
    assert {k: v for k, v in snapshot(project).items() if k.split("/")[0] != "_备份"} == before
    backup, = (project / "_备份").glob("v1.1.0-*")
    assert (backup / ENTRY).read_bytes() == b"old entry\n"


def test_new_exact_copy_upgrades_with_next_bundles_published_baseline(tmp_path):
    # Make two independent packages, following the same archival step as a release manager.
    source = tmp_path / "checkout"
    for name in ("template", "skill", "releases"):
        shutil.copytree(ROOT / name, source / name, ignore=shutil.ignore_patterns("__pycache__"))
    template = source / "template"
    put(template, VERSION, metadata("1.2.0"))
    builder = runpy.run_path(str(ROOT / "scripts/build_skill.py"))
    pins = builder["RELEASE_MANIFESTS"]
    pins["1.2.0"] = None

    def package(version):
        archive = tmp_path / f"{version}.zip"
        builder["build_skill"](source, archive)
        with zipfile.ZipFile(archive) as release:
            release.extractall(tmp_path / version)
        return tmp_path / version / "script-studio"

    first = package("1.2.0")
    subprocess.run([sys.executable, str(first / "scripts/create_project.py"), "--parent", str(tmp_path)],
                   check=True)
    project = tmp_path / "未命名剧本"
    assert snapshot(project) == snapshot(first / "assets/template")
    published = (first / "assets/manifest.json").read_bytes()
    put(source, "releases/manifests/1.2.0.json", published)
    pins.update({"1.2.0": digest(published), "1.2.1": None})
    put(template, VERSION, metadata("1.2.1"))
    put(template, ENTRY, b"next release\n")
    result = run(package("1.2.1"), project, "--apply")
    assert result.returncode == 0, result.stderr
    assert (project / ENTRY).read_bytes() == b"next release\n"
    assert (project / VERSION).read_bytes() == metadata("1.2.1")

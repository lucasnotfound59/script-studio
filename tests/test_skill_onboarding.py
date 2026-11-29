"""从同一份分发 ZIP 启动两次互相独立的创作任务。"""
from pathlib import Path
import subprocess
import sys
import zipfile


ROOT = Path(__file__).resolve().parents[1]


def test_build_once_create_twice_outside_source_tree(tmp_path):
    archive = tmp_path / "剧本工作台.zip"
    subprocess.run([sys.executable, str(ROOT / "scripts/build_skill.py"), "--output", str(archive)], check=True)
    tools_dir = tmp_path / "工具"
    with zipfile.ZipFile(archive) as package:
        package.extractall(tools_dir)
    skill = tools_dir / "script-studio"
    assert "新建剧本" in (skill / "SKILL.md").read_text(encoding="utf-8")
    writer = tmp_path / "我的作品"
    writer.mkdir()
    create = [sys.executable, str(skill / "scripts/create_project.py"), "--parent", str(writer)]
    first = subprocess.run(create, cwd=writer, capture_output=True, text=True)
    assert first.returncode == 0, first.stderr
    initial_project, = writer.iterdir()
    assert (initial_project / "00_先读我.md").is_file()
    progress = initial_project / "进度.md"
    progress.write_text(progress.read_text(encoding="utf-8") + "\n编剧的工作备注\n", encoding="utf-8")
    previous = progress.read_bytes()
    # A fresh process and working directory, same installed bundle.
    second = subprocess.run(create + ["--name", "雾港"], cwd=tmp_path, capture_output=True, text=True)
    assert second.returncode == 0, second.stderr
    named = writer / "雾港"
    assert "雾港" in (named / "设定/项目配置.md").read_text(encoding="utf-8")
    assert progress.read_bytes() == previous
    for project in (initial_project, named):
        status = subprocess.run([sys.executable, "_工具/脚本/studio.py", "status"],
                                cwd=project, check=True, capture_output=True, text=True)
        assert "1-1" in status.stdout and "立项与设定" in status.stdout
    conflict = subprocess.run(create + ["--name", "雾港"], cwd=tmp_path, capture_output=True)
    assert conflict.returncode != 0 and len(list(writer.iterdir())) == 2


def test_finder_metadata_inside_unpacked_template_does_not_ship_to_project(tmp_path):
    archive = tmp_path / "skill.zip"
    subprocess.run([sys.executable, str(ROOT / "scripts/build_skill.py"), "--output", str(archive)], check=True)
    with zipfile.ZipFile(archive) as package:
        package.extractall(tmp_path)
    bundle = tmp_path / "script-studio"
    (bundle / "assets/template/设定/.DS_Store").write_bytes(b"Finder metadata")
    subprocess.run([sys.executable, str(bundle / "scripts/create_project.py"), "--parent", str(tmp_path),
                    "--name", "试读"], check=True)
    project = tmp_path / "试读"
    assert not (project / "设定/.DS_Store").exists()
    subprocess.run([sys.executable, str(bundle / "scripts/update_project.py"), "--project", str(project)], check=True)

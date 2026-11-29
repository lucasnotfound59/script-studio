"""The downloadable blank project: unzip, rename, open in an assistant, say 开始."""
import hashlib
import json
from pathlib import Path
import runpy
import subprocess
import sys
import zipfile

ROOT = Path(__file__).resolve().parents[1]
FOLDER = "空白剧本/"
UTF8_FLAG = 0x800


def build(tmp_path, name="blank.zip"):
    output = tmp_path / name
    subprocess.run([sys.executable, "scripts/build_blank.py", "--output", str(output)],
                   cwd=ROOT, check=True, capture_output=True)
    return output


def skill_template(tmp_path):
    skill = runpy.run_path(str(ROOT / "scripts/build_skill.py"))["build_skill"]
    output = tmp_path / "skill.zip"
    skill(ROOT, output)
    with zipfile.ZipFile(output) as archive:
        return json.loads(archive.read("script-studio/assets/manifest.json"))


def test_blank_zip_is_the_template_in_one_named_folder(tmp_path):
    blank = build(tmp_path)
    expected = skill_template(tmp_path)
    with zipfile.ZipFile(blank) as archive:
        entries = archive.infolist()
        assert all(e.filename.startswith(FOLDER) for e in entries)
        files = {e.filename[len(FOLDER):]: hashlib.sha256(archive.read(e)).hexdigest()
                 for e in entries if not e.is_dir()}
        assert files == expected
        assert all(e.flag_bits & UTF8_FLAG for e in entries if not e.filename.isascii())


def test_blank_zip_is_reproducible(tmp_path):
    assert build(tmp_path, "a.zip").read_bytes() == build(tmp_path, "b.zip").read_bytes()


def test_unzipped_and_renamed_folder_starts_at_project_setup(tmp_path):
    blank = build(tmp_path)
    works = tmp_path / "作品"
    with zipfile.ZipFile(blank) as archive:
        archive.extractall(works)
    project = works / "我的新剧"
    (works / FOLDER.rstrip("/")).rename(project)
    status = subprocess.run([sys.executable, "_工具/脚本/studio.py", "status"], cwd=project,
                            capture_output=True, text=True, check=True)
    assert "1-1" in status.stdout
    assert '说"开始"' in (project / "进度.md").read_text(encoding="utf-8")
    for pointer in ("AGENTS.md", "CLAUDE.md", "GEMINI.md"):
        assert "00_先读我.md" in (project / pointer).read_text(encoding="utf-8")


def test_blank_project_is_recognised_by_the_project_upgrader(tmp_path):
    blank = build(tmp_path)
    works = tmp_path / "作品"
    with zipfile.ZipFile(blank) as archive:
        archive.extractall(works)
    skill_template(tmp_path)
    skill = tmp_path / "skill"
    with zipfile.ZipFile(tmp_path / "skill.zip") as archive:
        archive.extractall(skill)
    preview = subprocess.run(
        [sys.executable, str(skill / "script-studio/scripts/update_project.py"),
         "--project", str(works / FOLDER.rstrip("/"))],
        capture_output=True, text=True)
    assert preview.returncode == 0, preview.stderr
    assert "无需升级" in preview.stdout

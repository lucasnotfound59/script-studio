"""Exercise the npm tarball without consulting a registry or modifying a real install."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tarfile
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]


def test_npm_and_zip_release_the_same_skill(tmp_path):
    out = tmp_path / "release"
    subprocess.run([sys.executable, "scripts/build_release.py", "--output", str(out)], cwd=ROOT, check=True)
    tar = out / "script-studio-workbench.tgz"
    with tarfile.open(tar) as packed, ZipFile(out / "script-studio.zip") as zipped:
        members = {m.name for m in packed.getmembers() if m.isfile()}
        for name in members:
            assert name in {"package/README.md", "package/package.json"} or name.startswith(
                ("package/bin/", "package/skill-bundle/"))
        meta = json.load(packed.extractfile("package/package.json"))
        assert json.load(packed.extractfile("package/skill-bundle/release.json"))["version"] == meta["version"]
        for entry in zipped.infolist():
            if not entry.is_dir():
                relative = entry.filename.split("/", 1)[1]
                assert packed.extractfile("package/skill-bundle/" + relative).read() == zipped.read(entry)
    assets = (out / "SHA256SUMS").read_text().splitlines()
    assert {line[66:] for line in assets} == {"script-studio.zip", tar.name}
    for line in assets:
        assert hashlib.sha256((out / line[66:]).read_bytes()).hexdigest() == line[:64]
    work = tmp_path / "作品"
    work.mkdir()
    cmd = ["npm", "exec", "--yes", "--offline", "--ignore-scripts", "--cache", str(tmp_path / "cache"),
           "--package", str(tar), "--", "script-studio"]
    for _ in range(2):
        result = subprocess.run(cmd + ["install"], cwd=work, capture_output=True, text=True)
        assert result.returncode == 0, result.stderr
    assert (work / "script-studio/SKILL.md").is_file()
    subprocess.run([sys.executable, str(work / "script-studio/scripts/create_project.py"),
                    "--parent", str(work), "--name", "雨夜"], check=True)
    result = subprocess.run([sys.executable, "_工具/脚本/studio.py", "status"], cwd=work / "雨夜",
                            check=True, capture_output=True, text=True)
    assert "1-1" in result.stdout

import json
from pathlib import Path
import shutil
import subprocess
import sys
import zipfile

import pytest


ROOT = Path(__file__).resolve().parents[1]
BUILDER = Path("scripts/build_work_plugin.py")
SKILL_ZIP = Path("dist/script-studio.zip")
PLUGIN_ZIP = Path("dist/script-studio-work-plugin.zip")
WEBSITE = "https://github.com/lucasnotfound59/script-studio"


@pytest.fixture
def release(tmp_path):
    root = tmp_path / "checkout"
    (root / "scripts").mkdir(parents=True)
    (root / "dist").mkdir()
    shutil.copyfile(ROOT / BUILDER, root / BUILDER)
    subprocess.run([sys.executable, str(ROOT / "scripts/build_skill.py"), "--output",
                    str(root / SKILL_ZIP)], check=True, capture_output=True)
    version = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
    (root / "package.json").write_text(
        json.dumps({"name": "@example/other-name", "version": version}),
        encoding="utf-8",
    )
    return root


def build(root, *args, check=True):
    return subprocess.run(
        [sys.executable, str(root / BUILDER), *args], cwd=root.parent,
        capture_output=True, text=True, check=check,
    )


def test_portable_listing_and_embedded_skill(release, tmp_path):
    build(release)
    with zipfile.ZipFile(release / PLUGIN_ZIP) as plugin, zipfile.ZipFile(release / SKILL_ZIP) as skill:
        assert plugin.testzip() is None
        assert plugin.namelist() == sorted(["plugin.json", *("skills/" + n for n in skill.namelist())])
        assert [n for n in plugin.namelist() if n.endswith("/SKILL.md")] == [
            "skills/script-studio/SKILL.md"
        ]
        assert "skills/script-studio/scripts/update_project.py" in plugin.namelist()
        for entry in skill.infolist():
            assert plugin.read("skills/" + entry.filename) == skill.read(entry)
        manifest = json.loads(plugin.read("plugin.json"))
        assert set(manifest) == {"$schema", "name", "version", "extensions"}
        assert manifest["$schema"] == "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json"
        assert manifest["name"] == "script-studio"
        assert manifest["version"] == json.loads((release / "package.json").read_text())["version"]
        assert set(manifest["extensions"]) == {"com.openai"}
        openai = manifest["extensions"]["com.openai"]
        assert set(openai) == {"interface"}
        listing = openai["interface"]
        assert set(listing) == {"displayName", "category", "defaultPrompt", "websiteURL", "supportURL"}
        assert listing["displayName"] == "Script Studio"
        assert listing["category"] == "Creativity"
        assert (listing["websiteURL"], listing["supportURL"]) == (WEBSITE, WEBSITE + "/issues")
        prompts = listing["defaultPrompt"]
        assert 1 <= len(prompts) <= 3
        assert len({" ".join(p.split()) for p in prompts}) == len(prompts)
        assert all(p.strip() and len(p) <= 128 and p.splitlines() == [p] for p in prompts)
        assert any("新建剧本" in p for p in prompts) and any("检查更新" in p for p in prompts)
        plugin.extractall(tmp_path / "unpacked")

    # Exercise the packaged entry point with its own relative assets.
    installer = tmp_path / "unpacked/skills/script-studio/scripts/create_project.py"
    subprocess.run([sys.executable, str(installer), "--parent", str(tmp_path), "--name", "雾港"],
                   cwd=tmp_path, check=True, capture_output=True)
    assert (tmp_path / "雾港/00_先读我.md").is_file()
    assert "雾港" in (tmp_path / "雾港/设定/项目配置.md").read_text(encoding="utf-8")
    second = tmp_path / "second.zip"
    build(release, "--output", second)
    assert second.read_bytes() == (release / PLUGIN_ZIP).read_bytes()


@pytest.mark.parametrize(("version", "error"), [
    (None, "valid semantic version"),
    ("v1.2.3", "valid semantic version"),
    ("1.2.3-01", "valid semantic version"),
    ("9.8.7-rc.1+work.7", "Rebuild dist/script-studio.zip"),
])
def test_bad_release_version_leaves_previous_archive(release, version, error):
    (release / "package.json").write_text(json.dumps({"version": version}), encoding="utf-8")
    (release / PLUGIN_ZIP).write_bytes(b"previous")
    result = build(release, check=False)
    assert result.returncode and error in result.stderr
    assert (release / PLUGIN_ZIP).read_bytes() == b"previous"


@pytest.mark.parametrize(("path", "error"), [
    (".app.json", "Unexpected skill ZIP path"),
    ("script-studio/../other/SKILL.md", "Unexpected skill ZIP path"),
    ("script-studio/assets/template/unlisted.txt", "SHA-256"),
])
def test_unexpected_input_fails_closed(release, path, error):
    with zipfile.ZipFile(release / SKILL_ZIP, "a") as archive:
        archive.writestr(path, b"unexpected")
    result = build(release, check=False)
    assert result.returncode and error in result.stderr
    assert not (release / PLUGIN_ZIP).exists()

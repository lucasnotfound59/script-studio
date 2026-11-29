import hashlib
import json
import os
from pathlib import Path
import runpy
import shutil
import stat
import subprocess
import sys
import unicodedata
import zipfile

import pytest


ROOT = Path(__file__).resolve().parents[1]
BUILDER = ROOT / "scripts/build_skill.py"
PREFIX = "script-studio/"
TEMPLATE = PREFIX + "assets/template/"
MANIFEST = PREFIX + "assets/manifest.json"
BASELINES = PREFIX + "assets/baselines/"
RELEASED = Path("releases/manifests/1.1.0.json")
VERSION = "_工具/版本.md"


def put(root, rel, data):
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return path


@pytest.fixture
def repo(tmp_path):
    root = tmp_path / "checkout"
    (root / "scripts").mkdir(parents=True)
    shutil.copyfile(BUILDER, root / "scripts/build_skill.py")
    put(root, "skill/SKILL.md", b"# Skill\n")
    put(root, "skill/scripts/create_project.py", b"# installer\n")
    put(root, "skill/scripts/update_project.py", b"# updater\n")
    put(root, RELEASED, (ROOT / RELEASED).read_bytes())
    previous = Path("releases/manifests/1.2.0.json")
    put(root, previous, (ROOT / previous).read_bytes())
    put(root, "template/" + VERSION, "- 工具版本：1.2.1\n- 数据格式版本：2\n".encode())
    put(root, "template/设定/秘密.md", "保留原文\r\n".encode())
    put(root, "template/_工具/脚本/studio.py", b"print(123)\n")
    return root


def build(root, *args, check=True):
    # Run from outside the checkout, like a caller invoking the script by path.
    return subprocess.run(
        [sys.executable, str(root / "scripts/build_skill.py"), *args],
        cwd=root.parent, capture_output=True, text=True, check=check,
    )


def test_package_uses_only_canonical_sources(repo):
    put(repo, "skill/assets/template/设定/秘密.md", b"stale template")
    put(repo, "skill/assets/manifest.json", b"stale hashes")
    put(repo, "skill/scripts/unrelated.py", b"unrelated")
    for name in (
        "__pycache__/module.pyc", "nested/bytecode.pyo", ".git/config",
        "__MACOSX/meta", "nested/.DS_Store", "Thumbs.db", ".env.local",
        "nested/private.pem", "credentials.json", "secrets/token.txt", "api_key.txt",
    ):
        put(repo / "template", name, b"omit")
    outside = put(repo, "outside/data.md", b"outside the template")
    (repo / "template/linked-file.md").symlink_to(outside)
    (repo / "template/linked-dir").symlink_to(outside.parent, target_is_directory=True)
    (repo / "template/dangling").symlink_to(repo / "missing")
    put(repo, "template/cafe\u0301/样本.bin", bytes(range(256)))
    (repo / "template/空目录").mkdir()

    build(repo)
    expected = {
        "设定/秘密.md": (repo / "template/设定/秘密.md").read_bytes(),
        "_工具/脚本/studio.py": b"print(123)\n",
        VERSION: (repo / "template" / VERSION).read_bytes(),
        "café/样本.bin": bytes(range(256)),
    }
    with zipfile.ZipFile(repo / "dist/script-studio.zip") as archive:
        names = archive.namelist()
        assert names == sorted([
            PREFIX + "SKILL.md", PREFIX + "scripts/create_project.py",
            PREFIX + "scripts/update_project.py", MANIFEST,
            BASELINES + "1.1.0.json", BASELINES + "1.2.0.json", BASELINES + "index.json",
            TEMPLATE + "空目录/", TEMPLATE + "nested/",
            *(TEMPLATE + rel for rel in expected),
        ])
        assert archive.read(PREFIX + "SKILL.md") == b"# Skill\n"
        assert archive.read(PREFIX + "scripts/create_project.py") == b"# installer\n"
        assert archive.read(PREFIX + "scripts/update_project.py") == b"# updater\n"
        released = archive.read(BASELINES + "1.1.0.json")
        assert released == (repo / RELEASED).read_bytes()
        assert json.loads(archive.read(BASELINES + "index.json")) == {
            "1.1.0": hashlib.sha256(released).hexdigest(),
            "1.2.0": hashlib.sha256((repo / "releases/manifests/1.2.0.json").read_bytes()).hexdigest(),
        }
        assert json.loads(archive.read(MANIFEST).decode("utf-8")) == {
            rel: hashlib.sha256(data).hexdigest() for rel, data in expected.items()
        }
        for rel, data in expected.items():
            assert archive.read(TEMPLATE + rel) == data
        for entry in archive.infolist():
            mode = entry.external_attr >> 16
            assert (stat.S_ISDIR(mode) if entry.is_dir() else stat.S_ISREG(mode))
            assert entry.date_time == (1980, 1, 1, 0, 0, 0)
            assert entry.extra == entry.comment == b""
            if not entry.filename.isascii():
                assert entry.flag_bits & 0x800
        assert archive.testzip() is None


def test_build_is_byte_reproducible(repo, tmp_path, monkeypatch):
    put(repo, "template/cafe\u0301.md", b"name test")
    first = tmp_path / "first.zip"
    build(repo, "--output", first)
    # Recreate the same inputs in a different order and Unicode spelling.
    (repo / "template/cafe\u0301.md").unlink()
    put(repo, "template/café.md", b"name test")
    for path in sorted((repo / "template").rglob("*"), reverse=True):
        if path.is_file():
            data = path.read_bytes()
            path.unlink()
            path.write_bytes(data)
            path.chmod(0o700)
            os.utime(path, (946684800, 946684800))
    monkeypatch.setenv("TZ", "Pacific/Honolulu")
    monkeypatch.setenv("SOURCE_DATE_EPOCH", "1600000000")
    build(repo)
    assert (repo / "dist/script-studio.zip").read_bytes() == first.read_bytes()


@pytest.mark.parametrize("required", [
    "template", "skill", "skill/scripts", "skill/SKILL.md", "skill/scripts/create_project.py",
    "skill/scripts/update_project.py",
    "releases", "releases/manifests", RELEASED,
])
def test_required_symlink_cannot_replace_last_good_build(repo, required):
    build(repo)
    output = repo / "dist/script-studio.zip"
    good = output.read_bytes()
    path = repo / required
    target = repo / "moved-source"
    path.rename(target)
    path.symlink_to(target, target_is_directory=target.is_dir())
    assert build(repo, check=False).returncode != 0
    assert output.read_bytes() == good


def test_release_guard_requires_previous_published_manifest(repo):
    build(repo)
    archive = repo / "dist/script-studio.zip"
    good = archive.read_bytes()
    version = repo / "template" / VERSION
    version.write_bytes(version.read_bytes().replace(b"1.2.1", b"1.2.2"))
    builder = runpy.run_path(str(BUILDER))
    builder["RELEASE_MANIFESTS"].update({"1.2.1": None, "1.2.2": None})
    with pytest.raises(ValueError, match="published 1.2.1 manifest"):
        builder["build_skill"](repo, archive)
    assert archive.read_bytes() == good


def test_release_guard_rejects_altered_historical_manifest(repo):
    with (repo / RELEASED).open("ab") as stream:
        stream.write(b" ")
    result = build(repo, check=False)
    assert result.returncode and "baseline SHA-256 mismatch" in result.stderr


@pytest.mark.parametrize("pem_label", ["PRIVATE KEY", "OPENSSH PRIVATE KEY"])
def test_private_key_under_an_ordinary_name_fails_build(repo, pem_label):
    put(repo, "template/notes.md", f"-----BEGIN {pem_label}-----\n".encode("ascii"))
    result = build(repo, check=False)
    assert result.returncode != 0
    assert "Private key" in result.stderr
    assert not (repo / "dist/script-studio.zip").exists()


@pytest.mark.parametrize(("first", "second"), [
    ("Straße.md", "STRASSE.md"), ("cafe\u0301.md", "café.md"),
])
def test_portability_collision_leaves_no_archive(repo, monkeypatch, first, second):
    # Separate parents keep both spellings even on a normalizing filesystem.
    # Present the two real files as siblings, as a Linux checkout could.
    entries = [put(repo / "one", first, b"first"), put(repo / "two", second, b"second")]
    iterdir = Path.iterdir
    template = repo / "template"

    def list_siblings(path):
        return iter(entries) if path == template else iterdir(path)

    monkeypatch.setattr(Path, "iterdir", list_siblings)
    output = repo / "dist/script-studio.zip"
    with pytest.raises(ValueError, match="Colliding portable filenames"):
        runpy.run_path(str(BUILDER))["build_skill"](repo, output)
    assert not output.exists()


def test_build_from_real_sources(tmp_path):
    output = tmp_path / "standalone.zip"
    build(ROOT, "--output", output)
    with zipfile.ZipFile(output) as archive:
        for rel in ("SKILL.md", "scripts/create_project.py", "scripts/update_project.py"):
            assert archive.read(PREFIX + rel) == (ROOT / "skill" / rel).read_bytes()
        hashes = json.loads(archive.read(MANIFEST))
        assert set(hashes) == {
            entry.filename[len(TEMPLATE):] for entry in archive.infolist()
            if not entry.is_dir() and entry.filename.startswith(TEMPLATE)
        }
        assert {"AGENTS.md", "_工具/脚本/studio.py", "设定/秘密.md"} <= hashes.keys()
        template = ROOT / "template"
        sources = {
            unicodedata.normalize("NFC", path.relative_to(template).as_posix()): path
            for path in template.rglob("*") if path.is_file() and not path.is_symlink()
        }
        for rel, digest in hashes.items():
            assert unicodedata.is_normalized("NFC", rel)
            data = sources[rel].read_bytes()
            assert archive.read(TEMPLATE + rel) == data
            assert digest == hashlib.sha256(data).hexdigest()

"""Build the blank project ZIP, the skill ZIP, an offline npm tarball and integrity checksums."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
from zipfile import ZipFile

from build_blank import ASSET as BLANK_ASSET, build_blank
from build_skill import build_skill

ROOT = Path(__file__).resolve().parents[1]
PACKAGE = "script-studio-workbench"


def build(out):
    meta = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))
    tool = (ROOT / "template/_工具/版本.md").read_text(encoding="utf-8").splitlines()
    if meta["name"] != PACKAGE or f"- 工具版本：{meta['version']}" not in tool:
        raise ValueError("npm 包与模板的名称或版本不一致")
    out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out) as tmp:
        staging = Path(tmp)
        source = staging / "package"
        source.mkdir()
        zip_path = staging / "script-studio.zip"
        build_skill(ROOT, zip_path)
        with ZipFile(zip_path) as archive:
            archive.extractall(staging)
        bundle = source / "skill-bundle"
        (staging / "script-studio").rename(bundle)
        (bundle / "release.json").write_text(
            json.dumps({"name": PACKAGE, "version": meta["version"]}, indent=2) + "\n", encoding="utf-8")
        shutil.copytree(ROOT / "bin", source / "bin")
        for name in ("README.md", "package.json"):
            shutil.copyfile(ROOT / name, source / name)
        entry = source / meta["bin"]["script-studio"]
        if not entry.is_file() or not entry.read_bytes().startswith(b"#!/usr/bin/env node"):
            raise ValueError("缺少 npm 可执行入口")
        result = subprocess.run(
            ["npm", "pack", "--offline", "--ignore-scripts", "--json", "--pack-destination", str(staging),
             "--cache", str(staging / "cache")], cwd=source, check=True, text=True, capture_output=True)
        package = staging / json.loads(result.stdout)[0]["filename"]
        tgz = staging / f"{PACKAGE}.tgz"
        package.rename(tgz)
        # Check what npm actually ships, including files npm may filter.
        with tarfile.open(tgz, "r:gz") as tar:
            paths = {member.name for member in tar.getmembers() if member.isfile()}
            for file in source.rglob("*"):
                if file.is_file():
                    key = "package/" + file.relative_to(source).as_posix()
                    if key not in paths or tar.extractfile(key).read() != file.read_bytes():
                        raise ValueError(f"npm 包内文件缺失或已改变：{key}")
        blank = staging / BLANK_ASSET
        build_blank(ROOT, blank)
        sums = staging / "SHA256SUMS"
        sums.write_text("".join(f"{hashlib.sha256(p.read_bytes()).hexdigest()}  {p.name}\n"
                                for p in (blank, zip_path, tgz)), encoding="utf-8")
        for path in (blank, zip_path, tgz, sums):
            path.replace(out / path.name)
    return meta["version"]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "dist")
    args = parser.parse_args()
    print(f"Release v{build(args.output.resolve())} → {args.output}")

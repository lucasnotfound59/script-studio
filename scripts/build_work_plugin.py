"""Wrap the release skill ZIP as a skills-only ChatGPT Work public plugin draft."""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import re
import stat
from tempfile import TemporaryDirectory
import zipfile


ROOT = Path(__file__).resolve().parents[1]
NAME = "script-studio"
WEBSITE = "https://github.com/lucasnotfound59/script-studio"
REQUIRED = {"SKILL.md", "scripts/create_project.py", "assets/manifest.json"}
TEMPLATE = "assets/template/"
NUMBER = r"(?:0|[1-9][0-9]*)"
PRERELEASE = rf"(?:{NUMBER}|[0-9]*[A-Za-z-][0-9A-Za-z-]*)"
SEMVER = re.compile(
    rf"{NUMBER}\.{NUMBER}\.{NUMBER}(?:-{PRERELEASE}(?:\.{PRERELEASE})*)?"
    r"(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?"
)


def release_version(package: Path) -> str:
    metadata = json.loads(package.read_text(encoding="utf-8"))
    version = metadata.get("version") if isinstance(metadata, dict) else None
    if not isinstance(version, str) or not SEMVER.fullmatch(version):
        raise ValueError("package.json must contain a valid semantic version")
    return version


def plugin_manifest(version: str) -> bytes:
    manifest = {
        "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
        "name": NAME,
        "version": version,
        "extensions": {"com.openai": {"interface": {
            "displayName": "Script Studio",
            "category": "Creativity",
            "defaultPrompt": [
                "新建剧本。",
                "在我选的作品目录里新建剧本《雾港》，从集数和单集时长开始立项。",
                "检查更新，告诉我当前剧本项目的工具版本。",
            ],
            "websiteURL": WEBSITE,
            "supportURL": WEBSITE + "/issues",
        }}},
    }
    return (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode("utf-8")


def skill_payload(source: Path, version: str) -> dict[str, bytes]:
    members = {}
    hashes = {}
    with zipfile.ZipFile(source) as archive:
        for entry in archive.infolist():
            name = entry.orig_filename
            root, _, rel = name.partition("/")
            parts = rel.removesuffix("/").split("/")
            if (root != NAME or rel in members or "\\" in name
                    or any(ord(c) < 32 for c in name)
                    or any(not p or p.startswith(".") for p in parts)):
                raise ValueError(f"Unexpected skill ZIP path: {name!r}")
            kind = stat.S_IFMT(entry.external_attr >> 16)
            if kind not in (0, stat.S_IFDIR if entry.is_dir() else stat.S_IFREG):
                raise ValueError(f"Unexpected skill ZIP entry type: {name!r}")
            data = archive.read(entry)
            members[rel] = data
            if rel.startswith(TEMPLATE) and not entry.is_dir():
                hashes[rel[len(TEMPLATE):]] = hashlib.sha256(data).hexdigest()
    missing = REQUIRED.difference(members)
    if missing:
        raise ValueError(f"Missing skill files: {', '.join(sorted(missing))}")
    if not hashes or json.loads(members["assets/manifest.json"]) != hashes:
        raise ValueError("Template contents do not match the skill's SHA-256 manifest")
    tool_version = members.get(TEMPLATE + "_工具/版本.md", b"").decode("utf-8")
    if f"- 工具版本：{version}" not in tool_version.splitlines():
        raise ValueError(f"Rebuild dist/script-studio.zip for package.json version {version}")
    return {"skills/" + NAME + "/" + rel: data for rel, data in members.items()}


def build_work_plugin(root: Path, output: Path) -> None:
    package = root / "package.json"
    source = root / "dist/script-studio.zip"
    if output.resolve() in (package.resolve(), source.resolve()):
        raise ValueError("Output must be separate from both release inputs")
    version = release_version(package)
    members = skill_payload(source, version)
    members["plugin.json"] = plugin_manifest(version)
    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output.parent) as staging:
        pending = Path(staging) / "plugin.zip"
        with zipfile.ZipFile(pending, "w") as archive:
            for name, data in sorted(members.items()):
                entry = zipfile.ZipInfo(name)  # Fixed timestamp and stored compression.
                entry.create_system = 3
                if entry.is_dir():
                    entry.external_attr = ((stat.S_IFDIR | 0o755) << 16) | 0x10
                else:
                    entry.external_attr = (stat.S_IFREG | 0o644) << 16
                archive.writestr(entry, data)
        pending.replace(output)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "dist/script-studio-work-plugin.zip")
    args = parser.parse_args()
    try:
        build_work_plugin(ROOT, args.output)
    except (OSError, ValueError, zipfile.BadZipFile) as exc:
        parser.exit(1, f"Build failed: {exc}\n")
    print(args.output)


if __name__ == "__main__":
    main()

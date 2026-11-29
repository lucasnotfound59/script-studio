"""Build dist/script-studio.zip from skill/ and the canonical project template."""
from __future__ import annotations

import argparse
from collections.abc import Iterator
import hashlib
import json
from pathlib import Path
import re
import stat
from tempfile import TemporaryDirectory
import unicodedata
import zipfile


ROOT = Path(__file__).resolve().parents[1]
SKILL_FILES = ("SKILL.md", "scripts/create_project.py", "scripts/update_project.py")
# At each release, reserve its version here. Before building a later release,
# pin the exact assets/manifest.json from its published ZIP in releases/manifests/.
RELEASE_MANIFESTS = {
    "1.1.0": "523ba931ff3aca942dcce15d54a7bb1c675c1b5450d10a543e2e288352e74265",
    "1.2.0": "a21be7523946da4d7125dc0627c4917a0d03eb32e5c8fce5bc829605ae19f046",
    "1.2.1": "4810899f1e84d0c5002d82d944674f6100911a38670b966011942783ab55d3a9",
    "1.2.2": "e7983c4a6349c307458ca5e0b8fb1767d34fb19bc16587e7e28ec816a14cb044",
    "1.2.3": "d753feffdeb7f6e4de040e97c043380228ae9b7176bbc2fe54d90d69828a730b",
    "1.2.4": "06b4aee730449f75709c69b920579c43f73431adcca59823c309e496fd353312",
    "1.2.5": None,
}
PRIVATE_KEY = re.compile(rb"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----")
IGNORED_NAMES = {
    "__macosx", "__pycache__", "thumbs.db", "desktop.ini", "node_modules",
    "id_rsa", "id_dsa", "id_ecdsa", "id_ed25519",
}
IGNORED_SUFFIXES = (
    ".pyc", ".pyo", ".egg-info", ".dist-info", ".swp", ".swo", "~",
    ".pem", ".key", ".p12", ".pfx", ".ppk", ".keystore", ".jks",
)
SECRET_WORDS = {
    "apikey", "credential", "credentials", "env", "password", "passwords",
    "secret", "secrets", "token", "tokens",
}


def excluded(name: str) -> bool:
    name = name.casefold()
    return (
        name.startswith((".", "~$"))
        or name in IGNORED_NAMES
        or name.endswith(IGNORED_SUFFIXES)
        or re.search(r"(?:^|[._ -])api[._ -]key(?:$|[._ -])", name) is not None
        or not SECRET_WORDS.isdisjoint(re.split(r"[._ -]+", name))
    )


def require_directory(path: Path) -> None:
    if not stat.S_ISDIR(path.lstat().st_mode):
        raise ValueError(f"Expected a regular directory: {path}")


def read_source(path: Path) -> bytes:
    if not stat.S_ISREG(path.lstat().st_mode):
        raise ValueError(f"Expected a regular file: {path}")
    data = path.read_bytes()
    if PRIVATE_KEY.search(data):
        raise ValueError(f"Private key found in package source: {path}")
    return data


def template_entries(directory: Path, prefix: str = "") -> Iterator[tuple[str, bytes]]:
    seen = set()
    for path in directory.iterdir():
        name = unicodedata.normalize("NFC", path.name)
        if excluded(name) or path.is_symlink():
            continue
        if "\\" in name or any(ord(c) < 32 for c in name):
            raise ValueError(f"Invalid archive path: {path}")
        folded = name.casefold()
        if folded in seen:
            raise ValueError(f"Colliding portable filenames in {directory}: {name}")
        seen.add(folded)
        rel = prefix + name
        if path.is_dir():
            yield from template_entries(path, rel + "/")
        else:
            yield rel, read_source(path)
    if prefix and not seen:
        yield prefix, b""  # Other directories are implicit in their children's paths.


def release_baselines(root: Path, version_file: bytes) -> dict[str, bytes]:
    versions = re.findall(r"^- 工具版本：[ \t]*([0-9]+\.[0-9]+\.[0-9]+)[ \t]*$",
                          version_file.decode("utf-8-sig").replace("\r\n", "\n"), re.MULTILINE)
    if len(versions) != 1:
        raise ValueError("Missing or ambiguous template tool version")
    version, = versions
    target = tuple(map(int, version.split(".")))
    index = {}
    members = {}
    for release, digest in RELEASE_MANIFESTS.items():
        number = tuple(map(int, release.split(".")))
        if number >= target:
            continue
        if digest is None:
            raise ValueError(f"Pin the published {release} manifest before building {version}")
        directory = root / "releases" / "manifests"
        require_directory(directory.parent)
        require_directory(directory)
        data = read_source(directory / f"{release}.json")
        if hashlib.sha256(data).hexdigest() != digest:
            raise ValueError(f"Published {release} baseline SHA-256 mismatch")
        members[f"assets/baselines/{release}.json"] = data
        index[release] = digest
    if version not in RELEASE_MANIFESTS:
        raise ValueError(f"Register {version} in RELEASE_MANIFESTS before packaging")
    members["assets/baselines/index.json"] = json.dumps(index, sort_keys=True).encode("ascii")
    return members


def build_skill(root: Path, output: Path) -> None:
    skill = root / "skill"
    template = root / "template"
    for directory in (skill, skill / "scripts", template):
        require_directory(directory)
    members = {rel: read_source(skill / rel) for rel in SKILL_FILES}
    hashes = {}
    for rel, data in template_entries(template):
        members["assets/template/" + rel] = data
        if not rel.endswith("/"):
            hashes[rel] = hashlib.sha256(data).hexdigest()
    if not hashes:
        raise ValueError(f"Empty project template: {template}")
    members.update(release_baselines(root, members.get("assets/template/_工具/版本.md", b"")))
    manifest = json.dumps(hashes, ensure_ascii=False, sort_keys=True, indent=2)
    members["assets/manifest.json"] = (manifest + "\n").encode("utf-8")

    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output.parent) as staging:
        pending = Path(staging) / "script-studio.zip"
        # Stored entries reproduce across zlib versions. Set all host-specific
        # metadata explicitly so checkout timestamps and permissions cannot leak in.
        with zipfile.ZipFile(pending, "w", compression=zipfile.ZIP_STORED) as archive:
            for rel, data in sorted(members.items()):
                entry = zipfile.ZipInfo("script-studio/" + rel, (1980, 1, 1, 0, 0, 0))
                entry.create_system = 3  # Unix
                if entry.is_dir():
                    entry.external_attr = ((stat.S_IFDIR | 0o755) << 16) | 0x10
                else:
                    entry.external_attr = (stat.S_IFREG | 0o644) << 16
                archive.writestr(entry, data)
        pending.replace(output)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "dist/script-studio.zip")
    args = parser.parse_args()
    try:
        build_skill(ROOT, args.output)
    except (OSError, ValueError) as exc:
        parser.exit(1, f"Build failed: {exc}\n")
    print(args.output)


if __name__ == "__main__":
    main()

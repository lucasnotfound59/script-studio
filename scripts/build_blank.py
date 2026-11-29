"""Build dist/script-studio-blank.zip: the project template as one ready-to-open folder.

Writers download it, unzip, rename the folder to their show's title, open it in a
desktop assistant and say 开始. No skill installation is involved.
"""
from __future__ import annotations

import argparse
from pathlib import Path
import stat
from tempfile import TemporaryDirectory
import zipfile

from build_skill import require_directory, template_entries

ROOT = Path(__file__).resolve().parents[1]
FOLDER = "空白剧本"
# ASCII asset name: GitHub release downloads keep it intact on every platform.
ASSET = "script-studio-blank.zip"


def build_blank(root: Path, output: Path) -> None:
    template = root / "template"
    require_directory(template)
    members = dict(template_entries(template))
    if not any(not rel.endswith("/") for rel in members):
        raise ValueError(f"Empty project template: {template}")
    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output.parent) as staging:
        pending = Path(staging) / ASSET
        # Same fixed metadata as the skill ZIP so the archive is reproducible.
        with zipfile.ZipFile(pending, "w", compression=zipfile.ZIP_STORED) as archive:
            for rel, data in sorted(members.items()):
                entry = zipfile.ZipInfo(f"{FOLDER}/{rel}", (1980, 1, 1, 0, 0, 0))
                entry.create_system = 3  # Unix
                if entry.is_dir():
                    entry.external_attr = ((stat.S_IFDIR | 0o755) << 16) | 0x10
                else:
                    entry.external_attr = (stat.S_IFREG | 0o644) << 16
                archive.writestr(entry, data)
        pending.replace(output)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "dist" / ASSET)
    args = parser.parse_args()
    try:
        build_blank(ROOT, args.output)
    except (OSError, ValueError) as exc:
        parser.exit(1, f"Build failed: {exc}\n")
    print(args.output)


if __name__ == "__main__":
    main()

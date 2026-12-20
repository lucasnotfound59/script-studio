"""Create Finder installation media and a zip with a sealed app at the root."""
import argparse
from pathlib import Path
import hashlib
import json
import os
import plistlib
import subprocess
import zipfile

import dmgbuild
from build_app import ARCH, check_arch

ROOT = Path(__file__).resolve().parents[2]
WORK = ROOT / ".runtime/packaging"
VERSION = json.loads((ROOT / "package.json").read_bytes())["version"]


def run(*args):
    subprocess.run([str(a) for a in args], check=True)


def check(path):
    run("codesign", "--verify", "--strict", "--deep", path)
    info = plistlib.loads((path / "Contents/Info.plist").read_bytes())
    if info["CFBundleIdentifier"] != "app.inkwell.writing" or info["CFBundleShortVersionString"] != VERSION:
        raise ValueError("Unexpected application identity or version")
    for directory in ("MacOS", "Helpers", "Frameworks"):
        for binary in (path / "Contents" / directory).rglob("*"):
            if binary.is_file():
                check_arch(binary)


def verify_disk(image, app):
    # Use a private, read-only mount. Detach only the volume we created.
    import tempfile
    with tempfile.TemporaryDirectory(prefix="inkwell-check-", dir=WORK) as mount:
        run("hdiutil", "attach", "-nobrowse", "-readonly", "-mountpoint", mount, image)
        try:
            base = Path(mount)
            check(base / app.name)
            if not (base / "Applications").is_symlink() or os.readlink(base / "Applications") != str(Path(os.sep) / "Applications"):
                raise RuntimeError("Missing Applications shortcut")
            if not (base / ".DS_Store").is_file() or not list(base.glob(".background.*")):
                raise RuntimeError("Installer layout missing")
            original = {p.relative_to(app) for p in app.rglob("*") if p.is_file()}
            copied = {p.relative_to(base / app.name) for p in (base / app.name).rglob("*") if p.is_file()}
            if original != copied:
                raise RuntimeError("App resources changed in transit")
            print("PASS read-only mount, installation layout, intact application and signature", flush=True)
        finally:
            run("hdiutil", "detach", mount)


def build(folder):
    app = folder / "Inkwell.app"
    check(app)
    base = folder / ("Inkwell-" + VERSION + "-macOS-" + ARCH)
    archive = Path(str(base) + ".zip")
    image = Path(str(base) + ".dmg")
    if image.exists() or archive.exists():
        raise FileExistsError("Build into a fresh output directory.")
    # Set the UTF-8 flag on Chinese paths and preserve Unix executable bits.
    # Some zip readers otherwise interpret the template paths as CP437.
    with zipfile.ZipFile(archive, "x", compression=zipfile.ZIP_DEFLATED, compresslevel=8) as writer:
        for entry in [app, *sorted(app.rglob("*"))]:
            if entry.is_symlink():
                raise ValueError("Unexpected link in the application bundle")
            writer.write(entry, entry.relative_to(folder).as_posix())
    with zipfile.ZipFile(archive) as reader:
        expected = {p.relative_to(folder).as_posix() for p in app.rglob("*") if p.is_file()}
        actual = {p for p in reader.namelist() if not p.endswith("/")}
        if actual != expected or reader.testzip() is not None:
            raise RuntimeError("Unexpected zip content")
    import tempfile
    with tempfile.TemporaryDirectory(prefix="inkwell-unzip-", dir=WORK) as unpacked:
        run("ditto", "-x", "-k", archive, unpacked)
        copy = Path(unpacked) / app.name
        check(copy)
        if not os.access(copy / "Contents/MacOS/Inkwell", os.X_OK) or not (copy / "Contents/Resources/Support/template/进度.md").is_file():
            raise RuntimeError("Executable permissions or template filename were not preserved")
    print("PASS zip integrity, Apple extraction, executable bits, Chinese filenames and signature", flush=True)
    dmgbuild.build_dmg(str(image), "Inkwell " + VERSION + " Apple Silicon", settings={
        "format": "UDZO", "filesystem": "HFS+", "compression_level": 9, "size": "240M",
        "files": [str(app)], "symlinks": {"Applications": str(Path(os.sep) / "Applications")},
        "background": str(WORK / "Install.png"), "icon": str(WORK / "Inkwell.icns"),
        "default_view": "icon-view", "window_rect": ((150, 135), (660, 400)),
        "icon_size": 120, "text_size": 14, "icon_locations": {"Inkwell.app": (163, 192), "Applications": (497, 192)},
        "show_status_bar": False, "show_toolbar": False, "show_sidebar": False, "show_pathbar": False,
    })
    run("hdiutil", "verify", image)
    verify_disk(image, app)
    checksums = []
    for filename in (image, archive):
        with filename.open("rb") as stream:
            value = hashlib.file_digest(stream, "sha256").hexdigest()
        checksums.append(value + "  " + filename.name)
        print(filename.name, f"{filename.stat().st_size / 1_000_000:.1f} MB", flush=True)
    (folder / "SHA256SUMS").write_text("\n".join(checksums) + "\n", encoding="utf8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--dest", default="artifacts")
    args = parser.parse_args()
    folder = (ROOT / args.dest).resolve()
    if not folder.is_relative_to(ROOT):
        raise ValueError("Keep artifacts under the app folder.")
    build(folder)

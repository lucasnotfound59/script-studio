"""Verify the local artifacts, then stage exactly the public assets. Does not publish."""
import argparse
from pathlib import Path
import hashlib
import plistlib
import re
import shutil
import subprocess
import zipfile

from build_app import ROOT, VERSION, ARCH, check_arch, require

stem = "Inkwell-" + VERSION + "-macOS-" + ARCH
guide = ROOT / "output/pdf/Inkwell-快速上手.pdf"
instructions = ROOT / "macos/releases" / ("inkwell-v" + VERSION + ".md")
stage = ROOT / ".runtime" / ("github-" + VERSION)


def digest(file):
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def review(data, label):
    # Verify local-only markers without exposing any matched content in logs.
    for folder in (Path.home(), ROOT):
        for encoding in ("utf-8", "utf-16le"):
            require(str(folder).encode(encoding) not in data, f"Local build path found in {label}")
    require(re.search(rb"(?:github_pat_|gh[pousr]_|sk-(?:proj-)?)[\w-]{32,}", data) is None, f"Possible credential in {label}")
    require(re.search(rb"-{5}BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-{5}", data) is None, f"Private key in {label}")


def main(out):
    require(out.is_relative_to(ROOT), "Use a local build folder inside the app project")
    app = out / "Inkwell.app"
    dmg = out / (stem + ".dmg")
    archive = out / (stem + ".zip")
    require(re.fullmatch(r"(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)", VERSION), "Invalid version")
    require(ARCH == "arm64", "Only Apple silicon packages are published")
    require(not stage.exists() and not stage.is_symlink(), "Review the existing staging folder first")
    subprocess.run(["codesign", "--verify", "--deep", "--strict", app], check=True)
    info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
    require(info["CFBundleIdentifier"] == "app.inkwell.writing" and info["CFBundleShortVersionString"] == VERSION, "Wrong application")
    entries = {}
    for path in app.rglob("*"):
        require(not path.is_symlink(), "Unexpected link")
        if not path.is_file():
            continue
        rel = path.relative_to(out).as_posix()
        require(not set(path.relative_to(app).parts).intersection({
            "tests", "test-results", ".runtime", ".env", "node_modules", ".git", ".venv", "auth.json",
            "last.json", "conversations", ".DS_Store", "WindowChecks.swift"
        }), f"Unexpected private resource {rel}")
        require(path.suffix.lower() not in {".log", ".key", ".pem", ".sqlite", ".gguf", ".part", ".p12", ".kdbx", ".mobileprovision"},
                f"Unexpected file type {rel}")
        if path.relative_to(app).parts[1] in ("Helpers", "MacOS", "Frameworks"):
            check_arch(path)
        body = path.read_bytes()
        review(body, rel)
        entries[rel] = hashlib.sha256(body).digest()
    with zipfile.ZipFile(app / "Contents/Resources/standard-library.zip") as library:
        for item in library.infolist():
            require(item.filename.endswith((".py", ".pyc")) and "site-packages" not in item.filename, "Unexpected Python library")
            review(library.read(item), item.filename)
    with zipfile.ZipFile(archive) as bundle:
        assets = [i for i in bundle.infolist() if not i.is_dir()]
        require(len(assets) == len(entries), "ZIP inventory mismatch")
        for asset in assets:
            require(entries.pop(asset.filename) == hashlib.sha256(bundle.read(asset)).digest(), "ZIP bytes differ")
        require(not entries, "ZIP missing application files")
    sums = (out / "SHA256SUMS").read_text().splitlines()
    for source in (dmg, archive):
        require(not source.is_symlink() and f"{digest(source)}  {source.name}" in sums, "Asset checksum changed")
    require(len(sums) == 2, "Unexpected checksum inventory")
    guide_text = subprocess.check_output(["pdftotext", guide, "-"])
    require(VERSION.encode() in guide_text, "Guide does not match the release")
    review(guide_text, guide.name)
    review(guide.read_bytes(), guide.name)
    review(instructions.read_bytes(), instructions.name)
    require(dmg.name in instructions.read_text(), "Check the installer name in the release notes")
    stage.mkdir(mode=0o700)
    for item in (dmg, archive):
        shutil.copyfile(item, stage / item.name)
    pdf = stage / ("Inkwell-" + VERSION + "-Quickstart-zh.pdf")
    shutil.copyfile(guide, pdf)
    sums.append(f"{digest(pdf)}  {pdf.name}")
    (stage / "SHA256SUMS").write_text("\n".join(sums) + "\n")
    print("Verified local bundle, ZIP, notices, release notes and embedded Python library.")
    print("Staged 4 files under", stage.relative_to(ROOT))
    for file in sorted(stage.iterdir()):
        print(file.name, file.stat().st_size, digest(file))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--dest", default="artifacts", help="Folder with this version’s verified app, DMG, ZIP and checksums")
    main((ROOT / parser.parse_args().dest).resolve())

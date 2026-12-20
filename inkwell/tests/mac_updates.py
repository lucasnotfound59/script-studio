"""Compile the same update client used by the app. No network unless requested."""
from pathlib import Path
import argparse
import plistlib
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
launch = root / "macos/launcher"
parser = argparse.ArgumentParser()
parser.add_argument("--live", action="store_true", help="Check the public GitHub feed anonymously")
parser.add_argument("--verify-published", type=Path, help="Download the public DMG into a temporary folder and compare bytes")
parser.add_argument("--from-app", type=Path, action="append", default=[],
                    help="Read the starting version from a signed older Inkwell.app, one flag per version")
parser.add_argument("--fixture", type=Path, help="Use a local build as the offline asset")
args = parser.parse_args()
if args.from_app and not args.verify_published:
    parser.error("--from-app requires --verify-published")
cache = root / ".runtime/build-cache"
cache.mkdir(exist_ok=True, parents=True)
with tempfile.TemporaryDirectory(prefix="inkwell-update-test-") as scratch:
    exe = Path(scratch) / "check"
    subprocess.run(["swiftc", "-target", "arm64-apple-macos14.0", "-module-cache-path", cache, "-warnings-as-errors",
                    "-parse-as-library", launch / "ReleaseFeed.swift", launch / "Updates.swift", root / "tests/MacUpdates.swift", "-o", exe], check=True)
    params = [exe, scratch]
    if args.verify_published:
        params.extend(["published", args.verify_published.resolve(strict=True)])
        for bundle in args.from_app:
            app = bundle.resolve(strict=True)
            subprocess.run(["codesign", "--verify", "--deep", "--strict", app], check=True)
            info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
            if info.get("CFBundleIdentifier") != "app.inkwell.writing":
                parser.error("An older regular Inkwell.app is required")
            params.append(info["CFBundleShortVersionString"])
    elif args.live:
        params.append("live")
    elif args.fixture:
        params.extend(["fixture", args.fixture.resolve(strict=True)])
    subprocess.run(params, check=True, timeout=560 if args.verify_published else 450)

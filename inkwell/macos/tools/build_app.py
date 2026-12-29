"""Build a self-contained arm64 app for Apple silicon Macs."""
import argparse
import hashlib
import json
from pathlib import Path
import plistlib
import py_compile
import shutil
import subprocess
import sys
import sysconfig
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[2]
WORK = ROOT / ".runtime" / "packaging"
CACHE = ROOT / ".runtime" / "build-cache"
NATIVE = ROOT / "macos" / "launcher"
VERSION = json.loads((ROOT / "package.json").read_bytes())["version"]
MIN_SYSTEM = "14.0"
ARCH = "arm64"
TEMPLATE_DIGEST = "26b19d5c3a0941dd329de2bce83de783f2b40e5a316fa9344383e2d393e9af67"
NODE_VERSION = "24.22.3"
NODE_LICENSE = "5888dbb9a1d2b18f2c3e6c5f6af1b39de658372b402a0577b002777f14c62ace"
MODULES = {
    "_bisect", "_blake2", "_bz2", "_csv", "_decimal", "_json", "_lzma", "_md5",
    "_pickle", "_posixsubprocess", "_random", "_sha1", "_sha2", "_sha3", "_struct",
    "_uuid", "binascii", "fcntl", "grp", "math", "select", "unicodedata", "zlib",
}
PACKAGES = {"collections", "compression", "encodings", "importlib", "json", "pathlib", "re", "urllib", "concurrent"}
FLOW_FILES = ["bridge", "checks", "common", "context", "engine", "history", "operations", "recap"]


def run(*args):
    subprocess.run([str(a) for a in args], check=True, cwd=ROOT)


def read(*args):
    return subprocess.check_output([str(a) for a in args], text=True, cwd=ROOT).strip()


def require(ok, reason):
    if not ok:
        raise RuntimeError(reason)


def checksum(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def copy_runtime(source, target):
    """Accept thin or multi-architecture build inputs, embedding only baseline arm64."""
    archs = read("lipo", "-archs", source).split()
    require(ARCH in archs, f"{source.name} has no {ARCH} slice")
    if archs == [ARCH]:
        shutil.copyfile(source, target)
    else:
        run("lipo", source, "-thin", ARCH, "-output", target)
    target.chmod(0o755)


def check_arch(path):
    require(read("lipo", "-archs", path) == ARCH, f"{path.name} must contain only {ARCH}")


def check_binary(path):
    check_arch(path)
    for line in read("otool", "-L", path).splitlines():
        if line[:1].isspace():
            require(line.strip().startswith(("/usr/lib/", "/System/Library/", "@executable_path/", "@rpath/", "@loader_path/")),
                    f"{path.name}: non-portable dynamic dependency {line}")


def sign(path, identity):
    options = ["--timestamp", "--options", "runtime"] if identity != "-" else ["--timestamp=none"]
    run("codesign", "--force", "--sign", identity, *options, path)


def build_swift(target, *sources, qa=False, preview=False):
    flags = ["-D", "INKWELL_QA"] if qa else ["-O"]
    if preview:
        flags.extend(["-D", "INKWELL_PREVIEW"])
    run("swiftc", "-parse-as-library", "-module-cache-path", CACHE, "-target", f"{ARCH}-apple-macos{MIN_SYSTEM}",
        *flags, *sources, "-o", target)


def artwork():
    tool = WORK / "artwork"
    source = ROOT / "macos/tools/Artwork.swift"
    icon = WORK / "Inkwell.icns"
    if not icon.exists() or source.stat().st_mtime > icon.stat().st_mtime:
        run("swiftc", "-module-cache-path", CACHE, "-target", f"{ARCH}-apple-macos{MIN_SYSTEM}", source, "-o", tool)
        run(tool, WORK)
        run("iconutil", "-c", "icns", WORK / "Inkwell.iconset", "-o", icon)
    return icon


def embed_python(contents):
    require(sys.version_info[:2] == (3, 14), "Use a python.org CPython 3.14 framework with arm64 support")
    base = Path(sys.base_prefix)
    stdlib = Path(sysconfig.get_path("stdlib"))
    framework = contents / "Frameworks"
    library = framework / "libInkPython.dylib"
    copy_runtime(base / "Python", library)
    run("install_name_tool", "-id", "@executable_path/../Frameworks/libInkPython.dylib", library)
    for name in sorted(MODULES):
        source, = (stdlib / "lib-dynload").glob(f"{name}.*.so")
        copy_runtime(source, framework / source.name)
    # Leave out site-packages, startup configuration, pip, tests and caches.
    # Only the pure standard library and the selected system-linked modules ship.
    modules = [p for p in sorted(stdlib.glob("*.py")) if not p.name.startswith(
        ("_sysconfigdata", "sitecustomize", "usercustomize", "antigravity", "this."))]
    for pkg in sorted(PACKAGES):
        modules.extend(sorted((stdlib / pkg).rglob("*.py")))
    with zipfile.ZipFile(contents / "Resources/standard-library.zip", "w", compression=zipfile.ZIP_STORED) as archive:
        with tempfile.TemporaryDirectory(prefix="stdlib-", dir=WORK) as compiled:
            for source in modules:
                require(source.resolve() == source, "Unexpected symlink in the standard library")
                relative = source.relative_to(stdlib).as_posix()
                # Hash-based compiled standard modules avoid parsing every source
                # on each script-stage transition. dfile is a portable logical name.
                output = Path(compiled) / "module.pyc"
                py_compile.compile(str(source), cfile=str(output), dfile="stdlib/" + relative, doraise=True,
                                   invalidation_mode=py_compile.PycInvalidationMode.CHECKED_HASH)
                archive.write(source, relative)
                archive.write(output, relative + "c")
    run("clang", "-arch", ARCH, "-O2", "-mmacosx-version-min=" + MIN_SYSTEM,
        "-I", sysconfig.get_path("include"), NATIVE / "Studio.c", library, "-o", contents / "Helpers/InkwellStudio")
    return stdlib / "LICENSE.txt"


def copy_template(resources):
    # Only ship files in the already published blank-project manifest. Do not
    # recursively package the working tree or any local drafts in it.
    with zipfile.ZipFile(ROOT.parent / "dist/script-studio.zip") as release:
        data = release.read("script-studio/assets/manifest.json")
    require(hashlib.sha256(data).hexdigest() == TEMPLATE_DIGEST, "Review the template version before packaging it")
    template = ROOT.parent / "template"
    for key, expected in json.loads(data).items():
        source = template / key
        require(source.resolve().is_relative_to(template) and source.resolve() == source and checksum(source) == expected,
                f"Template is not the pinned blank project: {key}")
        dst = resources / "Support/template" / key
        dst.parent.mkdir(exist_ok=True, parents=True)
        shutil.copyfile(source, dst)


def notices(resources, python_license):
    node_license = WORK / "Node-LICENSE.txt"
    if not node_license.exists():
        run("curl", "--fail", "--show-error", "--silent", "--proto", "=https", "--max-time", "30",
            f"https://raw.githubusercontent.com/nodejs/node/v{NODE_VERSION}/LICENSE", "-o", node_license)
    require(checksum(node_license) == NODE_LICENSE, "Unexpected Node license, verify the runtime and source first.")
    entries = [("Node.js " + NODE_VERSION, node_license), ("CPython " + sys.version.split()[0], python_license)]
    upstream = ROOT / ".runtime/rag/llama"
    entries.append(("llama.cpp v1.2.0 · ggml (7b923e60af99)", upstream / "LICENSE"))
    entries.append(("nlohmann/json", upstream / "licenses/LICENSE-jsonhpp"))
    for rel, package in json.loads((ROOT / "package-lock.json").read_bytes())["packages"].items():
        if not rel or package.get("dev"):
            continue
        name = rel.removeprefix("node_modules/") + " " + package["version"]
        license_path = ROOT / rel / "LICENSE"
        require(license_path.is_file(), f"Missing license for {name}")
        entries.append((name, license_path))
    text = ["Inkwell " + VERSION + " · Third-party notices",
            "Qwen3-Embedding-0.6B-GGUF Q8_0 · optional separate download · Apache-2.0",
            "https://huggingface.co/Qwen/Qwen3-Embedding-0.6B-GGUF",
            "https://www.apache.org/licenses/LICENSE-2.0"]
    for name, license_path in entries:
        text.extend([name, license_path.read_text(encoding="utf-8")])
    (resources / "Notices.txt").write_text("\n\n".join(text) + "\n", encoding="utf-8")


def assemble(target, identity="-", qa=False, preview=False):
    WORK.mkdir(exist_ok=True, parents=True)
    CACHE.mkdir(exist_ok=True, parents=True)
    require(not (qa and preview), "Choose either a QA or preview build")
    app_name = "Inkwell QA" if qa else "Inkwell 测试版" if preview else "Inkwell"
    target.mkdir(parents=True, exist_ok=True)
    out = target / (app_name + ".app")
    require(not out.exists(), "Destination already contains an app. Build into a fresh directory.")
    job = Path(tempfile.mkdtemp(prefix="bundle-", dir=WORK))
    app = job / out.name
    contents = app / "Contents"
    for directory in ("MacOS", "Resources", "Frameworks", "Helpers"):
        (contents / directory).mkdir(parents=True)
    resources = contents / "Resources"
    service = resources / "Support/inkwell"
    server = service / "server"
    server.mkdir(parents=True)
    node = Path(shutil.which("node")).resolve()
    require(read(node, "--version") == "v" + NODE_VERSION, "Review and pin the runtime and corresponding license first")
    print("Building the offline editor and private service…", flush=True)
    run("npm", "run", "check")
    run(ROOT / "node_modules/.bin/vite", "build", "--outDir", service / "dist")
    run(node, "macos/tools/BundleServer.mjs", server)
    for name in FLOW_FILES:
        dst = server / "workflow" / (name + ".py")
        dst.parent.mkdir(exist_ok=True)
        shutil.copyfile(ROOT / "server/workflow" / dst.name, dst)
    copy_template(resources)
    shutil.copyfile(artwork(), resources / "Inkwell.icns")
    info = {
        "CFBundleName": app_name, "CFBundleDisplayName": app_name, "CFBundleExecutable": "Inkwell",
        "CFBundleIdentifier": "app.inkwell.writing" + (".qa" if qa else ".preview" if preview else ""),
        "CFBundleIconFile": "Inkwell.icns", "CFBundlePackageType": "APPL",
        "CFBundleVersion": "11", "CFBundleShortVersionString": VERSION,
        "CFBundleDevelopmentRegion": "zh-Hans", "CFBundleLocalizations": ["zh-Hans"],
        "CFBundleInfoDictionaryVersion": "6.0", "LSMinimumSystemVersion": MIN_SYSTEM,
        "LSApplicationCategoryType": "public.app-category.productivity",
        "LSMultipleInstancesProhibited": True, "NSHighResolutionCapable": True,
        "NSPrincipalClass": "NSApplication", "NSSupportsAutomaticTermination": False,
        "NSAppTransportSecurity": {"NSAllowsLocalNetworking": True},
        "NSDocumentsFolderUsageDescription": "在你选择的作品文件夹中读取、保存和备份稿件。",
        "NSDesktopFolderUsageDescription": "打开你选择的作品并保存写作内容。",
        "NSDownloadsFolderUsageDescription": "导入你选择的文稿和参考资料。",
        "NSHumanReadableCopyright": "Inkwell · 小说与剧本工作台"
    }
    (contents / "Info.plist").write_bytes(plistlib.dumps(info))
    print("Embedding the arm64 runtimes…", flush=True)
    runtime = contents / "Helpers/InkwellNode"
    copy_runtime(node, runtime)
    run(sys.executable, "-I", "-B", ROOT / "macos/tools/build_embedding.py")
    copy_runtime(ROOT / ".runtime/rag/build/InkwellEmbed", contents / "Helpers/InkwellEmbed")
    python_license = embed_python(contents)
    notices(resources, python_license)
    print("Compiling the native Mac window and PDF reader…", flush=True)
    build_swift(contents / "Helpers/InkwellPDF", NATIVE / "PDF.swift")
    main = contents / "MacOS/Inkwell"
    sources = [NATIVE / "Service.swift", NATIVE / "App.swift", NATIVE / "ReleaseFeed.swift", NATIVE / "Updates.swift"]
    if qa:
        sources.append(ROOT / "macos/tools/WindowChecks.swift")
    build_swift(main, *sources, qa=qa, preview=preview)
    check_binary(main)
    for path in sorted([*(contents / "Frameworks").iterdir(), *(contents / "Helpers").iterdir()]):
        check_binary(path)
        sign(path, identity)
    # Check all resources before sealing the outer bundle.
    require(not list(app.rglob("*.pyc")), "Python cache found inside app")
    require(not any(path.is_symlink() for path in app.rglob("*")), "Application resources contain a link")
    run("plutil", "-lint", contents / "Info.plist")
    sign(app, identity)
    run("codesign", "--verify", "--strict", "--deep", "--verbose=2", app)
    run(contents / "Helpers/InkwellStudio", "-I", "-B", resources / "Support/template/_工具/脚本/studio.py",
        "--root", resources / "Support/template", "status")
    app.rename(out)
    job.rmdir()
    print(f"Ready: {out.relative_to(ROOT)}", flush=True)
    return out


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--dest", default="artifacts")
    parser.add_argument("--qa", action="store_true")
    parser.add_argument("--preview", action="store_true")
    parser.add_argument("--identity", default="-", help="Only use a Developer ID identity for an authorized release.")
    args = parser.parse_args()
    destination = (ROOT / args.dest).resolve()
    require(destination.is_relative_to(ROOT), "Keep build output in the app project")
    assemble(destination, args.identity, args.qa, args.preview)

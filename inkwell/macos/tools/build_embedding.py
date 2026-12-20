"""Reproducible local embedding helper. No model weights are distributed."""
from pathlib import Path, PurePosixPath
import hashlib
import os
import subprocess
import tarfile
import tempfile

root = Path(__file__).resolve().parents[2]
base = root / ".runtime" / "rag"
commit = "7b923e60af99239b876f33c192b736623ab573cf"
digest = "f9de435f3b356d0be32198a3db551c100dcf2f6a4c85afb9c0f69a986a422fc0"
archive = base / "download" / "llama-1.2.0.tar.gz"
source = base / "llama"
out = base / "build"


def verify():
    with archive.open("rb") as f:
        if hashlib.file_digest(f, "sha256").hexdigest() != digest:
            raise ValueError("Unexpected upstream archive. Check the pinned SHA-256 before compiling.")
    if source.is_symlink():
        raise ValueError("Source must be a local directory")
    with tarfile.open(archive, "r:gz") as tar:
        for member in tar:
            parts = PurePosixPath(member.name).parts
            if not parts or parts[0] != "llama.cpp-" + commit or ".." in parts:
                raise ValueError("Invalid archive path")
            if not member.isfile():
                continue
            dst = source.joinpath(*parts[1:])
            if dst.resolve() != dst:
                raise ValueError("Unexpected source link")
            body = tar.extractfile(member).read()
            if dst.exists():
                if dst.read_bytes() != body:
                    raise ValueError("Unexpected change to cached upstream source " + member.name)
                continue
            dst.parent.mkdir(parents=True, exist_ok=True)
            with dst.open("xb") as stream:
                stream.write(body)
            if member.mode & 0o111:
                dst.chmod(0o755)


def build():
    archive.parent.mkdir(parents=True, exist_ok=True)
    if not archive.is_file():
        with tempfile.NamedTemporaryFile(dir=archive.parent) as part:
            subprocess.run(["curl", "--disable", "--fail", "--silent", "--show-error", "--proto", "=https",
                            "--max-time", "240", "--output", part.name,
                            "https://codeload.github.com/ggml-org/llama.cpp/tar.gz/" + commit], check=True)
            if hashlib.sha256(Path(part.name).read_bytes()).hexdigest() != digest:
                raise ValueError("Unexpected archive checksum")
            os.link(part.name, archive)
    verify()
    subprocess.run(["cmake", "-S", root / "macos/embedding", "-B", out, "-G", "Ninja",
                    "-DCMAKE_BUILD_TYPE=Release", "-DCMAKE_OSX_ARCHITECTURES=arm64",
                    "-DCMAKE_OSX_DEPLOYMENT_TARGET=14.0", "-DLLAMA_SOURCE=" + str(source),
                    "-DGIT_EXE=OFF", "-DLLAMA_BUILD_NUMBER=0", "-DLLAMA_BUILD_COMMIT=" + commit[:12]], check=True,
                   env={**os.environ, "GIT_CEILING_DIRECTORIES": str(base)})
    subprocess.run(["cmake", "--build", out, "--target", "InkwellEmbed", "--parallel", "4"], check=True)
    helper = out / "InkwellEmbed"
    if os.fsencode(Path.home()) in helper.read_bytes():
        raise ValueError("Unexpected local build path in helper")
    subprocess.run(["lipo", "-verify_arch", "arm64", helper], check=True)
    return helper


if __name__ == "__main__":
    build()

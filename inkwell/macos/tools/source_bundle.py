"""Create an offline source archive. Never include runtime caches, personal files or model weights."""
import hashlib
import json
from pathlib import Path
import re
import sys
import zipfile

base=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(base/"macos/tools"))
from build_app import TEMPLATE_DIGEST, VERSION

project=base.parent
out=base/"artifacts"/(VERSION+"-source")
out.mkdir(parents=True,exist_ok=True)
stem="Inkwell-"+VERSION+"-source"
dest=out/(stem+".zip")
approved=(".ts",".tsx",".json",".c",".cpp",".swift",".css",".md",".txt",".html",".mjs",".py",".svg",".csv")
files=[base/n for n in (".gitignore","index.html","package.json","package-lock.json","README.md","验收记录.md",
                         "tsconfig.json","vite.config.ts","启动 Inkwell.command","停止 Inkwell.command")]
for sub in ("src","public","server","shared","scripts","tests","macos","docs"):
    for f in (base/sub).rglob("*"):
        if not f.is_file() or "__pycache__" in f.parts or f.name==".DS_Store":
            continue
        if f.suffix not in approved:
            raise ValueError("Review the unexpected file type before creating source archive")
        files.append(f)
# Preserve exactly the previously shipped blank template with its official build input.
support=project/"dist/script-studio.zip"
with zipfile.ZipFile(support) as z:
    raw=z.read("script-studio/assets/manifest.json")
    assert hashlib.sha256(raw).hexdigest()==TEMPLATE_DIGEST
    for rel,digest in json.loads(raw).items():
        item=project/"template"/rel
        assert item.resolve().is_relative_to(project/"template")
        assert hashlib.sha256(item.read_bytes()).hexdigest()==digest
        files.append(item)
files.append(support)
checks={}
for f in sorted(files):
    if f.resolve()!=f or not f.is_file() or not f.is_relative_to(project):
        raise ValueError("Nonlocal source entry")
    body=f.read_bytes()
    if bytes(Path.home()) in body or re.search(rb"(?:github_pat_|gh[pousr]_|sk-(?:proj-)?)[\w-]{32,}",body):
        raise ValueError("Sensitive marker in "+f.name)
    name=stem+"/"+f.relative_to(project).as_posix()
    assert name not in checks
    checks[name]=hashlib.sha256(body).digest()
with zipfile.ZipFile(dest,"x",zipfile.ZIP_DEFLATED,compresslevel=9) as z:
    for f in sorted(files):
        z.write(f,stem+"/"+f.relative_to(project).as_posix())
with zipfile.ZipFile(dest) as z:
    assert set(z.namelist())==set(checks) and z.testzip() is None
    assert all(hashlib.sha256(z.read(n)).digest()==d for n,d in checks.items())
    assert all(not set(Path(n).parts)&{".runtime","node_modules","test-results",".git",".venv","artifacts",".inkwell"} for n in checks)
    assert all(not n.endswith((".sqlite",".gguf",".key",".log",".pyc")) for n in checks)
    assert z.getinfo(stem+"/inkwell/启动 Inkwell.command").external_attr >> 16 & 0o111
(out/"SHA256SUMS").write_text(hashlib.sha256(dest.read_bytes()).hexdigest()+"  "+dest.name+"\n")
print("PASS source-only archive",len(files),"files",dest.stat().st_size,"bytes")

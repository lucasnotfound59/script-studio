"""Public Qwen download test, not a generated or proxy model. No prompts or project data go online."""
from pathlib import Path
from tempfile import TemporaryDirectory
import os
import resource
import sys
from memory_app import clone_model, packaged, seed, until, DIGEST, MODEL
import hashlib

if os.environ.get("VERIFY_QWEN_DOWNLOAD")!="1":
    raise SystemExit("Opt in with VERIFY_QWEN_DOWNLOAD=1")
app=sys.argv[1]
with TemporaryDirectory(prefix="inkwell-rag-network-") as tmp:
    home=Path(tmp).resolve()
    project=seed(home)
    target=clone_model(home)
    n=target.stat().st_size
    part=target.with_name(MODEL+".part")
    target.rename(part)
    original=n-3*1024*1024
    with part.open("r+b") as f:
        f.truncate(original)
    # Scope a disk write limit to this disposable child process alone, so a
    # real HTTPS transfer encounters a write failure without filling the disk.
    def limited():
        resource.setrlimit(resource.RLIMIT_FSIZE,(original+1024*64,original+1024*64))
    def status(c):
        return c.state()["model"]
    def action(c,op):
        return c.mem("model",operation=op,confirmed=True)
    with packaged(app,home,preexec_fn=limited) as client:
        client.synced()
        assert status(client)["state"]=="paused"
        action(client,"download")
        action(client,"cancel")
        paused=until(lambda:status(client),lambda x:x["state"]=="paused")
        assert paused["partial"]>=original and not target.exists()
        print("PASS cancellation retained",paused["partial"],"bytes",flush=True)
        action(client,"download")
        failed=until(lambda:status(client),lambda x:x["state"]=="error",seconds=250)
        assert failed["error"] and not target.exists()
        assert failed["partial"]>=original
        assert client.mem("search",filter={"q":"松塔七三五","method":"fulltext"})["items"]
        print("PASS real download failure retained partial and FTS remained usable",failed["partial"],flush=True)
    with packaged(app,home) as client:
        before=status(client)["partial"]
        assert before>=original
        action(client,"download")
        finished=until(lambda:status(client),lambda x:x["state"] in ("error","installed"),seconds=280)
        assert finished["state"]=="installed",finished
        assert finished["verified"] and not part.exists() and target.stat().st_size==n
        with target.open("rb") as f:
            assert hashlib.file_digest(f,"sha256").hexdigest()==DIGEST
        print("PASS signed application resumed official GGUF",n-before,"bytes, SHA-256",DIGEST,flush=True)
        action(client,"verify")
        with target.open("r+b") as f:
            f.seek(n-32)
            f.write(b"test damaged copy")
        client.call("memory",status=400,action="model",operation="verify",project=client.id)
        assert not status(client)["verified"]
        print("PASS corrupt completed download rejected",flush=True)

"""Exercise the signed application's worker, Metal, SQLite and forced-restart path."""
from pathlib import Path
from tempfile import TemporaryDirectory
import os
import sqlite3
import sys
import time
from memory_app import packaged, seed, clone_model, until, BIO, NOW, PAST, HERE, TWIST, PHRASE

app = Path(sys.argv[1])
with TemporaryDirectory(prefix="inkwell-rag-vector-") as tmp:
    home = Path(tmp).resolve()
    root = seed(home)
    for i in range(30,110):
        (root / "正文" / f"第{i}章.md").write_text((f"他看到了{i}只喜鹊。一把青铜剑斜插在潮湿的土地里。"*17)+"\n")
    with packaged(app, home) as c:
        s = c.state()
        assert s["settings"]["mode"] == "light"
        assert not s["settings"]["idleAnalysis"] and not s["settings"]["finishAnalysis"]
        assert s["model"]["state"] == "missing", s
        c.config(mode="standard", vectorIdleMs=0)
        result = c.mem("search", filter={"q":"青石门","method":"semantic"}, path=NOW)
        assert "全文" in result["warning"]
        s = c.synced()
        assert s["documents"] == 88
        assert s["pendingVectors"] > 0 and s["embeddings"] == 0
        before = (root / PAST).read_bytes()
        where = c.call("read", project=c.id, path=BIO)
        c.call("save", project=c.id, path=BIO, hash=where["hash"], text=where["text"].replace("26岁","28岁"))
        c.synced()
        changes = c.mem("list", filter={"kind":"近期修改","q":""})
        assert any("编辑" in e["title"] or "替换" in e["title"] for e in changes["items"]), changes
        assert c.mem("list", filter={"kind":"待核对","q":"毕业"})["items"]
        assert (root / PAST).read_bytes() == before
        assert (root / NOW).read_text() == HERE
        print("PASS lightweight fallback, localized impact review and zero rewriting of related chapters", flush=True)
        model = clone_model(home)
        c.mem("model", operation="verify")
        c.mem("model", operation="load")
        progress = until(c.state, lambda v: v["embeddings"] >= 2)
        assert progress["model"]["backend"] == "Metal", progress["model"]
        assert progress["model"]["verified"] and progress["pendingVectors"] > 10
        c.mem("pause")
        frozen = c.state()["embeddings"]
        time.sleep(.5)
        assert frozen == c.state()["embeddings"]
        c.mem("resume")
        started = until(c.state, lambda v: v["embeddings"] > frozen)
        assert started["pendingVectors"] > 1
        c.child.kill()
        c.child.wait()
        assert c.child.returncode < 0
        print("PASS signed helper, Metal, SHA, pause and resume. Stopped only the disposable server during indexing",
              started["embeddings"], "/", started["chunks"], flush=True)
    with packaged(app,home) as c:
        final = c.synced(True)
        assert final["uuid"] == s["uuid"] and final["embeddings"] == final["chunks"]
        assert (root / PAST).read_bytes() == before
        assert (root / NOW).read_text() == HERE
        db = sqlite3.connect((root / ".inkwell/memory.sqlite").as_uri()+"?mode=ro",uri=True)
        assert db.execute("pragma quick_check").fetchone()[0] == "ok"
        assert db.execute("select count(1) from analyses").fetchone()[0] == 0
        assert db.execute("select count(1) from embeddings where dims<>1024 or length(vector)<>4096").fetchone()[0] == 0
        print("PASS WAL recovery after abrupt termination, completed vector backlog",final["embeddings"],flush=True)
        semantic = c.mem("search",path=NOW,filter={"q":"末班火车为什么没能按时抵达？","method":"semantic"})
        assert not semantic["warning"],semantic["warning"]
        assert any("铁轨" in r["text"] and "语义" in r["methods"] for r in semantic["items"])
        assert not any(TWIST in r["text"] or "玉米二二七" in r["text"] for r in semantic["items"])
        print("PASS packaged semantic search and spoiler filtering",round(semantic["elapsed"],1),"ms",flush=True)
        c.config(dimensions=512)
        halfway=until(c.state, lambda v: v["embeddings"]>0)
        assert halfway["embeddings"] < final["embeddings"]
        c.synced(True)
        entries=dict(db.execute("select dims,count(*) from embeddings group by dims"))
        assert entries[512] == entries[1024] > 0
        assert db.execute("select count(*) from embeddings where length(vector)<>dims*4").fetchone()[0] == 0
        print("PASS separate 512- and 1024-dimensional BLOB indices",entries,flush=True)
        c.config(dimensions=1024,vectorIdleMs=15000,unloadMinutes=1)
        c.mem("model",operation="release")
        assert c.state()["model"]["state"]=="installed"
        c.mem("model",operation="load")
        assert c.state()["model"]["state"]=="ready"
        if os.environ.get("VERIFY_IDLE")=="1":
            start=time.monotonic()
            until(c.state,lambda v:v["model"]["state"]=="installed",seconds=76)
            assert time.monotonic()-start>=56
            print("PASS native idle release after",round(time.monotonic()-start,1),"s",flush=True)
        c.mem("model",operation="delete",confirmed=True)
        assert not model.exists()
        fallback=c.mem("search",path=NOW,filter={"q":"青石门","method":"hybrid"})
        assert fallback["warning"] and any(PHRASE in r["text"] for r in fallback["items"])
        assert db.execute("select count(*) from embeddings").fetchone()[0]==sum(entries.values())
        assert (root / PAST).read_bytes()==before
        db.close()
        print("PASS release, load and remove only local test copy; documents and vectors intact",flush=True)

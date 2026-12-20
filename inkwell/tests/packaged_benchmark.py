"""Wall-clock measurement through the signed loopback server, including SQLite and Metal."""
from pathlib import Path
from tempfile import TemporaryDirectory
from statistics import median
from threading import Thread,Event
import json
import math
import sys
import time
import subprocess
import sqlite3
from contextlib import closing

from memory_app import packaged, clone_model
from memory.resources import memory,children

app=Path(sys.argv[1]).resolve()
output=Path(".runtime/rag/packaged-metrics.json")
metrics={}
queries=["红柏档案室","编有红线的车票","江城在公园","旧渡口的钥匙","码头的雨声",
         "远处的汽笛","凌晨车站","许静","刚烤好的蛋糕","水桶底部的秘密",
         "灯塔","车票从哪里来","太阳升起时谁在公园","大雾里的信件","那次见面是谁先说话"]
def bench(fn):
    start=time.perf_counter()
    result=fn()
    return result,(time.perf_counter()-start)*1000

def quantiles(values):
    return dict(n=len(values),median=median(values),p95=sorted(values)[math.ceil(.95*len(values))-1],
                maximum=max(values),ms=values)

def record(pid,done,m):
    while not done.is_set():
        main=memory(pid)
        helpers=[memory(p) for p in children(pid)]
        for key,which in [("peakRSS",0),("peakPhysical",1)]:
            m[key]=max(m.get(key,0),main[which]+sum(x[which] for x in helpers))
        done.wait(.06)

for count in (100000,1000000):
    source_dir=Path(".runtime/rag/scale-"+str(count)).resolve(strict=True)
    with TemporaryDirectory(prefix="inkwell-rag-bench-") as tmp:
        home=Path(tmp).resolve()
        clone_model(home)
        root=home/"雾港来信"
        subprocess.run(["cp","-cR",source_dir,root],check=True)
        (root/"资料").mkdir(exist_ok=True)
        (root/"资料/故事大纲.md").write_text("这部作品讲述重逢的故事，须保留原来的叙述风格。")
        m=metrics[str(count)]={}
        with packaged(app,home) as c:
            done=Event()
            sampler=Thread(target=record,args=(c.child.pid,done,m),daemon=True)
            sampler.start()
            try:
                wait_start=time.monotonic()
                s=c.synced()
                m["cloneImportMs"]=(time.monotonic()-wait_start)*1000
                m["lightRSS"]=memory(c.child.pid)[0]
                assert s["documents"]==len(list((root/"正文").glob("*.md")))+1
                c.config(mode="standard",vectorIdleMs=0)
                _,m["loadMs"]=bench(lambda:c.mem("model",operation="load"))
                s=c.synced(True)
                assert s["model"]["backend"]=="Metal"
                assert s["embeddings"]==s["chunks"]
                m.update(chunks=s["chunks"],documents=s["documents"],dbBytes=s["bytes"])
                path="正文/第014章.md"
                text=(root/path).read_text()
                gate=c.call("gate",project=c.id,path=path,mode="novel")
                c.call("ack",project=c.id,path=path,mode="novel",signature=gate["identity"])
                for method in ("fulltext","hybrid","context"):
                    times=[]
                    for i in range(30):
                        q=queries[i%len(queries)]+("？" if i<len(queries) else "。")
                        if method=="context":
                            req=dict(project=c.id,provider="codex",conversation="benchmark",policy="advice",mode="novel",
                                     path=path,text=text,refs=[],selection={"from":0,"to":0},prompt="请找出前文相关依据。"+q,version="draft")
                            answer,ms=bench(lambda:c.mem("context",ask=req))
                            assert not answer["warnings"],answer["warnings"]
                            assert any(p["label"]=="当前正文" for p in answer["parts"])
                            assert any(p["label"]=="自动检索" for p in answer["parts"])
                        else:
                            answer,ms=bench(lambda:c.mem("search",path=path,filter={"q":q,"method":method,"viewpoint":"global"}))
                            assert not answer["warning"]
                            if i%15==0:
                                assert any("鸣沙二四八" in item["text"] for item in answer["items"])
                        times.append(ms)
                    m[method]=quantiles(times)
                    print(count,method,"median/p95",round(m[method]["median"],2),round(m[method]["p95"],2),flush=True)
                # Submit one verified edit on the disposable clone. Compare stable
                # chunk IDs and vector BLOBs before and after the write.
                change_path="正文/第003章.md"
                change_file=root/change_path
                before=c.call("read",project=c.id,path=change_path)
                old="鸣沙二四八"
                new="霜枝六一九"
                assert before["text"].count(old)==1
                pos=before["text"].index(old)
                source=before["text"].replace(old,new)
                gate=c.call("gate",project=c.id,path=change_path,mode="novel")
                if not gate["open"]:
                    c.call("ack",project=c.id,path=change_path,mode="novel",signature=gate["identity"])
                with closing(sqlite3.connect((root/".inkwell/memory.sqlite").as_uri()+"?mode=ro",uri=True)) as db:
                    def chunks():
                        return {k:(h,v) for k,h,v in db.execute(
                            """SELECT c.id,c.hash,e.vector FROM chunks c JOIN documents d ON c.document_id=d.id
                            LEFT JOIN embeddings e ON e.hash=c.hash AND e.dims=1024 WHERE d.path=?""",(change_path,))}
                    prev=chunks()
                    assert len(prev)>5 and all(v for h,v in prev.values())
                    event=dict(kind="author",label="作者",action="编辑正文",
                        edits=[{"from":pos,"to":pos+len(old),"insert":new}])
                    start=time.perf_counter()
                    saved=c.call("save",project=c.id,path=change_path,mode="novel",hash=before["hash"],text=source,changes=[event])
                    latency=(time.perf_counter()-start)*1000
                    assert saved["text"]==source and change_file.read_text()==source
                    while time.perf_counter()-start<20:
                        current=db.execute("SELECT hash FROM documents WHERE path=?",(change_path,)).fetchone()[0]
                        if current==saved["hash"]:
                            break
                        time.sleep(.008)
                    assert current==saved["hash"]
                    text_ms=(time.perf_counter()-start)*1000
                    c.synced(True)
                    total_ms=(time.perf_counter()-start)*1000
                    latest=chunks()
                    reused=sum(v==latest.get(k) for k,v in prev.items())
                    assert len(latest)==len(prev) and all(v for h,v in latest.values())
                    assert 1<=len(latest)-reused<=5
                    stats=json.loads(db.execute("SELECT value FROM metadata WHERE key='lastIndexed'").fetchone()[0])
                    assert stats["path"]==change_path and stats["reused"]>=len(latest)-5
                    m["singleEdit"]={"saveMs":latency,"textObservedMs":text_ms,"allVectorsObservedMs":total_ms,
                        "prior":len(prev),"sameIdDigestVector":reused,"newHashes":len(latest)-reused,
                        "preparedFromCache":stats["reused"],"dirtySpan":stats["dirty"]}
                    print(count,"post-edit",m["singleEdit"],flush=True)
                checks=c.mem("search",path=path,filter={"q":new,"method":"hybrid"})
                assert any(new in x["text"] for x in checks["items"])
                assert not any(old in x["text"] for x in checks["items"])
                assert old in (source_dir/change_path).read_text()
                jobs=c.mem("jobs")
                assert not jobs
                m["observedAnalysisJobs"]=len(jobs)
            finally:
                done.set()
                sampler.join()
        output.write_text(json.dumps(metrics,indent=2))

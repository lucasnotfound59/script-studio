"""One authorized subscription import into an isolated workspace, then check every source range and SQL row."""
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import json
import os
import sqlite3
import sys

from memory_app import packaged, until

if os.getenv("VERIFY_CODEX")!="1":
    raise SystemExit("Set VERIFY_CODEX=1 for a single real Codex import.")
text = """《白塔来客》
故事大纲：两名旧友在停电中重逢，决定把最后一卷胶片洗出来。
人物小传：唐青，三十岁，照相馆老板。说谎时会把左手藏在围裙里。
时间线：一九九七年八月，镇上最后一次大停电。
第一章　雪落以前
电断了。唐青在暗房里站了很久，直到听见有人敲门。
她把那张没有洗完的相片扣在桌上。
【作者备忘】别忘了回头检查开头的时间。
第二章　来信
门外没有人，只有一封用红线捆好的信。
外部资料摘记：冲洗胶片需要避光。"""
with TemporaryDirectory(prefix="inkwell-rag-import-") as tmp:
    home=Path(tmp).resolve()
    path=home/"合集.md"
    path.write_text(text)
    before=path.read_bytes()
    with packaged(sys.argv[1],home,True) as c:
        source={"text":text,"name":path.name}
        answers=c.call("script-read",confirmed=True,provider="codex",batch={
            **source,"first":1,"episode":0,"offset":0,"source":0})
        assert answers[-1]["type"]=="reading",answers[-1].get("message")
        completed=answers[-1]["reading"]
        assert completed["deltas"]>1
        assert sum(m["type"]=="preview" for m in answers)>1
        assert completed["provider"]=="codex"
        plan={"sources":[source],"readings":[completed],"options":{
            "name":"白塔来客","strict":False,"numbers":{},"titles":{},"mode":"auto"}}
        parsed=c.call("script-preview",**plan)
        slices=parsed["slices"]
        print("PASS actual Codex reading",completed["model"],completed["deltas"],"deltas, categories",
              [i["category"] for i in slices],flush=True)
        assert parsed["mode"]=="novel"
        assert parsed["total"]==2 and "唐青" in parsed["people"]
        assert {"故事大纲","人物小传","时间线","小说正文","创作笔记","参考资料"}<={s["category"] for s in slices}
        assert not (home/"白塔来客").exists()
        start=0
        pieces=[]
        for item in slices:
            assert item["start"]==start and start<item["end"]<=len(text)
            assert item["line"]==text.count("\n",0,start)+1
            pieces.append(text[start:item["end"]])
            start=item["end"]
        assert "".join(pieces)==text and start==len(text)
        at=text.index("她把那张")
        split={**plan,"options":{**plan["options"],"boundaries":{"0_"+str(at):True}}}
        fixed=c.call("script-preview",**split)
        assert len(fixed["slices"])==len(slices)+1 and parsed["token"]!=fixed["token"]
        assert not (home/"白塔来客").exists()
        c.call("script-install",status=409,plan=split,token=parsed["token"])
        def choose():
            req=json.loads(c.child.stdout.readline())
            assert req["event"]=="folder" and req["kind"]=="novel"
            c.child.stdin.write((json.dumps({"id":req["id"],"path":str(home)})+"\n").encode())
            c.child.stdin.flush()
        panel=Thread(target=choose,daemon=True)
        panel.start()
        info=c.call("script-install",plan=plan,token=parsed["token"])
        panel.join(timeout=3)
        c.id=info["project"]["id"]
        target=Path(info["project"]["directory"])
        assert target==home/"白塔来客"
        assert path.read_bytes()==before and (target/"导入原件/001.txt").read_text()==text
        assert (target/"人物/唐青.md").read_text().strip()==text.splitlines()[2]
        assert (target/"资料/时间线.md").read_text().strip()==text.splitlines()[3]
        for s in slices:
            content=(target/s["destination"]).read_text()
            assert content.count(text[s["start"]:s["end"]])==1
        report=(target/"资料/导入清单.md").read_text()
        assert report.count("字符 [")==len(slices)
        state=c.synced()
        db=sqlite3.connect((target/".inkwell/memory.sqlite").as_uri()+"?mode=ro",uri=True)
        rows=db.execute("SELECT path, metadata FROM knowledge_sources").fetchall()
        assert len(rows)==len(slices),(len(rows),len(slices))
        for filename,raw in rows:
            item=json.loads(raw)
            target_body=(target/filename).read_text()
            assert text[item["start"]:item["end"]].strip()==target_body[item["from"]:item["to"]]
        mapped=db.execute("SELECT count(distinct json_extract(meta,'$.source')) FROM chunks WHERE level=2").fetchone()[0]
        assert mapped==len(slices),mapped
        db.close()
        matches=c.mem("search",filter={"q":"暗房","method":"fulltext","viewpoint":"global"})
        assert any("暗房" in m["text"] for m in matches["items"])
        print("PASS exact reconstruction",len(text),"characters",len(slices),"ranges",mapped,
              "indexed sources",state["chunks"],"chunks, intact source, stale preview blocked",flush=True)

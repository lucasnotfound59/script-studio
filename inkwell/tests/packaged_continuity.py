"""Two real Codex discussion turns separated by a complete server restart. Synthetic files only."""
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from memory_app import packaged, seed, NOW, HERE

if os.getenv("VERIFY_CODEX")!="1":
    raise SystemExit("Use VERIFY_CODEX=1 to run this isolated subscription test")
with TemporaryDirectory(prefix="inkwell-rag-thread-") as tmp:
    home=Path(tmp).resolve()
    project=seed(home)
    step=dict(provider="codex",path=NOW,selection={"from":0,"to":0},refs=[],mode="novel",
              policy="advice",text=HERE,conversation="recovery-2")
    with packaged(sys.argv[1],home,True) as c:
        c.synced()
        g=c.call("gate",project=c.id,path=NOW,mode="novel")
        c.call("ack",project=c.id,path=NOW,mode="novel",signature=g["identity"])
        first=c.call("chat",**step,version="first",project=c.id,prompt="仅本次讨论的校对标记是杏仁衣架。请回复收到，别改稿。")
        assert first[-1]["type"]=="result" and first[-1]["deltas"]>1
        context=next(m["bundle"] for m in first if m["type"]=="context")
        assert c.mem("list",filter={"kind":"作者决定","q":"杏仁衣架"})["total"]==0
        print("PASS discussion stays out of long-term decisions",first[-1]["model"],first[-1]["deltas"],flush=True)
    with packaged(sys.argv[1],home,True) as c:
        c.synced()
        # The preview has no side effects and makes no external request.
        ask=dict(**step,version="second",project=c.id,prompt="请只回答上次讨论的校对标记是什么，别改稿。")
        preview=c.mem("context",ask=ask)
        assert preview["thread"]==context["thread"]
        assert any("杏仁衣架" in p["text"] and p["label"]=="对话历史" for p in preview["parts"])
        other=c.mem("context",ask={**ask,"conversation":"different"})
        assert other["thread"]!=context["thread"]
        assert all("杏仁衣架" not in p["text"] for p in other["parts"])
        second=c.call("chat",**ask)
        assert second[-1]["type"]=="result",second[-1].get("message")
        assert any(e.get("message")=="正在恢复上次对话…" for e in second)
        assert "杏仁衣架" in second[-1]["answer"]["reply"]
        assert (project/NOW).read_text()==HERE
        draft=c.mem("context",ask={**ask,"text":HERE+"他不再等待。"})
        assert draft["thread"]!=context["thread"]
        print("PASS actual thread/resume after relaunch, cross-chat isolation and newer draft starts clean",
              second[-1]["model"],second[-1]["deltas"],flush=True)

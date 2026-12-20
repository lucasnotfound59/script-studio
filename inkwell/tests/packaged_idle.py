"""Verify real default edit, save, vector and 10-minute unload timers. No fake clock or online model."""
from pathlib import Path
from tempfile import TemporaryDirectory
from time import monotonic, sleep
import json
import sys

from playwright.sync_api import sync_playwright, expect
from browser_support import read_required, end
from memory_app import packaged, seed, clone_model, until, NOW, HERE

out = Path(".runtime/rag/default-timers.json")
metrics = {}
def record(name, value):
    metrics[name] = value
    print(name, value, flush=True)
    out.write_text(json.dumps(metrics, ensure_ascii=False, indent=2))

with TemporaryDirectory(prefix="inkwell-rag-timers-") as temp:
    home=Path(temp).resolve()
    project=seed(home)
    model=clone_model(home)
    with packaged(sys.argv[1],home) as c:
        prefs=c.synced()["settings"]
        assert [prefs[k] for k in ("editIdleMs","autoSaveMs","vectorIdleMs","unloadMinutes","threads","results")]==[2000,3000,15000,10,2,7]
        assert not prefs["idleAnalysis"] and not prefs["finishAnalysis"]
        # Establish a clean initial vector index, then measure the default idle delay on an edit.
        c.config(mode="standard",vectorIdleMs=0)
        c.synced(True)
        c.config(vectorIdleMs=15000)
        with sync_playwright() as pw:
            browser=pw.chromium.launch(headless=True,channel="chrome")
            try:
                ctx=browser.new_context(viewport={"width":1380,"height":880},locale="zh-CN")
                ctx.add_cookies([{"url":c.origin+"/","name":"InkwellWindow","value":c.headers["Cookie"].split("=",1)[1],"httpOnly":True}])
                page=ctx.new_page()
                page.add_init_script("localStorage.setItem('ink-offline','true')")
                posts=[]
                page.on("request", lambda r: posts.append((r.url,monotonic())) if r.method=="POST" else None)
                page.goto(c.origin)
                expect(page.locator(".book")).to_contain_text("示例")
                page.locator(".file-row",has_text="第三章 青石路").click()
                expect(page.locator(".cm-content")).to_contain_text("青石门")
                read_required(page)
                end(page,"桥上的灯忽然灭了。")
                page.keyboard.insert_text("此刻，")
                t=monotonic()
                page.keyboard.insert_text("暮色落上门槛。")
                text=HERE+"此刻，暮色落上门槛。"
                expect(page.locator(".save")).to_have_text("待保存")
                while monotonic()-t<2.92:
                    drafts=c.mem("list",filter={"kind":"近期修改","q":"暮色"})["items"]
                    if drafts:
                        assert len(drafts)==1 and drafts[0]["status"]=="未保存"
                        assert (project/NOW).read_text()==HERE
                        record("draftSeconds",monotonic()-t)
                        break
                    page.wait_for_timeout(50)
                assert "draftSeconds" in metrics
                expect(page.locator(".save")).to_have_text("已保存",timeout=6000)
                t_save=monotonic()
                assert (project/NOW).read_text()==text
                stamps=[at for url,at in posts if url.endswith("/api/save")]
                assert len(stamps)==1
                record("saveRequestSeconds",stamps[0]-t)
                queued=until(c.state,lambda s:s["pendingVectors"]>0)
                count=queued["pendingVectors"]
                record("pendingAfterSave",count)
                assert 0<count<=3
                until(c.state,lambda s:s["pendingVectors"]<count,seconds=30)
                record("firstVectorSecondsAfterSave",monotonic()-t_save)
                done=c.synced(True)
                assert done["model"]["backend"]=="Metal"
                external=[url for url,_ in posts if url.endswith(("/api/chat","/api/account","/api/script-read")) or not url.startswith(c.origin+"/")]
                assert not external
                assert c.mem("jobs")==[]
                assert not (project/".inkwell/models").exists() and model.exists()
                record("observedExternalInferenceRequests",len(external))
                assert 1.8<=metrics["draftSeconds"]<3
                assert 2.8<=metrics["saveRequestSeconds"]<5.5
                assert 14<=metrics["firstVectorSecondsAfterSave"]<30
            finally:
                browser.close()
        # Poll only local status. Reading status must not keep the helper loaded.
        start=monotonic()
        while monotonic()-start<680:
            status=c.state()["model"]
            if status["state"]=="installed":
                break
            assert status["state"]=="ready",status["state"]
            sleep(2)
        elapsed=monotonic()-start
        assert status["state"]=="installed" and not status["backend"]
        assert 590<=elapsed<680,elapsed
        record("unloadSecondsAfterSettled",elapsed)
        assert (project/NOW).read_text()==text
        assert c.mem("jobs")==[]
        print("PASS real default timers, independent save and offline background work",flush=True)

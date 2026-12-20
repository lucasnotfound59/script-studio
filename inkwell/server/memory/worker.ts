import { parentPort, workerData } from "node:worker_threads"
import { setTimeout as pause } from "node:timers/promises"
import { z } from "zod"
import { LocalModel } from "./model.ts"
import { ProjectEngine } from "./engine.ts"

const port=parentPort!
const storage=String(workerData.storage)
const model=new LocalModel(storage,workerData.binary)
const projects=new Map<string,ProjectEngine>()
let active="",stopped=false,modelPaused=false
let foreground=0
function failure(e:unknown){
  if(e instanceof z.ZodError)return "记忆设置或条目格式无效，请检查输入。"
  if(e instanceof Error && !/SQLITE|[\\/]/i.test(e.message))return e.message.slice(0,220)
  return "知识库操作失败，请检查磁盘空间与项目权限。正文保存不受影响。"
}
function get(root:string) {
  let engine=projects.get(root)
  if(engine&&!engine.index.book.attached()){
    engine.shutdown();projects.delete(root)
    engine=undefined
  }
  if(!engine){
    engine=new ProjectEngine(root,storage,model)
    projects.set(root,engine)
  }
  return engine
}
async function execute(root:string,action:string,data:Record<string,unknown>) {
  if(action==="stop"){
    stopped=true
    model.cancel()
    for(const p of projects.values())p.shutdown()
    if(model.status().state!=="loading")model.release()
    return true
  }
  const engine=get(root)
  if(action==="activate" || !active)active=root
  if(action==="activate")return true
  if(action==="model"){
    switch(data.operation) {
      case "download":model.download();modelPaused=false;break
      case "cancel":model.cancel();break
      case "load":await model.load(engine.db.settings);modelPaused=false;break
      case "verify":await model.verify();break
      case "release":case "delete":
        modelPaused=true
        for(const p of projects.values())p.vectors.pause()
        if(data.operation==="release")model.release()
        else model.remove()
        break
      default:throw new Error("未知的模型操作。")
    }
    if(!modelPaused)for(const p of projects.values())p.vectors.reset()
    return model.status()
  }
  if(["config","rebuild","resume","retry"].includes(action))modelPaused=false
  if(action==="search"||action==="context"){
    foreground++
    try {
      // Don't wait for background vector jobs. Only flush the most recent
      // text changes so another open conversation sees them immediately.
      for(let i=0;i<3&&engine.pending.size;i++)await engine.textStep()
      return await engine.call(action,data)
    } finally { foreground-- }
  }
  return engine.call(action,data)
}
port.on("message", async ({root,id,action,data})=>{
  try {
    const result=await execute(root,action,data)
    port.postMessage({id,result})
    if(action==="stop")port.close()
  }catch(e){port.postMessage({id,error:failure(e)})}
})
async function run(){
  while(!stopped){
    let work=false
    for(const [root,engine] of projects){
      if(stopped)break
      const idx=engine.index
      try{
        if(!idx.book.attached()){
          engine.shutdown();projects.delete(root);continue
        }
        if(!idx.paused && root===active && Date.now()-idx.lastScan>=9000)idx.scan()
        if(await engine.textStep()){work=true;break}
        if(!modelPaused && !foreground && root===active && model.status().bytes>0 && model.status().state!=="error") {
          if(await engine.vectors.one()){work=true;break}
        }
      }catch(e){idx.lastError=failure(e);idx.lastScan=Date.now()}
    }
    if(!stopped)await pause(work?12:300)
  }
}
void run()

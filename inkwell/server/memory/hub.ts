import { Worker } from "node:worker_threads"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { Book, Problem } from "../files.ts"
import { desktopMode, helper } from "../desktop.ts"
import type { SavedChange } from "./indexer.ts"
import type { MemoryStats, MemorySettings } from "../../shared/memory.ts"

type Pending={ok:(result:unknown)=>void;fail:(e:Error)=>void;timer:NodeJS.Timeout}
type HubError={message:string;at:number}
export class MemoryHub {
  private worker?:Worker
  private storage:string
  private pending=new Map<string,Pending>()
  private active=""
  private closing=false
  private errors=new Map<string,HubError>()
  private deferred=new Set<string>()
  private prefs=new Map<string,MemorySettings>()
  constructor(storage:string){this.storage=storage}
  private start() {
    const url=new URL(import.meta.url.endsWith(".ts")?"./worker.ts":"./memory-worker.mjs",import.meta.url)
    const worker=new Worker(url,{workerData:{storage:this.storage,binary:desktopMode?helper("InkwellEmbed"):undefined},
      env:{PATH:"/usr/bin:/bin",LANG:"en_US.UTF-8",TMPDIR:process.env.TMPDIR||""}})
    this.worker=worker
    const lost=()=>{
      if(worker!==this.worker)return
      this.worker=undefined
      for(const wait of this.pending.values()){
        clearTimeout(wait.timer)
        wait.fail(new Error("知识库后台进程已停止，将在下次访问时恢复。"))
      }
      this.pending.clear()
    }
    worker.on("message",({id,result,error})=>{
      const wait=this.pending.get(id)
      if(!wait)return
      this.pending.delete(id);clearTimeout(wait.timer)
      if(error)wait.fail(new Problem(error))
      else wait.ok(result)
    })
    worker.on("error",lost)
    worker.on("exit",lost)
    return worker
  }
  isDeferred(book:Book){return this.deferred.has(book.root)}
  activate(book:Book,initial=false){
    this.active=book.root
    // Legacy "last project" may be a broad folder selected in a previous
    // version. Wait for the author's first action before creating .inkwell.
    if(initial && !book.info.sample && !existsSync(join(book.root,".inkwell","project.json"))){
      this.deferred.add(book.root)
      return
    }
    this.deferred.delete(book.root)
    this.notify(book,"activate")
  }
  activeProject(book:Book){return this.active===book.root}
  enabled(book:Book){return this.prefs.get(book.root)?.enabled!==false}
  remember(book:Book,settings:MemorySettings){this.prefs.set(book.root,settings)}
  known(book:Book){return this.prefs.get(book.root)}
  async call<T>(book:Book,action:string,data:Record<string,unknown>={}):Promise<T>{
    if(this.closing)throw new Problem("本机服务正在关闭。")
    if(!book.attached())throw new Problem("作品目录已变化，请重新选择。")
    const worker=this.worker??this.start()
    const id=randomUUID()
    const result=await new Promise<unknown>((ok,fail)=>{
      const timer=setTimeout(()=>{this.pending.delete(id);fail(new Error("知识库仍在处理，请稍后重试。"))},
        action==="model"?140000:action==="context"?14000:60000)
      this.pending.set(id,{ok,fail,timer})
      worker.postMessage({id,root:book.root,action,data})
    })
    if(action==="state")this.remember(book,(result as MemoryStats).settings)
    if(action==="config")this.remember(book,result as MemorySettings)
    if(["clear-error","retry","rebuild","rebuild-text","rebuild-doc","rebuild-vectors","retry-doc"].includes(action)){
      this.errors.delete(book.root)
    }
    return result as T
  }
  async state(book:Book) {
    const value=await this.call<MemoryStats>(book,"state")
    const previous=this.errors.get(book.root)
    if(previous){
      if(value.updated>previous.at && value.errors===0 && value.queued===0 && !value.lastError){
        this.errors.delete(book.root)
      }else{
        value.lastError=previous.message
      }
    }
    return value
  }
  async clearError(book:Book){
    this.errors.delete(book.root)
    await this.call(book,"clear-error")
  }
  notify(book:Book,action:string,data:Record<string,unknown>={}){
    if(this.closing||this.isDeferred(book))return
    void this.call(book,action,data).catch(e=>this.errors.set(book.root,{message:(e as Error).message,at:Date.now()}))
  }
  saved(book:Book,change:SavedChange){
    try {
      if(this.isDeferred(book))this.activate(book)
      this.notify(book,"save",{change})
    } catch(error){this.errors.set(book.root,{message:(error as Error).message,at:Date.now()})}
  }
  async shutdown(){
    if(!this.worker)return
    this.closing=true
    const worker=this.worker
    const id=randomUUID()
    await new Promise<void>(resolve=>{
      const timer=setTimeout(resolve,1600)
      this.pending.set(id,{ok:()=>resolve(),fail:()=>resolve(),timer})
      worker.postMessage({id,root:"",action:"stop",data:{}})
    })
    await worker.terminate()
  }
}

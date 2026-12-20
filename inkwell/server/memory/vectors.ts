import { vectorKey } from "../../shared/memory.ts"
import { type KnowledgeIndex, stamp } from "./indexer.ts"
import type { LocalModel } from "./model.ts"
import { withinBudget } from "./chunks.ts"

type VectorJob = { hash:string;body:string;id:string;doc:string;path:string;version:number;stamp:string }
export class Vectors {
  private index:KnowledgeIndex
  private model:LocalModel
  private jobs: VectorJob[]=[]
  private key=""
  private until=0
  private busy=false
  private serial=0
  private blocked=false
  writes=0
  constructor(index:KnowledgeIndex,model:LocalModel){this.index=index;this.model=model}
  get running(){return this.busy}
  reset(){
    this.jobs=[];this.key="";this.until=0;this.blocked=false;this.serial++
  }
  pause(){this.reset();this.blocked=true}
  private current(item:VectorJob){
    const current=this.index.db.get<{version:number;hash:string}>("SELECT d.version,c.hash FROM chunks c JOIN documents d ON c.document_id=d.id WHERE c.id=?",item.id)
    return current && current.version===item.version && current.hash===item.hash && stamp(this.index.book,item.path)?.stamp===item.stamp
  }
  async one(immediate=false){
    const {settings}=this.index.db
    const index=this.index,db=index.db
    if(this.busy||this.blocked||index.paused||!settings.enabled||settings.mode!=="standard")return false
    if(!immediate && (Date.now()-index.lastChange<settings.vectorIdleMs || this.until>Date.now()))return false
    const key=vectorKey(settings.dimensions)
    if(this.key!==key){this.jobs=[];this.key=key}
    if(!this.jobs.length) {
      this.jobs=db.all<VectorJob>("SELECT c.hash,c.id,c.body,d.id doc,d.path,d.version,d.stamp FROM chunks c JOIN documents d ON d.id=c.document_id WHERE NOT EXISTS (SELECT 1 FROM embeddings e WHERE e.hash=c.hash AND e.config=?) AND NOT EXISTS (SELECT 1 FROM indexing_jobs j WHERE j.kind='text' AND j.path=d.path) ORDER BY c.level DESC,c.rowid LIMIT 36",key)
      if(!this.jobs.length){this.until=Date.now()+5000;return false}
    }
    const job=this.jobs.shift()!
    if(!this.current(job) || db.get("SELECT 1 FROM embeddings WHERE hash=? AND config=?",job.hash,key)) return true
    this.busy=true
    const serial=this.serial
    try {
      const {vector}=await this.model.embed(withinBudget(job.body,960),settings)
      if(serial!==this.serial || index.paused || !this.current(job) || vectorKey(db.settings.dimensions)!==key)return true
      db.run("INSERT OR IGNORE INTO embeddings VALUES(?,?,?,?)",job.hash,key,vector.length,Buffer.from(vector.buffer,vector.byteOffset,vector.byteLength))
      this.writes++
      db.run("DELETE FROM indexing_jobs WHERE kind='vector' AND path=? AND hash=?",job.path,job.hash)
      return true
    }catch(error){
      if(serial!==this.serial)return false
      index.lastError="向量暂不可用，使用轻量检索。"+(error as Error).message
      db.run("INSERT OR REPLACE INTO indexing_jobs VALUES(?,'vector',?,'failed',?,?,1)",job.path,job.hash,index.lastError,Date.now())
      this.blocked=true
      return false
    }finally{this.busy=false}
  }
}

export function cosine(a:Float32Array,b:Float32Array) {
  if(a.length!==b.length)throw new Error("不同配置的向量不可混用。")
  let sum=0
  for(let i=0;i<a.length;i++)sum+=a[i]*b[i]
  return sum
}

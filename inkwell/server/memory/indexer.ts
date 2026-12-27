import { randomUUID } from "node:crypto"
import { statSync, lstatSync, realpathSync } from "node:fs"
import { join } from "node:path"
import { Book, hash } from "../files.ts"
import { type DocRow, type ChunkRow, MemoryDB, itemDefaults } from "./db.ts"
import { categoryOf, changeSpan, chapter, sliceText, terms, type ImportMark } from "./chunks.ts"
import { reusePlan } from "./incremental.ts"
import { factsFor, keyChange } from "./facts.ts"
import { title, type DocumentData } from "../../shared/types.ts"
import { vectorKey, type HealthJob, type MemoryHealth, type MemoryItem } from "../../shared/memory.ts"
import { characterPath, type Attribution, type ChangeGroup } from "../../shared/workbench.ts"

const hidden=/^(?:审稿\/(?:历史版本|操作记录|审稿起点|分场确认|验收快照)|[._]|全剧阅读本)|(?:^|\/)导入原件\//
export const indexable=(path:string)=>!hidden.test(path)
export function stamp(book:Book,path:string){
  const file=join(book.root,path)
  const info=lstatSync(file,{throwIfNoEntry:false})
  if(!info||!info.isFile()||realpathSync(file)!==file) return null
  const stat=statSync(file,{bigint:true})
  return {stamp:[stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(":"),inode:[stat.dev,stat.ino].join(":")}
}
const now=()=>Date.now()
export type IndexJob={ path:string; hash:string; kind:string; state:string; error?:string; updated?:number; tries:number }
export type EventDetail=Attribution & {before:string;after:string;from:number;status?:string}
export type SavedChange={path:string;prior:string;body:string;hash:string;events:ChangeGroup[];actor?:string}
type ChangeRow={id:string;document_id:string;path:string;at:number;actor:string;operation:string;before_text:string;after_text:string;
  revision_before:number;revision_after:number;start_offset:number;status:string;meta:string}

export function expandEvents(before:string, after:string, groups:ChangeGroup[], fallback:Attribution) {
  let text=before
  const events:EventDetail[]=[]
  for (const group of groups) {
    const {edits,...actor}=group
    const start=text
    for(const e of edits){
      if(e.from<0||e.from>e.to||e.to>text.length) throw new Error("修改位置变化，请重建当前文档索引。")
      text=text.slice(0,e.from)+e.insert+text.slice(e.to)
    }
    if(start!==text){
      const delta=changeSpan(start,text)
      events.push({...actor,from:delta.from,before:delta.before,after:delta.after})
    }
  }
  if(!events.length || text!==after){
    const delta=changeSpan(before,after)
    return before===after?[]:[{...fallback,from:delta.from,before:delta.before,after:delta.after}]
  }
  return events
}
function operation(e:EventDetail){
  if (e.action!=="编辑正文")return e.action
  return !e.before?"新增":!e.after?"删除":"替换"
}

export class KnowledgeIndex {
  db:MemoryDB
  book:Book
  paused=false
  lastError=""
  updated=0
  processed=0
  scheduled=0
  lastChange=0
  lastScan=0
  epoch=0
  constructor(root:string,storage:string){
    this.book=new Book(root,storage)
    this.db=new MemoryDB(root)
    this.lastError=this.db.recovery
    this.paused=this.db.meta("paused")==="true"
    this.scan(true)
  }
  enqueue(path:string,digest="",force=false) {
    if(!indexable(path))return
    const job=this.db.get<IndexJob>("SELECT * FROM indexing_jobs WHERE path=? AND kind='text'",path)
    if(job && !force && (!digest||job.hash===digest))return
    this.db.run("INSERT OR REPLACE INTO indexing_jobs VALUES(?,'text',?,'waiting','',?,0)",path,digest,now())
    this.lastChange=now()
    if(!job)this.scheduled++
  }
  status() {
    const jobs=this.db.all<{state:string;n:number}>("SELECT state,count(*) n FROM indexing_jobs GROUP BY state")
    const errors=jobs.find(j=>j.state==="failed")?.n??0
    const queued=jobs.reduce((n,j)=>n+j.n,0)
    const total=this.db.get<{n:number}>("SELECT count(*) AS n FROM chunks")!.n
    const config=vectorKey(this.db.settings.dimensions)
    const embeddings=this.db.get<{n:number}>("SELECT count(*) n FROM chunks c WHERE EXISTS (SELECT 1 FROM embeddings e WHERE e.config=? AND e.hash=c.hash)",config)!.n
    return {
      uuid:this.db.uuid,documents:this.db.get<{n:number}>("SELECT count(*) n FROM documents")!.n,
      chunks:total,embeddings,queued,errors,done:this.processed,total:Math.max(this.scheduled,queued),
      pendingVectors:this.db.settings.mode==="standard" ? total-embeddings:0,settings:this.db.settings,
      analysis:this.db.get<{n:number}>("SELECT count(*) n FROM analyses WHERE state IN ('queued','running','paused','error')")!.n,
      bytes:this.db.bytes(),facts:this.db.get<{n:number}>("SELECT count(*) n FROM facts")!.n,
      updated:this.updated,paused:this.paused,lastError:this.lastError,backupCount:this.db.backups().length
    }
  }
  clearChunk(row:number){
    this.db.run("DELETE FROM search WHERE rowid=?",row)
    this.db.run("DELETE FROM chunks WHERE rowid=?",row)
  }
  invalidate(doc:DocRow) {
    for (const c of this.db.all<{rowid:number}>("SELECT rowid FROM chunks WHERE document_id=?",doc.id))this.clearChunk(c.rowid)
    this.db.run("UPDATE edit_events SET status='失效' WHERE document_id=? AND status='有效'",doc.id)
    this.db.run("DELETE FROM documents WHERE id=?",doc.id)
    this.db.run("DELETE FROM metadata WHERE key=?","cast-"+doc.id)
    this.db.run("DELETE FROM indexing_jobs WHERE path=?",doc.path)
    this.db.run("DELETE FROM drafts WHERE path=?",doc.path)
    this.db.run("UPDATE analyses SET state='stale' WHERE path=?",doc.path)
    this.db.run("UPDATE impacts SET state='失效' WHERE source=? OR target=?",doc.path,doc.path)
    this.epoch++
  }
  scan(checkHash=false){
    this.lastScan=now()
    const db=this.db
    const known=db.docIndex()
    const current=this.book.refresh().files.filter(indexable)
    const paths=new Set(current)
    const previous=new Map(known.map(d=>[d.path,d]))
    const missing=new Map(known.filter(d=>!paths.has(d.path)).map(d=>[d.id,d]))
    const files=current.map(path=>({path,meta:stamp(this.book,path)}))
    let renamed=false
    db.transaction(()=>{
      for (const {path,meta} of files){
        if(!meta) continue
        let old=previous.get(path)
        if(old?.stamp===meta.stamp&&!checkHash)continue
        let digest=""
        if(!old && missing.size) {
          let match=[...missing.values()].filter(d=>d.inode===meta.inode)
          if(!match.length) {
            try{digest=this.book.read(path).hash;match=[...missing.values()].filter(d=>d.hash===digest)}
            catch(e){this.lastError=String((e as Error).message)}
          }
          if(match.length===1){
            old=match[0]
            missing.delete(old.id)
            db.run("UPDATE documents SET path=?,stamp='' WHERE id=?",path,old.id)
            db.run("UPDATE edit_events SET path=? WHERE document_id=?",path,old.id)
            db.run("UPDATE knowledge_sources SET path=? WHERE path=?",path,old.path)
            db.run("UPDATE drafts SET path=? WHERE path=?",path,old.path)
            db.run("UPDATE analyses SET state='stale' WHERE path=?",old.path)
            db.run("UPDATE impacts SET state='失效' WHERE source=? OR target=?",old.path,old.path)
            db.run("DELETE FROM indexing_jobs WHERE path=?",old.path)
            for(const m of db.manual()) if(m.path===old.path){db.put({...m,path});renamed=true}
            this.enqueue(path,"",true)
            continue
          }
        }
        if(old&&checkHash){
          try{digest=this.book.read(path).hash}
          catch(e){this.lastError=(e as Error).message}
          if (old.hash===digest&&old.stamp===meta.stamp)continue
        }
        this.enqueue(path,digest)
      }
      for(const d of missing.values())this.invalidate(d)
      for(const job of db.all<IndexJob>("SELECT * FROM indexing_jobs")) if(!paths.has(job.path))db.run("DELETE FROM indexing_jobs WHERE path=?",job.path)
      if(missing.size)this.prune()
    })
    if(renamed)db.persist()
  }
  prune() {
    this.db.run("DELETE FROM embeddings WHERE NOT EXISTS (SELECT 1 FROM chunks WHERE chunks.hash=embeddings.hash)")
  }
  rebuild(){
    this.db.backup()
    this.db.transaction(()=>{
      this.db.run("DELETE FROM search")
      this.db.run("DELETE FROM chunks")
      this.db.run("DELETE FROM facts")
      this.db.run("DELETE FROM embeddings")
      this.db.run("DELETE FROM indexing_jobs")
      this.db.run("UPDATE documents SET stamp=''")
    })
    this.processed=this.scheduled=0;this.paused=false;this.lastError=""
    this.db.set("paused","false")
    this.scan()
  }
  rebuildText(){
    this.db.backup()
    this.db.transaction(()=>{
      this.db.run("DELETE FROM search")
      this.db.run("DELETE FROM chunks")
      this.db.run("DELETE FROM facts")
      this.db.run("DELETE FROM indexing_jobs WHERE kind='text'")
      this.db.run("UPDATE documents SET stamp=''")
    })
    this.processed=this.scheduled=0;this.paused=false;this.lastError=""
    this.db.set("paused","false")
    this.scan()
  }
  rebuildDoc(path:string){
    const doc=this.db.doc(path)
    this.db.transaction(()=>{
      if(doc){
        for(const c of this.db.all<{rowid:number}>("SELECT rowid FROM chunks WHERE document_id=?",doc.id))this.clearChunk(c.rowid)
        this.db.run("DELETE FROM facts WHERE document_id=?",doc.id)
        this.db.run("UPDATE documents SET stamp='' WHERE id=?",doc.id)
      }
      this.db.run("DELETE FROM indexing_jobs WHERE path=?",path)
    })
    this.paused=false
    this.db.set("paused","false")
    this.book.refresh()
    if(this.book.info.files.includes(path)&&indexable(path)){
      this.enqueue(path,"",true)
    }else if(doc){
      this.invalidate(doc)
    }
    if(!this.db.get("SELECT 1 FROM indexing_jobs WHERE state='failed' LIMIT 1"))this.lastError=""
  }
  rebuildVectors(){
    const config=vectorKey(this.db.settings.dimensions)
    const before=this.db.get<{n:number}>("SELECT count(*) n FROM embeddings WHERE config=?",config)?.n??0
    this.db.transaction(()=>{
      this.db.run("DELETE FROM embeddings WHERE config=?",config)
      this.db.run("DELETE FROM indexing_jobs WHERE kind='vector'")
    })
    this.paused=false
    this.db.set("paused","false")
    if(!this.db.get("SELECT 1 FROM indexing_jobs WHERE state='failed' LIMIT 1"))this.lastError=""
    return before
  }
  retryDoc(path:string){
    this.paused=false
    this.db.set("paused","false")
    const changed=this.db.run("UPDATE indexing_jobs SET hash='',state='waiting',error='',tries=0,updated=? WHERE path=? AND kind='text'",now(),path)
    this.db.run("DELETE FROM indexing_jobs WHERE path=? AND kind='vector' AND state='failed'",path)
    if(!changed.changes){
      this.book.refresh()
      if(this.book.info.files.includes(path)&&indexable(path))this.enqueue(path,"",true)
    }
    if(!this.db.get("SELECT 1 FROM indexing_jobs WHERE state='failed' LIMIT 1"))this.lastError=""
  }
  clearError(){
    this.lastError=""
  }
  health():MemoryHealth{
    const config=vectorKey(this.db.settings.dimensions)
    const total=this.db.get<{n:number}>("SELECT count(*) n FROM chunks")?.n??0
    const embeddings=this.db.get<{n:number}>("SELECT count(*) n FROM chunks c WHERE EXISTS (SELECT 1 FROM embeddings e WHERE e.config=? AND e.hash=c.hash)",config)?.n??0
    const totalVectors=this.db.get<{n:number}>("SELECT count(*) n FROM embeddings")?.n??0
    const docs=this.db.docIndex()
    const docByPath=new Map(docs.map(d=>[d.path,d]))
    const rawJobs=this.db.all<IndexJob>("SELECT path,kind,hash,state,error,updated,tries FROM indexing_jobs ORDER BY updated DESC")
    const failed:HealthJob[]=[]
    const stale:HealthJob[]=[]
    const pending:HealthJob[]=[]
    const seen=new Set<string>()
    for(const j of rawJobs){
      seen.add(j.path)
      const doc=docByPath.get(j.path)
      let status:HealthJob["status"]="pending"
      if(j.state==="failed")status="failed"
      else if(j.state==="stale"||(j.hash&&doc&&doc.hash!==j.hash))status="stale"
      else if(j.state==="running")status="running"
      const entry:HealthJob={
        path:j.path,kind:j.kind,state:j.state,error:j.error??"",updated:j.updated??0,tries:j.tries??0,status
      }
      if(status==="failed")failed.push(entry)
      else if(status==="stale")stale.push(entry)
      else pending.push(entry)
    }
    for(const doc of docs){
      if(seen.has(doc.path))continue
      let diskStamp:string|undefined
      try{diskStamp=stamp(this.book,doc.path)?.stamp}catch{diskStamp=undefined}
      if(!diskStamp || diskStamp!==doc.stamp){
        stale.push({
          path:doc.path,kind:"text",state:"stale",
          error:!diskStamp?"磁盘文件已移动或无法读取":"磁盘内容已变更，待重新同步",
          updated:doc.updated,tries:0,status:"stale"
        })
      }
    }
    const manualSecrets=this.db.manual().filter(m=>m.status!=="忽略"&&(m.kind==="秘密"||m.reveal>0||m.knownBy.length>0)).length
    const factSecrets=this.db.get<{n:number}>("SELECT count(*) n FROM facts WHERE kind='秘密'")?.n??0
    return {
      failed,stale,pending,jobs:[...failed,...stale,...pending],
      unvectorized:Math.max(0,total-embeddings),
      spoilerGated:manualSecrets+factSecrets,
      storage:this.db.storageBreakdown(),
      lastError:this.lastError,paused:this.paused,updated:this.updated,
      documents:docs.length,chunks:total,embeddings,totalVectors,
      mode:this.db.settings.mode,modelState:"missing"
    }
  }
  retry(){
    this.paused=false;this.lastError=""
    this.db.set("paused","false")
    this.db.run("UPDATE indexing_jobs SET state='waiting',error='',tries=0 WHERE state='failed'")
    this.scan()
  }
  async drainOne(){
    if(this.paused)return false
    const job=this.db.get<IndexJob>("SELECT * FROM indexing_jobs WHERE kind='text' AND state='waiting' ORDER BY updated LIMIT 1")
    if(!job)return false
    this.db.run("UPDATE indexing_jobs SET state='running',tries=tries+1 WHERE path=? AND kind='text'",job.path)
    try {
      if(!this.book.info.files.includes(job.path))this.book.refresh()
      const meta=stamp(this.book,job.path)
      if(!meta){this.scan();return true}
      const current=this.book.read(job.path)
      this.sync(current,meta)
    } catch(e) {
      this.lastError=(e as Error).message.slice(0,240)
      this.db.run("UPDATE indexing_jobs SET state='failed',error=? WHERE path=?",this.lastError,job.path)
    }
    return true
  }
  sync(current:DocumentData,meta:{stamp:string;inode:string},saved?:SavedChange) {
    const db=this.db
    const {path,hash:digest,text}=current
    const old=db.doc(path)
    const changed=old?.hash!==digest
    const version=(old?.version??0)+Number(changed)
    const origin=saved?.actor||saved?.events.at(-1)?.kind||(old&&changed?"external":old?.origin)||"author"
    const doc: DocRow={id:old?.id??randomUUID(),path,hash:digest,...meta,title:title(path),category:categoryOf(path,this.book.info.studio),
      chapter:chapter(path),version,body:text,origin,status:"draft",updated:changed?now():old!.updated}
    const rows=db.all<ChunkRow & {rowid:number}>("SELECT rowid,* FROM chunks WHERE document_id=? ORDER BY start_offset",doc.id)
    const oldByHash=new Map<string,typeof rows>()
    for(const row of rows) {
      const key=row.level+":"+row.hash
      const pool=oldByHash.get(key)??[]
      pool.push(row);oldByHash.set(key,pool)
    }
    const sources=db.all<{metadata:string}>("SELECT metadata FROM knowledge_sources WHERE path=? AND hash=?",path,digest).map(r=>JSON.parse(r.metadata) as ImportMark)
    const cards=this.book.info.files.filter(characterPath).map(title)
    const castKey=hash(JSON.stringify(cards))
    const plan=old&&changed&&old.title===doc.title&&db.meta("cast-"+doc.id)===castKey?
      reusePlan(old.body,text,saved?.prior===old.body?saved.events:[],rows):undefined
    const pieces=sliceText(path,text,this.book.info.studio,cards,sources,plan)
    const reuse=pieces.map(p=>oldByHash.get(p.level+":"+p.digest)?.shift())
    const assigned=new Set(reuse.map(r=>r?.id))
    const spare=rows.filter(row=>!assigned.has(row.id))
    const ids=pieces.map((p,i)=>{
      if(reuse[i])return reuse[i]!.id
      const old=spare.findIndex(r=>r.level===p.level && r.start_offset<=p.to && r.end_offset>=p.from)
      return old<0?randomUUID():spare.splice(old,1)[0].id
    })
    const keep=new Set(ids)
    const priorById=new Map(rows.map(r=>[r.id,r]))
    if(stamp(this.book,path)?.stamp!==meta.stamp) {this.enqueue(path,"",true);return}
    const baseline=saved&&old?.hash===digest?saved.prior:old?.body??saved?.prior??text
    const events=saved?expandEvents(saved.prior,text,saved.events,{kind:"author",label:"作者",action:"编辑正文"}):
      old&&changed ? expandEvents(old.body,text,[],{kind:"external",label:"外部文件",action:"外部修改"}):[]
    let affected=0
    db.transaction(()=>{
      db.run("INSERT INTO documents VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET path=excluded.path,version=excluded.version,hash=excluded.hash,inode=excluded.inode,stamp=excluded.stamp,title=excluded.title,chapter=excluded.chapter,category=excluded.category,origin=excluded.origin,updated=excluded.updated,body=excluded.body",
        doc.id,path,version,digest,meta.inode,meta.stamp,doc.title,doc.chapter,doc.category,doc.status,doc.origin,doc.updated,text)
      const raw=db.sqlite.prepare("INSERT INTO chunks VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)")
      const lookup=db.sqlite.prepare("INSERT INTO search(rowid,terms,heading) VALUES(?,?,?)")
      const facts=db.sqlite.prepare("INSERT OR REPLACE INTO facts VALUES(?,?,?,?,?,?)")
      for(const row of rows)if(!keep.has(row.id)){
        this.clearChunk(row.rowid)
        db.run("DELETE FROM facts WHERE chunk_id=?",row.id)
      }
      for(const [i,piece] of pieces.entries()){
        const id=ids[i], prior=priorById.get(id), parent=piece.parent<0?"":ids[piece.parent]
        const metadata=JSON.stringify({people:piece.people,keywords:piece.keywords,events:piece.events,source:piece.source})
        if(prior && prior.hash===piece.digest && prior.meta===metadata && prior.title===piece.title && prior.category===piece.category && prior.location===piece.location){
          if(prior.start_offset!==piece.from || prior.end_offset!==piece.to || prior.parent_id!==parent || prior.scene!==piece.scene){
            db.run("UPDATE chunks SET start_offset=?,end_offset=?,scene=?,parent_id=? WHERE id=?",piece.from,piece.to,piece.scene,parent,id)
          }
          if(prior.start_offset===piece.from && prior.scene===piece.scene && old?.path===doc.path && old.title===doc.title) continue
        } else {
          if(prior)this.clearChunk(prior.rowid)
          const row=raw.run(id,doc.id,parent,piece.level,piece.from,piece.to,piece.title,piece.digest,piece.text,metadata,piece.scene,piece.category,piece.location)
          lookup.run(row.lastInsertRowid,terms(piece.text,true).join(" "),terms(piece.title+" "+piece.people.join(" ")+" "+piece.location,true).join(" "))
          affected++
        }
        db.run("DELETE FROM facts WHERE chunk_id=?",id)
        for (const fact of factsFor(doc,piece,id))facts.run(fact.id,doc.id,id,version,fact.kind,JSON.stringify(fact))
      }
      db.run("UPDATE facts SET version=? WHERE document_id=? AND version<>?",version,doc.id,version)
      if(changed) {
        db.run("UPDATE analyses SET state='stale' WHERE path=? AND hash<>?",path,digest)
        db.run("UPDATE impacts SET state='失效' WHERE source=? OR target=?",path,path)
      }
      let rolling=baseline
      if(saved&&saved.prior!==baseline) {
        const gap=changeSpan(baseline,saved.prior)
        this.rebaseEvents(doc.id,gap)
        rolling=saved.prior
        this.record({...doc,body:rolling},{...gap,kind:"external",label:"外部文件",action:"外部修改"},old?.version??0)
      }
      for(const e of events) {
        this.rebaseEvents(doc.id,e)
        rolling=rolling.slice(0,e.from)+e.after+rolling.slice(e.from+e.before.length)
        this.record({...doc,body:rolling},e,old?.version??0)
      }
      db.run("DELETE FROM drafts WHERE path=?",path)
      db.run("DELETE FROM indexing_jobs WHERE path=? AND kind='text'",path)
      db.run("DELETE FROM indexing_jobs WHERE path=? AND kind='vector' AND hash NOT IN (SELECT hash FROM chunks WHERE document_id=?)",path,doc.id)
      db.set("cast-"+doc.id,castKey)
      db.set("lastIndexed",JSON.stringify({path,affected,total:pieces.length,version,reused:plan?.reused??0,
        dirty:plan?[plan.from,plan.to]:undefined}))
      if(old&&changed)this.prune()
    })
    if(changed && old && (characterPath(path)||["人物档案","世界观","秘密","时间线"].includes(doc.category)))
      this.findImpacts(doc,old.body)
    this.processed++
    this.updated=now()
    this.lastChange=now()
    if(!db.get("SELECT 1 FROM indexing_jobs WHERE state='failed' LIMIT 1"))this.lastError=""
    if(changed)this.epoch++
  }

  private rebaseEvents(docID:string,delta:{from:number;before:string;after:string}) {
    // Keep the original revisions in the audit log. Only the current anchor
    // moves. A later change inside the quoted span invalidates that evidence.
    const end=delta.from+delta.before.length
    const rows=this.db.all<ChangeRow>("SELECT * FROM edit_events WHERE document_id=? AND status='有效' ORDER BY at DESC,rowid DESC LIMIT 300",docID)
    for(const row of rows){
      if(row.start_offset>=end){
        const next=row.start_offset+delta.after.length-delta.before.length
        if(next!==row.start_offset)this.db.run("UPDATE edit_events SET start_offset=? WHERE id=?",next,row.id)
      }else if(row.start_offset+row.after_text.length>delta.from){
        this.db.run("UPDATE edit_events SET status='失效' WHERE id=?",row.id)
      }
    }
  }
  record(doc:DocRow,e:EventDetail,prior:number){
    const at=e.at??now()
    const id=e.eventId||randomUUID()
    const {before,after,from,...meta}=e
    const status=e.status || (after && doc.body.slice(from,from+after.length)===after ? "有效" : after?"失效":"删除")
    if (/^撤销/.test(e.action) && e.proposal) this.db.run("UPDATE edit_events SET status='已撤销' WHERE json_extract(meta,'$.proposal')=?",e.proposal)
    this.db.run("INSERT OR REPLACE INTO edit_events VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",id,doc.id,doc.path,at,e.kind,operation(e),
      before.slice(0,8000),after.slice(0,8000),prior,doc.version,from,status,JSON.stringify(meta))
  }
  changes(limit=50): MemoryItem[] {
    const rows=this.db.all<ChangeRow&{live:number}>("SELECT e.*,d.version AS live FROM edit_events e LEFT JOIN documents d ON d.id=e.document_id ORDER BY e.at DESC,e.rowid DESC LIMIT ?",limit)
    return rows.map(r=>{
      const meta=JSON.parse(r.meta) as Attribution
      const text=r.after_text||"已删除一段文字"
      return {...itemDefaults,id:"edit-"+r.id,kind:"近期修改",title:meta.label+" · "+r.operation,text,path:r.path,
        version:r.status==="有效"&&r.live?r.live:r.revision_after,chapter:chapter(r.path),origin:r.actor,status:r.status,from:r.start_offset,
        to:r.start_offset+r.after_text.length,time:r.at,reason:meta.reason,
        details:JSON.stringify({before:r.before_text,after:r.after_text,revisionBefore:r.revision_before,revisionAfter:r.revision_after,...meta})}
    })
  }
  findImpacts(doc:DocRow,old:string) {
    const {from}=changeSpan(old,doc.body)
    const around=(s:string)=>s.slice(s.lastIndexOf("\n",Math.max(0,from-1))+1, s.indexOf("\n",from)<0?Math.min(from+200,s.length):s.indexOf("\n",from)).slice(0,250)
    const before=around(old),after=around(doc.body)
    const keys=keyChange(before,after,doc.body,doc.title)
    if(!keys.length)return
    const rows=this.db.all<{path:string;version:number;body:string;start_offset:number}>(
      "SELECT d.path,d.version,c.body,c.start_offset FROM chunks c JOIN documents d ON d.id=c.document_id WHERE c.level=2 AND d.id<>? AND d.path NOT LIKE '参考资料/%' LIMIT 15000",doc.id)
    const seen=new Set<string>()
    for(const r of rows){
      const matches=keys.filter(k=>r.body.includes(k))
      if(!matches.length||seen.has(r.path)||(!matches.includes(doc.title) && matches.length<2 && !matches.includes(before)))continue
      seen.add(r.path)
      const id="impact-"+hash(doc.id+doc.version+r.path).slice(0,35)
      const pos=r.body.indexOf(matches[0])
      const from=r.start_offset+Math.max(0,pos-90)
      const item:MemoryItem={...itemDefaults,id,kind:"待核对",title:doc.title+" · 关联检查",status:"待核对",origin:"本地索引",
        reason:"「"+doc.path+"」由“"+before+"”变成“"+after+"”。关联到 "+matches.join("、"),path:r.path,version:r.version,chapter:chapter(r.path),
        text:r.body.slice(Math.max(0,pos-90),pos+140),from,to:r.start_offset+Math.min(r.body.length,pos+140),time:now()}
      this.db.run("INSERT OR REPLACE INTO impacts VALUES(?,?,?,?,?,?,?)",id,doc.path,doc.version,r.path,r.version,"待核对",JSON.stringify(item))
      if(seen.size>=60)break
    }
  }
}

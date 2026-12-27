import { randomUUID } from "node:crypto"
import { existsSync, lstatSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { atomic, hash, Problem } from "../files.ts"
import { memoryKinds, type DiagnosticReport, type DocAnalysisStatus, type MemoryItem, type MemorySettings, type MemorySearch, type SourceMap } from "../../shared/memory.ts"
import { itemDefaults, itemSchema, settingsFor, type MemoryDB } from "./db.ts"
import { chapter, terms, type ImportMark } from "./chunks.ts"
import { expandEvents, KnowledgeIndex, stamp, type SavedChange, type EventDetail } from "./indexer.ts"
import { LocalModel } from "./model.ts"
import { Retriever, memoryItems, permitted, type Scope } from "./search.ts"
import { Vectors } from "./vectors.ts"

export type SuggestScope = { path:string; current:string; prompt:string; query:string; allowed?:string[]; exclude:string[];
  forced:string[]; task:string; stage:string; hide:string[]; viewpoint?:MemorySettings["viewpoint"]; character?:string; retrievalTask?:MemorySearch["task"] }
export type Hints = { hits:MemoryItem[]; decisions:MemoryItem[]; recent:MemoryItem[]; warning:string; epoch:string; revision?:string; elapsed:number;
  settings:MemorySettings; scope:Scope; currentEdits?:MemoryItem[]; suppressed:string[] }
type SourceSeed={ path:string; detail:SourceMap; quote:string; name:string; sourceHash:string }
export type AnalysisJob = { id:string;path:string;hash:string;state:string;provider:string;reason:string;created:number;error:string }

function safeMessage(e:unknown) {
  return e instanceof z.ZodError ? "请检查记忆内容、分类或设置中的数值范围。" :
    e instanceof Error ? e.message.slice(0,250) : "知识库暂时不可用。"
}
export class ProjectEngine {
  index:KnowledgeIndex
  model:LocalModel
  retriever:Retriever
  vectors:Vectors
  pending=new Map<string,SavedChange[]>()
  lastActivity=Date.now()
  obsolete=new Set<string>()
  get db(){return this.index.db}
  constructor(root:string,storage:string,model:LocalModel){
    this.model=model
    this.index=new KnowledgeIndex(root,storage)
    this.retriever=new Retriever(this.index,this.model)
    this.vectors=new Vectors(this.index,this.model)
    importSources(this.db)
    // Never rely on an imported project's settings to authorize online analysis.
    this.db.settings={...this.db.settings,idleAnalysis:false,finishAnalysis:false}
  }
  shutdown(){this.vectors.pause();this.db.close()}
  async textStep(){
    const idx=this.index
    if(idx.paused)return false
    const task=this.pending.entries().next().value
    if(!task)return idx.drainOne()
    const [path,changes]=task
    this.pending.delete(path)
    try {
      if(!idx.book.info.files.includes(path))idx.book.refresh()
      const latest=idx.book.read(path),meta=stamp(idx.book,path)
      const last=changes.at(-1)!
      if(latest.hash===last.hash && meta) {
        let prior=changes[0].prior
        const events=changes.flatMap(change=>change.events)
        const valid=changes.every((c,i)=>!i || c.prior===changes[i-1].body)
        if(!valid)prior=idx.db.doc(path)?.body??prior
        idx.sync(latest,meta,{...last,prior,events:valid?events:[]})
        if(valid && events.some(event=>event.kind==="author"))this.observeAuthorEdits(path)
      } else idx.enqueue(path,latest.hash,true)
    }catch(error){idx.lastError=safeMessage(error);idx.enqueue(path,"",true)}
    return true
  }
  saved(change:SavedChange){
    const list=this.pending.get(change.path)??[]
    list.push(change)
    this.pending.set(change.path,list)
    this.index.enqueue(change.path,change.hash,true)
    this.lastActivity=Date.now()
    this.obsolete.add(change.path)
  }

  private observeAuthorEdits(path:string){
    const rows=this.db.all<{before_text:string;after_text:string;path:string;revision_after:number;at:number;status:string;operation:string}>(
      "SELECT before_text,after_text,path,revision_after,at,status,operation FROM edit_events WHERE path=? AND actor='author' AND status IN ('有效','删除') ORDER BY at DESC LIMIT 80",path)
    if(rows.length<2)return
    const rules:[string,string,(row:{before_text:string;after_text:string;operation:string})=>boolean][]=[
      ["author-direct-emotion","高强度情绪优先通过动作、停顿或具体物件表现，减少直接解释情绪。",
        row=>/(感到|觉得|感受到|意识到).{0,18}(难过|痛苦|害怕|愤怒|委屈|悲伤|紧张|孤独|失望)/.test(row.before_text)
          && !/(感到|觉得|感受到|意识到).{0,18}(难过|痛苦|害怕|愤怒|委屈|悲伤|紧张|孤独|失望)/.test(row.after_text)],
      ["author-keep-detail","修改时倾向保留原有的具体细节，避免用概括性句子替换细节。",
        row=>row.before_text.length>=24&&row.after_text.length>0&&row.after_text.length<row.before_text.length*0.6
          &&/[“”‘’「」]|[，。！？、]/.test(row.before_text)&&!/[“”‘’「」]|[，。！？、]/.test(row.after_text)],
      ["author-avoid-explanation","优先删除总结人物状态或主题的解释性句子，让读者从场景自行判断。",
        row=>/(说明|意味着|表明|这说明|他知道自己|她明白自己|他们终于明白)/.test(row.before_text)
          && !/(说明|意味着|表明|这说明|他知道自己|她明白自己|他们终于明白)/.test(row.after_text)]
    ]
    let changed=false
    for(const [key,rule,match] of rules){
      const hits=rows.filter(match)
      if(hits.length<2)continue
      const id="author-pattern-"+hash(key).slice(0,24)
      const evidence=hits.slice(0,4).map(r=>r.path+" · 第 "+r.revision_after+" 版 · "+(r.operation||"修改")).join("\n")
      const stored=this.db.get<{body:string}>("SELECT body FROM manual WHERE id=?",id)
      if(stored){
        const current=JSON.parse(stored.body) as MemoryItem
        if(current.status==="忽略"||current.status==="失效")continue
        this.db.put({...current,details:evidence,reason:"最近有 "+hits.length+" 次相近的作者修改，请判断是否反映稳定偏好。",updated:Date.now()})
      }else{
        this.db.put({...itemDefaults,id,kind:"文风记忆",title:"从作者修改中发现的倾向",text:rule,status:"候选",origin:"本地归纳",pinned:false,
          reason:"最近有 "+hits.length+" 次相近的作者修改，请判断是否反映稳定偏好。",details:evidence,time:Date.now(),updated:Date.now()})
      }
      changed=true
    }
    if(changed){this.db.persist();this.index.epoch++}
  }

  private authorEvidence(path:string){
    return this.db.all<{at:number;actor:string;operation:string;before_text:string;after_text:string;revision_before:number;revision_after:number;status:string;meta:string}>(
      "SELECT at,actor,operation,before_text,after_text,revision_before,revision_after,status,meta FROM edit_events WHERE path=? ORDER BY at DESC LIMIT 24",path
    ).map(row=>({
      at:row.at, actor:row.actor, operation:row.operation, before:row.before_text.slice(0,1200), after:row.after_text.slice(0,1200),
      revisionBefore:row.revision_before, revisionAfter:row.revision_after, status:row.status, meta:row.meta
    }))
  }
  configure(input:unknown) {
    const settings=settingsFor(input)
    if(settings.viewpoint==="character"&&!settings.character.trim())throw new Problem("角色视角需要指定人物。")
    if(settings.keywordWeight===0&&settings.semanticWeight===0)throw new Problem("请至少保留一个检索渠道的权重。")
    const previous=this.db.settings
    if(previous.threads!==settings.threads && this.model.status().state==="ready" && !this.model.status().inUse)this.model.release()
    this.db.settings=settings
    this.db.set("settings",JSON.stringify({...settings,idleAnalysis:false,finishAnalysis:false}))
    if(settings.mode==="standard"&&settings.enabled)this.vectors.reset()
    else this.vectors.pause()
    this.index.epoch++
    this.db.persist()
    return settings
  }
  sources(items:SourceSeed[]){
    this.index.book.refresh()
    const db=this.db
    const docs=new Map<string,{text:string;hash:string}>()
    const ends=new Map<string,number>()
    db.transaction(()=>{
      for(const seed of items) {
        if(!this.index.book.info.files.includes(seed.path)) continue
        const doc=docs.get(seed.path)??this.index.book.read(seed.path)
        docs.set(seed.path,doc)
        const text=seed.quote.trim()
        if(!text) continue
        const begin=ends.get(seed.path)??0
        let from=doc.text.indexOf(text,begin)
        let length=text.length
        if(from<0) {
          const line=text.split("\n").map(v=>v.trim()).filter(s=>s.length>=3).sort((a,b)=>b.length-a.length)[0]
          if(!line)continue
          from=doc.text.indexOf(line,begin)
          if(from<0)continue
          length=line.length
        }
        const to=from+length
        ends.set(seed.path,to)
        const id=hash(seed.path+seed.detail.id+seed.sourceHash)
        const mark:ImportMark={...seed.detail,from,to,id,sourceName:seed.name,sourceHash:seed.sourceHash} as ImportMark
        db.run("INSERT OR REPLACE INTO knowledge_sources VALUES(?,?,?,?)",id,seed.path,doc.hash,JSON.stringify(mark))
      }
    })
    const file=join(this.db.folder,"sources.json")
    atomic(file,JSON.stringify(db.all("SELECT * FROM knowledge_sources")))
    for(const path of docs.keys())this.index.enqueue(path,"",true)
  }
  checkpoint(path:string,base:string,text:string,events:SavedChange["events"]) {
    const doc=this.db.doc(path)
    if(!doc || doc.hash!==base || text===doc.body){ this.db.run("DELETE FROM drafts WHERE path=?",path);return }
    const changes=expandEvents(doc.body,text,events,{kind:"author",label:"作者",action:"编辑正文"})
    this.db.run("INSERT OR REPLACE INTO drafts VALUES(?,?,?,?)",path,base,Date.now(),JSON.stringify(changes.slice(-50)))
    this.lastActivity=Date.now()
  }
  categoryCounts(){
    const db=this.db,idx=this.index
    const docs=db.docIndex()
    const byID=new Map(docs.map(d=>[d.id,d]))
    const byPath=new Map(docs.map(d=>[d.path,d]))
    const manual=db.manual()
    const hidden=new Set(manual.map(r=>r.id))
    const counts:Record<string,number>={"全部记忆":0,"候选记忆":0,"近期修改":0,"参考资料":0,"待核对":0}
    for(const k of memoryKinds)counts[k]=0
    const bump=(item:MemoryItem,own=false)=>{
      if(!own&&hidden.has(item.id))return
      if(item.status==="忽略")return
      let status=item.status
      if(item.path&&item.version&&(byPath.get(item.path)?.version!==item.version||!!item.sourceHash&&item.sourceHash!==byPath.get(item.path)?.hash)&&item.kind!=="近期修改"){
        status="失效"
      }
      counts[item.kind]=(counts[item.kind]??0)+1
      if(item.kind!=="参考资料")counts["全部记忆"]++
      if(status==="候选")counts["候选记忆"]++
    }
    for(const item of manual)bump(item,true)
    for(const item of idx.changes(300))bump(item)
    for(const row of db.all<{path:string;base:string;events:string}>("SELECT path,base,events FROM drafts")){
      const doc=byPath.get(row.path)
      if(!doc||doc.hash!==row.base)continue
      const n=(JSON.parse(row.events) as EventDetail[]).length
      counts["近期修改"]+=n
      counts["全部记忆"]+=n
    }
    for(const r of db.all<{body:string}>("SELECT body FROM impacts WHERE state='待核对' ORDER BY rowid DESC LIMIT 500")){
      bump(JSON.parse(r.body) as MemoryItem)
    }
    for(const d of docs.filter(doc=>doc.category==="参考资料")){
      if(!hidden.has("ref-"+d.id))counts["参考资料"]++
    }
    const seen=new Set<string>()
    for(const row of db.all<{body:string;document_id:string}>("SELECT body,document_id FROM facts ORDER BY rowid DESC")){
      const d=byID.get(row.document_id)
      if(!d)continue
      const item=JSON.parse(row.body) as MemoryItem
      if(item.kind==="近期修改"||item.kind==="参考资料")continue
      const key=[d.id,item.kind,item.text].join("\0")
      if(seen.has(key))continue
      seen.add(key)
      bump({...item,version:d.version,path:d.path,chapter:item.chapter||d.chapter})
    }
    return counts
  }
  health(){
    const h=this.index.health()
    return {...h,modelState:this.model.status().state}
  }
  diagnostic():DiagnosticReport{
    const h=this.health()
    const s=this.db.settings
    const m=this.model.status()
    const analysisSummary:Record<string,number>={}
    for(const row of this.db.all<{state:string;n:number}>("SELECT state,count(*) n FROM analyses GROUP BY state")){
      analysisSummary[row.state]=row.n
    }
    return {
      format:"inkwell-diagnostic-1",
      generatedAt:new Date().toISOString(),
      projectUuid:this.db.uuid,
      mode:s.mode,
      settings:{
        enabled:s.enabled,mode:s.mode,dimensions:s.dimensions,method:s.method,results:s.results,budget:s.budget,
        keywordWeight:s.keywordWeight,semanticWeight:s.semanticWeight,adjacent:s.adjacent,
        autoSaveMs:s.autoSaveMs,editIdleMs:s.editIdleMs,vectorIdleMs:s.vectorIdleMs,
        unloadMinutes:s.unloadMinutes,threads:s.threads,viewpoint:s.viewpoint,references:s.references,
        idleAnalysis:s.idleAnalysis,finishAnalysis:s.finishAnalysis,analysisDelay:s.analysisDelay,analysisBatch:s.analysisBatch
      },
      health:{
        documents:h.documents,chunks:h.chunks,embeddings:h.embeddings,unvectorized:h.unvectorized,
        spoilerGated:h.spoilerGated,paused:h.paused,hasLastError:Boolean(h.lastError),
        failedCount:h.failed.length,staleCount:h.stale.length,pendingCount:h.pending.length,
        storage:h.storage,
        failedJobs:h.failed.map(j=>({kind:j.kind,status:j.status,tries:j.tries,updated:j.updated,hasError:Boolean(j.error)}))
      },
      model:{
        state:m.state,bytes:m.bytes,partial:m.partial,verified:m.verified,backend:m.backend,threads:m.threads
      },
      backupCount:this.db.backups().length,
      analysisSummary
    }
  }
  docStatuses():DocAnalysisStatus[]{
    const docs=this.db.docIndex()
    const latest=new Map<string,{hash:string;state:string}>()
    for(const row of this.db.all<{path:string;hash:string;state:string}>("SELECT path,hash,state FROM analyses ORDER BY created DESC")){
      if(!latest.has(row.path))latest.set(row.path,{hash:row.hash,state:row.state})
    }
    return docs.map(d=>{
      const job=latest.get(d.path)
      const status:DocAnalysisStatus["status"]=!job?"none":job.state==="done"&&job.hash===d.hash?"done":"changed"
      return {path:d.path,hash:d.hash,analyzedHash:job?.hash??"",analyzedState:job?.state??"",status}
    })
  }
  list(filter:MemorySearch){
    const result=memoryItems(this.index,filter)
    if(filter.kind==="近期修改" && !filter.page){
      for(const row of this.db.all<{path:string;base:string;events:string;updated:number}>("SELECT * FROM drafts")){
        const doc=this.db.doc(row.path)
        if(!doc||doc.hash!==row.base)continue
        for(const e of (JSON.parse(row.events) as EventDetail[])){
          const text=e.after||"删除文字"
          if(filter.q && !text.includes(filter.q) || filter.path && !row.path.includes(filter.path))continue
          result.items.unshift({...itemDefaults,id:"draft-"+(e.eventId||randomUUID()),kind:"近期修改",status:"未保存",
            origin:e.kind,text,path:row.path,version:doc.version,title:e.label+" · "+e.action,from:e.from,to:e.from+e.after.length,time:row.updated})
          result.total++
        }
      }
    }
    return {...result,counts:this.categoryCounts()}
  }
  scope(data:SuggestScope):Scope{
    const s=this.db.settings
    return {path:data.path,chapter:chapter(data.path),view:data.viewpoint??s.viewpoint,character:data.character??s.character,
      allowed:data.allowed,task:data.task,exclude:[...new Set([data.path,...data.hide,...data.exclude,...data.forced])],
      references:s.references,studio:this.index.book.info.studio}
  }
  private current(item:MemoryItem){
    if(!item.path)return true
    const doc=this.db.doc(item.path)
    return !!doc && item.version===doc.version && (!item.sourceHash||item.sourceHash===doc.hash) && stamp(this.index.book,item.path)?.stamp===doc.stamp && !this.pending.has(item.path)
  }
  async suggest(input:SuggestScope):Promise<Hints>{
    const scope=this.scope(input)
    const settings=this.db.settings
    const start=performance.now()
    const empty:Hints={hits:[],decisions:[],recent:[],scope,elapsed:0,settings,warning:"",epoch:"",suppressed:[]}
    if(!settings.enabled)return empty
    const revision=this.revision()
    const selected=await this.retriever.search({q:input.query,task:input.retrievalTask},scope,settings)
    if(revision!==this.revision())throw new Error("检索期间作者记忆已变化，请刷新本次上下文。")
    const manual=this.db.manual()
    const decisions=manual.filter(item=>item.status==="确认" && (item.kind==="作者决定"||item.pinned||item.kind==="文风记忆")
      && this.current(item)&&permitted(item,scope))
    const wordSet=new Set(terms(input.query))
    const relevant=(s:string)=>terms(s).some(t=>wordSet.has(t))
    const active=this.index.changes(300).filter(m=>m.status==="有效"&&m.text.length>0).slice(0,40).filter(m=>this.current(m))
    const currentEdits=active.filter(m=>m.path===scope.path).slice(0,5)
    const recent:MemoryItem[]=[]
    for(const edit of active) {
      if(recent.length>=8)break
      if(!permitted(edit,scope))continue
      const doc=this.db.doc(edit.path)
      if(!doc||doc.body.slice(edit.from,edit.to)!==edit.text)continue
      // A transaction may only change a digit or a punctuation mark. Give
      // the model its current sentence, never an old "before" excerpt.
      let from=Math.max(doc.body.lastIndexOf("\n",Math.max(0,edit.from-1))+1,edit.from-125)
      const newline=doc.body.indexOf("\n",edit.to)
      let to=Math.min(doc.body.length,newline<0?doc.body.length:newline,edit.to+125,from+630)
      if(/[\uDC00-\uDFFF]/.test(doc.body[from]))from--
      if(/[\uD800-\uDBFF]/.test(doc.body[to-1]))to--
      const text=doc.body.slice(from,to)
      const item={...edit,from,to,text,methods:["近期修改"],reason:edit.title+" · 已定位到最新原文"}
      if((relevant(text)||relevant(edit.path))&&permitted(item,scope))recent.push(item)
    }
    const hits=selected.items.filter(m=>this.current(m) && !decisions.some(d=>d.id===m.id))
    const epoch=hash(JSON.stringify([this.db.uuid,settings,manual.map(i=>[i.id,i.status,i.updated]),this.db.docIndex()
      .filter(d=>d.path!==input.path).map(d=>[d.path,d.hash]), [...this.pending.keys()]]))
    for (const item of [...hits,...recent,...decisions]) if(item.path)item.sourceHash=this.db.doc(item.path)?.hash
    return {settings,scope,decisions,recent,hits,currentEdits,revision,elapsed:performance.now()-start,warning:selected.warning,epoch,suppressed:[]}
  }
  revision(){
    return hash(JSON.stringify([this.db.settings,this.db.manual()]))
  }
  updateItem(input:unknown){
    const item=itemSchema.parse(input)
    if(!item.text.trim())throw new Problem("请填写记忆内容。")
    if(item.path) {
      const doc=this.db.doc(item.path)
      if(!doc|| (item.version && doc.version!==item.version))throw new Problem("来源版本已改变，请重新打开原文核对。",409)
      if(stamp(this.index.book,item.path)?.stamp!==doc.stamp||item.sourceHash&&item.sourceHash!==doc.hash)throw new Problem("原文已改变，请刷新后核对。")
      item.version=doc.version;item.sourceHash=doc.hash
      item.chapter ||= doc.chapter
    }
    const value={...item,id:item.id||"user-"+randomUUID(),time:item.time||Date.now(),updated:Date.now()}
    this.db.put(value)
    this.db.persist()
    this.index.epoch++
    return value
  }
  removeItem(id:string){
    const existing=this.db.manual().find(m=>m.id===id)
    if(id.startsWith("impact-"))this.db.run("UPDATE impacts SET state='已处理' WHERE id=?",id)
    if(id.startsWith("edit-"))this.db.run("DELETE FROM edit_events WHERE id=?",id.slice(5))
    if(existing)this.db.run("DELETE FROM manual WHERE id=?",id)
    if(id.startsWith("src-")||id.startsWith("ref-")||id.startsWith("pattern-"))this.db.put({...itemDefaults,id,status:"忽略",updated:Date.now()})
    this.db.persist();this.index.epoch++
  }
  private rejectionPattern(){
    const db=this.db
    const rows=db.all<{before_text:string;after_text:string;path:string;revision_after:number;at:number}>(
      "SELECT before_text,after_text,path,revision_after,at FROM edit_events WHERE status='拒绝' ORDER BY at DESC LIMIT 40")
    const rules:[string,(before:string,after:string)=>boolean][]=[
      ["润色时倾向保留原段长度，谨慎扩写。",(a,b)=>a.length>4&&b.length>Math.max(20,a.length*1.75)],
      ["保留原文的细节，避免大幅删减。",(a,b)=>a.length>24&&b.length<a.length*0.55],
      ["慎用新增比喻，优先保留原句的意象。",(a,b)=>!/仿佛|好像|犹如|宛如|像是/.test(a)&&/仿佛|好像|犹如|宛如|像是/.test(b)]
    ]
    for(const [rule,match] of rules){
      const hits=rows.filter(r=>match(r.before_text,r.after_text))
      if(hits.length<2)continue
      const id="pattern-"+hash(rule).slice(0,24)
      if(db.get("SELECT 1 FROM manual WHERE id=?",id))continue
      const evidence=hits.slice(0,4).map(r=>r.path+" · 第 "+r.revision_after+" 版").join("\n")
      db.put({...itemDefaults,id,kind:"文风记忆",title:"从多次拒绝中归纳的偏好",text:rule,
        time:Date.now(),origin:"本地归纳",status:"候选",reason:"近期有 "+hits.length+" 次相近的拒绝记录。请判断是否反映你的偏好。",details:evidence})
      db.persist()
    }
  }
  addAnalysis(paths:string[],reason:string,provider:string){
    if(paths.length>40||!paths.length)throw new Problem("每批请选择 1 至 40 份文稿。")
    const added:string[]=[]
    for(const path of paths){
      const file=this.index.book.read(path)
      if(file.readOnly||!file.text.trim())continue
      if(this.db.get("SELECT 1 FROM analyses WHERE path=? AND hash=? AND state IN ('running','queued')",path,file.hash))continue
      const id=randomUUID()
      this.db.run("INSERT INTO analyses VALUES(?,?,?,'queued',?,?,?,'')",id,path,file.hash,Date.now(),reason,provider)
      this.obsolete.delete(path)
      added.push(id)
    }
    return added
  }
  nextAnalysis(){
    const item=this.db.get<AnalysisJob>("SELECT * FROM analyses WHERE state='queued' ORDER BY created LIMIT 1")
    if(item)this.db.run("UPDATE analyses SET state='running' WHERE id=?",item.id)
    return item
  }
  candidates(job:AnalysisJob,items:MemoryItem[]) {
    const doc=this.db.doc(job.path)
    if(!doc || doc.hash!==job.hash || this.index.book.read(job.path).hash!==job.hash || !this.db.get("SELECT 1 FROM analyses WHERE id=? AND state='running'",job.id)) {
      this.db.run("UPDATE analyses SET state='stale',error='原文已改变' WHERE id=?",job.id);return 0
    }
    this.db.transaction(()=>{
      for(const row of items){
        const item=itemSchema.parse({...row,id:"suggestion-"+hash(job.path+job.hash+row.kind+row.text),path:job.path,version:doc.version,
          sourceHash:doc.hash,chapter:doc.chapter,status:"候选",origin:job.provider,pinned:false,time:Date.now(),updated:Date.now()})
        if(!this.db.get("SELECT 1 FROM manual WHERE id=?",item.id))this.db.put(item)
      }
      this.db.run("UPDATE analyses SET state='done',error='' WHERE id=?",job.id)
    })
    this.db.persist()
    return items.length
  }
  async call(name:string, data:Record<string,unknown>) {
    const db=this.db, idx=this.index, path=String(data.path??"")
    switch(name) {
      case "offline":{
        db.settings={...db.settings,finishAnalysis:false,idleAnalysis:false}
        db.run("UPDATE analyses SET state='paused',error='已断开，请重新确认' WHERE state IN ('queued','running')")
        return true
      }
      case "state":return {...idx.status(),running:this.vectors.running,model:this.model.status()}
      case "sources":this.sources(data.items as SourceSeed[]);return true
      case "scan":idx.scan(true);return true
      case "save":this.saved(data.change as SavedChange);return true
      case "refresh":idx.book.refresh();if(path)idx.enqueue(path,"",true);else idx.scan();return true
      case "draft":this.checkpoint(path,String(data.base),String(data.text),data.changes as SavedChange["events"]);return true
      case "event":{
        const doc=db.doc(path)
        if(doc){
          const event=data.event as EventDetail
          idx.record(doc,event,doc.version)
          if(event.status==="拒绝")this.rejectionPattern()
        }
        return true
      }
      case "authorEvidence":return this.authorEvidence(path)
      case "revision":return this.revision()
      case "loadTurns":{
        const previous=db.get<{body:string}>("SELECT body FROM short_term_memory WHERE id=?",hash(String(data.scope)))
        if(!previous)return null
        const saved=JSON.parse(previous.body)
        return saved.profile===data.profile && saved.currentHash===data.currentHash ? saved : null
      }
      case "invalidateThread":{
        const key=hash(String(data.scope))
        const row=db.get<{body:string}>("SELECT body FROM short_term_memory WHERE id=?",key)
        if(row){
          const saved=JSON.parse(row.body)
          delete saved.thread
          db.run("UPDATE short_term_memory SET body=? WHERE id=?",JSON.stringify(saved),key)
        }
        return true
      }
      case "recentTurns":{
        const key=hash(String(data.scope))
        db.run("INSERT OR REPLACE INTO short_term_memory VALUES(?,?,?,?)",key,key,Date.now(),JSON.stringify({profile:data.profile,currentHash:data.currentHash,turns:data.turns,thread:data.thread}))
        db.run("DELETE FROM short_term_memory WHERE id IN (SELECT id FROM short_term_memory ORDER BY at DESC LIMIT -1 OFFSET 100)")
        return true
      }
      case "context":return this.suggest(data as unknown as SuggestScope)
      case "list":return this.list(data.filter as MemorySearch)
      case "search":{
        const filter=data.filter as MemorySearch
        const scope:Scope={path,chapter:path?chapter(path):9999,view:filter.viewpoint??db.settings.viewpoint,
          character:filter.perspective??db.settings.character,task:"",references:true,studio:false,exclude:[]}
        return this.retriever.search(filter,scope)
      }
      case "put":return this.updateItem(data.item)
      case "delete":this.removeItem(String(data.id));return true
      case "config":return this.configure(data.settings)
      case "pause":idx.paused=true;db.set("paused","true");this.vectors.pause();return true
      case "resume":case "retry":idx.retry();this.vectors.reset();return true
      case "rebuild":this.vectors.reset();idx.rebuild();return true
      case "rebuild-text":idx.rebuildText();this.vectors.reset();return true
      case "rebuild-doc":idx.rebuildDoc(path);this.vectors.reset();return true
      case "rebuild-vectors":{const removed=idx.rebuildVectors();this.vectors.reset();return {removed}}
      case "retry-doc":idx.retryDoc(path);this.vectors.reset();return this.health()
      case "clear-error":idx.clearError();return true
      case "health":return this.health()
      case "diagnostic":return this.diagnostic()
      case "backup-info":return db.backupList()
      case "doc-status":return this.docStatuses()
      case "backup":return db.backup()
      case "backups":return db.backups()
      case "restore":db.restore(String(data.name));this.vectors.reset();return true
      case "export":return db.exportData()
      case "import":db.backup();db.restoreData(String(data.raw));this.vectors.reset();return true
      case "jobs":return db.all<AnalysisJob>("SELECT * FROM analyses ORDER BY created DESC LIMIT 100")
      case "queue":return this.addAnalysis(data.paths as string[],String(data.reason),String(data.provider))
      case "next":return this.nextAnalysis()??null
      case "jobEnd":db.run("UPDATE analyses SET state=?,error=? WHERE id=? AND state='running'",String(data.state),String(data.error||""),String(data.id));return true
      case "jobReset":db.run("UPDATE analyses SET state='queued',error='' WHERE id=? AND state IN ('paused','error')",String(data.id));return true
      case "jobCancel":db.run("UPDATE analyses SET state='cancelled' WHERE id=? AND state IN ('paused','queued','running','error')",String(data.id));return true
      case "candidates":return this.candidates(data.job as AnalysisJob,data.items as MemoryItem[])
      case "idlePaths":return Date.now()-this.lastActivity>=db.settings.analysisDelay*1000 ? [...this.obsolete].slice(0,db.settings.analysisBatch):[]
      case "debug":return JSON.parse(db.meta("lastIndexed")||"{}")
      default:throw new Error("未知的本地记忆操作。")
    }
  }
}

export function importSources(db:MemoryDB) {
  const file=join(db.folder,"sources.json")
  if(!existsSync(file)||!lstatSync(file).isFile()||db.get("SELECT 1 FROM knowledge_sources LIMIT 1"))return
  const rows=z.array(z.object({id:z.string().length(64),path:z.string().max(1000),hash:z.string().length(64),
    metadata:z.string().max(8000)})).max(5000).parse(JSON.parse(readFileSync(file,"utf8")))
  db.transaction(()=>{ for(const r of rows) db.run("INSERT OR REPLACE INTO knowledge_sources VALUES(?,?,?,?)",r.id,r.path,r.hash,r.metadata) })
}

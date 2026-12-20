import { type MemoryItem, type MemorySearch, type Viewpoint, type MemorySettings, type RetrievalTask, vectorKey } from "../../shared/memory.ts"
import { type DocRow, type ChunkRow, itemDefaults } from "./db.ts"
import { chapter, queryTerms } from "./chunks.ts"
import { type KnowledgeIndex, stamp } from "./indexer.ts"
import { type LocalModel, queryInstruction } from "./model.ts"
import { cosine } from "./vectors.ts"
import { CurrentAges } from "./ages.ts"
import { characterPath } from "../../shared/workbench.ts"

export type Scope = { path:string; chapter:number; view:Viewpoint; character:string; allowed?:string[];
  exclude:string[]; references:boolean; studio:boolean; task:string; privateOnly?:boolean }

export const taskOf=(prompt:string):RetrievalTask=>/文风|风格|节奏|润色|叙述(?:方式|声音)|视角|语气|句式/.test(prompt)?"文风":
  /人[物设]|角色|心理|动机|潜台词|情绪|性格|情感|关系|口吻/.test(prompt)?"人物心理":"剧情"

function spoiler(text:string, ch:number) {
  if(/最终结局|全剧结局|大结局|未来剧情|后续计划/.test(text))return true
  return [...text.matchAll(/第\s*([一二三四五六七八九十百零〇两\d]+)\s*[章回集]/gu)].some(match=>chapter(match[0])>ch)
}

export function permitted(item:MemoryItem,scope:Scope) {
  const path=item.path
  if(scope.exclude.includes(path)||scope.exclude.includes(item.id))return false
  if(scope.allowed && (!path || !scope.allowed.includes(path)))return false
  if(scope.studio && scope.task && (!path || !scope.allowed?.includes(path))) return false
  if(scope.studio && scope.task && !["原文","章节摘要"].includes(item.kind))return false
  if(item.kind==="待核对" || ["候选","失效","忽略","待核对","拒绝","已撤销"].includes(item.status))return false
  if(item.status==="推断"||item.origin==="推断"&&item.status!=="确认")return false
  if(!scope.references && path.startsWith("参考资料/"))return false
  if(["资料/导入清单.md","资料/导入附记.md","资料/导入前情草稿.md"].includes(path) || /待核对/.test(path))return false
  if(scope.view==="global")return true
  const insider=scope.view==="character" && !!scope.character && item.knownBy.includes(scope.character)
  if(item.chapter>scope.chapter || item.reveal>scope.chapter&&!insider)return false
  const confidential=item.kind==="秘密" || /秘密|知情范围|揭晓|未告知/.test(path+" "+item.text)
  if(confidential && !item.reveal && !insider)return false
  if(scope.view==="character") {
    if(!scope.character)return false
    if(!item.knownBy.includes(scope.character)) {
      if(item.knownBy.length || confidential || !characterPath(path) || !path.endsWith("/"+scope.character+".md"))return false
    }
  } else if(item.knownBy.length && !item.reveal) return false
  if(path && !item.chapter && /大纲|未来|结局|分场|结尾/.test(path))return false
  if(path && !item.chapter && /^正文\//.test(path))return false
  if(spoiler(item.text,scope.chapter) && !insider)return false
  return true
}

function matchFilter(item:MemoryItem,f:MemorySearch) {
  if (f.afterTime&&item.time<f.afterTime || f.beforeTime&&item.time>f.beforeTime)return false
  if (f.version&&item.version!==f.version)return false
  if (f.path && !item.path.includes(f.path))return false
  if (f.character && ![item.character,item.title,item.text].some(s=>s.includes(f.character!)))return false
  if (f.location && ![item.location,item.text].some(s=>s.includes(f.location!)))return false
  if (f.timeline && !item.text.includes(f.timeline))return false
  if (f.status && item.status!==f.status)return false
  if (f.origin && item.origin!==f.origin)return false
  if (f.fromChapter && item.chapter<f.fromChapter)return false
  if (f.toChapter && item.chapter>f.toChapter)return false
  if (f.scene && f.scene!==item.scene)return false
  return true
}

function chunkItem(row:ChunkRow,d:DocRow):MemoryItem {
  const meta=JSON.parse(row.meta)
  return { ...itemDefaults,id:row.id,title:row.title,text:row.body,path:d.path,version:d.version,from:row.start_offset,to:row.end_offset,
    scene:row.scene,location:row.location,kind:row.level===0?"章节摘要":row.level===1?"场景":"原文",
    chapter:d.chapter,character:meta.people.join("、"),origin:d.origin,time:d.updated,status:"明确",parent:row.parent_id,
    details:row.category,reason:row.level===2?"对应原文":"本机提取的上下文摘要" }
}

export function memoryItems(index:KnowledgeIndex,filter:MemorySearch) {
  const db=index.db
  const docs=db.docIndex()
  const byID=new Map(docs.map(d=>[d.id,d]))
  const byPath=new Map(docs.map(d=>[d.path,d]))
  const manual=db.manual()
  const hidden=new Set(manual.map(r=>r.id))
  const items:MemoryItem[]=[]
  const q=filter.q.trim().toLowerCase()
  const add=(item:MemoryItem,own=false)=>{
    if(!own && hidden.has(item.id))return
    if(item.status==="忽略")return
    if(filter.kind && item.kind!==filter.kind)return
    if(filter.activeOnly && ["拒绝","已撤销","失效","忽略","删除","候选","推断","待核对"].includes(item.status))return
    if(item.path && item.version && (byPath.get(item.path)?.version!==item.version || !!item.sourceHash&&item.sourceHash!==byPath.get(item.path)?.hash) && item.kind!=="近期修改") {
      if(filter.activeOnly)return
      item={...item,status:"失效"}
    }
    if(!matchFilter(item,filter))return
    if(q && ![item.character,item.title,item.text,item.location,item.path,item.reason??""].join(" ").toLowerCase().includes(q))return
    items.push(item)
  }
  for(const item of manual)add(item,true)
  if(!filter.kind||filter.kind==="近期修改") for(const item of index.changes(300)) add(item)
  if(!filter.kind||filter.kind==="待核对") for(const r of db.all<{body:string}>("SELECT body FROM impacts WHERE state='待核对' ORDER BY rowid DESC LIMIT 500"))add(JSON.parse(r.body))
  if(filter.kind==="参考资料") for (const d of docs.filter(d=>d.category==="参考资料")){
    add({...itemDefaults,id:"ref-"+d.id,title:d.title,text:d.path,kind:"参考资料",path:d.path,version:d.version,status:"明确",origin:d.origin,time:d.updated})
  }
  if(filter.kind!=="近期修改" && filter.kind!=="参考资料"){
    const where=filter.kind?" WHERE kind=?":""
    const seen=new Set<string>()
    for(const row of db.all<{body:string;document_id:string}>("SELECT body,document_id FROM facts"+where+" ORDER BY rowid DESC",...filter.kind?[filter.kind]:[])){
      const d=byID.get(row.document_id)
      if(!d)continue
      const item=JSON.parse(row.body) as MemoryItem
      const key=[d.id,item.kind,item.text].join("\0")
      if(seen.has(key))continue
      seen.add(key)
      add({...item,version:d.version,path:d.path,chapter:item.chapter||d.chapter})
    }
  }
  items.sort((a,b)=>Number(b.pinned)-Number(a.pinned)||(filter.kind==="时间线"?a.chapter-b.chapter:b.time-a.time))
  const start=(filter.page||0)*80
  return {items:items.slice(start,start+80),total:items.length}
}

export class Retriever {
  private index:KnowledgeIndex
  private model:LocalModel
  constructor(index:KnowledgeIndex,model:LocalModel) { this.index=index;this.model=model }

  private aliases(q:string,scope:Scope){
    const extra:string[]=[]
    for(const row of this.index.db.all<{body:string}>("SELECT body FROM facts WHERE kind='人物档案' AND body LIKE '%别名%' OR kind='人物档案' AND body LIKE '%化名%' OR kind='人物档案' AND body LIKE '%小名%' LIMIT 600")){
      const item=JSON.parse(row.body) as MemoryItem
      if(!permitted(item,scope))continue
      const values=[item.title,...(item.details||"").split(/[、,，\s]/)].filter(Boolean)
      if(values.some(s=>q.includes(s)))extra.push(...values)
    }
    return [...new Set(extra)].slice(0,10)
  }
  async search(filter:MemorySearch,scope:Scope,settings:MemorySettings=this.index.db.settings) {
    const index=this.index,db=index.db
    const start=performance.now()
    const task=filter.task??taskOf(filter.q)
    const method=filter.method??settings.method
    const q=filter.q.trim()
    const count=settings.results
    const docs=db.docIndex()
    const known=new Map(docs.map(d=>[d.id,d]))
    const byPath=new Map(docs.map(d=>[d.path,d]))
    const activePaths=new Map<string,boolean>()
    const current=(d:DocRow)=>{
      let ok=activePaths.get(d.id)
      if(ok===undefined) {ok=stamp(index.book,d.path)?.stamp===d.stamp;activePaths.set(d.id,ok)}
      return ok
    }
    const knownAges=new CurrentAges()
    for(const doc of docs){
      if(!characterPath(doc.path)||scope.exclude.includes(doc.path)||scope.allowed&&!scope.allowed.includes(doc.path)||!current(doc))continue
      if(scope.view==="character"&&scope.character!==doc.title)continue
      knownAges.add(doc.path,db.doc(doc.path)!.body)
    }
    const aliases=this.aliases(q,scope)
    const words=queryTerms(aliases.join(" ")+" "+q)
    const ranked=new Map<string,{item:MemoryItem;score:number;methods:string[];why:string[]}>()
    const hidden=new Set(db.manual().map(m=>m.id))
    let warning=""
    const valid=(item:MemoryItem)=>{
      if(!permitted(item,scope)||!matchFilter(item,filter)||knownAges.conflicts(item.text,item.character))return false
      if(item.path){
        const doc=byPath.get(item.path)
        if(!doc || doc.version!==item.version || item.sourceHash&&item.sourceHash!==doc.hash || !current(doc))return false
      }
      return true
    }
    const add=(item:MemoryItem,label:string,rank:number,weight:number)=>{
      if(!weight||!valid(item))return
      const key=item.id
      const prior=ranked.get(key)??{item,score:0,methods:[],why:[]}
      if(prior.methods.includes(label))return
      prior.methods.push(label)
      prior.score+=weight/(5+rank)
      ranked.set(key,prior)
    }
    if(method!=="fulltext"&&settings.mode==="standard"&&q){
      const config=vectorKey(settings.dimensions)
      if(!db.get("SELECT 1 FROM embeddings WHERE config=? LIMIT 1",config))warning="向量尚未就绪，当前使用全文检索。"
      else try {
        const query=queryInstruction(settings.prompts[task],q.slice(0,1050))
        const {vector}=await this.model.embed(query,settings)
        const rows=db.sqlite.prepare(
          "SELECT c.id,c.document_id,e.vector FROM chunks c JOIN embeddings e ON c.hash=e.hash AND e.config=? AND e.dims=? WHERE c.level=2")
          .iterate(config,settings.dimensions) as unknown as Iterable<{id:string;document_id:string;vector:Uint8Array}>
        const results:{id:string;similarity:number}[]=[]
        for (const r of rows) {
          const doc=known.get(r.document_id)
          if(!doc || scope.exclude.includes(doc.path)|| (scope.allowed && !scope.allowed.includes(doc.path)))continue
          if(r.vector.byteLength!==settings.dimensions*4)continue
          const v=new Float32Array(r.vector.buffer,r.vector.byteOffset,settings.dimensions)
          results.push({id:r.id,similarity:cosine(v,vector)})
        }
        results.sort((a,b)=>b.similarity-a.similarity)
        const get=db.sqlite.prepare("SELECT * FROM chunks WHERE id=?")
        let n=0
        for(const hit of results){
          if(n>=Math.max(32,count*6)||hit.similarity<0.20)break
          const row=get.get(hit.id) as unknown as ChunkRow
          const item=chunkItem(row,known.get(row.document_id)!)
          if(valid(item)) add(item,"语义",++n,method==="semantic"?1:settings.semanticWeight)
        }
      }catch(e){warning="语义检索未完成，已使用本地全文。"+(e as Error).message.slice(0,100)}
    }else if(method==="semantic") warning="尚未启用标准模式，使用全文检索。"
    if(words.length&&(method!=="semantic"||warning)){
      const query=words.map(t=>'"'+t+'"').join(" OR ")
      const rows=db.all<ChunkRow>("SELECT c.* FROM search JOIN chunks c ON c.rowid=search.rowid WHERE search MATCH ? AND c.level=2 ORDER BY bm25(search,1.0,2.5) LIMIT 280",query)
      let n=0
      for(const row of rows){
        const doc=known.get(row.document_id)
        if(!doc)continue
        const item=chunkItem(row,doc)
        if(valid(item)) {
          // A lone shared bigram in a long question is a weak lexical hit.
          // Keep both lists but reduce the influence of incidental matches.
          const overlap=words.reduce((sum,w)=>sum+Number(item.text.includes(w)||item.title.includes(w)),0)
          const lexical=Math.min(1,overlap/Math.min(words.length,4))
          const weight=method==="fulltext"||warning||settings.mode==="light"?1:settings.keywordWeight*(0.04+0.96*lexical*lexical)
          add(item,"全文",++n,weight)
        }
      }
    }
    if(method==="hybrid" || !q){
      const candidates=db.manual().filter(m=>m.status==="确认" && m.kind!=="近期修改")
      if(filter.character || aliases.length || filter.location || filter.scene || !q || filter.kind){
        const rows=db.all<{document_id:string;body:string}>("SELECT document_id,body FROM facts WHERE kind IN ('人物档案','人物状态','人物关系','时间线','文风记忆','世界观','秘密','伏笔','剧情事件') ORDER BY rowid DESC LIMIT 8000")
        for(const f of rows){
          const item=JSON.parse(f.body) as MemoryItem, doc=known.get(f.document_id)
          if(!doc||hidden.has(item.id) || item.status!=="明确")continue
          candidates.push({...item,version:doc.version,path:doc.path})
        }
      }
      const results=candidates.map(item=>({item,match:words.reduce((s,w)=>s+Number((item.text+item.title).includes(w)),0)}))
        .filter(({item,match})=>(match||!q)&&valid(item))
        .sort((a,b)=>Number(b.item.pinned)-Number(a.item.pinned)||b.match-a.match||b.item.time-a.item.time)
      results.slice(0,60).forEach(({item},i)=>add(item,"结构化",i+1,1.06))
    }
    for(const entry of ranked.values()) {
      const m=entry.item
      const boost=(factor:number,why:string)=>{entry.score*=factor;entry.why.push(why)}
      if(m.pinned)boost(2.2,"已固定")
      if(m.status==="确认")boost(1.42,"作者确认")
      const person=m.character.split("、").find(s=>s && (q.includes(s)||aliases.includes(s)))
      if(person)boost(1.22,"涉及"+person)
      if(m.chapter && Math.abs(m.chapter-scope.chapter)<=1)boost(1.12,"邻近章节")
      if(m.time>Date.now()-1800000)boost(1.03,"近期更新")
      if(q&&m.text.includes(q))boost(2.5,"原句匹配")
      if(task==="文风"&&m.details==="文风记忆")boost(1.6,"文风规则")
      if(task==="人物心理"&&m.details==="人物档案")boost(1.4,"人物小传")
      if(m.details==="人物档案"||m.details==="世界观")boost(1.14,"设定资料")
      if(m.path.startsWith("参考资料/"))entry.score*=0.78
    }
    const sorted=[...ranked.values()].sort((a,b)=>b.score-a.score)
    const selected:MemoryItem[]=[]
    for(const {item,score,methods,why} of sorted) {
      if(selected.length>=count)break
      if(selected.some(s=>s.text===item.text || (s.path && s.path===item.path &&
        Math.min(s.to,item.to)-Math.max(s.from,item.from)>0.55*Math.min(s.to-s.from,item.to-item.from))))continue
      if(filter.kind && ![item.kind,item.details].includes(filter.kind))continue
      selected.push({...item,score,methods,reason:[methods.join(" + "),...why].join(" · ")})
    }
    if(settings.adjacent && method==="hybrid" && selected.length && selected[0].parent) {
      const first=selected[0]
      const parent=db.get<ChunkRow>("SELECT * FROM chunks WHERE id=?",first.parent!)
      if(parent && parent.body!==first.text) {
        const detail=chunkItem(parent,known.get(parent.document_id)!)
        if(valid(detail) && !first.text.includes(detail.text))first.details=detail.text
      }
      if(selected.length<count && selected.length>0){
        const near=db.get<ChunkRow>("SELECT * FROM chunks WHERE parent_id=? AND start_offset>? ORDER BY start_offset LIMIT 1",first.parent!,first.from)
        if (near) {
          const detail=chunkItem(near,known.get(near.document_id)!)
          if(valid(detail) && !selected.some(s=>s.id===detail.id))selected.push({...detail,methods:["相邻段落"],reason:"首条命中的下文"})
        }
      }
    }
    const ms=performance.now()-start
    db.run("INSERT INTO retrieval_history VALUES(lower(hex(randomblob(16))),?,?,?,?)",Date.now(),task,JSON.stringify(selected.map(s=>[s.id,s.version])),ms)
    db.run("DELETE FROM retrieval_history WHERE rowid <= (SELECT max(rowid)-300 FROM retrieval_history)")
    return {items:selected,elapsed:ms,warning,task}
  }
}

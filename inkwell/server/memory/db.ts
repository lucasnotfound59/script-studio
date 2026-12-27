import { DatabaseSync } from "node:sqlite"
import { randomUUID } from "node:crypto"
import {
  closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, openSync,
  readFileSync, readdirSync, realpathSync, renameSync, statSync, writeFileSync
} from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { atomic, Problem } from "../files.ts"
import { memoryDefaults, memoryKinds, type BackupInfo, type MemoryItem, type MemorySettings, type StorageBreakdown } from "../../shared/memory.ts"

const dbVersion=1
export const settingsSchema=z.strictObject({
  enabled:z.boolean(), mode:z.enum(["light","standard"]), dimensions:z.union([z.literal(512),z.literal(1024)]),
  method:z.enum(["hybrid","fulltext","semantic"]), results:z.int().min(1).max(20), budget:z.int().min(1500).max(90000),
  keywordWeight:z.number().min(0).max(4),semanticWeight:z.number().min(0).max(4),adjacent:z.boolean(),
  autoSaveMs:z.int().min(300).max(30000),editIdleMs:z.int().min(300).max(10000),vectorIdleMs:z.int().min(0).max(180000),
  unloadMinutes:z.int().min(1).max(120),threads:z.int().min(1).max(4),viewpoint:z.enum(["normal","global","character"]),
  character:z.string().max(60),references:z.boolean(),idleAnalysis:z.boolean(),finishAnalysis:z.boolean(),
  analysisDelay:z.int().min(60).max(7200),analysisBatch:z.int().min(1).max(10),
  prompts:z.strictObject({剧情:z.string().trim().min(1).max(700),人物心理:z.string().trim().min(1).max(700),文风:z.string().trim().min(1).max(700)})
})
export const itemSchema=z.object({
  sourceHash:z.string().length(64).optional(),id:z.string().max(120),kind:z.enum(memoryKinds),title:z.string().max(160),text:z.string().max(6000),
  path:z.string().max(1000),version:z.int().min(0),from:z.int().nonnegative(),to:z.int().nonnegative(),
  status:z.enum(["明确","推断","候选","确认","忽略","失效","待核对","已处理"]),
  origin:z.string().max(110),pinned:z.boolean(),character:z.string().max(120),chapter:z.int().nonnegative(),
  scene:z.int().nonnegative(),location:z.string().max(160),time:z.number(),knownBy:z.array(z.string().max(80)).max(100),
  reveal:z.int().nonnegative(),reason:z.string().max(2000).optional(),details:z.string().max(6000).optional(),
  updated:z.number().optional()
})
export const itemDefaults:MemoryItem={id:"",kind:"作者决定",title:"",text:"",path:"",version:0,from:0,to:0,status:"确认",
  origin:"作者",pinned:false,character:"",chapter:0,scene:0,location:"",time:0,knownBy:[],reveal:0}
export const settingsFor=(data:unknown):MemorySettings=>settingsSchema.parse(data)
export type SqlValue=string|number|Uint8Array|null
export type Row=Record<string,SqlValue>
export type DocRow={id:string;path:string;version:number;hash:string;inode:string;stamp:string;title:string;chapter:number;
  category:string;origin:string;updated:number;body:string;status:string}
export type ChunkRow={id:string;document_id:string;parent_id:string;level:number;start_offset:number;end_offset:number;title:string;
  hash:string;body:string;meta:string;scene:number;category:string;location:string}

function checked(path:string,dir=false) {
  const s=lstatSync(path,{throwIfNoEntry:false})
  if (s && (s.isSymbolicLink() || (dir?!s.isDirectory():!s.isFile()||s.nlink!==1))) throw new Problem("记忆目录或文件不是普通文件，已停止。")
}
function secureDirectory(path:string) {
  checked(path,true)
  if(!existsSync(path)) mkdirSync(path,{mode:0o700})
  if(realpathSync(path)!==path) throw new Error("请勿在记忆目录使用链接。")
}

const schema = `

CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS documents(
 id TEXT PRIMARY KEY,path TEXT NOT NULL UNIQUE,version INTEGER NOT NULL,hash TEXT NOT NULL,
 inode TEXT NOT NULL,stamp TEXT NOT NULL,title TEXT NOT NULL,chapter INTEGER NOT NULL,category TEXT NOT NULL,
 status TEXT NOT NULL,origin TEXT NOT NULL,updated INTEGER NOT NULL,body TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS docs_hash ON documents(hash);
CREATE TABLE IF NOT EXISTS chunks(
 id TEXT PRIMARY KEY,document_id TEXT REFERENCES documents(id) ON DELETE CASCADE,
 parent_id TEXT,level INTEGER NOT NULL,start_offset INTEGER,end_offset INTEGER,title TEXT,hash TEXT,body TEXT,meta TEXT,
 scene INTEGER,category TEXT,location TEXT);
CREATE INDEX IF NOT EXISTS chunk_doc ON chunks(document_id,level,start_offset);
CREATE INDEX IF NOT EXISTS chunk_digest ON chunks(hash);
CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(terms,heading, tokenize='unicode61');
CREATE TABLE IF NOT EXISTS embeddings(hash TEXT,config TEXT,dims INTEGER,vector BLOB,PRIMARY KEY(config,hash));
CREATE TABLE IF NOT EXISTS facts(
 id TEXT PRIMARY KEY,document_id TEXT REFERENCES documents(id) ON DELETE CASCADE,
 chunk_id TEXT,version INTEGER,kind TEXT,body TEXT);
CREATE INDEX IF NOT EXISTS fact_doc ON facts(document_id,version,kind);
CREATE TABLE IF NOT EXISTS manual(id TEXT PRIMARY KEY,body TEXT,updated INTEGER);
CREATE TABLE IF NOT EXISTS edit_events(
 id TEXT PRIMARY KEY,document_id TEXT,path TEXT,at INTEGER,actor TEXT,operation TEXT,before_text TEXT,after_text TEXT,
 revision_before INTEGER,revision_after INTEGER,start_offset INTEGER,status TEXT,meta TEXT);
CREATE INDEX IF NOT EXISTS event_order ON edit_events(at DESC);
CREATE INDEX IF NOT EXISTS event_id ON edit_events(document_id,status);
CREATE TABLE IF NOT EXISTS short_term_memory(
 id TEXT PRIMARY KEY,scope TEXT,at INTEGER,body TEXT);
CREATE TABLE IF NOT EXISTS indexing_jobs(path TEXT,kind TEXT,hash TEXT,state TEXT,error TEXT,updated INTEGER,tries INTEGER,
 PRIMARY KEY(path,kind));
CREATE TABLE IF NOT EXISTS retrieval_history(id TEXT PRIMARY KEY,at INTEGER,scope TEXT,refs TEXT,ms REAL);
CREATE TABLE IF NOT EXISTS knowledge_sources(id TEXT PRIMARY KEY,path TEXT,hash TEXT,metadata TEXT);
CREATE TABLE IF NOT EXISTS impacts(id TEXT PRIMARY KEY,source TEXT,version INTEGER,target TEXT,target_version INTEGER,
 state TEXT,body TEXT);
CREATE TABLE IF NOT EXISTS analyses(id TEXT PRIMARY KEY,path TEXT,hash TEXT,state TEXT,created INTEGER,reason TEXT,provider TEXT,error TEXT);
CREATE TABLE IF NOT EXISTS drafts(path TEXT PRIMARY KEY,base TEXT,updated INTEGER,events TEXT);
`

export class MemoryDB {
  readonly folder:string
  readonly root:string
  readonly file:string
  readonly uuid:string
  readonly copies:string
  readonly notes:string
  sqlite:DatabaseSync
  settings:MemorySettings
  recovery=""
  constructor(root:string){
    if(realpathSync(root)!==root) throw new Error("作品目录已移动，请重新打开。")
    this.root=root
    this.folder=join(root,".inkwell")
    secureDirectory(this.folder)
    this.copies=join(this.folder,"backups")
    secureDirectory(this.copies)
    const key=join(this.folder,"project.json")
    checked(key)
    if(!existsSync(key)) {
      try {writeFileSync(key,JSON.stringify({id:randomUUID(),schema:1}),{mode:0o600,flag:"wx",flush:true})}
      catch(e){if((e as NodeJS.ErrnoException).code!=="EEXIST") throw e}
    }
    this.uuid=z.object({id:z.uuid()}).parse(JSON.parse(readFileSync(key,"utf8"))).id
    this.file=join(this.folder,"memory.sqlite")
    this.notes=join(this.folder,"author-memory.json")
    checked(this.notes)
    for (const suffix of ["","-shm","-wal","-journal"]) checked(this.file+suffix)
    const fresh=!existsSync(this.file)
    if(fresh) closeSync(openSync(this.file,"wx",0o600))
    let db:DatabaseSync|undefined
    try {
      db = new DatabaseSync(this.file,{allowExtension:false})
      db.exec("PRAGMA busy_timeout=4000;PRAGMA trusted_schema=OFF;")
      const check=db.prepare("PRAGMA quick_check(1)").get()
      if(!check||check.quick_check!=="ok") throw new Error("corrupt")
    } catch(e) {
      try {db?.close()} catch(closeError) { console.warn("Memory close failed", (closeError as Error).name) }
      if (!/malformed|corrupt|not a database/i.test(String(e))) throw e
      const base=join(this.copies,"damaged-"+Date.now()+".sqlite")
      for (const suffix of ["","-shm","-wal","-journal"]) if(existsSync(this.file+suffix)) renameSync(this.file+suffix,base+suffix)
      this.recovery="旧索引损坏，已隔离并从原稿重建。"
      closeSync(openSync(this.file,"wx",0o600))
      db=new DatabaseSync(this.file,{allowExtension:false})
    }
    this.sqlite=db
    const version=Number(this.get("PRAGMA user_version")?.user_version ?? 0)
    if(version>dbVersion) { db.close();throw new Error("知识库由较新版本创建。请升级应用后再打开。") }
    if(!fresh && !this.recovery && version<dbVersion && statSync(this.file).size) {
      const dest=join(this.copies,"schema-"+version+"-"+Date.now()+".sqlite")
      db.prepare("VACUUM INTO ?").run(dest)
    }
    db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=4000; PRAGMA trusted_schema=OFF; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA cache_size=-8192")
    this.transaction(()=>{
      db.exec(schema)
      db.exec("PRAGMA user_version="+dbVersion)
      if(this.meta("uuid") && this.meta("uuid")!==this.uuid) throw new Error("作品标识与记忆库不匹配。")
      this.set("uuid",this.uuid)
      this.run("UPDATE indexing_jobs SET state='waiting' WHERE state='running'")
      this.run("UPDATE analyses SET state='paused',error='上次中断，需手动继续' WHERE state IN ('running','queued')")
    })
    this.settings=settingsFor({...memoryDefaults,...JSON.parse(this.meta("settings")||"{}")})
    if ((fresh||!!this.recovery) && existsSync(this.notes)) this.restoreData(readFileSync(this.notes,"utf8"))
  }
  get<T=Row>(sql:string,...args:SqlValue[]) { return this.sqlite.prepare(sql).get(...args) as T|undefined }
  all<T=Row>(sql:string,...args:SqlValue[]) { return this.sqlite.prepare(sql).all(...args) as unknown as T[] }
  run(sql:string,...args:SqlValue[]) { return this.sqlite.prepare(sql).run(...args) }
  meta(key:string){return this.get<{value:string}>("SELECT value FROM metadata WHERE key=?",key)?.value}
  set(key:string,value:string){this.run("INSERT OR REPLACE INTO metadata VALUES (?,?)",key,value)}
  transaction<T>(op:()=>T):T{
    this.sqlite.exec("BEGIN IMMEDIATE")
    try {const result=op();this.sqlite.exec("COMMIT");return result}
    catch(e){this.sqlite.exec("ROLLBACK");throw e}
  }
  doc(path:string){return this.get<DocRow>("SELECT * FROM documents WHERE path=?",path)}
  docIndex(){return this.all<DocRow>("SELECT id,path,hash,version,stamp,inode,category,chapter,title,status,origin,updated FROM documents")}
  manual(){return this.all<{body:string}>("SELECT body FROM manual ORDER BY updated DESC").map(row=>JSON.parse(row.body) as MemoryItem)}
  put(item:MemoryItem){ const parsed=itemSchema.parse(item);this.run("INSERT OR REPLACE INTO manual VALUES(?,?,?)",parsed.id,JSON.stringify(parsed),Date.now()) }
  exportData(){
    const settings={...this.settings,idleAnalysis:false,finishAnalysis:false}
    return JSON.stringify({format:"inkwell-memory-1",project:this.uuid,at:Date.now(),settings,items:this.manual()},null,2)
  }
  persist(){
    if(realpathSync(this.folder)!==this.folder) throw new Error("记忆目录已移动。")
    checked(this.notes)
    atomic(this.notes,this.exportData())
  }
  backup(){
    this.persist()
    const name="memory-"+Date.now()+"-"+randomUUID().slice(0,8)
    secureDirectory(this.copies)
    const path=join(this.copies,name+".json")
    copyFileSync(this.notes,path)
    this.sqlite.prepare("VACUUM INTO ?").run(join(this.copies,name+".sqlite"))
    return name
  }
  backups(){return readdirSync(this.copies).filter(p=>/^memory-\d+-[0-9a-f]{8}\.json$/.test(p)).sort().reverse()}
  restoreData(raw:string) {
    const data=z.object({format:z.literal("inkwell-memory-1"),project:z.literal(this.uuid),settings:settingsSchema,
      items:z.array(itemSchema).max(20000)}).parse(JSON.parse(raw))
    // Preserve the author's choices, never import permission to run network tasks.
    this.transaction(()=>{
      this.run("DELETE FROM manual")
      for(const item of data.items) this.put(item)
      this.settings={...data.settings,idleAnalysis:false,finishAnalysis:false}
      this.set("settings",JSON.stringify(this.settings))
    })
    this.persist()
  }
  restore(name:string){
    if(!this.backups().includes(name)) throw new Error("请从当前作品的备份选择。")
    const path=join(this.copies,name)
    checked(path)
    const raw=readFileSync(path,"utf8")
    this.backup()
    this.restoreData(raw)
  }
  bytes(){ return ["","-shm","-wal"].reduce((n,s)=>n+(lstatSync(this.file+s,{throwIfNoEntry:false})?.size??0),0) }
  sizeOf(path:string){ return lstatSync(path,{throwIfNoEntry:false})?.size??0 }
  backupList():BackupInfo[]{
    return this.backups().map(name=>{
      const base=join(this.copies,name)
      const sqlite=join(this.copies,name.replace(/\.json$/,".sqlite"))
      return { name, bytes:this.sizeOf(base)+this.sizeOf(sqlite), at:Number(name.split("-")[1])||0 }
    })
  }
  storageBreakdown():StorageBreakdown{
    let backupsBytes=0
    try{
      for(const name of readdirSync(this.copies)){
        backupsBytes+=this.sizeOf(join(this.copies,name))
      }
    }catch{backupsBytes=0}
    return {
      dbBytes:this.bytes(),
      authorMemoryBytes:this.sizeOf(this.notes),
      sourcesBytes:this.sizeOf(join(this.folder,"sources.json")),
      backupsBytes
    }
  }
  close(){ this.sqlite.close() }
}

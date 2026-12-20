import { strict as assert } from "node:assert"
import { mkdirSync, readFileSync, realpathSync, writeFileSync, existsSync } from "node:fs"
import { join, resolve } from "node:path"
import { performance } from "node:perf_hooks"
import { memoryDefaults, type MemorySettings, vectorKey } from "../../shared/memory.ts"
import { LocalModel } from "../../server/memory/model.ts"
import { ProjectEngine } from "../../server/memory/engine.ts"
import { type Scope } from "../../server/memory/search.ts"
import { cases as initial, distractors, holdout } from "./queries.ts"

const base=resolve(".runtime/rag"),storage=join(base,"test-storage")
const extra=process.env.HOLDOUT==="1"
const cases=extra?holdout:initial
const name=extra?"quality-holdout":"quality"
const dir=join(base,name+"-book")
const model=new LocalModel(storage,process.env.EMBED_BINARY)
const config:MemorySettings={...memoryDefaults,mode:"standard",vectorIdleMs:0,results:10}
const scope:Scope={view:"global",chapter:1000,character:"",references:true,path:"",task:"",exclude:[],studio:false}
const all=cases.map(c=>c[2]).concat(distractors,extra?initial.map(c=>c[2]):[])
function doc(i:number){return "正文/第"+String((i*41+13)%all.length+1).padStart(3,"0")+"章.md"}
mkdirSync(join(dir,"正文"),{recursive:true})
for (const [i,value] of all.entries()){
  const path=join(dir,doc(i))
  if(!existsSync(path))writeFileSync(path,value,{flag:"wx"})
  assert.equal(readFileSync(path,"utf8"),value)
}
const book=new ProjectEngine(realpathSync(dir),storage,model)
const data:Record<string,unknown>={questions:cases.length,documents:all.length,holdout:extra}
const start=performance.now()
const save=()=>writeFileSync(join(base,name+(process.execArgv.includes("--jitless")?"-jitless":"")+".json"),JSON.stringify(data,null,2))
const quantiles=(times:number[])=>{
  const sorted=[...times].sort((a,b)=>a-b)
  const mid=Math.floor(sorted.length/2)
  const median=sorted.length%2?sorted[mid]:(sorted[mid-1]+sorted[mid])/2
  return {median,p95:sorted[Math.ceil(times.length*.95)-1],max:sorted.at(-1)}
}
async function score(method:MemorySettings["method"],dimensions:1024|512) {
  model.release()
  if(method!=="fulltext")await model.load(config)
  const rows:{i:number;q:string;task:string;expected:string;rank:number|null;ms:number;returned:string[]}[]=[]
  for(const [i,[task,q]] of cases.entries()) {
    const t=performance.now()
    const result=await book.retriever.search({q,task,method},scope,{...config,dimensions})
    const ms=performance.now()-t
    assert.equal(result.warning,"")
    const rank=result.items.findIndex(x=>x.path===doc(i))+1
    assert(result.items.every(x=>x.text===book.db.doc(x.path)?.body))
    rows.push({i:i+1,q,task,expected:doc(i),rank:rank||null,ms,returned:result.items.map(x=>x.path)})
  }
  const top=(n:number)=>rows.filter(r=>r.rank && r.rank<=n).length
  const stats={n:rows.length,top1:top(1),top5:top(5),top10:top(10),ms:quantiles(rows.map(r=>r.ms))}
  process.stdout.write(JSON.stringify({method,dimensions,stats})+"\n")
  data[method+dimensions]={stats,rows}
  save()
}
try {
  while(await book.textStep()){}
  assert.equal(book.index.status().documents,all.length)
  data.setupMs=performance.now()-start
  const then=performance.now()
  await model.load(config)
  data.loadMs=performance.now()-then
  data.backend=model.status().backend
  for(const dimensions of [1024,512] as const) {
    const opts={...config,dimensions}
    book.db.settings=opts
    const {vector}=await model.embed("这场雨下得很久。",opts)
    assert.equal(vector.length,dimensions)
    assert(Math.abs(Math.hypot(...vector)-1)<1e-5)
    while(await book.vectors.one(true)){}
    assert.equal(book.index.status().pendingVectors,0,book.index.lastError)
    const count=book.db.get<{n:number}>("SELECT count(*) n FROM embeddings WHERE config=? AND dims=? AND length(vector)=?",
      vectorKey(dimensions),dimensions,dimensions*4)!.n
    assert.equal(count,all.length)
    data["vectors"+dimensions]={count,dimension:vector.length,norm:Math.hypot(...vector),disk:book.db.bytes()}
    if(dimensions===1024)await score("fulltext",dimensions)
    await score("semantic",dimensions)
    await score("hybrid",dimensions)
  }
}finally{book.shutdown();model.release()}
for(const count of extra?[]:[100000,1000000]){
  const dir=realpathSync(join(base,"scale-"+count))
  const sample=new ProjectEngine(dir,storage,model)
  sample.db.settings={...config,results:7}
  try {
    while(await sample.textStep()){}
    const status=sample.index.status()
    assert.equal(status.pendingVectors,0)
    const rows:Record<string,unknown>={}
    const questions=["红柏档案室的隐藏编号","码头 许静 蓝色木匣","何时在渡口重逢？","谢风和江城在公园","余夏走向货场","信是谁写的","灯塔在何时亮起","初秋 她没有等太久","车站的往返经历","汽笛声响起时谁在江边"]
    for(const method of ["fulltext","hybrid"] as const){
      const times:number[]=[]
      if(method==="hybrid")await model.load(config)
      for(let i=0;i<30;i++){
        const q=questions[i%10]+" "+String(10+Math.floor(i/10))
        const begin=performance.now()
        const result=await sample.retriever.search({q,method},scope)
        times.push(performance.now()-begin)
        assert.equal(result.warning,"",result.warning)
        if(i%10===0)assert.ok(result.items.some(m=>m.text.includes("鸣沙二四八")),"updated text not found")
      }
      rows[method]={times,ms:quantiles(times)}
      process.stdout.write(JSON.stringify({count,method,stats:quantiles(times)})+"\n")
    }
    data["scale"+count]=rows;save()
  }finally{sample.shutdown();model.release()}
}
process.stdout.write("passed "+all.length+" documents "+cases.length+" questions\n")

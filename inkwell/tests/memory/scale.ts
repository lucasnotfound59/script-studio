// Synthetic independent books. Construct actual Chinese text, not a repeated vector cache.
import { existsSync, mkdirSync, realpathSync, writeFileSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { performance } from "node:perf_hooks"
import { strict as assert } from "node:assert"
import { KnowledgeIndex, stamp } from "../../server/memory/indexer.ts"
import { LocalModel } from "../../server/memory/model.ts"
import { Vectors } from "../../server/memory/vectors.ts"
import { hanCount } from "../../shared/types.ts"
import { queryTerms } from "../../server/memory/chunks.ts"
import { vectorKey } from "../../shared/memory.ts"

const home=resolve(".runtime/rag")
const count=Number(process.argv[2]||100000)
assert([100000,1000000].includes(count))
const folder=join(home,"scale-"+count)
const dir=join(folder,"正文")
const target=resolve(process.argv[3]||join(home,"test-storage"))
const model=new LocalModel(target)
const report=join(home,"scale-"+count+".json")
const old=existsSync(report)?JSON.parse(readFileSync(report,"utf8")):{}
const record=(data:object)=>{Object.assign(old,data);writeFileSync(report,JSON.stringify(old,null,2));process.stdout.write(JSON.stringify(data)+"\n")}
function seed(){
  mkdirSync(dir,{recursive:true})
  let total=0, i=0
  let salt=678
  const select=(a:string[])=>{salt=(Math.imul(salt,1664525)+1013904223)>>>0;return a[(salt>>>16)%a.length]}
  while(total<count) {
    i++
    const file=join(dir,"第"+String(i).padStart(3,"0")+"章.md")
    let text="# 第"+i+"章 风吹过水面\n\n"
    let added=hanCount(text)
    for(let j=0;j<90;j++){
      const name=select(["许静","小陆","叶萍","江城","章诚","苏明","余夏","周恪","阿兰","阿年","谢风"])
      const loc=select(["旧渡口","广场","杂货铺","车站","东岸","货场","码头","江边","公园","水塔"])
      const thing=select(["蓝色木匣","编有红线的车票","黄铜钥匙","一封没写收件人的信","刚烤好的蛋糕","一张褪色的照片","抽屉里的账本","装满雨水的铁桶"])
      const day=select(["初秋","凌晨","夜色将近","太阳升起时","傍晚","春末","夏天的第一个雨夜","秋分"])
      const verb=select(["握紧","看着","盯着","拎起","寻找","低头打量","走向"])
      const intro=i===3&&j===2?"红柏档案室的隐藏编号是鸣沙七六五，只有值班员懂这个暗号。":""
      const line=intro+day+"，"+name+"来到"+loc+"，"+verb+thing+"。那是第"+(i*100+j)+"次往返，她已经记不清上一次遇见他时是什么季节了。"+select(["雨丝使路灯有点模糊，好几个人从桥下经过。","水面升起薄雾，远处传来了汽笛声。","门后的钟声终于停了，来信却没有抵达。","谁也没有再开口。旧事留在昨日的灯光里。"])+
        "这一回她没有等太久，"+select(["一辆卡车开过来，正好停在街角。","远方的牧笛打破了寂静。","送报的人已站在门外。","灯塔逐渐亮了起来。"])+"\n\n"
      text+=line;added+=hanCount(line)
      if(total+added>=count) break
    }
    writeFileSync(file,text,{flag:"wx"})
    total+=added
  }
  record({han:total,documents:i})
}
if(!existsSync(dir))seed()
const start=performance.now()
const index=new KnowledgeIndex(realpathSync(folder),target)
const db=index.db
const vectors=new Vectors(index,model)
try{
  const initial=index.status()
  while(await index.drainOne()){}
  const indexed=index.status()
  assert.equal(indexed.errors,0,indexed.lastError)
  const ms=performance.now()-start
  const hits:number[]=[]
  const find=db.sqlite.prepare("SELECT c.id FROM search JOIN chunks c ON c.rowid=search.rowid WHERE search MATCH ? AND c.level=2 ORDER BY rank LIMIT 7")
  for(let i=0;i<30;i++){
    const before=performance.now()
    const found=find.all(queryTerms("红柏档案室").join(" OR "))
    assert(found.length>0)
    hits.push(performance.now()-before)
  }
  record({chunks:indexed.chunks,ftsMedianMs:hits.sort((a,b)=>a-b)[15],ftsP95Ms:hits[28],
    ...(initial.queued?{indexMs:ms,dbTextBytes:indexed.bytes}:{reopenMs:ms})})
  if(process.env.WITH_VECTORS==="1") {
    db.settings={...db.settings,mode:"standard",vectorIdleMs:0}
    const key=vectorKey(db.settings.dimensions)
    const n=db.get<{n:number}>("SELECT count(distinct hash) n FROM chunks")!.n
    const elapsed=performance.now()
    while(await vectors.one(true)) {
      if(vectors.writes && vectors.writes%100===0) process.stdout.write("vectors "+vectors.writes+"/"+n+" · "+Math.round((performance.now()-elapsed)/1000)+" s\n")
    }
    const status=index.status()
    assert.equal(status.pendingVectors,0,status.lastError)
    record({newEmbeddings:vectors.writes,uniqueVectors:n,backend:model.status().backend,vectorMs:performance.now()-elapsed,dbVectorBytes:status.bytes})
    const path="正文/第003章.md"
    const previous=db.doc(path)!
    const before=db.all<{id:string;hash:string}>("SELECT id,hash FROM chunks WHERE document_id=?",previous.id)
    const edit=previous.body.replace("鸣沙七六五","鸣沙二四八")
    if(edit!==previous.body){
      const s=performance.now()
      const doc=index.book.save(path,previous.hash,edit)
      index.sync(doc,stamp(index.book,path)!)
      const indexMs=performance.now()-s
      const after=db.all<{id:string;hash:string}>("SELECT id,hash FROM chunks WHERE document_id=?",previous.id)
      const reused=after.filter(item=>before.some(b=>b.id===item.id&&b.hash===item.hash)).length
      const delta=index.status().pendingVectors
      assert(delta>0&&delta<=5)
      assert(reused>=before.length-5)
      const priorWrites=vectors.writes
      while(await vectors.one(true)){}
      assert.equal(index.status().pendingVectors,0)
      assert.equal(db.get<{n:number}>("SELECT count(*) n FROM embeddings WHERE config=?",key)!.n,n)
      record({incremental:{indexMs,changed:delta,embeddingsComputed:vectors.writes-priorWrites,reusedInDoc:reused,initialDocChunks:before.length,totalMs:performance.now()-s}})
    }
  }
} finally {model.release();db.close()}

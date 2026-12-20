import { useEffect, useRef, useState } from "react"
import { Check, FileSearch, Pencil, Pin, PinOff, Plus, RefreshCw, Search, Settings2, Trash2 } from "lucide-react"
import { memoryKinds, retrievalTasks, type MemoryItem, type MemorySearch, type Viewpoint } from "../shared/memory.ts"
import type { Desk } from "./desk.ts"
import type { Project } from "../shared/types.ts"
import { Modal } from "./ui.tsx"
import { errorText } from "./api.ts"
import { knowledge, memoryLabel, useKnowledge } from "./knowledge.ts"
import { MemoryEditor, newMemory } from "./MemoryEditor.tsx"
import { methods } from "./KnowledgeSettings.tsx"
import { views } from "./ContextSheet.tsx"
import { AnalysisPanel } from "./AnalysisPanel.tsx"

const kinds=["全部记忆",...memoryKinds.slice(0,11),"近期修改","参考资料","待核对","候选记忆"]
const labels:Record<string,string>={agent:"AI",author:"作者",workflow:"工作台",external:"外部文件"}
type Results={items:MemoryItem[];total?:number;warning?:string;elapsed?:number}
type Props={desk?:Desk;book:Project;connected:boolean;settings:()=>void;close:()=>void;open:(m:MemoryItem)=>void}

function details(item:MemoryItem){
  if(!item.details||item.kind!=="近期修改")return null
  let info
  try{info=JSON.parse(item.details)}catch{return null}
  return <details>
    <summary>查看修改前后</summary>
    <small>{info.label}　{info.provider} {info.model} · 第 {info.revisionBefore} 版 → 第 {info.revisionAfter??item.version} 版</small>
    {!!info.channel&&<small className="memory-hash">对话 {info.channel}</small>}
    {!!info.request&&<p className="hint">作者要求　{info.request}</p>}
    {!!info.before&&<pre className="memory-reading minus">{info.before}</pre>}
    {!!info.after&&<pre className="memory-reading plus">{info.after}</pre>}
  </details>
}
export function MemoryPanel({desk,book,connected,settings,close,open}:Props){
  const [tab,setTab]=useState("记忆目录")
  const [kind,setKind]=useState("全部记忆")
  const [filter,setFilter]=useState<MemorySearch>({q:"",page:0})
  const [result,setResult]=useState<Results>()
  const [working,setWorking]=useState(false)
  const [error,setError]=useState("")
  const [editing,setEditing]=useState<MemoryItem>()
  const [remove,setRemove]=useState("")
  const [tick,refresh]=useState(0)
  const {stats,error:issue}=useKnowledge(book.id,desk)
  const seq=useRef(0)
  const search=tab==="检索原文",analysis=tab==="深度分析"
  const update=(delta:Partial<MemorySearch>)=>setFilter({...filter,page:0,...delta})
  const reload=()=>refresh(v=>v+1)
  function choose(value:string){
    setTab("记忆目录");setFilter({q:"",page:0});setKind(value);setRemove("");setError("")
  }
  const load=async()=>{
    const id=++seq.current
    setWorking(true);setError("")
    try{
      const found=await knowledge<Results>(book.id,search?"search":"list",{path:desk?.path,
        filter:search?filter:{...filter,kind:["全部记忆","候选记忆"].includes(kind)?"":kind,status:kind==="候选记忆"?"候选":filter.status}})
      if(id===seq.current)setResult(found)
    }catch(e){if(id===seq.current)setError(errorText(e))}
    finally{if(id===seq.current)setWorking(false)}
  }
  useEffect(()=>{
    if(analysis)return
    if(search&&!filter.q){setResult(undefined);setWorking(false);return}
    const timeout=window.setTimeout(()=>void load(),search?400:140)
    return ()=>{seq.current++;window.clearTimeout(timeout)}
  },[tick,tab,kind,filter,book.id,search?0:stats?.updated])
  const act=async(action:string,item:MemoryItem)=>{
    setError("")
    try{
      await knowledge(book.id,action,{id:item.id,item})
      setRemove("")
      reload()
    }catch(e){setError(errorText(e))}
  }
  const number=(label:string,name:"fromChapter"|"toChapter"|"scene")=><label className="field">{label}
    <input type="number" min={0} value={filter[name]||""} onChange={e=>update({[name]:Number(e.target.value)||undefined})}/></label>
  const field=(label:string,name:"character"|"location"|"timeline"|"path"|"origin")=><label className="field">{label}
    <input maxLength={80} value={filter[name]||""} onChange={e=>update({[name]:e.target.value})}/></label>
  const day=(n?:number)=>{
    if(n===undefined)return ""
    const date=new Date(n)
    return new Date(n-date.getTimezoneOffset()*60000).toISOString().slice(0,10)
  }
  const view=filter.viewpoint||stats?.settings.viewpoint||"normal"
  const page=filter.page||0
  return <Modal title="作品记忆" close={close} wide>
    <div className="memory-tabs">
      {["记忆目录","检索原文","深度分析"].map(v=><button key={v} aria-pressed={v===tab} onClick={()=>{setTab(v);setFilter({q:""});setError("");setResult(undefined)}}>{v}</button>)}
      <button className="push" onClick={settings} title="作品记忆设置"><Settings2/>作品记忆设置</button>
    </div>
    <div className="memory-info"><b>{book.name}</b>　{memoryLabel(stats)}　{stats&&stats.documents+" 份文档 · "+stats.chunks+" 个片段"}</div>
    {(issue||error)&&<p role="alert" className="error">{issue||error}</p>}
    <div className={"memory-layout"+(analysis||search?" no-index":"")}>
      {!analysis&&!search&&<div className="memory-directory">{kinds.map(k=>
        <button key={k} aria-pressed={k===kind} onClick={()=>choose(k)}>{k}</button>)}</div>}
      <div className="memory-body">
        {analysis?<AnalysisPanel book={book} desk={desk} connected={connected} candidates={()=>choose("候选记忆")}/>:<>
          <div className="memory-row">
            <div className="search"><Search/><input aria-label={search?"检索问题":"筛选记忆"} maxLength={2000} value={filter.q}
              placeholder={search?"输入原句、问题或相似场景":"搜索人物、事件和关键词"} onChange={e=>update({q:e.target.value})}
              onKeyDown={e=>{if(e.key==="Enter"&&!e.nativeEvent.isComposing)reload()}}/></div>
            <button className="text-btn" onClick={reload} disabled={working}><RefreshCw/>刷新</button>
            {!search&&<button className="text-btn" onClick={()=>setEditing(newMemory("",memoryKinds.some(x=>x===kind)&&kind!=="待核对"?kind:"作者决定"))}><Plus/>新建记忆</button>}
          </div>
          {search&&<div className="memory-fields">
            <label className="field">方式<select value={filter.method??stats?.settings.method??"hybrid"} onChange={e=>update({method:e.target.value as MemorySearch["method"]})}>
              {Object.entries(methods).map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
            <label className="field">目的<select value={filter.task??""} onChange={e=>update({task:e.target.value as MemorySearch["task"]||undefined})}>
              <option value="">自动判断</option>{retrievalTasks.map(t=><option key={t}>{t}</option>)}</select></label>
            <label className="field">阅读范围<select value={view} onChange={e=>update({viewpoint:e.target.value as Viewpoint})}>
              {Object.entries(views).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
            {view==="character"&&<label className="field">视角人物<input maxLength={60} value={filter.perspective??stats?.settings.character??""} onChange={e=>update({perspective:e.target.value})}/></label>}
          </div>}
          <details className="memory-filter"><summary>按人物、章节、来源等筛选</summary>
            <div className="memory-fields">{field("人物","character")}{field("地点","location")}{field("时间线","timeline")}
              {number("起始章节","fromChapter")}{number("结束章节","toChapter")}{number("场次","scene")}
              <label className="field">修改起始<input type="date" value={day(filter.afterTime)} onChange={e=>update({afterTime:e.target.value?new Date(e.target.value+"T00:00:00").getTime():undefined})}/></label>
              <label className="field">修改截至<input type="date" value={day(filter.beforeTime)} onChange={e=>update({beforeTime:e.target.value?new Date(e.target.value+"T23:59:59.999").getTime():undefined})}/></label>
              <label className="field">来源版本<input type="number" min={1} value={filter.version??""} onChange={e=>update({version:Number(e.target.value)||undefined})}/></label>
              {field("来源路径","path")}
              <label className="field">修改来源<select value={filter.origin||""} onChange={e=>update({origin:e.target.value})}><option value="">全部</option>
                {Object.entries(labels).map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
              <label className="field">确认状态<select value={filter.status||""} onChange={e=>update({status:e.target.value})}><option value="">全部</option>
                {["明确","确认","候选","推断","有效","拒绝","已撤销","删除","失效","待核对"].map(v=><option key={v}>{v}</option>)}</select></label>
              {search&&<label className="field">类别<select value={filter.kind||""} onChange={e=>update({kind:e.target.value})}><option value="">全部</option>
                {["小说正文","剧本正文",...memoryKinds].map(v=><option key={v}>{v}</option>)}</select></label>}
            </div>
            <button className="text-btn" onClick={()=>setFilter({q:filter.q})}>清除筛选</button>
          </details>
          {result?.warning&&<p className="memory-warn">{result.warning}</p>}
          {search&&<p className="hint">仅供作者在本机查询。发送给 Agent 的内容还会经过必读、工作台权限和文稿版本核对。</p>}
          {result&&<small>{result.total??result.items.length} 项 {result.elapsed!=null?"· "+Math.round(result.elapsed)+" ms":""}</small>}
          {!result?.items.length&&<p className="hint">{working?"正在查找…":search&&!filter.q?"输入要查找的内容。":kind==="待核对"?"人物年龄、身份或知情范围变动后，可能受影响的文稿会出现在这里。":"暂时没有匹配的记忆。"}</p>}
          {result?.items.map(item=>{
            const recent=item.kind==="近期修改",impact=item.id.startsWith("impact-"),raw=search&&item.kind==="原文"
            const transient=recent||impact||raw||item.status==="失效"
            const personal=()=>({...newMemory(recent&&["拒绝","已撤销","失效","删除"].includes(item.status)?"":item.text.slice(0,6000),recent?"文风记忆":"作者决定",item.title.slice(0,150)),
              reason:item.path+" · 第 "+item.version+" 版",pinned:true})
            return <article key={item.id} className="memory-entry">
              <div className="row">{item.pinned&&<Pin/>}<strong>{item.title}</strong><small className="push">{item.kind} · {item.status}</small></div>
              <small>{labels[item.origin]||item.origin}　{item.path?item.path+" · 第 "+item.version+" 版":""}　{item.time?new Date(item.time).toLocaleString():""}</small>
              {item.character&&<small>涉及 {item.character}　{item.location}</small>}
              {(item.knownBy?.length>0||item.reveal>0)&&<small>知情人 {item.knownBy.join("、")||"未指明"}　{item.reveal?"第 "+item.reveal+" 章或集公开":""}</small>}
              <div className="memory-content">{item.text}</div>
              {item.reason&&<p className="hint">{item.reason}</p>}
              {details(item)}
              {item.status==="候选"&&item.details&&<details><summary>{item.origin==="本地归纳"?"参考记录":"原文依据"}</summary><pre className="memory-reading">{item.details}</pre></details>}
              <div className="memory-row">
                {item.path&&<button className="text-btn" onClick={()=>open(item)}><FileSearch/>查看原文</button>}
                {impact?<button className="text-btn" onClick={()=>void act("delete",item)}><Check/>标为已处理</button>:<>
                  {item.status==="候选"&&item.kind!=="待核对"&&<button className="text-btn" onClick={()=>void act("put",{...item,status:"确认"})}><Check/>确认</button>}
                  <button className="text-btn" disabled={item.status==="未保存"} onClick={()=>setEditing(transient?personal():item)}>
                    {transient?<Pin/>:<Pencil/>}{transient?"另存并固定":"编辑"}</button>
                  {!transient&&item.status!=="候选"&&<button className="text-btn" onClick={()=>void act("put",{...item,pinned:!item.pinned,status:"确认"})}>
                    {item.pinned?<PinOff/>:<Pin/>}{item.pinned?"取消固定":item.status==="确认"?"固定":"确认并固定"}</button>}
                  {!raw&&item.status!=="未保存"&&<button className="text-btn push" onClick={()=>setRemove(item.id)}><Trash2/>{item.status==="候选"?"忽略":"删除"}</button>}
                </>}
              </div>
              {remove===item.id&&<div className="memory-row memory-warn">仅从记忆中移除，原稿不变。
                <button className="quiet" onClick={()=>setRemove("")}>取消</button><button className="quiet" onClick={()=>void act("delete",item)}>确认移除</button></div>}
            </article>
          })}
          {!!result?.total&&result.total>80&&<div className="memory-row">
            <button className="quiet" disabled={!page} onClick={()=>update({page:page-1})}>上一页</button>
            <small>第 {page+1} / {Math.ceil(result.total/80)} 页</small>
            <button className="quiet" disabled={(page+1)*80>=result.total} onClick={()=>update({page:page+1})}>下一页</button>
          </div>}
        </>}
      </div>
    </div>
    {editing&&<MemoryEditor project={book.id} item={editing} close={()=>setEditing(undefined)} done={saved=>{
      setEditing(undefined);choose(saved.status==="候选"?"候选记忆":saved.kind);reload()
    }}/>}
  </Modal>
}

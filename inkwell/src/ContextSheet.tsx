import { useEffect, useRef, useState } from "react"
import { Check, ChevronRight, LockKeyhole, RefreshCw, ScrollText } from "lucide-react"
import { retrievalTasks, type ContextBundle, type ContextChoice, type ContextPart, type Viewpoint } from "../shared/memory.ts"
import type { Desk } from "./desk.ts"
import { Modal } from "./ui.tsx"
import { errorText } from "./api.ts"

export const views:Record<Viewpoint,string>={normal:"正常创作",global:"全局规划",character:"角色视角"}
const count=(n:number)=>n>999?(n/1000).toFixed(1)+"K":String(n)
export function ContextLink({desk,open}:{desk:Desk;open:()=>void}){
  const b=desk.lastBundle
  return <button className="context-link" onClick={open} disabled={!desk.gate.open} title="检查本轮资料、来源和阅读范围">
    <ScrollText/>本次上下文
    <small className="push">{desk.choice.preview?"已核对":desk.session.draft?"发送前预览":b?"上次约 "+count(b.tokens):"查看与调整"}</small><ChevronRight/>
  </button>
}
function Part({part,locked,toggle}:{part:ContextPart;locked:boolean;toggle:()=>void}){
  return <div className={"ctx-part"+(part.excluded?" omitted":"")}>
    {part.required?<LockKeyhole aria-label="强制保留"/>:
      <input aria-label={"包含 "+part.name} type="checkbox" disabled={locked} checked={!part.excluded} onChange={toggle}/>}
    <details>
      <summary><span>{part.name}</span><small>约 {part.tokens.toLocaleString()}</small></summary>
      <p className="hint">{part.reason}{part.methods?.length?" · "+part.methods.join(" / "):""}</p>
      {part.path&&<small>{part.path}　{part.version?"第 "+part.version+" 版":""}　{part.hash?.slice(0,10)}
        {part.from!=null&&part.to!=null?" · 字符 "+part.from+"–"+part.to:""}</small>}
      <pre className="memory-reading">{part.text}</pre>
    </details>
  </div>
}
export function ContextSheet({desk,close,settings}:{desk:Desk;close:()=>void;settings:()=>void}){
  const [previous,setPrevious]=useState(!!desk.lastBundle&&!desk.session.draft)
  const [bundle,setBundle]=useState<ContextBundle|undefined>(previous?desk.lastBundle:undefined)
  const [choice,setChoice]=useState<ContextChoice>({...desk.choice,preview:undefined,allowBatch:undefined})
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState("")
  const [confirmed,setConfirmed]=useState(false)
  const sequence=useRef(0)
  const draft=desk.session.draft
  const prefs=desk.stats?.settings
  const mode=choice.mode??prefs?.viewpoint??"normal"
  async function preview(next=choice){
    const id=++sequence.current
    setError("");setConfirmed(false);setBusy(true)
    try{
      const value=await desk.previewContext(draft.trim()||"根据当前文稿查找相关资料。",next)
      if(sequence.current===id)setBundle(value)
    }catch(e){if(sequence.current===id){setError(errorText(e));setBundle(undefined)}}
    finally{if(sequence.current===id)setBusy(false)}
  }
  useEffect(()=>{
    if(previous){setBundle(desk.lastBundle);setBusy(false);setError("");return}
    const timer=window.setTimeout(()=>void preview(),200)
    setBusy(true)
    return ()=>{window.clearTimeout(timer);sequence.current++}
  },[previous,choice,draft])
  const groups=new Map<string,ContextPart[]>()
  for(const item of bundle?.parts??[])groups.set(item.label,[...groups.get(item.label)??[],item])
  function toggle(part:ContextPart){
    const omit=new Set(choice.omit??[])
    if(omit.has(part.id))omit.delete(part.id)
    else omit.add(part.id)
    setBundle(current=>current?{...current,parts:current.parts.map(row=>row.id===part.id?{...row,excluded:!row.excluded}:row)}:current)
    setChoice({...choice,omit:[...omit]})
  }
  return <Modal title="本次上下文" close={close} wide>
    <div className="memory-tabs">
      <button aria-pressed={!previous} onClick={()=>setPrevious(false)}>发送前预览</button>
      {desk.lastBundle&&<button aria-pressed={previous} onClick={()=>setPrevious(true)}>上次实际发送</button>}
      <button className="push" onClick={settings}>调整检索</button>
      {!previous&&<button onClick={()=>void preview()} disabled={busy}><RefreshCw/>刷新</button>}
    </div>
    {!previous&&<>
      <div className="memory-fields">
        <label className="field">检索目的<select value={choice.task??""} onChange={e=>setChoice({...choice,task:e.target.value as ContextChoice["task"]||undefined})}>
          <option value="">自动判断</option>{retrievalTasks.map(t=><option key={t}>{t}</option>)}
        </select></label>
        <label className="field">阅读范围<select value={mode} onChange={e=>setChoice({...choice,mode:e.target.value as Viewpoint,allowedForCharacter:[]})}>
          {Object.entries(views).map(([id,text])=><option key={id} value={id}>{text}</option>)}
        </select></label>
        {mode==="character"&&<label className="field">视角人物<input maxLength={60} value={choice.character??prefs?.character??""} placeholder="人物姓名" onChange={e=>setChoice({...choice,character:e.target.value,allowedForCharacter:[]})}/></label>}
      </div>
      {mode==="character"&&!desk.book.studio&&!!desk.gate.docs.length&&<details className="actor-disclosure">
        <summary>确认角色已知的必读资料</summary>
        <p className="hint">仅当这个角色已知道该文件的全部内容时勾选。只对本次请求和当前文件版本有效，未来章节仍会被拦截。</p>
        {desk.gate.docs.map(d=><label className="check" key={d.path}><input type="checkbox" checked={!!choice.allowedForCharacter?.some(f=>f.path===d.path)}
          onChange={e=>setChoice({...choice,character:choice.character??prefs?.character,
            allowedForCharacter:e.target.checked?[...choice.allowedForCharacter??[],{path:d.path,hash:d.hash}]:
              choice.allowedForCharacter?.filter(x=>x.path!==d.path)})}/>{d.path}</label>)}
      </details>}
      <label className="field compact">本次要求<textarea aria-label="预览本次要求" className="memory-input" maxLength={8000} rows={2} value={draft} onChange={e=>desk.setDraft(e.target.value)} placeholder="填写请求后核对实际资料。留空时仅演示当前文稿的检索结果。"/></label>
    </>}
    {error&&<p role="alert" className="error">{error}</p>}
    {bundle&&<>
      <div className="memory-info"><b>约 {bundle.tokens.toLocaleString()} tokens</b>　单次预算 {bundle.budget.toLocaleString()} · {views[bundle.viewpoint]} · {bundle.task} · 本机检索 {Math.round(bundle.elapsed)} ms</div>
      {bundle.warnings.map(w=><p className="memory-warn" key={w}>{w}</p>)}
      <div className="context-list" aria-busy={busy}>
        {[...groups].map(([label,parts])=><section key={label}>
          <div className="row"><strong>{label}</strong><small className="push">{parts.reduce((n,p)=>n+(p.excluded?0:p.tokens),0).toLocaleString()}</small></div>
          {parts.map(p=><Part key={p.id} part={p} locked={busy||previous} toggle={()=>toggle(p)}/>)}
        </section>)}
      </div>
      {!previous&&bundle.requests>1&&<label className="check"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>我同意发送时分 {bundle.requests} 次检查全文。将使用所选服务额度，外部 API 可能单独计费。</label>}
    </>}
    <div className="buttons">
      <small className="memory-left">{busy?"正在本机检索…":previous?"这是发送时的快照。":"点开条目核读。取消勾选只影响下一次发送。"}</small>
      {!previous&&<button className="quiet" onClick={()=>{desk.setChoice({});setChoice({})}}>重置</button>}
      {previous?<button className="quiet" onClick={close}>关闭预览</button>:<button className="primary" disabled={!bundle||busy||!draft.trim()||bundle.requests>1&&!confirmed}
        onClick={()=>{desk.setChoice({...choice,preview:bundle!.stamp,allowBatch:confirmed});close()}}><Check/>采用本次上下文</button>}
    </div>
  </Modal>
}

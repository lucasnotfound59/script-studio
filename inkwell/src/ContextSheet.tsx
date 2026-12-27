import { useEffect, useRef, useState } from "react"
import { Check, ChevronRight, Copy, LockKeyhole, RefreshCw, ScrollText } from "lucide-react"
import { retrievalTasks, type ContextBundle, type ContextChoice, type Viewpoint } from "../shared/memory.ts"
import { maxContext, type AuditableContextPart, type ContextSummary } from "../shared/types.ts"
import type { Desk } from "./desk.ts"
import { Modal } from "./ui.tsx"
import { errorText } from "./api.ts"

export const views:Record<Viewpoint,string>={normal:"正常创作",global:"全局规划",character:"角色视角"}
const count=(n:number)=>n>999?(n/1000).toFixed(1)+"K":String(n)
export function ContextLink({desk,open}:{desk:Desk;open:()=>void}){
  const b=desk.lastBundle
  const hasSettings = !!(desk.choice.mode || desk.choice.character || desk.choice.task || desk.choice.omit?.length)
  const label = desk.previewStale ? "预览已过期，点此刷新"
    : desk.choice.preview ? "已核对"
    : hasSettings ? "已调整范围"
    : desk.session.draft ? "发送前预览"
    : b ? "上次约 "+count(b.tokens)
    : "查看与调整"
  return <button className={"context-link"+(desk.previewStale?" is-stale":"")} onClick={open} disabled={!desk.gate.open} title="检查本轮资料、来源和阅读范围">
    <ScrollText/>本次上下文
    <small className="push">{label}</small><ChevronRight/>
  </button>
}
function formatManifest(summary: {
  tokens: number; budget: number; chars: number; maxChars: number; viewpoint: Viewpoint; task: string; requests: number;
  parts: { label: string; name: string; path?: string; chars: number; tokens: number; required: boolean; excluded?: boolean; excludeReason?: string; reason: string }[]
}) {
  const lines = [
    `# 本轮上下文来源清单`,
    `字数：${summary.chars.toLocaleString()} / ${summary.maxChars.toLocaleString()} 字`,
    `Token：约 ${summary.tokens.toLocaleString()} / 预算 ${summary.budget.toLocaleString()}`,
    `范围：${views[summary.viewpoint]} · 目的：${summary.task} · 请求次数：${summary.requests}`,
    ""
  ]
  const included = summary.parts.filter(p => !p.excluded)
  const excluded = summary.parts.filter(p => p.excluded)
  lines.push("## 已包含")
  for (const p of included) {
    lines.push(`- [${p.label}] ${p.name}${p.path && p.path !== p.name ? " (" + p.path + ")" : ""} · ${p.chars.toLocaleString()} 字 · 约 ${p.tokens.toLocaleString()} tokens${p.required ? "（必带）" : ""} · ${p.reason}`)
  }
  if (excluded.length) {
    lines.push("", "## 已排除")
    for (const p of excluded) {
      lines.push(`- [${p.label}] ${p.name}${p.path && p.path !== p.name ? " (" + p.path + ")" : ""} · ${p.excludeReason || "已排除"}`)
    }
  }
  return lines.join("\n")
}
function Part({part,locked,toggle}:{part:AuditableContextPart;locked:boolean;toggle:()=>void}){
  const chars = part.text.length
  return <div className={"ctx-part"+(part.excluded?" omitted":"")}>
    {part.required?<LockKeyhole aria-label="强制保留"/>:
      <input aria-label={"包含 "+part.name} type="checkbox" disabled={locked || (!!part.excluded && part.excludeReason !== "已手动排除")} checked={!part.excluded} onChange={toggle}/>}
    <details>
      <summary>
        <span>{part.name}{part.excluded&&part.excludeReason?<em> · {part.excludeReason}</em>:null}</span>
        <small>{chars>0?chars.toLocaleString()+" 字 · ":""}约 {part.tokens.toLocaleString()}</small>
      </summary>
      <p className="hint">{part.reason}{part.excludeReason?" · "+part.excludeReason:""}{part.methods?.length?" · "+part.methods.join(" / "):""}</p>
      {part.path&&<small>{part.path}　{part.version?"第 "+part.version+" 版":""}　{part.hash?.slice(0,10)}
        {part.from!=null&&part.to!=null?" · 字符 "+part.from+"–"+part.to:""}</small>}
      {part.text ? <pre className="memory-reading">{part.text}</pre> : <p className="hint">（内容已隐藏或未纳入本轮发送）</p>}
    </details>
  </div>
}
function SummaryPart({part}:{part:ContextSummary["parts"][number]}){
  return <div className={"ctx-part"+(part.excluded?" omitted":"")}>
    {part.required?<LockKeyhole aria-label="强制保留"/>:<span aria-hidden="true">{part.excluded?"—":"✓"}</span>}
    <details>
      <summary>
        <span>{part.name}{part.excluded&&part.excludeReason?<em> · {part.excludeReason}</em>:null}</span>
        <small>{part.chars>0?part.chars.toLocaleString()+" 字 · ":""}约 {part.tokens.toLocaleString()}</small>
      </summary>
      <p className="hint">{part.reason}{part.excludeReason?" · "+part.excludeReason:""}</p>
      {part.path&&<small>{part.path}</small>}
    </details>
  </div>
}
export function ContextSheet({desk,close,settings,summary}:{desk:Desk;close:()=>void;settings:()=>void;summary?:ContextSummary}){
  const [previous,setPrevious]=useState(!!summary || (!!desk.lastBundle&&!desk.session.draft))
  const [bundle,setBundle]=useState<ContextBundle|undefined>(summary?undefined:(previous?desk.lastBundle:undefined))
  const [choice,setChoice]=useState<ContextChoice>({...desk.choice,preview:undefined,allowBatch:undefined})
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState("")
  const [copied,setCopied]=useState("")
  const [confirmed,setConfirmed]=useState(false)
  const [composing,setComposing]=useState(false)
  const sequence=useRef(0)
  const draft=desk.session.draft
  const prefs=desk.stats?.settings
  const mode=choice.mode??prefs?.viewpoint??"normal"
  async function preview(next=choice){
    if(composing || desk.view.composing)return
    const id=++sequence.current
    setError("");setConfirmed(false);setBusy(true)
    try{
      const value=await desk.previewContext(draft.trim()||"根据当前文稿查找相关资料。",next)
      if(sequence.current===id)setBundle(value)
    }catch(e){if(sequence.current===id){setError(errorText(e));setBundle(undefined)}}
    finally{if(sequence.current===id)setBusy(false)}
  }
  useEffect(()=>{
    if(summary){setBusy(false);setError("");return}
    if(previous){setBundle(desk.lastBundle);setBusy(false);setError("");return}
    if(composing || desk.view.composing)return
    const timer=window.setTimeout(()=>void preview(),200)
    setBusy(true)
    return ()=>{window.clearTimeout(timer);sequence.current++}
  },[previous,choice,draft,composing,summary])
  if(summary){
    const groups=new Map<string,ContextSummary["parts"]>()
    for(const item of summary.parts)groups.set(item.label,[...groups.get(item.label)??[],item])
    const copy=()=>void navigator.clipboard.writeText(formatManifest(summary)).then(()=>setCopied("已复制来源清单")).catch(e=>setError(errorText(e)))
    return <Modal title="本轮来源记录" close={close} wide>
      <div className="memory-info"><b>{summary.chars.toLocaleString()} / {summary.maxChars.toLocaleString()} 字 · 约 {summary.tokens.toLocaleString()} tokens</b>　预算 {summary.budget.toLocaleString()} · {views[summary.viewpoint]} · {summary.task} · 检索 {Math.round(summary.elapsed)} ms</div>
      {summary.warnings.map(w=><p className="memory-warn" key={w}>{w}</p>)}
      <div className="context-list">
        {[...groups].map(([label,parts])=><section key={label}>
          <div className="row"><strong>{label}</strong><small className="push">{parts.reduce((n,p)=>n+(p.excluded?0:p.tokens),0).toLocaleString()}</small></div>
          {parts.map(p=><SummaryPart key={p.id} part={p}/>)}
        </section>)}
      </div>
      {error&&<p role="alert" className="error">{error}</p>}
      <div className="buttons">
        <small className="memory-left">{copied||"这是该条回复发送时保存的不可变来源摘要。"}</small>
        <button className="quiet" onClick={copy}><Copy/>复制本轮来源清单</button>
        <button className="primary" onClick={close}>关闭</button>
      </div>
    </Modal>
  }
  const groups=new Map<string,AuditableContextPart[]>()
  for(const item of (bundle?.parts??[]) as AuditableContextPart[])groups.set(item.label,[...groups.get(item.label)??[],item])
  const totalChars=bundle?(bundle.parts as AuditableContextPart[]).reduce((n,p)=>n+(p.excluded?0:p.text.length),0):0
  function toggle(part:AuditableContextPart){
    const omit=new Set(choice.omit??[])
    if(omit.has(part.id))omit.delete(part.id)
    else omit.add(part.id)
    setBundle(current=>current?{...current,parts:(current.parts as AuditableContextPart[]).map(row=>row.id===part.id?{...row,excluded:!row.excluded,excludeReason:!row.excluded?"已手动排除":undefined}:row)}:current)
    setChoice({...choice,omit:[...omit]})
  }
  const copyManifest=()=>{
    if(!bundle)return
    const text=formatManifest({
      tokens:bundle.tokens,budget:bundle.budget,chars:totalChars,maxChars:maxContext,
      viewpoint:bundle.viewpoint,task:bundle.task,requests:bundle.requests,
      parts:(bundle.parts as AuditableContextPart[]).map(p=>({
        label:p.label,name:p.name,path:p.path,chars:p.text.length,tokens:p.tokens,
        required:p.required,excluded:p.excluded,excludeReason:p.excludeReason,reason:p.reason
      }))
    })
    void navigator.clipboard.writeText(text).then(()=>setCopied("已复制来源清单")).catch(e=>setError(errorText(e)))
  }
  const hasDraft=!!draft.trim()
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
      <label className="field compact">本次要求<textarea aria-label="预览本次要求" className="memory-input" maxLength={8000} rows={2} value={draft}
        onCompositionStart={()=>setComposing(true)}
        onCompositionEnd={()=>setComposing(false)}
        onChange={e=>desk.setDraft(e.target.value)}
        placeholder="填写请求后核对实际资料。留空时可先保存本对话的上下文范围设置。"/></label>
    </>}
    {error&&<p role="alert" className="error">{error}</p>}
    {bundle&&<>
      <div className="memory-info"><b>{totalChars.toLocaleString()} / {maxContext.toLocaleString()} 字 · 约 {bundle.tokens.toLocaleString()} tokens</b>　单次预算 {bundle.budget.toLocaleString()} · {views[bundle.viewpoint]} · {bundle.task} · 本机检索 {Math.round(bundle.elapsed)} ms</div>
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
      <small className="memory-left">{copied||(busy?"正在本机检索…":previous?"这是发送时的快照。":"点开条目核读。留空也可先保存阅读范围与排除项。")}</small>
      {bundle&&<button className="quiet" onClick={copyManifest}><Copy/>复制本轮来源清单</button>}
      {!previous&&<button className="quiet" onClick={()=>{desk.setChoice({});setChoice({})}}>重置</button>}
      {previous?<button className="quiet" onClick={close}>关闭预览</button>:hasDraft?<button className="primary" disabled={!bundle||busy||bundle.requests>1&&!confirmed}
        onClick={()=>{desk.setChoice({...choice,preview:bundle!.stamp,allowBatch:confirmed});close()}}><Check/>采用本次上下文</button>:
        <button className="primary" disabled={busy} onClick={()=>{desk.setChoice({...choice,preview:undefined,allowBatch:undefined});close()}}><Check/>保存设置</button>}
    </div>
  </Modal>
}

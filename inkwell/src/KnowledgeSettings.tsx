import { useEffect, useRef, useState } from "react"
import { Archive, Check, Download, HardDrive, Pause, Play, RefreshCw, Trash2, Upload } from "lucide-react"
import { memoryDefaults, modelBytes, modelCommit, modelHash, modelName, modelVariant, retrievalTasks, type MemorySettings, type ModelStatus, type Viewpoint } from "../shared/memory.ts"
import { Modal } from "./ui.tsx"
import { disk, downloadData, knowledge, memoryLabel, useKnowledge } from "./knowledge.ts"
import { api } from "./api.ts"
import type { Desk } from "./desk.ts"
import type { Project } from "../shared/types.ts"

export const methods={hybrid:"混合检索",fulltext:"关键词检索",semantic:"语义检索"}
const labels:Record<ModelStatus["state"],string>={missing:"未下载",downloading:"下载中",paused:"下载暂停",checking:"校验中",
  installed:"已安装",loading:"加载中",ready:"已加载",error:"操作失败"}
type Props={book:Project;desk?:Desk;connected:boolean;close:()=>void;memory:()=>void;openMode:()=>void}
type Confirmation={text:string;button:string;ok:()=>Promise<unknown>}
export function KnowledgeSettings({book,desk,connected,close,memory,openMode}:Props) {
  const {stats:s,run,working,error,message,setError}=useKnowledge(book.id,desk)
  const [tab,setTab]=useState("检索设置")
  const [options,setOptions]=useState<MemorySettings>()
  const [confirm,setConfirm]=useState<Confirmation>()
  const [consent,setConsent]=useState(false)
  const [backups,setBackups]=useState<string[]>([])
  const file=useRef<HTMLInputElement>(null)
  const backupCount=s?.backupCount
  useEffect(()=>{if(s&&!options)setOptions(s.settings)},[s,options])
  useEffect(()=>{
    if(tab!=="备份与维护"||backupCount===undefined)return
    let visible=true
    void knowledge<string[]>(book.id,"backups").then(names=>{if(visible)setBackups(names)})
      .catch(e=>{if(visible)setError(e instanceof Error?e.message:"读取备份目录失败。")})
    return ()=>{visible=false}
  },[book.id,tab,backupCount,setError])
  const cfg=options??memoryDefaults
  const change=(delta:Partial<MemorySettings>)=>setOptions({...cfg,...delta})
  const m=s?.model
  const online=cfg.idleAnalysis||cfg.finishAnalysis
  const request=(action:string,data={})=>knowledge(book.id,action,data)
  const operation=(operation:string)=>request("model",{operation,confirmed:true})
  const action=(op:string,text:string)=>void run(()=>request(op),text)
  const number=(label:string,name:keyof MemorySettings,min:number,max:number,step=1,multiplier=1)=>
    <label className="field">{label}<input type="number" min={min} max={max} step={step} required
      value={Number(cfg[name])/multiplier} onChange={e=>change({[name]:Math.round(Number(e.target.value)*multiplier*100)/100})}/></label>
  const check=(label:string,name:keyof MemorySettings,disabled=false)=>
    <label className="check"><input type="checkbox" disabled={disabled} checked={!!cfg[name]} onChange={e=>change({[name]:e.target.checked})}/>{label}</label>
  const reset=async(fn:()=>Promise<unknown>)=>{
    await fn()
    const updated=await knowledge<import("../shared/memory.ts").MemoryStats>(book.id,"state")
    setOptions(updated.settings)
    setConsent(false)
  }
  const ready=m?.state==="ready", waiting=m&&["loading","checking","downloading"].includes(m.state)
  const pending=options && JSON.stringify(cfg)!==JSON.stringify(s?.settings)
  return <Modal title="作品记忆设置" close={close} wide>
    <div className="knowledge-heading"><div><h2>作品记忆设置</h2><p>让 AI 更容易找回你的前文。模式选择在正文顶部，技术参数放在高级设置。</p></div><button className="push" onClick={memory}>查看作品记忆 ›</button></div>
    {s&&<div className="memory-info"><b>{memoryLabel(s)}</b>　{s.documents} 份文档 · {s.chunks.toLocaleString()} 个片段 · {s.facts.toLocaleString()} 条索引 · {disk(s.bytes)}</div>}
    {!s&&!error&&<p>正在本机载入知识库…</p>}
    <div className="knowledge-layout">
      <nav className="knowledge-nav" aria-label="作品记忆设置导航">
        {[["检索设置","作品记忆","settings-search"],["高级设置","高级设置","settings-advanced"],["本地模型","本地模型","settings-model"],["同步与分析","同步与分析","settings-sync"],["备份与维护","备份与维护","settings-backup"]].map(([value,label,id])=>
          <button type="button" key={value} aria-pressed={tab===value} onClick={()=>{setConfirm(undefined);setTab(value);document.getElementById(id)?.scrollIntoView({behavior:"smooth",block:"start"})}}>{label}</button>)}
      </nav>
      <div className="knowledge-main">
    <form className="knowledge-form" onSubmit={e=>{
      e.preventDefault()
      if(!s||!options||confirm)return
      void run(async()=>setOptions(await knowledge<MemorySettings>(book.id,"config",{settings:cfg,consent})),
        "已应用到当前作品。")
    }}>
      <fieldset disabled={!s||working||!!confirm} className="memory-scroll knowledge-scroll">
        <section id="settings-search" className="creator-settings">
            <h3>作品记忆范围</h3>
            <p className="hint">正文顶部的「作品记忆模式」负责选择查找方式。这里可以控制 AI 能参考哪些作品资料。</p>
            <div className="memory-mode-setting-note"><strong>当前模式：{cfg.mode === "standard" ? "标准模式 · 推荐" : "轻量模式 · 打开就用"}</strong><button type="button" className="text-btn" onClick={openMode}>更改模式</button></div>
            {check("让 AI 自动参考作品记忆","enabled")}
            <p className="setting-help">打开后，AI 会在发送前查找相关人物、章节和设定。关闭后仍保留本地资料和修改记录。</p>
            <label className="field">AI 可以看到的范围
              <select value={cfg.viewpoint} onChange={e=>change({viewpoint:e.target.value as Viewpoint})}>
                <option value="normal">正常创作 · 当前章节和前文</option>
                <option value="global">全局规划 · 包括后文和结局</option>
                <option value="character">角色视角 · 只看角色知道的内容</option>
              </select>
            </label>
            {cfg.viewpoint==="character"&&<label className="field">角色姓名
              <input required maxLength={60} value={cfg.character} placeholder="例如：林荻" onChange={e=>change({character:e.target.value})}/>
            </label>}
            <label className="check"><input type="checkbox" checked={cfg.references} onChange={e=>change({references:e.target.checked})}/>允许自动参考“参考资料”文件夹</label>
            <p className="setting-help">关闭后，参考资料仍可在对话中手动选择，不会自动带入正文请求。</p>
            {cfg.mode==="standard"&&m?.bytes!==modelBytes&&<p className="memory-warn">标准模式需要先下载本地模型。<button type="button" className="text-btn" onClick={()=>setTab("本地模型")}>去下载模型</button></p>}
            <button type="submit" className="text-btn setting-advanced-link" onClick={e=>{e.preventDefault();setTab("高级设置")}}>查看高级设置</button>
          </section>
        <section id="settings-advanced" className="creator-settings">
            <h3>高级检索设置</h3>
            <p className="hint">这些选项用于调整检索算法和上下文容量。不了解它们时，保持默认值即可。</p>
            <div className="memory-fields">
              <label className="field">检索方式<select value={cfg.method} onChange={e=>change({method:e.target.value as MemorySettings["method"]})}>
                {Object.entries(methods).map(([v,l])=><option key={v} disabled={v==="semantic"&&cfg.mode!=="standard"} value={v}>{l}</option>)}
              </select></label>
              {number("返回片段数","results",1,20)}
              {number("上下文容量（高级）","budget",1500,90000)}
              {cfg.mode==="standard"&&<label className="field">向量维度<select value={cfg.dimensions} onChange={e=>change({dimensions:Number(e.target.value) as 1024|512})}>
                <option value="1024">1024 · 原生</option><option value="512">512 · 节省空间</option></select></label>}
              {cfg.mode==="standard"&&number("关键词权重","keywordWeight",0,4,0.1)}
              {cfg.mode==="standard"&&number("语义权重","semanticWeight",0,4,0.1)}
            </div>
            {s&&s.settings.dimensions!==cfg.dimensions&&<p className="hint">切换维度后会单独建立索引，旧向量不会混用。</p>}
            {check("补充相邻段落与上级片段","adjacent")}
            <details><summary>自定义检索提示词</summary>
              <p className="setting-help">只有明确需要改变检索方向时才修改。原始提示词按任务分别保存。</p>
              {retrievalTasks.map(t=><label className="field" key={t}>{t}<textarea className="memory-input" rows={2} maxLength={700}
                value={cfg.prompts[t]} onChange={e=>change({prompts:{...cfg.prompts,[t]:e.target.value}})}/></label>)}
              <button type="button" className="text-btn" onClick={()=>change({prompts:memoryDefaults.prompts})}>恢复默认提示词</button>
            </details>
          </section>
        {m&&<section id="settings-model" className="creator-settings">
          <div className="memory-model row"><HardDrive/><div><strong>本机相似资料模型</strong>
            <small>{modelName} · 约 {disk(modelBytes)} · 只在本机运行</small></div><b className="push">{labels[m.state]}</b></div>
          <p className="hint">本机所有作品共用一份模型。下载来自 Hugging Face 的 Qwen 官方仓库，不发送文稿。下载后在正文顶部选择标准模式。</p>
          {(m.partial>0||m.state==="downloading")&&<>
            <progress value={m.partial} max={modelBytes}/><small>{disk(m.partial)} / {disk(modelBytes)} · {(100*m.partial/modelBytes).toFixed(1)}%</small>
          </>}
          <div className="memory-badges"><span>磁盘 {disk(m.bytes+m.partial)}</span>
            <span>{m.verified?"SHA-256 已通过":"载入前自动校验"}</span><span>{m.backend||"未驻留内存"}</span>
          </div>
          <details className="advanced-model"><summary>模型高级信息</summary>
            <small className="memory-hash">版本 {modelCommit.slice(0,10)} · GGUF {modelVariant} · SHA-256 {modelHash} · Apache 2.0</small>
          </details>
          {m.error&&<p role="alert" className="error">{m.error}</p>}
          <div className="memory-row">
            {m.state==="downloading"?<button type="button" className="quiet" onClick={()=>void run(()=>operation("cancel"))}><Pause/>取消下载</button>:
            !m.bytes?<button type="button" className="primary" disabled={waiting} onClick={()=>void run(()=>operation("download"))}><Download/>{m.partial?"断点续传":m.state==="error"?"重试下载":"下载模型"}</button>:
            <>
              <button type="button" className="quiet" disabled={waiting} onClick={()=>void run(()=>operation("verify"),"文件校验通过。")}><Check/>校验文件</button>
              <button type="button" className="quiet" disabled={waiting} onClick={()=>void run(()=>operation(ready?"release":"load"))}>{ready?"释放模型":"加载模型"}</button>
            </>}
            {!!(m.bytes+m.partial)&&<button type="button" className="text-btn" disabled={waiting} onClick={()=>setConfirm({text:"将删除所有作品共用的本地模型和下载缓存，保留正文、记忆和索引。",button:"确认删除模型",ok:()=>operation("delete")})}><Trash2/>删除模型</button>}
          </div>
          <details className="advanced-model"><summary>调整后台资源</summary>
            <div className="memory-fields">{number("空闲释放 · 分钟","unloadMinutes",1,120)}{number("本机推理 CPU 线程","threads",1,4)}</div>
          </details>
          <p className="hint">后台只处理一个向量任务，优先响应写作请求。手动释放可暂停后台推理，直到下次主动语义查询或恢复索引。</p>
        </section>}
        <section id="settings-sync" className="creator-settings">
          <h3>写作与本地同步</h3>
          <div className="memory-fields">
            {number("合并输入 · 秒","editIdleMs",0.3,10,0.1,1000)}
            {number("自动保存 · 秒","autoSaveMs",0.3,30,0.1,1000)}
            {number("空闲后更新向量 · 秒","vectorIdleMs",0,180,0.1,1000)}
          </div>
          <p className="hint">普通输入、保存和索引都在本机完成。手动保存立即落盘。连续输入期间也会定时保护草稿。</p>
          <h3>Agent 深度分析</h3>
          <p className="hint">默认关闭。手动分析和批量选择在「作品记忆」中操作。以下两项仅在当前会话生效，重启应用后需要重新授权。</p>
          {check("点击「完成本章」时用 Codex 提取候选记忆","finishAnalysis",!connected&&!cfg.finishAnalysis)}
          {!book.studio&&check("空闲时用 Codex 分析改动过的正文","idleAnalysis",!connected&&!cfg.idleAnalysis)}
          {!connected&&<small>连接本机 Codex 后可开启自动分析。</small>}
          {cfg.idleAnalysis&&<div className="memory-fields">{number("写作空闲 · 秒","analysisDelay",60,7200)}{number("本次最多自动分析文档数","analysisBatch",1,10)}</div>}
          {online&&<label className="check memory-warn"><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/>我同意向已连接的 Codex 发送对应文稿和必读资料，使用订阅额度。候选内容需要另行确认。</label>}
        </section>
        {s&&<section id="settings-backup" className="creator-settings">
          <small className="memory-hash">作品编号 {s.uuid}</small>
          <p className="hint">Markdown 原稿始终保留在作品文件夹。备份包含 SQLite 快照和可导入的作者记忆文件。恢复会先备份当前内容，再替换本作品的记忆与偏好，正文不变。</p>
          <div className="memory-row">
            <button type="button" className="quiet" onClick={()=>action(s.paused?"resume":"pause",s.paused?"已恢复。":"索引已暂停。")}>{s.paused?<Play/>:<Pause/>}{s.paused?"恢复索引":"暂停索引"}</button>
            <button type="button" className="quiet" onClick={()=>action("retry","已重新检查文件。")}><RefreshCw/>重试同步</button>
            <button type="button" className="quiet" onClick={()=>setConfirm({text:"将从 Markdown 重新构建全文和向量索引，保留作者记忆和原稿。",ok:()=>request("rebuild"),button:"确认重建"})}>重建知识库</button>
          </div>
          <h3>作品记忆备份</h3>
          <div className="memory-row">
            <button type="button" className="quiet" onClick={()=>action("backup","已备份到 .inkwell/backups。")}><Archive/>立即备份</button>
            <button type="button" className="quiet" onClick={()=>void run(async()=>downloadData(await knowledge<string>(book.id,"export")))}><Download/>导出记忆</button>
            <button type="button" className="quiet" onClick={()=>void run(async()=>{
              const result=await api<{text:string}>("feedback-export",{project:book.id})
              downloadData(result.text)
            })}><Download/>导出本地反馈</button>
            <button type="button" className="quiet" onClick={()=>file.current?.click()}><Upload/>导入备份</button>
            <input ref={file} type="file" hidden accept=".json" onChange={e=>{
              const f=e.currentTarget.files?.[0]
              e.currentTarget.value=""
              if(f)setConfirm({text:"将从 "+f.name+" 恢复本作品的记忆和设置，当前状态会自动备份。",button:"确认恢复",ok:()=>reset(async()=>request("import",{raw:await f.text()}))})
            }}/>
          </div>
          {backups.map(name=><div className="memory-row backup-line" key={name}>
            {new Date(Number(name.split("-")[1])).toLocaleString()} <small>{name.slice(-13,-5)}</small>
            <button type="button" className="text-btn push" onClick={()=>setConfirm({text:"恢复这份备份的记忆与设置。当前状态会自动备份。",button:"确认恢复",ok:()=>reset(()=>request("restore",{name}))})}>恢复此版本</button>
          </div>)}
        </section>}
      </fieldset>
      {(error||s?.lastError)&&<p className="error" role="alert">{error||s?.lastError}</p>}
      {confirm?<div className="memory-row memory-warn"><span>{confirm.text}</span>
        <button type="button" className="quiet" disabled={working} onClick={()=>setConfirm(undefined)}>取消</button>
        <button type="button" className="primary" disabled={working} onClick={()=>{const op=confirm.ok;setConfirm(undefined);void run(op,"操作已完成。")}}>{confirm.button}</button>
      </div>:<div className="buttons"><small className="memory-left">{working?"正在处理…":pending?"有尚未保存的设置":message}</small>
        <button type="button" className="quiet" onClick={close}>完成</button>
        <button className="primary" disabled={working||!s||(online&&(!consent||!connected))}>保存设置</button>
      </div>}
    </form>
      </div>
    </div>
  </Modal>
}

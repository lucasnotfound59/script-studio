import { ContextLink, ContextSheet } from "./ContextSheet.tsx"
import { MemoryEditor, newMemory } from "./MemoryEditor.tsx"
import { FeedbackDialog } from "./FeedbackDialog.tsx"
import { HandoffPanel } from "./Google.tsx"
import { useEffect, useRef, useState } from "react"
import {
  ArrowUp, ChevronDown, ChevronRight, Check, Copy, X, PencilLine, Lightbulb, ArrowRight,
  Paperclip, Quote, BookOpen, MessagesSquare, MessageSquarePlus, Square, Sparkles,
  FilePenLine, List, Search, Clapperboard, ScanText, RefreshCw, AlertTriangle, Feather, WandSparkles, ThumbsUp, ThumbsDown
} from "lucide-react"
import { Conversations } from "./Conversations.tsx"
import { AssistantMark, Buttons, Icon, Modal } from "./ui.tsx"
import { hanCount, title, type Policy, type Review, type DocumentData, type ChatEntry } from "../shared/types.ts"
import type { Desk } from "./desk.ts"
import { api, errorText } from "./api.ts"
import { creativityLabels } from "../shared/workbench.ts"

const novelTools = [
  { icon: Feather, name: "润色文段", prompt: "帮我润色选中的段落，保留原有文风和叙事视角。" },
  { icon: FilePenLine, name: "续写下文", prompt: "根据大纲和当前情节，接着本章末尾续写约 500 字。" },
  { icon: ScanText, name: "检查设定", prompt: "对照我引用的前文、人物和大纲，检查这一章是否存在矛盾。标明依据，缺少资料时请说明。", advice: true },
  { icon: Quote, name: "打磨对话", prompt: "给这段对话添加更多潜台词，让人物各有自己的说话方式。" },
  { icon: List, name: "调整节奏", prompt: "在不改变剧情的情况下改善叙事节奏，保留原来的语气。" },
  { icon: Lightbulb, name: "只给建议", prompt: "以文学编辑的视角读这段文字，只给我具体建议，不要修改正文。", advice: true }
]
const researchTools = [
  { icon: BookOpen, name: "梳理资料", prompt: "概括这份资料，按主题列出事实和需要核实的内容，不要改原文。", advice: true },
  { icon: Quote, name: "摘录要点", prompt: "从当前资料中摘出最有用的短句，标注所在小节，解释为什么值得保留。", advice: true },
  { icon: List, name: "整理时间线", prompt: "按时间顺序列出事件、人物及原文依据，标明无法确定的日期。", advice: true },
  { icon: ScanText, name: "对照资料", prompt: "核对当前资料与引用中的分歧，逐项给出双方依据。", advice: true },
  { icon: Lightbulb, name: "寻找创作线索", prompt: "整理可供创作借鉴的细节，将已有事实与虚构可能性分开。", advice: true }
]
const scriptTools = [
  { icon: BookOpen, name: "立项与设定", prompt: "根据当前项目配置梳理剧名、集数、单集时长和主线，先问我最需要明确的一个问题。", advice: true },
  { icon: MessagesSquare, name: "梳理人物", prompt: "根据所选人物和设定，检查人物的动机、台词口吻和本集的状态变化。", advice: true },
  { icon: Clapperboard, name: "拆分场次", prompt: "依据当前分集大纲和已引用的写作包，为本集拟分场表，列出场号、时间内外地点、人物和每场任务。" },
  { icon: FilePenLine, name: "续写一场", prompt: "根据我引用的分场表和写作包续写下一场，保留场景头、人物行、△动作和角色名：台词的格式。" },
  { icon: Quote, name: "打磨台词", prompt: "润色选中台词，增强潜台词和人物辨识度，保持场次、人物及剧情不变。" },
  { icon: ScanText, name: "审稿与伏笔", prompt: "核对本集与我引用的前情、人物状态和伏笔。列出有依据的连贯性问题，提出对应修改建议。", advice: true }
]
const modes: Record<Policy, string> = { suggest: "建议模式", direct: "直接编辑", advice: "只讨论" }

function Suggestion({ r, desk }: { r: Review; desk: Desk }) {
  const [expanded, setExpanded] = useState(false)
  const editable = r.state === "pending"
  const conflict = r.state === "conflict"
  const invalid = r.state === "invalid"
  const finished = !editable && !conflict && !invalid
  const current = desk.file.text.slice(r.paragraphFrom, r.paragraphTo)
  const label = { pending: "修改建议", conflict: "同段冲突", invalid: "未能定位", accepted: "已采纳", rejected: "已拒绝", undone: "已撤销" }[r.state]
  const line = desk.view.state.doc.lineAt(Math.min(r.from, desk.view.state.doc.length)).number
  return <section className={"review " + r.state} data-review={r.state}>
    <div className="row">
      <button className="review-title" onClick={() => finished ? setExpanded(!expanded) : desk.reveal(r.id)}>
        {finished ? <Check /> : (invalid || conflict) ? <AlertTriangle /> : <PencilLine />}{label}
        {!invalid && <small>第 {line} 行</small>}
      </button>
      <Icon label="复制建议稿" onClick={() => navigator.clipboard.writeText(r.replacement).then(() => desk.alert("建议已复制。")).catch(e => desk.alert(errorText(e)))}><Copy /></Icon>
    </div>
    {(!finished || expanded) && <>
      {r.note && <p className="hint">{r.note}</p>}
      {conflict && <><p className="hint">你也修改了这一段。正文保留你的版本，建议可复制后手动合并。</p>
        <small>我的版本</small><div className="excerpt">{current || "（已删除）"}</div></>}
      {(conflict || invalid) && <small>请求时的原文</small>}
      {r.original && <div className="minus excerpt">{r.original}</div>}
      {conflict && <small>AI 版本</small>}
      <div className="plus excerpt">{r.replacement || "（删除这段文字）"}</div>
      {!finished && <div className="review-actions">
        {editable && <button className="primary" disabled={desk.applying || desk.file.conflict} onClick={() => void desk.accept(r.id)}><Check />接受</button>}
        <button className="quiet" onClick={() => desk.reject(r.id)}><X />{conflict ? "保留我的版本" : invalid ? "收起" : "拒绝"}</button>
      </div>}
    </>}
  </section>
}

function References({ desk, close }: { desk: Desk; close: () => void }) {
  const [query, setQuery] = useState("")
  const [chosen, setChosen] = useState(desk.refs)
  const [excerpts, setExcerpts] = useState(desk.session.excerpts ?? {})
  const [file, setFile] = useState<DocumentData>()
  const [slice, setSlice] = useState({ from: 0, to: 0 })
  const [error, setError] = useState("")
  const options = desk.book.files.filter(f => f !== desk.path && !desk.gate.docs.some(d => d.path === f) &&
    (!desk.gate.allowed || desk.gate.allowed.includes(f)) && f.includes(query))
  const imported = options.filter(p => p.startsWith("参考资料/"))
  const rest = options.filter(p => !p.startsWith("参考资料/"))
  const choose = (path: string, include: boolean) => {
    setChosen(include ? Array.from(new Set([...chosen, path])) : chosen.filter(f => f !== path))
    if (!include) setExcerpts(Object.fromEntries(Object.entries(excerpts).filter(([key]) => key !== path)))
  }
  return <Modal title={file ? "节选 · " + title(file.path) : "引用资料"} close={close} wide={!!file}>
    {file ? <>
      <p className="hint">用鼠标选取要附带的原文。只发送选中的内容，文档版本变化后须重新选择。</p>
      <textarea aria-label="选择节选文字" readOnly className="extract-text" value={file.text}
        onSelect={e => setSlice({ from: e.currentTarget.selectionStart, to: e.currentTarget.selectionEnd })} />
      <div className="buttons">
        <small>选中 {slice.to - slice.from} 字符</small>
        <button className="quiet" onClick={() => setFile(undefined)}>返回</button>
        <button className="primary" disabled={slice.from === slice.to} onClick={() => {
          setExcerpts({ ...excerpts, [file.path]: { ...slice, hash: file.hash } })
          choose(file.path, true); setFile(undefined)
        }}>只引用节选</button>
      </div>
    </> : <>
      <p className="hint">正文和必读资料自动附带。还可选择最多 12 份其他资料或节选，保存在这条对话中。{desk.book.studio && " 剧本各步骤按原工作台范围阅读。其他资料可以单独打开研读。"}</p>
      <div className="search"><Search /><input aria-label="搜索资料" placeholder="搜索项目文件" value={query} onChange={e => setQuery(e.target.value)} /></div>
      {!!desk.gate.docs.length && <div className="chips automatic">{desk.gate.docs.map(d => <span key={d.path}><Check />{title(d.path)} · 自动</span>)}</div>}
      <div className="choices">
        {[...imported, ...rest].map(path => <div className="row ref-option" key={path}>
          <label><input type="checkbox" checked={chosen.includes(path)} disabled={chosen.length >= 12 && !chosen.includes(path)}
            onChange={() => choose(path, !chosen.includes(path))} />{path}</label>
          <button className="text-btn push" disabled={chosen.length >= 12 && !chosen.includes(path)} onClick={() => {
            void api<DocumentData>("read", { project: desk.book.id, path }).then(doc => { setFile(doc); setSlice({ from: 0, to: 0 }) })
              .catch(e => setError(errorText(e)))
          }}>{excerpts[path] ? "已选 " + (excerpts[path].to - excerpts[path].from) + " 字符" : "节选"}</button>
        </div>)}
        {!options.length && <p className="hint">没有其他可引用的文稿。</p>}
      </div>
      {error && <p className="error">{error}</p>}
      <Buttons close={close}><button className="primary" onClick={() => {
        desk.session.excerpts = excerpts; desk.refs = chosen; desk.refresh(); close()
      }}>确定引用{chosen.length ? " " + chosen.length + " 份" : ""}</button></Buttons>
    </>}
  </Modal>
}

export function Chat({ desk, config, connected, connect, reading, jump, background, changing, settings, rules }: {
  changing: boolean; settings:()=>void; rules:()=>void
  reading: () => void; jump: (path: string, id: string) => void; background: Desk[]
  desk: Desk; config: () => void; connected: boolean; connect: () => void
}) {
  const draft = desk.session.draft
  const setDraft = (value: string) => desk.setDraft(value)
  const [popup, setPopup] = useState<"tools" | "refs" | "create" | "list" | "context" | null>(null)
  const [decision,setDecision]=useState<ReturnType<typeof newMemory>>()
  const [feedback,setFeedback]=useState<{entry:ChatEntry;rating:"up"|"down"}>()
  const input = useRef<HTMLTextAreaElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const tools = desk.gate.stage === "独立研读" ? researchTools : desk.mode === "novel" ? novelTools : scriptTools
  const close = () => setPopup(null)
  const job = desk.job
  const selected = desk.selected
  const last = desk.log.at(-1)
  const provider = desk.route === "antigravity" ? "Gemini" : desk.custom ? desk.custom.model : "Codex"
  const enabled = !changing && !job && !desk.applying && desk.ready && desk.gate.open && (!!desk.custom || connected)
  useEffect(() => {
    const node = log.current
    if (node && follow.current) node.scrollTop = node.scrollHeight
  }, [desk.conversation, desk.log.length, last?.reply, job?.preview, job?.status, last?.reviews.length, job])
  useEffect(() => {
    if (input.current) {
      input.current.style.height = "auto"
      input.current.style.height = Math.min(180, Math.max(60, input.current.scrollHeight)) + "px"
    }
  }, [draft])
  function send() {
    if (!draft.trim() || !enabled) return
    follow.current = true
    void desk.submit(draft.trim())
    setDraft("")
  }
  function choose(tool: typeof novelTools[number]) {
    if (desk.selected) desk.shareSelection(true)
    setDraft(tool.prompt)
    if (tool.advice || desk.readOnly) desk.policy = "advice"
    else if (desk.policy === "advice") desk.policy = "suggest"
    desk.refresh()
    close()
    input.current?.focus()
  }
  const quick = <div className="tool-list">
    {tools.map(t => <button key={t.name} onClick={() => choose(t)} title={t.prompt}>
      <t.icon /><span>{t.name}</span><ArrowRight className="arrow" />
    </button>)}
  </div>
  return <aside className="chat" aria-label="协作对话">
    <div className="chat-head bar">
      <button className="provider" onClick={config} aria-label="选择 AI 服务" title="选择 AI 服务与查看隐私设置">
        <AssistantMark /><strong>{provider}</strong><ChevronDown />
      </button>
      <span className={"connection " + (desk.custom ? "custom" : connected ? "online" : "")}>
        <i />{desk.handoff ? "交接" : desk.route === "antigravity" ? "agy" : desk.custom ? "自定义" : connected ? "订阅" : "未连接"}
      </span>
      <Icon className="push" label="新对话" disabled={!desk.ready} onClick={() => setPopup("create")}><MessageSquarePlus /></Icon>
    </div>
    <div className="ai-rail" aria-label="当前创作风格">
      <button className="creativity-mode" onClick={rules} title="调整自动提示词和创作自由度">创作：{creativityLabels[desk.gate.creativity]}</button>
    </div>
    <div className="thread-row">
      <button aria-label="切换对话" onClick={() => setPopup("list")} title={desk.session.role || desk.session.name}>
        <MessagesSquare /><span>{desk.session.name}</span><ChevronDown />
        {desk.running > (job ? 1 : 0) ? <small>另有 {desk.running - (job ? 1 : 0)} 条生成中</small> :
          desk.sessions.some(s => s.unread) ? <i className="unread" /> : null}
      </button>
      <button className="push" onClick={reading} title="查看自动提示词和本轮必读资料"><BookOpen />{desk.gate.docs.length ? desk.gate.docs.length + " 份资料" : "规则"}</button>
    </div>
    <ContextLink desk={desk} open={()=>setPopup("context")}/>
    <div className="chat-body" ref={log} onScroll={e => {
      const node = e.currentTarget
      follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 55
    }}>
      {!desk.log.length ? <div className="intro">
        <div className="kicker">快捷操作</div>
        {quick}
      </div> : <div className="entries">
        {desk.log.map(entry => {
          const working = entry === last && job
          return <article key={entry.id}>
            <div className="user-msg">{entry.prompt}</div>
            {!!entry.refs.length && <div className="attached">{entry.refs.map(title).join(" · ")}</div>}
            {entry.contextWarnings?.map(note=><p className="memory-warn" key={note}>{note}</p>)}
            <div className="author"><AssistantMark />{provider}{entry.stage && <small>{entry.stage}</small>}{entry.stopped && <small>已停止</small>}</div>
            {entry.reply && <div className={"reply" + (entry.error ? " error" : "")}>{entry.reply}</div>}
            {!working && entry.reply && !entry.error && !entry.stopped && <div className="feedback-actions" aria-label="回复反馈">
              <span>这条回复有帮助吗？</span>
              <button aria-label="有帮助" className={entry.feedback?.rating === "up" ? "selected" : ""}
                onClick={() => setFeedback({ entry, rating: "up" })}><ThumbsUp /></button>
              <button aria-label="需要改进" className={entry.feedback?.rating === "down" ? "selected" : ""}
                onClick={() => setFeedback({ entry, rating: "down" })}><ThumbsDown /></button>
            </div>}
            {working && !entry.reply && <div className="waiting">{job.status}</div>}
            {working && job.transfer && <HandoffPanel key={job.transfer.id} task={job.transfer} project={desk.book.id} />}
            {working && job.preview && !entry.reviews.length && <div className="preview">{job.preview}</div>}
            {entry.reviews.map(r => <Suggestion key={r.id} r={r} desk={desk} />)}
            {!working&&!entry.stopped&&!entry.error&&entry.reply&&<button className="decision-link" onClick={()=>{
              const text=entry.reply.length<=6000?entry.reply:""
              setDecision({...newMemory(text,"作者决定",entry.prompt.slice(0,48)),reason:"对话「"+desk.session.name+"」 · "+(entry.model||provider)})
            }}><BookOpen/>存为作者决定</button>}
            {(entry.error || entry.stopped) && !working && <button className="text-btn" disabled={!enabled} onClick={() => {
              setDraft(entry.prompt); desk.policy = entry.policy; desk.refresh(); input.current?.focus()
            }}><RefreshCw />重新编辑请求</button>}
          </article>
        })}
      </div>}
    </div>
    <div className="compose-area">
      {!desk.gate.open && <button className="locked-link" onClick={reading}>{desk.gate.reason}<ChevronRight /></button>}
      {!desk.custom && !connected && <div className="offline-connect"><button className="reconnect" onClick={connect}><RefreshCw />连接本机 Codex</button>
        <button className="reconnect" onClick={config}>其他 AI 服务</button></div>}
      {popup === "tools" && <div className="floating-tools">{quick}<button className="quiet" onClick={close}>收起快捷操作</button></div>}
      {desk.custom && "route" in desk.custom && <div className="custom-warning">{desk.handoff ? "只生成独立交接包 · 手动交给桌面应用" : "发送至 Google · " + desk.custom.model}</div>}
      {desk.custom && "base" in desk.custom && <div className="custom-warning" title={desk.custom.base}>发送至 {new URL(desk.custom.base).host} · 可能单独计费</div>}
      {desk.policy === "direct" && <div className="custom-warning">无冲突的建议将直接写入，可撤销。</div>}
      {selected && !desk.selectionShared && <div className="selection-popover" role="dialog" aria-label="选择选区发送方式">
        <div><strong>已选中 {hanCount(selected) || selected.length} 字</strong><small>选区默认只留在编辑器</small></div>
        <button className="primary" onClick={() => desk.shareSelection(true)}>发送给当前 {provider}</button>
        <button className="quiet" onClick={() => { close(); config() }}>更换 AI 服务</button>
        <button className="text-btn" onClick={() => desk.clearSelection()}>仅保留本地选中</button>
      </div>}
      <div className="composer">
        {selected && <div className="selection" title={selected.slice(0, 350)}>
          <Quote /><span>{desk.selectionShared ? "将发送选区" : "本地选中" } · {hanCount(selected) || selected.length} 字</span><em>{selected.slice(0, 80)}</em>
          <Icon label="清除选区" onClick={() => desk.clearSelection()}><X /></Icon>
        </div>}
        {!!desk.refs.length && <div className="refs">{desk.refs.map(f => <button title={f} key={f} onClick={() => {
          desk.refs = desk.refs.filter(v => v !== f); desk.refresh()
        }}>{title(f)}{desk.session.excerpts?.[f] ? " · 节选" : ""}<X /></button>)}</div>}
        <textarea ref={input} disabled={changing || !desk.ready} value={draft} rows={2} maxLength={8000} aria-label="给 AI 的请求" placeholder={changing ? "正在切换文件…" : selected ? "想怎么改这段文字？" : "说说你的想法，或选中一段正文…"}
          onChange={e => setDraft(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
              e.preventDefault(); send()
            }
          }} />
        <div className="compose-tools">
          <Icon label="引用资料" onClick={() => setPopup("refs")}><Paperclip /></Icon>
          <Icon label="快捷操作" onClick={() => setPopup(popup === "tools" ? null : "tools")}><WandSparkles /></Icon>
          <label className="policy" title="选择协作方式">
            <span>{modes[desk.policy]}</span><ChevronDown />
            <select aria-label="协作方式" value={desk.policy} disabled={desk.readOnly || !!job} onChange={e => { desk.policy = e.target.value as Policy; desk.refresh() }}>
              {Object.entries(modes).filter(([id]) => id !== "direct" || !desk.handoff).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
          {job ? <Icon label="停止生成" className="send running" onClick={() => desk.stop()}><Square fill="currentColor" /></Icon> :
            <Icon label="发送" className="send" onClick={send} disabled={!enabled || !draft.trim()}><ArrowUp /></Icon>}
        </div>
      </div>
      <div className="privacy" onClick={config}><Sparkles />{desk.handoff ? "仅等待本轮回复 · 手动审阅" : desk.route === "antigravity" ? "Google 个人计划 · 本机 agy" : desk.custom ? "自定义 API · 仅本次页面" : "本地保存 · 发送时联网推理"}<ChevronRight /></div>
    </div>
    {popup==="context"&&<ContextSheet desk={desk} close={close} settings={()=>{close();settings()}}/>}
    {decision&&<MemoryEditor project={desk.book.id} item={decision} close={()=>setDecision(undefined)}
      done={item=>{setDecision(undefined);desk.alert(item.status==="确认"?"已存入作品记忆。":"已列为候选，暂不作为设定。")}}/>}
    {feedback&&<FeedbackDialog desk={desk} entry={feedback.entry} rating={feedback.rating}
      close={()=>setFeedback(undefined)} done={()=>{setFeedback(undefined);desk.alert("反馈已保存在本机。")}}/>}
    {popup === "refs" && <References desk={desk} close={close} />}
    {(popup === "create" || popup === "list") && <Conversations desk={desk} create={popup === "create"} close={close} jump={jump} background={background} />}
  </aside>
}

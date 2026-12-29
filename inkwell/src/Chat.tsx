import { ContextLink, ContextSheet } from "./ContextSheet.tsx"
import { MemoryEditor, newMemory } from "./MemoryEditor.tsx"
import { FeedbackDialog } from "./FeedbackDialog.tsx"
import { HandoffPanel } from "./Google.tsx"
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react"
import { diffChars } from "diff"
import {
  ArrowUp, ChevronDown, ChevronRight, Check, Copy, X, PencilLine, Lightbulb, ArrowRight,
  Paperclip, Quote, BookOpen, MessagesSquare, MessageSquarePlus, Square, Sparkles,
  FilePenLine, List, Search, Clapperboard, ScanText, RefreshCw, AlertTriangle, Feather, WandSparkles,
  ThumbsUp, ThumbsDown, RotateCcw, ScrollText
} from "lucide-react"
import { Conversations } from "./Conversations.tsx"
import { ChoiceCountMenu, IdeaList, OtherVersions, VariantPicker } from "./WritingChoices.tsx"
import { variantId, variantIndex } from "../shared/edits.ts"
import { AssistantMark, Buttons, Icon, Modal } from "./ui.tsx"
import { hanCount, title, type Policy, type Review, type DocumentData, type ChatEntry, type ContextSummary } from "../shared/types.ts"
import type { Desk } from "./desk.ts"
import { api, errorText } from "./api.ts"
import type { Creativity, Preferences } from "../shared/workbench.ts"
import type { PluginSuggestionFeedbackConfig } from "../shared/plugins.ts"
import { emitPluginEvent } from "./plugins.ts"

const creativityOptions: { id: Creativity; label: string }[] = [
  { id: "preserve", label: "保守" },
  { id: "balanced", label: "平衡" },
  { id: "explore", label: "放开" }
]
const selectionWordPattern = /选中|选区|这段|该段|此段|这句|此句|段落/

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

function InlineDiff({ before, after }: { before: string; after: string }) {
  const parts = useMemo(() => diffChars(before, after, { timeout: 30, maxEditLength: 2000 }), [before, after])
  if (!parts) {
    return <div className="diff-inline excerpt">
      {before && <del>{before}</del>}
      <ins>{after || "（删除这段文字）"}</ins>
    </div>
  }
  return <div className="diff-inline excerpt">
    {parts.map((part, i) => part.removed
      ? <del key={i}>{part.value}</del>
      : part.added
        ? <ins key={i}>{part.value}</ins>
        : <span key={i}>{part.value}</span>)}
    {!after && <em>（删除这段文字）</em>}
  </div>
}

function SuggestionFeedback({ suggestionId, desk, suggestionFeedback, hidden }: {
  suggestionId: string
  desk: Desk
  suggestionFeedback: PluginSuggestionFeedbackConfig
  hidden: boolean
}) {
  const [fbOpen, setFbOpen] = useState(false)
  const [fbTags, setFbTags] = useState<string[]>([])
  const [fbNote, setFbNote] = useState("")
  const [fbSaving, setFbSaving] = useState(false)
  const [fbSaved, setFbSaved] = useState(false)
  const [fbError, setFbError] = useState("")
  async function saveSuggestionFeedback() {
    if (!suggestionFeedback?.enabled || fbSaving) return
    setFbSaving(true)
    setFbError("")
    try {
      const delivered = await emitPluginEvent(desk.book.id, {
        type: "suggestion.feedback",
        at: Date.now(),
        projectId: desk.book.id,
        path: desk.path,
        suggestionId,
        tags: fbTags,
        note: fbNote.trim()
      })
      if (delivered > 0) {
        setFbSaved(true)
        setFbOpen(false)
      } else {
        setFbSaved(false)
        setFbError("未能发送给插件，请确认插件已启用并同时授权读取建议和订阅事件。")
      }
    } finally {
      setFbSaving(false)
    }
  }
  return <div className="review-feedback-wrap" hidden={hidden}>
    <button
      type="button"
      className={"review-feedback-toggle" + (fbSaved ? " has-feedback" : "")}
      aria-expanded={fbOpen}
      onClick={() => { setFbError(""); setFbOpen(open => !open) }}
    >
      <MessageSquarePlus />{suggestionFeedback.buttonLabel || "建议反馈"}{fbSaved ? " · 已记" : ""}
    </button>
    {fbOpen && <div className="review-feedback-popover" role="region" aria-label={suggestionFeedback.buttonLabel || "建议反馈"}>
      {!!suggestionFeedback.tags?.length && <div className="review-feedback-tags">
        {suggestionFeedback.tags.map(tag => <button
          key={tag}
          type="button"
          className={fbTags.includes(tag) ? "selected" : ""}
          aria-pressed={fbTags.includes(tag)}
          onClick={() => {
            setFbError("")
            setFbTags(prev => prev.includes(tag) ? prev.filter(item => item !== tag) : [...prev, tag])
          }}
        >{tag}</button>)}
      </div>}
      {suggestionFeedback.allowNote !== false && <textarea
        className="review-feedback-note"
        value={fbNote}
        maxLength={400}
        rows={2}
        placeholder="可选简短说明…"
        onChange={e => { setFbError(""); setFbNote(e.target.value) }}
      />}
      {fbError && <p className="plugin-error-note" role="alert">{fbError}</p>}
      <div className="review-feedback-actions">
        {fbSaved && <span className="review-feedback-saved">已记录</span>}
        <button type="button" className="quiet" onClick={() => setFbOpen(false)}>收起</button>
        <button
          type="button"
          className="primary"
          disabled={fbSaving || (!fbTags.length && !fbNote.trim())}
          onClick={() => void saveSuggestionFeedback()}
        >{fbSaving ? "保存中…" : "保存"}</button>
      </div>
    </div>}
  </div>
}

function Suggestion({ r, desk, suggestionFeedback }: {
  r: Review
  desk: Desk
  suggestionFeedback?: PluginSuggestionFeedbackConfig
}) {
  const [expanded, setExpanded] = useState(false)
  const editable = r.state === "pending"
  const conflict = r.state === "conflict"
  const invalid = r.state === "invalid"
  const finished = !editable && !conflict && !invalid
  const current = desk.file.text.slice(r.paragraphFrom, r.paragraphTo)
  const label = { pending: "修改建议", conflict: "同段冲突", invalid: "未能定位", accepted: "已采纳", rejected: "已拒绝", undone: "已撤销", dismissed: "已收起" }[r.state]
  const line = desk.view.state.doc.lineAt(Math.min(r.from, desk.view.state.doc.length)).number
  const icon = r.state === "accepted" ? <Check />
    : r.state === "rejected" || r.state === "dismissed" ? <X />
    : r.state === "undone" ? <RotateCcw />
    : (invalid || conflict) ? <AlertTriangle />
    : <PencilLine />
  return <section className={"review " + r.state} data-review={r.state}>
    <div className="row">
      <button className="review-title" onClick={() => finished ? setExpanded(!expanded) : desk.reveal(r.id)}>
        {icon}{label}{finished && r.variants?.length ? " · " + r.variants.length + " 版" : ""}
        {!invalid && <small>第 {line} 行</small>}
      </button>
      <Icon label="复制建议稿" onClick={() => navigator.clipboard.writeText(r.replacement).then(() => desk.alert("建议已复制。")).catch(e => desk.alert(errorText(e)))}><Copy /></Icon>
    </div>
    {(!finished || expanded) && <>
      {r.note && <p className="hint">{r.note}</p>}
      {finished && (r.title || r.reason) && <p className="variant-reason">{[r.title, r.reason].filter(Boolean).join(" · ")}</p>}
      {!finished && <VariantPicker desk={desk} review={r} />}
      {conflict ? <>
        <p className="hint">你也修改了这一段。正文保留你的版本，下方展示三方差异，建议可复制后手动合并。</p>
        <small>我的版本（相对请求时原文）</small>
        <InlineDiff before={r.original} after={current} />
        <small>AI 版本（相对请求时原文）</small>
        <InlineDiff before={r.original} after={r.replacement} />
      </> : invalid ? <>
        <small>请求时的原文</small>
        {r.original && <div className="minus excerpt">{r.original}</div>}
        <small>AI 建议</small>
        <div className="plus excerpt">{r.replacement || "（删除这段文字）"}</div>
      </> : <InlineDiff before={r.original} after={r.replacement} />}
      {finished && <OtherVersions review={r} />}
      {!finished && <div className="review-actions">
        {editable && <button className="primary" title="只采用当前选中的写法" disabled={desk.applying || desk.file.conflict || desk.readOnly} onClick={() => void desk.accept(r.id)}><Check />接受</button>}
        <button className="quiet" title="保留原文，收起这一处的所有写法" disabled={desk.applying}
          onClick={() => editable ? desk.reject(r.id) : desk.dismiss(r.id)}>
          <X />{conflict ? "保留我的版本" : invalid ? "收起" : "拒绝"}
        </button>
      </div>}
    </>}
    {suggestionFeedback?.enabled && (r.variants ?? [r]).map((_, index) =>
      <SuggestionFeedback key={index} hidden={index !== variantIndex(r)}
        suggestionId={variantId(r, index)} desk={desk} suggestionFeedback={suggestionFeedback} />)}
  </section>
}

function References({ desk, close }: { desk: Desk; close: () => void }) {
  const [query, setQuery] = useState("")
  const [chosen, setChosen] = useState(desk.refs)
  const [excerpts, setExcerpts] = useState(desk.session.excerpts ?? {})
  const [file, setFile] = useState<DocumentData>()
  const [slice, setSlice] = useState({ from: 0, to: 0 })
  const [error, setError] = useState("")
  const excerptRef = useRef<HTMLTextAreaElement>(null)
  const normalizedQuery = query.trim().toLowerCase()
  const options = desk.book.files.filter(f => f !== desk.path && !desk.gate.docs.some(d => d.path === f) &&
    (!desk.gate.allowed || desk.gate.allowed.includes(f)) && (!normalizedQuery || f.toLowerCase().includes(normalizedQuery)))
  const imported = options.filter(p => p.startsWith("参考资料/"))
  const rest = options.filter(p => !p.startsWith("参考资料/"))
  const choose = (path: string, include: boolean) => {
    setChosen(include ? Array.from(new Set([...chosen, path])) : chosen.filter(f => f !== path))
    if (!include) setExcerpts(Object.fromEntries(Object.entries(excerpts).filter(([key]) => key !== path)))
  }
  useEffect(() => {
    if (file && excerptRef.current && slice.to > slice.from) {
      excerptRef.current.focus()
      excerptRef.current.setSelectionRange(slice.from, slice.to)
    }
  }, [file])
  return <Modal title={file ? "节选 · " + title(file.path) : "引用资料"} close={close} wide={!!file}>
    {file ? <>
      <p className="hint">用鼠标选取要附带的原文。只发送选中的内容，文档版本变化后须重新选择。</p>
      <textarea ref={excerptRef} aria-label="选择节选文字" readOnly className="extract-text" value={file.text}
        onSelect={e => setSlice({ from: e.currentTarget.selectionStart, to: e.currentTarget.selectionEnd })} />
      <div className="buttons">
        <small>选中 {slice.to - slice.from} 字符</small>
        {excerpts[file.path] && <button className="quiet" onClick={() => {
          setExcerpts(Object.fromEntries(Object.entries(excerpts).filter(([key]) => key !== file.path)))
          setChosen(Array.from(new Set([...chosen, file.path])))
          setFile(undefined)
        }}>改回全文</button>}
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
            void api<DocumentData>("read", { project: desk.book.id, path }).then(doc => {
              const saved = excerpts[path]
              setSlice(saved && saved.hash === doc.hash ? { from: saved.from, to: saved.to } : { from: 0, to: 0 })
              setFile(doc)
            }).catch(e => setError(errorText(e)))
          }}>{excerpts[path] ? "已选 " + (excerpts[path].to - excerpts[path].from) + " 字符" : "节选"}</button>
        </div>)}
        {!options.length && <p className="hint">没有其他可引用的文稿。</p>}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      <Buttons close={close}><button className="primary" onClick={() => {
        desk.session.excerpts = excerpts; desk.refs = chosen; desk.refresh(); close()
      }}>确定引用{chosen.length ? " " + chosen.length + " 份" : ""}</button></Buttons>
    </>}
  </Modal>
}

const ScenePanel = lazy(() => import("./ScenePanel.tsx").then(module => ({ default: module.ScenePanel })))

export function Chat({ desk, config, connected, connect, reading, jump, background, changing, settings, rules, mark, active, onCreativity, suggestionFeedback }: {
  active: boolean
  changing: boolean; settings:()=>void; rules:()=>void; onCreativity?: (value: Creativity) => Promise<void>
  reading: () => void; jump: (path: string, id: string) => void; background: Desk[]
  desk: Desk; config: () => void; connected: boolean; connect: () => void; mark: () => void
  suggestionFeedback?: PluginSuggestionFeedbackConfig
}) {
  const draft = desk.session.draft
  const setDraft = (value: string) => desk.setDraft(value)
  const [popup, setPopup] = useState<"tools" | "refs" | "create" | "list" | "context" | null>(null)
  const [summaryEntry, setSummaryEntry] = useState<ContextSummary>()
  const [decision,setDecision]=useState<ReturnType<typeof newMemory>>()
  const [feedback,setFeedback]=useState<{entry:ChatEntry;rating:"up"|"down"}>()
  const [selectionDismissed, setSelectionDismissed] = useState("")
  const [savingCreativity, setSavingCreativity] = useState(false)
  const [sendHint, setSendHint] = useState("")
  const composingRef = useRef(false)
  const lastCompositionEndRef = useRef(0)
  const input = useRef<HTMLTextAreaElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const tools = desk.gate.stage === "独立研读" ? researchTools : desk.mode === "novel" ? novelTools : scriptTools
  const close = () => { setPopup(null); setSummaryEntry(undefined) }
  const job = desk.job
  const selectionRange = desk.view.state.selection.main
  const selectionKey = selectionRange.to > selectionRange.from ? `${selectionRange.from}:${selectionRange.to}` : ""
  const selected = desk.selected
  const draftMentionsSelection = !!selected && !desk.selectionShared && selectionWordPattern.test(draft)
  const last = desk.log.at(-1)
  const geminiModel = desk.custom && "route" in desk.custom ? desk.custom.model || "Gemini" : "Gemini"
  const provider = desk.route === "antigravity" ? geminiModel : desk.custom ? desk.custom.model : "Codex"
  const enabled = !changing && !job && !desk.applying && desk.ready && desk.gate.open && (!!desk.custom || connected)
    && desk.cowrite.job?.session !== desk.conversation
  const showSelectionPopover = active && !popup && !!selected && !desk.selectionShared && !desk.quietSelection && selectionDismissed !== selectionKey
  const disabledReason = changing ? "正在切换文件，请稍候。"
    : !desk.ready ? "正在读取对话记录，请稍候。"
    : job ? "正在生成回复，请等待完成或先停止。"
    : desk.applying ? "正在应用修改，请稍候。"
    : !desk.gate.open ? (desk.gate.reason || "请先完成写作前核对。")
    : (!desk.custom && !connected) ? "请先连接 AI 服务。"
    : ""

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
  useEffect(() => {
    if (!active || (!showSelectionPopover && popup !== "tools")) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return
      if (popup === "tools") { e.preventDefault(); setPopup(null) }
      else if (showSelectionPopover) { e.preventDefault(); setSelectionDismissed(selectionKey) }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [active, showSelectionPopover, popup, selectionKey])
  useEffect(() => {
    if (sendHint && (!disabledReason || !draft.trim())) setSendHint("")
  }, [disabledReason, draft, sendHint])

  async function saveCreativity(next: Creativity) {
    if (savingCreativity || next === desk.gate.creativity || !desk.ready) return
    setSavingCreativity(true)
    const previous = desk.gate.creativity
    desk.updateGate({ ...desk.gate, creativity: next })
    try {
      if (onCreativity) {
        await onCreativity(next)
      } else {
        const current = await api<{ value: Preferences; signature: string }>("settings", { project: desk.book.id })
        await api("configure", {
          project: desk.book.id,
          signature: current.signature,
          value: { ...current.value, creativity: next }
        })
      }
      await desk.checkGate()
    } catch (e) {
      desk.updateGate({ ...desk.gate, creativity: previous })
      desk.alert("切换创作自由度失败：" + errorText(e))
    } finally {
      setSavingCreativity(false)
    }
  }
  function send() {
    if (!draft.trim()) {
      setSendHint("请先输入你的请求。")
      return
    }
    if (!enabled) {
      setSendHint(disabledReason || "当前暂不可发送。")
      return
    }
    if (desk.previewStale) {
      setSummaryEntry(undefined)
      setPopup("context")
      return
    }
    setSendHint("")
    follow.current = true
    void desk.submit(draft.trim())
    setDraft("")
  }
  function choose(tool: typeof novelTools[number]) {
    if (desk.selected && !desk.quietSelection) desk.shareSelection(true)
    setDraft(tool.prompt)
    if (tool.advice || desk.readOnly) desk.policy = "advice"
    else if (desk.policy === "advice") desk.policy = "suggest"
    desk.refresh()
    close()
    input.current?.focus()
  }
  function addToDraft(text: string) {
    const next = draft ? draft + "\n" + text : text
    if (next.length > 8000) {
      desk.alert("加入后会超过输入框的 8000 字符限制。已保留原草稿。")
      return false
    }
    setDraft(next)
    input.current?.focus()
    return true
  }
  function cowrite() {
    close()
    desk.cowrite.show()
  }
  if (desk.cowrite.open && desk.cowrite.available) return <aside className="chat" aria-label="协作对话">
    <div className="chat-head bar">
      <button className="provider" onClick={config} aria-label="选择 AI 服务">
        <AssistantMark /><strong>{provider}</strong><ChevronDown />
      </button>
      <small className="push">{desk.session.name}</small>
    </div>
    <Suspense fallback={<p className="hint" role="status">正在打开共写记录…</p>}>
      <ScenePanel desk={desk} enabled={enabled} provider={provider} config={config} reading={reading}
        back={() => { desk.cowrite.open = false; desk.cowrite.clearPreview() }} />
    </Suspense>
  </aside>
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
        <i />{desk.handoff ? "交接" : desk.route === "antigravity" ? "个人计划" : desk.custom ? "自定义" : connected ? "订阅" : "未连接"}
      </span>
      <Icon className="push" label="新对话" disabled={!desk.ready} onClick={() => setPopup("create")}><MessageSquarePlus /></Icon>
    </div>
    <div className="ai-rail" aria-label="当前创作风格">
      <div className="creativity-pills" role="group" aria-label="创作自由度">
        {creativityOptions.map(opt => <button
          key={opt.id}
          type="button"
          className={desk.gate.creativity === opt.id ? "selected" : ""}
          aria-pressed={desk.gate.creativity === opt.id}
          disabled={savingCreativity || !desk.ready}
          onClick={() => void saveCreativity(opt.id)}
        >{opt.label}</button>)}
      </div>
      <button type="button" className="text-btn push" onClick={rules} title="调整自动提示词和写作前必读">规则</button>
    </div>
    <div className="thread-row">
      <button aria-label="切换对话" onClick={() => setPopup("list")} title={desk.session.role || desk.session.name}>
        <MessagesSquare /><span>{desk.session.name}</span><ChevronDown />
        {desk.running > (job ? 1 : 0) ? <small>另有 {desk.running - (job ? 1 : 0)} 条生成中</small> :
          desk.sessions.some(s => s.unread) ? <i className="unread" /> : null}
      </button>
      {desk.cowrite.available && <button type="button" className="cowrite-link push" onClick={cowrite}
        title="整场试读、局部盲选和场景记录" disabled={!!job}>
        <Feather />{desk.cowrite.working ? "共写中" : desk.cowrite.rounds.current ? "继续共写" : desk.cowrite.sheet ? "继续试读" : "共写一场"}
      </button>}
      <button className={desk.cowrite.available ? "" : "push"} onClick={reading} title="查看自动提示词和本轮必读资料"><BookOpen />{desk.gate.docs.length ? desk.gate.docs.length + " 份资料" : "规则"}</button>
    </div>
    <ContextLink desk={desk} open={() => { setSummaryEntry(undefined); setPopup("context") }}/>
    <div className="chat-body" ref={log} onScroll={e => {
      const node = e.currentTarget
      follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 55
    }}>
      {!desk.log.length ? <div className="intro">
        <div className="kicker">快捷操作</div>
        {quick}
      </div> : <div className="entries">
        {desk.log.map((entry, index) => {
          const working = entry === last && job
          const previous = index > 0 ? desk.log[index - 1] : undefined
          const roleChanged = !!previous && (previous.role || "") !== (entry.role || "")
          const pendingReviews = entry.reviews.filter(r => r.state === "pending")
          const requested = entry.choiceCount ?? 1
          const fewOptions = pendingReviews.some(r => (r.variants?.length ?? 1) < requested) ||
            (!!entry.ideas?.length && entry.ideas.length < requested)
          const hasStaleReviews = !working && (entry.stale || entry.reviews.some(r => r.state === "invalid" || r.state === "conflict"))
          const entryAuthor = entry.model || entry.provider || provider
          return <div key={entry.id}>
            {roleChanged && <div className="role-divider" role="separator"><span>分工已切换：{entry.role ? entry.role.slice(0, 40) : "默认"}</span></div>}
            <article>
              <div className="user-msg">{entry.prompt}</div>
              {!!entry.refs.length && <div className="attached">{entry.refs.map(title).join(" · ")}</div>}
              {entry.contextWarnings?.map(note=><p className="memory-warn" key={note}>{note}</p>)}
              <div className="author"><AssistantMark />{entryAuthor}{entry.stage && <small>{entry.stage}</small>}{entry.stopped && <small>已停止</small>}</div>
              {entry.reply && <div className={"reply" + (entry.error ? " error" : "")}>{entry.reply}</div>}
              {entry.stale && <p className="memory-warn">回复与当前版本或参考资料不符，仅供对照。请用最新正文重试。</p>}
              {!working && !entry.error && !entry.stopped && !!entry.ideas?.length &&
                <IdeaList ideas={entry.ideas} stale={entry.stale}
                  choose={idea => addToDraft("请沿「" + idea.title + "」这个方向继续展开。\n" + idea.detail)}
                  remember={idea => setDecision({
                    ...newMemory(idea.detail, "作者决定", idea.title.slice(0, 48)),
                    reason: "对话「" + desk.session.name + "」 · " + entryAuthor
                  })} />}
              {!working && !entry.sceneReview && entry.reply && !entry.error && !entry.stopped && <div className="feedback-actions" aria-label="回复反馈">
                <span>这条回复有帮助吗？</span>
                <button aria-label="有帮助" className={entry.feedback?.rating === "up" ? "selected" : ""}
                  onClick={() => setFeedback({ entry, rating: "up" })}><ThumbsUp /></button>
                <button aria-label="需要改进" className={entry.feedback?.rating === "down" ? "selected" : ""}
                  onClick={() => setFeedback({ entry, rating: "down" })}><ThumbsDown /></button>
                {entry.contextSummary && <button type="button" className="text-btn push" onClick={() => { setSummaryEntry(entry.contextSummary); setPopup("context") }}>
                  <ScrollText />来源
                </button>}
              </div>}
              {working && !entry.reply && <div className="waiting">{job.status}</div>}
              {working && job.transfer && <HandoffPanel key={job.transfer.id} task={job.transfer} project={desk.book.id} onCancel={() => desk.stop()} />}
              {working && job.preview && !entry.reviews.length && <div className="preview">{job.preview}</div>}
              {pendingReviews.length >= 2 && <div className="review-actions batch-actions">
                <button className="primary" disabled={desk.applying || desk.file.conflict || desk.readOnly} onClick={() => void desk.acceptAll(entry.id)}><Check />全部接受 ({pendingReviews.length})</button>
                <button className="quiet" onClick={() => desk.rejectAll(entry.id)}><X />全部拒绝</button>
              </div>}
              {entry.reviews.map(r => <Suggestion key={r.id} r={r} desk={desk} suggestionFeedback={entry.sceneReview ? undefined : suggestionFeedback} />)}
              {!working && !entry.stale && !entry.error && !entry.stopped && fewOptions &&
                <div className="more-choices">
                  <span>本次方案少于 {requested} 个</span>
                  <button type="button" className="text-btn" disabled={changing || !desk.ready}
                    title="将追问放入输入框，不会自动发送" onClick={() => {
                      if (addToDraft("原来的要求是「" + entry.prompt + "」。请换几个不同角度，给我 " + requested + " 种具体方案，只讨论，不改正文。")) {
                        desk.policy = "advice"
                        desk.refresh()
                      }
                    }}>补充思路</button>
                </div>}
              {hasStaleReviews && !entry.sceneReview && <button type="button" className="text-btn" disabled={!enabled} onClick={() => {
                follow.current = true
                void desk.submit(entry.prompt, entry.policy)
              }}><RefreshCw />基于最新正文重试</button>}
              {entry.stampError && !working && <button type="button" className="text-btn" disabled={!enabled} onClick={() => {
                follow.current = true
                void desk.refreshAndResend(entry)
              }}><RefreshCw />刷新上下文并重发</button>}
              {!working&&!entry.sceneReview&&!entry.stopped&&!entry.error&&!entry.stale&&entry.reply&&!entry.ideas?.length&&<button className="decision-link" onClick={()=>{
                const text=entry.reply.length<=6000?entry.reply:""
                setDecision({...newMemory(text,"作者决定",entry.prompt.slice(0,48)),reason:"对话「"+desk.session.name+"」 · "+entryAuthor})
              }}><BookOpen/>存为作者决定</button>}
              {(entry.error || entry.stopped) && !working && <button className="text-btn" disabled={changing || !desk.ready} onClick={() => {
                if (draft.trim() && draft.trim() !== entry.prompt.trim()) {
                  if (!window.confirm("当前输入框已有草稿，确定替换为这条请求吗？")) return
                }
                setDraft(entry.prompt); desk.policy = entry.policy; desk.refresh(); input.current?.focus()
              }}><RefreshCw />重新编辑请求</button>}
            </article>
          </div>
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
      {desk.policy === "direct" && <div className="custom-warning">每处只自动写入第 1 版，可撤销。想先挑选请用建议模式。</div>}
      {showSelectionPopover && <div className="selection-popover" role="dialog" aria-label="选择选区发送方式">
        <div><strong>已选中 {hanCount(selected) || selected.length} 字</strong><small>选区默认只留在编辑器</small></div>
        <button className="primary" onClick={() => desk.shareSelection(true)}>附带给 {provider}</button>
        <button className="quiet" onClick={() => { close(); config() }}>更换 AI 服务</button>
        <button className="quiet" onClick={() => { setSelectionDismissed(selectionKey); mark() }}>添加批注</button>
        <button className="text-btn" onClick={() => setSelectionDismissed(selectionKey)}>仅保留本地选中</button>
      </div>}
      <div className="composer">
        {selected && <div className={"selection" + (draftMentionsSelection ? " hint-share" : "")} title={selected.slice(0, 350)}>
          <button type="button" className="selection-toggle" aria-pressed={desk.selectionShared}
            onClick={() => desk.shareSelection(!desk.selectionShared)}>
            <Quote /><span>{desk.selectionShared ? "附带选区" : "本地选中"} · {hanCount(selected) || selected.length} 字</span>
          </button>
          <em>{draftMentionsSelection ? "草稿提到选区，点击左侧可附带" : selected.slice(0, 80)}</em>
          <Icon label="清除选区" onClick={() => desk.clearSelection()}><X /></Icon>
        </div>}
        {!!desk.refs.length && <div className="refs">{desk.refs.map(f => <button title={f} key={f} onClick={() => {
          desk.refs = desk.refs.filter(v => v !== f); desk.refresh()
        }}>{title(f)}{desk.session.excerpts?.[f] ? " · 节选" : ""}<X /></button>)}</div>}
        <textarea ref={input} disabled={changing || !desk.ready} value={draft} rows={2} maxLength={8000} aria-label="给 AI 的请求" placeholder={changing ? "正在切换文件…" : selected ? "想怎么改这段文字？" : "说说你的想法，或选中一段正文…"}
          onChange={e => setDraft(e.target.value)}
          onCompositionStart={() => { composingRef.current = true }}
          onCompositionEnd={() => { composingRef.current = false; lastCompositionEndRef.current = performance.now() }}
          onKeyDown={e => {
            if (e.key !== "Enter" || e.shiftKey) return
            if (e.nativeEvent.isComposing || e.keyCode === 229 || composingRef.current || performance.now() - lastCompositionEndRef.current < 80) return
            if (enabled && draft.trim()) {
              e.preventDefault()
              send()
            } else {
              setSendHint(disabledReason || "请先输入你的请求。")
            }
          }} />
        {sendHint && <p className="hint" role="status">{sendHint}</p>}
        <div className="compose-tools">
          <Icon label="引用资料" onClick={() => setPopup("refs")}><Paperclip /></Icon>
          <Icon label="快捷操作" onClick={() => setPopup(popup === "tools" ? null : "tools")}><WandSparkles /></Icon>
          <label className="policy" title="选择协作方式">
            <span>{modes[desk.policy]}</span><ChevronDown />
            <select aria-label="协作方式" value={desk.policy} disabled={desk.readOnly || !!job} onChange={e => { desk.policy = e.target.value as Policy; desk.refresh() }}>
              {Object.entries(modes).filter(([id]) => id !== "direct" || !desk.handoff).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
          <ChoiceCountMenu desk={desk} />
          {job ? <Icon label="停止生成" className="send running" onClick={() => desk.stop()}><Square fill="currentColor" /></Icon> :
            <Icon label="发送" className="send" onClick={send} disabled={!enabled || !draft.trim()}><ArrowUp /></Icon>}
        </div>
      </div>
      <button type="button" className="privacy" onClick={config}><Sparkles />{desk.handoff ? "仅等待本轮回复 · 手动审阅" : desk.route === "antigravity" ? "Google 个人计划 · " + geminiModel : desk.custom ? "自定义 API · 仅本次页面" : "本地保存 · 发送时联网推理"}<ChevronRight /></button>
    </div>
    {popup==="context"&&<ContextSheet desk={desk} summary={summaryEntry} close={close} settings={()=>{close();settings()}}/>}
    {decision&&<MemoryEditor project={desk.book.id} item={decision} close={()=>setDecision(undefined)}
      done={item=>{setDecision(undefined);desk.alert(item.status==="确认"?"已存入作品记忆。":"已列为候选，暂不作为设定。")}}/>}
    {feedback&&<FeedbackDialog desk={desk} entry={feedback.entry} rating={feedback.rating}
      close={()=>setFeedback(undefined)} done={()=>{setFeedback(undefined);desk.alert("反馈已保存在本机。")}}/>}
    {popup === "refs" && <References desk={desk} close={close} />}
    {(popup === "create" || popup === "list") && <Conversations desk={desk} create={popup === "create"} close={close} jump={jump} background={background} />}
  </aside>
}

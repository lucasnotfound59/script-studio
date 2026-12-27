import { useEffect, useMemo, useRef, useState } from "react"
import { Check, FileSearch, Pencil, Pin, PinOff, Plus, RefreshCw, Search, Settings2, Trash2, Undo2 } from "lucide-react"
import { memoryKinds, retrievalTasks, type MemoryItem, type MemorySearch, type Viewpoint } from "../shared/memory.ts"
import { title as docTitle, type Project } from "../shared/types.ts"
import { characterPath } from "../shared/workbench.ts"
import type { Desk } from "./desk.ts"
import { Modal } from "./ui.tsx"
import { errorText } from "./api.ts"
import { knowledge, memoryLabel, useKnowledge } from "./knowledge.ts"
import { MemoryEditor, newMemory } from "./MemoryEditor.tsx"
import { methods } from "./KnowledgeSettings.tsx"
import { views } from "./ContextSheet.tsx"
import { AnalysisPanel } from "./AnalysisPanel.tsx"

const kinds = ["全部记忆", ...memoryKinds.slice(0, 11), "近期修改", "参考资料", "待核对", "候选记忆"]
const labels: Record<string, string> = { agent: "AI 助手", author: "作者", workflow: "工作台", external: "外部文件" }
type Results = { items: MemoryItem[]; total?: number; warning?: string; elapsed?: number; counts?: Record<string, number> }
type Props = { desk?: Desk; book: Project; connected: boolean; settings: () => void; close: () => void; open: (m: MemoryItem) => void }

function details(item: MemoryItem) {
  if (!item.details || item.kind !== "近期修改") return null
  let info
  try { info = JSON.parse(item.details) } catch { return null }
  return <details>
    <summary>查看修改前后</summary>
    <small>{info.label}　{info.provider} {info.model} · 第 {info.revisionBefore} 版 → 第 {info.revisionAfter ?? item.version} 版</small>
    {!!info.request && <p className="hint">作者要求　{info.request}</p>}
    {!!info.before && <pre className="memory-reading minus">{info.before}</pre>}
    {!!info.after && <pre className="memory-reading plus">{info.after}</pre>}
    {!!info.channel && <small className="memory-hash">对话标识 {info.channel}</small>}
  </details>
}

function countActiveFilters(filter: MemorySearch, isCandidateView: boolean): number {
  let n = 0
  if (filter.character) n++
  if (filter.location) n++
  if (filter.timeline) n++
  if (filter.fromChapter) n++
  if (filter.toChapter) n++
  if (filter.scene) n++
  if (filter.afterTime) n++
  if (filter.beforeTime) n++
  if (filter.version) n++
  if (filter.path) n++
  if (filter.origin) n++
  if (!isCandidateView && filter.status) n++
  if (filter.kind) n++
  return n
}

export function MemoryPanel({ desk, book, connected, settings, close, open }: Props) {
  const [tab, setTab] = useState("记忆目录")
  const [kind, setKind] = useState("全部记忆")
  const [filter, setFilter] = useState<MemorySearch>({ q: "", page: 0 })
  const [result, setResult] = useState<Results>()
  const [working, setWorking] = useState(false)
  const [error, setError] = useState("")
  const [editing, setEditing] = useState<MemoryItem>()
  const [remove, setRemove] = useState("")
  const [tick, refresh] = useState(0)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [undoItem, setUndoItem] = useState<MemoryItem>()
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set())
  const [bulkBusy, setBulkBusy] = useState(false)
  const { stats, error: issue } = useKnowledge(book.id, desk)
  const seq = useRef(0)
  const bodyRef = useRef<HTMLDivElement>(null)
  const search = tab === "检索原文", analysis = tab === "深度分析"
  const isCandidate = !search && kind === "候选记忆"
  const isReviewQueue = !search && (kind === "候选记忆" || kind === "待核对")

  const characters = useMemo(
    () => Array.from(new Set(book.files.filter(characterPath).map(docTitle))).filter(Boolean),
    [book.files]
  )

  const activeFilters = countActiveFilters(filter, isCandidate)
  const update = (delta: Partial<MemorySearch>) => {
    setFilter(prev => ({ ...prev, page: 0, ...delta }))
    if (delta.page !== undefined) bodyRef.current?.scrollTo({ top: 0, behavior: "smooth" })
  }
  const goPage = (nextPage: number) => {
    setFilter(prev => ({ ...prev, page: nextPage }))
    setSelectedIds(new Set())
    bodyRef.current?.scrollTo({ top: 0, behavior: "smooth" })
  }
  const reload = () => refresh(v => v + 1)

  function choose(value: string) {
    setTab("记忆目录")
    setFilter({ q: "", page: 0 })
    setKind(value)
    setRemove("")
    setError("")
    setSelectedIds(new Set())
    setUndoItem(undefined)
    bodyRef.current?.scrollTo({ top: 0 })
  }

  const load = async () => {
    const id = ++seq.current
    setWorking(true); setError("")
    try {
      const found = await knowledge<Results>(book.id, search ? "search" : "list", {
        path: desk?.path,
        filter: search
          ? filter
          : { ...filter, kind: ["全部记忆", "候选记忆"].includes(kind) ? "" : kind, status: kind === "候选记忆" ? "候选" : filter.status }
      })
      if (id === seq.current) setResult(found)
    } catch (e) { if (id === seq.current) setError(errorText(e)) }
    finally { if (id === seq.current) setWorking(false) }
  }

  useEffect(() => {
    if (analysis) return
    if (search && !filter.q) { setResult(undefined); setWorking(false); return }
    const timeout = window.setTimeout(() => void load(), search ? 400 : 140)
    return () => { seq.current++; window.clearTimeout(timeout) }
  }, [tick, tab, kind, filter, book.id, search ? 0 : stats?.updated])

  const act = async (action: string, item: MemoryItem) => {
    setError("")
    try {
      await knowledge(book.id, action, { id: item.id, item })
      setRemove("")
      setSelectedIds(prev => {
        if (!prev.has(item.id)) return prev
        const next = new Set(prev)
        next.delete(item.id)
        return next
      })
      reload()
    } catch (e) { setError(errorText(e)) }
  }

  const ignoreOne = async (item: MemoryItem) => {
    setError("")
    try {
      await knowledge(book.id, "delete", { id: item.id })
      setUndoItem(item)
      setSelectedIds(prev => {
        const next = new Set(prev)
        next.delete(item.id)
        return next
      })
      reload()
    } catch (e) { setError(errorText(e)) }
  }

  const undoIgnore = async () => {
    if (!undoItem) return
    const target = undoItem
    setUndoItem(undefined)
    setError("")
    try {
      await knowledge(book.id, "put", { item: target })
      reload()
    } catch (e) {
      setError("撤销失败：" + errorText(e))
    }
  }

  const visibleItems = result?.items ?? []
  const selectableItems = isReviewQueue
    ? visibleItems.filter(i => i.status !== "未保存")
    : []
  const allSelected = selectableItems.length > 0 && selectableItems.every(i => selectedIds.has(i.id))

  const toggleSelect = (id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  const toggleSelectAll = () => {
    if (allSelected) setSelectedIds(new Set())
    else setSelectedIds(new Set(selectableItems.map(i => i.id)))
  }

  const bulkAction = async (mode: "confirm" | "ignore") => {
    const targets = selectableItems.filter(i => selectedIds.has(i.id))
    if (!targets.length) return
    setBulkBusy(true); setError("")
    const failures: string[] = []
    try {
      for (const item of targets) {
        try {
          if (mode === "ignore" || item.id.startsWith("impact-")) {
            await knowledge(book.id, "delete", { id: item.id })
          } else {
            await knowledge(book.id, "put", { id: item.id, item: { ...item, status: "确认" } })
          }
        } catch (e) {
          failures.push(item.title + "：" + errorText(e))
        }
      }
      setSelectedIds(new Set())
      if (failures.length) setError("部分条目处理失败：" + failures.slice(0, 3).join("；"))
      reload()
    } finally {
      setBulkBusy(false)
    }
  }

  const toggleExpand = (id: string) => {
    setExpandedIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const number = (label: string, name: "fromChapter" | "toChapter" | "scene") => <label className="field">{label}
    <input type="number" min={0} value={filter[name] || ""} onChange={e => update({ [name]: Number(e.target.value) || undefined })} /></label>
  const field = (label: string, name: "character" | "location" | "timeline" | "path" | "origin") => <label className="field">{label}
    <input maxLength={80} value={filter[name] || ""} onChange={e => update({ [name]: e.target.value })} /></label>
  const day = (n?: number) => {
    if (n === undefined) return ""
    const date = new Date(n)
    return new Date(n - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
  }

  const view = filter.viewpoint || stats?.settings.viewpoint || "normal"
  const page = filter.page || 0
  const counts = result?.counts

  return <Modal title="作品记忆" close={close} wide>
    <div className="memory-tabs">
      {["记忆目录", "检索原文", "深度分析"].map(v => <button type="button" key={v} aria-pressed={v === tab} onClick={() => { setTab(v); setFilter({ q: "" }); setError(""); setResult(undefined); setSelectedIds(new Set()); setUndoItem(undefined) }}>{v}</button>)}
      <button type="button" className="push" onClick={settings} title="作品记忆设置"><Settings2 />作品记忆设置</button>
    </div>
    <div className="memory-info"><b>{book.name}</b>　{memoryLabel(stats)}　{stats && stats.documents + " 份文档 · " + stats.chunks + " 个片段"}</div>
    {(issue || error) && <p role="alert" className="error">{issue || error}</p>}
    <div className={"memory-layout" + (analysis || search ? " no-index" : "")}>
      {!analysis && !search && <div className="memory-directory">{kinds.map(k => {
        const count = counts?.[k]
        const highlight = (k === "候选记忆" || k === "待核对") && (count ?? 0) > 0
        return <button type="button" key={k} aria-pressed={k === kind} onClick={() => choose(k)}>
          <span>{k}</span>
          {count !== undefined && <small className="push" style={highlight ? { color: "var(--amber)", fontWeight: 600 } : undefined}>{count}</small>}
        </button>
      })}</div>}
      <div className="memory-body" ref={bodyRef}>
        {analysis ? <AnalysisPanel book={book} desk={desk} connected={connected} candidates={() => choose("候选记忆")} /> : <>
          <div className="memory-row">
            <div className="search"><Search /><input aria-label={search ? "检索问题" : "筛选记忆"} maxLength={2000} value={filter.q}
              placeholder={search ? "输入原句、问题或相似场景" : "搜索人物、事件和关键词"} onChange={e => update({ q: e.target.value })}
              onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing) reload() }} /></div>
            <button type="button" className="text-btn" onClick={reload} disabled={working}><RefreshCw />刷新</button>
            {!search && <button type="button" className="text-btn" onClick={() => setEditing(newMemory("", memoryKinds.some(x => x === kind) && kind !== "待核对" ? kind : "作者决定"))}><Plus />新建记忆</button>}
          </div>
          {search && <div className="memory-fields">
            <label className="field">方式<select value={filter.method ?? stats?.settings.method ?? "hybrid"} onChange={e => update({ method: e.target.value as MemorySearch["method"] })}>
              {Object.entries(methods).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
            <label className="field">目的<select value={filter.task ?? ""} onChange={e => update({ task: e.target.value as MemorySearch["task"] || undefined })}>
              <option value="">自动判断</option>{retrievalTasks.map(t => <option key={t}>{t}</option>)}</select></label>
            <label className="field">阅读范围<select value={view} onChange={e => update({ viewpoint: e.target.value as Viewpoint })}>
              {Object.entries(views).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
            {view === "character" && <label className="field">视角人物<input maxLength={60} value={filter.perspective ?? stats?.settings.character ?? ""} onChange={e => update({ perspective: e.target.value })} /></label>}
          </div>}
          <details className="memory-filter">
            <summary>
              按人物、章节、来源等筛选
              {activeFilters > 0 && <span className="pill" style={{ marginLeft: 8 }}>{activeFilters}</span>}
              {activeFilters > 0 && (
                <button type="button" className="text-btn" style={{ marginLeft: 8 }}
                  onClick={e => { e.preventDefault(); setFilter({ q: filter.q, page: 0 }) }}>
                  清除筛选
                </button>
              )}
            </summary>
            <div className="memory-fields">{field("人物", "character")}{field("地点", "location")}{field("时间线", "timeline")}
              {number("起始章节", "fromChapter")}{number("结束章节", "toChapter")}{number("场次", "scene")}
              <label className="field">修改起始<input type="date" value={day(filter.afterTime)} onChange={e => update({ afterTime: e.target.value ? new Date(e.target.value + "T00:00:00").getTime() : undefined })} /></label>
              <label className="field">修改截至<input type="date" value={day(filter.beforeTime)} onChange={e => update({ beforeTime: e.target.value ? new Date(e.target.value + "T23:59:59.999").getTime() : undefined })} /></label>
              <label className="field">来源版本<input type="number" min={1} value={filter.version ?? ""} onChange={e => update({ version: Number(e.target.value) || undefined })} /></label>
              {field("来源路径", "path")}
              <label className="field">修改来源<select value={filter.origin || ""} onChange={e => update({ origin: e.target.value })}><option value="">全部</option>
                {Object.entries(labels).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
              {!isCandidate && (
                <label className="field">确认状态<select value={filter.status || ""} onChange={e => update({ status: e.target.value })}><option value="">全部</option>
                  {["明确", "确认", "候选", "推断", "有效", "拒绝", "已撤销", "删除", "失效", "待核对"].map(v => <option key={v}>{v}</option>)}</select></label>
              )}
              {search && <label className="field">类别<select value={filter.kind || ""} onChange={e => update({ kind: e.target.value })}><option value="">全部</option>
                {["小说正文", "剧本正文", ...memoryKinds].map(v => <option key={v}>{v}</option>)}</select></label>}
            </div>
            <button type="button" className="text-btn" onClick={() => setFilter({ q: filter.q, page: 0 })}>清除筛选</button>
          </details>

          {undoItem && (
            <div className="memory-row memory-warn" role="status">
              <span>已忽略「{undoItem.title}」</span>
              {!undoItem.id.startsWith("impact-") && !undoItem.id.startsWith("edit-") && (
                <button type="button" className="quiet" onClick={() => void undoIgnore()}><Undo2 />撤销</button>
              )}
              <button type="button" className="text-btn push" onClick={() => setUndoItem(undefined)}>关闭</button>
            </div>
          )}

          {isReviewQueue && selectableItems.length > 0 && (
            <div className="bulk-bar">
              <label className="check">
                <input type="checkbox" checked={allSelected} onChange={toggleSelectAll} />
                全选本页（{selectedIds.size}/{selectableItems.length}）
              </label>
              <button type="button" className="quiet" disabled={bulkBusy || !selectedIds.size} onClick={() => void bulkAction("confirm")}>
                <Check />{kind === "待核对" ? "批量标为已处理" : "批量确认"}
              </button>
              <button type="button" className="quiet" disabled={bulkBusy || !selectedIds.size} onClick={() => void bulkAction("ignore")}>
                <Trash2 />批量忽略
              </button>
            </div>
          )}

          {result?.warning && <p className="memory-warn">{result.warning}</p>}
          {search && <p className="hint">仅供作者在本机查询。发送给 AI 助手的内容还会经过必读、工作台权限和文稿版本核对。</p>}
          {result && <small title={result.elapsed != null ? "检索耗时 " + Math.round(result.elapsed) + " ms" : undefined}>{result.total ?? result.items.length} 项</small>}
          {!result?.items.length && <p className="hint">{working ? "正在查找…" : search && !filter.q ? "输入要查找的内容。" : kind === "待核对" ? "人物年龄、身份或知情范围变动后，可能受影响的文稿会出现在这里。" : "暂时没有匹配的记忆。"}</p>}
          {result?.items.map(item => {
            const recent = item.kind === "近期修改", impact = item.id.startsWith("impact-"), raw = search && item.kind === "原文"
            const transient = recent || impact || raw || item.status === "失效"
            const isLong = item.text.length > 260
            const expanded = expandedIds.has(item.id)
            const displayText = isLong && !expanded ? item.text.slice(0, 260) + "…" : item.text
            const personal = () => ({
              ...newMemory(recent && ["拒绝", "已撤销", "失效", "删除"].includes(item.status) ? "" : item.text.slice(0, 6000), recent ? "文风记忆" : "作者决定", item.title.slice(0, 150)),
              reason: item.path + " · 第 " + item.version + " 版", pinned: true
            })
            return <article key={item.id} className="memory-entry">
              <div className="row">
                {isReviewQueue && item.status !== "未保存" && (
                  <input type="checkbox" aria-label={"选择 " + item.title} checked={selectedIds.has(item.id)} onChange={() => toggleSelect(item.id)} />
                )}
                {item.pinned && <Pin />}
                <strong>{item.title}</strong>
                <small className="push">{item.kind} · {item.status}</small>
              </div>
              <small>{labels[item.origin] || item.origin}　{item.path ? item.path + " · 第 " + item.version + " 版" : ""}　{item.time ? new Date(item.time).toLocaleString() : ""}</small>
              {item.character && <small>涉及 {item.character}　{item.location}</small>}
              {(item.knownBy?.length > 0 || item.reveal > 0) && <small>知情人 {item.knownBy.join("、") || "未指明"}　{item.reveal ? "第 " + item.reveal + " 章或集公开" : ""}</small>}
              <div className="memory-content" style={{ maxHeight: "none", overflow: "visible" }}>{displayText}</div>
              {isLong && (
                <button type="button" className="text-btn" onClick={() => toggleExpand(item.id)}>
                  {expanded ? "收起" : "展开全文"}
                </button>
              )}
              {item.reason && <p className="hint" style={{ maxHeight: "none", overflow: "visible" }}>{item.reason}</p>}
              {details(item)}
              {item.status === "候选" && item.details && <details><summary>{item.origin === "本地归纳" ? "参考记录" : "原文依据"}</summary><pre className="memory-reading" style={{ maxHeight: "none", overflow: "visible" }}>{item.details}</pre></details>}
              <div className="memory-row">
                {item.path && <button type="button" className="text-btn" onClick={() => open(item)}><FileSearch />查看原文</button>}
                {impact ? <button type="button" className="text-btn" onClick={() => void act("delete", item)}><Check />标为已处理</button> : <>
                  {item.status === "候选" && item.kind !== "待核对" && <button type="button" className="text-btn" onClick={() => void act("put", { ...item, status: "确认" })}><Check />确认</button>}
                  <button type="button" className="text-btn" disabled={item.status === "未保存"} onClick={() => setEditing(transient ? personal() : item)}>
                    {transient ? <Pin /> : <Pencil />}{transient ? "另存并固定" : "编辑"}</button>
                  {!transient && item.status !== "候选" && <button type="button" className="text-btn" onClick={() => void act("put", { ...item, pinned: !item.pinned, status: "确认" })}>
                    {item.pinned ? <PinOff /> : <Pin />}{item.pinned ? "取消固定" : item.status === "确认" ? "固定" : "确认并固定"}</button>}
                  {!raw && item.status !== "未保存" && (
                    item.status === "候选"
                      ? <button type="button" className="text-btn push" onClick={() => void ignoreOne(item)}><Trash2 />忽略</button>
                      : <button type="button" className="text-btn push" onClick={() => setRemove(item.id)}><Trash2 />删除</button>
                  )}
                </>}
              </div>
              {remove === item.id && <div className="memory-row memory-warn">仅从记忆中移除，原稿不变。
                <button type="button" className="quiet" onClick={() => setRemove("")}>取消</button><button type="button" className="quiet" onClick={() => void act("delete", item)}>确认移除</button></div>}
            </article>
          })}
          {!!result?.total && result.total > 80 && <div className="memory-row">
            <button type="button" className="quiet" disabled={!page} onClick={() => goPage(page - 1)}>上一页</button>
            <small>第 {page + 1} / {Math.ceil(result.total / 80)} 页</small>
            <button type="button" className="quiet" disabled={(page + 1) * 80 >= result.total} onClick={() => goPage(page + 1)}>下一页</button>
          </div>}
        </>}
      </div>
    </div>
    {editing && <MemoryEditor project={book.id} item={editing} characters={characters} close={() => setEditing(undefined)} done={saved => {
      setEditing(undefined)
      if (kind === "候选记忆") {
        reload()
      } else {
        choose(saved.status === "候选" ? "候选记忆" : saved.kind)
        reload()
      }
    }} />}
  </Modal>
}

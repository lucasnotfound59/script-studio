import { useEffect, useState } from "react"
import { Check, Play, RefreshCw, Square } from "lucide-react"
import type { Project } from "../shared/types.ts"
import type { AnalysisJob } from "../server/memory/engine.ts"
import { analysisModeLabels, type AnalysisMode, type DocAnalysisStatus } from "../shared/memory.ts"
import { knowledge } from "./knowledge.ts"
import type { Desk } from "./desk.ts"
import { errorText } from "./api.ts"

const states: Record<string, string> = {
  queued: "等待中", running: "分析中", paused: "已中断", done: "已完成", stale: "原稿已变更", error: "失败", cancelled: "已取消"
}
const providerLabels: Record<string, string> = {
  codex: "Codex", custom: "自定义 API", antigravity: "Google"
}
const docStateLabels: Record<DocAnalysisStatus["status"], string> = {
  none: "未分析", done: "已分析", changed: "已变更"
}

export function AnalysisPanel({ book, desk, connected, candidates }: {
  book: Project; desk?: Desk; connected: boolean; candidates: () => void
}) {
  const [selected, setSelected] = useState<string[]>(desk ? [desk.path] : [])
  const [jobs, setJobs] = useState<AnalysisJob[]>([])
  const [docStatuses, setDocStatuses] = useState<Record<string, DocAnalysisStatus>>({})
  const [confirm, setConfirm] = useState(false)
  const [mode, setMode] = useState<AnalysisMode>("facts")
  const [message, setMessage] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const provider = desk?.route ?? "codex"
  const enabled = provider === "codex" ? connected : !desk?.handoff
  const label = provider === "custom" ? "自定义 API · " + desk?.custom?.model : provider === "codex" ? "Codex 订阅" : provider === "antigravity" ? "Google" : "手动交接"
  const paths = book.files.filter(f => !/^(_|\.|导入原件\/|审稿\/历史版本|全剧阅读本)/.test(f))

  const get = async () => {
    const [jobRows, statuses] = await Promise.all([
      knowledge<AnalysisJob[]>(book.id, "jobs"),
      knowledge<DocAnalysisStatus[]>(book.id, "doc-status").catch(() => [] as DocAnalysisStatus[])
    ])
    setJobs(jobRows)
    const map: Record<string, DocAnalysisStatus> = {}
    for (const row of statuses) map[row.path] = row
    setDocStatuses(map)
  }

  useEffect(() => {
    let done = false
    const reload = async () => {
      try {
        const [jobRows, statuses] = await Promise.all([
          knowledge<AnalysisJob[]>(book.id, "jobs"),
          knowledge<DocAnalysisStatus[]>(book.id, "doc-status").catch(() => [] as DocAnalysisStatus[])
        ])
        if (done) return
        setJobs(jobRows)
        const map: Record<string, DocAnalysisStatus> = {}
        for (const row of statuses) map[row.path] = row
        setDocStatuses(map)
      } catch (e) { if (!done) setError(errorText(e)) }
    }
    void reload()
    const timer = window.setInterval(() => void reload(), 2200)
    return () => { done = true; window.clearInterval(timer) }
  }, [book.id])

  async function run(action: "queue" | "completed" | "jobCancel", id?: string, overridePaths?: string[], forceConfirm = false) {
    const targetPaths = overridePaths ?? selected
    const isConfirmed = forceConfirm || confirm
    setBusy(true); setError(""); setMessage("")
    try {
      if (action !== "jobCancel" && desk && !await desk.file.flush()) throw new Error("请先处理本章的保存问题。")
      const target = desk?.custom
      const result = await knowledge<string[] | boolean>(book.id, action, {
        path: desk?.path, paths: targetPaths, id, provider, confirmed: isConfirmed,
        mode: action === "queue" ? mode : "facts",
        ...(action === "queue" && target ? ("route" in target ? { google: { confirmed: true, model: target.model } } : { custom: target }) : {})
      })
      setMessage(Array.isArray(result) && result.length ? "已加入 " + result.length + " 个分析任务。" :
        action === "completed" ? "本章已保存。完成章节时的自动分析未开启，或已有相同任务。" :
        action === "queue" ? "这些文档为空、只读或已经在队列中。" : "已取消。")
      if (!forceConfirm) setConfirm(false)
      await get()
    } catch (e) { setError(errorText(e)) }
    finally { setBusy(false) }
  }

  const selectAll = () => { setSelected(paths.slice(0, 40)); setConfirm(false) }
  const clearAll = () => { setSelected([]); setConfirm(false) }
  const selectPending = () => {
    const next = paths.filter(p => (docStatuses[p]?.status ?? "none") !== "done").slice(0, 40)
    setSelected(next)
    setConfirm(false)
    setMessage(next.length ? `已选中 ${next.length} 份未分析或已变更的文稿。` : "所有文稿均已按当前版本分析。")
  }

  return <div>
    <h3>深度分析</h3>
    <p className="hint">普通保存只做本地同步。选择稿件后，每份由所选 AI 助手阅读一次，提取候选内容。工作台仍会检查阅读权限，不会改稿或推进验收。</p>
    <label className="field">分析内容<select value={mode} onChange={e => { setMode(e.target.value as AnalysisMode); setConfirm(false) }}>
      {Object.entries(analysisModeLabels).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
    </select></label>
    <p className="hint">{mode === "author" ? "作者资料学习会结合正文和近期作者修改，提取待确认的文风规则与创作判断。一次修改不会直接变成固定规则。" : "作品事实分析会提取人物、时间线、伏笔等可核对事实。"}</p>
    {desk && <button type="button" className="quiet" disabled={busy || desk.readOnly || !!desk.stats?.settings.finishAnalysis && !connected} onClick={() => void run("completed")}>
      <Check />完成本章{desk.stats?.settings.finishAnalysis ? "并用 Codex 分析" : "并保存"}</button>}
    <details open><summary>选择文稿 · {selected.length} / 40</summary>
      <div className="memory-row">
        <button type="button" className="text-btn" onClick={selectAll}>全选</button>
        <button type="button" className="text-btn" onClick={clearAll}>清空</button>
        <button type="button" className="text-btn" onClick={selectPending}>仅选未分析或已变更</button>
      </div>
      <div className="memory-paths">{paths.map(p => {
        const st = docStatuses[p]?.status ?? "none"
        return <label key={p} className="check">
          <input type="checkbox" checked={selected.includes(p)} disabled={selected.length >= 40 && !selected.includes(p)} onChange={e => {
            setSelected(e.target.checked ? [...selected, p] : selected.filter(a => a !== p)); setConfirm(false)
          }} />
          <span>{p}</span>
          <small className="push">{docStateLabels[st]}</small>
        </label>
      })}</div>
    </details>
    {!enabled ? <p className="memory-warn">先连接 Codex、Google 或已授权的自定义 API。离线写作和桌面手动交接不会启动后台分析。</p> :
      <label className="check"><input type="checkbox" checked={confirm} onChange={e => setConfirm(e.target.checked)} />
        同意把以上 {selected.length} 份文稿及必读资料发送至 {label}，用于{mode === "author" ? "作者资料学习" : "作品事实分析"}。{provider === "custom" ? "可能单独计费。" : "将使用所选服务额度。"}</label>}
    <div className="memory-row">
      <button type="button" className="primary" disabled={busy || !confirm || !enabled || !selected.length} onClick={() => void run("queue")}><Play />确认分析</button>
      <button type="button" className="text-btn" onClick={candidates}>查看候选记忆</button>
    </div>
    {error && <p role="alert" className="error">{error}</p>}
    {message && <p role="status" className="hint">{message}</p>}
    {jobs.map(j => <article className="memory-entry" key={j.id}>
      <div className="row"><strong>{j.path}</strong><small className="push">{states[j.state] ?? j.state}</small></div>
      <small>{providerLabels[j.provider] ?? j.provider} · {j.reason} · {new Date(j.created).toLocaleString()}</small>
      {j.error && <p className="error">{j.error}</p>}
      <div className="memory-row">
        {["paused", "error", "stale"].includes(j.state) && (
          <button type="button" className="text-btn" disabled={busy || !enabled}
            title={enabled ? "使用当前已连接的服务重新分析此文稿" : "请先连接 AI 助手服务"}
            onClick={() => void run("queue", j.id, [j.path], true)}>
            <RefreshCw />重试
          </button>
        )}
        {["paused", "error", "cancelled", "stale"].includes(j.state) && (
          <button type="button" className="text-btn" onClick={() => {
            setSelected([j.path]); setConfirm(false); setMessage("已选中这份稿件。请重新确认当前版本和分析服务。")
          }}>重新选择</button>
        )}
        {["queued", "running", "paused"].includes(j.state) && (
          <button type="button" className="text-btn" disabled={busy} onClick={() => void run("jobCancel", j.id)}>
            <Square />取消任务
          </button>
        )}
      </div>
    </article>)}
  </div>
}

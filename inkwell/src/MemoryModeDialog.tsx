import { useEffect, useState } from "react"
import { Check, Cpu, Gauge, HardDrive } from "lucide-react"
import { memoryDefaults, modelBytes, type MemorySettings, type MemoryStats, type ModelStatus } from "../shared/memory.ts"
import type { Desk } from "./desk.ts"
import { disk, knowledge } from "./knowledge.ts"
import { Modal, Buttons } from "./ui.tsx"
import type { Project } from "../shared/types.ts"

type Props = {
  book: Project
  desk?: Desk
  bookId?: string
  onOpenModels?: () => void
  close: () => void
}
type MemoryMode = MemorySettings["mode"]

function modelStatusView(model?: ModelStatus): { ready: boolean; text: string; progress?: number } {
  if (!model) return { ready: false, text: "正在检查本机模型状态…" }
  const pct = modelBytes > 0 ? Math.min(100, Math.round((1000 * model.partial) / modelBytes) / 10) : 0
  switch (model.state) {
    case "ready":
      return { ready: true, text: "本机模型已就绪（已加载）" }
    case "installed":
      return { ready: true, text: "本机模型已就绪" }
    case "loading":
      return { ready: true, text: "正在加载本机模型…" }
    case "downloading":
      return { ready: false, text: `正在下载模型 · ${pct}%`, progress: model.partial }
    case "paused":
      return { ready: false, text: `下载已暂停 · 已下载 ${pct}%`, progress: model.partial }
    case "checking":
      return { ready: false, text: "正在校验模型文件…" }
    case "error":
      return { ready: false, text: model.error ? `模型异常：${model.error}` : "模型异常，需要重新下载或校验" }
    case "missing":
    default:
      return { ready: false, text: "需要先下载本机模型" }
  }
}

export function MemoryModeDialog({ book, desk, bookId, onOpenModels, close }: Props) {
  const effectiveBookId = bookId ?? book.id
  const [loadedStats, setLoadedStats] = useState<MemoryStats | undefined>(desk?.stats)
  const [loading, setLoading] = useState(!desk?.stats)
  const stats = desk?.stats ?? loadedStats
  const current = stats?.settings.mode ?? memoryDefaults.mode
  const [mode, setMode] = useState<MemoryMode>(current)
  const [picked, setPicked] = useState(false)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState("")

  useEffect(() => {
    if (desk?.stats) {
      setLoadedStats(desk.stats)
      setLoading(false)
      if (!picked) setMode(desk.stats.settings.mode)
      return
    }
    let alive = true
    setLoading(true)
    void knowledge<MemoryStats>(effectiveBookId, "state")
      .then(data => {
        if (!alive) return
        setLoadedStats(data)
        if (!picked) setMode(data.settings.mode)
      })
      .catch(e => {
        if (alive) setError(e instanceof Error ? e.message : "读取作品记忆设置失败。")
      })
      .finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [effectiveBookId, desk?.stats, picked])

  const model = stats?.model
  const modelInfo = modelStatusView(model)
  const needsDownload = mode === "standard" && !modelInfo.ready

  const save = async () => {
    if (!stats) {
      setError("作品记忆还没有准备好，请稍后再试。")
      return
    }
    setWorking(true)
    setError("")
    try {
      await knowledge(effectiveBookId, "config", { settings: { ...stats.settings, mode }, consent: false })
      if (desk) await desk.memoryStatus()
      if (needsDownload) {
        if (onOpenModels) {
          close()
          onOpenModels()
          return
        }
        if (model?.state !== "downloading" && model?.state !== "checking") {
          await knowledge(effectiveBookId, "model", { operation: "download", confirmed: true })
          if (desk) await desk.memoryStatus()
        }
      }
      close()
    } catch (e) {
      setError(e instanceof Error ? e.message : "模式切换失败。")
    } finally { setWorking(false) }
  }

  const unchanged = mode === current && !needsDownload
  const ctaLabel = working
    ? "正在切换…"
    : needsDownload
      ? "切换到标准模式并下载模型"
      : "应用这个模式"

  return <Modal title="作品记忆模式" close={close}>
    <p className="mode-dialog-intro">选择 Inkwell 查找前文的方式。这个选择只影响本机检索，不会改变正文，也不会自动调用 AI 助手。</p>
    <div className="mode-choice-grid" role="radiogroup" aria-label="作品记忆模式">
      <button type="button" className={"mode-choice " + (mode === "standard" ? "selected" : "")} role="radio" aria-checked={mode === "standard"} onClick={() => { setPicked(true); setMode("standard") }}>
        <div className="mode-choice-head"><span className="mode-choice-icon"><Cpu /></span><span><strong>标准模式</strong><em>推荐</em></span>{mode === "standard" && <Check className="mode-choice-check" />}</div>
        <p>按意思查找相似剧情、人物心理和文风片段。长篇作品中更容易找回隐含线索。</p>
        <small><HardDrive />首次下载约 {disk(modelBytes)} 模型，建索引较慢并占用更多内存（建议 16 GB 以上内存）。</small>
        <b className="mode-choice-status">{modelInfo.text}</b>
        {modelInfo.progress !== undefined && modelInfo.progress > 0 && (
          <progress value={modelInfo.progress} max={modelBytes} style={{ width: "100%", marginTop: 6 }} />
        )}
      </button>
      <button type="button" className={"mode-choice " + (mode === "light" ? "selected" : "")} role="radio" aria-checked={mode === "light"} onClick={() => { setPicked(true); setMode("light") }}>
        <div className="mode-choice-head"><span className="mode-choice-icon"><Gauge /></span><span><strong>轻量模式</strong><em className="neutral">打开就用</em></span>{mode === "light" && <Check className="mode-choice-check" />}</div>
        <p>按关键词和精确台词查找，启动快，不下载模型。8 GB 内存设备推荐轻量模式，写作更流畅。</p>
        <small>同义改写、隐含心理和相似文风的召回较弱，复杂查找时可以手动引用原文。</small>
      </button>
    </div>
    {error && <p className="error" role="alert">{error}</p>}
    {loading && !stats && <p className="hint">正在读取当前作品记忆设置…</p>}
    <Buttons close={close}><button type="button" className="primary" disabled={working || !stats || unchanged} onClick={() => void save()}>{ctaLabel}</button></Buttons>
  </Modal>
}

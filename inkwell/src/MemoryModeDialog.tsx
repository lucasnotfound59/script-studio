import { useState } from "react"
import { Check, Cpu, Gauge, HardDrive } from "lucide-react"
import { memoryDefaults, modelBytes, type MemorySettings } from "../shared/memory.ts"
import type { Desk } from "./desk.ts"
import { disk, knowledge } from "./knowledge.ts"
import { Modal, Buttons } from "./ui.tsx"
import type { Project } from "../shared/types.ts"

type Props = { book: Project; desk?: Desk; close: () => void }
type MemoryMode = MemorySettings["mode"]

export function MemoryModeDialog({ book, desk, close }: Props) {
  const current = desk?.stats?.settings.mode ?? memoryDefaults.mode
  const [mode, setMode] = useState<MemoryMode>(current)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState("")
  const model = desk?.stats?.model

  const save = async () => {
    if (!desk?.stats) {
      setError("作品记忆还没有准备好，请稍后再试。")
      return
    }
    setWorking(true)
    setError("")
    try {
      await knowledge(book.id, "config", { settings: { ...desk.stats.settings, mode }, consent: false })
      await desk.memoryStatus()
      close()
    } catch (e) {
      setError(e instanceof Error ? e.message : "模式切换失败。")
    } finally { setWorking(false) }
  }

  return <Modal title="作品记忆模式" close={close}>
    <p className="mode-dialog-intro">选择 Inkwell 查找前文的方式。这个选择只影响本机检索，不会改变正文，也不会自动调用 AI。</p>
    <div className="mode-choice-grid" role="radiogroup" aria-label="作品记忆模式">
      <button type="button" className={"mode-choice " + (mode === "standard" ? "selected" : "")} role="radio" aria-checked={mode === "standard"} onClick={() => setMode("standard")}>
        <div className="mode-choice-head"><span className="mode-choice-icon"><Cpu /></span><span><strong>标准模式</strong><em>推荐</em></span>{mode === "standard" && <Check className="mode-choice-check" />}</div>
        <p>按意思查找相似剧情、人物心理和文风片段。长篇作品中更容易找回隐含线索。</p>
        <small><HardDrive />首次下载约 {disk(modelBytes)} 模型，建索引较慢并占用更多内存。</small>
        {model?.bytes === modelBytes ? <b className="mode-choice-status">本机模型已就绪</b> : <b className="mode-choice-status">需要先下载本机模型</b>}
      </button>
      <button type="button" className={"mode-choice " + (mode === "light" ? "selected" : "")} role="radio" aria-checked={mode === "light"} onClick={() => setMode("light")}>
        <div className="mode-choice-head"><span className="mode-choice-icon"><Gauge /></span><span><strong>轻量模式</strong><em className="neutral">打开就用</em></span>{mode === "light" && <Check className="mode-choice-check" />}</div>
        <p>按关键词和精确台词查找，启动快，不下载模型，适合先写起来或设备空间有限的情况。</p>
        <small>代价是同义改写、隐含心理和相似文风的召回较弱，复杂查找时可能需要手动引用原文。</small>
      </button>
    </div>
    {error && <p className="error" role="alert">{error}</p>}
    <Buttons close={close}><button type="button" className="primary" disabled={working || mode === current} onClick={() => void save()}>{working ? "正在切换…" : "应用这个模式"}</button></Buttons>
  </Modal>
}

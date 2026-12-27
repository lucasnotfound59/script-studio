import { useState } from "react"
import { memoryKinds, type MemoryItem } from "../shared/memory.ts"
import { knowledge } from "./knowledge.ts"
import { Buttons, Modal } from "./ui.tsx"
import { errorText } from "./api.ts"

export const newMemory = (text = "", kind = "作者决定", title = ""): MemoryItem => ({
  id: "", kind, title, text, path: "", version: 0, from: 0, to: 0, status: "确认", origin: "作者", pinned: false, character: "",
  chapter: 0, scene: 0, location: "", time: 0, knownBy: [], reveal: 0
})

const styleKinds = new Set(["文风记忆", "作者决定", "参考资料"])

export function MemoryEditor({ project, item, characters = [], close, done }: {
  project: string
  item: MemoryItem
  characters?: string[]
  close: () => void
  done: (saved: MemoryItem) => void
}) {
  const [value, setValue] = useState(item)
  const [names, setNames] = useState(item.knownBy.join("、"))
  const [busy, setBusy] = useState(false)
  const [warning, setWarning] = useState("")
  const [confirmDetach, setConfirmDetach] = useState(false)

  const update = (patch: Partial<MemoryItem>) => setValue({ ...value, ...patch })
  const isStyleOrDecision = styleKinds.has(value.kind)
  const tooLong = value.text.length > 6000
  const canConfirm = !tooLong && Boolean(value.text.trim()) && value.kind !== "待核对"
  const characterListId = "inkwell-memory-characters"

  const save = async (status: string) => {
    if (!value.text.trim()) {
      setWarning("请填写记忆内容。")
      return
    }
    if (status === "确认" && value.kind === "待核对") {
      setWarning("请先将类别改为具体设定类型，再确认入库。")
      return
    }
    setBusy(true); setWarning("")
    try {
      const result = await knowledge<MemoryItem>(project, "put", {
        item: {
          ...value, status,
          knownBy: names.split(/[、，,；;\s]+/).filter(Boolean),
          title: value.title.trim() || value.text.trim().slice(0, 24)
        }
      })
      done(result)
    } catch (e) { setWarning(errorText(e)) }
    finally { setBusy(false) }
  }

  const numeric = (name: "chapter" | "scene" | "reveal", label: string) =>
    <label className="field">{label}<input type="number" min="0" step="1" value={value[name] || ""} placeholder="未指定"
      onChange={e => update({ [name]: Math.max(0, Number(e.target.value) || 0) })} /></label>

  const scopeFields = <div className="memory-fields">
    {numeric("chapter", "从第几章或集生效")}
    {numeric("scene", "场次")}
    {numeric("reveal", "第几章或集公开")}
    <label className="field memory-long">知情人
      <input list={characters.length ? characterListId : undefined} value={names} maxLength={500} placeholder="用顿号分隔，例如：林荻、周衡"
        onChange={e => setNames(e.target.value)} />
    </label>
  </div>

  return <Modal title={value.id ? "编辑记忆" : "新建记忆"} close={close} wide>
    <form onSubmit={e => {
      e.preventDefault()
      if (tooLong) return
      if (!canConfirm) {
        setWarning(value.kind === "待核对" ? "请先将类别改为具体设定类型，再确认入库。" : "请填写记忆内容。")
        return
      }
      void save("确认")
    }}>
      {characters.length > 0 && <datalist id={characterListId}>
        {characters.map(name => <option key={name} value={name} />)}
      </datalist>}
      <div className="memory-fields">
        <label className="field">类别<select value={value.kind} onChange={e => update({ kind: e.target.value })}>
          {memoryKinds.filter(k => k !== "待核对").map(k => <option key={k}>{k}</option>)}
          {value.kind === "待核对" && <option>待核对</option>}
        </select></label>
        <label className="field memory-long">标题<input value={value.title} maxLength={160} placeholder="可选，留空将自动截取正文前 24 字" onChange={e => update({ title: e.target.value })} /></label>
      </div>
      <label className="field">记忆内容<textarea required className="memory-input" value={value.text} maxLength={6000} rows={5} autoFocus onChange={e => update({ text: e.target.value })} /></label>
      {tooLong && <p role="alert" className="memory-warn">请将内容精简至 6000 字符以内，当前有 {value.text.length} 个字符。这里的编辑只影响这条记忆。</p>}
      <div className="memory-fields">
        <label className="field">关联人物
          <input list={characters.length ? characterListId : undefined} maxLength={120} value={value.character} placeholder="可选"
            onChange={e => update({ character: e.target.value })} />
        </label>
        <label className="field">地点<input maxLength={160} value={value.location} placeholder="可选" onChange={e => update({ location: e.target.value })} /></label>
      </div>
      {isStyleOrDecision ? (
        <details><summary>生效范围与防剧透</summary>{scopeFields}</details>
      ) : scopeFields}
      <label className="check"><input type="checkbox" checked={value.pinned} onChange={e => update({ pinned: e.target.checked })} />每次发送时优先附带此记忆（仍在当前阅读范围内）</label>
      <p className="hint">{value.path ? "来源 " + value.path + " · 第 " + value.version + " 版。" : ""}仅修改作品记忆，原稿不变。待确认内容不会自动作为事实，确认后才参与检索。秘密未指定公开章节时，只在全局规划或知情人视角中使用。</p>
      {value.path && (confirmDetach ? (
        <div className="memory-row memory-warn">
          <span>另存后将脱离原稿版本关联，成为独立的作者记忆。是否继续？</span>
          <button type="button" className="quiet" onClick={() => setConfirmDetach(false)}>取消</button>
          <button type="button" className="primary" onClick={() => {
            update({ path: "", version: 0, id: "", sourceHash: undefined, origin: "作者", from: 0, to: 0 })
            setConfirmDetach(false)
          }}>确认另存</button>
        </div>
      ) : (
        <button type="button" className="text-btn" onClick={() => setConfirmDetach(true)}>另存为独立的作者记忆</button>
      ))}
      {warning && <p role="alert" className="error">{warning}</p>}
      <Buttons close={close}>
        <button type="button" className="quiet" disabled={busy || tooLong || !value.text.trim()} onClick={() => void save("候选")}>留待核对</button>
        <button className="primary" disabled={busy || !canConfirm}>确认记忆</button>
      </Buttons>
    </form>
  </Modal>
}

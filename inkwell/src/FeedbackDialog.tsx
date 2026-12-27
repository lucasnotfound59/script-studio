import { useState } from "react"
import { Check, ThumbsDown, ThumbsUp } from "lucide-react"
import type { ChatEntry } from "../shared/types.ts"
import type { Desk } from "./desk.ts"
import { api, errorText } from "./api.ts"
import { Buttons, Modal } from "./ui.tsx"

const tags = ["有帮助", "不相关", "事实错误", "文风不对", "剧透", "没遵守范围", "格式问题"]

export function FeedbackDialog({ desk, entry, rating, close, done }: {
  desk: Desk; entry: ChatEntry; rating: "up" | "down"; close: () => void; done: () => void
}) {
  const existing = entry.feedback
  const [selected, setSelected] = useState<string[]>(() => {
    if (existing && existing.rating === rating) return [...existing.tags]
    return rating === "up" ? ["有帮助"] : []
  })
  const [note, setNote] = useState(() => existing?.note ?? "")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  async function submit() {
    setBusy(true)
    setError("")
    try {
      await api("feedback", {
        ...desk.file.ref,
        rating,
        tags: selected,
        note,
        provider: desk.route,
        model: entry.model,
        conversation: entry.channel ?? desk.conversation,
        entry: entry.id,
        includeText: false
      })
      desk.recordFeedback(entry, rating, selected, note)
      done()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return <Modal title={existing ? "修改这条回复的反馈" : "给这条回复反馈"} close={close}>
    <div className="feedback-rating">
      {rating === "up" ? <ThumbsUp /> : <ThumbsDown />}
      <strong>{rating === "up" ? "这条回复有帮助" : "这条回复需要改进"}</strong>
    </div>
    <p className="hint">反馈默认只保存在本机，不会包含小说正文、提示词或 AI 回复。需要导出时，请前往「作品记忆设置 → 备份与维护」。</p>
    <div className="feedback-tags">
      {tags.map(tag => <button type="button" key={tag} className={selected.includes(tag) ? "selected" : ""}
        onClick={() => setSelected(selected.includes(tag) ? selected.filter(x => x !== tag) : [...selected, tag])}>{tag}</button>)}
    </div>
    <label className="field">补充说明（可选）
      <textarea value={note} maxLength={2000} rows={5} placeholder="告诉我们哪里有帮助，或哪里需要改进。" onChange={e => setNote(e.target.value)} />
    </label>
    {error && <p className="error" role="alert">{error}</p>}
    <Buttons close={close}><button className="primary" disabled={busy} onClick={() => void submit()}><Check />{existing ? "更新反馈" : "保存反馈"}</button></Buttons>
  </Modal>
}

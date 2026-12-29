import { useEffect, useState } from "react"
import type { Cowrite } from "./cowrite.ts"
import { Modal } from "./ui.tsx"

const cues = [
  ["从哪里开始", "例如，渡船刚靠岸，她发现来接船的人换了。"],
  ["到哪里停", "例如，她认出那把伞，先不揭晓伞下的人。"],
  ["人物要做什么，各自知道多少", "谁的视角？谁在等消息？谁还蒙在鼓里？"],
  ["想保留的画面或原话", "一句对白、某个笑点，或者不想解释穿的一处细节。"],
  ["还在犹豫的地方", "有哪些想法需要先看不同方向，再决定是否采用？"]
] as const

// This optional form only prepares an editable request. It is never injected
// into other scenes, preferences, or project-wide rules.
export function SceneBrief({ studio, close }: { studio: Cowrite; close: () => void }) {
  const [notes, setNotes] = useState(() => cues.map(() => ""))
  const [discard, setDiscard] = useState(false)
  const dirty = notes.some(text => text.trim())
  const parts = cues.flatMap(([label], i) => notes[i].trim() ? [label + "　" + notes[i]] : [])
  const prompt = [studio.direction, ...parts].filter(Boolean).join("\n")
  const leave = () => dirty ? setDiscard(true) : close()
  useEffect(() => {
    if (!dirty) return
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = true }
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [dirty])
  return <Modal title="理清这一场" close={leave}>
    <div className="scene-brief" data-unsaved={dirty}>
      <p className="hint">只写你已经想到的部分。可以只填一句，之后仍能改。</p>
      {cues.map(([label, placeholder], i) => <label key={label} className="field">
        {label}<textarea rows={2} maxLength={3000} placeholder={placeholder} value={notes[i]}
          onChange={e => { setDiscard(false); setNotes(notes.map((s,j) => i === j ? e.target.value : s)) }} />
      </label>)}
      <p className={prompt.length > 7000 ? "error" : "hint"}>加上已有要求共 {prompt.length} / 7000 字符。只放到本场要求中，确认发送后才交给 AI。</p>
    </div>
    {discard ? <div className="buttons" role="alert">放弃刚才补充的内容？
      <button className="quiet" onClick={() => setDiscard(false)}>继续编辑</button>
      <button className="text-btn" onClick={close}>放弃补充</button>
    </div> : <div className="buttons">
      <button className="quiet" onClick={leave}>返回</button>
      <button className="primary" disabled={!dirty || prompt.length > 7000} onClick={() => {
        studio.direction = prompt
        close()
        studio.desk.refresh()
      }}>放入本场要求</button>
    </div>}
  </Modal>
}

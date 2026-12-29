import { useState } from "react"
import { ArrowLeft, Copy } from "lucide-react"
import type { SceneRevision, SceneTarget } from "../shared/scene.ts"
import type { Cowrite } from "./cowrite.ts"
import { Diff } from "./Review.tsx"
import { Icon } from "./ui.tsx"

export const scenePhases = { draft: "待试读", confirmed: "已通过", shelved: "已搁置" }

function label(round: SceneRevision) {
  const name = "第 " + round.rev + " 轮 · "
  if (round.unavailable) return name + "无法读取"
  const when = new Date(round.time).toLocaleString("zh-CN", {
    month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit"
  })
  return name + (round.blind ? "待盲选" : scenePhases[round.phase]) + " · " + when
}

function Destination({ studio, target }: { studio: Cowrite; target?: SceneTarget }) {
  const [confirmed, setConfirmed] = useState(false)
  const [acknowledged, setAcknowledged] = useState(false)
  const pending = !!(studio.editDraft?.text.trim() || studio.direction.trim() || studio.reply.trim() || studio.rounds.dirty)
  const text = studio.desk.file.text
  if (!target) return <p className="memory-warn">正文改过了。请在左侧正文中选中与上面原文完全相同的文字，再核对位置。</p>
  const { from, to, kind } = target
  const end = from === to
  const where = end ? "当前章末" : "正文第 " + studio.desk.view.state.doc.lineAt(from).number + " 行的选段"
  return <>
    {kind === "saved" ? <small>沿用{where}。</small> : <>
      <div className="scene-position">
        <small>{end ? "现在的章末" : "核对前后文"}</small>
        <p className="trial-prose">{text.slice(Math.max(0, from - 48), from)}
          <mark>{end ? "〔接写处〕" : text.slice(from, to)}</mark>{text.slice(to, to + 48)}</p>
      </div>
      <label className="check"><input type="checkbox" checked={confirmed}
        onChange={e => setConfirmed(e.target.checked)} />{end ? "确认接在当前章末" : "确认使用" + where}</label>
    </>}
    {pending && <label className="check"><input type="checkbox" checked={acknowledged}
      onChange={e => setAcknowledged(e.target.checked)} />放弃尚未提交的手写内容和本场要求</label>}
    <div className="scene-actions">
      <button type="button" className="primary" onClick={() => void studio.forkRound(target)}
        disabled={(kind !== "saved" && !confirmed) || (pending && !acknowledged)}>另存为试读稿</button>
    </div>
    <p className="hint">保留原来的各轮记录。新稿需重新确认和送审，正文不会改动。</p>
  </>
}

export function SceneHistory({ studio, copy }: { studio: Cowrite; copy: (text: string) => void }) {
  const { latest, selected, rounds } = studio.history!
  const target = studio.historyTarget
  const issue = studio.forkIssue
  return <section className="scene-versions" aria-label="共写历史版本">
    <div className="scene-heading">
      <button type="button" className="text-btn" onClick={() => studio.closeHistory()}>
        <ArrowLeft />{studio.sheet ? "返回工作稿" : "返回记录"}
      </button>
      <strong className="push">历史版本</strong>
      <Icon label="复制这一版" onClick={() => copy(selected.text)}><Copy /></Icon>
    </div>
    <select aria-label="历史版本" value={selected.rev} onChange={e => void studio.viewRound(Number(e.target.value))}>
      {rounds.map(r => <option key={r.rev} value={r.rev} disabled={r.unavailable}>{label(r)}</option>)}
    </select>
    {rounds.some(r => r.unavailable) && <p className="memory-warn">部分记录无法读取，仍可查看其余版本。</p>}
    <textarea aria-label="历史试读稿" className="trial-text trial-prose" rows={7} readOnly value={selected.text} />
    {selected.annotation?.feedback && <p className="scene-note">作者当时的反馈　{selected.annotation.feedback}</p>}
    {selected.annotation?.next && <p className="scene-note">接续提示　{selected.annotation.next}</p>}
    {selected.local && <details className="scene-effects" key={selected.rev}>
      <summary>查看这一轮的 {selected.local.options.length} 个盲选版本</summary>
      <p>原句　{selected.local.quote}</p>
      {selected.local.options.map((option, i) => <p key={i} className="trial-prose">{i + 1}　{option.text}</p>)}
    </details>}
    {latest.rev !== selected.rev && <>
      <small>第 {latest.rev} 轮 → 第 {selected.rev} 轮</small>
      <div className="diff-scroll"><Diff before={latest.text} after={selected.text} /></div>
    </>}
    {selected.origin.original && <details className="scene-effects" open={target?.kind !== "saved"}>
      <summary>当时选中的原文</summary><p className="trial-prose">{selected.origin.original}</p>
    </details>}
    <div className="scene-end">
      {issue ? <p className="memory-warn">{issue}</p> :
        <Destination key={[selected.rev, target?.kind, target?.from, target?.to].join("-")} studio={studio} target={target} />}
    </div>
  </section>
}

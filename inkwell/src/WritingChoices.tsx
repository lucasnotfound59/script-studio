import { ChevronDown } from "lucide-react"
import { choiceCounts, type Idea, type Review } from "../shared/types.ts"
import { variantIndex } from "../shared/edits.ts"
import type { Desk } from "./desk.ts"

export function ChoiceCountMenu({ desk }: { desk: Desk }) {
  return <label className="policy choice-count" title="每处改稿或讨论给几种方案？方案越多，回复越长，可能消耗更多额度。">
    <span>{desk.choiceCount} 版</span><ChevronDown />
    <select aria-label="方案数量" value={desk.choiceCount} disabled={!desk.ready || !!desk.job}
      onChange={e => {
        const count = choiceCounts.find(n => String(n) === e.target.value)
        if (count) desk.choiceCount = count
      }}>
      <option value={1}>1 版 · 精简</option>
      <option value={3}>3 版 · 比较写法</option>
      <option value={5}>5 版 · 更多方向</option>
    </select>
  </label>
}

export function VariantButtons({ options, selected, onChoose, disabled }: {
  options: { title: string }[]
  selected: number
  onChoose: (index: number) => void
  disabled?: boolean
}) {
  return <div className="variant-picker" role="group" aria-label="选择写法">
    {options.map((v, i) => <button type="button" key={i} aria-pressed={selected === i}
      disabled={disabled} onClick={() => onChoose(i)}>
      <span aria-hidden="true">{i + 1}</span>{v.title || "写法 " + (i + 1)}
    </button>)}
  </div>
}

export function VariantPicker({ desk, review }: { desk: Desk; review: Review }) {
  return <>
    {!!review.variants?.length &&
      <VariantButtons options={review.variants} selected={variantIndex(review)}
        disabled={desk.applying} onChoose={index => desk.chooseVariant(review.id, index)} />}
    {review.reason && <p className="variant-reason">{review.reason}</p>}
  </>
}

export function OtherVersions({ review }: { review: Review }) {
  if (!review.variants?.length) return null
  return <div className="other-versions">
    {review.variants.map((v, i) => v.text === review.replacement ? null :
      <details key={i}>
        <summary>{v.title || "写法 " + (i + 1)}</summary>
        {v.reason && <p className="variant-reason">{v.reason}</p>}
        <p className="excerpt">{v.text || "（删除这段文字）"}</p>
      </details>)}
  </div>
}

export function IdeaList({ ideas, choose, remember, stale }: {
  ideas: Idea[]
  stale?: boolean
  choose: (idea: Idea) => void
  remember: (idea: Idea) => void
}) {
  return <ol className="idea-list" aria-label="可选方向">
    {ideas.map((idea, i) => <li key={i}>
      <strong>{idea.title}</strong>
      <p>{idea.detail}</p>
      {!stale && <div className="idea-actions">
        <button type="button" title="放入输入框，确认后再发送" onClick={() => choose(idea)}>沿这个方向继续</button>
        <button type="button" onClick={() => remember(idea)}>存为作者决定</button>
      </div>}
    </li>)}
  </ol>
}

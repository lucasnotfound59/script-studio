import type { ChangeDesc } from "@codemirror/state"
import type { Answer, Frame, RawEdit, Review } from "./types.ts"

// Keep a single anchor and a stable review id for CodeMirror. Only the displayed
// proposal changes. A candidate never supplies coordinates or an independent quote.
export function withVariant(review: Review, index: number): Review {
  const variant = review.variants?.[index]
  if (!variant || variant.text === review.replacement) return review
  return { ...review, title: variant.title, reason: variant.reason, replacement: variant.text }
}

export function variantIndex(review: Review) {
  return Math.max(0, review.variants?.findIndex(v => v.text === review.replacement) ?? 0)
}

// The audit trail and feedback plugins must identify the actual prose chosen.
export function variantId(review: Review, index = variantIndex(review)) {
  return index ? review.id + "-" + index : review.id
}

// Coordinates always use UTF-16 like CodeMirror. Model line numbers are one-based.
// A non-unique quote is never resolved using the cursor's *current* position.
function locate(frame: Frame, edit: RawEdit): Review {
  const { text, selection, version } = frame
  const { alternatives, ...primary } = edit
  const { original, line } = primary
  const review: Review = {
    ...primary, id: crypto.randomUUID(), version, from: 0, to: 0,
    paragraphFrom: 0, paragraphTo: 0, state: "pending"
  }
  if (alternatives?.length) {
    review.variants = [
      { title: edit.title || "写法 1", reason: edit.reason || "", text: edit.replacement },
      ...alternatives
    ]
  }
  function invalid(note: string): Review { return { ...review, state: "invalid", note } }
  if (edit.replacement === original) return invalid("这条建议没有改动。")
  if (!original && text) return invalid("缺少原文，无法定位。")
  let from = -1
  const selected = selection.to > selection.from
  if (selected && text.slice(selection.from, selection.to) === original) {
    from = selection.from
  } else if (!text && !original) {
    from = 0
  } else {
    const lower = selected ? selection.from : 0
    const upper = selected ? selection.to : text.length
    const first = text.indexOf(original, lower)
    if (first < 0 || first + original.length > upper) {
      return invalid(selected ? "与选区原文不符，未应用。" : "未找到完全相同的原文。")
    }
    const next = text.indexOf(original, first + 1)
    if (next < 0 || next + original.length > upper) from = first
    else {
      const lines = text.split("\n")
      if (line < 1 || line > lines.length) return invalid("原文重复，行号无效。")
      const start = lines.slice(0, line - 1).reduce((n, s) => n + s.length + 1, 0)
      const end = start + lines[line - 1].length
      from = text.indexOf(original, Math.max(start, lower))
      const repeat = text.indexOf(original, from + 1)
      if (from < 0 || from > end || from + original.length > upper ||
          (repeat >= 0 && repeat <= end && repeat + original.length <= upper)) {
        return invalid("无法唯一定位这句话，请重新选中。")
      }
    }
  }
  const to = from + original.length
  if (selected && (from < selection.from || to > selection.to)) return invalid("超出选区。")
  const end = text.indexOf("\n", to)
  return {
    ...review, from, to,
    paragraphFrom: from === 0 ? 0 : text.lastIndexOf("\n", from - 1) + 1,
    paragraphTo: end === -1 ? text.length : end
  }
}

export function move(review: Review, change: ChangeDesc, ownBatch = false): Review {
  if (!["pending", "conflict", "accepted"].includes(review.state)) return review
  let conflict = false
  change.iterChangedRanges((a, b) => {
    // Insertion exactly at either end belongs to the paragraph. An earlier
    // change ending at its first character may have removed the line break.
    if (ownBatch) {
      if (a < review.to && b > review.from) conflict = true
    } else if (a <= review.paragraphTo && b >= review.paragraphFrom) conflict = true
  })
  const from = change.mapPos(review.from, 1)
  return {
    ...review,
    state: conflict && review.state === "pending" ? "conflict" : review.state,
    from, to: Math.max(from, change.mapPos(review.to, -1)),
    paragraphFrom: change.mapPos(review.paragraphFrom, -1),
    paragraphTo: change.mapPos(review.paragraphTo, 1)
  }
}

export function reconcile(frame: Frame, answer: Answer, changes: ChangeDesc[], current: string): Review[] {
  const results = answer.edits.map(edit => locate(frame, edit))
  const overlaps = new Set<Review>()
  for (const r of results.filter(item => item.state === "pending")) {
    for (const other of results) {
      if (other !== r && other.state === "pending" &&
          (r.from === other.from || (other.from < r.to && other.to > r.from))) {
        overlaps.add(r)
        overlaps.add(other)
      }
    }
  }
  for (const r of results) {
    if (frame.version !== answer.version) {
      r.state = "invalid"
      r.note = "返回的版本号不一致。"
    } else if (overlaps.has(r)) {
      r.state = "invalid"
      r.note = "同一位置有多条建议，请重新选中。"
    }
  }
  return results.map(initial => {
    const r = changes.reduce((review, change) => move(review, change), initial)
    if (r.state === "pending" && current.slice(r.from, r.to) !== r.original) r.state = "conflict"
    return r
  })
}

export function applicable(review: Review, text: string) {
  return review.state === "pending" && text.slice(review.from, review.to) === review.original &&
    review.from >= 0 && review.to <= text.length
}

import type { BookSearchHit } from "./book-search.ts"
import type { Selection } from "./types.ts"

export const markKinds = ["书签", "待改", "伏笔"] as const
export type MarkKind = typeof markKinds[number]
export type MarkAnchor = BookSearchHit & { repeated?: boolean }
export type WritingMark = MarkAnchor & {
  id: string
  kind: MarkKind
  note: string
  done: boolean
  created: number
  updated: number
}
export type MarksPage = { version: string; items: WritingMark[] }
export const quoteLimit = 2000
export const noteLimit = 1200

export function anchorFor(path: string, text: string, selection: Selection): MarkAnchor {
  let { from, to } = selection
  if (from === to) {
    // With only a caret, mark a short excerpt of the current paragraph.
    const start = from ? text.lastIndexOf("\n", from - 1) + 1 : 0
    const end = text.indexOf("\n", from)
    const limit = end === -1 ? text.length : end
    from = Math.max(start, Math.min(from - 64, limit - 160))
    to = Math.min(limit, from + 160)
    if (/[\uDC00-\uDFFF]/.test(text[from])) from++
    if (/[\uD800-\uDBFF]/.test(text[to - 1])) to--
  }
  if (from < 0 || to > text.length || !text.slice(from, to).trim()) throw new Error("请点进有文字的一段，或先选中想标记的句子。")
  if (to - from > quoteLimit) throw new Error("一次最多标记 2000 个字符，请缩短选区。")
  const quote = text.slice(from, to)
  return {
    path, from, to, text: quote, repeated: text.indexOf(quote) !== from || text.indexOf(quote, from + 1) >= 0,
    before: text.slice(Math.max(0, from - 48), from).replace(/^[\uDC00-\uDFFF]/, ""),
    after: text.slice(to, to + 48).replace(/[\uD800-\uDBFF]$/, "")
  }
}

export function atAnchor(body: string, hit: BookSearchHit): boolean {
  const { from, to, text, before, after } = hit
  return !!text && from >= before.length && to <= body.length && to - from === text.length &&
    body.slice(from, to) === text && body.slice(from - before.length, from) === before &&
    body.slice(to, to + after.length) === after
}

// Reattach a moved quote only if its context disambiguates it. Never pick the
// first or nearest occurrence of a repeated sentence after it changes.
export function findMark(body: string, hit: MarkAnchor): Selection | undefined {
  if (atAnchor(body, hit)) return { from: hit.from, to: hit.to }
  const { before, after, text } = hit
  if (!text) return
  const unique = (needle: string) => {
    const pos = body.indexOf(needle)
    return pos < 0 || body.indexOf(needle, pos + 1) >= 0 ? -1 : pos
  }
  const exact = unique(before + text + after)
  if (exact >= 0) {
    const from = exact + before.length
    return { from, to: from + text.length }
  }
  if (hit.repeated) return
  const from = unique(text)
  if (from < 0) return
  const to = from + text.length
  const left = before.slice(-12), right = after.slice(0, 12)
  if (left && body.slice(Math.max(0, from - left.length), from) === left ||
      right && body.slice(to, to + right.length) === right) return { from, to }
}

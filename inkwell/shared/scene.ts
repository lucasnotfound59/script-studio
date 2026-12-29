import type { Frame, Review, Selection } from "./types.ts"

export type SceneAction = "draft" | "blind" | "audit" | "plan" | "paragraph"
export type SceneSequence = { plans: string[]; prefix: string; original?: string }
export interface SceneTask {
  action: SceneAction
  brief?: string
  work?: string
  range?: Selection
  count?: number
  sequence?: SceneSequence
  clarification?: { request: string; question: string }
}
export interface Option { text: string; effect: string }
export interface Passage extends Selection {
  quote: string
  options: Option[]
}
export interface Point extends Passage { number: number }
export interface SceneResult {
  text: string
  note: string
  points: Point[]
  options: Option[]
  question: string
}
export interface Origin extends Selection {
  original: string
  hash: string
  identity: string
  refs: { path: string; hash: string }[]
  memoryRevision?: string
  prefix: string
}
export interface Scene {
  scene: string
  rev: number
  forkedFrom?: { scene: string; rev: number }
  fromRounds?: {
    scene: string; rev: number; plans: string[]; prefix: string; points?: string[]
    planChoices?: { round: number; choice: string }[]
    compare?: { scene: string; rev: number }
  }
  brief: string
  origin: Origin
  position?: Selection & { hash: string; conflict: boolean }
  references?: Origin["refs"]
  annotation?: { feedback?: string; next?: string }
  choice?: { at: string; action: "keep" | "replace" | "delete" | "compose"; number?: number }
  text: string
  points: Point[]
  local?: Passage
  note: string
  phase: "draft" | "confirmed" | "shelved"
}
export type SceneInfo = Pick<Scene, "scene" | "rev" | "brief" | "phase"> & { time: number; unavailable?: boolean; blind?: boolean; fromRev?: number }
export type SceneRevision = { rev: number } & (
  | { unavailable: true }
  | { unavailable?: false; time: number; phase: Scene["phase"]; blind: boolean; stamp: string }
)
export type SceneTarget = Selection & { kind: "saved" | "selection" | "end" }
export const sceneLimit = 16000

const ordinal = (digit: string) => {
  const value = digit.normalize("NFKC")
  return Number(value) || "一二三四五".indexOf(value) + 1
}

// Only literal, unambiguous references to the visible numbered points. A vague
// endorsement or an out-of-range number never authorizes a replacement.
export function sceneInstruction(input: string) {
  const combined = /^(?:换成|改成|用)\s*第?([①②③一二三123])(?:处)?的第?([①②③一二三123])(?:句|种|版)[，,、\s]*(?:其余|其他)(?:过|通过)[。!！]?$/u.exec(input.trim())
  if (combined) return { kind: "pick" as const, point: ordinal(combined[1]), option: ordinal(combined[2]), approve: true }
  const target = /^第?\s*([①②③一二三123])\s*处[，,:：\s]*(.+)$/su.exec(input.trim())
  if (!target) return
  const point = ordinal(target[1])
  const choice = /^(?:换成|用|选|改为)\s*第?\s*([①②③一二三123])\s*(?:句|种|版)?[，,、\s]*(其余过|其他过|其余通过)?[。！!]?$/u.exec(target[2])
  if (choice) return { kind: "pick" as const, point, option: ordinal(choice[1]), approve: !!choice[2] }
  if (/^(?:改|换|写|再|让|试|更|加|删|调整|润色|收|少|多|给)/.test(target[2]))
    return { kind: "revise" as const, point, prompt: target[2] }
}

export function passageAt(text: string, range: Selection) {
  const { from, to } = range
  if (from < 0 || to <= from || to > text.length || !Number.isInteger(from) || !Number.isInteger(to) ||
      /[\uDC00-\uDFFF]/.test(text[from]) || /[\uDC00-\uDFFF]/.test(text[to])) throw new Error("请在试读稿中重新选择完整文字。")
  const quote = text.slice(from, to)
  if (!quote.trim()) throw new Error("请选中有文字的段落。")
  return { from, to, quote }
}

// Never use replace() on the author's prose. Offsets are UTF-16, just like CodeMirror.
export function replacePassage(sheet: Scene, target: Pick<Passage, "quote" | "from" | "to">, text: string): Scene {
  if (sheet.phase !== "draft" || passageAt(sheet.text, target).quote !== target.quote)
    throw new Error("试读稿已经变化，请重新选取。")
  if (sheet.local && (sheet.local.from !== target.from || sheet.local.to !== target.to))
    throw new Error("请先处理当前盲选。")
  const locked = sheet.fromRounds?.prefix.length ?? 0
  if (target.from < locked) throw new Error("已选前文按原样保留。请回到逐段记录调整。")
  const next = sheet.text.slice(0, target.from) + text + sheet.text.slice(target.to)
  if (!next.slice(locked).trim()) throw new Error("不能清空整场。想放弃试读稿，请点「搁置」。")
  if (next.length > sceneLimit) throw new Error("工作稿过长，请缩短这一段。")
  const diff = text.length - target.quote.length
  const points = sheet.points.filter(p => p.to <= target.from || p.from >= target.to)
    .map(p => p.from >= target.to ? { ...p, from: p.from + diff, to: p.to + diff } : p)
  return { ...sheet, text: next, local: undefined, points }
}

export function chapterAnchor(frame: Frame, origin: Origin): Review {
  const { from, to, original } = origin
  const end = frame.text.indexOf("\n", to)
  const valid = from >= 0 && to <= frame.text.length && frame.text.slice(from, to) === original &&
    (original !== "" || from === frame.text.length)
  return {
    id: crypto.randomUUID(), version: frame.version, line: frame.text.slice(0, from).split("\n").length,
    original, replacement: "", state: valid ? "pending" : "conflict", from, to,
    paragraphFrom: from === 0 ? 0 : frame.text.lastIndexOf("\n", from - 1) + 1,
    paragraphTo: end === -1 ? frame.text.length : end
  }
}

export function scenePrefix(text: string) {
  return !text || text.endsWith("\n\n") ? "" : text.endsWith("\n") ? "\n" : "\n\n"
}

// An unchanged chapter can reuse the exact archived range. After a change the
// author must select the original verbatim, or explicitly choose the new end.
export function savedSceneTarget(sheet: Scene, text: string, hash: string): SceneTarget | undefined {
  const position = sheet.position ?? sheet.origin
  const { from, to } = position
  if (sheet.position?.conflict || position.hash !== hash || to > text.length ||
      text.slice(from, to) !== sheet.origin.original || (from === to && to !== text.length)) return
  return { from, to, kind: "saved" }
}

export function confirmsScene(text: string) {
  return /^(?:过|这场就这样|整场通过)[。！!]?$/u.test(text.trim())
}

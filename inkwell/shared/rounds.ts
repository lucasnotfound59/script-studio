import { passageAt, sceneLimit, scenePrefix, type Option, type Origin, type Scene, type SceneResult } from "./scene.ts"
import type { Selection } from "./types.ts"

// The portable part of a round is the fiction-cowrite scene.py JSON format.
// Chapter anchors, file versions and presentation flags stay outside state.
export type RoundKind = "plan" | "prose"
export type SkillChoice = {
  kind: RoundKind; round: number; choice: string; text: string; focus?: string
}
export type SkillPending = {
  kind: RoundKind; focus: string; options: Record<string, Option>
  original?: string; draft?: string; points?: string[]; local?: Record<string, string>; source_round?: number
}
export type SkillState = {
  scene: string; rev: number; brief: string; confirmed: SkillChoice[]; pending: SkillPending | null; next?: string
}
export type SourceStamp = { scene: string; rev: number; stamp: string }
export type RoundMeta = {
  path: string; origin: Origin; position?: Scene["position"]; references?: Origin["refs"]
  split?: boolean; source?: SourceStamp; purpose?: "parallel" | "continue"
  // An imported Inkwell trial can already carry the exact newline(s) used
  // to connect a previously selected passage to its pending continuation.
  joinedAfter?: number
}
export type RoundRecord = {
  state: SkillState; action: string; feedback?: string; stamp: string; time: number
  meta?: RoundMeta
}
export type RoundSummary = { scene: string; rev: number; time: number; brief?: string; status?: string }
export type RoundOperation =
  | { op: "offer"; kind: RoundKind; focus: string; options: Option[]; retry?: boolean }
  | { op: "resolve"; choice: string; text?: string }
  | { op: "direct"; kind: RoundKind; text: string }
  | { op: "rewind"; keep: number }

export function sourceOf({ state, stamp }: RoundRecord): SourceStamp {
  return { scene: state.scene, rev: state.rev, stamp }
}

export function roundNumber(key: string | number) {
  const n = Number(key)
  return Number.isInteger(n) && n >= 1 && n <= 20 ? String.fromCodePoint(0x2460 + n - 1) : String(key)
}

export function numberedChoice(input: string) {
  const m = /^(?:(?:我)?(?:选|用|就用|采用)\s*)?第?([1-9]\d?|[一二三四五])(?:句|种|版|个)?[。!！]?$/.exec(input.normalize("NFKC").trim())
  if (m) return String(Number(m[1]) || "一二三四五".indexOf(m[1]) + 1)
}

export function roundStatus(state: SkillState) {
  const p = state.pending
  if (!p) return state.confirmed.length ? "待续写" : "待开始"
  if (p.kind === "plan") return "待选构思"
  if (p.local) return "待选局部"
  return p.draft ? "待试读" : "待选段落"
}

// Line breaks between source paragraphs belong to the manuscript. Do not
// normalize the author's indentation, full-width spaces or blank lines.
export function paragraphs(text: string) {
  const result: { from: number; to: number; text: string }[] = []
  for (const match of text.matchAll(/[^\n]+/g)) {
    if (match[0].trim()) result.push({ from: match.index, to: match.index + match[0].length, text: match[0] })
  }
  return result
}

export function roundText(state: SkillState, meta?: RoundMeta) {
  const plans: string[] = []
  const prose: SkillChoice[] = []
  for (const row of state.confirmed) {
    if (row.kind === "plan") plans.push(row.text)
    else prose.push(row)
  }
  const source = meta?.split ? meta.origin.original : ""
  const lines = paragraphs(source)
  const cursor = Math.min(prose.length, lines.length)
  const remaining = lines.length - cursor
  let prefix = ""
  let previous = -1
  for (const [i, row] of prose.entries()) {
    if (row.choice === "delete") continue
    if (i < lines.length) {
      // The separator just before a surviving paragraph is kept verbatim.
      prefix += previous < 0 ? source.slice(0, lines[0].from) : source.slice(lines[i - 1].to, lines[i].from)
      previous = i
    } else if (meta?.joinedAfter !== i) prefix += scenePrefix(prefix)
    prefix += row.text
    if (prefix.length > sceneLimit) throw new Error("这场超过 1.6 万字符，请从已选记录分场。")
  }
  const original = lines[cursor]?.text
  const tail = remaining ? source.slice(lines[cursor].from) : ""
  const suffix = lines.length && !remaining && previous >= 0 && prose.length <= lines.length ?
    source.slice(lines.at(-1)!.to) : ""
  const joiner = remaining ? (previous < 0 ? source.slice(0, lines[0].from) :
    source.slice(lines[cursor - 1].to, lines[cursor].from)) :
    meta?.joinedAfter === prose.length ? "" : scenePrefix(prefix + suffix)
  return { plans, prefix: prefix + suffix, original, tail, joiner, remaining, count: prose.length,
    total: lines.length, assembled: prefix + (remaining ? joiner + tail : suffix) }
}

// Build the next immutable state on the server. The client can name an option,
// but a selection can only resolve to the original saved bytes of that option.
export function advanceRound(state: SkillState, meta: RoundMeta, op: RoundOperation, next?: string): SkillState {
  const p = state.pending
  const confirmed = state.confirmed.slice()
  const result = { ...state, rev: state.rev + 1, confirmed, pending: null } as SkillState
  if (next?.trim()) result.next = next
  else delete result.next
  if (op.op === "rewind") {
    if (!Number.isInteger(op.keep) || op.keep < 0 || op.keep >= confirmed.length)
      throw new Error("请先核对要保留的决定。")
    result.confirmed = confirmed.slice(0, op.keep)
    return result
  }
  if (op.op === "offer") {
    if (p ? !op.retry || p.kind !== op.kind || p.draft : op.retry) throw new Error("请先处理本轮选择。")
    const original = p?.original ?? roundText(state, meta).original
    const prior = new Set([...(p ? Object.values(p.options).map(o => o.text.trim()) : []), "", original?.trim()])
    const options: Record<string, Option> = {}
    for (const item of op.options) {
      const key = item.text.trim()
      if (prior.has(key) || !item.effect.trim()) continue
      prior.add(key)
      options[String(Object.keys(options).length + 1)] = item
    }
    if (Object.keys(options).length < 2) throw new Error("不同的新写法不足两种。本轮已保留，请换个方向再试。")
    result.pending = { kind: op.kind, focus: op.focus, options,
      ...(op.kind === "prose" && original !== undefined && { original }) }
    return result
  }
  if (op.op === "direct") {
    if (p) throw new Error("还有待选内容，请先明确取舍。")
    if (!op.text.trim()) throw new Error("要写下的内容不能为空。")
    confirmed.push({ kind: op.kind, choice: "author", text: op.text, round: result.rev })
  } else {
    if (!p) throw new Error("这一轮已处理，请刷新核对。")
    const { choice } = op
    if (choice === "retry") return result
    let text: string | undefined
    if (choice === "author" || choice === "merge") text = op.text
    else if (op.text !== undefined) throw new Error("选用原句时不能附带修改。")
    else if (choice === "original") text = p.original
    else if (choice === "delete" && p.original && p.kind === "prose") text = ""
    else if (choice === "accept" && p.draft && !p.local) text = p.draft
    else if (/^[1-9]\d?$/.test(choice)) text = p.options[choice]?.text
    if (text === undefined || (choice !== "delete" && !text.trim())) throw new Error("本轮没有这项选择。")
    confirmed.push({ kind: p.kind, round: state.rev, choice, text, ...(choice === "delete" && { focus: p.focus }) })
  }
  const assembled = roundText(result, meta)
  if (assembled.prefix.length > sceneLimit || assembled.plans.length > 256 || assembled.plans.join("").length > sceneLimit)
    throw new Error("本场内容过长，先整理成一场再继续。")
  return result
}

// A trial is a separate editable branch. User-selected prefix, selection
// separators and imported numbering never have to be regenerated by a model.
export function trialFromRounds(state: SkillState, meta: RoundMeta, result?: SceneResult, localRange?: Selection): Scene {
  const p = state.pending
  if (p?.kind === "plan") throw new Error("请先处理待定构思。")
  if (p && !p.draft && !result) throw new Error("请先选定这一段。")
  if (result && p?.draft) throw new Error("待选的整场稿已存在，请先打开核对。")
  const body = roundText(state, meta)
  const draft = result?.text ?? p?.draft
  const prefix = draft ? body.prefix + body.joiner : ""
  const text = draft ? prefix + draft : body.assembled
  if (!text.trim() || (!draft && !body.count)) throw new Error("还没有可拼成试读稿的正文。")
  if (text.length > sceneLimit) throw new Error("试读稿超过 1.6 万字符，请分成几场。")
  const local = p?.local
  if (local && (!localRange || !p.draft)) throw new Error("请在当轮试读稿里圈出要替换的原句，再恢复盲选。")
  const span = local && localRange && p.draft ? passageAt(p.draft, localRange) : undefined
  return {
    scene: "", rev: 0, phase: "draft", brief: state.brief, origin: meta.origin,
    references: meta.references, position: meta.position, text,
    note: result?.note ?? "", fromRounds: { scene: state.scene, rev: state.rev, prefix, plans: body.plans, points: p?.points,
      planChoices: state.confirmed.filter(row => row.kind === "plan").map(({ round, choice }) => ({ round, choice })),
      ...(meta.purpose === "parallel" && meta.source && { compare: { scene: meta.source.scene, rev: meta.source.rev } }) },
    points: (result?.points || []).map(point => ({ ...point, from: point.from + prefix.length, to: point.to + prefix.length })),
    ...(span && local && { local: { from: prefix.length + span.from, to: prefix.length + span.to, quote: span.quote,
      options: Object.values(local).map(text => ({ text, effect: "原记录未附说明。" })) } })
  }
}

export function handoffNote(book: string, path: string, state: SkillState) {
  return [book, path, state.scene, "第 " + state.rev + " 轮", roundStatus(state),
    state.pending?.focus, state.next].filter(Boolean).join(" · ")
}

import type { Scene } from "./scene.ts"

export const questions = ["读起来更自然", "更像自己的作品", "更能激发新想法", "愿意长期投入这样的精力"] as const
export const responses = ["甲稿", "乙稿", "一样", "都不选", "未定"] as const
export type Impressions = Partial<Record<typeof questions[number], typeof responses[number]>>
export type ReadingNotes = { premise: string; differences: string; impression: string; reflection: string }
type Entry = Pick<Scene, "scene" | "rev" | "text"> & { source: string }
export type Comparison = { pair: [Entry, Entry]; differentContext: boolean }
export const limits = "你可能记得写过的句子，两稿也可能共用上下文。这次感受只供复盘，不会影响正文或写作偏好。"

function entry({ scene, rev, text, fromRounds }: Scene, source: string): Entry {
  // A record may contain a plan, paragraphs, or an imported whole draft.
  // Do not infer the author's workflow from the presence of a record alone.
  return { scene, rev, text, source: fromRounds ? source + " · 来自共写记录" : source }
}

function contextKey({ origin, references, brief, fromRounds }: Scene) {
  return JSON.stringify([brief, origin.hash, origin.identity, origin.from, origin.to, origin.memoryRevision,
    fromRounds?.plans ?? [], fromRounds?.prefix ?? "",
    (references ?? origin.refs).map(r => [r.path, r.hash]).sort()])
}

// Called once on Start. The visible text stays tied to its frozen revision
// even if a different window writes another round during this reading.
export function startComparison(first: Scene, second: Scene, swap?: boolean): Comparison {
  if (first.scene === second.scene && first.rev === second.rev) throw new Error("请选择不同的两份稿。")
  if (first.text === second.text) throw new Error("这两轮正文相同。请换一份文字有变化的稿子。")
  const a = entry(first, "第一份")
  const b = entry(second, "第二份")
  const reverse = swap ?? (crypto.getRandomValues(new Uint8Array(1))[0] < 128)
  return { pair: reverse ? [b, a] : [a, b], differentContext: contextKey(first) !== contextKey(second) }
}

export const contextWarning = "两稿的要求、原文范围或参考资料有变化。请把这些差异也考虑在内。"

// Deliberate allowlist. Never export chapter text, prompts, other options,
// attachments, or any assumptions about why the author picked a version.
export function comparisonReport(reading: Comparison, votes: Impressions, notes: ReadingNotes) {
  if (!questions.some(q => votes[q])) throw new Error("请先记录一项感受，也可以选「未定」。")
  return [
    "同场盲读 · 本次复盘",
    ...reading.pair.map((source, i) => (i ? "乙稿" : "甲稿") + "　" + source.source + " · 第 " + source.rev + " 轮 · " + source.scene),
    "",
    ...questions.map(q => q + "　" + (votes[q] ?? "未定")),
    ...(notes.premise ? ["", "共同前提", notes.premise] : []),
    ...(notes.differences ? ["", "差异备注", notes.differences] : []),
    ...(notes.impression ? ["", "盲读随记", notes.impression] : []),
    ...(notes.reflection ? ["", "揭晓后补充", notes.reflection] : []),
    "",
    ...(reading.differentContext ? [contextWarning] : []),
    limits, ""
  ].join("\n")
}

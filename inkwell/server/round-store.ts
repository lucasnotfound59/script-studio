import { randomUUID } from "node:crypto"
import { z } from "zod"
import { hash, Problem, type Book } from "./files.ts"
import { writingGate } from "./rules.ts"
import { dependenciesValid } from "./memory/context.ts"
import type { MemoryHub } from "./memory/hub.ts"
import { sceneArchive, sceneOrigin, scenePosition } from "./scene-store.ts"
import { appendSkillFile, listSkillFiles, readSkillFile } from "./skill-files.ts"
import { passageAt, savedSceneTarget, sceneLimit, scenePrefix, type Scene } from "../shared/scene.ts"
import { advanceRound, roundStatus, roundText, type RoundMeta, type RoundRecord,
  type RoundSummary, type SkillState } from "../shared/rounds.ts"
import type { Mode } from "../shared/types.ts"

const rev = z.int().min(1).max(99999999)
const scene = z.string().min(1).max(240)
const source = z.strictObject({ scene, rev, stamp: z.string().regex(/^[0-9a-f]{64}$/) })
const metaSchema = z.strictObject({
  path: z.string().min(1).max(1000), origin: sceneOrigin, position: scenePosition.optional(),
  purpose: z.enum(["parallel", "continue"]).optional(),
  joinedAfter: z.int().positive().max(5000).optional(),
  references: sceneOrigin.shape.refs.optional(), split: z.boolean().optional(), source: source.optional()
})
const malformed = /[\0\uD800-\uDFFF]/u
const text = (size = sceneLimit) => z.string().max(size).refine(t => !!t.trim() && !malformed.test(t))
const kind = z.enum(["plan", "prose"])
const changeSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("offer"), kind, focus: text(8000), retry: z.boolean().optional(),
    options: z.array(z.strictObject({ text: text(), effect: text(600) })).min(2).max(5) }),
  z.strictObject({ op: z.literal("resolve"), choice: text(16), text: text().optional() }),
  z.strictObject({ op: z.literal("direct"), kind, text: text() }),
  z.strictObject({ op: z.literal("rewind"), keep: z.int().min(0).max(5000) })
])
const prefix = (path: string) => "cw-" + hash(path).slice(0, 16) + "-"
const stale = () => new Problem("这场已在别处更新。请先复制未保存的内容，再打开最新一轮。", 409)
const isOurs = (name: string, path: string) => name.startsWith(prefix(path)) && /^[a-f0-9-]{36}$/.test(name.slice(prefix(path).length))

function read(book: Book, path: string, id: string, version?: number): RoundRecord {
  const { record, ...view } = readSkillFile(book, id, version)
  // Only the app's own branch may resume in-place. If scene.py later advances
  // it, the new head lacks the editor binding and must be adopted explicitly.
  const meta = isOurs(id, path) && metaSchema.safeParse(record.workshop)
  if (meta && meta.success && meta.data.path === path) return { ...view, meta: meta.data }
  return view
}

function snapshot(book: Book, path: string, ref: unknown) {
  const expected = source.parse(ref)
  const current = read(book, path, expected.scene)
  if (!current.meta || current.state.rev !== expected.rev || current.stamp !== expected.stamp) throw stale()
  return { ...current, meta: current.meta }
}

function validateMeta(book: Book, meta: RoundMeta, identity: string, memoryRevision?: string) {
  const { origin: original, position } = meta
  if (malformed.test(original.original) || original.to - original.from !== original.original.length ||
      (original.original && original.prefix) || (position && !position.conflict && position.to - position.from !== original.original.length))
    throw new Problem("共写定位无效，请核对原文。")
  if (original.identity !== identity || (original.memoryRevision && original.memoryRevision !== memoryRevision) ||
      !dependenciesValid(book, meta.references ?? original.refs))
    throw new Problem("必读资料、引用或作者决定有变化。可以查看之前的轮次，核对后再另存接续。", 409)
}

function validSize(state: SkillState, meta: RoundMeta) {
  try {
    const body = roundText(state, meta)
    if (state.brief.length > 8000 || body.prefix.length > sceneLimit || body.plans.length > 256 ||
        body.plans.join("").length > sceneLimit || (state.pending?.draft?.length ?? 0) > sceneLimit ||
        (state.pending?.original?.length ?? 0) > sceneLimit ||
        Object.values(state.pending?.local ?? {}).some(t => t.length > sceneLimit) ||
        state.pending?.points?.some(t => t.length > sceneLimit) ||
        Object.values(state.pending?.options ?? {}).some(o => o.text.length > sceneLimit)) throw new Error()
  } catch { throw new Problem("原记录较长，可只读查看和复制。请分成较短的场景再接续。") }
}

// Source records remain immutable. A copy binds the author's explicitly chosen
// chapter/selection, never a path or instruction embedded in an imported file.
export async function roundArchive(book: Book, path: string, mode: Mode, data: Record<string, unknown>, memory?: MemoryHub) {
  if (mode !== "novel" || book.info.studio) throw new Problem("逐段共写仅用于小说正文。")
  const op = z.enum(["list", "files", "read", "adopt", "change", "check", "derive"]).parse(data.op)
  const writing = op === "change" || op === "check" || op === "derive"
  const revision = writing && memory && !memory.isDeferred(book) ? await memory.call<string>(book, "revision") : undefined
  const gate = await writingGate(book, path, mode)
  const chapter = book.read(path)
  if (gate.stage !== "小说正文" || chapter.readOnly) throw new Problem("请先打开小说正文。")
  if (op === "files") return listSkillFiles(book)
  if (op === "list") {
    const result: RoundSummary[] = []
    for (const item of listSkillFiles(book)) {
      if (!isOurs(item.scene, path)) continue
      try {
        const { state, meta } = read(book, path, item.scene)
        if (meta) result.push({ ...item, brief: state.brief.slice(0, 96), status: roundStatus(state) })
        else result.push(item)
      } catch { result.push(item) }
    }
    return result
  }
  if (op === "read") return read(book, path, scene.parse(data.scene), rev.optional().parse(data.rev))
  if (!gate.open) throw new Problem("请先核读本章必读资料。", 409)
  if (op === "derive") {
    const ref = source.parse(data.ref)
    const purpose = z.enum(["parallel", "continue"]).parse(data.purpose)
    const sheet = await sceneArchive(book, path, mode, { op: "read", scene: ref.scene }) as Scene
    const file = readSkillFile(book, ref.scene)
    if (file.state.rev !== ref.rev || ref.rev !== sheet.rev || hash(JSON.stringify(sheet)) !== ref.stamp ||
        sheet.local || sheet.phase === "shelved") throw stale()
    const original = sheet.origin.original
    if (purpose === "continue" && (sheet.phase !== "confirmed" || original))
      throw new Problem("请先通过章末的整场工作稿，或先把选段送审。")
    const live = book.read(path)
    if (live.hash !== chapter.hash || !savedSceneTarget(sheet, live.text, hash(live.text)))
      throw new Problem("上次的原稿位置已经变化，请先核对正文。", 409)
    const id = prefix(path) + randomUUID()
    const meta: RoundMeta = {
      path, purpose, source: { ...ref, stamp: file.stamp }, origin: sheet.origin,
      position: sheet.position, references: sheet.references, split: purpose === "parallel" && !!original
    }
    validateMeta(book, meta, gate.identity, revision)
    const state: SkillState = { scene: id, rev: 1, confirmed: [], pending: null,
      brief: purpose === "parallel" ? sheet.brief : "从上一场已通过的结尾接写。原稿尚未送审，交稿时连同前一场一起核对。" }
    if (purpose === "continue")
      state.confirmed.push({ kind: "prose", round: sheet.rev, choice: "accept", text: sheet.text })
    // A parallel trial gets the premise but not the control draft, any
    // alternates, or their effects. The author initiates each subsequent turn.
    validSize(state, meta)
    appendSkillFile(book, id, 0, { state, action: "start", workshop: meta })
    return read(book, path, id)
  }
  if (op === "adopt") {
    const ref = source.parse(data.ref)
    const current = readSkillFile(book, ref.scene)
    const selected = current.state.rev === ref.rev ? current : readSkillFile(book, ref.scene, ref.rev)
    if (current.state.rev !== rev.parse(data.head) || ref.stamp !== selected.stamp) throw stale()
    const { from, to, hash: expected } = scenePosition.omit({ conflict: true }).parse(data.target)
    const original = chapter.text.slice(from, to)
    const old = metaSchema.safeParse(selected.record.workshop)
    const priorTrial = z.object({ sheet: z.object({
      fromRounds: z.object({ prefix: z.string().max(sceneLimit) }) }) }).safeParse(selected.record.inkwell)
    const split = old.success && old.data.split ? old.data : undefined
    const pending = selected.state.pending?.original
    const required = split?.origin.original || pending
    if (expected !== hash(chapter.text) || from > to || to > chapter.text.length ||
        (from === to ? from !== chapter.text.length : !original.trim() || original.length > sceneLimit ||
        (required && original !== required)))
      throw new Problem("请重新核对章末或原文选区。", 409)
    const id = prefix(path) + randomUUID()
    if (from !== to) {
      try { passageAt(chapter.text, { from, to }) }
      catch { throw new Problem("请完整选择要接续的原文。", 409) }
    }
    const state = { ...selected.state, scene: id, rev: 1 }
    const meta: RoundMeta = { path, source: ref, origin: {
      from, to, hash: expected, original, identity: gate.identity, refs: [], prefix: original ? "" : scenePrefix(chapter.text)
    } }
    if (old.success && old.data.joinedAfter) meta.joinedAfter = old.data.joinedAfter
    if (priorTrial.success && priorTrial.data.sheet.fromRounds.prefix &&
        state.confirmed.find(row => row.kind === "prose")?.text === priorTrial.data.sheet.fromRounds.prefix)
      meta.joinedAfter = 1
    // Preserve the original paragraph boundaries only when the very same
    // manuscript range is explicitly rebound. Never infer them from a brief.
    if (split && original) {
      if (pending && roundText(state, split).original !== pending) throw new Problem("待选原段与手稿不符，请核对。", 409)
      meta.split = true
    }
    validSize(state, meta)
    appendSkillFile(book, id, 0, { state, action: "start", workshop: meta })
    return read(book, path, id)
  }

  const previous = data.ref ? snapshot(book, path, data.ref) : undefined
  if (op === "check") {
    if (!previous) throw stale()
    validateMeta(book, previous.meta, gate.identity, revision)
    return { valid: true }
  }
  const operation = changeSchema.parse(data.change)
  const next = text(1000).optional().parse(data.next)
  const feedback = text(2000).optional().parse(data.feedback)
  const start = previous ? undefined : z.strictObject({ brief: text(8000), origin: sceneOrigin }).parse(data.start)
  if (previous && data.start || !previous && operation.op !== "offer" && operation.op !== "direct") throw stale()
  const base = previous?.state ?? {
    scene: prefix(path) + randomUUID(), rev: 1, brief: start!.brief, confirmed: [], pending: null
  }
  const meta: RoundMeta = previous ? { ...previous.meta } :
    { path, origin: start!.origin, split: !!start!.origin.original }
  if (data.position !== undefined) {
    const position = scenePosition.parse(data.position)
    if (meta.position?.conflict && !position.conflict) throw stale()
    meta.position = position
  }
  if (operation.op === "offer") {
    const trace = sceneOrigin.shape.refs.optional().parse(data.references) ?? []
    const refs = new Map((meta.references ?? meta.origin.refs).map(s => [s.path, s]))
    for (const item of trace) {
      if (refs.has(item.path) && refs.get(item.path)!.hash !== item.hash) throw stale()
      refs.set(item.path, item)
    }
    meta.references = sceneOrigin.shape.refs.parse([...refs.values()])
    const stamp = sceneOrigin.shape.memoryRevision.parse(data.memoryRevision)
    if (stamp && !meta.origin.memoryRevision) meta.origin = { ...meta.origin, memoryRevision: stamp }
  }
  validateMeta(book, meta, gate.identity, revision)
  let state: SkillState
  try { state = advanceRound(base, meta, operation, next) }
  catch (e) { throw new Problem(e instanceof Error ? e.message : "本轮未保存，请重新核对。") }
  if (operation.op === "rewind" && meta.joinedAfter &&
      state.confirmed.filter(row => row.kind === "prose").length < meta.joinedAfter) delete meta.joinedAfter
  validSize(state, meta)
  if (!previous) appendSkillFile(book, base.scene, 0, { state: base, action: "start", workshop: meta })
  appendSkillFile(book, base.scene, base.rev, { state, action: operation.op, feedback, workshop: meta })
  return read(book, path, base.scene)
}

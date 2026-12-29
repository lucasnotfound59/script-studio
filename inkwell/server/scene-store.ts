import { randomUUID } from "node:crypto"
import { linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { hash, Problem, type Book } from "./files.ts"
import { writingGate } from "./rules.ts"
import type { MemoryHub } from "./memory/hub.ts"
import { dependenciesValid } from "./memory/context.ts"
import { maxChars, type Mode } from "../shared/types.ts"
import { passageAt, savedSceneTarget, sceneLimit, scenePrefix, type Scene, type SceneInfo, type SceneRevision } from "../shared/scene.ts"

const digest = z.string().regex(/^[a-f0-9]{64}$/)
const source = z.strictObject({ path: z.string().max(1000), hash: digest })
const offset = z.int().min(0).max(maxChars)
const revision = z.int().min(2).max(99999999)
const target = z.strictObject({ kind: z.enum(["saved", "selection", "end"]), from: offset, to: offset, hash: digest })
const prose = z.string().min(1).max(sceneLimit).refine(t => !!t.trim() && !t.includes("\0"))
const options = z.array(z.strictObject({ text: prose, effect: z.string().min(1).max(600) })).min(1).max(99)
const passage = z.strictObject({ from: offset, to: offset, quote: prose, options })
export const sceneOrigin = z.strictObject({ from: offset, to: offset, original: z.string().max(sceneLimit),
  prefix: z.enum(["", "\n", "\n\n"]), hash: digest, identity: digest,
  refs: z.array(source).max(250), memoryRevision: z.string().max(256).optional() })
export const scenePosition = z.strictObject({ from: offset, to: offset, hash: digest, conflict: z.boolean() })
const schema = z.strictObject({
  scene: z.string().max(80), rev: z.int().min(0).max(99999999), brief: z.string().min(1).max(8000),
  forkedFrom: z.strictObject({ scene: z.string().max(80), rev: revision }).optional(),
  fromRounds: z.strictObject({ scene: z.string().min(1).max(80), rev: z.int().positive(),
    planChoices: z.array(z.strictObject({ round: z.int().positive(), choice: z.string().regex(/^(?:[1-9]\d?|author|merge|original)$/) })).max(256).optional(),
    compare: z.strictObject({ scene: z.string().max(80), rev: revision }).optional(),
    prefix: z.string().max(sceneLimit), plans: z.array(prose).max(256), points: z.array(prose).max(100).optional() }).optional(),
  origin: sceneOrigin,
  position: scenePosition.optional(),
  references: z.array(source).max(250).optional(),
  annotation: z.strictObject({
    feedback: z.string().max(2000).refine(t => !!t.trim()).optional(),
    next: z.string().max(1000).refine(t => !!t.trim()).optional()
  }).optional(),
  choice: z.strictObject({ at: prose, action: z.enum(["keep", "replace", "delete", "compose"]),
    number: z.int().min(1).max(99).optional() }).optional(),
  text: prose, note: z.string().max(2600), phase: z.enum(["draft", "confirmed", "shelved"]),
  points: z.array(passage.extend({ number: z.int().min(1).max(3) })).max(3),
  local: passage.optional()
})

function checked(value: unknown): Scene {
  const s = schema.parse(value)
  if (s.fromRounds?.prefix && (!s.text.startsWith(s.fromRounds.prefix) || !s.text.slice(s.fromRounds.prefix.length).trim()))
    throw new Problem("已定开头不能被续写改动。要重选请回到逐段记录。")
  if (s.origin.to - s.origin.from !== s.origin.original.length || s.origin.original && s.origin.prefix)
    throw new Problem("场景原文定位无效。")
  if (s.position && !s.position.conflict && s.position.to - s.position.from !== s.origin.original.length)
    throw new Problem("场景最新定位无效。")
  if (s.phase === "confirmed" && s.position?.conflict) throw new Problem("原文有冲突，请先核对两版。", 409)
  if (s.local && (s.local.options.length < 2 || s.phase === "confirmed")) throw new Problem("请先完成本轮盲选。")
  if (new Set(s.points.map(p => p.number)).size !== s.points.length) throw new Problem("场景位置编号重复。")
  for (const p of [...s.points, ...(s.local ? [s.local] : [])]) {
    if (p.from < (s.fromRounds?.prefix.length ?? 0) || passageAt(s.text, p).quote !== p.quote ||
        new Set(p.options.map(o => o.text.trim())).size !== p.options.length)
      throw new Problem("场景中的位置或候选已经变化。")
  }
  return s
}

function folder(root: string, name: string, create: boolean) {
  const path = join(root, name)
  if (create && !lstatSync(path, { throwIfNoEntry: false })) {
    try { mkdirSync(path, { mode: 0o700 }) }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e }
  }
  const st = lstatSync(path, { throwIfNoEntry: false })
  if (!st) return
  if (!st.isDirectory() || st.isSymbolicLink() || realpathSync(path) !== path)
    throw new Problem("共写存档必须使用作品内的普通目录。")
  return path
}

const filename = (rev: number) => String(rev).padStart(8, "0") + ".json"
const conflict = () => new Problem("另一处已更新本场。请先复制手中的文字，再从场景记录中打开最新版本。", 409)
const series = (path: string) => "iw-" + hash(path).slice(0, 16) + "-"

function rounds(directory: string, scene: string) {
  const dir = folder(directory, scene, false)
  if (!dir) throw conflict()
  // The skill's first checkpoint only marks the start and contains no prose.
  const names = readdirSync(dir).filter(n => /^\d{8}\.json$/.test(n) && n >= filename(2)).sort().reverse()
  return { dir, names }
}

function loadAt(dir: string, scene: string, path: string, name: string) {
  const file = join(dir, name)
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat?.isFile() || stat.size > 5_000_000 || realpathSync(file) !== file) throw new Problem("存档文件异常，未读取。")
  const data = JSON.parse(readFileSync(file, "utf8"))
  const sheet = checked(data.inkwell?.sheet)
  if (data.inkwell.path !== path || sheet.scene !== scene || filename(sheet.rev) !== name ||
      data.state?.scene !== scene || data.state?.rev !== sheet.rev) throw conflict()
  return { sheet, time: stat.mtimeMs, stamp: hash(JSON.stringify(sheet)) }
}

function load(directory: string, scene: string, path: string) {
  const { dir, names } = rounds(directory, scene)
  if (!names.length) throw conflict()
  return loadAt(dir, scene, path, names[0])
}

function history(directory: string, scene: string, path: string): SceneRevision[] {
  const { dir, names } = rounds(directory, scene)
  return names.map(name => {
    try {
      const { sheet, time, stamp } = loadAt(dir, scene, path, name)
      return { rev: sheet.rev, time, phase: sheet.phase, blind: !!sheet.local, stamp }
    } catch {
      // A broken checkpoint is visible, but must not hide an earlier valid draft.
      return { rev: Number(name.slice(0, 8)), unavailable: true }
    }
  })
}

function fork(sheet: Scene, text: string, location: unknown): Scene {
  const { from, to, kind, hash: expected } = target.parse(location)
  const { original } = sheet.origin
  const current = hash(text)
  const saved = savedSceneTarget(sheet, text, current)
  const valid = kind === "saved" ? saved?.from === from && saved.to === to :
    kind === "end" ? original === "" && from === text.length && to === from :
    original !== "" && to <= text.length && text.slice(from, to) === original
  if (expected !== current || !valid)
    throw new Problem("正文或选区已变化，请重新核对位置。", 409)
  return checked({
    ...sheet, scene: "", rev: 0, phase: "draft", choice: undefined, annotation: undefined,
    forkedFrom: { scene: sheet.scene, rev: sheet.rev },
    origin: { ...sheet.origin, from, to, hash: current, prefix: original ? "" : scenePrefix(text) },
    position: { from, to, hash: current, conflict: false }
  })
}

// Compatible with the skill's 'show' command. Extra UI metadata stays outside state.
function checkpoint(path: string, sheet: Scene, start: boolean) {
  const { scene, rev, brief, phase, points, local, origin, text } = sheet
  const lead = sheet.fromRounds?.prefix ?? ""
  const draft = text.slice(lead.length)
  const pending = phase === "draft" && !start ? {
    kind: "prose", focus: path, draft, options: {},
    ...(origin.original && { original: origin.original }),
    points: [...(sheet.fromRounds?.points ?? []), ...points.map(p => p.number + "｜" + p.quote + "｜" + p.options.map(o => o.text + "（" + o.effect + "）").join(" / "))],
    ...(local && { local: Object.fromEntries(local.options.map((o, i) => [i + 1, o.text])) })
  } : null
  const confirmed = (sheet.fromRounds?.plans ?? []).map((text, i) => {
    const prior = sheet.fromRounds?.planChoices?.[i] ?? { round: 1, choice: "merge" }
    return { kind: "plan", ...prior, text }
  })
  if (lead.trim()) confirmed.push({ kind: "prose", round: 1, choice: "merge", text: lead })
  if (!start && phase === "confirmed") confirmed.push({ kind: "prose", round: rev - 1, choice: "accept", text: draft })
  const state = { scene, rev, brief, confirmed, pending, next: start ? "等待试读" : sheet.annotation?.next ?? (pending ?
    (local ? "局部盲选，尚未确认整场" : "整场待确认") : phase === "confirmed" ? "已确认工作稿，写入状态请核对正文" : "已搁置") }
  return { state, action: start ? "start" : pending ? "draft" : "resolve",
    ...(!start && { inkwell: { path, sheet }, feedback: sheet.annotation?.feedback }) }
}

function append(dir: string, path: string, sheet: Scene, start = false) {
  const temp = join(dir, "." + randomUUID())
  const body = JSON.stringify(checkpoint(path, sheet, start), null, 2)
  if (Buffer.byteLength(body) > 5_000_000) throw new Problem("本轮过长，请分成两个场景。")
  writeFileSync(temp, body, { flag: "wx", mode: 0o600, flush: true })
  try {
    // Never replace a concurrent writer's checkpoint, even across app processes.
    linkSync(temp, join(dir, filename(sheet.rev)))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw conflict()
    throw error
  } finally { unlinkSync(temp) }
}

export async function sceneArchive(book: Book, path: string, mode: Mode, data: Record<string, unknown>, memory?: MemoryHub) {
  const operation = z.enum(["list", "history", "read", "save", "fork"]).parse(data.op)
  if (mode !== "novel" || book.info.studio) throw new Problem("场景共写仅用于小说正文。")
  const memoryRevision = operation === "fork" && memory ? await memory.call<string>(book, "revision") : undefined
  const gate = await writingGate(book, path, mode)
  const chapter = book.read(path)
  if (gate.stage !== "小说正文" || chapter.readOnly) throw new Problem("场景共写仅用于小说正文。")
  if (!book.attached()) throw conflict()
  const directory = folder(book.root, ".fiction-cowrite", false)
  const prefix = series(path)
  const match = (name: string) => name.startsWith(prefix) && /^[a-f0-9-]{36}$/.test(name.slice(prefix.length))
  if (operation === "list") {
    const items: SceneInfo[] = []
    if (directory) {
      for (const id of readdirSync(directory).filter(match)) {
        try {
          const { sheet, time } = load(directory, id, path)
          const {scene, rev, phase, brief} = sheet
          items.push({ scene, rev, phase, brief: brief.slice(0, 96), time, blind: !!sheet.local, fromRev: sheet.forkedFrom?.rev })
        } catch {
          // An incomplete or externally edited record must not hide other scenes.
          items.push({ scene: id, unavailable: true, time: 0, rev: 0, phase: "shelved", brief: "需核对存档 · " + id.slice(-8) })
        }
      }
    }
    return items.sort((a, b) => b.time - a.time)
  }
  let sheet: Scene
  if (operation === "save") sheet = checked(data.sheet)
  else {
    const id = z.string().parse(data.scene)
    if (!directory || !match(id)) throw conflict()
    if (operation === "history") return history(directory, id, path)
    if (operation === "read" && data.rev === undefined) return load(directory, id, path).sheet
    const { dir, names } = rounds(directory, id)
    const source = loadAt(dir, id, path, filename(revision.parse(data.rev)))
    if (operation === "read") {
      if (data.stamp !== undefined && source.stamp !== data.stamp) throw conflict()
      return source.sheet
    }
    // Re-read the chosen file. Never trust prose, phase or references from the client.
    if (names[0] !== filename(revision.parse(data.head)) || data.stamp !== source.stamp) throw conflict()
    const { origin, references } = source.sheet
    if ((origin.memoryRevision && origin.memoryRevision !== memoryRevision) ||
        !dependenciesValid(book, references ?? origin.refs))
      throw new Problem("参考资料或作者决定已更新。仍可查看旧版，请按新资料另起一场。", 409)
    sheet = fork(source.sheet, chapter.text, data.target)
  }
  if (!gate.open || gate.identity !== sheet.origin.identity) throw new Problem("请重新核对本章必读资料。", 409)
  const root = directory ?? folder(book.root, ".fiction-cowrite", true)!
  if (!sheet.scene && !sheet.rev) {
    if (sheet.phase !== "draft" || (sheet.forkedFrom && operation !== "fork")) throw conflict()
    const ignore = join(root, ".gitignore")
    if (!lstatSync(ignore, { throwIfNoEntry: false })) writeFileSync(ignore, "*\n", { flag: "wx", mode: 0o600 })
    sheet.scene = prefix + randomUUID()
    const dir = folder(root, sheet.scene, true)!
    append(dir, path, { ...sheet, rev: 1 }, true)
    sheet.rev = 2
    append(dir, path, sheet)
  } else {
    if (!match(sheet.scene) || sheet.rev >= 99999999) throw conflict()
    const old = load(root, sheet.scene, path).sheet
    if (old.phase !== "draft" || old.rev !== sheet.rev || old.brief !== sheet.brief ||
        JSON.stringify(old.fromRounds) !== JSON.stringify(sheet.fromRounds) ||
        old.forkedFrom?.scene !== sheet.forkedFrom?.scene || old.forkedFrom?.rev !== sheet.forkedFrom?.rev ||
        JSON.stringify(old.origin) !== JSON.stringify(sheet.origin)) throw conflict()
    if (old.position?.conflict && !sheet.position?.conflict) throw conflict()
    if (sheet.phase !== "draft" && (sheet.text !== old.text || sheet.phase === "confirmed" && old.local))
      throw new Problem("请先保存局部选择，再通过整场。")
    sheet.rev++
    append(folder(root, sheet.scene, false)!, path, sheet)
  }
  return load(root, sheet.scene, path).sheet
}

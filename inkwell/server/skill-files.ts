import { randomUUID } from "node:crypto"
import {
  closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync,
  readdirSync, readSync, realpathSync, unlinkSync, writeFileSync
} from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import type { SkillState } from "../shared/rounds.ts"
import { hash, Problem, type Book } from "./files.ts"

export type { SkillState }

// scene.py uses Python's Unicode \w, which includes non-Latin letters and numbers.
// Accept a decomposed spelling on disk, without changing names or stored prose.
const validName = (name: string) => typeof name === "string" &&
  /^[\p{L}\p{N}_-]{1,80}$/u.test(name.normalize("NFC")) && Buffer.byteLength(name) <= 255
const branch = /^cw-[a-f0-9]{16}-[a-f0-9-]{36}$/
const filename = (rev: number) => String(rev).padStart(8, "0") + ".json"
const maxBytes = 5_000_000
const tooLarge = () => new Problem("本轮共写记录超过 5 MB，请分场保存。")
const revision = z.int().min(1).max(99_999_999)
const field = z.string().max(100_000).refine(s => !/[\0\uD800-\uDFFF]/u.test(s))
const text = field.refine(s => !!s.trim())
const kind = z.enum(["plan", "prose"])
const confirmed = z.object({
  kind, round: revision, choice: z.string().regex(/^(?:[1-9]\d?|accept|author|merge|original|delete)$/),
  text: field, focus: text.optional()
}).refine(row => row.choice === "delete" ? row.kind === "prose" && row.text === "" :
  (row.choice !== "accept" || row.kind === "prose") && !!row.text.trim())

// Check the raw keys before parsing: a missing or ignored key must never shift a choice.
function numbered(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const keys = Object.keys(value)
  return keys.length <= 99 && keys.every((key, i) => key === String(i + 1)) ? value : null
}
function distinct(values: Record<string, string | { text: string }>) {
  const texts = Object.values(values).map(v => (typeof v === "string" ? v : v.text).trim())
  return texts.length >= 2 && new Set(texts).size === texts.length
}
// Limit validation work even when a small malformed file contains millions of entries.
function rows<T extends z.ZodType>(item: T, maximum: number) {
  return z.preprocess((value, ctx) => {
    if (!Array.isArray(value) || value.length <= maximum) return value
    ctx.addIssue({ origin: "array", code: "too_big", maximum, inclusive: true })
    return z.NEVER
  }, z.array(item))
}
const pending = z.object({
  kind, focus: text, original: text.optional(),
  options: z.preprocess(numbered, z.record(z.string(), z.object({ text, effect: text }))),
  draft: text.optional(), points: rows(text, 100).optional(),
  local: z.preprocess(numbered, z.record(z.string(), text).refine(distinct)).optional(), source_round: revision.optional()
}).refine(p => p.draft === undefined ? !p.local && !p.points && distinct(p.options) :
  p.kind === "prose" && Object.keys(p.options).length === 0)
const checkpoint = z.object({
  action: text.max(80), feedback: text.optional(),
  state: z.object({
    scene: z.string().refine(validName), rev: revision, brief: text,
    confirmed: rows(confirmed, 5000), pending: pending.nullable(), next: text.optional()
  })
})
type SkillRecord = Record<string, unknown> & { state: SkillState; action: string; feedback?: string }
const stale = () => new Problem("共写场景或轮次已变化，请重新打开存档核对。", 409)

function decode(bytes: Buffer, scene: string, rev: number) {
  if (bytes.length > maxBytes) throw tooLarge()
  let record: unknown
  try { record = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) }
  catch { throw new Problem("共写记录损坏，请核对原始文件。") }
  const result = checkpoint.safeParse(record)
  if (!result.success) {
    const limit = result.error.issues.find(issue => issue.code === "too_big")
    if (limit?.origin === "array") throw new Problem("共写记录条目过多，请分场保存。")
    if (limit?.origin === "string") throw new Problem("共写记录中的单项文字超过 " + limit.maximum + " 个字符，未截断原文。")
    throw new Problem("共写记录的格式或候选编号无效，请核对存档。")
  }
  const state = result.data.state
  if (state.scene.normalize("NFC") !== scene.normalize("NFC") || state.rev !== rev) throw stale()
  // Parse for validation only. Preserve extra skill/app metadata and exact whitespace.
  return record as SkillRecord
}

function rootOf(book: Book, create = false) {
  if (!book.attached()) throw stale()
  const root = join(book.root, ".fiction-cowrite")
  if (create && !lstatSync(root, { throwIfNoEntry: false })) {
    try { mkdirSync(root, { mode: 0o700 }) }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e }
  }
  const info = lstatSync(root, { throwIfNoEntry: false })
  if (!info) return
  if (!info.isDirectory() || realpathSync(root) !== root) throw new Problem("请使用作品内的普通共写目录。")
  return root
}

function ordinaryDirectory(path: string) {
  return lstatSync(path, { throwIfNoEntry: false })?.isDirectory() && realpathSync(path) === path
}
function ordinaryFile(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat?.isFile() && stat.nlink === 1 && realpathSync(path) === path) return stat
}
function head(dir: string) {
  let last = 0
  for (const name of readdirSync(dir)) {
    if (/^\d{8}\.json$/.test(name)) last = Math.max(last, Number(name.slice(0, 8)))
  }
  return last
}

// Enumeration never opens a checkpoint. Only read prose after the author picks a scene.
export function listSkillFiles(book: Book) {
  const items: { scene: string; rev: number; time: number }[] = []
  const root = rootOf(book)
  if (!root) return items
  for (const scene of readdirSync(root)) {
    if (!validName(scene)) continue
    const dir = join(root, scene)
    if (!ordinaryDirectory(dir)) continue
    const rev = head(dir)
    if (!rev) continue
    const info = ordinaryFile(join(dir, filename(rev)))
    if (info) items.push({ scene, rev, time: info.mtimeMs })
  }
  return items.sort((a, b) => b.time - a.time || a.scene.localeCompare(b.scene))
}

export function readSkillFile(book: Book, scene: string, rev?: number) {
  const root = rootOf(book)
  if (!root || !validName(scene)) throw stale()
  const dir = join(root, scene)
  if (!ordinaryDirectory(dir)) throw new Problem("场景存档必须位于作品内的普通目录。")
  const version = rev === undefined ? head(dir) : rev
  if (!revision.safeParse(version).success) throw stale()
  const file = join(dir, filename(version))
  const stat = ordinaryFile(file)
  if (!stat) throw new Problem("存档文件异常，未读取。")
  if (stat.size > maxBytes) throw tooLarge()
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const opened = fstatSync(fd)
    if (!opened.isFile() || opened.nlink !== 1 || opened.dev !== stat.dev || opened.ino !== stat.ino) throw stale()
    const bytes = Buffer.alloc(stat.size + 1)
    let count = 0
    while (count < bytes.length) {
      const n = readSync(fd, bytes, count, bytes.length - count, null)
      if (!n) break
      count += n
    }
    if (count !== stat.size || !book.attached()) throw stale()
    const body = bytes.subarray(0, count)
    const record = decode(body, scene, version)
    const { state, action, feedback } = record
    return { state, action, feedback, stamp: hash(body), time: opened.mtimeMs, record }
  } finally { closeSync(fd) }
}

// Existing scene.py and iw- histories are always read-only. New cw- branches
// publish a complete new revision with link(2), never by replacing a file.
export function appendSkillFile(book: Book, scene: string, expected: number, record: Record<string, unknown>) {
  if (!validName(scene) || !branch.test(scene)) throw new Problem("请选择本应用新建的共写分支。")
  if (!Number.isInteger(expected) || expected < 0 || expected >= 99_999_999) throw stale()
  const body = Buffer.from(JSON.stringify(record, null, 2))
  decode(body, scene, expected + 1)
  const root = rootOf(book, expected === 0)
  if (!root) throw stale()
  const dir = join(root, scene)
  if (!expected) {
    if (lstatSync(dir, { throwIfNoEntry: false })) throw stale()
    const ignore = join(root, ".gitignore")
    if (!lstatSync(ignore, { throwIfNoEntry: false })) {
      try { writeFileSync(ignore, "*\n", { flag: "wx", mode: 0o600, flush: true }) }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e }
    }
    if (!ordinaryFile(ignore)) throw new Problem("共写目录中的忽略文件异常，未写入。")
    try { mkdirSync(dir, { mode: 0o700 }) }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") throw stale()
      throw e
    }
  } else if (readSkillFile(book, scene).state.rev !== expected) throw stale()
  if (!book.attached() || !ordinaryDirectory(dir)) throw stale()
  const temp = join(dir, "." + randomUUID())
  const fd = openSync(temp, "wx", 0o600)
  try {
    try {
      writeFileSync(fd, body)
      fsyncSync(fd)
    } finally { closeSync(fd) }
    if (!book.attached() || !ordinaryDirectory(dir) || head(dir) !== expected) throw stale()
    linkSync(temp, join(dir, filename(expected + 1)))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") throw stale()
    throw e
  } finally { unlinkSync(temp) }
}

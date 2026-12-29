import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { z } from "zod"
import { atomic, hash, Problem, type Book } from "./files.ts"
import { maxChars } from "../shared/types.ts"
import { markKinds, noteLimit, quoteLimit, type MarksPage } from "../shared/marks.ts"

const offset = z.int().min(0).max(maxChars)
const anchor = z.strictObject({
  path: z.string().min(1).max(1000), from: offset, to: offset,
  repeated: z.boolean().optional(),
  text: z.string().min(1).max(quoteLimit), before: z.string().max(48), after: z.string().max(48)
}).refine(a => !!a.text.trim() && a.to - a.from === a.text.length && a.from >= a.before.length)
const contents = z.strictObject({ kind: z.enum(markKinds), note: z.string().max(noteLimit), done: z.boolean() })
const mark = z.strictObject({
  ...anchor.shape, ...contents.shape, id: z.uuid(), created: z.int(), updated: z.int()
}).refine(item => anchor.safeParse({
  path: item.path, from: item.from, to: item.to, text: item.text, before: item.before, after: item.after
}).success)
const page = z.strictObject({ schema: z.literal(1), items: z.array(mark).max(2000) })
const maxBytes = 8 * 1024 * 1024
const stale = () => new Problem("书签已在其他窗口更改，请重新打开列表核对。", 409)

function location(book: Book) {
  if (!book.attached()) throw new Problem("作品目录已变化，请重新打开。", 409)
  const dir = join(book.root, ".inkwell")
  const file = join(dir, "writing-marks.json")
  const folder = lstatSync(dir, { throwIfNoEntry: false })
  if (folder && (!folder.isDirectory() || folder.isSymbolicLink() || realpathSync(dir) !== dir))
    throw new Problem("书签目录异常，已停止读写。")
  const item = lstatSync(file, { throwIfNoEntry: false })
  if (item && (!item.isFile() || item.isSymbolicLink() || item.nlink !== 1 ||
      item.size > maxBytes || realpathSync(file) !== file)) throw new Problem("书签文件异常，已停止读写。")
  return { dir, file, exists: !!item }
}

function read(book: Book): MarksPage {
  const { file, exists } = location(book)
  if (!exists) return { version: hash(""), items: [] }
  const data = readFileSync(file, "utf8")
  try {
    const { items } = page.parse(JSON.parse(data))
    if (new Set(items.map(v => v.id)).size !== items.length) throw new Error("duplicate mark")
    return { version: hash(data), items }
  } catch {
    throw new Problem("无法读取书签文件。已保留原文件，请检查项目中的 .inkwell/writing-marks.json。")
  }
}

// These author-only notes are not Markdown, RAG content, chat context or edits.
export function authorMarks(book: Book, data: Record<string, unknown>): MarksPage {
  const op = z.enum(["list", "add", "update", "remove"]).parse(data.op)
  const current = read(book)
  if (op === "list") return current
  if (data.version !== current.version) throw stale()
  const now = Date.now()
  const items = current.items
  if (op === "add") {
    const target = anchor.parse(data.anchor)
    book.read(target.path)
    if (items.length >= 2000) throw new Problem("本书已有 2000 条书签，请先整理部分记录。")
    items.unshift({ ...target, ...contents.parse(data.content), id: randomUUID(), created: now, updated: now })
  } else {
    const id = z.uuid().parse(data.id)
    const index = items.findIndex(item => item.id === id)
    if (index === -1) throw stale()
    if (op === "remove") items.splice(index, 1)
    else {
      const target = data.anchor ? anchor.parse(data.anchor) : undefined
      if (target) book.read(target.path)
      items[index] = { ...items[index], ...target, ...contents.parse(data.content), updated: now }
    }
  }
  const body = JSON.stringify({ schema: 1, items }, null, 2) + "\n"
  if (Buffer.byteLength(body) > maxBytes) throw new Problem("书签文件已满，请精简批注内容。")
  const { dir, file } = location(book)
  if (!existsSync(dir)) mkdirSync(dir, { mode: 0o700 })
  location(book)
  atomic(file, body, () => { if (read(book).version !== current.version) throw stale() })
  return { version: hash(body), items }
}

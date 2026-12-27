import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { gzipSync, gunzipSync } from "node:zlib"
import { z } from "zod"
import { atomic, hash, Problem, type Book } from "./files.ts"
import type { SavedChange } from "./memory/indexer.ts"
import { maxChars } from "../shared/types.ts"
import { authorEdit, type Attribution, type ChangeGroup, type Revision, type RevisionText } from "../shared/workbench.ts"

const trace = z.array(z.object({
  kind: z.enum(["author", "agent"]), label: z.string().max(100), action: z.string().max(80),
  channel: z.string().max(100).optional(),
  request:z.string().max(8000).optional(),reason:z.string().max(4000).optional(),provider:z.string().max(80).optional(),
  model:z.string().max(240).optional(),eventId:z.string().max(80).optional(),at:z.number().optional(),proposal:z.string().max(80).optional(),
  edits: z.array(z.object({ from: z.int().nonnegative(), to: z.int().nonnegative(), insert: z.string().max(maxChars) })).max(10_000)
})).max(200)
let clock = 0
function location(book: Book, path: string) {
  return join(book.state, "revisions", hash(path))
}

export function revisions(book: Book, path: string, before = ""): Revision[] {
  const dir = location(book, path)
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter(f => f.endsWith(".json") && (!before || f < before)).sort().reverse().slice(0, 200)
    .map(f => JSON.parse(readFileSync(join(dir, f), "utf8")) as Revision)
}
export function revision(book: Book, path: string, id: string): RevisionText {
  if (!/^\d+-[0-9a-f-]{36}$/.test(id)) throw new Problem("版本编号不正确。")
  const file = join(location(book, path), id)
  if (!existsSync(file + ".json")) throw new Problem("未找到这次修改。")
  return { ...JSON.parse(readFileSync(file + ".json", "utf8")),
    ...JSON.parse(gunzipSync(readFileSync(file + ".gz")).toString("utf8")) }
}
function remember(book: Book, path: string, before: string, after: string, by: Attribution,
  added = after.length, removed = before.length): string | undefined {
  if (before === after) return undefined
  const dir = location(book, path)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  clock = Math.max(Date.now(), clock + 1)
  const id = clock + "-" + randomUUID()
  const meta: Revision = { id, time: clock, ...by, added, removed }
  writeFileSync(join(dir, id + ".gz"), gzipSync(JSON.stringify({ before, after })), { mode: 0o600, flag: "wx" })
  atomic(join(dir, id + ".json"), JSON.stringify(meta))
  return id
}

export function workflowRevision(book: Book, path: string, before: string, after: string, action: string) {
  remember(book, path, before, after, { kind: "workflow", label: "剧本工作台", action })
}

export function importRevision(book: Book, path: string, model: string) {
  const original = !book.info.studio || /^(正文|资料|参考资料)\//.test(path) || path === "设定/项目配置.md"
  remember(book, path, "", book.read(path).text, original
    ? { kind: "workflow", label: "智能导入", action: path.startsWith("正文/") ? "按原稿切片导入" : "按分类归档" }
    : { kind: "agent", label: model.slice(0, 100), action: "从原稿整理" })
}

export type ArchivedSave = {
  path: string
  priorHash: string
  hash: string
  priorText: string
  text: string
  revisionIds: string[]
  changes: ChangeGroup[]
}

export function saveWithTrace(
  book: Book,
  path: string,
  expected: string,
  text: string,
  changes: unknown,
  onSaved?: (change: SavedChange) => void,
  onArchived?: (info: ArchivedSave) => void
) {
  const current = book.read(path)
  if (current.text === text && !onSaved) return current
  if (current.hash !== expected) throw new Problem("磁盘上的版本已改变，已暂停自动保存。", 409)
  const events = changes ? trace.parse(changes) : []
  let value = current.text
  const parts: { before: string; after: string; by: Attribution; added: number; removed: number }[] = []
  if (events.length) {
    for (const { edits, ...by } of events) {
      const before = value
      let added = 0, removed = 0
      for (const edit of edits) {
        if (edit.from > edit.to || edit.to > value.length) throw new Problem("修改记录的位置已失效。")
        added += edit.insert.length
        removed += edit.to - edit.from
        value = value.slice(0, edit.from) + edit.insert + value.slice(edit.to)
        if (value.length > maxChars * 2) throw new Problem("修改记录过长。")
      }
      parts.push({ before, after: value, by, added, removed })
    }
    if (value !== text) throw new Problem("修改记录和正文不符，已保留本地草稿。")
  } else parts.push({ before: value, after: text, by: authorEdit, added: text.length, removed: value.length })
  const saved = current.text === text ? current : book.save(path, expected, text)
  if (onSaved && (events.length || current.text !== text)) {
    try { onSaved({path,prior:current.text,body:text,hash:saved.hash,events}) }
    catch (error) { console.warn("Memory write pending", (error as Error).name) }
  }
  const revisionIds: string[] = []
  try {
    const dir = location(book, path)
    const last = existsSync(dir) ? readdirSync(dir).filter(name => name.endsWith(".json")).sort().at(-1) : undefined
    if (last) {
      const latest = revision(book, path, last.slice(0,-5))
      const prior = latest.kind === "workflow" && book.info.studio
        ? latest.after.replace(/^【校验:[A-Z0-9-]+-r\d+】[ \t]*(?:\n|$)/, "").replace(/^【本集读取回执】\n[\s\S]*?\n【回执结束】(?:\n|$)/, "")
        : latest.after
      if (prior !== current.text) {
        const extId = remember(book, path, prior, current.text,
          { kind: "external", label: "外部变动", action: "编辑器外或未记录的变更" })
        if (extId) revisionIds.push(extId)
      }
    }
    for (const part of parts) {
      const id = remember(book, path, part.before, part.after, part.by, part.added, part.removed)
      if (id) revisionIds.push(id)
    }
  } catch (error) {
    console.error("Unable to archive changes", error instanceof Error ? error.name : "UnknownError")
    return { ...saved, traceWarning: "正文已保存，未能保存本次差异。请检查历史目录空间。" }
  }
  if (onArchived && (events.length || current.text !== text)) {
    try {
      onArchived({
        path,
        priorHash: current.hash,
        hash: saved.hash,
        priorText: current.text,
        text,
        revisionIds,
        changes: events
      })
    } catch {
      // Plugin notifications must never interfere with saving.
    }
  }
  return saved
}

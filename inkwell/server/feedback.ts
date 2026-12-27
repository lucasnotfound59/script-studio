import { existsSync, mkdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { atomic, hash, type Book } from "./files.ts"

const schema = z.strictObject({
  project: z.string().max(100),
  path: z.string().max(1000),
  rating: z.enum(["up", "down"]),
  tags: z.array(z.string().max(40)).max(8),
  note: z.string().trim().max(2000),
  provider: z.string().max(80),
  model: z.string().max(240).optional(),
  mode: z.enum(["novel", "script"]),
  conversation: z.string().max(80),
  entry: z.string().max(80),
  includeText: z.literal(false).optional()
})

type StoredFeedback = { entry?: string; conversation?: string; [key: string]: unknown }

export function saveFeedback(book: Book, data: unknown) {
  const value = schema.parse(data)
  const folder = join(book.root, ".inkwell")
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const path = join(folder, "feedback.jsonl")
  const record = {
    ...value,
    project: book.info.id,
    promptHash: hash(value.entry + "\0" + value.conversation),
    at: Date.now()
  }
  const existing: StoredFeedback[] = existsSync(path)
    ? readFileSync(path, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line) as StoredFeedback)
    : []
  const next = existing.filter(row => !(row.entry === value.entry && row.conversation === value.conversation))
  next.push(record)
  atomic(path, next.map(row => JSON.stringify(row)).join("\n") + "\n")
  return { saved: true, at: record.at }
}

export function exportFeedback(book: Book) {
  const path = join(book.root, ".inkwell", "feedback.jsonl")
  if (!existsSync(path)) return "[]"
  const rows = readFileSync(path, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line))
  return JSON.stringify(rows, null, 2)
}

import test from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readFileSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { Book } from "../server/files.ts"
import { exportFeedback, saveFeedback } from "../server/feedback.ts"

test("feedback stores local quality metadata without manuscript content", () => {
  const root = mkdtempSync(join(tmpdir(), "inkwell-feedback-"))
  const bookRoot = join(root, "作品")
  mkdirSync(bookRoot)
  const book = new Book(bookRoot, root)
  const result = saveFeedback(book, {
    project: book.info.id,
    path: "正文/第一章.md",
    rating: "down",
    tags: ["事实错误"],
    note: "引用范围不对。",
    provider: "codex",
    model: "test-model",
    mode: "novel",
    conversation: "conversation-1",
    entry: "entry-1",
    includeText: false
  })
  assert.equal(result.saved, true)
  const file = join(bookRoot, ".inkwell", "feedback.jsonl")
  assert.ok(existsSync(file))
  const row = JSON.parse(readFileSync(file, "utf8"))
  assert.equal(row.rating, "down")
  assert.equal(row.note, "引用范围不对。")
  assert.equal(row.model, "test-model")
  assert.equal("text" in row, false)
  assert.equal("prompt" in row, false)
  assert.equal("reply" in row, false)
  const exported = JSON.parse(exportFeedback(book))
  assert.equal(exported.length, 1)
  assert.equal(exported[0].rating, "down")

  saveFeedback(book, {
    project: book.info.id,
    path: "正文/第一章.md",
    rating: "up",
    tags: ["有帮助"],
    note: "重写后准确了。",
    provider: "codex",
    model: "test-model",
    mode: "novel",
    conversation: "conversation-1",
    entry: "entry-1",
    includeText: false
  })
  const updated = JSON.parse(exportFeedback(book))
  assert.equal(updated.length, 1)
  assert.equal(updated[0].rating, "up")
  assert.equal(updated[0].note, "重写后准确了。")

  saveFeedback(book, {
    project: book.info.id,
    path: "正文/第一章.md",
    rating: "down",
    tags: ["格式问题"],
    note: "另一条回复。",
    provider: "codex",
    model: "test-model",
    mode: "novel",
    conversation: "conversation-1",
    entry: "entry-2",
    includeText: false
  })
  const both = JSON.parse(exportFeedback(book))
  assert.equal(both.length, 2)
})

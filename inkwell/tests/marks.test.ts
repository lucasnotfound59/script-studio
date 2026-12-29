import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Book } from "../server/files.ts"
import { authorMarks } from "../server/marks.ts"
import { anchorFor, atAnchor, findMark } from "../shared/marks.ts"

const file = "正文/第一章.md"
const quote = "他转身，门开了。"
const text = "她在楼上。🪶\n\n" + quote + "\n\n他说：“走吧。”"
const from = text.indexOf(quote)
const anchor = anchorFor(file, text, { from, to: from + quote.length })
const content = { kind: "伏笔", note: "回头核对门锁。", done: false }
function setup(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "inkwell-marks-"))
  t.after(() => rmSync(home, { recursive: true }))
  const root = join(home, "book")
  mkdirSync(join(root, "正文"), { recursive: true })
  writeFileSync(join(root, file), text)
  return { home, root, book: new Book(root, home) }
}

test("bookmarks survive inserts before CJK text, not ambiguous or missing quotes", () => {
  assert.ok(atAnchor(text, anchor))
  const moved = "一行新话。\n" + text
  assert.ok(!atAnchor(moved, anchor))
  assert.equal(findMark(moved, anchor)?.from, moved.indexOf(quote))
  assert.equal(findMark(text.replace(quote, "门没有开。"), anchor), undefined)
  const both = "甲说：" + quote + "时间流逝".repeat(24) + "乙说：" + quote
  const left = anchorFor(file, both, { from: 3, to: 3 + quote.length })
  assert.equal(findMark(both.replace(quote, "我要留下。"), left), undefined)
  assert.equal(findMark("重复。\n" + text + "\n" + text, anchor), undefined)
  const repeated = "雨。".repeat(40) + "前一阵脚步。" + quote + "后来。" + "雾。".repeat(40) + quote
  const pos = repeated.indexOf(quote)
  const hit = anchorFor(file, repeated, { from: pos, to: pos + quote.length })
  assert.equal(findMark("变化。" + repeated, hit)?.from, 3 + pos)
  assert.equal(anchorFor(file, text, { from: from + 2, to: from + 2 }).text, quote)
  const emoji = "🔖".repeat(190)
  const piece = anchorFor(file, emoji, { from: 133, to: 133 })
  for (const part of [piece.text, piece.after, piece.before]) assert.equal(Buffer.from(part).toString("utf8"), part)
  assert.throws(() => anchorFor(file, "\n\n", { from: 0, to: 0 }))
  assert.throws(() => anchorFor(file, "长".repeat(2001), { from: 0, to: 2001 }), /2000/)
})

test("marks are local, survive reopen, support re-anchoring and reject stale writes", t => {
  const { home, root, book } = setup(t)
  const first = authorMarks(book, { op: "list" })
  assert.equal(first.items.length, 0)
  assert.ok(!existsSync(join(root, ".inkwell")))
  const saved = authorMarks(book, { op: "add", version: first.version, content, anchor })
  const id = saved.items[0].id
  const other = new Book(root, home)
  assert.deepEqual(authorMarks(other, { op: "list" }), saved)
  assert.deepEqual(book.refresh().files, [file])
  assert.throws(() => authorMarks(book, { op: "remove", id, version: first.version }), /其他窗口/)
  const rebound = anchorFor(file, text, { from: 0, to: 6 })
  const changed = authorMarks(other, { op: "update", version: saved.version, id,
    anchor: rebound, content: { ...content, done: true } })
  assert.equal(changed.items[0].id, id)
  assert.equal(changed.items[0].from, 0)
  assert.equal(changed.items[0].done, true)
  const dropped = authorMarks(book, { op: "remove", version: changed.version, id })
  assert.deepEqual(dropped.items, [])
  assert.equal(readFileSync(join(root, file), "utf8"), text)
})

test("malformed notes, links and unlisted paths cannot replace files", t => {
  for (const link of ["folder", "file", "corrupt"]) {
    const { root, home, book } = setup(t)
    const version = authorMarks(book, { op: "list" }).version
    assert.throws(() => authorMarks(book, { op: "add", version, content, anchor: { ...anchor, path: "../elsewhere.md" } }))
    const dir = join(root, ".inkwell")
    const target = join(dir, "writing-marks.json")
    if (link === "folder") symlinkSync(home, dir)
    else {
      mkdirSync(dir)
      if (link === "file") symlinkSync(join(root, file), target)
      else writeFileSync(target, "{unreadable")
    }
    assert.throws(() => authorMarks(book, { op: "add", version, content, anchor }))
    assert.equal(readFileSync(join(root, file), "utf8"), text)
    if (link === "corrupt") assert.equal(readFileSync(target, "utf8"), "{unreadable")
    if (link === "folder") assert.ok(!existsSync(join(home, "writing-marks.json")))
  }
})

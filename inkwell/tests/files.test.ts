import test from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { Book, newStudio, Problem } from "../server/files.ts"
import { styleReport, planEpisodes } from "../server/studio.ts"

function setup() {
  const temp = mkdtempSync(join(tmpdir(), "inkwell-check-"))
  const root = join(temp, "稿件")
  mkdirSync(root)
  return { temp, root }
}

test("UTF-8 BOM and CRLF survive writes; stale disk hashes cannot overwrite later changes", () => {
  const { root, temp } = setup()
  const name = "一.md"
  const path = join(root, name)
  writeFileSync(path, "\uFEFF# 章\r\n正文\r\n")
  const book = new Book(root, temp)
  const first = book.read(name)
  assert.equal(first.text, "# 章\n正文\n")
  const newDoc = book.save(name, first.hash, first.text + "雪。")
  assert.equal(readFileSync(path, "utf8"), "\uFEFF# 章\r\n正文\r\n雪。")
  assert.equal(book.preview(name, book.history(name)[0].id), first.text)
  assert.equal(book.save(name, first.hash, newDoc.text).hash, newDoc.hash)
  writeFileSync(path, "最新稿")
  assert.throws(() => book.save(name, newDoc.hash, "旧稿"), e => e instanceof Problem && e.status === 409)
  assert.equal(readFileSync(path, "utf8"), "最新稿")
  assert.deepEqual(readdirSync(root), [name])
})

test("refuse unlisted files, unsafe targets, symlinks and path traversal", () => {
  const { root, temp } = setup()
  const outside = join(temp, "outside.md")
  writeFileSync(outside, "外部文件")
  writeFileSync(join(root, "稿件.md"), "正文")
  writeFileSync(join(root, ".隐藏.md"), "隐藏")
  writeFileSync(join(root, "旧版.docx"), "原始文档")
  symlinkSync(outside, join(root, "软链接.md"))
  symlinkSync(temp, join(root, "正文"))
  mkdirSync(join(root, "_工具"))
  writeFileSync(join(root, "_工具", "资料.md"), "受保护")
  const book = new Book(root, temp)
  assert.deepEqual(book.info.files, ["稿件.md"])
  for (const bad of ["../outside.md", "/outside.md", "_工具/资料.md", "软链接.md", ".隐藏.md", "旧版.docx"]) {
    assert.throws(() => book.read(bad))
  }
  assert.throws(() => book.create({ kind: "episode", name: "1" }))
  assert.throws(() => book.create({ kind: "chapter", name: "../outside" }))
  assert.throws(() => book.create({ kind: "chapter", name: "稿件" }))
  assert.throws(() => book.preview("稿件.md", "../../outside.md"))
  assert.equal(readFileSync(outside, "utf8"), "外部文件")
  assert.ok(!existsSync(join(temp, "第001集.md")))
})

test("the original script workflow stays intact; revisions and official style checks work", async () => {
  const { root, temp } = setup()
  const studio = newStudio(root, "剧本测试")
  const book = new Book(studio, temp)
  assert.ok(book.info.studio)
  assert.ok(book.info.progress?.includes("开始"))
  const current = book.read("设定/项目配置.md")
  assert.equal(current.revision, "【校验:CONFIG-r2】")
  assert.ok(current.text.includes("- 剧名：剧本测试"))
  const config = book.save(current.path, current.hash, current.text.replace("- 集数：", "- 集数：12"))
  assert.equal(config.revision, "【校验:CONFIG-r3】")
  const task = book.read("进度.md")
  assert.ok(task.readOnly)
  assert.throws(() => book.save(task.path, task.hash, "伪造进度"))
  for (const kind of ["outline", "episode", "scene"] as const) book.create({ kind, name: "12" })
  assert.equal(book.read("分集大纲/第012集_分场.md").revision, "【校验:SCENE012-r1】")
  assert.equal(book.read("分集大纲/第012集.md").revision, "【校验:EP012-r1】")
  const doc = book.read("正文/第012集.md")
  assert.equal(doc.revision, "【校验:TXT012-r1】")
  await assert.rejects(styleReport(book, doc.path), /没有可统计/)
  const actionOnly = book.save(doc.path, doc.hash, doc.text + "△船来了。")
  const report = await styleReport(book, doc.path)
  assert.match(report, /违规/)
  book.save(doc.path, actionOnly.hash, "12-1 日 外 码头\n人物：甲\n△雨。\n甲：屋里的钟怎么又停了，那可是昨天才修好的。\n")
  assert.doesNotMatch(await styleReport(book, doc.path), /违规/)
  assert.equal(book.read(doc.path).revision, "【校验:TXT012-r3】")
  book.create({ kind: "character", name: "甲", code: "JIA" })
  assert.equal(book.read("人物/甲.md").revision, "【校验:R-JIA-r1】")
  assert.throws(() => book.create({ kind: "character", name: "乙", code: "JIA" }))
  assert.equal(book.read(task.path).text, task.text)
})

test("new projects can initialize the official strict-mode episode queue", async () => {
  const { root, temp } = setup()
  const name = "初始项目"
  const studio = newStudio(root, name, { name, episodes: 3, minutes: 45, strict: true })
  await planEpisodes(studio)
  const book = new Book(studio, temp)
  const config = book.read("设定/项目配置.md")
  assert.match(config.text, /单集时长：45分钟/)
  const queue = book.read("进度.md")
  assert.match(queue.text, /2-3审 第3集审稿/)
  assert.match(queue.text, /3-3 人物一致性检查/)
  assert.ok(!queue.text.includes("第4集"))
  assert.throws(() => newStudio(root, name))
  assert.equal(book.read("进度.md").hash, queue.hash)
})

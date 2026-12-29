import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { Book } from "../server/files.ts"
import { bookSearch } from "../server/book-search.ts"
import {
  bookSearchPaths, openBookSearch, searchBatchSize, searchBookText, searchPageSize, searchQueryLimit,
  type BookSearchGroup
} from "../shared/book-search.ts"

function fixture(t: TestContext, files: Record<string, string>) {
  const temp = mkdtempSync(join(tmpdir(), "inkwell-search-"))
  t.after(() => rmSync(temp, { recursive: true }))
  const root = join(temp, "作品")
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  const book = new Book(root, temp)
  const find = (args: Record<string, unknown> = {}) => bookSearch(book, { project: book.info.id, query: "词", ...args })
  return { book, root, temp, find }
}

test("literal matching keeps spaces, punctuation, overlaps, UTF-16 offsets and line numbers", () => {
  const text = "🌙\n A.*  A.* \n a.* \n人人人"
  const exact = searchBookText("一.md", text, " A.* ")
  assert.deepEqual(exact.hits.map(h => [h.from, h.to, h.line]), [[3, 8, 2], [8, 13, 2]])
  for (const hit of exact.hits) assert.equal(text.slice(hit.from, hit.to), hit.text)
  const repeated = searchBookText("一.md", text, "人人", 1, 1)
  assert.equal(repeated.count, 2)
  assert.equal(repeated.hits[0].line, 4)
  assert.equal(repeated.hits[0].from, text.lastIndexOf("人人"))
  assert.deepEqual(searchBookText("一.md", text, "").hits, [])
  const pad = "甲".repeat(47)
  const [hit] = searchBookText("一.md", "🌙" + pad + "词" + pad + "🌙", "词").hits
  assert.equal(hit.before, pad)
  assert.equal(hit.after, pad)
})

test("search follows natural chapter order, keeps materials opt-in and references separate", async t => {
  const { find, root, temp } = fixture(t, {
    "正文/第十章.md": "词", "正文/第二章.md": "词词", "人物/甲.md": "词", "资料/大纲.md": "词",
    "参考资料/书/序.md": "词", ".inkwell/稿件.md": "词", "_备份/第一章.md": "词",
    "审稿/历史版本/旧稿.md": "词", "写作包/整理.md": "词", "全剧阅读本.md": "词", "导入原件/稿件.md": "词"
  })
  const before = readdirSync(temp, { recursive: true })
  assert.deepEqual((await find()).map(g => [g.path, g.count]), [["正文/第二章.md", 2], ["正文/第十章.md", 1]])
  assert.deepEqual((await find({ scope: "notes" })).map(g => g.path).sort(), ["人物/甲.md", "资料/大纲.md"])
  assert.equal((await find({ scope: "writing" })).length, 4)
  assert.deepEqual((await find({ scope: "references" })).map(g => g.path), ["参考资料/书/序.md"])
  assert.deepEqual(readdirSync(temp, { recursive: true }), before)
  assert.equal(readFileSync(join(root, "正文/第二章.md"), "utf8"), "词词")
})

test("notes in chapter folders remain searchable separately; archive folders are never searched", async t => {
  const chapters = ["第一章 小人物.md", "正文/第二章 秘密的笔记.md", "历史小说/第３章 设定.md", "正文/夜航.md"]
  const notes = ["正文/写作笔记.md", "正文/资料/第一章.md", "正文/时间线.md", "人物/第一章 小人物.md", "大纲/第二章 大事.md"]
  const archives = [
    "备份/第一章.md", "旧稿/第二章.md", "正文/旧稿/第一章.md", "正文/历史/第三章.md",
    "历史版本/第四章.md", "资料/备份-2024/设定.md", "参考资料/Backups/序言.md", "正文/History/正文.md"
  ]
  const { book, find } = fixture(t, Object.fromEntries([...chapters, ...notes, ...archives].map(path => [path, "词"])))
  assert.deepEqual((await find()).map(g => g.path).sort(), [...chapters].sort())
  assert.deepEqual((await find({ scope: "notes" })).map(g => g.path).sort(), [...notes].sort())
  assert.deepEqual(bookSearchPaths(book.info, "writing").sort(), [...chapters, ...notes].sort())
  assert.deepEqual(bookSearchPaths(book.info, "references"), [])
  await assert.rejects(find({ scope: "writing", paths: ["正文/旧稿/第一章.md"] }), /范围/)
  await assert.rejects(find({ paths: ["正文/写作笔记.md"] }), /范围/)
})

test("script search uses only the editable episode text, without receipt, revision, BOM or CR", async t => {
  const { book, find } = fixture(t, {
    "00_先读我.md": "词", "进度.md": "词", "设定/项目配置.md": "词", "总览.md": "词",
    "正文/写作笔记.md": "词", "正文/旧稿/第002集.md": "词",
    "正文/第001集.md": "\uFEFF【校验:TXT001-r1】\r\n【本集读取回执】\r\n词\r\n【回执结束】\r\n🌙\r\n词"
  })
  assert.ok(book.info.studio)
  const groups = await find()
  assert.equal(groups.length, 1)
  assert.deepEqual(groups[0].hits, [{ path: "正文/第001集.md", from: 3, to: 4, line: 2, text: "词", before: "🌙\n", after: "" }])
  assert.deepEqual(bookSearchPaths(book.info, "notes"), ["正文/写作笔记.md", "设定/项目配置.md", "总览.md"])
})

test("reject unlisted paths, invalid queries, wrong scope and cross-project requests; report replaced files", async t => {
  const { find, temp, root } = fixture(t, { "甲.md": "词", "乙.md": "词", "人物/甲.md": "词" })
  for (const args of [
    { paths: ["../旧稿.md"] }, { paths: ["人物/甲.md"] }, { paths: ["甲.md", "甲.md"] },
    { query: "" }, { query: " " }, { query: "词\n词" }, { query: "词".repeat(searchQueryLimit + 1) },
    { scope: "unknown" }, { limit: searchPageSize + 1 }, { offset: -1 }, { project: "other" }
  ]) await assert.rejects(find(args))
  const outside = join(temp, "旧稿.md")
  renameSync(join(root, "甲.md"), outside)
  symlinkSync(outside, join(root, "甲.md"))
  const results = await find()
  assert.equal(results.find(g => g.path === "乙.md")?.count, 1)
  const failed = results.find(g => g.path === "甲.md")
  assert.ok(failed?.error)
  assert.equal(failed.error.includes(temp), false)
  assert.equal(failed.count, 0)
})

test("current and background drafts override disk, pages cross files, stale results fail closed", async t => {
  const { book, find, root } = fixture(t, {
    "1.md": "词", "2.md": "词".repeat(33), "3.md": "旧版", "4.md": "词".repeat(82), "5.md": "词"
  })
  const draft = (path: string, text: string, id = book.info.id) => ({ book: { id }, path, file: { text, dirty: true, conflict: false } })
  const search = openBookSearch(book.info, "body", "词", [
    draft("1.md", ""), draft("3.md", "词".repeat(12)), draft("5.md", "其他项目", "other")
  ], (paths, offset, limit) => {
    assert.ok(!paths.includes("1.md") && !paths.includes("3.md"))
    return find({ paths, offset, limit })
  })
  const groups = await search.scan(() => true)
  assert.ok(groups)
  assert.deepEqual(groups.map(g => [g.path, g.count]), [["2.md", 33], ["3.md", 12], ["4.md", 82], ["5.md", 1]])
  assert.ok(groups.every(g => !g.hits.length))
  const preview = await search.preview(groups, 0)
  assert.equal(preview[0].hash, book.read("2.md").hash)
  assert.equal(preview[1].hash, undefined)
  const all: [string, number][] = []
  for (let page = 0; page < 4; page++) {
    const hits: BookSearchGroup["hits"] = (await search.preview(groups, page)).flatMap(g => g.hits)
    assert.equal(hits.length, page === 3 ? 8 : searchPageSize)
    for (const hit of hits) all.push([hit.path, hit.from])
  }
  assert.deepEqual(all, groups.flatMap(g => Array.from({ length: g.count }, (_, i) => [g.path, i])))
  writeFileSync(join(root, "2.md"), "新" + "词".repeat(33))
  await assert.rejects(search.preview(groups, 0), /重新查找/)
})

test("large scans can stop after a batch and common terms have a bounded preview", async t => {
  const { book, find } = fixture(t, { "第一章.md": "词".repeat(100_000), "第二章.md": "词" })
  const groups = await find()
  assert.equal(groups[0].count, 100_000)
  assert.equal(groups.flatMap(g => g.hits).length, searchPageSize)
  const files = Array.from({ length: searchBatchSize + 1 }, (_, n) => n + ".md")
  let requests = 0
  const search = openBookSearch({ ...book.info, files }, "body", "词", [], async paths => {
    requests++
    assert.equal(paths.length, searchBatchSize)
    return []
  })
  assert.equal(await search.scan(() => false), undefined)
  assert.equal(requests, 1)
})

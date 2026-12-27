import test from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, renameSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Book, Problem } from "../server/files.ts"
import { acknowledge, allowWrite, injection, saveSettings, settings, writingGate } from "../server/rules.ts"
import { promptFor } from "../server/protocol.ts"
import { agyPolicy, googleEnv } from "../server/google.ts"
import { revision, revisions, saveWithTrace, workflowRevision } from "../server/revisions.ts"
import type { RequestBody } from "../shared/types.ts"

function fixture() {
  const home = mkdtempSync(join(tmpdir(), "inkwell-rules-"))
  const folder = join(home, "作品")
  mkdirSync(folder)
  const book = new Book(folder, home)
  const { path } = book.create({ kind: "chapter", name: "一" })
  const { path: outline } = book.create({ kind: "material", name: "大纲", content: "只讨论风景。" })
  const file = book.read(path)
  const ask: RequestBody = { project: book.info.id, mode: "novel", path, text: file.text, provider: "codex", policy: "suggest",
    selection: { from: 0, to: 0 }, version: "first", refs: [], prompt: "改第一句", conversation: "one", role: "对话分工" }
  return { book, path, file, ask, outline }
}

test("required reading is enforced on the server, tied to the current input bytes and the project", async () => {
  const { book, path, outline, ask } = fixture()
  await assert.rejects(allowWrite(book, path, "novel"), /阅读/)
  await assert.rejects(injection(book, path, "novel"), /阅读/)
  const first = await writingGate(book, path, "novel", true)
  assert.deepEqual(first.docs.map(d => d.path), [outline])
  assert.equal(first.docs[0].text, "只讨论风景。")
  acknowledge(book, path, "novel", first.identity)
  const unlocked = await injection(book, path, "novel")
  assert.equal(JSON.parse(promptFor(book, ask, unlocked)).requiredDocuments[0].text, "只讨论风景。")
  writeFileSync(join(book.root, outline), "只讨论对话。")
  await assert.rejects(allowWrite(book, path, "novel"), /阅读/)
  assert.throws(() => acknowledge(book, path, "novel", first.identity), /改变/)
  const updated = await writingGate(book, path, "novel")
  acknowledge(book, path, "novel", updated.identity)
  await assert.rejects(injection(book, path, "novel", unlocked.identity), /改变/)
  renameSync(join(book.root, outline), join(book.root, "换位置.md"))
  await assert.rejects(injection(book, path, "novel"), /补全/)
})

test("custom instructions, role, mandatory bios, optional excerpts and untrusted references stay distinct", async () => {
  const { book, path, ask, outline } = fixture()
  const a = book.create({ kind: "character", name: "人物甲" }).path
  const b = book.create({ kind: "character", name: "人物乙" }).path
  book.save(a, book.read(a).hash, "# 人物甲\n\n守信。")
  book.save(b, book.read(b).hash, "# 人物乙\n\n谨慎。")
  const ref = book.create({ kind: "reference", name: "风景大纲", content: "前言。节选。尾声。" }).path
  const options = await settings(book)
  const updated = { ...options.value, authorRequired: false, novel: "使用第一人称", stages: { 小说正文: "避免歧义" } }
  saveSettings(book, { value: updated, signature: options.signature })
  const gate = await injection(book, path, "novel")
  assert.ok(gate.open)
  assert.deepEqual(gate.docs.map(d => d.path).sort(), [a, b, outline].sort())
  assert.throws(() => saveSettings(book, { value: updated, signature: options.signature }), /其他窗口/)
  ask.refs = [ref]
  ask.excerpts = { [ref]: { from: 3, to: 6, hash: book.read(ref).hash } }
  const request = JSON.parse(promptFor(book, ask, gate))
  assert.equal(request.assignment, "对话分工")
  assert.equal(request.writingRules, "使用第一人称\n\n避免歧义")
  assert.deepEqual(request.references, [{ path: ref, text: "节选。", excerpt: true }])
  writeFileSync(join(book.root, ref), "变了。")
  assert.throws(() => promptFor(book, ask, gate), /节选已失效/)
  assert.equal((await writingGate(book, ref, "novel")).stage, "独立研读")
  assert.equal((await writingGate(book, ref, "novel")).docs.length, 0)
})

test("creative freedom changes expression guidance while hard reading boundaries stay enforced", async () => {
  const { book, path, ask, outline } = fixture()
  const initial = await writingGate(book, path, "novel")
  const options = await settings(book)
  const updated = { ...options.value, creativity: "explore" as const }
  saveSettings(book, { value: updated, signature: options.signature })
  const gate = await writingGate(book, path, "novel")
  assert.equal(gate.creativity, "explore")
  assert.equal(gate.identity, initial.identity)
  assert.deepEqual(gate.docs.map(d => d.path), [outline])
  const request = JSON.parse(promptFor(book, ask, gate))
  assert.equal(request.creativity, "explore")
  assert.match(request.creativityInstruction, /放开创作/)
  assert.match(request.creativityInstruction, /不要为了显得准确而使用防御性免责声明/)
  assert.match(request.creativityInstruction, /具体方案/)
  assert.equal(request.requiredDocuments[0].path, outline)
  await assert.rejects(allowWrite(book, path, "novel"), /阅读/)

  const options2 = await settings(book)
  saveSettings(book, { value: { ...options2.value, creativity: "preserve" as const }, signature: options2.signature })
  const preserved = await writingGate(book, path, "novel")
  assert.equal(preserved.creativity, "preserve")
  assert.equal(preserved.identity, initial.identity)
  assert.match(JSON.parse(promptFor(book, ask, preserved)).creativityInstruction, /保守编辑/)
})

test("mixed human and agent operations replay in sequence, invalid traces cannot replace user content", () => {
  const { book, file, path } = fixture()
  const next = file.text + "甲走了。"
  const final = next.replace("甲", "乙")
  saveWithTrace(book, path, file.hash, final, [
    { kind: "author", label: "我", action: "编辑正文", edits: [{ from: file.text.length, to: file.text.length, insert: "甲走了。" }] },
    { kind: "agent", label: "对白", channel: "abc", action: "采纳建议", edits: [{ from: file.text.length, to: file.text.length + 1, insert: "乙" }] }
  ])
  const timeline = revisions(book, path)
  assert.deepEqual(timeline.map(r => r.kind), ["agent", "author"])
  assert.equal(revision(book, path, timeline[0].id).before, next)
  assert.equal(revision(book, path, timeline[0].id).after, final)
  assert.throws(() => saveWithTrace(book, path, book.read(path).hash, "内容被覆盖", [
    { kind: "agent", label: "无效", action: "采纳", edits: [] }
  ]), /记录和正文不符/)
  assert.throws(() => revision(book, path, "../other"), Problem)
  assert.equal(readFileSync(join(book.root, path), "utf8"), final)
  workflowRevision(book, path, final, final + "已核对", "确认内容")
  assert.equal(revisions(book, path)[0].kind, "workflow")
})

test("Google CLI account mode excludes key and credit overage routes, shell and MCP actions", () => {
  const env = googleEnv()
  for (const key of ["OPENAI_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "AGY_ADC_AUTH", "GOOGLE_APPLICATION_CREDENTIALS", "CODEX_HOME"]) {
    assert.equal(env[key], undefined)
  }
  assert.equal(agyPolicy.modelProvider, "")
  assert.equal(agyPolicy.useG1Credits, false)
  assert.equal(agyPolicy.toolPermission, "strict")
  assert.ok(agyPolicy.permissions.deny.includes("command(*)"))
  assert.ok(agyPolicy.permissions.deny.includes("mcp(*)"))
})

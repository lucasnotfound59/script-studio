import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test, { type TestContext } from "node:test"
import { Book, hash } from "../server/files.ts"
import { MemoryHub } from "../server/memory/hub.ts"
import { acknowledge, writingGate } from "../server/rules.ts"
import { sceneArchive } from "../server/scene-store.ts"
import { replacePassage, savedSceneTarget, type Scene, type SceneRevision } from "../shared/scene.ts"

const path = "正文/第一章.md"
const other = "正文/第二章.md"
const outline = "资料/故事大纲.md"
const quote = "窗开着。"
const chapter = quote + "\n\n楼下有人说话。"
const target = { kind: "saved", from: 0, to: quote.length, hash: hash(chapter) }

async function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "inkwell-history-"))
  t.after(() => rmSync(home, { recursive: true }))
  const root = join(home, "作品")
  mkdirSync(join(root, "正文"), { recursive: true })
  mkdirSync(join(root, "资料"))
  writeFileSync(join(root, path), chapter)
  writeFileSync(join(root, other), "隔壁。")
  writeFileSync(join(root, outline), "保留室内视角。")
  const book = new Book(root, home)
  acknowledge(book, path, "novel", (await writingGate(book, path, "novel")).identity)
  const { identity } = await writingGate(book, path, "novel")
  const draft: Scene = { scene: "", rev: 0, phase: "draft", text: "风进来了。", brief: "只改开头。", note: "", points: [],
    origin: { from: 0, to: quote.length, original: quote, prefix: "", hash: target.hash, identity, refs: [] } }
  const save = (sheet: Scene) => sceneArchive(book, path, "novel", { op: "save", sheet }) as Promise<Scene>
  const history = (scene: string) => sceneArchive(book, path, "novel", { op: "history", scene }) as Promise<SceneRevision[]>
  const request = async ({ scene, rev }: Scene) => {
    const rounds = await history(scene)
    const selected = rounds.find(r => r.rev === rev)
    assert.ok(selected && !selected.unavailable)
    return { op: "fork", scene, rev, stamp: selected.stamp, head: rounds[0].rev, target }
  }
  const fork = (data: Record<string, unknown>, memory?: MemoryHub) =>
    sceneArchive(book, path, "novel", data, memory) as Promise<Scene>
  return { book, root, home, draft, save, history, request, fork, archive: join(root, ".fiction-cowrite") }
}

test("browsing is read-only and a fork of a blind round keeps its options pending in the same order", async t => {
  const { book, draft, save, history, request, fork, archive } = await fixture(t)
  const first = await save(draft)
  const blind = await save({ ...first, local: { from: 0, to: 1, quote: "风", options: [
    { text: "风声", effect: "先听见" }, { text: "月光", effect: "先看见" }
  ] } })
  const changed = await save(replacePassage(blind, blind.local!, "风声"))
  const final = await save({ ...changed, phase: "confirmed" })
  const files = () => readdirSync(join(archive, first.scene)).sort().map(n => readFileSync(join(archive, first.scene, n)))
  const before = files()
  const rounds = await history(first.scene)
  assert.deepEqual(rounds.map(r => r.rev), [5, 4, 3, 2])
  assert.doesNotMatch(JSON.stringify(rounds), /风进来了|月光|先听见|只改开头/)
  assert.deepEqual(await sceneArchive(book, path, "novel", { op: "read", scene: first.scene, rev: 3 }), blind)
  assert.deepEqual(files(), before)
  const copy = await fork({ ...await request(blind), sheet: final })
  assert.notEqual(copy.scene, first.scene)
  assert.deepEqual(copy.forkedFrom, { scene: first.scene, rev: 3 })
  assert.equal(copy.rev, 2)
  assert.equal(copy.phase, "draft")
  assert.deepEqual(copy.local, blind.local)
  await assert.rejects(save({ ...copy, phase: "confirmed", local: undefined }), /请先保存局部选择，再通过整场/)
  await assert.rejects(save({ ...copy, forkedFrom: undefined }), /已更新/)
  assert.equal((await save(replacePassage(copy, copy.local!, "月光"))).text, "月光进来了。")
  const copyOfFinal = await fork(await request(final))
  assert.equal(copyOfFinal.phase, "draft")
  assert.equal(copyOfFinal.text, final.text)
  assert.deepEqual(files(), before)
  assert.equal(book.read(path).text, chapter)
  assert.ok(!book.refresh().files.some(f => f.includes("fiction-cowrite")))
})

test("a damaged last round does not hide earlier drafts or authorize following a link", async t => {
  const { book, save, draft, request, fork, archive, history } = await fixture(t)
  const first = await save(draft)
  const { scene } = first
  const dir = join(archive, scene)
  const old = await request(first)
  writeFileSync(join(dir, "00000003.json"), "{")
  symlinkSync(join(dir, "00000002.json"), join(dir, "00000004.json"))
  const rounds = await history(scene)
  assert.deepEqual(rounds.map(r => [r.rev, !!r.unavailable]), [[4, true], [3, true], [2, false]])
  await assert.rejects(fork(old), /已更新/)
  await assert.rejects(sceneArchive(book, path, "novel", { op: "read", scene, rev: 4 }), /异常/)
  await assert.rejects(sceneArchive(book, path, "novel", { op: "read", scene, rev: 1 }))
  await assert.rejects(sceneArchive(book, path, "novel", { op: "read", scene, rev: "../2" }))
  await assert.rejects(history("../" + scene))
  const copy = await fork(await request(first))
  assert.equal(copy.text, first.text)
  assert.equal(readFileSync(join(dir, "00000003.json"), "utf8"), "{")
})

test("a preview is scoped to its chapter and book, and bound to the actual source and latest round", async t => {
  const { book, draft, save, request, fork, archive } = await fixture(t)
  const otherBook = (await fixture(t)).book
  const first = await save(draft)
  const before = await request(first)
  for (const op of ["history", "read", "fork"]) {
    await assert.rejects(sceneArchive(book, other, "novel", { ...before, op }))
    await assert.rejects(sceneArchive(otherBook, path, "novel", { ...before, op }))
    await assert.rejects(sceneArchive(book, path, "script", { ...before, op }))
  }
  await save({ ...first, phase: "shelved" })
  await assert.rejects(fork(before), /已更新/)
  const preview = await request(first)
  const file = join(archive, first.scene, "00000002.json")
  const changed = JSON.parse(readFileSync(file, "utf8"))
  changed.inkwell.sheet.text = "外部修改。"
  writeFileSync(file, JSON.stringify(changed))
  await assert.rejects(fork(preview), /已更新/)
  await assert.rejects(sceneArchive(book, path, "novel", { ...preview, op: "read" }), /已更新/)
  assert.equal(readdirSync(archive).filter(n => n.startsWith("iw-")).length, 1)
})

test("after a chapter edit only the author's exact repeated selection can re-anchor a shelved draft", async t => {
  const { book, draft, save, request, fork, root } = await fixture(t)
  const original = await save(draft)
  const shelved = await save({ ...original, phase: "shelved" })
  const data = await request(shelved)
  const updated = "🌊" + quote + "\n\n" + chapter
  writeFileSync(join(root, path), updated)
  const from = updated.lastIndexOf(quote)
  const selection = { from, to: from + quote.length, kind: "selection", hash: hash(updated) }
  assert.equal(savedSceneTarget(shelved, updated, selection.hash), undefined)
  await assert.rejects(fork(data), /重新核对位置/)
  for (const mismatch of [{ kind: "saved" }, { kind: "end" }, { from: from - 1 }, { to: updated.length + 1 }])
    await assert.rejects(fork({ ...data, target: { ...selection, ...mismatch } }), /重新核对位置/)
  const copy = await fork({ ...data, target: selection })
  assert.equal(copy.phase, "draft")
  assert.equal(copy.origin.from, from)
  assert.deepEqual(savedSceneTarget(copy, updated, selection.hash), { from, to: selection.to, kind: "saved" })
  assert.equal(book.read(path).text, updated)
})

test("a recorded conflict stays on the source; an explicit new end also recomputes separators", async t => {
  const { draft, save, request, fork, root } = await fixture(t)
  const end = { from: chapter.length, to: chapter.length, hash: hash(chapter) }
  const source = await save({ ...draft, origin: { ...draft.origin, ...end, prefix: "\n\n", original: "" },
    position: { ...end, conflict: true } })
  const data = await request(source)
  await assert.rejects(fork({ ...data, target: { ...end, kind: "saved" } }), /重新核对位置/)
  const updated = chapter + "\n"
  writeFileSync(join(root, path), updated)
  const latest = { from: updated.length, to: updated.length, hash: hash(updated) }
  await assert.rejects(fork({ ...data, target: { ...end, hash: latest.hash, kind: "end" } }), /重新核对位置/)
  await assert.rejects(fork({ ...data, target: { ...latest, kind: "selection" } }), /重新核对位置/)
  const copy = await fork({ ...data, target: { ...latest, kind: "end" } })
  assert.equal(copy.origin.prefix, "\n")
  assert.deepEqual(copy.position, { ...latest, conflict: false })
  await assert.rejects(save({ ...source, position: copy.position }), /已更新/)
})

test("new trials preserve and recheck mandatory documents, extra references and author decisions", async t => {
  const { book, home, draft, save, request, fork, root } = await fixture(t)
  const memory = new MemoryHub(home)
  try {
    const memoryRevision = await memory.call<string>(book, "revision")
    const references = [{ path: other, hash: book.read(other).hash }]
    const first = await save({ ...draft, origin: { ...draft.origin, memoryRevision }, references })
    const data = await request(first)
    const copy = await fork(data, memory)
    assert.deepEqual(copy.references, references)
    assert.equal(copy.origin.memoryRevision, memoryRevision)
    const stale = await save({ ...draft, origin: { ...draft.origin, memoryRevision: "outdated" } })
    await assert.rejects(fork(await request(stale), memory), /作者决定/)
    writeFileSync(join(root, other), "资料变动。")
    await assert.rejects(fork(data, memory), /参考资料/)
    writeFileSync(join(root, other), "隔壁。")
    writeFileSync(join(root, outline), "必读资料变动。")
    await assert.rejects(fork(data, memory), /必读资料/)
    assert.deepEqual(await sceneArchive(book, path, "novel", { op: "read", scene: first.scene }), first)
  } finally { await memory.shutdown() }
})

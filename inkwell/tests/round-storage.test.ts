import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test, { type TestContext } from "node:test"
import { Book, hash } from "../server/files.ts"
import { roundArchive } from "../server/round-store.ts"
import { acknowledge, writingGate } from "../server/rules.ts"
import { sceneArchive } from "../server/scene-store.ts"
import { readSkillFile } from "../server/skill-files.ts"
import { roundText, sourceOf, trialFromRounds, type RoundRecord, type RoundSummary } from "../shared/rounds.ts"
import type { Scene } from "../shared/scene.ts"

const path = "正文/第一章.md"
const other = "正文/第二章.md"
const outline = "资料/故事大纲.md"
const first = "她没有回头。"
const second = "门开了。"
const selection = first + "\n \n\n" + second
const chapter = "风停了。🌙\n\n" + selection + "\n\n楼道里有人喊她。"
const from = chapter.indexOf(first)
const target = { from, to: from + selection.length, hash: hash(chapter) }
const options = [
  { text: "  她低下头去。", effect: "暂时避开目光。" },
  { text: "她没动。  ", effect: "保留停顿。" }
]
const offer = { op: "offer", kind: "prose", focus: "只改这一段", options }

async function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "inkwell-rounds-"))
  t.after(() => rmSync(home, { recursive: true }))
  const root = join(home, "作品")
  const archive = join(root, ".fiction-cowrite")
  mkdirSync(join(root, "正文"), { recursive: true })
  mkdirSync(join(root, "资料"))
  writeFileSync(join(root, path), chapter)
  writeFileSync(join(root, other), "次日天晴。")
  writeFileSync(join(root, outline), "视角始终在屋内。")
  const book = new Book(root, home)
  acknowledge(book, path, "novel", (await writingGate(book, path, "novel")).identity)
  const { identity } = await writingGate(book, path, "novel")
  const start = { brief: "楼梯口的一场", origin: { ...target, identity, original: selection, refs: [], prefix: "" } }
  const run = <T = RoundRecord>(request: Record<string, unknown>, chapterPath = path) =>
    roundArchive(book, chapterPath, "novel", request) as Promise<T>
  const change = (record: RoundRecord, operation: Record<string, unknown>, extra = {}) =>
    run({ op: "change", ref: sourceOf(record), change: operation, ...extra })
  const file = (scene: string, rev: number) => join(archive, scene, String(rev).padStart(8, "0") + ".json")
  return { root, book, archive, file, start, run, change }
}

test("choose plans and prose independently, rewind without deleting history, keep confirmed drafts out of Markdown", async t => {
  const { book, archive, file, start, run, change } = await fixture(t)
  assert.deepEqual(await run({ op: "list" }), [])
  assert.deepEqual(await run({ op: "files" }), [])
  assert.ok(!existsSync(archive))
  const plan = await run({ op: "change", start, change: { ...offer, kind: "plan" } })
  const { scene } = plan.state
  assert.equal(plan.state.rev, 2)
  assert.equal((await run({ op: "read", scene, rev: 1 })).state.pending, null)
  assert.equal((await run<RoundSummary[]>({ op: "list" }))[0].status, "待选构思")
  assert.deepEqual(await run({ op: "check", ref: sourceOf(plan) }), { valid: true })
  await assert.rejects(change(plan, { op: "direct", kind: "prose", text: "越过了构思。" }))
  await assert.rejects(change(plan, { op: "resolve", choice: "2", text: "替换候选。" }))
  const decided = await change(plan, { op: "resolve", choice: "2" }, { feedback: "  先看看。 ", next: "选第一段" })
  assert.equal(decided.feedback, "  先看看。 ")
  assert.deepEqual(roundText(decided.state, decided.meta).plans, [options[1].text])
  await assert.rejects(change(plan, { op: "resolve", choice: "1" }))
  await assert.rejects(run({ op: "check", ref: sourceOf(plan) }))
  const pick = await change(decided, offer)
  const chosen = await change(pick, { op: "resolve", choice: "1" })
  const ending = await change(chosen, { op: "direct", kind: "prose", text: "风钻进来了。 " })
  const before = readFileSync(file(scene, ending.state.rev))
  await assert.rejects(change(ending, { op: "rewind", keep: 3 }))
  const rewind = await change(ending, { op: "rewind", keep: 2 })
  assert.equal(rewind.state.rev, ending.state.rev + 1)
  assert.deepEqual(rewind.state.confirmed, chosen.state.confirmed)
  assert.deepEqual(readFileSync(file(scene, ending.state.rev)), before)
  const trial = trialFromRounds(rewind.state, rewind.meta!)
  assert.equal(trial.text, options[0].text + "\n \n\n" + second)
  const save = (sheet: Scene) => sceneArchive(book, path, "novel", { op: "save", sheet }) as Promise<Scene>
  const draft = await save(trial)
  const passed = await save({ ...draft, phase: "confirmed" })
  assert.equal(passed.text, trial.text)
  assert.deepEqual(readSkillFile(book, passed.scene).state.confirmed.map(c => c.text), [options[1].text, trial.text])
  assert.deepEqual(readSkillFile(book, passed.scene).state.confirmed[0], decided.state.confirmed[0])
  assert.equal(book.read(path).text, chapter)
})

test("an external selection can be adopted only from the reviewed bytes and chosen manuscript position", async t => {
  const { archive, file, run, change, book } = await fixture(t)
  const scene = "第七场_台阶"
  mkdirSync(join(archive, scene), { recursive: true })
  const state = { scene, rev: 4, brief: "楼上", confirmed: [],
    pending: { kind: "prose", focus: "开头", original: first, options: { "1": options[0], "2": options[1] } } }
  const bytes = JSON.stringify({ state, action: "offer", feedback: "这轮先不选。" })
  writeFileSync(file(scene, 4), bytes)
  const files = await run<RoundSummary[]>({ op: "files" })
  assert.deepEqual(files.map(f => f.scene), [scene])
  assert.doesNotMatch(JSON.stringify(files), /楼上|先不选|低下头去/)
  assert.deepEqual(await run({ op: "list" }), [])
  const prior = await run({ op: "read", scene })
  assert.equal(prior.meta, undefined)
  await assert.rejects(change(prior, { op: "resolve", choice: "1" }))
  const bind = { ...target, to: from + first.length }
  const request = { op: "adopt", ref: sourceOf(prior), head: 4, target: bind }
  await assert.rejects(run({ ...request, target }))
  await assert.rejects(run({ ...request, target: { ...bind, hash: hash("旧章") } }))
  await assert.rejects(run({ ...request, target: { ...bind, to: from } }))
  writeFileSync(file(scene, 4), bytes + "\n")
  await assert.rejects(run(request))
  writeFileSync(file(scene, 4), bytes)
  writeFileSync(file(scene, 5), JSON.stringify({ state: { ...state, rev: 5, pending: null }, action: "resolve" }))
  await assert.rejects(run(request))
  assert.deepEqual(readdirSync(archive), [scene])
  const copy = await run({ ...request, head: 5 })
  assert.notEqual(copy.state.scene, scene)
  assert.deepEqual(copy.state.pending, state.pending)
  assert.deepEqual(copy.meta?.source, sourceOf(prior))
  assert.equal(copy.meta?.origin.original, first)
  const kept = await change(copy, { op: "resolve", choice: "original" })
  assert.equal(kept.state.confirmed[0].text, first)
  assert.equal(readFileSync(file(scene, 4), "utf8"), bytes)
  assert.deepEqual(readdirSync(join(archive, scene)).sort(), ["00000004.json", "00000005.json"])
  assert.equal(book.read(path).text, chapter)
})

test("only a bound head may change in place, even if scene.py extends the same branch", async t => {
  const { book, start, file, run, change } = await fixture(t)
  const elsewhere = await fixture(t)
  const original = await run({ op: "change", start, change: offer })
  const { scene } = original.state
  const check = { op: "check", ref: sourceOf(original) }
  assert.deepEqual(await run({ op: "list" }, other), [])
  assert.equal((await run({ op: "read", scene }, other)).meta, undefined)
  await assert.rejects(run(check, other))
  await assert.rejects(elsewhere.run(check))
  await assert.rejects(elsewhere.run({ op: "read", scene }))
  await assert.rejects(run(check, outline))
  await assert.rejects(roundArchive(book, path, "script", check))
  const foreign = { action: "resolve", state: { ...original.state, rev: 3, pending: null,
    confirmed: [{ kind: "prose", choice: "2", round: 2, text: options[1].text }] } }
  const raw = JSON.stringify(foreign)
  writeFileSync(file(scene, 3), raw)
  const current = await run({ op: "read", scene })
  assert.equal(current.meta, undefined)
  assert.deepEqual(current.state, foreign.state)
  await assert.rejects(run(check))
  await assert.rejects(change(current, { op: "direct", kind: "prose", text: "新句。" }))
  const end = { from: chapter.length, to: chapter.length, hash: hash(chapter) }
  const copy = await run({ op: "adopt", ref: sourceOf(current), head: 3, target: end })
  assert.equal(copy.meta?.origin.prefix, "\n\n")
  assert.deepEqual(copy.state.confirmed, foreign.state.confirmed)
  assert.equal(readFileSync(file(scene, 3), "utf8"), raw)
  assert.equal(book.read(path).text, chapter)
})

test("an edit to the same numbered checkpoint invalidates the reviewed selection", async t => {
  const { book, start, file, run, change } = await fixture(t)
  const pending = await run({ op: "change", start, change: offer })
  const { scene, rev } = pending.state
  const current = file(scene, rev)
  const replacement = JSON.parse(readFileSync(current, "utf8"))
  replacement.state.pending.options["1"].text = "另一处刚改写的句子。"
  writeFileSync(current, JSON.stringify(replacement))
  await assert.rejects(run({ op: "check", ref: sourceOf(pending) }))
  await assert.rejects(change(pending, { op: "resolve", choice: "1" }))
  assert.ok(!existsSync(file(scene, rev + 1)))
  const fresh = await run({ op: "read", scene })
  assert.notEqual(fresh.stamp, pending.stamp)
  assert.equal(fresh.state.pending?.options["1"].text, replacement.state.pending.options["1"].text)
  assert.equal(book.read(path).text, chapter)
})

test("a long imported scene remains readable when it cannot fit an editable trial", async t => {
  const { archive, file, run } = await fixture(t)
  const scene = "旧版长场"
  const draft = "雨".repeat(16_001)
  const state = { scene, rev: 2, brief: "屋内", confirmed: [], pending: {
    kind: "prose", focus: "全场", options: {}, points: [], draft
  } }
  mkdirSync(join(archive, scene), { recursive: true })
  const raw = JSON.stringify({ state, action: "draft" })
  writeFileSync(file(scene, 2), raw)
  const prior = await run({ op: "read", scene })
  assert.equal(prior.state.pending?.draft, draft)
  await assert.rejects(run({ op: "adopt", ref: sourceOf(prior), head: 2, target }), /只读|较长|过长/)
  assert.deepEqual(readdirSync(archive), [scene])
  assert.equal(readFileSync(file(scene, 2), "utf8"), raw)
})

test("changed references or reading requirements block further decisions without hiding existing work", async t => {
  const { root, book, start, run, change } = await fixture(t)
  const record = await run({ op: "change", start, change: offer, references: [{ path: other, hash: book.read(other).hash }] })
  const ref = sourceOf(record)
  const otherText = book.read(other).text
  writeFileSync(join(root, other), "次日仍然有雾。")
  await assert.rejects(run({ op: "check", ref }), /引用/)
  await assert.rejects(change(record, { op: "resolve", choice: "1" }))
  writeFileSync(join(root, other), otherText)
  assert.deepEqual(await run({ op: "check", ref }), { valid: true })
  writeFileSync(join(root, outline), "视角改到窗外。")
  await assert.rejects(run({ op: "check", ref }), /核读/)
  const old = await run({ op: "read", scene: ref.scene })
  assert.deepEqual(old.state, record.state)
  acknowledge(book, path, "novel", (await writingGate(book, path, "novel")).identity)
  await assert.rejects(change(record, { op: "resolve", choice: "1" }), /必读资料/)
  assert.equal(book.read(path).text, chapter)
})

test("rebind a split selection while its second paragraph awaits a decision", async t => {
  const { start, run, change } = await fixture(t)
  const begun = await run({ op: "change", start, change: { op: "direct", kind: "prose", text: options[1].text } })
  const pending = await change(begun, offer)
  assert.equal(pending.state.pending?.original, second)
  const request = { op: "adopt", ref: sourceOf(pending), head: pending.state.rev, target }
  await assert.rejects(run({ ...request, target: { ...target, from: chapter.indexOf(second) } }))
  const copy = await run(request)
  assert.equal(copy.meta?.split, true)
  assert.equal(copy.meta?.origin.original, selection)
  assert.deepEqual(copy.state.pending, pending.state.pending)
  const done = await change(copy, { op: "resolve", choice: "original" })
  assert.equal(roundText(done.state, done.meta).assembled, options[1].text + "\n \n\n" + second)
})

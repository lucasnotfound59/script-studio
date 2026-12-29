import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import test from "node:test"
import { ChangeSet, Text } from "@codemirror/state"
import { Book, hash } from "../server/files.ts"
import { acknowledge, injection, writingGate } from "../server/rules.ts"
import { parseScene } from "../server/scene-model.ts"
import { sceneArchive } from "../server/scene-store.ts"
import { bodySchema, promptFor, writingModel } from "../server/protocol.ts"
import { assemble } from "../server/memory/context.ts"
import { MemoryHub } from "../server/memory/hub.ts"
import { respond } from "../server/memory/chat.ts"
import { Codex } from "../server/codex.ts"
import { applicable, move } from "../shared/edits.ts"
import { chapterAnchor, confirmsScene, passageAt, replacePassage, sceneInstruction, scenePrefix, type Scene } from "../shared/scene.ts"
import type { RequestBody, StreamEvent } from "../shared/types.ts"

const quote = "门开了。"
const story = quote + "\n\n墙上挂着一只钟。\n\n她坐在床沿。"
const text = "🌊门开了。\n\n  她没抬头。 \n“我以为是你。”"
const options = [{ text: "门往里开了一寸。", effect: "让她仍有犹豫。" }, { text: "只听见锁舌一响。", effect: "暂不暴露来人。" }]
const result = { version: "v1", draft: text, note: "末句可迟一点。", question: "",
  points: [{ quote, options }, { quote: "她没抬头。", options }] }
const path = "正文/第一章.md"

async function setup() {
  const home = mkdtempSync(join(tmpdir(), "inkwell-scene-"))
  const folder = join(home, "作品")
  mkdirSync(join(folder, "正文"), { recursive: true })
  mkdirSync(join(folder, "资料"))
  writeFileSync(join(folder, path), story)
  writeFileSync(join(folder, "正文/第二章.md"), "另一章")
  writeFileSync(join(folder, "资料/故事大纲.md"), "门外的人还不能出场。")
  const book = new Book(folder, home)
  const initial = await writingGate(book, path, "novel")
  acknowledge(book, path, "novel", initial.identity)
  const gate = await injection(book, path, "novel")
  const req: RequestBody = { mode: "novel", policy: "advice", path, project: book.info.id, text: story,
    prompt: "只写她等人这一场", version: "v1", selection: { from: 0, to: quote.length },
    provider: "codex", conversation: "c1", refs: [], scene: { action: "draft" } }
  const sheet: Scene = { scene: "", rev: 0, brief: req.prompt, text, phase: "draft", note: result.note,
    points: parseScene(JSON.stringify(result), req.scene!).scene!.points,
    origin: { ...req.selection, original: quote, hash: hash(story), prefix: "", identity: gate.identity, refs: [] } }
  return { home, book, req, gate, sheet }
}

test("a local change uses UTF-16 ranges, keeps punctuation and stable later numbers", async () => {
  const { sheet } = await setup()
  const [a, b] = sheet.points
  assert.equal(a.from, 2)
  const changed = replacePassage(sheet, a, " \n" + options[0].text + "！")
  assert.equal(changed.text, "🌊 \n门往里开了一寸。！\n\n  她没抬头。 \n“我以为是你。”")
  assert.deepEqual(changed.points.map(p => p.number), [2])
  assert.deepEqual(changed.points[0].options, b.options)
  assert.equal(replacePassage(changed, changed.points[0], "").text, changed.text.replace(b.quote, ""))
  assert.throws(() => replacePassage(changed, a, "无效"), /变化/)
  assert.throws(() => passageAt(text, { from: 1, to: 2 }), /重新/)
  assert.equal(sheet.text, text)
  assert.ok(confirmsScene("过。") && confirmsScene("这场就这样"))
  assert.ok(!["这种模式很好", "过一下这场", "继续看看", "没通过"].some(confirmsScene))
})

test("a literal instruction can pick a single option or approve the remainder, never silently rewrites", () => {
  assert.deepEqual(sceneInstruction("第②处改冷一点"), { kind: "revise", point: 2, prompt: "改冷一点" })
  assert.deepEqual(sceneInstruction("第一处用第2句"), { kind: "pick", point: 1, option: 2, approve: false })
  assert.deepEqual(sceneInstruction("第②处换成第二句，其余过。"), { kind: "pick", point: 2, option: 2, approve: true })
  assert.equal(sceneInstruction("我想知道第①处怎么想的"), undefined)
  assert.equal(sceneInstruction("第②处用第1句好不好？"), undefined)
  assert.equal(sceneInstruction("②的思路很好"), undefined)
})

test("one draft, bounded local options, no execution of ambiguous quotes or premise changes", () => {
  const out = parseScene(JSON.stringify({ ...result, draft: quote + quote, points: [result.points[0]] }), { action: "draft" })
  assert.deepEqual(out.edits, [])
  assert.equal(out.scene!.text, quote + quote)
  assert.equal(out.scene!.points.length, 0)
  const question = parseScene(JSON.stringify({ ...result, question: "揭开身份，还是继续隐瞒？" }), { action: "draft" })
  assert.equal(question.scene!.text, "")
  assert.ok(question.scene!.question)
  const blind = { action: "blind" as const, work: text, range: { from: 2, to: 2 + quote.length } }
  const optionsOut = parseScene(JSON.stringify({ version: "1", options }), blind)
  assert.deepEqual(new Set(optionsOut.scene!.options.map(o => o.text)), new Set(options.map(o => o.text)))
  assert.throws(() => parseScene(JSON.stringify({ version: "1", options: [options[0], options[0]] }), blind), /不足/)
  assert.throws(() => parseScene(JSON.stringify({ version: "1", reply: "只读", edits: [] }), { action: "audit" }), /格式/)
  assert.throws(() => parseScene('{"draft":', { action: "draft" }), /不完整/)
})

test("scenes use independent model instructions, a bounded preview and no proposal replay", async () => {
  const { home, book, req, gate } = await setup()
  const hub = new MemoryHub(home)
  const events: StreamEvent[] = []
  const cli = new Codex(home)
  const quoted = "从其他对话带来的落选内容"
  const request = { ...req, context: { history: [{ role: "user" as const, content: quoted }, { role: "assistant" as const, content: quoted }] } }
  try {
    assert.ok(bodySchema.safeParse(request).success)
    assert.throws(() => promptFor(book, { ...req, mode: "script" }, gate), /小说正文/)
    assert.throws(() => promptFor(book, { ...req, policy: "direct" }, gate), /小说正文/)
    assert.equal(bodySchema.safeParse({ ...req, scene: { action: "blind", work: "短", range: { from: 0, to: 2 } } }).success, false)
    const { bundle, packets, history } = await assemble(hub, book, request, gate, true)
    assert.equal(packets.length, 1)
    assert.deepEqual(history, [])
    assert.ok(!packets[0].input.includes(quoted))
    assert.ok(bundle.parts.some(p => p.id === "working-scene"))
    assert.match(writingModel(req).instructions, /一份连贯/)
    assert.doesNotMatch(writingModel(req).instructions, /首选稿/)
    const preview = { ...request.context, preview: bundle.stamp }
    await assert.rejects(assemble(hub, book, { ...req, context: preview, scene: { action: "audit", work: text } }, gate), /预览后/)
    let calls = 0
    cli.ask = async (project, _channel, input, _emit, _signal, task) => {
      calls++
      assert.equal(project, undefined)
      assert.equal(JSON.parse(input).workingScene.action, "draft")
      assert.ok(JSON.parse(input).requiredDocuments[0].text.includes("门外"))
      assert.deepEqual(task, writingModel(req))
      return { raw: JSON.stringify(result), model: "local-test", deltas: 1 }
    }
    await respond(hub, book, { ...req, context: preview }, gate, cli, e => events.push(e), new AbortController().signal, () => {})
    assert.equal(calls, 1)
    const final = events.at(-1)
    assert.ok(final?.type === "result")
    assert.equal(final.answer.scene?.text, text)
    assert.deepEqual(final.answer.edits, [])
    assert.equal(book.read(path).text, story)
  } finally { await hub.shutdown() }
})

test("versioned files are local, append-only, isolated by chapter and interoperable with scene checkpoints", async () => {
  const { book, sheet } = await setup()
  const store = (s: Scene) => sceneArchive(book, path, "novel", { op: "save", sheet: s }) as Promise<Scene>
  const dir = join(book.root, ".fiction-cowrite")
  assert.deepEqual(await sceneArchive(book, path, "novel", { op: "list" }), [])
  assert.equal(existsSync(dir), false)
  const first = await store(sheet)
  assert.equal(first.rev, 2)
  const blind = await store({ ...first, local: { ...passageAt(text, first.points[0]), options } })
  assert.equal(blind.rev, 3)
  const data = JSON.parse(readFileSync(join(dir, blind.scene, "00000003.json"), "utf8"))
  assert.equal(data.state.pending.draft, text)
  assert.equal(data.state.pending.local["1"], options[0].text)
  await assert.rejects(store(first), /已更新/)
  await assert.rejects(store({ ...blind, phase: "confirmed", local: undefined }), /盲选|局部/)
  await assert.rejects(sceneArchive(book, "正文/第二章.md", "novel", { op: "read", scene: blind.scene }), /已更新/)
  const settled = await store(replacePassage(blind, blind.local!, options[1].text))
  const reopened = await sceneArchive(book, path, "novel", { op: "read", scene: first.scene })
  assert.deepEqual(reopened, settled)
  const final = await store({ ...settled, phase: "confirmed" })
  assert.equal(final.rev, 5)
  const record = JSON.parse(readFileSync(join(dir, final.scene, "00000005.json"), "utf8"))
  assert.equal(record.state.pending, null)
  assert.equal(record.state.confirmed[0].text, settled.text)
  assert.equal(record.state.confirmed[0].choice, "accept")
  await assert.rejects(store(final), /已更新/)
  assert.equal(readdirSync(join(dir, final.scene)).length, 5)
  assert.ok(!book.refresh().files.some(name => name.includes("fiction-cowrite")))
  assert.equal(book.read(path).text, story)
  const broken = join(dir, first.scene.slice(0, -1) + (first.scene.endsWith("0") ? "1" : "0"))
  mkdirSync(broken)
  writeFileSync(join(broken, "00000001.json"), "unfinished")
  const list = await sceneArchive(book, path, "novel", { op: "list" }) as { scene: string; unavailable?: boolean }[]
  assert.equal(list.length, 2)
  assert.ok(list.find(s => s.scene === final.scene && !s.unavailable))
  assert.ok(list.find(s => s.unavailable))
})

test("archive refuses symlinks, traversal, protected and changed reading rules", async () => {
  const { home, book, sheet } = await setup()
  const save = () => sceneArchive(book, path, "novel", { op: "save", sheet })
  await assert.rejects(sceneArchive(book, path, "script", { op: "save", sheet }), /小说正文/)
  symlinkSync(home, join(book.root, ".fiction-cowrite"))
  await assert.rejects(save, /普通目录/)
  const another = await setup()
  await sceneArchive(another.book, path, "novel", { op: "save", sheet: another.sheet })
  await assert.rejects(sceneArchive(another.book, path, "novel", { op: "read", scene: "../other" }), /已更新/)
  writeFileSync(join(another.book.root, "资料/故事大纲.md"), "大纲变了。")
  await assert.rejects(sceneArchive(another.book, path, "novel", { op: "save", sheet: another.sheet }), /必读/)
})

test("working anchor preserves other paragraphs and blocks concurrent writes to the same paragraph", async () => {
  const { req, sheet } = await setup()
  const anchor = chapterAnchor(req, sheet.origin)
  const change = ChangeSet.of({ from: story.length, insert: "潮声。" }, story.length)
  const latest = change.apply(Text.of(story.split("\n"))).toString()
  assert.ok(applicable(move(anchor, change.desc), latest))
  const touch = ChangeSet.of({ from: 0, insert: "新" }, story.length)
  assert.equal(move(anchor, touch.desc).state, "conflict")
  assert.equal(scenePrefix("前文\n"), "\n")
  assert.equal(scenePrefix("前文\n\n"), "")
  assert.equal(scenePrefix(""), "")
})

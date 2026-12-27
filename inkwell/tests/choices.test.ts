import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { Codex } from "../server/codex.ts"
import { Book } from "../server/files.ts"
import { packagePrompt } from "../server/google.ts"
import { respond } from "../server/memory/chat.ts"
import { assemble } from "../server/memory/context.ts"
import { MemoryHub } from "../server/memory/hub.ts"
import { bodySchema, instructions, outputSchema, parseAnswer, promptFor, StreamPreview } from "../server/protocol.ts"
import { acknowledge, injection, writingGate } from "../server/rules.ts"
import { discussionText } from "../shared/choices.ts"
import { reconcile } from "../shared/edits.ts"
import { memoryDefaults } from "../shared/memory.ts"
import type { RequestBody, StreamEvent } from "../shared/types.ts"

const original = "夜色渐深。"
const ask: RequestBody = {
  project: "a".repeat(64), path: "正文/第一章.md", mode: "novel", provider: "codex", policy: "suggest",
  text: original, selection: { from: 0, to: original.length }, version: "draft", prompt: "润色选区。",
  refs: [], conversation: "choices"
}

async function project() {
  const storage = mkdtempSync(join(tmpdir(), "inkwell-choices-"))
  const root = join(storage, "作品")
  mkdirSync(join(root, "正文"), { recursive: true })
  mkdirSync(join(root, "资料"))
  writeFileSync(join(root, ask.path), original)
  writeFileSync(join(root, "资料/故事大纲.md"), "只写眼前的景物。")
  const book = new Book(root, storage)
  const gate = await writingGate(book, ask.path, ask.mode)
  acknowledge(book, ask.path, ask.mode, gate.identity)
  return { storage, book, request: { ...ask, project: book.info.id }, gate: await injection(book, ask.path, ask.mode) }
}

test("writing requests carry a numeric choice count with the same stage, scope and author rules", async () => {
  const { book, request, gate } = await project()
  assert.equal(bodySchema.parse(request).choiceCount, 3)
  assert.equal(JSON.parse(promptFor(book, request, gate)).choiceCount, 3)
  for (const choiceCount of [1, 3, 5]) {
    const body = bodySchema.parse({ ...request, choiceCount })
    const payload = JSON.parse(promptFor(book, body, gate))
    assert.equal(payload.choiceCount, choiceCount)
    assert.equal(payload.stage, gate.stage)
    assert.equal(payload.writingRules, gate.prompt)
    assert.equal(payload.requiredDocuments[0].text, "只写眼前的景物。")
    assert.equal(payload.selection, original)
    assert.equal(payload.version, ask.version)
  }
  for (const invalid of [0, 2, 4, 6, "3", null]) {
    assert.equal(bodySchema.safeParse({ ...request, choiceCount: invalid }).success, false)
  }
})

test("providers share strict writing output for single-anchor alternatives and independent advice", () => {
  const { edits, ideas } = outputSchema.properties
  assert.deepEqual(outputSchema.required, ["reply", "version", "edits", "ideas"])
  assert.deepEqual(edits.items.required, ["line", "original", "replacement", "title", "reason", "alternatives"])
  const alternatives = edits.items.properties.alternatives
  assert.deepEqual(alternatives.items.required, ["title", "reason", "text"])
  assert.deepEqual(ideas.items.required, ["title", "detail"])
  for (const s of [outputSchema, edits.items, alternatives.items, ideas.items]) {
    assert.equal(s.additionalProperties, false)
    assert.deepEqual(s.required, Object.keys(s.properties))
  }
  // Use the same provider subset as script-reading. Zod enforces bounds locally.
  assert.doesNotMatch(JSON.stringify(outputSchema), /"maxItems"|"maxLength"/)
  assert.match(instructions, /choiceCount/)
  assert.match(instructions, /同义/)
  assert.match(instructions, /事实.*检查/)
  assert.match(instructions, /超过 5 .*reply.*完整/)
  const google = packagePrompt("{}", [])
  assert.ok(google.includes(instructions) && google.includes(JSON.stringify(outputSchema)))
})

const alternative = { title: "听觉", reason: "用钟声交代时间。", text: "  远处报了十二响。\n" }
const edit = {
  line: 1, original, replacement: "邻家的灯也灭了。", title: "灯火", reason: "借细节收束。",
  alternatives: [alternative, { title: "删略", reason: "让下句直接起笔。", text: "" }]
}
const answer = { reply: "从景物入手。", version: ask.version, edits: [edit], ideas: [] }
const ideas = [
  { title: "借景", detail: "让最后一扇窗暗下来，衬出她仍在等。" },
  { title: "动作", detail: "手里的表翻了个面，时间留给读者去猜。" }
]

test("legacy edits remain unchanged and desktop handoff parsing preserves genuine text and deletions", () => {
  const legacy = { reply: "精简。", version: ask.version, edits: [{ line: 1, original, replacement: "夜深。" }] }
  assert.deepEqual(parseAnswer(JSON.stringify(legacy), ask), legacy)
  const parsed = parseAnswer(JSON.stringify(answer), ask)
  assert.deepEqual(parsed, answer)
  assert.deepEqual(parseAnswer(JSON.stringify(parsed), ask), parsed)
  assert.equal(reconcile(ask, parsed, [], original)[0].variants?.length, 3)
})

test("repeated versions and no-op alternatives are discarded without inventing a replacement", () => {
  const alternatives = [alternative, { ...alternative, text: edit.replacement },
    { ...alternative, text: original }, { ...alternative, title: "换个标题" }]
  const parsed = parseAnswer(JSON.stringify({ ...answer, edits: [{ ...edit, alternatives }] }), ask)
  assert.deepEqual(parsed.edits[0].alternatives, [alternative])
  const invalid = parseAnswer(JSON.stringify({ ...answer, edits: [{ ...edit, replacement: original }] }),
    { ...ask, policy: "direct" })
  assert.equal(invalid.edits[0].replacement, original)
  assert.equal(reconcile(ask, invalid, [], original)[0].state, "invalid")
})

test("discussion-only responses remove edits, deduplicate ideas by content and leave factual answers alone", () => {
  const advice: RequestBody = { ...ask, policy: "advice" }
  const raw = JSON.stringify({ ...answer, ideas: [...ideas, { ...ideas[0], title: "另一个标题" }] })
  const parsed = parseAnswer(raw, advice)
  assert.deepEqual(parsed, { ...answer, ideas, edits: [] })
  assert.deepEqual(parseAnswer(JSON.stringify(parsed), advice), parsed)
  assert.deepEqual(parseAnswer("文中没有提到。", advice), { reply: "文中没有提到。", version: ask.version, edits: [] })
})

test("author-specified option counts take precedence without confusing people or paragraphs for choices", async () => {
  const { book, request, gate } = await project()
  const cases = [
    ["只给我一版。", 1], ["给一条替换，简述理由。", 1], ["请给我两种写法。", 2], ["提供 4 个方案。", 4],
    ["只改第一段，写三个人物。", 5], ["列出十二条问题。", 5],
    ["我只需要一版。", 1], ["请给出一个版本。", 1], ["不要只给一版，给我三种写法。", 3],
    ["不要只给我一版。", 5], ["给我五版，算了，只要两种写法。", 2]
  ] as const
  for (const [prompt, expected] of cases) {
    const req: RequestBody = { ...request, prompt, choiceCount: 5 }
    assert.equal(JSON.parse(promptFor(book, req, gate)).choiceCount, expected)
    assert.equal(parseAnswer(JSON.stringify(answer), req).edits[0].alternatives?.length, Math.min(2, expected - 1))
  }
  const one: RequestBody = { ...ask, policy: "advice", choiceCount: 1 }
  assert.deepEqual(parseAnswer(JSON.stringify({ ...answer, ideas }), one).ideas, [ideas[0]])
})

test("common choice requests override the default throughout generation and parsing", async () => {
  const { book, request, gate } = await project()
  const five = [...ideas, { title: "留白", detail: "在开门前停笔。" },
    { title: "对白", detail: "门外的人只问几点了。" }, { title: "听觉", detail: "隔壁的钟慢了半拍。" }]
  const raw = JSON.stringify({ ...answer, edits: [], ideas: five })
  const cases = [
    ["给我五个选择。", 5], ["帮我写五版。", 5], ["我想要 5 版。", 5],
    ["请生成 5 个方案。", 5], ["请改写成五个版本。", 5],
    ["请润色这句台词『给我一版』，保留原意。", 3], ["改写“只要一版”，给我五种写法。", 5],
    ["原来的要求是「给我一版」。请换几个不同角度，给我 5 种具体方案，只讨论，不改正文。", 5],
    ["要五版。", 5], ["只给我一个选择。", 1], ["给我两个备选。", 2],
    ["不要五版。", 3], ["不要只给一个选择。", 3], ["不是要五版。", 3],
    ["不要写五版。", 3], ["我不是要写五版，只要一版。", 1],
    ["写五个人物，第一章要 500 字。", 3], ["要第五版。", 3]
  ] as const
  for (const [prompt, expected] of cases) {
    const req: RequestBody = { ...request, prompt, policy: "advice" }
    assert.equal(JSON.parse(promptFor(book, req, gate)).choiceCount, expected, prompt)
    assert.deepEqual(parseAnswer(raw, req).ideas, five.slice(0, expected), prompt)
  }
  const reply = Array.from({ length: 12 }, (_, i) => (i + 1) + ". 方向 " + (i + 1)).join("\n")
  const long = JSON.stringify({ ...answer, reply, edits: [] })
  assert.equal(parseAnswer(long, { ...request, policy: "advice", prompt: "给我十二个选择。" }).reply, reply)
})

test("incomplete, oversized or independently anchored variants cannot become direct edits", () => {
  const direct: RequestBody = { ...ask, policy: "direct" }
  for (const broken of [
    { ...edit, replacement: undefined }, { ...edit, alternatives: [{ title: "遗漏文字", reason: "未完成" }] },
    { ...edit, alternatives: [{ ...alternative, original: "别处" }] }, { ...edit, alternatives: Array(6).fill(alternative) },
    { ...edit, title: "太长".repeat(1000) }, { ...edit, alternatives: [{ ...alternative, text: "夜".repeat(80001) }] }
  ]) {
    assert.throws(() => parseAnswer(JSON.stringify({ ...answer, edits: [broken] }), direct), /格式/)
  }
  assert.throws(() => parseAnswer(JSON.stringify({ ...answer, ideas: Array(6).fill(ideas[0]) }), direct), /格式/)
  assert.throws(() => parseAnswer(JSON.stringify(answer).slice(0, -1), direct), /完整/)
})

test("streaming shows only the first proposal and never splices alternatives or competing edits together", () => {
  const raw = JSON.stringify({ ...answer, version: "old", edits: [edit, { ...edit, replacement: "冲突的改法" }] })
  const events: StreamEvent[] = []
  const preview = new StreamPreview(event => events.push(event))
  for (const ch of raw) preview.delta(ch)
  assert.deepEqual(events.at(-1), { type: "preview", reply: answer.reply, replacement: edit.replacement })
  assert.ok(events.every(e => e.type === "preview" && edit.replacement.startsWith(e.replacement)))
  const stale = parseAnswer(preview.raw, ask)
  assert.equal(stale.version, "old")
  assert.ok(reconcile(ask, stale, [], original).every(r => r.state === "invalid"))
})

test("choice count is visible in context and changing it invalidates the preview without extra packets", async () => {
  const { storage, book, request, gate } = await project()
  const hub = new MemoryHub(storage)
  hub.activate(book, true)
  const preview = await assemble(hub, book, { ...request, choiceCount: 5 }, gate, true)
  assert.equal(preview.bundle.requests, 1)
  assert.equal(JSON.parse(preview.packets[0].input).choiceCount, 5)
  assert.ok(preview.bundle.parts.some(p => p.required && p.text.includes("5 版") && p.id !== "system"))
  await assert.rejects(assemble(hub, book, { ...request, context: { preview: preview.bundle.stamp } }, gate), /预览后/)
})

test("the minimum context budget still fits a focused selection and its required reading", async () => {
  const { storage, book, request, gate } = await project()
  const hub = new MemoryHub(storage)
  hub.activate(book, true)
  hub.remember(book, { ...memoryDefaults, budget: 1500 })
  const preview = await assemble(hub, book, { ...request, text: original.repeat(100), choiceCount: 5 }, gate, true)
  assert.equal(preview.bundle.requests, 1)
  assert.ok(preview.bundle.tokens <= preview.bundle.budget)
  const payload = JSON.parse(preview.packets[0].input)
  assert.equal(payload.selection, original)
  assert.equal(payload.requiredDocuments[0].text, "只写眼前的景物。")
})

// Only the model transport is replaced. Use the actual writer, context budget and history.
async function runWriter(fixture: Awaited<ReturnType<typeof project>>, hub: MemoryHub, request: RequestBody,
  response: (part: number) => string) {
  const { storage, book, gate } = fixture
  const calls: string[] = []
  const events: StreamEvent[] = []
  const codex = new Codex(storage)
  codex.ask = async (_book, _channel, input, emit) => {
    calls.push(input)
    const preview = new StreamPreview(emit)
    preview.delta(response(calls.length))
    return { raw: preview.raw, deltas: preview.deltas, model: "local" }
  }
  await respond(hub, book, request, gate, codex, e => events.push(e), new AbortController().signal, () => {})
  const result = events.at(-1)
  assert.ok(result?.type === "result")
  return { answer: result.answer, events, calls }
}

test("one generation keeps all genuine ideas in the result and numbered conversation history, never edits", async () => {
  const f = await project()
  const hub = new MemoryHub(f.storage)
  try {
    const request: RequestBody = { ...f.request, choiceCount: 5, policy: "advice", prompt: "这段可以怎么收尾？" }
    const reply = { ...answer, ideas }
    const result = await runWriter(f, hub, request, () => JSON.stringify(reply))
    assert.equal(result.calls.length, 1)
    assert.deepEqual(result.answer, { ...reply, edits: [] })
    assert.ok(result.events.every(e => e.type !== "preview" || e.replacement === ""))
    const next = await assemble(hub, f.book, { ...request, prompt: "沿着第二个方向继续。" }, f.gate, true)
    assert.equal(next.history.at(-1)?.content, discussionText(reply))
    assert.match(next.packets[0].input, /2\. 动作/)
    assert.doesNotMatch(next.packets[0].input, /远处报了十二响/)
  } finally { await hub.shutdown() }
})

test("multipart checks keep ideas attributed to each part, ignore edits and propagate a stale version", async () => {
  const f = await project()
  const hub = new MemoryHub(f.storage)
  hub.activate(f.book, true)
  hub.remember(f.book, { ...memoryDefaults, budget: 3500 })
  const request: RequestBody = { ...f.request, text: "雨声渐紧。\n".repeat(1100), selection: { from: 0, to: 0 },
    policy: "direct", prompt: "检查全文", context: { allowBatch: true } }
  const preview = await assemble(hub, f.book, request, f.gate, true)
  assert.ok(preview.bundle.requests > 1)
  const result = await runWriter(f, hub, request, i => JSON.stringify({
    ...answer, version: i === 1 ? "stale" : request.version, ideas: [{ title: "景物", detail: "建议 " + i }]
  }))
  assert.equal(result.calls.length, preview.bundle.requests)
  assert.deepEqual(result.answer.edits, [])
  assert.notEqual(result.answer.version, request.version)
  for (const [i, input] of result.calls.entries()) {
    assert.match(JSON.parse(input).action, /空数组/)
    const heading = "第 " + (i + 1) + " / " + result.calls.length + " 段\n"
    assert.ok(result.answer.reply.includes(heading + discussionText({
      reply: answer.reply, ideas: [{ title: "景物", detail: "建议 " + (i + 1) }]
    })))
  }
})

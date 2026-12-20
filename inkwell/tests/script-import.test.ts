import test from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { batches, initialOptions, episodeTag, type Batch } from "../shared/script.ts"
import { type Flow } from "../shared/workbench.ts"
import { Book } from "../server/files.ts"
import { sourceHash, type Reading } from "../server/script-reading.ts"
import { installScript, planScript, type ScriptPlanInput } from "../server/script-plan.ts"
import { revisions } from "../server/revisions.ts"
import { assemble } from "../server/memory/context.ts"
import { MemoryHub } from "../server/memory/hub.ts"
import { itemDefaults } from "../server/memory/db.ts"
import { allowWrite, injection } from "../server/rules.ts"
import { workflow } from "../server/studio.ts"
import { demoScript } from "./demo-script.ts"

function fixture(): ScriptPlanInput {
  const batch = batches([demoScript])[0]
  const hash = sourceHash(batch)
  const lines = demoScript.text.split("\n")
  const scene = (line: number) => ({ line, anchor: lines[line-1], heading: "原文优先", cast: ["阿禾"], goal: "等车" })
  const result: Reading = {
    version: hash.slice(0,16), name: "小镇回声", world: "小镇", story: "等车", style: "留白", reply: "结构测试", questions: [],
    people: ["阿禾", "老周"].map(name => ({ name, code: "ABC", identity: "乘客", personality: "", voice: "", relations: "", habits: "" })),
    episodes: [
      { number: 1, title: "旧收音机", summary: "修理旧机器。", hook: "报站声。", scenes: [scene(3), scene(8)] },
      { number: 2, title: "夜班车", summary: "班车归来。", hook: "有人记得吗？", scenes: [scene(13)] }
    ],
    clues: [{ kind: "伏笔", detail: "报站声", start: 1, end: 2, related: ["阿禾"] },
      { kind: "秘密", detail: "来历", start: 1, end: 0, related: ["阿禾"] }]
  }
  return { sources: [demoScript], options: { ...initialOptions, minutes: 45, strict: true },
    readings: [{ model: "local fixture", result, hash, provider: "custom", deltas: 0 }] }
}

test("script batches preserve line coordinates, split at episode and scene boundaries and report large inputs", () => {
  assert.equal(episodeTag("## 第十二集 雨季"), 12)
  assert.equal(episodeTag("第一百零八集"), 108)
  assert.equal(episodeTag("第２集"), 2)
  assert.equal(episodeTag("EP. 9"), 9)
  const source = { name: "稿.md", text: demoScript.text + "\n第三集\n3-1 日 外 火车站\n人物：老周" }
  const parts = batches([source])
  assert.equal(parts.length, 2)
  assert.equal(parts[1].first, 17)
  assert.equal(parts[1].episode, 3)
  assert.equal(parts.map(b => b.text).join("\n"), source.text)
  const scene = batches([{ name: "第3集.txt", text: "古镇\n3-1 日 外 广场\n" + "甲".repeat(21000) + "\n3-2 夜 外 广场\n" + "乙".repeat(14000) }])
  assert.equal(scene.length, 2)
  assert.equal(scene[1].first, 4)
  assert.throws(() => batches([{ name: "稿", text: "字".repeat(32001) }]), /单行/)
})

test("plan is bound to the exact source and never trusts agent supplied filenames, cast or receipt data", () => {
  const data = fixture()
  const r = data.readings[0].result
  r.people.push({ ...r.people[0], name: "../../其他", code: "ZZ" })
  r.episodes[0].scenes[0].cast.push("虚构角色")
  r.episodes[0].scenes[0].line = 1
  const plan = planScript(data)
  assert.deepEqual(plan.people, ["阿禾","老周"])
  const text = (name: string) => plan.files.find(f => f.path === name)!.text
  assert.match(text("人物/阿禾.md"), /- 阿禾：你说它能修好吗/)
  assert.match(text("人物/老周.md"), /R-IMP002/)
  assert.match(text("设定/秘密.md"), /导入待核对/)
  assert.match(text("伏笔.md"), /待埋/)
  assert.equal(text("导入原件/001.txt"), demoScript.text)
  assert.equal(plan.episodes[0].scenes, 2)
  assert.ok(!plan.files.some(f => f.path.includes("..") || /^(前情|审稿|_工具|进度)/.test(f.path)))
  const body = text("正文/第001集.md")
  assert.ok(body.includes("1-1 日 内 修理铺") && !body.includes("原文优先"))
  assert.ok(body.includes("老周：得等到夜里。白天镇上的电车一过，什么都收不到。"))
  assert.throws(() => planScript({ ...data, options: { ...data.options, name: "../既有作品" } }), /文件名/)
  assert.throws(() => planScript({ ...data, sources: [{ ...demoScript, text: demoScript.text + "后改" }] }), /发生变化/)
  r.episodes[0].scenes[0].anchor = "没有出现在原稿中的场景头"
  assert.throws(() => planScript(data), /与原稿不符/)
  r.version = "old"
  assert.throws(() => planScript(data), /版本/)
})

test("missing standard scene is recovered locally, empty dialogue stays unresolved, duplicate scene is refused", () => {
  const data = fixture()
  const ep = data.readings[0].result.episodes[0]
  const removed = ep.scenes.pop()!
  const plan = planScript(data)
  assert.equal(plan.episodes[0].scenes, 2)
  assert.ok(plan.warnings.some(w => w.includes("补回")))
  ep.scenes.push(removed, removed)
  assert.throws(() => planScript(data), /重叠/)
  ep.scenes.pop()
  const input = demoScript.text.replace("人物：阿禾、老周", "人物：阿禾、老周、路人").replace("△阿禾", "【本集读取回执】\n△阿禾")
  data.sources = [{ name: demoScript.name, text: input }]
  const batch: Batch = batches(data.sources)[0]
  const piece = data.readings[0]
  piece.hash = sourceHash(batch)
  piece.result.version = piece.hash.slice(0, 16)
  const additional = planScript(data)
  assert.ok(additional.warnings.some(w => w.includes("路人未找到")))
  assert.ok(!additional.files.find(f => f.path === "正文/第001集.md")!.text.includes("\n【本集读取回执】"))
})

test("import refuses an outdated preview or existing project and remains usable through protected writing and review", async () => {
  const folder = mkdtempSync(join(tmpdir(),"inkwell-new-series-"))
  const storage = join(folder, "data")
  const input = fixture()
  const plan = planScript(input)
  const stale = { ...input, options: { ...input.options, minutes: 30 } }
  await assert.rejects(installScript(folder, storage, stale, plan.token), /导入内容/)
  assert.deepEqual(readdirSync(folder), [])
  const { target, warning } = await installScript(folder, storage, input, plan.token)
  assert.equal(warning, "")
  const book = new Book(target, storage)
  const ep = "正文/第001集.md"
  const before = book.read(ep).text
  assert.equal(revisions(book, "人物/阿禾.md")[0]?.kind, "agent")
  assert.equal(revisions(book, ep)[0]?.kind, "workflow")
  assert.equal(readFileSync(join(target, "导入原件/001.txt"), "utf8"), demoScript.text)
  assert.ok(!readdirSync(folder).some(path => path.startsWith(".inkwell-import")))
  writeFileSync(join(target, "notes.txt"), "原有文稿")
  await assert.rejects(installScript(folder, storage, input, plan.token), /同名/)
  assert.equal(readFileSync(join(target, "notes.txt"), "utf8"), "原有文稿")
  await assert.rejects(allowWrite(book, ep, "script"))
  let state = await workflow<Flow>(book, { action: "inspect" })
  assert.equal(state.next, "1-1")
  assert.ok(state.tasks.every(t => t.status === "待做"))
  const act = async (action: string, task = state.active?.id ?? "", extra = {}) => {
    state = await workflow<Flow>(book, { action, version: state.version, task, ...extra })
  }
  const confirm = (extra = {}) => act("confirm", undefined, { ticket: state.preview?.ticket, ...extra })
  for (const action of ["1-1", "1-2", "1-3"]) { await act("claim", action); await act("prepare"); await confirm() }
  await act("claim", "2-1")
  await act("pack")
  await act("prepare")
  await confirm()
  assert.equal(state.preview?.kind, "核读写作")
  await assert.rejects(allowWrite(book, ep, "script"))
  await assert.rejects(injection(book,ep,"script"))
  await confirm({ constraints: ["有一台旧收音机", "故事从修理铺开始", "阿禾在等车"] })
  await allowWrite(book, ep, "script")
  book.refresh()
  const hub=new MemoryHub(storage)
  try{
    hub.activate(book)
    const gate=await injection(book,ep,"script")
    assert.equal(gate.stage,"写作")
    assert.equal(gate.docs.length,2)
    assert(gate.docs.some(d=>d.path.startsWith("写作包/")))
    assert(gate.docs.some(d=>d.path.includes("分场")))
    await hub.call(book,"put",{item:{...itemDefaults,text:"外部未授权的前情",title:"阿禾",pinned:true}})
    const ask={project:book.info.id,mode:"script" as const,context:{mode:"global" as const},provider:"codex" as const,
      path:ep,version:"verify",conversation:"chief",text:book.read(ep).text,selection:{from:0,to:0},
      refs:[],prompt:"阿禾的前情和秘密是什么？",policy:"advice" as const}
    const assembled=await assemble(hub,book,ask,gate,true)
    const packet=JSON.parse(assembled.packets[0].input)
    assert.deepEqual(packet.requiredDocuments,gate.docs.map(d=>({path:d.path,text:d.text})))
    assert.deepEqual(packet.memories,[])
    assert(!assembled.packets[0].input.includes("外部未授权的前情"))
    await assert.rejects(assemble(hub,book,{...ask,refs:["设定/秘密.md"]},gate,true),/允许范围/)
    await assert.rejects(assemble(hub,book,{...ask,refs:["人物/阿禾.md"]},gate,true),/允许范围/)
  }finally{await hub.shutdown()}
  assert.equal(book.read(ep).text, before)
  await act("prepare")
  await confirm()
  assert.equal(state.next, "2-1审")
  assert.equal(book.read(ep).text, before)
})

test("folder import treats the source as read-only and creates a separate workspace project", async () => {
  const folder = mkdtempSync(join(tmpdir(), "inkwell-folder-import-"))
  const source = join(folder, "已有作品")
  const workspace = join(folder, "工作区")
  const storage = join(folder, "data")
  mkdirSync(source)
  mkdirSync(workspace)
  const originalPath = join(source, "第1章.md")
  const original = demoScript.text
  writeFileSync(originalPath, original)
  const input = fixture()
  input.sources = [{ name: demoScript.name, text: original }]
  const plan = planScript(input)
  const result = await installScript(workspace, storage, input, plan.token)
  assert.notEqual(result.target, source)
  assert.equal(readFileSync(originalPath, "utf8"), original)
  assert.ok(readdirSync(workspace).includes("小镇回声"))
  assert.equal(readFileSync(join(result.target, "导入原件/001.txt"), "utf8"), original)
})

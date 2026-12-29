import assert from "node:assert/strict"
import test from "node:test"
import type { Scene } from "../shared/scene.ts"
import { comparisonReport, contextWarning, limits, questions, responses, startComparison } from "../shared/scene-comparison.ts"

function sheet(scene: string, rev: number, text: string): Scene {
  return { scene, rev, text, phase: "draft", brief: "作者手稿里的私有方向", note: "试读意见", points: [],
    local: { from: 0, to: 1, quote: text[0], options: [{ text: "未采纳的候选", effect: "引用的后果" }] },
    origin: { from: 0, to: 2, prefix: "", identity: "rules", hash: "hash", original: "敏感",
      refs: [{ path: "资料/作者笔记.md", hash: "h" }] } }
}
const one = sheet("scene001", 2, "  他没说话。\n\n灯还亮着。")
const two = sheet("scene001", 3, "他说再等等。")
const notes = { premise: "只写进门。", differences: "止于雨夜。", impression: "保留空行。\n不解释。", reflection: "仍需斟酌。" }

test("compare distinct rounds or scenes without mutating or including original metadata", () => {
  const other = sheet("scene002", one.rev, "雨很快就停了。")
  assert.throws(() => startComparison(one, { ...other, scene: one.scene }), /不同/)
  assert.throws(() => startComparison(one, { ...two, text: one.text }), /相同/)
  const pair = startComparison(one, two, false)
  assert.deepEqual(pair.pair[0], { scene: one.scene, rev: one.rev, source: "第一份", text: one.text })
  assert.deepEqual(pair.pair[1], { scene: two.scene, rev: two.rev, source: "第二份", text: two.text })
  const reversed = startComparison(one, other, true)
  assert.equal(reversed.pair[0].text, other.text)
  assert.equal(reversed.pair[1].text, one.text)
  other.text = "之后的修改"
  assert.equal(reversed.pair[0].text, "雨很快就停了。")
  assert.equal(reversed.differentContext, false)
})

test("context changes are flagged without leaking reference paths and don't change the mapping", () => {
  const changed = startComparison(one, { ...two, references: [{ path: "资料/作者笔记.md", hash: "other" }] }, true)
  assert.equal(changed.differentContext, true)
  const votes = { [questions[0]]: "甲稿", [questions[1]]: "乙稿", [questions[2]]: "一样", [questions[3]]: "都不选" } as const
  const text = comparisonReport(changed, votes, notes)
  for (const s of [contextWarning, limits, "甲稿　第二份 · 第 3 轮", "乙稿　第一份 · 第 2 轮", ...Object.values(notes)])
    assert.ok(text.includes(s), s)
  questions.forEach((q, index) => assert.ok(text.includes(q + "　" + responses[index])))
  for (const s of [one.text, two.text, one.origin.original, one.brief, one.note, one.local!.options[0].text,
    one.local!.options[0].effect, one.origin.refs[0].path]) assert.ok(!text.includes(s), s)
})

test("no implicit winner or disclosure without a choice, including an undecided reading", () => {
  const reading = startComparison(one, two)
  assert.throws(() => comparisonReport(reading, {}, notes), /记录一项/)
  const text = comparisonReport(reading, { [questions[0]]: "未定" }, notes)
  assert.equal(text.split("　未定").length - 1, 4)
  assert.equal(text, comparisonReport(reading, { [questions[0]]: "未定" }, notes))
  assert.doesNotMatch(text, /胜者|定稿|推荐|更适合/)
})

test("record a paragraph source only where available without exporting its choices or premises", () => {
  const sequence = { scene: "prior", rev: 7, plans: ["未公开的构思"], prefix: "已定开头" }
  const reading = startComparison(one, { ...two, fromRounds: sequence }, true)
  const text = comparisonReport(reading, { [questions[3]]: "一样" }, notes)
  assert.ok(reading.differentContext)
  assert.match(text, /甲稿　第二份 · 来自共写记录 · 第 3 轮/)
  assert.doesNotMatch(text, /未公开的构思|已定开头|prior|逐段|整场生成/)
})

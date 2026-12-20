import test from "node:test"
import assert from "node:assert/strict"
import { ChangeSet, Text } from "@codemirror/state"
import { applicable, move, reconcile } from "../shared/edits.ts"
import type { Answer, Frame } from "../shared/types.ts"

const first = "秋天，海边下了一场雨。"
const text = [first, "她在等。", "潮水退了。"].join("\n\n")
const frame: Frame = { version: "V1", text, selection: { from: 0, to: first.length } }
const answer: Answer = { version: "V1", reply: "压缩了节奏。", edits: [{ line: 1, original: first, replacement: "秋雨落在海上。" }] }

test("modifying the third paragraph never replaces new text when the first is applied", () => {
  const insert = ChangeSet.of({ from: text.length, insert: "钟声响了。" }, text.length)
  const doc = insert.apply(Text.of(text.split("\n")))
  const [r] = reconcile(frame, answer, [insert.desc], doc.toString())
  assert.ok(applicable(r, doc.toString()))
  const revised = ChangeSet.of({ from: r.from, to: r.to, insert: r.replacement }, doc.length).apply(doc).toString()
  assert.equal(revised, text.replace(first, r.replacement) + "钟声响了。")
})

test("paragraph conflict includes unselected characters, IME insertion and edit-then-undo", () => {
  const part = { ...answer, edits: [{ ...answer.edits[0], original: "海边" }] }
  for (const from of [0, 2, first.length]) {
    const edit = ChangeSet.of({ from, insert: "雾" }, text.length)
    const back = edit.invert(Text.of(text.split("\n")))
    const [r] = reconcile(frame, part, [edit.desc, back.desc], text)
    assert.equal(r.state, "conflict")
    assert.equal(r.replacement, part.edits[0].replacement)
    assert.ok(!applicable(r, text))
  }
})

test("strict selection, stale versions and missing or ambiguous quotes are not applied", () => {
  const invalid = [
    { ...answer, version: "V0" },
    { ...answer, edits: [{ ...answer.edits[0], original: "她在等。" }] },
    { ...answer, edits: [{ ...answer.edits[0], original: "海 边" }] },
    { ...answer, edits: [{ ...answer.edits[0], original: "" }] }
  ]
  for (const response of invalid) assert.equal(reconcile(frame, response, [], text)[0].state, "invalid")
  const multiple = first + first
  const [r] = reconcile({ ...frame, text: multiple, selection: { from: 0, to: 0 } }, answer, [], multiple)
  assert.equal(r.state, "invalid")
  const pair = reconcile(frame, { ...answer, edits: [...answer.edits, { ...answer.edits[0], original: "海边" }] }, [], text)
  assert.deepEqual(pair.map(r => r.state), ["invalid", "invalid"])
})

test("a series of changes before a repeated quote maps using its position, including Unicode", () => {
  const original = first + "\n\n" + first + "\n\n结尾"
  const start = first.length + 2
  const changes = []
  let current = original
  let offset = start
  for (let i = 0; i < 40; i++) {
    const insert = i % 2 === 0 ? "🏮" : "人"
    const edit = ChangeSet.of({ from: 0, insert }, current.length)
    changes.push(edit.desc)
    current = insert + current
    offset += insert.length
  }
  const [r] = reconcile({ ...frame, text: original, selection: { from: start, to: start + first.length } }, answer, changes, current)
  assert.equal(r.state, "pending")
  assert.equal(r.from, offset)
  assert.ok(applicable(r, current))
  const touch = ChangeSet.of({ from: r.to, insert: "人" }, current.length)
  assert.equal(move(r, touch.desc).state, "conflict")
})

test("an empty document accepts a first draft only while it remains empty", () => {
  const empty = { ...frame, text: "", selection: { from: 0, to: 0 } }
  const draft = { ...answer, edits: [{ ...answer.edits[0], original: "" }] }
  assert.equal(reconcile(empty, draft, [], "")[0].state, "pending")
  const change = ChangeSet.of({ from: 0, insert: "新" }, 0)
  assert.equal(reconcile(empty, draft, [change.desc], "新")[0].state, "conflict")
})

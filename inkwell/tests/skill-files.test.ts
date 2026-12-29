import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { randomUUID } from "node:crypto"
import {
  existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  renameSync, rmSync, symlinkSync, writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Book, hash } from "../server/files.ts"
import { appendSkillFile, listSkillFiles, readSkillFile } from "../server/skill-files.ts"

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "inkwell-skill-"))
  t.after(() => rmSync(home, { recursive: true }))
  const folder = join(home, "book")
  const root = join(folder, ".fiction-cowrite")
  mkdirSync(folder)
  const book = new Book(folder, home)
  function file(scene: string, rev = 1) {
    const dir = join(root, scene)
    mkdirSync(dir, { recursive: true })
    return join(dir, String(rev).padStart(8, "0") + ".json")
  }
  return { book, root, folder, home, file }
}

const branch = () => "cw-0123456789abcdef-" + randomUUID()
const record = (scene: string, rev = 1) => ({
  state: { scene, rev, brief: "  夜里等船。  ", confirmed: [], pending: null },
  action: "start"
})
const options = {
  "1": { text: "先看船票。", effect: "晚一点看见窗外。" },
  "2": { text: "先看窗外。", effect: "先交代地点。" }
}

test("discover native and app scenes by metadata, then read exactly the requested round", t => {
  const { book, root, file } = fixture(t)
  assert.deepEqual(listSkillFiles(book), [])
  assert.throws(() => readSkillFile(book, "未开始"))
  assert.ok(!existsSync(root))
  const scene = "第七章_雪の駅-Été"
  const first = record(scene)
  writeFileSync(file(scene), JSON.stringify(first))
  const pending = { kind: "plan", focus: "先看到什么", options }
  const offer = { state: { ...first.state, rev: 2, pending, next: "等待选择" }, action: "offer" }
  writeFileSync(file(scene, 2), JSON.stringify(offer))
  const latest = {
    state: {
      ...first.state, rev: 9, extra: true, next: "核对原文",
      confirmed: [{ kind: "plan", round: 2, choice: "2", text: options[2].text },
        { kind: "prose", round: 4, choice: "delete", focus: "旧段", text: "" },
        { kind: "prose", round: 6, choice: "author", text: "  她没有开口。\n" }],
      pending: { kind: "prose", focus: "等船", original: "原句。", source_round: 7, draft: "  海面起雾了。\n\n她回头。 ",
        points: ["这一句也可以省去。"], options: {}, local: { "1": "天黑了。", "2": "天色暗了下来。" } }
    },
    action: "draft", feedback: "  保留停顿。🌙", extra: { mode: "draft" }
  }
  const raw = JSON.stringify(latest, null, 2) + "\n"
  const destination = file(scene, 9)
  writeFileSync(destination, raw)
  const iw = "iw-0123456789abcdef-" + randomUUID()
  writeFileSync(file(iw, 3), "{")
  writeFileSync(file("非法.路径"), "{}")
  writeFileSync(join(root, scene, "9999999.json"), "{}")
  const listed = listSkillFiles(book)
  assert.equal(listed.length, 2)
  assert.deepEqual(new Map(listed.map(r => [r.scene, r.rev])), new Map([[scene, 9], [iw, 3]]))
  assert.ok(listed.every(r => r.time > 0 && !("brief" in r)))
  assert.throws(() => readSkillFile(book, iw), /损坏/)
  const loaded = readSkillFile(book, scene)
  assert.deepEqual(loaded.record, latest)
  assert.deepEqual(loaded.state, latest.state)
  assert.equal(loaded.feedback, latest.feedback)
  assert.equal(loaded.stamp, hash(raw))
  assert.deepEqual(readSkillFile(book, scene, 1).record, first)
  assert.deepEqual(readSkillFile(book, scene, 2).record, offer)
  assert.equal(readFileSync(destination, "utf8"), raw)
})

test("reject mismatched snapshots, malformed choices and unsafe scene names", t => {
  const { book, file } = fixture(t)
  const scene = "ch03-s01"
  const initial = record(scene)
  const path = file(scene)
  writeFileSync(path, JSON.stringify(initial))
  for (const denied of ["..", "../ch03-s01", "a/b", "a\\b", ".", "a\0", "a".repeat(81), "未找到"]) {
    assert.throws(() => readSkillFile(book, denied))
  }
  for (const rev of [-1, 0, NaN, 0.1, 2, 100_000_000]) assert.throws(() => readSkillFile(book, scene, rev))
  const offer = { kind: "prose", focus: "门口", options }
  for (const bad of [
    { rev: 2 }, { scene: "other" }, { brief: "未配对\uD83C" }, { next: "\0" },
    { pending: { ...offer, options: { "1": options[1], "3": options[2] } } },
    { pending: { ...offer, options: { "1": options[1], "2": options[1] } } },
    { pending: { ...offer, options: { ...options, ["__proto__"]: options[1] } } },
    { pending: { ...offer, kind: "plan", draft: "正文。", options: {} } },
    { pending: { ...offer, draft: "正文。", options: {}, local: { "1": "只有一句。" } } },
    { confirmed: [{ kind: "plan", text: "", round: 1, choice: "delete" }] }
  ]) {
    writeFileSync(path, JSON.stringify({ action: "offer", state: { ...initial.state, ...bad } }))
    assert.throws(() => readSkillFile(book, scene))
  }
  writeFileSync(path, JSON.stringify({ ...initial, feedback: "长".repeat(100_001) }))
  assert.throws(() => readSkillFile(book, scene), /100000 个字符/)
  writeFileSync(path, JSON.stringify({ action: "direct", state: { ...initial.state, confirmed: Array(5001).fill(1) } }))
  assert.throws(() => readSkillFile(book, scene), /条目过多/)
  writeFileSync(path, Buffer.alloc(5_000_001))
  assert.throws(() => readSkillFile(book, scene), /5 MB/)
})

test("only append to a fresh cw branch, with monotonically increasing and immutable revisions", t => {
  const { book, root, file } = fixture(t)
  const scene = branch()
  for (const name of ["ch03-s01", "iw-" + randomUUID(), "../" + scene]) {
    assert.throws(() => appendSkillFile(book, name, 0, record(name)))
  }
  assert.throws(() => appendSkillFile(book, scene, 0, record(scene, 2)))
  assert.throws(() => appendSkillFile(book, scene, 1, record(scene, 2)))
  assert.ok(!existsSync(root))
  const initial = record(scene)
  appendSkillFile(book, scene, 0, initial)
  assert.equal(readFileSync(join(root, ".gitignore"), "utf8"), "*\n")
  const path = file(scene)
  const before = readFileSync(path)
  const next = { action: "offer", state: { ...initial.state, rev: 2, pending: { kind: "prose", focus: "窗前", options } } }
  appendSkillFile(book, scene, 1, next)
  assert.throws(() => appendSkillFile(book, scene, 0, initial), /变化/)
  assert.throws(() => appendSkillFile(book, scene, 1, { ...next, feedback: "写入冲突" }), /变化/)
  assert.throws(() => appendSkillFile(book, scene, 3, record(scene, 4)), /变化/)
  assert.deepEqual(readSkillFile(book, scene).record, next)
  assert.deepEqual(readFileSync(path), before)
  assert.deepEqual(readdirSync(join(root, scene)).sort(), ["00000001.json", "00000002.json"])
  const other = branch()
  writeFileSync(join(root, ".gitignore"), "自定义\n")
  appendSkillFile(book, other, 0, record(other))
  assert.equal(readFileSync(join(root, ".gitignore"), "utf8"), "自定义\n")
})

test("discovery, open and append never follow links or stale project handles", t => {
  for (const attack of ["root", "scene", "symlink", "hardlink", "moved"]) {
    const { book, home, folder, root } = fixture(t)
    const scene = branch()
    const out = join(home, "outside")
    const body = JSON.stringify(record(scene))
    writeFileSync(out, body)
    if (attack === "moved") {
      renameSync(folder, folder + "-old")
      mkdirSync(folder)
      assert.throws(() => listSkillFiles(book))
    } else if (attack === "root") {
      symlinkSync(home, root)
      assert.throws(() => listSkillFiles(book))
    } else {
      mkdirSync(root)
      const dir = join(root, scene)
      if (attack === "scene") symlinkSync(home, dir)
      else {
        mkdirSync(dir)
        const path = join(dir, "00000001.json")
        if (attack === "hardlink") linkSync(out, path)
        else symlinkSync(out, path)
      }
      assert.deepEqual(listSkillFiles(book), [])
    }
    assert.throws(() => readSkillFile(book, scene))
    assert.throws(() => appendSkillFile(book, scene, 0, record(scene)))
    assert.throws(() => appendSkillFile(book, scene, 1, record(scene, 2)))
    assert.equal(readFileSync(out, "utf8"), body)
    assert.ok(!existsSync(join(home, ".gitignore")))
  }
})

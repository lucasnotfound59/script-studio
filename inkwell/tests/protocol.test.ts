import test from "node:test"
import assert from "node:assert/strict"
import { codexEnv, refusal } from "../server/codex.ts"
import { endpoint } from "../server/custom.ts"
import { StreamPreview, parseAnswer, bodySchema } from "../server/protocol.ts"
import type { StreamEvent } from "../shared/types.ts"

test("subscription child environment excludes alternate credentials and routing variables", () => {
  const filtered = codexEnv({
    PATH: "path", HOME: "home", CODEX_HOME: "codex", LANG: "zh_CN",
    OPENAI_API_KEY: "excluded", CODEX_API_KEY: "excluded", OPENAI_BASE_URL: "excluded",
    CODEX_AUTH_TOKEN: "excluded", INKWELL_HOME: "excluded", NODE_OPTIONS: "excluded"
  })
  assert.deepEqual(filtered, { PATH: "path", HOME: "home", CODEX_HOME: "codex", LANG: "zh_CN" })
  assert.deepEqual(refusal("item/commandExecution/requestApproval"), { result: { decision: "decline" } })
  assert.deepEqual(refusal("item/fileChange/requestApproval"), { result: { decision: "decline" } })
  assert.deepEqual(refusal("item/permissions/requestApproval"), { result: { permissions: {}, scope: "turn" } })
  assert.ok(refusal("account/chatgptAuthTokens/refresh").error)
})

test("no incomplete JSON writes, Unicode streaming and advice-only policy", () => {
  const events: StreamEvent[] = []
  const preview = new StreamPreview(e => events.push(e))
  const obj = { reply: "他说：\"听，雨。\"\n然后笑了。", version: "test", edits: [{ line: 1, original: "夜", replacement: "黄昏" }] }
  const raw = JSON.stringify(obj).replace("黄", "\\u9ec4")
  for (const ch of raw) preview.delta(ch)
  assert.deepEqual(events.at(-1), { type: "preview", reply: obj.reply, replacement: "黄昏" })
  assert.deepEqual(parseAnswer(raw, { version: "test", policy: "suggest" }), obj)
  assert.deepEqual(parseAnswer(raw, { version: "test", policy: "advice" }).edits, [])
  assert.throws(() => parseAnswer(raw.slice(0, -1), { version: "test", policy: "direct" }))
  assert.throws(() => parseAnswer("这是一条非结构化回复", { version: "test", policy: "direct" }))
  assert.throws(() => bodySchema.parse({ prompt: "缺少文档" }))
})

test("custom provider accepts explicit Chat Completions URLs and refuses unsafe configuration", () => {
  assert.equal(endpoint("https://example.org/v1/").pathname, "/v1/chat/completions")
  assert.equal(endpoint("http://127.0.0.1:7001/chat/completions").pathname, "/chat/completions")
  assert.throws(() => endpoint("http://example.org/v1"))
  assert.throws(() => endpoint("https://example.org/v1?key=x"))
  assert.throws(() => endpoint("https://user@example.org/v1"))
  assert.throws(() => endpoint("file:///"))
})

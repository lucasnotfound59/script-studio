import test from "node:test"
import assert from "node:assert/strict"
import { codexEnv, refusal } from "../server/codex.ts"
import { Readable } from "node:stream"
import { endpoint, readUpstreamError } from "../server/custom.ts"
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
  assert.equal(endpoint("https://api.deepseek.com").pathname, "/chat/completions")
  assert.equal(endpoint("https://api.deepseek.com/").pathname, "/chat/completions")
  assert.equal(endpoint("http://127.0.0.1:7001/chat/completions").pathname, "/chat/completions")
  assert.throws(() => endpoint("http://example.org/v1"))
  assert.throws(() => endpoint("https://example.org/v1?key=x"))
  assert.throws(() => endpoint("https://user@example.org/v1"))
  assert.throws(() => endpoint("file:///"))
})

test("upstream error reader extracts, truncates and sanitizes HTTP error JSON up to 512 bytes", async () => {
  const mk = (text: string) => {
    const stream = Readable.from([Buffer.from(text, "utf8")])
    return stream
  }
  const msg401 = await readUpstreamError(mk(JSON.stringify({ error: { message: "Invalid key sk-secret1234567890 for model" } })), 401, "sk-secret1234567890")
  assert.match(msg401, /HTTP 401/)
  assert.match(msg401, /Invalid key/)
  assert.doesNotMatch(msg401, /sk-secret1234567890/)
  assert.match(msg401, /\[已隐藏\]/)

  const msgTop = await readUpstreamError(mk(JSON.stringify({ message: "quota exceeded" })), 429)
  assert.match(msgTop, /HTTP 429：quota exceeded/)

  const html = await readUpstreamError(mk("<html><body>502 Bad Gateway</body></html>"), 502)
  assert.equal(html, "自定义 API 返回 HTTP 502，请检查地址、模型及授权。")

  const long = await readUpstreamError(mk("x".repeat(2000)), 500)
  assert.match(long, /HTTP 500：x+…/)
  assert.ok(long.length < 260)

  const customSecret = await readUpstreamError(mk(JSON.stringify({ error: "bad token my-private-tok-99" })), 403, "my-private-tok-99")
  assert.doesNotMatch(customSecret, /my-private-tok-99/)
  assert.match(customSecret, /\[已隐藏\]/)
})

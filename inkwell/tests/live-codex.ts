// Deliberately excluded from npm test. This makes one real, metered ChatGPT subscription turn.
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { strict as assert } from "node:assert"
import { Codex } from "../server/codex.ts"
import { Book } from "../server/files.ts"
import { parseAnswer, promptFor } from "../server/protocol.ts"
import { reconcile } from "../shared/edits.ts"
import type { RequestBody } from "../shared/types.ts"

const root = mkdtempSync(join(tmpdir(), "inkwell-live-"))
const story = join(root, "book")
mkdirSync(story)
const path = "第一章.md"
const text = "秋天下了一场很大的雨。\n\n树已经秃了。\n\n老人在河边等船。"
writeFileSync(join(story, path), text)
const book = new Book(story, root)
const cli = new Codex(root)
try {
  const request: RequestBody = {
    project: book.info.id, conversation: "test", path, mode: "novel", provider: "codex", policy: "suggest",
    text, selection: { from: 0, to: text.indexOf("\n") }, version: "test-1", refs: [],
    prompt: "只润色选中的第一段，给一条替换建议，保留秋雨的意象。"
  }
  const account = await cli.check()
  process.stdout.write(JSON.stringify(account) + "\n")
  let previews = 0
  const result = await cli.ask(book, "sample", promptFor(book, request), e => {
    if (e.type === "preview") previews++
    if (e.type === "status") process.stdout.write(e.message + "\n")
  }, new AbortController().signal)
  const answer = parseAnswer(result.raw, request)
  const edits = reconcile(request, answer, [], text)
  process.stdout.write(JSON.stringify({ model: result.model, deltas: result.deltas, previews, answer }) + "\n")
  assert.ok(previews > 1 && result.deltas > 1)
  assert.equal(edits[0]?.state, "pending")
} finally {
  cli.disconnect()
}

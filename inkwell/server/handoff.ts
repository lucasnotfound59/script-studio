import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { promisify } from "node:util"
import type { Answer, RequestBody } from "../shared/types.ts"
import { desktopInfo } from "./google.ts"
import { Problem, type Book } from "./files.ts"
import { parseScene } from "./scene-model.ts"
import { parseAnswer, writingModel, type Emit } from "./protocol.ts"

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
function cleanupDir(parent: string, directory: string) {
  try {
    if (dirname(directory) !== parent || !uuidPattern.test(basename(directory))) return
    rmSync(directory, { recursive: true, force: true })
  } catch {
    // Cleanup failure should not overwrite the primary handoff result.
  }
}

interface Transfer {
  bookId: string
  directory: string
  app: string
  accept: (raw: string) => void
  cancel: () => void
}
const waits = new Map<string, Transfer>()

export async function handoffAction(book: Book, id: string, action: string, raw: string) {
  const state = waits.get(id)
  if (!state || state.bookId !== book.info.id) throw new Problem("这份交接已停止或过期，请新建请求。")
  if (action === "import") {
    state.accept(raw)
    return
  }
  if (action === "cancel") {
    state.cancel()
    return
  }
  const path = action === "folder" ? state.directory : state.app
  if (action !== "folder" && action !== "app") throw new Problem("未知的桌面操作。")
  if (realpathSync(state.directory) !== state.directory) throw new Problem("交接目录已变更。")
  try { await promisify(execFile)("open", [path], { timeout: 10000 }) }
  catch { throw new Problem("无法打开桌面应用或交接目录，请检查本机权限。") }
}

// No automation, credentials or access to the manuscript directory. The user
// chooses whether to give the desktop app this one isolated exchange folder.
export async function askDesktop(book: Book, req: RequestBody, input: string, emit: Emit, signal: AbortSignal) {
  const app = desktopInfo(req.provider)
  const label = req.provider === "gemini-app" ? "Gemini App" : "Antigravity App"
  const id = randomUUID()
  const parentRaw = join(book.state, "handoffs")
  mkdirSync(parentRaw, { recursive: true, mode: 0o700 })
  const parent = realpathSync(parentRaw)
  const directory = join(parent, id)
  mkdirSync(directory, { mode: 0o700 })
  const { instructions, outputSchema } = writingModel(req)
  const payload = [instructions.replace("不使用任何工具，不访问文件、命令、网络、插件、记忆或其他会话。", "仅允许按作者要求读取本次任务和写回复文件；不访问其他文件、命令、网络、插件、记忆或会话。"),
    "输出 JSON 格式 " + JSON.stringify(outputSchema), "本对话此前的讨论 " + JSON.stringify(req.scene ? [] : req.prior ?? []), "本轮输入 " + input].join("\n\n")
  const full = "# Inkwell · " + req.version + "\n\n" + payload +
    "\n\n如果你在一个交接文件夹内工作，只将 JSON 结果写到该文件夹的「回复.json」。不要访问其他文件。也可以只在对话里输出 JSON。"
  writeFileSync(join(directory, "任务.md"), full, { flag: "wx", mode: 0o600 })
  try {
    signal.throwIfAborted()
  } catch (error) {
    cleanupDir(parent, directory)
    throw error
  }
  const expiresAt = Date.now() + 60 * 60_000
  const answer = await new Promise<Answer>((resolve, reject) => {
    const clear = () => {
      clearInterval(poll)
      clearTimeout(timer)
      signal.removeEventListener("abort", abort)
      waits.delete(id)
      cleanupDir(parent, directory)
    }
    function abort() { clear(); reject(new Problem("已停止等待桌面回复。")) }
    function cancel() { clear(); reject(new Problem("已取消本次桌面交接。")) }
    function accept(value: string) {
      const parsed = req.scene ? parseScene(value, req.scene) : parseAnswer(value, req)
      if (parsed.version !== req.version) throw new Problem("交接版本不一致。请核对本次任务的版本号。")
      // Pass the validated answer through. Parsing the raw reply a second
      // time would shuffle the same blind round twice.
      clear(); resolve(parsed)
    }
    const output = join(directory, "回复.json")
    let last = ""
    const poll = setInterval(() => {
      if (!existsSync(output)) return
      try {
        const stat = lstatSync(output)
        if (realpathSync(output) !== output || !stat.isFile() || stat.isSymbolicLink() || stat.size > 1_000_000) {
          throw new Problem("请检查交接文件是否为普通 JSON 文件。")
        }
        const tag = stat.mtimeMs + "-" + stat.size
        if (last === tag) return
        last = tag
        const text = readFileSync(output, "utf8")
        if (!text.trim().startsWith("{")) throw new Problem("回复文件须为 JSON。")
        accept(text)
      } catch (err) {
        emit({ type: "status", message: err instanceof Problem ? err.message : "正在等待完整的回复文件…" })
      }
    }, 1200)
    const timer = setTimeout(() => { clear(); reject(new Problem("本次交接已超时，稿件仍保留。")) }, 60 * 60_000)
    signal.addEventListener("abort", abort, { once: true })
    waits.set(id, { bookId: book.info.id, directory, app, accept, cancel })
    emit({ type: "handoff", id, label, prompt: full, version: req.version, expiresAt })
  })
  return { answer, model: label, deltas: 0 }
}

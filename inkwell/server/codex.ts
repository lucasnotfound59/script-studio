import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import pkg from "../package.json" with { type: "json" }
import { mkdirSync, existsSync, readFileSync } from "node:fs"
import { createInterface } from "node:readline"
import { join } from "node:path"
import { z } from "zod"
import { Problem, atomic, hash, type Book } from "./files.ts"
import { writingTask, StreamPreview, type Emit } from "./protocol.ts"

const accountSchema = z.object({ account: z.object({ type: z.string() }).nullable() })
const threadSchema = z.object({
  thread: z.object({ id: z.string(), status: z.object({ type: z.string() }).optional() }),
  model: z.string(), modelProvider: z.string(),
  sandbox: z.object({ type: z.string(), networkAccess: z.boolean().optional() })
})
const turnSchema = z.object({ turn: z.object({ id: z.string() }) })
const inventorySchema = z.object({
  data: z.array(z.object({ name: z.string(), runtimeStatus: z.string().nullish(), tools: z.record(z.string(), z.unknown()) })),
  nextCursor: z.string().nullish()
})
const pendingTimeout = 75_000
type Pending = { resolve: (data: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }
type Notification = {
  threadId?: string; turnId?: string; itemId?: string; delta?: string
  turn?: { id: string; status: string; error?: { message?: string } }
  item?: { type: string; id: string; text?: string; phase?: string }
  willRetry?: boolean
}
type Turn = {
  threadId: string; id?: string; preview: StreamPreview; itemId?: string; final?: string
  emit: Emit; done: (raw: string) => void; fail: (e: Error) => void; signal: AbortSignal
}

export function codexEnv(source: NodeJS.ProcessEnv) {
  // Pass only the runtime environment. In particular, no API keys, auth tokens,
  // endpoint overrides, or Inkwell settings are handed to the CLI.
  const result: NodeJS.ProcessEnv = {}
  for (const name of ["PATH", "HOME", "TMPDIR", "USER", "LANG", "LC_ALL", "CODEX_HOME", "SHELL", "TERM"]) {
    if (source[name]) result[name] = source[name]
  }
  return result
}

export function refusal(method: string) {
  if (method === "item/commandExecution/requestApproval" || method === "item/fileChange/requestApproval") {
    return { result: { decision: "decline" } }
  }
  if (method === "item/permissions/requestApproval") return { result: { permissions: {}, scope: "turn" } }
  if (method === "mcpServer/elicitation/request") return { result: { action: "decline", content: null } }
  return { error: { code: -32601, message: "Inkwell accepts text responses only." } }
}

function notice(message?: string) {
  if (/limit|quota|usage|429|credits/i.test(message ?? "")) return "Codex 额度或速率受限，请稍后重试。不会切换到其他服务。"
  if (/401|unauth|login|sign in|expired/i.test(message ?? "")) return "请在 Codex 中检查 ChatGPT 登录状态，再重新连接。"
  if (/context|too long|too large/i.test(message ?? "")) return "上下文可能过长，请减少参考资料或新开对话。"
  return "Codex 请求失败，请检查连接后重试。正文已保留。"
}

class RpcError extends Problem {
  missing: boolean
  constructor(message?: string) {
    super(notice(message), 502)
    this.missing = /not found|no rollout|does not exist|unknown thread|no saved/i.test(message ?? "")
  }
}

export class Codex {
  private cwd: string
  private child?: ChildProcessWithoutNullStreams
  private init?: Promise<void>
  private seq = 0
  private pending = new Map<number, Pending>()
  private active = new Map<string, Turn>()
  private live = new Map<string, { id: string; model: string }>()
  private busy = new Set<string>()
  private extensions?: string[]
  constructor(storage: string) {
    this.cwd = join(storage, "codex-workspace")
    mkdirSync(this.cwd, { recursive: true, mode: 0o700 })
  }

  private send(data: unknown) {
    if (!this.child?.stdin.writable) throw new Problem("Codex 已断开，请重新连接。", 503)
    this.child.stdin.write(JSON.stringify(data) + "\n")
  }
  private call(method: string, params: unknown) {
    return new Promise<unknown>((resolve, reject) => {
      const id = ++this.seq
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Problem("Codex 连接超时，请重试。", 504))
        if (method !== "thread/unsubscribe") this.disconnect()
      }, method === "thread/unsubscribe" ? 5000 : pendingTimeout)
      this.pending.set(id, { resolve, reject, timer })
      try { this.send({ method, id, params }) }
      catch (e) {
        this.pending.delete(id)
        clearTimeout(timer)
        reject(e)
      }
    })
  }

  private receive(line: string) {
    const msg = JSON.parse(line) as {
      id?: number | string; method?: string; result?: unknown; error?: { message: string }; params?: Notification
    }
    if (msg.method && msg.id != null) {
      this.send({ id: msg.id, ...refusal(msg.method) })
      return
    }
    if (typeof msg.id === "number") {
      const pending = this.pending.get(msg.id)
      if (!pending) return
      this.pending.delete(msg.id)
      clearTimeout(pending.timer)
      if (msg.error) pending.reject(new RpcError(msg.error.message))
      else pending.resolve(msg.result)
      return
    }
    const p = msg.params
    const a = p?.threadId ? this.active.get(p.threadId) : undefined
    if (!a || !p || p.threadId !== a.threadId) return
    const turnId = p.turnId ?? p.turn?.id
    if (a.id && turnId !== a.id) return
    if (!a.id && turnId) a.id = turnId
    if (msg.method === "item/agentMessage/delta" && typeof p.delta === "string") {
      if (a.itemId !== p.itemId) { a.preview.raw = ""; a.itemId = p.itemId }
      a.preview.delta(p.delta)
    } else if (msg.method === "item/completed" && p.item?.type === "agentMessage" && p.item.phase !== "commentary") {
      a.final = p.item.text
    } else if (msg.method === "error" && p.willRetry) {
      a.emit({ type: "status", message: "Codex 正在重新连接…" })
    } else if (msg.method === "turn/completed" && p.turn) {
      if (p.turn.status === "completed" && !a.signal.aborted) a.done(a.final || a.preview.raw)
      else if (p.turn.status === "interrupted" || a.signal.aborted) a.fail(new Problem("已停止生成。"))
      else a.fail(new Problem(notice(p.turn.error?.message), 502))
    }
  }

  disconnect(reason = "Codex 已断开。稿件仍可编辑，请重新连接后重试。") {
    const child = this.child
    this.child = undefined
    this.init = undefined
    this.live.clear()
    this.extensions = undefined
    const error = new Problem(reason, 503)
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error) }
    this.pending.clear()
    for (const turn of [...this.active.values()]) turn.fail(error)
    if (child && child.exitCode === null && !child.killed) {
      child.stdin.end()
      const timer = setTimeout(() => { if (child.exitCode === null) child.kill("SIGTERM") }, 2500)
      timer.unref()
      child.once("exit", () => clearTimeout(timer))
    }
  }

  private async start() {
    const disabled = ["plugins", "apps", "memories", "shell_tool", "computer_use", "browser_use", "image_generation", "remote_plugin"]
    const args = ["app-server", "--stdio", "-c", 'model_provider="openai"', "-c", 'web_search="disabled"',
      ...disabled.flatMap(name => ["--disable", name])]
    const child = spawn("codex", args, { cwd: this.cwd, env: codexEnv(process.env), stdio: "pipe" })
    this.child = child
    const failed = () => { if (child === this.child) this.disconnect() }
    child.on("error", () => {
      if (child === this.child) this.disconnect("找不到可用的 Codex CLI。你可以先离线写作，或在设置中选择其他 AI 服务。")
    })
    child.on("exit", failed)
    child.stdin.on("error", failed)
    child.stdout.on("error", failed)
    // Never forward or persist the CLI's diagnostic stream, which can include account data.
    child.stderr.resume()
    createInterface({ input: child.stdout }).on("line", line => {
      if (this.child !== child) return
      try { this.receive(line) }
      catch (e) { this.disconnect(e instanceof Problem ? e.message : "Codex 的消息格式异常，请重新连接。") }
    })
    await this.call("initialize", { clientInfo: { name: "inkwell", title: "Inkwell", version: pkg.version }, capabilities: null })
    this.send({ method: "initialized", params: {} })
  }

  // The CLI merges an empty MCP table with inherited settings. Disable each
  // registered service on this thread, then verify the effective runtime before
  // submitting any text. Do not edit the user's configuration.
  private async inventory(threadId?: string) {
    const names: string[] = []
    let cursor: string | undefined
    do {
      const result = inventorySchema.parse(await this.call("mcpServerStatus/list", {
        detail: "toolsAndAuthOnly", threadId, cursor, limit: 100
      }))
      for (const entry of result.data) {
        if (threadId && (entry.runtimeStatus !== "disabled" || Object.keys(entry.tools).length)) {
          this.extensions = undefined
          throw new Problem("本会话无法隔离外部工具，未发送稿件。请重新连接或检查 Codex 版本。")
        }
        names.push(entry.name)
      }
      cursor = result.nextCursor ?? undefined
    } while (cursor)
    return names
  }

  async check() {
    this.init ??= this.start()
    await this.init
    const result = accountSchema.parse(await this.call("account/read", { refreshToken: false }))
    if (result.account?.type !== "chatgpt") throw new Problem("未检测到 ChatGPT 登录。请先在 Codex 中登录 ChatGPT，本应用不会切换到 API 计费。", 403)
    return { auth: "chatgpt", provider: "openai" }
  }

  async ask(book: Book | undefined, channel: string, input: string, emit: Emit, signal: AbortSignal, task = writingTask, continuedInput?:string) {
    const key = book ? join(book.state, "threads", hash(channel) + ".json") : "import:" + hash(channel)
    let temporary = ""
    if (this.busy.has(key)) throw new Problem("这条对话仍在生成，请稍后重试。", 409)
    this.busy.add(key)
    try {
      emit({ type: "status", message: "正在连接本机 Codex…" })
      await this.check()
      signal.throwIfAborted()
      if (book) mkdirSync(join(book.state, "threads"), { recursive: true, mode: 0o700 })
      let session = this.live.get(key)
      let continuing=!!session
      if (!session) {
        emit({ type: "status", message: "正在确认只读权限和工具隔离…" })
        this.extensions ??= await this.inventory()
        signal.throwIfAborted()
        const disabled = Object.fromEntries(this.extensions.map(name => [name, { enabled: false }]))
        const config = {
          config: { mcp_servers: disabled, web_search: "disabled" },
          modelProvider: "openai", cwd: this.cwd, sandbox: "read-only", approvalPolicy: "on-request",
          developerInstructions: task.instructions, ...(!book && { ephemeral: true })
        }
        let thread
        if (book && existsSync(key)) {
          const { id } = JSON.parse(readFileSync(key, "utf8"))
          emit({ type: "status", message: "正在恢复上次对话…" })
          try {
            thread = threadSchema.parse(await this.call("thread/resume", { ...config, threadId: id, excludeTurns: true }))
            continuing=true
          } catch (e) {
            if (!(e instanceof RpcError && e.missing)) throw e
            emit({ type: "status", message: "原会话已不可用，已开新对话。" })
          }
        }
        thread ??= threadSchema.parse(await this.call("thread/start", config))
        if (!book) temporary = thread.thread.id
        if (thread.modelProvider !== "openai" || thread.sandbox.type !== "readOnly" || thread.sandbox.networkAccess) {
          throw new Problem("Codex 的服务商或只读权限不符合要求，未发送稿件。")
        }
        if (thread.thread.status?.type === "active") throw new Problem("这个会话仍在运行，请稍后重试或新开对话。")
        session = { id: thread.thread.id, model: thread.model }
        if (book) {
          atomic(key, JSON.stringify(session))
          this.live.set(key, session)
        }
      }
      signal.throwIfAborted()
      const { id: threadId, model } = session
      await this.inventory(threadId)
      signal.throwIfAborted()
      if (this.active.has(threadId)) throw new Problem("请等待同一线程的请求完成。", 409)
      const preview = new StreamPreview(emit)
      emit({ type: "status", message: "Codex 正在阅读…" })
      const raw = await new Promise<string>((resolve, reject) => {
        const abort = () => {
          if (turn.id) {
            this.call("turn/interrupt", { threadId, turnId: turn.id }).catch(error => {
              if (this.active.get(threadId) === turn) turn.fail(error)
            })
          }
          stopTimer ??= setTimeout(() => {
            if (this.active.get(threadId) === turn) turn.fail(new Problem("当前对话停止超时，请稍后再试。"))
          }, 12_000)
        }
        let stopTimer: NodeJS.Timeout | undefined
        const timer = setTimeout(abort, 8 * 60_000)
        const finish = () => {
          clearTimeout(timer)
          clearTimeout(stopTimer)
          signal.removeEventListener("abort", abort)
          this.active.delete(threadId)
        }
        const turn: Turn = {
          threadId, preview, emit, signal,
          done: value => { finish(); resolve(value) },
          fail: error => { finish(); reject(error) }
        }
        this.active.set(threadId, turn)
        signal.addEventListener("abort", abort, { once: true })
        this.call("turn/start", {
          threadId, input: [{ type: "text", text: continuing&&continuedInput?continuedInput:input, text_elements: [] }],
          outputSchema: task.outputSchema, effort: "low", sandboxPolicy: { type: "readOnly", networkAccess: false },
          approvalPolicy: "on-request"
        }).then(result => {
          if (this.active.get(threadId) !== turn) return
          turn.id = turnSchema.parse(result).turn.id
          if (signal.aborted) abort()
        }).catch(error => { if (this.active.get(threadId) === turn) turn.fail(error) })
      })
      return { raw, deltas: preview.deltas, model }
    } finally {
      this.busy.delete(key)
      if (temporary && this.child) {
        // The import lives for one turn and cannot be resumed as a project conversation.
        await this.call("thread/unsubscribe", { threadId: temporary }).catch(() => {
          console.warn("The temporary reading thread could not be released immediately.")
        })
      }
    }
  }
}

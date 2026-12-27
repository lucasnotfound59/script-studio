import { spawn, type ChildProcess } from "node:child_process"
import { realpathSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import type {
  HostCallMethod,
  HostToWorkerMessage,
  PluginHostEvent,
  PluginPermission,
  PluginProjectGrant,
  PluginStatus,
  WorkerToHostMessage
} from "../../shared/plugins.ts"

export const PLUGIN_RPC_TIMEOUT_MS = 30_000
export const PLUGIN_READY_TIMEOUT_MS = 15_000
export const PLUGIN_SHUTDOWN_TIMEOUT_MS = 5_000

export interface PluginWorkerConfig {
  pluginId: string
  apiVersion: number
  pluginDir: string
  workerEntry: string
  permissions: PluginPermission[]
  projectGrants: Record<string, PluginProjectGrant>
  dataDir: string
  jitless: boolean
  onHostCall: (method: HostCallMethod, params: Record<string, unknown>) => Promise<unknown>
  onStatusChange?: (status: PluginStatus, error?: string) => void
}

type PendingRpc = {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

function bootstrapScriptPath(): string {
  // Dev mode runs TS directly (`server/plugins/runtime.ts` -> `server/plugins/bootstrap.ts`).
  // Bundled mode places `plugin-bootstrap.mjs` right next to `main.mjs`.
  if (import.meta.url.endsWith(".ts")) {
    return fileURLToPath(new URL("./bootstrap.ts", import.meta.url))
  }
  return fileURLToPath(new URL("./plugin-bootstrap.mjs", import.meta.url))
}

function sanitizeWorkerError(message: string): string {
  return message.replace(/\s+/g, " ").trim().slice(0, 320)
}

export class PluginWorkerHandle {
  readonly pluginId: string
  status: PluginStatus = "stopped"
  lastError?: string

  private readonly config: PluginWorkerConfig
  private child?: ChildProcess
  private pendingRpcs = new Map<string, PendingRpc>()
  private rpcSeq = 0
  private stopping = false
  private readyPromise?: Promise<void>
  private shutdownPromise?: Promise<void>
  private stderrTail = ""

  constructor(config: PluginWorkerConfig) {
    this.pluginId = config.pluginId
    this.config = config
  }

  private setStatus(next: PluginStatus, error?: string) {
    this.status = next
    this.lastError = error
    this.config.onStatusChange?.(next, error)
  }

  private send(msg: HostToWorkerMessage) {
    if (this.child && this.child.connected && !this.child.killed) {
      try {
        this.child.send(msg)
      } catch (error) {
        this.setStatus("error", sanitizeWorkerError((error as Error).message))
      }
    }
  }

  private failPending(reason: string) {
    for (const pending of this.pendingRpcs.values()) {
      clearTimeout(pending.timer)
      pending.reject(new Error(reason))
    }
    this.pendingRpcs.clear()
  }

  async start(): Promise<void> {
    if (this.readyPromise) return this.readyPromise
    this.stopping = false
    this.stderrTail = ""

    const bootstrapPath = realpathSync(bootstrapScriptPath())
    const pluginDir = realpathSync(this.config.pluginDir)
    const workerEntry = realpathSync(resolve(this.config.workerEntry))

    const args: string[] = []
    if (this.config.jitless || process.execArgv.includes("--jitless")) {
      args.push("--jitless")
    }
    args.push("--permission")
    args.push(`--allow-fs-read=${bootstrapPath}`)
    args.push(`--allow-fs-read=${pluginDir}`)

    let dataDir = ""
    if (this.config.permissions.includes("plugin.storage") && this.config.dataDir) {
      dataDir = realpathSync(this.config.dataDir)
      args.push(`--allow-fs-read=${dataDir}`)
      args.push(`--allow-fs-write=${dataDir}`)
    }
    args.push(bootstrapPath)

    const env: Record<string, string> = {
      LANG: "en_US.UTF-8",
      TMPDIR: process.env.TMPDIR || ""
    }

    const child = spawn(process.execPath, args, {
      cwd: pluginDir,
      env,
      stdio: ["ignore", "pipe", "pipe", "ipc"]
    })
    this.child = child

    // Drain stdout without echoing potentially sensitive plugin text into host logs.
    child.stdout?.on("data", () => {})
    child.stderr?.on("data", (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString("utf8")).slice(-600)
    })

    this.readyPromise = new Promise<void>((resolveReady, rejectReady) => {
      let settled = false
      const readyTimer = setTimeout(() => {
        if (settled) return
        settled = true
        const msg = "插件启动超时。"
        this.setStatus("error", msg)
        void this.forceKill()
        rejectReady(new Error(msg))
      }, PLUGIN_READY_TIMEOUT_MS)

      const finishReady = (err?: Error) => {
        if (settled) return
        settled = true
        clearTimeout(readyTimer)
        if (err) rejectReady(err)
        else resolveReady()
      }

      child.on("message", (raw: unknown) => {
        if (!raw || typeof raw !== "object") return
        const msg = raw as WorkerToHostMessage
        switch (msg.type) {
          case "worker:ready":
            this.setStatus("running")
            finishReady()
            break
          case "worker:error": {
            const safe = sanitizeWorkerError(msg.message || "插件运行出错。")
            if (!settled) {
              this.setStatus("error", safe)
              finishReady(new Error(safe))
            } else {
              this.lastError = safe
              this.config.onStatusChange?.(this.status, safe)
            }
            break
          }
          case "worker:rpc-result": {
            const pending = this.pendingRpcs.get(msg.reqId)
            if (!pending) return
            this.pendingRpcs.delete(msg.reqId)
            clearTimeout(pending.timer)
            if (msg.ok) pending.resolve(msg.result)
            else pending.reject(new Error(sanitizeWorkerError(msg.error || "插件方法调用失败。")))
            break
          }
          case "worker:call":
            void this.config
              .onHostCall(msg.method, msg.params ?? {})
              .then(result => {
                this.send({ type: "host:call-result", reqId: msg.reqId, ok: true, result })
              })
              .catch(error => {
                this.send({
                  type: "host:call-result",
                  reqId: msg.reqId,
                  ok: false,
                  error: sanitizeWorkerError(error instanceof Error ? error.message : String(error))
                })
              })
            break
          case "worker:shutdown-ack":
            break
          default:
            break
        }
      })

      child.once("error", error => {
        const msg = sanitizeWorkerError("无法启动插件进程：" + error.message)
        this.child = undefined
        this.failPending(msg)
        this.setStatus("error", msg)
        finishReady(new Error(msg))
      })

      child.once("exit", (code, signal) => {
        this.child = undefined
        const wasStopping = this.stopping
        const exitReason = wasStopping
          ? "插件已停止。"
          : sanitizeWorkerError(
              `插件进程异常退出 (${signal ?? code ?? "unknown"})` +
                (this.stderrTail ? `：${this.stderrTail}` : "")
            )
        this.failPending(exitReason)
        if (wasStopping) {
          this.setStatus("stopped")
          finishReady()
        } else {
          this.setStatus("error", exitReason)
          finishReady(new Error(exitReason))
        }
      })

      this.send({
        type: "host:init",
        pluginId: this.config.pluginId,
        apiVersion: this.config.apiVersion,
        workerEntry,
        permissions: this.config.permissions,
        projectGrants: this.config.projectGrants,
        dataDir
      })
    })

    return this.readyPromise
  }

  updateGrants(projectGrants: Record<string, PluginProjectGrant>) {
    this.config.projectGrants = { ...projectGrants }
    if (this.status === "running") {
      this.send({ type: "host:grants-updated", projectGrants: this.config.projectGrants })
    }
  }

  dispatchEvent(event: PluginHostEvent): boolean {
    if (this.status !== "running" || this.stopping) return false
    this.send({ type: "host:event", event })
    return true
  }

  async callRpc(method: string, params: unknown, projectId?: string): Promise<unknown> {
    if (this.status !== "running" || this.stopping || !this.child?.connected) {
      throw new Error("插件当前未在运行。")
    }
    const reqId = "r-" + (++this.rpcSeq)
    return new Promise<unknown>((resolveRpc, rejectRpc) => {
      const timer = setTimeout(() => {
        this.pendingRpcs.delete(reqId)
        rejectRpc(new Error("插件操作超时（30 秒）。"))
      }, PLUGIN_RPC_TIMEOUT_MS)
      this.pendingRpcs.set(reqId, { resolve: resolveRpc, reject: rejectRpc, timer })
      this.send({ type: "host:rpc", reqId, method, params, projectId })
    })
  }

  private async forceKill(): Promise<void> {
    const child = this.child
    if (!child) return
    this.stopping = true
    try {
      child.kill("SIGKILL")
    } catch {
      // Child may have already exited.
    }
    await new Promise<void>(resolveWait => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolveWait()
        return
      }
      child.once("exit", () => resolveWait())
      setTimeout(resolveWait, 1000).unref()
    })
  }

  async stop(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise
    this.stopping = true
    const child = this.child
    if (!child) {
      this.setStatus("stopped")
      return
    }
    this.failPending("插件正在停止。")
    this.shutdownPromise = new Promise<void>(resolveStop => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        clearTimeout(killTimer)
        this.child = undefined
        this.setStatus("stopped")
        resolveStop()
      }
      const killTimer = setTimeout(() => {
        try {
          child.kill("SIGKILL")
        } catch {
          // Already exited.
        }
        setTimeout(finish, 500).unref()
      }, PLUGIN_SHUTDOWN_TIMEOUT_MS)
      killTimer.unref()
      child.once("exit", finish)
      this.send({ type: "host:shutdown" })
    })
    return this.shutdownPromise
  }
}

import { registerHooks } from "node:module"
import { pathToFileURL } from "node:url"
import type {
  HostCallMethod,
  HostToWorkerMessage,
  PluginContext,
  PluginHostEvent,
  PluginPermission,
  PluginProjectGrant,
  PluginWorkerModule,
  WorkerToHostMessage
} from "../../shared/plugins.ts"

const BLOCKED_MODULES = new Set([
  "http",
  "https",
  "http2",
  "net",
  "tls",
  "dns",
  "dgram",
  "child_process",
  "worker_threads",
  "cluster",
  "inspector",
  "repl",
  "internal"
])

const BLOCKED_BINDINGS = new Set([
  "tcp_wrap",
  "udp_wrap",
  "pipe_wrap",
  "tls_wrap",
  "http_parser",
  "cares_wrap",
  "process_wrap",
  "spawn_sync",
  "inspector"
])

function isBlockedModule(specifier: string): boolean {
  const withoutQuery = specifier.split(/[?#]/, 1)[0]
  const bare = withoutQuery.startsWith("node:") ? withoutQuery.slice(5) : withoutQuery
  const root = bare.split("/")[0]
  return BLOCKED_MODULES.has(root)
}

// Install hard runtime guards before loading any plugin code.
function lockDownRuntime() {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (isBlockedModule(specifier)) {
        throw new Error("Plugin runtime blocked restricted module: " + specifier)
      }
      return nextResolve(specifier, context)
    }
  })

  const origGetBuiltin = (process as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule
  if (typeof origGetBuiltin === "function") {
    Object.defineProperty(process, "getBuiltinModule", {
      value(id: string) {
        if (typeof id === "string" && isBlockedModule(id)) {
          throw new Error("Plugin runtime blocked restricted module: " + id)
        }
        return origGetBuiltin.call(process, id)
      },
      writable: false,
      configurable: false
    })
  }

  const procWithBinding = process as { binding?: (name: string) => unknown }
  if (typeof procWithBinding.binding === "function") {
    const origBinding = procWithBinding.binding
    Object.defineProperty(process, "binding", {
      value(name: string) {
        if (typeof name === "string" && BLOCKED_BINDINGS.has(name)) {
          throw new Error("Plugin runtime blocked restricted binding: " + name)
        }
        return origBinding.call(process, name)
      },
      writable: false,
      configurable: false
    })
  }

  const blockNetwork = () => {
    throw new Error("Network access is disabled in plugin workers.")
  }
  Object.defineProperty(globalThis, "fetch", { value: blockNetwork, writable: false, configurable: false })
  if ("WebSocket" in globalThis) {
    Object.defineProperty(globalThis, "WebSocket", { value: blockNetwork, writable: false, configurable: false })
  }
  if ("EventSource" in globalThis) {
    Object.defineProperty(globalThis, "EventSource", { value: blockNetwork, writable: false, configurable: false })
  }
  if ("XMLHttpRequest" in globalThis) {
    Object.defineProperty(globalThis, "XMLHttpRequest", { value: blockNetwork, writable: false, configurable: false })
  }
}

lockDownRuntime()

function sanitizeError(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as NodeJS.ErrnoException).code
    const msg = error.message.slice(0, 400)
    return code ? `${error.name} (${code}): ${msg}` : `${error.name}: ${msg}`
  }
  return String(error).slice(0, 400)
}

function send(message: WorkerToHostMessage) {
  if (typeof process.send === "function" && process.connected) {
    process.send(message)
  }
}

type PendingCall = {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

const pendingCalls = new Map<string, PendingCall>()
const eventHandlers = new Set<(event: PluginHostEvent) => void | Promise<void>>()
const rpcHandlers = new Map<string, (params: unknown, meta?: { projectId?: string }) => unknown | Promise<unknown>>()

let callSeq = 0
let initialized = false
let shuttingDown = false
let activeModule: PluginWorkerModule | undefined
let currentGrants: Record<string, PluginProjectGrant> = {}
let grantedPermissions: PluginPermission[] = []

function callHost<T>(method: HostCallMethod, params: Record<string, unknown> = {}): Promise<T> {
  if (shuttingDown || !process.connected) {
    return Promise.reject(new Error("Plugin host connection is closed."))
  }
  const reqId = "c-" + (++callSeq)
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingCalls.delete(reqId)
      reject(new Error("Host call timed out: " + method))
    }, 30_000)
    pendingCalls.set(reqId, { resolve: resolve as (v: unknown) => void, reject, timer })
    send({ type: "worker:call", reqId, method, params })
  })
}

function failAllPending(reason: string) {
  for (const entry of pendingCalls.values()) {
    clearTimeout(entry.timer)
    entry.reject(new Error(reason))
  }
  pendingCalls.clear()
}

function buildContext(init: Extract<HostToWorkerMessage, { type: "host:init" }>): PluginContext {
  grantedPermissions = [...init.permissions]
  currentGrants = { ...init.projectGrants }
  const permSet = new Set<PluginPermission>(grantedPermissions)

  return {
    pluginId: init.pluginId,
    apiVersion: init.apiVersion,
    permissions: {
      list: () => [...grantedPermissions],
      has: (permission: PluginPermission) => permSet.has(permission),
      projectGrants: () => {
        const copy: Record<string, PluginProjectGrant> = {}
        for (const [id, grant] of Object.entries(currentGrants)) {
          copy[id] = { read: grant.read, subscribe: grant.subscribe }
        }
        return copy
      }
    },
    events: {
      on(handler) {
        eventHandlers.add(handler)
        return () => {
          eventHandlers.delete(handler)
        }
      }
    },
    documents: {
      listAuthorizedProjects: () => callHost("documents.listAuthorizedProjects"),
      list: (projectId: string) => callHost("documents.list", { projectId }),
      read: (projectId: string, path: string) => callHost("documents.read", { projectId, path })
    },
    revisions: {
      list: (projectId: string, path: string, before?: string) => callHost("revisions.list", { projectId, path, before }),
      get: (projectId: string, path: string, id: string) => callHost("revisions.get", { projectId, path, id }),
      snapshots: (projectId: string, path: string) => callHost("revisions.snapshots", { projectId, path }),
      snapshotContent: (projectId: string, path: string, id: string) =>
        callHost("revisions.snapshotContent", { projectId, path, id })
    },
    storage: {
      dir: init.dataDir,
      info: () => callHost("storage.info")
    },
    ui: {
      registerRpc(method, handler) {
        if (!method || typeof handler !== "function") {
          throw new Error("Invalid RPC handler registration.")
        }
        rpcHandlers.set(method, handler)
      }
    }
  }
}

async function handleInit(init: Extract<HostToWorkerMessage, { type: "host:init" }>) {
  if (initialized) return
  initialized = true
  try {
    const ctx = buildContext(init)
    const mod = (await import(pathToFileURL(init.workerEntry).href)) as Partial<PluginWorkerModule>
    if (typeof mod.activate !== "function") {
      throw new Error("Plugin worker entry must export an activate(ctx) function.")
    }
    activeModule = mod as PluginWorkerModule
    await activeModule.activate(ctx)
    send({ type: "worker:ready" })
  } catch (error) {
    send({ type: "worker:error", message: sanitizeError(error) })
  }
}

async function handleRpc(msg: Extract<HostToWorkerMessage, { type: "host:rpc" }>) {
  const handler = rpcHandlers.get(msg.method)
  if (!handler) {
    send({ type: "worker:rpc-result", reqId: msg.reqId, ok: false, error: "未知的插件方法：" + msg.method })
    return
  }
  try {
    const meta = msg.projectId ? { projectId: msg.projectId } : undefined
    const result = await handler(msg.params, meta)
    send({ type: "worker:rpc-result", reqId: msg.reqId, ok: true, result })
  } catch (error) {
    send({ type: "worker:rpc-result", reqId: msg.reqId, ok: false, error: sanitizeError(error) })
  }
}

function handleEvent(event: PluginHostEvent) {
  for (const handler of eventHandlers) {
    try {
      const outcome = handler(event)
      if (outcome && typeof (outcome as Promise<void>).catch === "function") {
        (outcome as Promise<void>).catch(error => {
          send({ type: "worker:error", message: sanitizeError(error) })
        })
      }
    } catch (error) {
      send({ type: "worker:error", message: sanitizeError(error) })
    }
  }
}

async function handleShutdown() {
  if (shuttingDown) return
  shuttingDown = true
  failAllPending("Plugin worker is shutting down.")
  try {
    if (activeModule?.deactivate) {
      await Promise.race([
        Promise.resolve(activeModule.deactivate()),
        new Promise<void>(resolve => setTimeout(resolve, 4000))
      ])
    }
  } catch (error) {
    send({ type: "worker:error", message: sanitizeError(error) })
  } finally {
    send({ type: "worker:shutdown-ack" })
    process.exit(0)
  }
}

process.on("message", (raw: unknown) => {
  if (!raw || typeof raw !== "object") return
  const msg = raw as HostToWorkerMessage
  switch (msg.type) {
    case "host:init":
      void handleInit(msg)
      break
    case "host:grants-updated":
      currentGrants = { ...msg.projectGrants }
      break
    case "host:event":
      handleEvent(msg.event)
      break
    case "host:rpc":
      void handleRpc(msg)
      break
    case "host:call-result": {
      const pending = pendingCalls.get(msg.reqId)
      if (!pending) return
      pendingCalls.delete(msg.reqId)
      clearTimeout(pending.timer)
      if (msg.ok) pending.resolve(msg.result)
      else pending.reject(new Error(msg.error || "Host call failed."))
      break
    }
    case "host:shutdown":
      void handleShutdown()
      break
    default:
      break
  }
})

process.on("disconnect", () => {
  void handleShutdown()
})

process.on("uncaughtException", error => {
  send({ type: "worker:error", message: sanitizeError(error) })
})

process.on("unhandledRejection", reason => {
  send({ type: "worker:error", message: sanitizeError(reason) })
})

import type { DesktopBridge } from "./desktop.ts"
import { desktopMode } from "./desktop.ts"
import pkg from "../package.json" with { type: "json" }
import { handoffAction } from "./handoff.ts"
import { testCustom } from "./custom.ts"
import { googleStatus } from "./google.ts"
import { extractLocal } from "./extract.ts"
import { readBatch } from "./script-reading.ts"
import { installScript, planScript } from "./script-plan.ts"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { readFileSync, existsSync } from "node:fs"
import { resolve, extname } from "node:path"
import { z } from "zod"
import { Codex } from "./codex.ts"
import { Library, newStudio, newNovel, chooseFolder, Problem, hash } from "./files.ts"
import { bodySchema, type Emit } from "./protocol.ts"
import { MemoryHub } from "./memory/hub.ts"
import { AnalysisQueue, memoryRequest } from "./memory/manage.ts"
import { respond } from "./memory/chat.ts"
import type { Preview, SourceText } from "../shared/script.ts"
import { styleReport, planEpisodes, workflow } from "./studio.ts"
import { acknowledge, allowWrite, injection, saveSettings, settings, writingGate } from "./rules.ts"
import { revisions, revision, saveWithTrace, workflowRevision } from "./revisions.ts"
import { exportFeedback, saveFeedback } from "./feedback.ts"
import { PluginHost } from "./plugins/host.ts"
import { sceneArchive } from "./scene-store.ts"
import { roundArchive } from "./round-store.ts"
import { bookSearch } from "./book-search.ts"
import { authorMarks } from "./marks.ts"
import { checkManuscript } from "./manuscript-check.ts"
import { MAX_PLUGIN_ARCHIVE_BYTES, PLUGIN_API_VERSION, pluginHostEventSchema, type PluginHostEvent } from "../shared/plugins.ts"
import type { Flow, DocumentChange } from "../shared/workbench.ts"
import { maxChars } from "../shared/types.ts"

const dist = process.env.INKWELL_DIST ? resolve(process.env.INKWELL_DIST) : resolve(import.meta.dirname, "../dist")
const operationSchema = z.object({
  action: z.enum(["inspect", "scan", "applyScan", "claim", "pack", "prepare", "show", "cancel", "confirm", "round", "runtime",
    "recheck", "rework", "resume", "repairReview", "historySources", "rebuild"]),
  task: z.string().regex(/^[0-9改审-]{0,40}$/).optional(), version: z.string().length(64).optional(),
  constraints: z.array(z.string().max(240)).max(3).optional(), exceptions: z.array(z.string().max(6000)).max(300).optional(),
  text: z.string().max(5000).optional(), ticket: z.string().length(64).optional(), episode: z.int().min(1).max(999).optional(), reason: z.string().max(400).optional()
})
const pendingWrites = new Map<string, Promise<void>>()
async function serial<T>(id: string, operation: () => Promise<T>) {
  const prior = pendingWrites.get(id)
  let finish!: () => void
  const next = new Promise<void>(resolve => { finish = resolve })
  pendingWrites.set(id, next)
  try { await prior; return await operation() }
  finally {
    finish()
    if (pendingWrites.get(id) === next) pendingWrites.delete(id)
  }
}
const contentTypes: Record<string, string> = {
  ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".html": "text/html"
}

function json(res: ServerResponse, data: unknown, status = 200) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" })
  res.end(JSON.stringify(data))
}

async function payload(req: IncomingMessage) {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 14_000_000) throw new Problem("请求过大。", 413)
    chunks.push(chunk)
  }
  try {
    return z.record(z.string(), z.unknown()).parse(JSON.parse(Buffer.concat(chunks).toString("utf8")))
  } catch {
    throw new Problem("无法读取这次请求。")
  }
}

function safeMessage(error: unknown) {
  if (error instanceof Problem) return error.message
  if (error instanceof z.ZodError) return "输入或服务响应的格式有误，请检查字数、版本及设置。"
  const code = (error as NodeJS.ErrnoException)?.code
  if (code === "EACCES" || code === "EPERM") return "没有文件访问权限，请检查文件夹权限。"
  if (code === "ENOSPC") return "磁盘空间不足，请保留当前窗口并及时另存。"
  if (code === "ENOENT") return "文件或文件夹已移动，请重新选择。"
  console.error("Inkwell request failed", error instanceof Error ? error.name : "UnknownError", code ?? "")
  return "本地操作失败。请检查文件和本地服务，稍后再试。"
}

async function readBinary(req: IncomingMessage, maxBytes: number, message: string) {
  const parts: Buffer[] = []
  let size = 0
  for await (const bytes of req) {
    size += bytes.length
    if (size > maxBytes) throw new Problem(message, 413)
    parts.push(bytes)
  }
  return Buffer.concat(parts)
}

export function makeServer(storage: string, desktop?: DesktopBridge) {
  const library = new Library(storage)
  const codex = new Codex(storage)
  const memory = new MemoryHub(storage)
  const analysis = new AnalysisQueue(memory,codex)
  const plugins = new PluginHost(storage, library, { jitless: desktopMode || process.execArgv.includes("--jitless") })
  plugins.boot()
  function activate(project: ReturnType<Library["open"]>, initial=false) {
    const opened=library.get(project.id)
    analysis.switching(opened)
    memory.activate(opened,initial)
    return project
  }
  function sources(project:ReturnType<Library["open"]>,preview:Preview,plan:Record<string,unknown>) {
    const docs=plan.sources as SourceText[]
    const hashes=docs.map(d=>hash(d.text))
    const prefix=preview.mode==="reference"?"参考资料/"+preview.name+"/":""
    const items=preview.slices.map(detail=>({detail,path:prefix+detail.destination,name:docs[detail.source].name,
      sourceHash:hashes[detail.source],quote:docs[detail.source].text.slice(detail.start,detail.end)}))
    const book=library.get(project.id)
    if(items.length)memory.notify(book,"sources",{items})
    memory.notify(book,"refresh")
  }
  let requests = 0
  let closing = false
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store")
    res.setHeader("X-Content-Type-Options", "nosniff")
    res.setHeader("X-Frame-Options", "DENY")
    res.setHeader("Referrer-Policy", "no-referrer")
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin")
    res.setHeader("Content-Security-Policy",
      `default-src 'self'; connect-src 'self'; script-src 'self' 'nonce-${plugins.scriptNonce}'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-src 'self' about:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'`)
    const controller = new AbortController()
    res.on("close", () => { if (!res.writableEnded) controller.abort() })
    const emit: Emit = event => {
      if (!res.destroyed && !res.writableEnded) res.write(JSON.stringify(event) + "\n")
    }
    try {
      if (closing) throw new Problem("本地服务已停止，请重新启动。", 503)
      const host = "127.0.0.1:" + req.socket.localPort
      if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== "http://" + host)) {
        throw new Problem("只允许本机同源访问。", 403)
      }
      if (desktop && !desktop.authorize(req)) throw new Problem("请从 Inkwell 应用打开。", 403)
      const route = req.url ?? ""
      if (req.method === "GET") {
        if (route === "/_health") return json(res, { app: "inkwell-local", version: pkg.version })
        const file = route === "/" ? "/index.html" : route
        if (!/^\/(?:index\.html|inkwell\.svg|harbor\.svg|assets\/[\w.-]+\.(?:css|js|svg))$/.test(file) ||
            !existsSync(dist + file)) throw new Problem("页面不存在。", 404)
        res.writeHead(200, { "Content-Type": contentTypes[extname(file)] + "; charset=utf-8" })
        res.end(readFileSync(dist + file))
        return
      }
      const extract = /^\/api\/extract\/(pdf|doc|rtf|odt|html|htm)$/.exec(route)
      if (extract && req.method === "POST" && req.headers.origin === "http://" + host &&
          req.headers["x-inkwell"] === "local" && req.headers["content-type"] === "application/octet-stream") {
        const bytes = await readBinary(req, 32_000_000, "单个文件不能超过 32 MB。")
        return json(res, { text: await extractLocal(bytes, extract[1]) })
      }
      if ((route === "/api/plugins/inspect-archive" || route === "/api/plugins/install-archive") &&
          req.method === "POST" && req.headers.origin === "http://" + host &&
          req.headers["x-inkwell"] === "local" && req.headers["content-type"] === "application/octet-stream") {
        const bytes = await readBinary(req, MAX_PLUGIN_ARCHIVE_BYTES, "插件压缩包不能超过 32 MB。")
        if (route === "/api/plugins/inspect-archive") {
          return json(res, plugins.inspectArchive(bytes))
        }
        const confirmed = req.headers["x-inkwell-plugin-confirm"] === "confirmed"
        const rawPerms = req.headers["x-inkwell-plugin-permissions"]
        if (typeof rawPerms !== "string") {
          throw new Problem("缺少插件权限确认信息。", 400)
        }
        const approvedPermissions = rawPerms.trim()
          ? rawPerms.split(",").map(s => s.trim()).filter(Boolean)
          : []
        const rawToken = req.headers["x-inkwell-plugin-token"]
        const expectedToken = typeof rawToken === "string" && rawToken.trim() ? rawToken.trim() : undefined
        return json(res, { plugin: await plugins.installArchive(bytes, { confirmed, approvedPermissions, expectedToken }) })
      }
      if (req.method !== "POST" || req.headers.origin !== "http://" + host ||
          req.headers["x-inkwell"] !== "local" || req.headers["content-type"] !== "application/json") {
        throw new Problem("只接受编辑器内的请求。", 403)
      }
      const data = await payload(req)
      if (route === "/api/quit") {
        if (desktop) throw new Problem("请从应用菜单退出。", 403)
        if (requests > 0) throw new Problem("请先等待当前操作完成。", 409)
        closing = true
        res.setHeader("Connection", "close")
        res.once("finish", () => {
          // Retire all idle browser sockets as well as the listener. The CLI
          // must not report shutdown while a kept-alive tab can still write.
          server.close()
          server.closeAllConnections()
        })
        json(res, { stopped: true })
        return
      }
      requests++
      res.once("close", () => { requests-- })
      if (route === "/api/initial") return json(res, activate(library.initial(),true))
      if (route === "/api/google") return json(res, await googleStatus(data.desktop === true))
      if (route === "/api/custom-test") {
        const config = z.strictObject({
          base: z.string().max(1000),
          model: z.string().trim().min(1).max(200),
          key: z.string().max(8192)
        }).parse(data)
        return json(res, await testCustom(config, controller.signal))
      }
      if (route === "/api/account") return json(res, await codex.check())
      if (route === "/api/disconnect") {
        analysis.disconnect()
        codex.disconnect()
        return json(res, { disconnected: true })
      }
      if (route === "/api/sample") return json(res, activate(library.sample()))
      if (route === "/api/script-read") {
        res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8" })
        res.flushHeaders()
        const reading = await readBatch(codex, data, emit, controller.signal)
        if (!controller.signal.aborted) res.end(JSON.stringify({ type: "reading", reading }) + "\n")
        return
      }
      if (route === "/api/script-preview") return json(res, planScript(data))
      if (route === "/api/script-install") {
        const { plan, token } = z.strictObject({ plan: z.record(z.string(), z.unknown()), token: z.string().length(64) }).parse(data)
        const preview = planScript(plan)
        if (preview.token !== token) throw new Problem("请重新核对导入预览。", 409)
        if (preview.mode === "reference") {
          const project = library.get(z.object({ referenceProject: z.string().length(64) }).parse(plan.options).referenceProject)
          return json(res, await serial(project.info.id, async () => {
            const { openPath, warning } = await installScript(project.root, storage, plan, token, project)
            sources(activate(project.info),preview,plan)
            return { project: project.info, openPath, warning, reference: true }
          }))
        }
        const parent = await (desktop ? desktop.choose(preview.mode === "novel" ? "novel" : "script") : chooseFolder())
        if (!parent || controller.signal.aborted) return json(res, null)
        const { target, openPath, warning } = await installScript(parent, storage, plan, token)
        const project=activate(library.open(target))
        sources(project,preview,plan)
        return json(res, { project, openPath, warning })
      }
      if (route === "/api/folder" || route === "/api/new-studio" || route === "/api/new-novel") {
        const kind = route === "/api/folder" ? "open" : route === "/api/new-studio" ? "script" : "novel"
        const root = await (desktop ? desktop.choose(kind) : chooseFolder())
        if (!root || controller.signal.aborted) return json(res, null)
        if (route === "/api/folder") return json(res, activate(library.open(root)))
        if (route === "/api/new-novel") {
          const { name, idea } = z.object({ name: z.string().trim().min(1).max(100), idea: z.string().trim().max(6000) }).parse(data)
          return json(res, activate(library.open(newNovel(root, name, idea))))
        }
        const options = z.object({
          name: z.string().trim().min(1), episodes: z.int().min(1).max(999).optional(),
          minutes: z.int().min(1).max(600).optional(), strict: z.boolean()
        }).parse(data)
        const created = newStudio(root, options.name, options)
        if (options.episodes) await planEpisodes(created)
        return json(res, activate(library.open(created)))
      }
      if (route === "/api/plugins/list") {
        return json(res, { apiVersion: PLUGIN_API_VERSION, plugins: plugins.list() })
      }
      if (route === "/api/plugins/toggle") {
        const args = z.strictObject({ id: z.string().min(1).max(64), enabled: z.boolean() }).parse(data)
        return json(res, { plugin: await plugins.toggle(args.id, args.enabled) })
      }
      if (route === "/api/plugins/grant") {
        const args = z.strictObject({
          id: z.string().min(1).max(64),
          projectId: z.string().min(1).max(128),
          read: z.boolean(),
          subscribe: z.boolean()
        }).parse(data)
        return json(res, { plugin: plugins.grant(args.id, args.projectId, args.read, args.subscribe) })
      }
      if (route === "/api/plugins/uninstall") {
        const args = z.strictObject({ id: z.string().min(1).max(64), removeData: z.boolean() }).parse(data)
        await plugins.uninstall(args.id, args.removeData)
        return json(res, { ok: true })
      }
      if (route === "/api/plugins/ui-bundle") {
        const args = z.strictObject({ id: z.string().min(1).max(64) }).parse(data)
        return json(res, plugins.buildUiBundle(args.id))
      }
      if (route === "/api/plugins/rpc") {
        const args = z.strictObject({
          id: z.string().min(1).max(64),
          method: z.string().min(1).max(120),
          params: z.unknown().optional(),
          projectId: z.string().min(1).max(128).optional()
        }).parse(data)
        return json(res, { result: await plugins.callRpc(args.id, args.method, args.params, args.projectId) })
      }
      if (route === "/api/plugins/event") {
        const target = library.get(z.string().parse(data.project))
        const event = pluginHostEventSchema.parse(data.event) as PluginHostEvent
        return json(res, { ok: true, delivered: plugins.emitHostEvent(target, event) })
      }
      const book = library.get(z.string().parse(data.project))
      if (route === "/api/book-search") return json(res, await bookSearch(book, data))
      if (route === "/api/manuscript-check") return json(res, checkManuscript(book, data.files))
      if (route === "/api/marks") return json(res, await serial(book.info.id, async () => authorMarks(book, data)))
      if (route === "/api/memory") return json(res,await memoryRequest(memory,analysis,book,data))
      const mode = z.enum(["novel", "script"]).parse(data.mode ?? (book.info.studio ? "script" : "novel"))
      if (route === "/api/handoff") {
        await handoffAction(book, z.uuid().parse(data.id), z.enum(["folder", "app", "import", "cancel"]).parse(data.action),
          z.string().max(500_000).parse(data.raw ?? ""))
        return json(res, { ok: true })
      }
      if (route === "/api/feedback") return json(res, saveFeedback(book, data))
      if (route === "/api/feedback-export") return json(res, { text: exportFeedback(book) })
      if (route === "/api/list") return json(res, book.refresh())
      if (route === "/api/settings") return json(res, await settings(book))
      if (route === "/api/configure") {
        saveSettings(book, data)
        return json(res, await settings(book))
      }
      if (route === "/api/workflow") {
        const args = operationSchema.parse(data)
        return json(res, await serial(book.info.id, async () => {
          const { deltas, ...result } = await workflow<Flow & { deltas?: DocumentChange[] }>(book, args)
          for (const d of deltas ?? []) {
            if (d.before !== d.after) workflowRevision(book, d.path, d.before ?? "", d.after, "剧本工作流")
          }
          if (deltas?.length) memory.notify(book,"refresh")
          return { ...result, project: book.refresh() }
        }))
      }
      if (route === "/api/create") {
        const spec = z.object({
          name: z.string().min(1), content: z.string().max(maxChars).optional(), code: z.string().optional(),
          kind: z.enum(["reference", "chapter", "episode", "material", "import", "scene", "character", "outline"])
        }).parse(data)
        if (book.info.studio && spec.kind === "episode") throw new Problem("分集正文在确认分场并完成核读后由工作台新建。")
        if (book.info.studio && ["character", "scene", "outline"].includes(spec.kind)) {
          const { active } = await workflow<Flow>(book, { action: "inspect" })
          const step = { character: "人物", scene: "分场", outline: "大纲" }[spec.kind as "character" | "scene" | "outline"]
          if (!active || active.step !== step || active.pending) throw new Problem("请先从工作台开始「" + step + "」步骤。")
          if (spec.kind === "scene" && Number(spec.name) !== active.episode) throw new Problem("仅可新建本集分场表。")
        }
        const created=book.create(spec)
        memory.notify(book,"refresh",{path:created.path})
        return json(res, created)
      }
      const path = z.string().min(1).parse(data.path)
      switch (route) {
        case "/api/cowrite": return json(res, await serial(book.info.id, () => sceneArchive(book, path, mode, data, memory)))
        case "/api/cowrite-rounds": return json(res, await serial(book.info.id, () => roundArchive(book, path, mode, data, memory)))
        case "/api/read": return json(res, book.read(path))
        case "/api/gate": return json(res, await writingGate(book, path, mode, data.withText === true))
        case "/api/ack": {
          acknowledge(book, path, mode, z.string().length(64).parse(data.signature))
          return json(res, await writingGate(book, path, mode))
        }
        case "/api/revisions": return json(res, revisions(book, path, z.string().max(90).optional().parse(data.before)))
        case "/api/revision": return json(res, revision(book, path, z.string().parse(data.id)))
        case "/api/save": return json(res, await serial(book.info.id, async () => {
          await allowWrite(book, path, mode)
          return saveWithTrace(
            book,
            path,
            z.string().length(64).parse(data.hash),
            z.string().max(maxChars).parse(data.text),
            data.changes,
            change => memory.saved(book, change),
            archived => {
              try { plugins.emitDocumentSaved(book, archived) } catch { /* isolated */ }
            }
          )
        }))
        case "/api/history": return json(res, book.history(path))
        case "/api/preview": return json(res, { text: book.preview(path, z.string().parse(data.id)) })
        case "/api/snapshot": {
          const reason = z.enum(["AI修改前", "手动快照", "恢复前", "冲突草稿", "磁盘版本", "恢复草稿前"]).parse(data.reason)
          return json(res, { id: book.snapshot(path, z.string().max(maxChars).parse(data.text), reason) })
        }
        case "/api/style": return json(res, { report: await styleReport(book, path) })
        case "/api/chat": {
          const ask = bodySchema.parse(data)
          const google = !["codex", "custom"].includes(ask.provider)
          if (google !== !!ask.google || (ask.provider !== "custom" && ask.custom)) throw new Problem("服务选择与授权不一致，请重新配置。", 403)
          if (ask.provider.endsWith("-app") && ask.policy === "direct") throw new Problem("桌面交接请先逐条审阅。")
          if (ask.provider === "codex" && (ask.custom || ask.prior)) throw new Problem("订阅会话不接受外部凭证或历史。")
          if (ask.provider === "custom" && !ask.custom) throw new Problem("请先配置自定义 API。")
          const gate = await injection(book, path, mode, ask.gate)
          await respond(memory,book,ask,gate,codex,emit,controller.signal,()=>{
            res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8" })
            res.flushHeaders()
          })
          res.end()
          return
        }
        default: throw new Problem("未知操作。", 404)
      }
    } catch (error) {
      if (res.destroyed || res.writableEnded) return
      const message = safeMessage(error)
      if (res.headersSent) { emit({ type: "error", message }); res.end() }
      else json(res, { message }, error instanceof Problem ? error.status : error instanceof z.ZodError ? 400 : 500)
    }
  })
  server.on("close", () => { analysis.close();codex.disconnect();void memory.shutdown();void plugins.shutdown() })
  return { server, codex, memory, plugins }
}

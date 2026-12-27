import { randomBytes, randomUUID } from "node:crypto"
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { dirname, join, posix, resolve, sep } from "node:path"
import { z } from "zod"
import {
  isSafePluginRelativePath,
  MAX_PLUGIN_ARCHIVE_BYTES,
  PLUGIN_API_VERSION,
  pluginHostEventSchema,
  pluginManifestSchema,
  pluginPermissionSchema,
  pluginRecordSchema,
  type HostCallMethod,
  type PluginAuthorizedProject,
  type PluginHostEvent,
  type PluginInspectResult,
  type PluginManifest,
  type PluginPermission,
  type PluginRecord,
  type PluginStatus,
  type PluginSummary,
  type PluginUiBundle
} from "../../shared/plugins.ts"
import type { ChangeGroup } from "../../shared/workbench.ts"
import { atomic, hash, Library, Problem, type Book } from "../files.ts"
import { revision, revisions } from "../revisions.ts"
import { PluginWorkerHandle } from "./runtime.ts"
import { readZipSafe, ZipSecurityError } from "./zip.ts"

const registrySchema = z.strictObject({
  apiVersion: z.int().min(1),
  plugins: z.record(z.string(), pluginRecordSchema)
})

function isExternalUrl(value: string): boolean {
  const trimmed = value.trim().toLowerCase()
  return (
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("ftp://") ||
    trimmed.startsWith("javascript:")
  )
}

function escapeStyleClose(css: string): string {
  return css.replace(/<\/style/gi, "<\\/style")
}

function escapeScriptClose(js: string): string {
  return js.replace(/<\/script/gi, "<\\/script")
}

function escapeHtmlAttr(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
}

function parseAttr(attrs: string, name: string): string | undefined {
  const pattern = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i")
  const match = attrs.match(pattern)
  return match ? (match[1] ?? match[2] ?? match[3]) : undefined
}

function stripAttr(attrs: string, name: string): string {
  const pattern = new RegExp(`\\s+${name}(?:\\s*=\\s*(?:"[^"]*"|'[^']*'|[^\\s>]+))?`, "gi")
  return attrs.replace(pattern, "")
}

function readPluginFileSafe(pluginDir: string, relPath: string): Buffer {
  if (!isSafePluginRelativePath(relPath)) {
    throw new Problem("插件资源路径不安全。", 400)
  }
  const canonicalRoot = realpathSync(pluginDir)
  let current = canonicalRoot
  for (const part of relPath.split("/")) {
    current = join(current, part)
    const stat = lstatSync(current, { throwIfNoEntry: false })
    if (!stat) throw new Problem("未找到插件文件：" + relPath, 404)
    if (stat.isSymbolicLink()) throw new Problem("插件目录不允许包含符号链接。", 403)
  }
  const stat = lstatSync(current)
  if (!stat.isFile()) throw new Problem("插件资源必须是普通文件。", 400)
  const resolved = realpathSync(current)
  if (resolved !== current || !resolved.startsWith(canonicalRoot + sep)) {
    throw new Problem("插件资源路径超出插件目录。", 403)
  }
  return readFileSync(resolved)
}

function resolveRelativeAsset(baseHtmlPath: string, ref: string): string | null {
  const clean = ref.trim().split("#")[0].split("?")[0]
  if (!clean || isExternalUrl(clean) || clean.startsWith("data:") || clean.startsWith("/")) {
    return null
  }
  if (clean.includes("\\") || clean.includes("\0") || clean.includes(":")) return null
  const baseDir = posix.dirname(baseHtmlPath)
  const joined = baseDir === "." ? clean : posix.join(baseDir, clean)
  const normalized = posix.normalize(joined)
  if (!isSafePluginRelativePath(normalized)) return null
  return normalized
}

export class PluginHost {
  readonly storage: string
  readonly pluginsDir: string
  readonly registryPath: string
  readonly pluginDataRoot: string
  readonly scriptNonce: string

  private readonly library: Library
  private readonly jitless: boolean
  private records = new Map<string, PluginRecord>()
  private workers = new Map<string, PluginWorkerHandle>()
  private workerStates = new Map<string, { status: PluginStatus; error?: string }>()
  private loaded = false
  private closing = false

  constructor(
    storage: string,
    library: Library,
    options?: { jitless?: boolean; scriptNonce?: string }
  ) {
    this.storage = storage
    this.library = library
    this.jitless = options?.jitless === true
    this.pluginsDir = join(storage, "plugins")
    this.registryPath = join(this.pluginsDir, "registry.json")
    this.pluginDataRoot = join(storage, "plugin-data")
    this.scriptNonce = options?.scriptNonce ?? randomBytes(16).toString("base64url")
    // CRITICAL: Never create `<storage>/plugins/` or `<storage>/plugin-data/` in constructor!
  }

  private ensureLoaded() {
    if (this.loaded) return
    this.loaded = true
    if (!existsSync(this.registryPath)) return
    try {
      const raw = JSON.parse(readFileSync(this.registryPath, "utf8"))
      const parsed = registrySchema.parse(raw)
      for (const [id, record] of Object.entries(parsed.plugins)) {
        if (record.id === id) this.records.set(id, record)
      }
    } catch (error) {
      console.error("Failed to read plugin registry", error instanceof Error ? error.name : "UnknownError")
    }
  }

  private persistRegistry() {
    mkdirSync(this.pluginsDir, { recursive: true, mode: 0o700 })
    const pluginsObj: Record<string, PluginRecord> = {}
    for (const [id, record] of this.records) {
      pluginsObj[id] = record
    }
    atomic(this.registryPath, JSON.stringify({ apiVersion: PLUGIN_API_VERSION, plugins: pluginsObj }, null, 2))
  }

  private pluginDir(id: string): string {
    if (!/^[a-z0-9][a-z0-9_-]{1,63}$/.test(id)) throw new Problem("插件 ID 无效。")
    return join(this.pluginsDir, id)
  }

  private dataDir(id: string): string {
    if (!/^[a-z0-9][a-z0-9_-]{1,63}$/.test(id)) throw new Problem("插件 ID 无效。")
    return join(this.pluginDataRoot, id)
  }

  private checkCompatibility(manifest: PluginManifest): { compatible: boolean; reason?: string } {
    if (manifest.apiVersion !== PLUGIN_API_VERSION) {
      return {
        compatible: false,
        reason: `插件需要接口版本 ${manifest.apiVersion}，当前宿主仅支持版本 ${PLUGIN_API_VERSION}。`
      }
    }
    return { compatible: true }
  }

  private toSummary(record: PluginRecord): PluginSummary {
    const compat = this.checkCompatibility(record.manifest)
    const state = this.workerStates.get(record.id)
    let status: PluginStatus = "stopped"
    if (!compat.compatible) status = "incompatible"
    else if (!record.enabled) status = "stopped"
    else if (state) status = state.status
    return {
      id: record.id,
      manifest: record.manifest,
      enabled: record.enabled,
      status,
      compatible: compat.compatible,
      compatibilityReason: compat.reason,
      grantedPermissions: [...record.grantedPermissions],
      projectGrants: Object.fromEntries(
        Object.entries(record.projectGrants).map(([k, v]) => [k, { read: v.read, subscribe: v.subscribe }])
      ),
      hasUi: Boolean(record.manifest.entry.ui),
      lastError: state?.error,
      installedAt: record.installedAt,
      updatedAt: record.updatedAt
    }
  }

  /**
   * Starts workers for already-enabled compatible plugins on server startup.
   * Pure no-op when no plugin registry exists (never creates directories).
   */
  boot() {
    this.ensureLoaded()
    if (this.records.size === 0) return
    for (const record of this.records.values()) {
      if (record.enabled && this.checkCompatibility(record.manifest).compatible) {
        void this.startWorker(record).catch(() => {
          // Error is already captured in workerStates; never block host startup.
        })
      }
    }
  }

  list(): PluginSummary[] {
    this.ensureLoaded()
    return Array.from(this.records.values())
      .sort((a, b) => a.manifest.name.localeCompare(b.manifest.name, "zh-CN"))
      .map(record => this.toSummary(record))
  }

  private parseArchive(bytes: Buffer): { manifest: PluginManifest; entries: Map<string, Buffer>; token: string } {
    if (bytes.length > MAX_PLUGIN_ARCHIVE_BYTES) {
      throw new Problem("插件压缩包不能超过 32 MB。", 413)
    }
    let archive: ReturnType<typeof readZipSafe>
    try {
      archive = readZipSafe(bytes)
    } catch (error) {
      if (error instanceof ZipSecurityError) throw new Problem(error.message, 400)
      throw error
    }
    const manifestBytes = archive.entries.get("manifest.json")
    if (!manifestBytes) {
      throw new Problem("插件包缺少 manifest.json 清单文件。", 400)
    }
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(manifestBytes.toString("utf8"))
    } catch {
      throw new Problem("manifest.json 不是有效的 JSON。", 400)
    }
    let manifest: PluginManifest
    try {
      manifest = pluginManifestSchema.parse(parsedJson)
    } catch (error) {
      if (error instanceof z.ZodError) {
        const detail = error.issues.map(i => i.path.join(".") + ": " + i.message).join("；")
        throw new Problem("插件清单格式有误：" + detail, 400)
      }
      throw error
    }
    if (!archive.entries.has(manifest.entry.worker)) {
      throw new Problem("插件包缺少入口文件：" + manifest.entry.worker, 400)
    }
    if (manifest.entry.ui && !archive.entries.has(manifest.entry.ui)) {
      throw new Problem("插件包缺少界面文件：" + manifest.entry.ui, 400)
    }
    return { manifest, entries: archive.entries, token: hash(bytes) }
  }

  inspectArchive(bytes: Buffer): PluginInspectResult {
    this.ensureLoaded()
    const { manifest, token } = this.parseArchive(bytes)
    const compat = this.checkCompatibility(manifest)
    const existing = this.records.get(manifest.id)
    return {
      manifest,
      compatible: compat.compatible,
      compatibilityReason: compat.reason,
      existingVersion: existing?.manifest.version,
      token
    }
  }

  async installArchive(
    bytes: Buffer,
    options: { confirmed: boolean; approvedPermissions?: string[]; expectedToken?: string }
  ): Promise<PluginSummary> {
    this.ensureLoaded()
    if (!options.confirmed) {
      throw new Problem("安装插件前请先确认插件权限。", 403)
    }
    const { manifest, entries, token } = this.parseArchive(bytes)
    if (options.expectedToken !== undefined && options.expectedToken !== token) {
      throw new Problem("插件压缩包与预览时不一致，请重新检查后再安装。", 409)
    }
    const compat = this.checkCompatibility(manifest)
    if (!compat.compatible) {
      throw new Problem(compat.reason ?? "插件接口版本不兼容。", 409)
    }

    let grantedPermissions: PluginPermission[]
    if (options.approvedPermissions !== undefined) {
      const requested = new Set<PluginPermission>(manifest.permissions)
      const validApproved = new Set<PluginPermission>()
      for (const raw of options.approvedPermissions) {
        const parsed = pluginPermissionSchema.safeParse(raw.trim())
        if (parsed.success && requested.has(parsed.data)) {
          validApproved.add(parsed.data)
        }
      }
      grantedPermissions = Array.from(validApproved)
    } else {
      grantedPermissions = [...manifest.permissions]
    }

    const existing = this.records.get(manifest.id)
    const wasRunning = this.workers.has(manifest.id)
    if (wasRunning) {
      await this.stopWorker(manifest.id)
    }

    mkdirSync(this.pluginsDir, { recursive: true, mode: 0o700 })
    const targetDir = this.pluginDir(manifest.id)
    const stagingDir = join(this.pluginsDir, `.staging-${manifest.id}-${randomUUID()}`)
    const backupDir = join(this.pluginsDir, `.backup-${manifest.id}-${randomUUID()}`)

    try {
      mkdirSync(stagingDir, { recursive: true, mode: 0o700 })
      const canonicalStage = realpathSync(stagingDir)
      for (const [relPath, content] of entries) {
        if (!isSafePluginRelativePath(relPath)) {
          throw new Problem("插件包包含不安全路径。", 400)
        }
        const dest = join(canonicalStage, relPath)
        const parent = dirname(dest)
        mkdirSync(parent, { recursive: true, mode: 0o700 })
        const resolvedParent = realpathSync(parent)
        if ((resolvedParent !== canonicalStage && !resolvedParent.startsWith(canonicalStage + sep)) ||
            !dest.startsWith(canonicalStage + sep)) {
          throw new Problem("插件包解压路径越界。", 400)
        }
        writeFileSync(dest, content, { mode: 0o600, flag: "wx" })
      }

      const hadExisting = existsSync(targetDir)
      if (hadExisting) renameSync(targetDir, backupDir)
      try {
        renameSync(stagingDir, targetDir)
      } catch (error) {
        if (hadExisting && existsSync(backupDir)) renameSync(backupDir, targetDir)
        throw error
      }
      if (hadExisting && existsSync(backupDir)) {
        rmSync(backupDir, { recursive: true, force: true })
      }
    } finally {
      if (existsSync(stagingDir)) rmSync(stagingDir, { recursive: true, force: true })
      if (existsSync(backupDir)) rmSync(backupDir, { recursive: true, force: true })
    }

    const now = Date.now()
    const record: PluginRecord = {
      id: manifest.id,
      manifest,
      // Fresh installs start disabled with zero project grants.
      // Upgrades preserve existing enabled state and per-project grants.
      enabled: existing ? existing.enabled : false,
      grantedPermissions,
      projectGrants: existing
        ? Object.fromEntries(
            Object.entries(existing.projectGrants).map(([k, v]) => [k, { read: v.read, subscribe: v.subscribe }])
          )
        : {},
      installedAt: existing ? existing.installedAt : now,
      updatedAt: now
    }
    this.records.set(record.id, record)
    this.persistRegistry()

    if (record.enabled) {
      await this.startWorker(record).catch(() => {
        // Keep installed state and surface error status to user.
      })
    } else {
      this.workerStates.set(record.id, { status: "stopped" })
    }
    return this.toSummary(record)
  }

  private async startWorker(record: PluginRecord): Promise<void> {
    if (this.closing) return
    const existing = this.workers.get(record.id)
    if (existing) await this.stopWorker(record.id)

    const compat = this.checkCompatibility(record.manifest)
    if (!compat.compatible) {
      this.workerStates.set(record.id, { status: "incompatible", error: compat.reason })
      throw new Problem(compat.reason ?? "插件接口版本不兼容。", 409)
    }

    const dir = this.pluginDir(record.id)
    const workerEntry = resolve(dir, record.manifest.entry.worker)
    if (!existsSync(dir) || !existsSync(workerEntry)) {
      const msg = "插件文件缺失，请重新安装。"
      this.workerStates.set(record.id, { status: "error", error: msg })
      throw new Problem(msg, 404)
    }
    const canonicalDir = realpathSync(dir)
    const canonicalWorker = realpathSync(workerEntry)
    if (!canonicalWorker.startsWith(canonicalDir + sep)) {
      const msg = "插件入口路径越界。"
      this.workerStates.set(record.id, { status: "error", error: msg })
      throw new Problem(msg, 403)
    }

    let dataDir = ""
    if (record.grantedPermissions.includes("plugin.storage")) {
      mkdirSync(this.pluginDataRoot, { recursive: true, mode: 0o700 })
      const rootStat = lstatSync(this.pluginDataRoot)
      if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
        const msg = "插件数据根目录不安全。"
        this.workerStates.set(record.id, { status: "error", error: msg })
        throw new Problem(msg, 403)
      }
      const canonicalDataRoot = realpathSync(this.pluginDataRoot)
      const candidate = join(canonicalDataRoot, record.id)
      if (!candidate.startsWith(canonicalDataRoot + sep)) {
        const msg = "插件数据目录越界。"
        this.workerStates.set(record.id, { status: "error", error: msg })
        throw new Problem(msg, 403)
      }
      const existingData = lstatSync(candidate, { throwIfNoEntry: false })
      if (existingData && (existingData.isSymbolicLink() || !existingData.isDirectory())) {
        const msg = "插件数据目录不允许是符号链接或普通文件。"
        this.workerStates.set(record.id, { status: "error", error: msg })
        throw new Problem(msg, 403)
      }
      mkdirSync(candidate, { recursive: true, mode: 0o700 })
      const resolvedData = realpathSync(candidate)
      if (resolvedData !== candidate || !resolvedData.startsWith(canonicalDataRoot + sep)) {
        const msg = "插件数据目录路径异常。"
        this.workerStates.set(record.id, { status: "error", error: msg })
        throw new Problem(msg, 403)
      }
      dataDir = resolvedData
    }

    const handle = new PluginWorkerHandle({
      pluginId: record.id,
      apiVersion: PLUGIN_API_VERSION,
      pluginDir: canonicalDir,
      workerEntry: canonicalWorker,
      permissions: [...record.grantedPermissions],
      projectGrants: { ...record.projectGrants },
      dataDir,
      jitless: this.jitless,
      onHostCall: (method, params) => this.handleWorkerCall(record.id, method, params),
      onStatusChange: (status, error) => {
        if (this.workers.get(record.id) === handle) {
          this.workerStates.set(record.id, { status, error })
        }
      }
    })
    this.workers.set(record.id, handle)
    try {
      await handle.start()
      this.workerStates.set(record.id, { status: "running" })
    } catch (error) {
      const message = error instanceof Error ? error.message : "插件启动失败。"
      this.workerStates.set(record.id, { status: "error", error: message })
      if (this.workers.get(record.id) === handle) this.workers.delete(record.id)
      throw error
    }
  }

  private async stopWorker(id: string): Promise<void> {
    const handle = this.workers.get(id)
    this.workers.delete(id)
    if (handle) {
      await handle.stop()
    }
    const existing = this.records.get(id)
    if (existing && !this.checkCompatibility(existing.manifest).compatible) {
      this.workerStates.set(id, { status: "incompatible" })
    } else {
      this.workerStates.set(id, { status: "stopped" })
    }
  }

  async toggle(id: string, enabled: boolean): Promise<PluginSummary> {
    this.ensureLoaded()
    const record = this.records.get(id)
    if (!record) throw new Problem("未找到指定插件。", 404)
    if (enabled) {
      const compat = this.checkCompatibility(record.manifest)
      if (!compat.compatible) {
        throw new Problem(compat.reason ?? "插件接口版本不兼容。", 409)
      }
      record.enabled = true
      record.updatedAt = Date.now()
      this.persistRegistry()
      await this.startWorker(record).catch(() => {
        // Error state already tracked; return summary so UI can show status + error.
      })
    } else {
      record.enabled = false
      record.updatedAt = Date.now()
      this.persistRegistry()
      await this.stopWorker(id)
    }
    return this.toSummary(record)
  }

  grant(id: string, projectId: string, read: boolean, subscribe: boolean): PluginSummary {
    this.ensureLoaded()
    const record = this.records.get(id)
    if (!record) throw new Problem("未找到指定插件。", 404)
    if (!projectId || projectId.length > 128) throw new Problem("作品标识无效。", 400)
    if (!read && !subscribe) {
      delete record.projectGrants[projectId]
    } else {
      record.projectGrants[projectId] = { read, subscribe }
    }
    record.updatedAt = Date.now()
    this.persistRegistry()
    const worker = this.workers.get(id)
    if (worker) worker.updateGrants(record.projectGrants)
    return this.toSummary(record)
  }

  async uninstall(id: string, removeData: boolean): Promise<void> {
    this.ensureLoaded()
    const record = this.records.get(id)
    if (!record) throw new Problem("未找到指定插件。", 404)
    await this.stopWorker(id)

    const removeOwnedChild = (rootDir: string, childId: string) => {
      if (!existsSync(rootDir)) return
      const canonicalRoot = realpathSync(rootDir)
      const target = join(canonicalRoot, childId)
      const st = lstatSync(target, { throwIfNoEntry: false })
      if (!st) return
      if (!target.startsWith(canonicalRoot + sep)) return
      if (st.isSymbolicLink()) {
        rmSync(target, { force: true })
        return
      }
      if (realpathSync(target).startsWith(canonicalRoot + sep)) {
        rmSync(target, { recursive: true, force: true })
      }
    }

    removeOwnedChild(this.pluginsDir, id)
    if (removeData) {
      removeOwnedChild(this.pluginDataRoot, id)
    }

    this.records.delete(id)
    this.workerStates.delete(id)
    this.persistRegistry()
  }

  private getAuthorizedBook(record: PluginRecord, projectId: string, need: "read" | "subscribe"): Book {
    const grant = record.projectGrants[projectId]
    if (!grant || !grant[need]) {
      throw new Problem("该插件未被授权访问此作品。", 403)
    }
    const book = this.library.get(projectId)
    if (!book.attached()) {
      throw new Problem("作品目录已变化，请重新打开。", 409)
    }
    return book
  }

  private async handleWorkerCall(
    pluginId: string,
    method: HostCallMethod,
    params: Record<string, unknown>
  ): Promise<unknown> {
    const record = this.records.get(pluginId)
    if (!record || !record.enabled || !this.checkCompatibility(record.manifest).compatible) {
      throw new Problem("插件未启用或已卸载。", 403)
    }
    const perms = new Set(record.grantedPermissions)
    const needPerm = (p: PluginPermission) => {
      if (!perms.has(p)) throw new Problem("插件未获得权限：" + p, 403)
    }

    switch (method) {
      case "documents.listAuthorizedProjects": {
        needPerm("documents.read")
        const out: PluginAuthorizedProject[] = []
        for (const [id, grant] of Object.entries(record.projectGrants)) {
          if (!grant.read) continue
          let book: Book
          try {
            book = this.library.get(id)
          } catch {
            continue
          }
          if (!book.attached()) continue
          out.push({
            id: book.info.id,
            name: book.info.name,
            studio: book.info.studio,
            read: grant.read,
            subscribe: grant.subscribe
          })
        }
        return out
      }
      case "documents.list": {
        needPerm("documents.read")
        const projectId = z.string().min(1).max(128).parse(params.projectId)
        const book = this.getAuthorizedBook(record, projectId, "read")
        return book.refresh().files
      }
      case "documents.read": {
        needPerm("documents.read")
        const projectId = z.string().min(1).max(128).parse(params.projectId)
        const docPath = z.string().min(1).max(500).parse(params.path)
        const book = this.getAuthorizedBook(record, projectId, "read")
        return book.read(docPath)
      }
      case "revisions.list": {
        needPerm("revisions.read")
        const projectId = z.string().min(1).max(128).parse(params.projectId)
        const docPath = z.string().min(1).max(500).parse(params.path)
        const before = z.string().max(90).optional().parse(params.before)
        const book = this.getAuthorizedBook(record, projectId, "read")
        return revisions(book, docPath, before)
      }
      case "revisions.get": {
        needPerm("revisions.read")
        const projectId = z.string().min(1).max(128).parse(params.projectId)
        const docPath = z.string().min(1).max(500).parse(params.path)
        const id = z.string().min(1).max(120).parse(params.id)
        const book = this.getAuthorizedBook(record, projectId, "read")
        return revision(book, docPath, id)
      }
      case "revisions.snapshots": {
        needPerm("revisions.read")
        const projectId = z.string().min(1).max(128).parse(params.projectId)
        const docPath = z.string().min(1).max(500).parse(params.path)
        const book = this.getAuthorizedBook(record, projectId, "read")
        return book.history(docPath)
      }
      case "revisions.snapshotContent": {
        needPerm("revisions.read")
        const projectId = z.string().min(1).max(128).parse(params.projectId)
        const docPath = z.string().min(1).max(500).parse(params.path)
        const id = z.string().min(1).max(200).parse(params.id)
        const book = this.getAuthorizedBook(record, projectId, "read")
        return book.preview(docPath, id)
      }
      case "storage.info": {
        needPerm("plugin.storage")
        const dir = this.dataDir(pluginId)
        return { dir, writable: true, exists: existsSync(dir) }
      }
      default:
        throw new Problem("不支持的宿主调用。", 400)
    }
  }

  buildUiBundle(id: string): PluginUiBundle {
    this.ensureLoaded()
    const record = this.records.get(id)
    if (!record) throw new Problem("未找到指定插件。", 404)
    if (!record.enabled || !this.checkCompatibility(record.manifest).compatible) {
      throw new Problem("请先启用兼容的插件后再打开面板。", 409)
    }
    const uiEntry = record.manifest.entry.ui
    if (!uiEntry) throw new Problem("该插件未提供界面面板。", 404)

    const dir = this.pluginDir(id)
    let html = readPluginFileSafe(dir, uiEntry).toString("utf8")
    const nonce = this.scriptNonce

    // Remove any author-supplied CSP meta tags (handling quoted `>` in attributes).
    html = html.replace(/<meta\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi, match => {
      const equiv = parseAttr(match.slice(5, -1), "http-equiv")
      return equiv && equiv.trim().toLowerCase() === "content-security-policy" ? "" : match
    })

    // Inline relative stylesheets and strip external stylesheet links.
    html = html.replace(/<link\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi, (match, attrs: string) => {
      const rel = (parseAttr(attrs, "rel") ?? "").toLowerCase()
      const href = parseAttr(attrs, "href")
      if (!rel.split(/\s+/).includes("stylesheet") || !href) {
        return href && isExternalUrl(href) ? "" : match
      }
      if (isExternalUrl(href)) return ""
      const resolved = resolveRelativeAsset(uiEntry, href)
      if (!resolved) return ""
      const css = readPluginFileSafe(dir, resolved).toString("utf8")
      return `<style>${escapeStyleClose(css)}</style>`
    })

    // Inline relative scripts with nonce, strip external scripts, and add nonce to inline scripts.
    html = html.replace(/<script\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/script\s*>/gi, (_match, attrs: string, body: string) => {
      const src = parseAttr(attrs, "src")
      const typeAttr = parseAttr(attrs, "type")
      const typeFragment = typeAttr ? ` type="${escapeHtmlAttr(typeAttr)}"` : ""
      if (src) {
        if (isExternalUrl(src)) return ""
        const resolved = resolveRelativeAsset(uiEntry, src)
        if (!resolved) return ""
        const js = readPluginFileSafe(dir, resolved).toString("utf8")
        return `<script${typeFragment} nonce="${nonce}">${escapeScriptClose(js)}</script>`
      }
      const cleaned = stripAttr(stripAttr(attrs, "nonce"), "integrity").trim()
      const extra = cleaned ? " " + cleaned : ""
      return `<script${extra} nonce="${nonce}">${escapeScriptClose(body)}</script>`
    })

    const csp =
      `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none';`
    const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${csp}">`
    // Inject CSP only into a real <head>/<html> outside comments, <script>, and <style>.
    const tokenRe = /<!--[\s\S]*?-->|<script\b(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/script\s*>|<style\b(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/style\s*>|<(head|html)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi
    let headInsertAt = -1
    let htmlInsertAt = -1
    let tok: RegExpExecArray | null
    while ((tok = tokenRe.exec(html)) !== null) {
      const tag = tok[1]?.toLowerCase()
      if (tag === "head") {
        headInsertAt = tok.index + tok[0].length
        break
      }
      if (tag === "html" && htmlInsertAt === -1) {
        htmlInsertAt = tok.index + tok[0].length
      }
    }
    if (headInsertAt !== -1) {
      html = html.slice(0, headInsertAt) + "\n" + cspMeta + html.slice(headInsertAt)
    } else if (htmlInsertAt !== -1) {
      html = html.slice(0, htmlInsertAt) + `\n<head>${cspMeta}</head>` + html.slice(htmlInsertAt)
    } else {
      html = `<!doctype html><html><head>${cspMeta}</head><body>${html}</body></html>`
    }

    return {
      html,
      title: record.manifest.ui?.panelTitle ?? record.manifest.name,
      manifest: record.manifest
    }
  }

  async callRpc(id: string, method: string, params: unknown, projectId?: string): Promise<unknown> {
    this.ensureLoaded()
    const record = this.records.get(id)
    if (!record) throw new Problem("未找到指定插件。", 404)
    if (!record.enabled || !this.checkCompatibility(record.manifest).compatible) {
      throw new Problem("插件未启用。", 409)
    }
    let worker = this.workers.get(id)
    if (!worker || worker.status !== "running") {
      await this.startWorker(record)
      worker = this.workers.get(id)
    }
    if (!worker || worker.status !== "running") {
      throw new Problem("插件进程未就绪。", 503)
    }
    return worker.callRpc(method, params, projectId)
  }

  emitDocumentSaved(
    book: Book,
    payload: {
      path: string
      priorHash: string
      hash: string
      priorText: string
      text: string
      revisionIds: string[]
      changes: ChangeGroup[]
    }
  ): number {
    try {
      const event: PluginHostEvent = {
        type: "document.saved",
        at: Date.now(),
        projectId: book.info.id,
        path: payload.path,
        priorHash: payload.priorHash,
        hash: payload.hash,
        priorText: payload.priorText,
        text: payload.text,
        revisionIds: payload.revisionIds,
        changes: payload.changes
      }
      return this.emitHostEvent(book, event)
    } catch {
      return 0
    }
  }

  emitHostEvent(book: Book, rawEvent: PluginHostEvent): number {
    try {
      this.ensureLoaded()
      if (this.records.size === 0 || this.workers.size === 0) return 0
      const parsed = pluginHostEventSchema.safeParse(rawEvent)
      if (!parsed.success) return 0
      const event = parsed.data as PluginHostEvent
      if (event.projectId !== book.info.id) return 0
      const isSuggestion = event.type.startsWith("suggestion.")
      let delivered = 0
      for (const record of this.records.values()) {
        if (!record.enabled) continue
        if (!this.checkCompatibility(record.manifest).compatible) continue
        const perms = new Set(record.grantedPermissions)
        if (!perms.has("editing.subscribe")) continue
        if (isSuggestion && !perms.has("suggestions.read")) continue
        if (record.projectGrants[book.info.id]?.subscribe !== true) continue
        const worker = this.workers.get(record.id)
        if (!worker || worker.status !== "running") continue
        if (worker.dispatchEvent(event)) delivered++
      }
      return delivered
    } catch {
      return 0
    }
  }

  async shutdown(): Promise<void> {
    this.closing = true
    const running = Array.from(this.workers.values())
    this.workers.clear()
    await Promise.allSettled(running.map(handle => handle.stop()))
  }
}

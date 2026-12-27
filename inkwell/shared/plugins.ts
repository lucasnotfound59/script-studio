import { z } from "zod"
import { maxChars, type Snapshot } from "./types.ts"
import type { ChangeGroup, Revision, RevisionText } from "./workbench.ts"

export const PLUGIN_API_VERSION = 1

export const MAX_PLUGIN_ARCHIVE_BYTES = 32 * 1024 * 1024
export const MAX_PLUGIN_TOTAL_BYTES = 32 * 1024 * 1024
export const MAX_PLUGIN_FILE_BYTES = 16 * 1024 * 1024
export const MAX_PLUGIN_ENTRIES = 500

export const PLUGIN_PERMISSIONS = [
  "documents.read",
  "revisions.read",
  "suggestions.read",
  "editing.subscribe",
  "plugin.storage"
] as const

export type PluginPermission = (typeof PLUGIN_PERMISSIONS)[number]

export const pluginPermissionSchema = z.enum(PLUGIN_PERMISSIONS)

export const pluginPermissionMeta: Record<PluginPermission, { label: string; description: string }> = {
  "documents.read": {
    label: "读取已授权作品文稿",
    description: "仅可读取你明确勾选授权的作品中的文件列表与正文。"
  },
  "revisions.read": {
    label: "读取历史版本与快照",
    description: "仅可读取你明确勾选授权的作品中的修订记录与备份快照。"
  },
  "suggestions.read": {
    label: "读取修改建议与反馈",
    description: "可接收已授权作品中提出的修改建议、采纳决定与单条建议反馈。"
  },
  "editing.subscribe": {
    label: "订阅编辑事件",
    description: "可在已授权作品中接收保存、切换文稿、段落检查点与恢复事件。"
  },
  "plugin.storage": {
    label: "独立插件数据目录",
    description: "允许插件在应用数据目录下的专属隔离文件夹中读写自己的数据。"
  }
}

export function isSafePluginRelativePath(value: string): boolean {
  if (!value || value.length > 240) return false
  if (value.startsWith("/") || value.includes("\\") || value.includes("\0") || value.includes(":")) return false
  const parts = value.split("/")
  for (const part of parts) {
    if (!part || part === "." || part === "..") return false
  }
  return true
}

const safeEntryPathSchema = z.string().min(1).max(240).refine(isSafePluginRelativePath, {
  message: "插件入口路径必须是安全的相对路径。"
})

export const pluginSuggestionFeedbackSchema = z.strictObject({
  enabled: z.boolean(),
  buttonLabel: z.string().trim().min(1).max(24).optional(),
  tags: z.array(z.string().trim().min(1).max(24)).max(24).optional(),
  allowNote: z.boolean().optional()
})

export type PluginSuggestionFeedbackConfig = z.infer<typeof pluginSuggestionFeedbackSchema>

export const pluginUiManifestSchema = z.strictObject({
  panelTitle: z.string().trim().min(1).max(80).optional(),
  navLabel: z.string().trim().min(1).max(24).optional(),
  suggestionFeedback: pluginSuggestionFeedbackSchema.optional()
})

export type PluginUiManifest = z.infer<typeof pluginUiManifestSchema>

export const pluginManifestSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,63}$/, "插件 ID 仅支持小写字母、数字、连字符和下划线。"),
  name: z.string().trim().min(1).max(80),
  version: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/, "版本号格式不正确。"),
  apiVersion: z.int().min(1).max(1000),
  description: z.string().trim().max(400).optional(),
  author: z.string().trim().max(80).optional(),
  entry: z.strictObject({
    worker: safeEntryPathSchema,
    ui: safeEntryPathSchema.optional()
  }),
  permissions: z.array(pluginPermissionSchema).max(PLUGIN_PERMISSIONS.length).transform(list => Array.from(new Set(list))),
  ui: pluginUiManifestSchema.optional()
})

export type PluginManifest = z.infer<typeof pluginManifestSchema>

export const pluginProjectGrantSchema = z.strictObject({
  read: z.boolean(),
  subscribe: z.boolean()
})

export type PluginProjectGrant = z.infer<typeof pluginProjectGrantSchema>

export const pluginStatusSchema = z.enum(["stopped", "running", "error", "incompatible"])
export type PluginStatus = z.infer<typeof pluginStatusSchema>

export const pluginRecordSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,63}$/),
  manifest: pluginManifestSchema,
  enabled: z.boolean(),
  grantedPermissions: z.array(pluginPermissionSchema),
  projectGrants: z.record(z.string().min(1).max(128), pluginProjectGrantSchema),
  installedAt: z.number(),
  updatedAt: z.number()
})

export type PluginRecord = z.infer<typeof pluginRecordSchema>

export const pluginSummarySchema = z.strictObject({
  id: z.string(),
  manifest: pluginManifestSchema,
  enabled: z.boolean(),
  status: pluginStatusSchema,
  compatible: z.boolean(),
  compatibilityReason: z.string().optional(),
  grantedPermissions: z.array(pluginPermissionSchema),
  projectGrants: z.record(z.string(), pluginProjectGrantSchema),
  hasUi: z.boolean(),
  lastError: z.string().optional(),
  installedAt: z.number(),
  updatedAt: z.number()
})

export type PluginSummary = z.infer<typeof pluginSummarySchema>

export const pluginInspectResultSchema = z.strictObject({
  manifest: pluginManifestSchema,
  compatible: z.boolean(),
  compatibilityReason: z.string().optional(),
  existingVersion: z.string().optional(),
  token: z.string().length(64)
})

export type PluginInspectResult = z.infer<typeof pluginInspectResultSchema>

export interface PluginUiBundle {
  html: string
  title: string
  manifest: PluginManifest
}

const patchSchema = z.strictObject({
  from: z.int().nonnegative(),
  to: z.int().nonnegative(),
  insert: z.string().max(maxChars)
})

const changeGroupSchema = z.object({
  kind: z.enum(["author", "agent", "workflow", "external"]),
  label: z.string().max(100),
  channel: z.string().max(100).optional(),
  action: z.string().max(80),
  request: z.string().max(8000).optional(),
  reason: z.string().max(4000).optional(),
  provider: z.string().max(80).optional(),
  model: z.string().max(240).optional(),
  eventId: z.string().max(80).optional(),
  at: z.number().optional(),
  proposal: z.string().max(80).optional(),
  edits: z.array(patchSchema).max(10_000)
})

export const suggestionReviewItemSchema = z.strictObject({
  id: z.string().min(1).max(200),
  line: z.int().nonnegative(),
  original: z.string().max(maxChars),
  replacement: z.string().max(maxChars),
  from: z.int().nonnegative(),
  to: z.int().nonnegative(),
  paragraphFrom: z.int().nonnegative(),
  paragraphTo: z.int().nonnegative(),
  state: z.string().min(1).max(40),
  note: z.string().max(1000).optional(),
  contextBefore: z.string().max(2000),
  contextAfter: z.string().max(2000)
})

export const pluginHostEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("document.saved"),
    at: z.number(),
    projectId: z.string().min(1).max(128),
    path: z.string().min(1).max(500),
    priorHash: z.string().length(64),
    hash: z.string().length(64),
    priorText: z.string().max(maxChars),
    text: z.string().max(maxChars),
    revisionIds: z.array(z.string().max(100)).max(250),
    changes: z.array(changeGroupSchema).max(250)
  }),
  z.object({
    type: z.literal("document.switched"),
    at: z.number(),
    projectId: z.string().min(1).max(128),
    fromPath: z.string().max(500).optional(),
    toPath: z.string().min(1).max(500),
    text: z.string().max(maxChars).optional(),
    hash: z.string().length(64).optional()
  }),
  z.object({
    type: z.literal("document.checkpoint"),
    at: z.number(),
    projectId: z.string().min(1).max(128),
    path: z.string().min(1).max(500),
    hash: z.string().length(64),
    text: z.string().max(maxChars),
    reason: z.enum(["save", "paragraph_leave", "chapter_switch", "chapter_complete", "manual"]),
    paragraphFrom: z.int().nonnegative().optional(),
    paragraphTo: z.int().nonnegative().optional()
  }),
  z.object({
    type: z.literal("document.restored"),
    at: z.number(),
    projectId: z.string().min(1).max(128),
    path: z.string().min(1).max(500),
    beforeText: z.string().max(maxChars),
    afterText: z.string().max(maxChars),
    sourceType: z.enum(["revision", "snapshot", "draft"]),
    sourceId: z.string().max(200).optional()
  }),
  z.object({
    type: z.literal("suggestion.proposed"),
    at: z.number(),
    projectId: z.string().min(1).max(128),
    path: z.string().min(1).max(500),
    baseHash: z.string().length(64),
    documentVersion: z.number(),
    conversationId: z.string().max(200),
    entryId: z.string().max(200),
    provider: z.string().max(80),
    model: z.string().max(240).optional(),
    policy: z.string().max(80),
    prompt: z.string().max(maxChars),
    reply: z.string().max(maxChars),
    reviews: z.array(suggestionReviewItemSchema).max(500)
  }),
  z.object({
    type: z.literal("suggestion.decided"),
    at: z.number(),
    projectId: z.string().min(1).max(128),
    path: z.string().min(1).max(500),
    suggestionId: z.string().min(1).max(200),
    decision: z.enum(["accepted", "rejected", "undone", "redone", "conflict", "invalid", "dismissed"]),
    reason: z.string().max(2000).optional(),
    beforeText: z.string().max(maxChars).optional(),
    afterText: z.string().max(maxChars).optional(),
    from: z.int().nonnegative().optional(),
    to: z.int().nonnegative().optional(),
    paragraphFrom: z.int().nonnegative().optional(),
    paragraphTo: z.int().nonnegative().optional(),
    hash: z.string().length(64).optional()
  }),
  z.object({
    type: z.literal("suggestion.feedback"),
    at: z.number(),
    projectId: z.string().min(1).max(128),
    path: z.string().min(1).max(500),
    suggestionId: z.string().min(1).max(200),
    tags: z.array(z.string().max(60)).max(24),
    note: z.string().max(4000)
  })
])

export type DocumentSavedEvent = {
  type: "document.saved"
  at: number
  projectId: string
  path: string
  priorHash: string
  hash: string
  priorText: string
  text: string
  revisionIds: string[]
  changes: ChangeGroup[]
}

export type PluginHostEvent =
  | DocumentSavedEvent
  | Exclude<z.infer<typeof pluginHostEventSchema>, { type: "document.saved" }>

export interface PluginAuthorizedProject {
  id: string
  name: string
  studio: boolean
  read: boolean
  subscribe: boolean
}

export interface PluginDocumentData {
  path: string
  text: string
  hash: string
  revision?: string
  readOnly?: boolean
}

export interface PluginStorageInfo {
  dir: string
  writable: boolean
  exists: boolean
}

/**
 * Runtime context passed to a plugin worker's `activate(ctx)` export.
 * All privileged operations are delegated back to the host process over IPC,
 * where permissions and per-project grants are enforced independently.
 */
export interface PluginContext {
  pluginId: string
  apiVersion: number
  permissions: {
    list(): PluginPermission[]
    has(permission: PluginPermission): boolean
    projectGrants(): Record<string, PluginProjectGrant>
  }
  events: {
    on(handler: (event: PluginHostEvent) => void | Promise<void>): () => void
  }
  documents: {
    listAuthorizedProjects(): Promise<PluginAuthorizedProject[]>
    list(projectId: string): Promise<string[]>
    read(projectId: string, path: string): Promise<PluginDocumentData>
  }
  revisions: {
    list(projectId: string, path: string, before?: string): Promise<Revision[]>
    get(projectId: string, path: string, id: string): Promise<RevisionText>
    snapshots(projectId: string, path: string): Promise<Snapshot[]>
    snapshotContent(projectId: string, path: string, id: string): Promise<string>
  }
  storage: {
    dir: string
    info(): Promise<PluginStorageInfo>
  }
  ui: {
    registerRpc(method: string, handler: (params: unknown, meta?: { projectId?: string }) => unknown | Promise<unknown>): void
  }
}

export interface PluginWorkerModule {
  activate(ctx: PluginContext): void | Promise<void>
  deactivate?(): void | Promise<void>
}

// ---------------------------------------------------------------------------
// Host <-> Worker IPC Protocol (Node child_process IPC channel)
// ---------------------------------------------------------------------------

export type HostCallMethod =
  | "documents.listAuthorizedProjects"
  | "documents.list"
  | "documents.read"
  | "revisions.list"
  | "revisions.get"
  | "revisions.snapshots"
  | "revisions.snapshotContent"
  | "storage.info"

export type HostToWorkerMessage =
  | {
      type: "host:init"
      pluginId: string
      apiVersion: number
      workerEntry: string
      permissions: PluginPermission[]
      projectGrants: Record<string, PluginProjectGrant>
      dataDir: string
    }
  | {
      type: "host:grants-updated"
      projectGrants: Record<string, PluginProjectGrant>
    }
  | {
      type: "host:event"
      event: PluginHostEvent
    }
  | {
      type: "host:rpc"
      reqId: string
      method: string
      params: unknown
      projectId?: string
    }
  | {
      type: "host:call-result"
      reqId: string
      ok: boolean
      result?: unknown
      error?: string
    }
  | {
      type: "host:shutdown"
    }

export type WorkerToHostMessage =
  | {
      type: "worker:ready"
    }
  | {
      type: "worker:error"
      message: string
    }
  | {
      type: "worker:rpc-result"
      reqId: string
      ok: boolean
      result?: unknown
      error?: string
    }
  | {
      type: "worker:call"
      reqId: string
      method: HostCallMethod
      params: Record<string, unknown>
    }
  | {
      type: "worker:shutdown-ack"
    }

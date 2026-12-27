import type {
  PluginHostEvent,
  PluginInspectResult,
  PluginPermission,
  PluginSuggestionFeedbackConfig,
  PluginSummary,
  PluginUiBundle
} from "../shared/plugins.ts"
import { ApiError, api } from "./api.ts"

const PLUGIN_HEADERS = {
  "X-Inkwell": "local"
}

let cachedPlugins: PluginSummary[] = []
const docSubscribedProjects = new Set<string>()
const suggestionSubscribedProjects = new Set<string>()
const pluginListeners = new Set<() => void>()

export function subscribePlugins(listener: () => void): () => void {
  pluginListeners.add(listener)
  return () => {
    pluginListeners.delete(listener)
  }
}

function notifyPlugins() {
  for (const listener of pluginListeners) listener()
}

export function getCachedPlugins(): PluginSummary[] {
  return cachedPlugins
}

export function syncPluginSubscriptions(plugins: PluginSummary[]): void {
  cachedPlugins = plugins
  docSubscribedProjects.clear()
  suggestionSubscribedProjects.clear()
  for (const plugin of plugins) {
    if (!plugin.enabled || !plugin.compatible || plugin.status === "incompatible") continue
    const hasEditing = plugin.grantedPermissions.includes("editing.subscribe")
    const hasSuggestions = hasEditing && plugin.grantedPermissions.includes("suggestions.read")
    if (!hasEditing) continue
    for (const [projectId, grant] of Object.entries(plugin.projectGrants)) {
      if (!grant?.subscribe) continue
      docSubscribedProjects.add(projectId)
      if (hasSuggestions) suggestionSubscribedProjects.add(projectId)
    }
  }
  notifyPlugins()
}

/**
 * Fast local check so editor/chat code sends zero HTTP requests when
 * no enabled plugin holds the required permission & grant for the project.
 */
export function hasSubscribedPlugin(projectId: string, kind: "document" | "suggestion" = "document"): boolean {
  return kind === "suggestion"
    ? suggestionSubscribedProjects.has(projectId)
    : docSubscribedProjects.has(projectId)
}

export function getSuggestionFeedbackConfig(projectId?: string): PluginSuggestionFeedbackConfig | undefined {
  if (!projectId) return undefined
  for (const plugin of cachedPlugins) {
    if (!plugin.enabled || !plugin.compatible || plugin.status === "incompatible") continue
    if (!plugin.grantedPermissions.includes("editing.subscribe")) continue
    if (!plugin.grantedPermissions.includes("suggestions.read")) continue
    if (!plugin.projectGrants[projectId]?.subscribe) continue
    const feedback = plugin.manifest.ui?.suggestionFeedback
    if (feedback?.enabled) return feedback
  }
  return undefined
}

async function readErrorMessage(response: Response): Promise<string> {
  try {
    const data = await response.json() as { message?: string }
    if (typeof data?.message === "string" && data.message) return data.message
  } catch {
    // Fall back to HTTP status text when response body is not JSON.
  }
  return response.statusText || "插件操作未完成。"
}

async function postBinary<T>(path: string, data: ArrayBuffer | Uint8Array, extraHeaders: Record<string, string> = {}): Promise<T> {
  let response: Response
  const body = data instanceof Uint8Array
    ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    : data
  try {
    response = await fetch("/api/" + path, {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        ...PLUGIN_HEADERS,
        ...extraHeaders
      },
      body: body as BodyInit
    })
  } catch {
    throw new ApiError("本地服务未连接。请重新启动 Inkwell 后重试。", 0)
  }
  if (!response.ok) {
    throw new ApiError(await readErrorMessage(response), response.status)
  }
  return response.json() as Promise<T>
}

export async function listPlugins(project?: string): Promise<{ apiVersion: number; plugins: PluginSummary[] }> {
  const result = await api<{ apiVersion: number; plugins: PluginSummary[] }>(
    "plugins/list",
    project ? { project } : {}
  )
  syncPluginSubscriptions(result.plugins)
  return result
}

export function inspectPluginArchive(archive: ArrayBuffer | Uint8Array): Promise<PluginInspectResult> {
  return postBinary<PluginInspectResult>("plugins/inspect-archive", archive)
}

export async function installPluginArchive(
  archive: ArrayBuffer | Uint8Array,
  permissions: PluginPermission[],
  token?: string
): Promise<PluginSummary> {
  const extraHeaders: Record<string, string> = {
    "X-Inkwell-Plugin-Confirm": "confirmed",
    "X-Inkwell-Plugin-Permissions": permissions.join(",")
  }
  if (token) {
    extraHeaders["X-Inkwell-Plugin-Token"] = token
  }
  const result = await postBinary<{ plugin: PluginSummary }>("plugins/install-archive", archive, extraHeaders)
  return result.plugin
}

export async function togglePlugin(id: string, enabled: boolean): Promise<PluginSummary> {
  const result = await api<{ plugin: PluginSummary }>("plugins/toggle", { id, enabled })
  return result.plugin
}

export async function grantPluginProject(
  id: string,
  projectId: string,
  read: boolean,
  subscribe: boolean
): Promise<PluginSummary> {
  const result = await api<{ plugin: PluginSummary }>("plugins/grant", { id, projectId, read, subscribe })
  return result.plugin
}

export async function uninstallPlugin(id: string, removeData: boolean): Promise<{ ok: true }> {
  return api<{ ok: true }>("plugins/uninstall", { id, removeData })
}

export function fetchPluginUiBundle(id: string): Promise<PluginUiBundle> {
  return api<PluginUiBundle>("plugins/ui-bundle", { id })
}

export async function callPluginRpc(
  id: string,
  method: string,
  params?: unknown,
  projectId?: string
): Promise<unknown> {
  const payload: { id: string; method: string; params?: unknown; projectId?: string } = { id, method }
  if (params !== undefined) payload.params = params
  if (projectId) payload.projectId = projectId
  const result = await api<{ result: unknown }>("plugins/rpc", payload)
  return result.result
}

export async function emitPluginEvent(project: string, event: PluginHostEvent): Promise<number> {
  const kind = event.type.startsWith("suggestion.") ? "suggestion" : "document"
  if (!hasSubscribedPlugin(project, kind)) return 0
  try {
    const result = await api<{ ok: true; delivered: number }>("plugins/event", { project, event })
    return result.delivered
  } catch {
    // Plugin event delivery must never disrupt writing, saving, or review flows.
    return 0
  }
}

export async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text)
  const digest = await crypto.subtle.digest("SHA-256", bytes)
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("")
}

export function isSha256Hex(value?: string): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/i.test(value)
}

export function isPluginActiveForProject(plugin: PluginSummary, projectId?: string): boolean {
  if (!projectId || !plugin.enabled || !plugin.compatible) return false
  const grant = plugin.projectGrants[projectId]
  return !!(grant?.read || grant?.subscribe)
}

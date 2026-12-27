import { useEffect, useRef, useState } from "react"
import { Check, ExternalLink, Puzzle, RefreshCw, ShieldAlert, Trash2, Upload } from "lucide-react"
import {
  MAX_PLUGIN_ARCHIVE_BYTES,
  pluginPermissionMeta,
  type PluginInspectResult,
  type PluginPermission,
  type PluginStatus,
  type PluginSummary
} from "../shared/plugins.ts"
import type { Project } from "../shared/types.ts"
import { errorText } from "./api.ts"
import {
  grantPluginProject,
  inspectPluginArchive,
  installPluginArchive,
  listPlugins,
  togglePlugin,
  uninstallPlugin
} from "./plugins.ts"
import { Buttons, Modal } from "./ui.tsx"

const statusLabels: Record<PluginStatus, string> = {
  running: "运行中",
  stopped: "已停用",
  error: "错误",
  incompatible: "不兼容"
}

export function PluginManager({
  book,
  close,
  openPanel,
  onChanged
}: {
  book?: Project
  close: () => void
  openPanel: (pluginId: string) => void
  onChanged: (plugins: PluginSummary[]) => void
}) {
  const [plugins, setPlugins] = useState<PluginSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState("")
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [pendingArchive, setPendingArchive] = useState<ArrayBuffer>()
  const [inspected, setInspected] = useState<PluginInspectResult>()
  const [selectedPermissions, setSelectedPermissions] = useState<PluginPermission[]>([])
  const [confirmPermissions, setConfirmPermissions] = useState(false)
  const [installing, setInstalling] = useState(false)
  const [uninstallingId, setUninstallingId] = useState("")
  const fileInputRef = useRef<HTMLInputElement>(null)

  async function refreshList() {
    setError("")
    try {
      const result = await listPlugins(book?.id)
      setPlugins(result.plugins)
      onChanged(result.plugins)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void refreshList()
  }, [book?.id])

  function clearPending() {
    setPendingArchive(undefined)
    setInspected(undefined)
    setSelectedPermissions([])
    setConfirmPermissions(false)
  }

  async function handleFileSelected(file: File) {
    setError("")
    setNotice("")
    clearPending()
    if (!file.name.toLowerCase().endsWith(".zip")) {
      setError("请选择本地 .zip 格式的插件包。")
      return
    }
    if (file.size > MAX_PLUGIN_ARCHIVE_BYTES) {
      setError("插件包大小超过 32 MB 上限。")
      return
    }
    setInstalling(true)
    try {
      const buffer = await file.arrayBuffer()
      const result = await inspectPluginArchive(buffer)
      setPendingArchive(buffer)
      setInspected(result)
      setSelectedPermissions([...result.manifest.permissions])
      setConfirmPermissions(false)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setInstalling(false)
    }
  }

  async function handleInstall() {
    if (!pendingArchive || !inspected || !inspected.compatible || !confirmPermissions) return
    setInstalling(true)
    setError("")
    setNotice("")
    try {
      const installed = await installPluginArchive(pendingArchive, selectedPermissions, inspected.token)
      clearPending()
      await refreshList()
      setNotice(`已安装 ${installed.manifest.name} v${installed.manifest.version}。如需访问当前作品，请在下方单独勾选授权。`)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setInstalling(false)
    }
  }

  async function handleToggle(plugin: PluginSummary) {
    setBusyId(plugin.id)
    setError("")
    setNotice("")
    try {
      await togglePlugin(plugin.id, !plugin.enabled)
      await refreshList()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusyId("")
    }
  }

  async function handleGrant(plugin: PluginSummary, field: "read" | "subscribe", value: boolean) {
    if (!book) return
    setBusyId(plugin.id)
    setError("")
    setNotice("")
    const current = plugin.projectGrants[book.id] ?? { read: false, subscribe: false }
    const nextRead = field === "read" ? value : current.read
    const nextSubscribe = field === "subscribe" ? value : current.subscribe
    try {
      await grantPluginProject(plugin.id, book.id, nextRead, nextSubscribe)
      await refreshList()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusyId("")
    }
  }

  async function handleUninstall(plugin: PluginSummary, removeData: boolean) {
    setBusyId(plugin.id)
    setError("")
    setNotice("")
    try {
      await uninstallPlugin(plugin.id, removeData)
      setUninstallingId("")
      await refreshList()
      setNotice(removeData ? `已卸载 ${plugin.manifest.name} 并删除插件数据。` : `已卸载 ${plugin.manifest.name}，插件数据已保留。`)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusyId("")
    }
  }

  function togglePermissionChoice(permission: PluginPermission) {
    setSelectedPermissions(prev =>
      prev.includes(permission) ? prev.filter(item => item !== permission) : [...prev, permission]
    )
  }

  return <Modal title="插件管理" close={close} wide busy={installing}>
    <div className="plugin-manager-intro">
      <p className="hint">Inkwell 不安装任何插件即可完整写作。插件默认停用且不授权任何作品，仅在本地隔离进程中运行。</p>
      <div className="row" style={{ gap: 8 }}>
        <button type="button" className="quiet" disabled={loading || installing} onClick={() => void refreshList()}>
          <RefreshCw />刷新
        </button>
        <button type="button" className="primary" disabled={installing} onClick={() => fileInputRef.current?.click()}>
          <Upload />{installing && !inspected ? "正在检查…" : "从本地 ZIP 安装"}
        </button>
      </div>
    </div>

    <input
      ref={fileInputRef}
      type="file"
      accept=".zip,application/zip"
      hidden
      onChange={e => {
        const file = e.target.files?.[0]
        e.target.value = ""
        if (file) void handleFileSelected(file)
      }}
    />

    {error && <p className="error" role="alert">{error}</p>}
    {notice && <p className="hint" role="status">{notice}</p>}

    {inspected && (
      <section className="plugin-inspect" aria-label="确认插件安装与权限">
        <div className="plugin-card-head">
          <div className="plugin-card-title">
            <strong>{inspected.manifest.name}</strong>
            <small>v{inspected.manifest.version}</small>
            {inspected.existingVersion && <small> · 当前已装 v{inspected.existingVersion}（升级将保留数据与作品授权）</small>}
          </div>
          <span className={"plugin-badge " + (inspected.compatible ? "is-running" : "is-incompatible")}>
            {inspected.compatible ? `兼容 API v${inspected.manifest.apiVersion}` : `不兼容 API v${inspected.manifest.apiVersion}`}
          </span>
        </div>

        {inspected.manifest.description && <p className="plugin-card-desc">{inspected.manifest.description}</p>}

        <div className="plugin-inspect-meta">
          <span>ID：{inspected.manifest.id}</span>
          {inspected.manifest.author && <span>作者：{inspected.manifest.author}</span>}
          <span>接口版本：v{inspected.manifest.apiVersion}</span>
        </div>

        {!inspected.compatible && (
          <p className="plugin-error-note" role="alert">
            <ShieldAlert /> {inspected.compatibilityReason || "此插件的接口版本与当前 Inkwell 不兼容，无法安装。"}
          </p>
        )}

        <div>
          <div className="plugin-grants-title">插件申请的权限（可取消不需要的权限）</div>
          {inspected.manifest.permissions.length === 0 ? (
            <p className="hint" style={{ margin: "6px 0 0" }}>此插件未申请额外权限。</p>
          ) : (
            <ul className="plugin-perm-list">
              {inspected.manifest.permissions.map(permission => {
                const meta = pluginPermissionMeta[permission]
                return <li key={permission}>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={selectedPermissions.includes(permission)}
                      disabled={!inspected.compatible || installing}
                      onChange={() => togglePermissionChoice(permission)}
                    />
                    <strong>{meta.label}</strong>
                    <code>{permission}</code>
                  </label>
                  <span>{meta.description}</span>
                </li>
              })}
            </ul>
          )}
        </div>

        {inspected.compatible && (
          <label className="check">
            <input
              type="checkbox"
              checked={confirmPermissions}
              disabled={installing}
              onChange={e => setConfirmPermissions(e.target.checked)}
            />
            我已确认上述插件来源与权限范围。安装后仍需在列表中单独开启插件并逐个作品授权。
          </label>
        )}

        <div className="buttons" style={{ marginTop: 4 }}>
          <button type="button" className="quiet" disabled={installing} onClick={clearPending}>取消</button>
          <button
            type="button"
            className="primary"
            disabled={!inspected.compatible || !confirmPermissions || installing}
            onClick={() => void handleInstall()}
          >
            <Check />{installing ? "正在安装…" : inspected.existingVersion ? "确认升级插件" : "确认安装插件"}
          </button>
        </div>
      </section>
    )}

    {loading ? (
      <p className="hint">正在读取插件列表…</p>
    ) : plugins.length === 0 && !inspected ? (
      <div className="plugin-empty">
        <Puzzle />
        <strong>尚未安装任何插件</strong>
        <p className="hint">不装插件也可以正常写作、审阅和管理作品记忆。如果有本地插件 ZIP 包，可以在这里检查权限后选择性安装。</p>
        <button type="button" className="quiet" disabled={installing} onClick={() => fileInputRef.current?.click()}>
          <Upload />选择本地 .zip 插件包
        </button>
      </div>
    ) : plugins.length > 0 && (
      <div className="plugin-list" role="list">
        {plugins.map(plugin => {
          const busy = busyId === plugin.id
          const currentGrant = book ? (plugin.projectGrants[book.id] ?? { read: false, subscribe: false }) : undefined
          const canRead = plugin.grantedPermissions.includes("documents.read") || plugin.grantedPermissions.includes("revisions.read")
          const canSubscribe = plugin.grantedPermissions.includes("editing.subscribe") || plugin.grantedPermissions.includes("suggestions.read")
          const confirmingUninstall = uninstallingId === plugin.id
          return <article className="plugin-card" key={plugin.id} role="listitem">
            <div className="plugin-card-head">
              <div className="plugin-card-title">
                <strong>{plugin.manifest.name}</strong>
                <small>v{plugin.manifest.version}</small>
                {plugin.manifest.author && <small> · {plugin.manifest.author}</small>}
                {plugin.manifest.description && <p className="plugin-card-desc">{plugin.manifest.description}</p>}
              </div>
              <span className={"plugin-badge is-" + plugin.status}>{statusLabels[plugin.status]}</span>
            </div>

            {plugin.lastError && <p className="plugin-error-note">{plugin.lastError}</p>}
            {!plugin.compatible && plugin.compatibilityReason && (
              <p className="plugin-error-note">{plugin.compatibilityReason}</p>
            )}

            {book && (canRead || canSubscribe) && (
              <div className="plugin-grants">
                <div className="plugin-grants-title">当前作品授权：{book.name}（默认关闭）</div>
                {canRead && (
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={!!currentGrant?.read}
                      disabled={busy}
                      onChange={e => void handleGrant(plugin, "read", e.target.checked)}
                    />
                    允许读取当前作品
                  </label>
                )}
                {canSubscribe && (
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={!!currentGrant?.subscribe}
                      disabled={busy}
                      onChange={e => void handleGrant(plugin, "subscribe", e.target.checked)}
                    />
                    允许订阅编辑与建议事件
                  </label>
                )}
              </div>
            )}

            {confirmingUninstall ? (
              <div className="plugin-uninstall-box">
                <p>确定卸载「{plugin.manifest.name}」吗？请选择是否保留该插件的独立数据目录。</p>
                <div className="plugin-card-actions">
                  <button type="button" className="quiet" disabled={busy} onClick={() => setUninstallingId("")}>取消</button>
                  <button type="button" className="quiet" disabled={busy} onClick={() => void handleUninstall(plugin, false)}>
                    保留数据并卸载
                  </button>
                  <button type="button" className="primary" disabled={busy} onClick={() => void handleUninstall(plugin, true)}>
                    <Trash2 />同时删除插件数据
                  </button>
                </div>
              </div>
            ) : (
              <div className="plugin-card-actions">
                <button
                  type="button"
                  className={plugin.enabled ? "quiet" : "primary"}
                  disabled={busy || (!plugin.enabled && !plugin.compatible)}
                  onClick={() => void handleToggle(plugin)}
                >
                  {plugin.enabled ? "停用" : "启用"}
                </button>
                {plugin.enabled && plugin.hasUi && (
                  <button
                    type="button"
                    className="quiet"
                    disabled={busy}
                    onClick={() => openPanel(plugin.id)}
                  >
                    <ExternalLink />打开面板
                  </button>
                )}
                <button
                  type="button"
                  className="text-btn push"
                  disabled={busy}
                  onClick={() => setUninstallingId(plugin.id)}
                >
                  <Trash2 />卸载
                </button>
              </div>
            )}
          </article>
        })}
      </div>
    )}

    <Buttons close={close}><span /></Buttons>
  </Modal>
}

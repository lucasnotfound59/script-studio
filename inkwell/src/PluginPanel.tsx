import { useEffect, useId, useMemo, useRef, useState } from "react"
import { RefreshCw, X } from "lucide-react"
import type { PluginUiBundle } from "../shared/plugins.ts"
import { errorText } from "./api.ts"
import { callPluginRpc, fetchPluginUiBundle } from "./plugins.ts"
import { Icon } from "./ui.tsx"

const MAX_PICKED_FILE_BYTES = 32 * 1024 * 1024
const MAX_PICKED_FILE_COUNT = 50
const MAX_PICKED_TOTAL_BYTES = 64 * 1024 * 1024

interface PickedFileResult {
  name: string
  size: number
  lastModified: number
  mimeType: string
  encoding: "base64" | "utf8"
  content: string
}

interface IncomingBridgeMessage {
  type?: unknown
  channel?: unknown
  reqId?: unknown
  method?: unknown
  params?: unknown
  projectId?: unknown
  accept?: unknown
  multiple?: unknown
  filename?: unknown
  content?: unknown
  mimeType?: unknown
  message?: unknown
}

function isBinaryFile(file: File): boolean {
  const lower = file.name.toLowerCase()
  if (/\.(md|markdown|txt|json|jsonl|csv|tsv|xml|yaml|yml|html|htm|css|js|ts)$/i.test(lower)) {
    return false
  }
  if (file.type.startsWith("text/") || file.type === "application/json" || file.type === "application/xml") {
    return false
  }
  return true
}

function bytesToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  const chunkSize = 0x8000
  let binary = ""
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize)
    binary += String.fromCharCode(...chunk)
  }
  return btoa(binary)
}

function triggerDownload(filename: string, content: string, mimeType = "application/octet-stream") {
  const safeName = (filename || "download.txt").replace(/[/\\:*?"<>|\0]+/g, "_").slice(0, 180)
  const blob = new Blob([content], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = safeName
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

function outsideDialog(dialog: HTMLDialogElement, x: number, y: number) {
  const box = dialog.getBoundingClientRect()
  return x < box.left || x > box.right || y < box.top || y > box.bottom
}

export function PluginPanel({
  pluginId,
  fallbackTitle,
  projectId,
  projectName,
  theme,
  close,
  notify
}: {
  pluginId: string
  fallbackTitle?: string
  projectId?: string
  projectName?: string
  theme: "light" | "dark"
  close: () => void
  notify: (message: string) => void
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const backdropDownRef = useRef(false)
  const titleId = useId()
  const channel = useMemo(() => crypto.randomUUID(), [pluginId])
  const pendingPickerRef = useRef<{ reqId: string; finish: (files: PickedFileResult[], err?: string) => void } | null>(null)
  const contextRef = useRef({ theme, projectId: projectId ?? "", projectName: projectName ?? "" })
  contextRef.current = { theme, projectId: projectId ?? "", projectName: projectName ?? "" }

  const [bundle, setBundle] = useState<PluginUiBundle>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [reloadTick, setReloadTick] = useState(0)

  useEffect(() => {
    const dialog = dialogRef.current!
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    dialog.showModal()
    dialog.focus({ preventScroll: true })
    return () => {
      pendingPickerRef.current = null
      dialog.close()
      if (previous?.isConnected) previous.focus({ preventScroll: true })
    }
  }, [])

  useEffect(() => {
    let alive = true
    setLoading(true)
    setError("")
    setBundle(undefined)
    void fetchPluginUiBundle(pluginId)
      .then(result => {
        if (alive) setBundle(result)
      })
      .catch(e => {
        if (alive) setError(errorText(e))
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [pluginId, reloadTick])

  function postToFrame(payload: Record<string, unknown>) {
    const target = iframeRef.current?.contentWindow
    if (!target) return
    target.postMessage({ ...payload, channel }, "*")
  }

  useEffect(() => {
    postToFrame({ type: "inkwell-host:theme", theme })
  }, [theme])

  useEffect(() => {
    function handleMessage(event: MessageEvent<unknown>) {
      const frameWindow = iframeRef.current?.contentWindow
      if (!frameWindow || event.source !== frameWindow) return
      if (event.origin !== "null") return
      const data = event.data as IncomingBridgeMessage | null
      if (!data || typeof data !== "object" || data.channel !== channel || typeof data.type !== "string") return

      if (data.type === "plugin.rpc") {
        const reqId = typeof data.reqId === "string" ? data.reqId : ""
        const method = typeof data.method === "string" ? data.method : ""
        const targetProject = typeof data.projectId === "string" ? data.projectId : contextRef.current.projectId || undefined
        if (!reqId || !method) return
        void callPluginRpc(pluginId, method, data.params, targetProject)
          .then(result => {
            postToFrame({ type: "inkwell-host:rpc-result", reqId, ok: true, result })
          })
          .catch(e => {
            postToFrame({ type: "inkwell-host:rpc-result", reqId, ok: false, error: errorText(e) })
          })
        return
      }

      if (data.type === "host.getContext") {
        const reqId = typeof data.reqId === "string" ? data.reqId : ""
        if (!reqId) return
        postToFrame({
          type: "inkwell-host:context-result",
          reqId,
          ok: true,
          context: { ...contextRef.current }
        })
        return
      }

      if (data.type === "host.notify") {
        if (typeof data.message === "string" && data.message.trim()) {
          notify(data.message.slice(0, 400))
        }
        return
      }

      if (data.type === "host.downloadFile") {
        if (typeof data.filename === "string" && typeof data.content === "string") {
          const mimeType = typeof data.mimeType === "string" ? data.mimeType : "application/octet-stream"
          triggerDownload(data.filename, data.content, mimeType)
        }
        return
      }

      if (data.type === "host.pickFiles") {
        const reqId = typeof data.reqId === "string" ? data.reqId : ""
        if (!reqId) return
        if (pendingPickerRef.current) {
          postToFrame({ type: "inkwell-host:files-result", reqId, ok: false, error: "已有文件选择窗口打开。" })
          return
        }
        const input = fileInputRef.current
        if (!input) {
          postToFrame({ type: "inkwell-host:files-result", reqId, ok: false, error: "当前窗口无法打开文件选择器。" })
          return
        }
        input.accept = typeof data.accept === "string" ? data.accept : ""
        input.multiple = data.multiple !== false
        pendingPickerRef.current = {
          reqId,
          finish(files, err) {
            pendingPickerRef.current = null
            if (err) postToFrame({ type: "inkwell-host:files-result", reqId, ok: false, error: err })
            else postToFrame({ type: "inkwell-host:files-result", reqId, ok: true, files })
          }
        }
        input.value = ""
        input.click()
      }
    }

    window.addEventListener("message", handleMessage)
    return () => window.removeEventListener("message", handleMessage)
  }, [channel, pluginId, notify])

  async function handlePickedFiles(fileList: FileList | null) {
    const pending = pendingPickerRef.current
    if (!pending) return
    if (!fileList || fileList.length === 0) {
      pending.finish([])
      return
    }
    try {
      const files = Array.from(fileList)
      if (files.length > MAX_PICKED_FILE_COUNT) {
        throw new Error(`一次最多只能选择 ${MAX_PICKED_FILE_COUNT} 个文件。`)
      }
      let totalBytes = 0
      const results: PickedFileResult[] = []
      for (const file of files) {
        if (file.size > MAX_PICKED_FILE_BYTES) {
          throw new Error(`文件「${file.name}」超过 32 MB 限制。`)
        }
        totalBytes += file.size
        if (totalBytes > MAX_PICKED_TOTAL_BYTES) {
          throw new Error("所选文件总大小超过 64 MB 限制。")
        }
        if (isBinaryFile(file)) {
          const buffer = await file.arrayBuffer()
          results.push({
            name: file.name,
            size: file.size,
            lastModified: file.lastModified,
            mimeType: file.type || "application/octet-stream",
            encoding: "base64",
            content: bytesToBase64(buffer)
          })
        } else {
          const text = await file.text()
          results.push({
            name: file.name,
            size: file.size,
            lastModified: file.lastModified,
            mimeType: file.type || "text/plain;charset=utf-8",
            encoding: "utf8",
            content: text
          })
        }
      }
      pending.finish(results)
    } catch (e) {
      pending.finish([], errorText(e))
    }
  }

  useEffect(() => {
    const input = fileInputRef.current
    if (!input) return
    const onCancel = () => {
      pendingPickerRef.current?.finish([])
    }
    input.addEventListener("cancel", onCancel)
    return () => input.removeEventListener("cancel", onCancel)
  }, [])

  const panelTitle = bundle?.title || bundle?.manifest.ui?.panelTitle || bundle?.manifest.name || fallbackTitle || "插件面板"

  return <dialog
    ref={dialogRef}
    tabIndex={-1}
    aria-labelledby={titleId}
    className="wide plugin-panel-dialog"
    onCancel={e => {
      if (e.target !== e.currentTarget) return
      e.preventDefault()
      close()
    }}
    onPointerDown={e => {
      backdropDownRef.current = e.target === dialogRef.current && outsideDialog(dialogRef.current, e.clientX, e.clientY)
    }}
    onClick={e => {
      const startedOutside = backdropDownRef.current
      backdropDownRef.current = false
      if (startedOutside && e.target === dialogRef.current && outsideDialog(dialogRef.current, e.clientX, e.clientY)) close()
    }}
  >
    <div className="dialog-head">
      <h2 id={titleId}>{panelTitle}</h2>
      <div className="row" style={{ gap: 6 }}>
        <Icon label="重新加载插件面板" disabled={loading} onClick={() => setReloadTick(t => t + 1)}>
          <RefreshCw />
        </Icon>
        <Icon label="关闭" onClick={close}><X /></Icon>
      </div>
    </div>
    <div className="dialog-body">
      {loading && <div className="plugin-panel-state">正在加载插件界面…</div>}
      {!loading && error && (
        <div className="plugin-panel-state" role="alert">
          <p className="error">{error}</p>
          <button type="button" className="quiet" onClick={() => setReloadTick(t => t + 1)}>
            <RefreshCw />重试
          </button>
        </div>
      )}
      {!loading && !error && bundle && (
        <iframe
          ref={iframeRef}
          className="plugin-panel-frame"
          title={panelTitle}
          sandbox="allow-scripts"
          srcDoc={bundle.html}
          onLoad={() => {
            postToFrame({
              type: "inkwell-host:init",
              theme: contextRef.current.theme,
              projectId: contextRef.current.projectId,
              projectName: contextRef.current.projectName,
              pluginId
            })
          }}
        />
      )}
    </div>
    <input
      ref={fileInputRef}
      type="file"
      hidden
      onChange={e => {
        const files = e.target.files
        void handlePickedFiles(files).finally(() => {
          e.target.value = ""
        })
      }}
    />
  </dialog>
}

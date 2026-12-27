import { useRef, useState } from "react"
import { Download, LoaderCircle, Upload } from "lucide-react"
import { importSessions, chatDirectory } from "./storage.ts"
import { type Destination, type Project, type Mode } from "../shared/types.ts"
import type { Desk } from "./desk.ts"
import { Modal } from "./ui.tsx"
import { errorText } from "./api.ts"

type Page = { path: string; mode: Mode; name: string; draft: string
  messages: { prompt: string; reply: string }[] }

function decode(data: unknown, project: Project) {
  if (!data || typeof data !== "object" || !("format" in data) || data.format !== "inkwell-chat-v1" ||
      !("project" in data) || data.project !== project.id || !("pages" in data) || !Array.isArray(data.pages)) {
    throw new Error("请打开导出对话时的同一作品文件夹，再选择 Inkwell 对话文件。")
  }
  const pages: Page[] = []
  for (const page of data.pages) {
    if (!page || typeof page.path !== "string" || typeof page.name !== "string" || typeof page.draft !== "string" ||
        !["novel","script"].includes(page.mode) || !Array.isArray(page.messages) ||
        !page.messages.every((entry: unknown) => entry && typeof entry === "object" && "prompt" in entry && "reply" in entry &&
          typeof entry.prompt === "string" && typeof entry.reply === "string")) throw new Error("对话文件不完整，已停止导入。")
    if (!project.files.includes(page.path)) throw new Error("作品中找不到「" + page.path + "」。请核对文件名。")
    pages.push(page)
  }
  return pages
}

export function TransferDialog({ book, desk, close, busy, appCustom, openConfig }: {
  book: Project; desk?: Desk; close: () => void; busy: boolean
  appCustom?: Destination; openConfig?: () => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [pending, setPending] = useState(false)
  const [message, setMessage] = useState("")
  const [error, setError] = useState("")
  const activeCustom = appCustom ?? desk?.custom
  const safeClose = () => { if (!pending) close() }
  const run = async (operation: () => Promise<void>) => {
    setPending(true); setMessage(""); setError("")
    try {
      if (desk && !await desk.flushForClose()) throw new Error("请先处理当前稿件的保存问题。")
      await operation()
    } catch (e) { setError(errorText(e)) }
    finally { setPending(false) }
  }
  const exportLocal = () => run(async () => {
    const pages: Page[] = []
    for (const { key, rows } of await chatDirectory(book.id)) {
      const [, path, mode] = JSON.parse(key)
      if (!book.files.includes(path)) continue
      for (const thread of rows) {
        if (!(thread.log.length || thread.draft)) continue
        pages.push({
          name: thread.name, draft: thread.draft, path, mode,
          messages: thread.log.map(m => ({ prompt: m.prompt, reply: [m.reply,
            ...m.reviews.map(r => "原文\n" + r.original + "\n建议\n" + r.replacement)].join("\n\n") }))
        })
      }
    }
    if (!pages.length) throw new Error("这里还没有可导出的对话。请在原来使用的浏览器或应用中打开本项目。")
    const archive = JSON.stringify({ format: "inkwell-chat-v1", project: book.id, pages })
    const url = URL.createObjectURL(new Blob([archive], { type: "application/json" }))
    const a = document.createElement("a")
    a.href = url
    a.download = book.name + "-对话.inkwell.json"
    a.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 60000)
    setMessage("已准备 " + pages.length + " 条对话。请把文件存放在私人位置。")
  })
  const take = (file: File) => run(async () => {
    if (file.size > 64_000_000) throw new Error("对话文件超过 64 MB。")
    if (activeCustom) throw new Error("请先切回 Codex，再导入对话。")
    const data = decode(JSON.parse(await file.text()), book)
    const incoming = new Map<string, import("./storage.ts").Conversation[]>()
    for (const page of data) {
      const key = JSON.stringify([book.id, page.path, page.mode, "codex"])
      const list = incoming.get(key) ?? []
      list.push({ id: crypto.randomUUID(), name: ("导入 · " + page.name).slice(0, 42), role: "", draft: page.draft,
        policy: "suggest", updated: Date.now(), refs: [],
        log: page.messages.map(m => ({ id: crypto.randomUUID(), prompt: m.prompt, reply: m.reply, reviews: [], refs: [], policy: "advice" })) })
      incoming.set(key, list)
    }
    await importSessions(incoming)
    if (desk) {
      desk.sessions.push(...incoming.get(desk.key) ?? [])
      desk.refresh()
    }
    setMessage("已导入 " + data.length + " 条对话。点右侧对话名称可查看。")
  })
  return <Modal title="迁移项目对话" close={safeClose}>
    <p>浏览器与 Mac 应用分别保存对话。请先在原来的工作台打开《{book.name}》，点作品名称，导出对话。再到另一端打开同一作品文件夹，导入文件。</p>
    <p className="hint">导出内容包括本项目的请求、回复、建议文字和输入框草稿，可能含有稿件原文。不会导出登录凭证或服务密钥。导入追加独立的对话副本，原建议只供阅读，后续生成使用新会话。</p>
    <input ref={input} type="file" hidden accept=".json" onChange={e => {
      const file = e.target.files?.[0]
      e.target.value = ""
      if (file) void take(file)
    }} />
    {activeCustom && <p className="memory-warn" role="alert">
      <span>导入对话副本仅支持 Codex 会话。当前已配置其他服务，请先切回 Codex 后再选择文件。</span>
      {openConfig && <>{" "}<button type="button" className="text-btn" onClick={openConfig}>前往 AI 设置</button></>}
    </p>}
    {pending && <p className="row hint" role="status"><LoaderCircle className="spin" />正在处理对话文件…</p>}
    {busy && <p className="hint">请先等当前操作结束。</p>}
    {error && <p className="error" role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    <div className="buttons">
      <button className="quiet" disabled={pending} onClick={safeClose}>取消</button>
      <button className="quiet push" disabled={pending || busy} onClick={() => void exportLocal()}><Download />导出对话</button>
      <button className="primary" disabled={pending || busy || !!activeCustom} onClick={() => input.current?.click()}><Upload />导入副本</button>
    </div>
  </Modal>
}

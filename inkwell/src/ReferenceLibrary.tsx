import { useRef, useState } from "react"
import { FileInput, FileText, Plus, X } from "lucide-react"
import { unzipSync } from "fflate"
import { docxText } from "./docx.ts"
import { api, errorText } from "./api.ts"
import { Buttons, Icon, Modal } from "./ui.tsx"
import { maxChars, title, type Project } from "../shared/types.ts"
import type { SourceText } from "../shared/script.ts"

type Entry = { id: string; name: string; text: string; error?: string }
export const refPath = (path: string) => path.startsWith("参考资料/")

function epubText(input: Uint8Array) {
  let size = 0
  const files = unzipSync(input, { filter: f => {
    if (!/\.(opf|xhtml|html|htm)$/i.test(f.name)) return false
    size += f.originalSize
    if (size > 16_000_000) throw new Error("电子书正文过大，请先拆分。")
    return true
  } })
  const xml = (name: string) => {
    const text = new TextDecoder().decode(files[name]).replace(/<!DOCTYPE[^>]*>/gi, "")
    if (/<!ENTITY/i.test(text)) throw new Error("不支持带外部实体的电子书。")
    const doc = new DOMParser().parseFromString(text.replaceAll("&nbsp;", " "), "application/xml")
    if (doc.querySelector("parsererror")) throw new Error("电子书章节格式异常，未导入。")
    return doc
  }
  const opf = Object.keys(files).find(f => f.endsWith(".opf"))
  if (!opf) throw new Error("缺少 EPUB 目录。")
  const doc = xml(opf)
  const items = new Map([...doc.getElementsByTagNameNS("*", "item")].map(node =>
    [node.getAttribute("id"), node.getAttribute("href")]))
  const chapters: string[] = []
  for (const item of doc.getElementsByTagNameNS("*", "itemref")) {
    const name = items.get(item.getAttribute("idref"))
    if (!name || !/\.(?:x?html|htm)(?:#.*)?$/i.test(name)) continue
    const location = decodeURIComponent(new URL(name, "https://book.invalid/" + opf).pathname.slice(1))
    if (!Object.hasOwn(files, location)) throw new Error("电子书缺少章节，未导入。")
    const page = xml(location)
    const body = page.getElementsByTagNameNS("*", "body")[0]
    if (!body) continue
    const nodes = Array.from(body.getElementsByTagNameNS("*", "*")).filter(el => /^(?:p|h[1-6]|li|pre)$/.test(el.localName))
    const text = nodes.length ? nodes.map(el => el.textContent?.trim()).filter(Boolean).join("\n\n") : body.textContent
    if (text) chapters.push(text)
  }
  return chapters.join("\n\n")
}
export async function convert(file: File) {
  if (file.size > 32_000_000) throw new Error("单个文件不能超过 32 MB。")
  const ext = file.name.split(".").at(-1)?.toLowerCase() || ""
  if (ext === "docx") return docxText(file)
  if (["md", "markdown", "txt", "fountain", "csv", "json", "srt", "vtt", "epub"].includes(ext)) {
    const bytes = new Uint8Array(await file.arrayBuffer())
    if (ext === "epub") return epubText(bytes)
    const codec = bytes[0] === 255 && bytes[1] === 254 ? "utf-16le" :
      bytes[0] === 254 && bytes[1] === 255 ? "utf-16be" : "utf-8"
    try { return new TextDecoder(codec, { fatal: true }).decode(bytes) }
    catch (error) {
      if (!(error instanceof TypeError)) throw error
      return new TextDecoder("gb18030", { fatal: true }).decode(bytes)
    }
  }
  const response = await fetch("/api/extract/" + ext, { method: "POST",
    headers: { "Content-Type": "application/octet-stream", "X-Inkwell": "local" }, body: file })
  const payload = await response.json()
  if (!response.ok) throw new Error(payload.message)
  return payload.text as string
}

export function ReferenceLibrary({ book, close, updated, open, classify }: {
  classify: (sources: SourceText[]) => void
  book: Project; close: () => void; updated: (project: Project) => void; open: (path: string) => void
}) {
  const [items, setItems] = useState<Entry[]>([])
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState("")
  const [editing, setEditing] = useState("")
  const ref = useRef<HTMLInputElement>(null)
  async function files(list: File[]) {
    if (busy) return
    setBusy(true)
    setStatus("")
    for (const file of list) {
      const entry: Entry = { id: crypto.randomUUID(), name: file.name.replace(/\.[^.]+$/, "").slice(0, 100), text: "" }
      try {
        entry.text = (await convert(file)).replace(/\r\n?/g, "\n")
        if (entry.text.length > maxChars || entry.text.includes("\0") || !entry.text.trim()) throw new Error("内容过长、为空或含无法识别的字符。")
      } catch (error) { entry.error = errorText(error) }
      setItems(old => [...old, entry])
    }
    setBusy(false)
  }
  async function save() {
    setBusy(true)
    let count = 0
    for (const entry of items) {
      if (entry.error || !entry.name.trim() || !entry.text.trim()) continue
      try {
        const result = await api<{ project: Project; path: string }>("create", {
          project: book.id, name: entry.name, kind: "reference", content: entry.text
        })
        updated(result.project)
        setItems(old => old.filter(item => item.id !== entry.id))
        count++
      } catch (error) {
        setStatus("已导入 " + count + " 份。" + errorText(error))
        setBusy(false)
        return
      }
    }
    setStatus("已保存 " + count + " 份资料。点文件名可独立研读，聊天框的回形针可以引用全文或节选。")
    setBusy(false)
  }
  const available = book.files.filter(refPath)
  return <Modal title="参考资料库" close={close} wide>
    <p className="hint">可让 Agent 按内容拆成多份资料，或直接按原文件保存。只在你确认后发送给模型，原件和正文保持不变。</p>
    <div className="ref-drop" onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); void files([...e.dataTransfer.files]) }}>
      <input hidden type="file" multiple ref={ref} accept=".txt,.md,.markdown,.doc,.docx,.rtf,.odt,.pdf,.csv,.json,.srt,.vtt,.epub,.html,.htm"
        onChange={e => { const selected = Array.from(e.target.files ?? []); e.target.value = ""; void files(selected) }} />
      <button className="primary" disabled={busy} onClick={() => ref.current?.click()}><FileInput />选择资料文件</button>
      <button className="quiet" disabled={busy} onClick={() => {
        const id = crypto.randomUUID()
        setItems(old => [...old, { id, name: "", text: "" }]); setEditing(id)
      }}><Plus />粘贴文字</button>
      <small>也可拖入多个文档 · PDF、Word、EPUB、TXT、Markdown、RTF、ODT、HTML、CSV、字幕等 · 每份 32 MB 以内</small>
    </div>
    {status && <p className="flow-message">{status}</p>}
    {busy && <p className="hint">正在本机处理…</p>}
    <div className="reference-entries">
      {items.map(entry => <div key={entry.id}>
        <div className="row">
          <input className="ref-name" aria-label="资料名称" disabled={busy} placeholder="资料名称" value={entry.name} onChange={e => setItems(items.map(it => it === entry ? { ...it, name: e.target.value } : it))} />
          <small>{entry.text.length.toLocaleString()} 字符</small>
          {!entry.error && <button className="text-btn" onClick={() => setEditing(editing === entry.id ? "" : entry.id)}>{editing === entry.id ? "收起" : "预览"}</button>}
          <Icon label="从待导入列表移除" disabled={busy} onClick={() => setItems(items.filter(v => v !== entry))}><X /></Icon>
        </div>
        {entry.error && <p className="error">{entry.error}</p>}
        {editing === entry.id && <textarea className="prompt-text" aria-label="参考文字" value={entry.text} maxLength={maxChars}
          onChange={e => setItems(items.map(it => it === entry ? { ...it, text: e.target.value } : it))} />}
      </div>)}
      {!!available.length && <h4>已导入</h4>}
      {available.map(path => <button key={path} disabled={busy} title={path} onClick={() => open(path)}><FileText />
        {path.split("/").length > 2 ? path.slice("参考资料/".length).replace(/\.md$/i, "") : title(path)}</button>)}
    </div>
    <Buttons close={close}>
      <button className="quiet" disabled={busy || !items.some(it => !it.error && it.name.trim() && it.text.trim())} onClick={() => void save()}>导入参考资料</button>
      <button className="primary" disabled={busy || items.some(it => it.error || !it.text.trim())}
        onClick={() => classify(items.map((item,i) => ({ name: item.name.trim() || "资料" + (i+1), text: item.text })))}>
        Agent 自动切片分类</button>
    </Buttons>
  </Modal>
}

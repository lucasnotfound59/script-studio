import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { ChevronDown, ChevronUp, Download, RefreshCw } from "lucide-react"
import {
  chapterFiles, editorIssue, manuscriptFilename, manuscriptLimit, manuscriptString, manuscriptText, parseChapter, plainLine,
  type Chapter, type ManuscriptFormat
} from "../shared/manuscript.ts"
import { docxMime, manuscriptDocx } from "../shared/manuscript-docx.ts"
import { title, type DocumentData, type Project } from "../shared/types.ts"
import { api, errorText } from "./api.ts"
import type { Desk } from "./desk.ts"
import { Icon, Modal } from "./ui.tsx"
import "./book-export.css"

type Props = { book: Project; desk?: Desk; background: Desk[]; close: () => void }
type Preview = { chapter: Chapter; text: string; excerpt: string } | { error: string }
const changed = "正文有改动，请重新读取后核对。"
const formats = { docx: "导出 DOCX", md: "导出 Markdown", txt: "导出纯文本" }

function editors({ book, desk, background }: Props, path: string) {
  const matches = (d: Desk) => d.book.id === book.id && d.path === path
  const parked = background.filter(matches)
  return desk && matches(desk) ? [desk, ...parked] : parked
}

async function read(project: string, path: string, latest: { current: Props }) {
  const disk = await api<DocumentData>("read", { project, path })
  if (disk.path !== path || typeof disk.text !== "string" || !disk.hash) throw new Error("未能核对文件，请重新读取。")
  return { text: manuscriptText(disk, editors(latest.current, path)), hash: disk.hash }
}

function download(name: string, format: ManuscriptFormat, chapters: Chapter[]) {
  const blob = format === "docx" ? new Blob([manuscriptDocx(name, chapters)], { type: docxMime }) :
    new Blob([manuscriptString(name, chapters, format)], { type: format === "md" ? "text/markdown;charset=utf-8" : "text/plain;charset=utf-8" })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = manuscriptFilename(name, format)
  document.body.appendChild(anchor)
  try { anchor.click() }
  finally {
    anchor.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }
}

export function BookExport(props: Props) {
  const { book, desk, background, close } = props
  const latest = useRef(props)
  useLayoutEffect(() => { latest.current = props })
  const files = useMemo(() => chapterFiles(book), [book])
  const automatic = useMemo(() => new Set(files.filter(f => f.selected).map(f => f.path)), [files])
  const [order, setOrder] = useState(() => files.map(f => f.path))
  const [checked, setChecked] = useState(automatic)
  const [name, setName] = useState(book.name)
  const [format, setFormat] = useState<ManuscriptFormat>("docx")
  const [focus, setFocus] = useState("")
  const [previews, setPreviews] = useState(new Map<string, Preview>())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [message, setMessage] = useState("")
  const [, update] = useState(0)
  useEffect(() => {
    const off = background.filter(d => d.book.id === book.id).map(d => d.subscribe(() => update(n => n + 1)))
    return () => off.forEach(fn => fn())
  }, [background, book.id])

  // Never read ambiguous files just to populate a preview. Limit in-flight
  // reads so opening a large book cannot queue thousands of requests.
  useEffect(() => {
    const missing = [...checked].filter(path => !previews.has(path))
    if (!missing.length) return
    let stopped = false
    async function load() {
      const next = new Map(previews)
      let total = [...next.values()].reduce((n, p) => n + ("text" in p ? p.text.length : 0), 0)
      for (let i = 0; i < missing.length && !stopped; i += 4) {
        await Promise.all(missing.slice(i, i + 4).map(async path => {
          try {
            const text = total > manuscriptLimit ? "" : (await read(book.id, path, latest)).text
            total += text.length
            if (total > manuscriptLimit) throw new Error("合稿超过四百万字符，请减少篇章后重新读取。")
            const chapter = parseChapter(path, text)
            const excerpt = chapter.body.slice(0, 400).split("\n").map(plainLine).join("\n")
            next.set(path, { chapter, text, excerpt: excerpt + (chapter.body.length > 400 ? "…" : "") })
          } catch (e) { next.set(path, { error: errorText(e) }) }
        }))
      }
      if (!stopped) setPreviews(next)
    }
    void load()
    return () => { stopped = true }
  }, [book.id, checked, previews])

  const selected = order.filter(path => checked.has(path))
  const positions = new Map(selected.map((path, i) => [path, i]))
  const previewPath = checked.has(focus) ? focus : selected[0]
  const preview = previews.get(previewPath)
  const pending = selected.some(path => !previews.has(path))
  const count = selected.reduce((n, path) => {
    const page = previews.get(path)
    return n + (page && "chapter" in page ? page.chapter.count : 0)
  }, 0)
  function problem(path: string) {
    const page = previews.get(path)
    const live = editors(props, path)
    return editorIssue(live) || (page && "error" in page ? page.error : live[0] && page && live[0].file.text !== page.text ? changed : "")
  }
  const blocked = selected.find(problem)
  function reset() { setError(""); setMessage("") }
  function choose(next: Set<string>) {
    reset()
    setChecked(next)
    setPreviews(new Map([...previews].filter(([path]) => next.has(path))))
  }
  function move(path: string, by: number) {
    const target = selected[positions.get(path)! + by]
    if (!target) return
    reset()
    setOrder(order.map(p => p === path ? target : p === target ? path : p))
    setFocus(path)
  }
  async function save() {
    reset()
    setBusy(true)
    try {
      const chapters: Chapter[] = []
      const versions: { path: string; hash: string }[] = []
      for (let i = 0; i < selected.length; i += 4) {
        const batch = await Promise.all(selected.slice(i, i + 4).map(async path => {
          try {
            const page = previews.get(path)
            const { text, hash } = await read(book.id, path, latest)
            if (!page || "error" in page || text !== page.text) throw new Error(changed)
            return { path, hash }
          } catch (e) { throw new Error(path + " · " + errorText(e)) }
        }))
        versions.push(...batch)
      }
      const current = await api<Project>("list", { project: book.id })
      if (current.id !== book.id || current.studio !== book.studio || JSON.stringify(chapterFiles(current)) !== JSON.stringify(files)) {
        throw new Error("篇章目录有变化，请关闭窗口，刷新文件列表后重新合稿。")
      }
      // Recheck the first files too: another app may have saved while later
      // chapters were being read. Never send any editor text to this endpoint.
      const check = await api<{ valid: boolean; changed?: string }>("manuscript-check", { project: book.id, files: versions })
      if (check.valid !== true) throw new Error((check.changed ? check.changed + " · " : "") + changed)
      for (const path of selected) {
        // A parked editor can also save, change and close during this check.
        // Keep its original object until the last comparison is done.
        const live = [...new Set([...editors(latest.current, path), ...editors(props, path)])]
        const issue = editorIssue(live)
        const page = previews.get(path)
        if (!page || "error" in page || issue || (live[0] && live[0].file.text !== page.text)) {
          throw new Error(path + " · " + (issue || changed))
        }
        chapters.push(page.chapter)
      }
      download(name, format, chapters)
      setMessage("已请求保存「" + manuscriptFilename(name, format) + "」。")
    } catch (e) { setError(errorText(e)) }
    finally { setBusy(false) }
  }

  return <Modal title="合稿导出" close={close} wide busy={busy}>
    <div className="book-export" aria-busy={busy}>
      <div className="export-fields">
        <label className="field">书名<input value={name} maxLength={120} disabled={busy}
          onChange={e => { reset(); setName(e.target.value) }} /></label>
        <label className="field">导出格式<select aria-label="导出格式" value={format} disabled={busy}
          onChange={e => { reset(); setFormat(e.target.value as ManuscriptFormat) }}>
          <option value="docx">Word 文档 (.docx)</option>
          <option value="md">Markdown (.md)</option>
          <option value="txt">纯文本 (.txt)</option>
        </select></label>
      </div>
      <p className="hint">只在本机合并正文，不改原稿。已打开的篇章采用编辑器里的文字，包含未保存的改动，不含待审建议。</p>
      {order.length ? <>
        <div className="export-actions">
          <strong>篇章顺序</strong>
          <button type="button" className="text-btn" disabled={busy}
            onClick={() => choose(new Set([...checked, ...automatic]))}>全选正文</button>
          <button type="button" className="text-btn" disabled={busy || !selected.length} onClick={() => choose(new Set())}>清空</button>
          <button type="button" className="text-btn push" disabled={busy || !selected.length}
            onClick={() => { reset(); setPreviews(new Map()) }}><RefreshCw />重新读取</button>
        </div>
        <div className="export-layout">
          <div className="export-order" aria-label="篇章顺序">
            {order.map(path => {
              const position = positions.get(path)
              const chosen = position !== undefined
              const live = editors(props, path)[0]
              const page = previews.get(path)
              const issue = chosen && problem(path)
              return <div key={path} className={"export-row" + (path === previewPath ? " current" : "")}>
                <input type="checkbox" aria-label={path} checked={chosen} disabled={busy} onChange={e => {
                  const next = new Set(checked)
                  if (e.target.checked) { next.add(path); setFocus(path) }
                  else next.delete(path)
                  choose(next)
                }} />
                <button className="export-title" type="button" aria-pressed={path === previewPath} title={path}
                  onClick={() => setFocus(path)} disabled={!chosen}>
                  <span>{chosen && <b>{position + 1}</b>}{title(path)}</span>
                  {issue ? <small className="error">{issue}</small> : <small>{!chosen ? (automatic.has(path) ? "未勾选" : "请单独确认") :
                    !page || "error" in page ? "读取中…" : (live ? (live === desk ? "当前编辑器" : "后台编辑器") +
                      (live.file.dirty ? " · 未保存" : "") : "磁盘") + " · " + page.chapter.count.toLocaleString() + " 字"}</small>}
                </button>
                <Icon label={"上移 " + path} disabled={busy || !chosen || position === 0} onClick={() => move(path, -1)}><ChevronUp /></Icon>
                <Icon label={"下移 " + path} disabled={busy || !chosen || position === selected.length - 1} onClick={() => move(path, 1)}><ChevronDown /></Icon>
              </div>
            })}
          </div>
          <section className="export-preview" aria-label="正文预览" key={previewPath}>
            <small>{previewPath ? "正文预览 · " + previewPath : "正文预览"}</small>
            {!previewPath ? <p className="hint">勾选要合稿的篇章，按列表顺序导出。</p> :
              problem(previewPath) ? <p className="error">{problem(previewPath)}</p> :
                preview && "chapter" in preview ? <>
                  <h3>{plainLine(preview.chapter.heading)}</h3><div>{preview.excerpt}</div>
                </> : <p className="hint">正在读取正文…</p>}
          </section>
        </div>
        <p className="hint">{files.some(f => !f.selected) && "未编号的篇章、疑似资料和副本需单独勾选。"}
          {format === "docx" ? "Word 文档按篇分页，保留常用文字样式。" : format === "md" ? "保留 Markdown 格式，篇章标题使用二级标题。" : "移除常用 Markdown 格式，保留段落换行。"}</p>
      </> : <p className="export-empty">{book.studio ? "尚未找到分集正文。请先在工作台写入正文。" : "尚未找到篇章。请将文稿放在「正文」目录，或使用「第一章」这样的文件名。"}</p>}
      {(error || blocked || !name.trim()) && <p className="error" role="alert">{error ||
        (blocked ? blocked + " · " + problem(blocked) : "请填写书名。")}</p>}
      {message && <p aria-live="polite" className="hint">{message}</p>}
    </div>
    <div className="buttons">
      <small className="export-count" aria-live="polite" role={busy ? "status" : undefined}>{busy ? "正在核对最新正文…" : pending ? "正在读取正文…" :
        "已选 " + selected.length + " 篇" + (blocked ? " · 请核对" : " · 正文 " + count.toLocaleString() + " 个汉字")}</small>
      <button type="button" className="quiet" onClick={close} disabled={busy}>关闭窗口</button>
      <button type="button" className="primary" disabled={busy || pending || !!blocked || !selected.length || !name.trim()}
        onClick={() => void save()}><Download />{formats[format]}</button>
    </div>
  </Modal>
}

import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react"
import { BookOpen, ChevronDown, ChevronUp, MessageSquare, Minus, Plus, RefreshCw, Search } from "lucide-react"
import { readerMatches, readerSource } from "../shared/reader.ts"
import { searchQueryLimit, type BookSearchHit } from "../shared/book-search.ts"
import { atAnchor } from "../shared/marks.ts"
import type { DocumentData, Project } from "../shared/types.ts"
import { api, errorText } from "./api.ts"
import type { Desk } from "./desk.ts"
import { Icon } from "./ui.tsx"
import "./side-reader.css"

type Props = {
  book: Project
  desk?: Desk
  background: Desk[]
  path: string
  hit?: BookSearchHit
  serial: number
  onPick: (path: string) => void
  close: () => void
}

type View = { text?: string; hash?: string; status: string; busy?: boolean; issue?: string; unsaved?: boolean }

function useReader(project: string, path: string, source?: Desk) {
  const [view, setView] = useState<View>({ status: "正在读取…" })
  const request = useRef(0)
  const refresh = useCallback(() => {
    if (source?.file.dirty || source?.file.saving) return
    const ticket = ++request.current
    setView(prev => ({ ...prev, busy: true, issue: undefined }))
    void api<DocumentData>("read", { project, path }).then(doc => {
      if (ticket !== request.current) return
      const changed = source && source.file.disk.hash !== doc.hash
      setView({ text: doc.text, hash: doc.hash, status: changed ? "磁盘版本 · 与编辑器不同" : source ? "与编辑器同步" : "磁盘副本" })
    }).catch(error => {
      if (ticket === request.current) setView(prev => ({
        text: prev.text, hash: prev.hash, status: prev.text === undefined ? "读取失败" : "上次读取的内容", issue: errorText(error)
      }))
    })
  }, [project, path, source])

  useLayoutEffect(() => {
    const invalidate = () => { request.current++ }
    if (!source) {
      refresh()
      return invalidate
    }
    // Ignore cursor and chat updates. A real edit also supersedes a pending disk read.
    let previous: View | undefined
    let hash = ""
    const update = () => {
      const file = source.file
      const unsaved = file.dirty || file.saving
      const status = unsaved ? "实时稿 · 未保存" : file.conflict ? "编辑器版本 · 磁盘有变动" : "与编辑器同步"
      if (previous?.text === file.text && previous.status === status && hash === file.disk.hash) return
      invalidate()
      hash = file.disk.hash
      previous = { text: file.text, hash, status, unsaved }
      setView(previous)
    }
    const unsubscribe = source.subscribe(update)
    update()
    return () => { invalidate(); unsubscribe() }
  }, [refresh, source])
  return { view, refresh }
}

// A single mark keeps the DOM small even for very common words in a long chapter.
const ReaderText = memo(function ReaderText({ text, from, length }: { text?: string; from?: number; length: number }) {
  if (text === "") return <small>这份文稿还是空的。</small>
  if (from === undefined || !text) return text
  return <>{text.slice(0, from)}<mark>{text.slice(from, from + length)}</mark>{text.slice(from + length)}</>
})

function ReaderPage({ project, path, source, size, resize, hit }: {
  project: string; path: string; source?: Desk; size: number; resize: (size: number) => void; hit?: BookSearchHit
}) {
  const { view, refresh } = useReader(project, path, source)
  const [query, setQuery] = useState(hit?.text ?? "")
  const [selected, setSelected] = useState<number>()
  const input = useRef<HTMLInputElement>(null)
  const area = useRef<HTMLDivElement>(null)
  const exact = hit?.text === query
  const matches = useMemo(() => readerMatches(view.text ?? "", query, exact), [view.text, query, exact])
  const stale = hit && selected === undefined && view.text !== undefined &&
    ((hit.hash && hit.hash !== view.hash) || !atAnchor(view.text, hit))
  const count = matches.length
  const index = stale ? -1 : Math.min(selected ?? (hit ? matches.indexOf(hit.from) : 0), count - 1)
  const from = matches[index]
  const reveal = useCallback(() => {
    const node = area.current
    const mark = node?.querySelector("mark")
    if (!node || !mark) return
    const box = mark.getBoundingClientRect()
    node.scrollTop += box.top - node.getBoundingClientRect().top + (box.height - node.clientHeight) / 2
  }, [])
  useLayoutEffect(reveal, [from, query, size, reveal])
  const move = (step: number) => {
    if (index < 0 && count) setSelected(step > 0 ? 0 : count - 1)
    else if (count === 1) reveal()
    else if (count) setSelected((index + step + count) % count)
  }
  return <div className="reader-page" onKeyDown={e => {
    if (e.nativeEvent.isComposing) return
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "f") {
      e.preventDefault()
      input.current?.select()
    }
  }}>
    <div className="reader-find row">
      <Search aria-hidden />
      <input type="search" ref={input} aria-label="查找对照内容" placeholder="查找对照内容" maxLength={searchQueryLimit}
        value={query} onChange={e => { setQuery(e.target.value); setSelected(0) }}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing || e.key !== "Enter") return
          e.preventDefault()
          move(e.shiftKey ? -1 : 1)
        }} />
      <output aria-label="匹配位置">{query && (stale ? "待核对" : count ? (index + 1) + "/" + count : "无匹配")}</output>
      <Icon label="上一个匹配" disabled={!count} onClick={() => move(-1)}><ChevronUp /></Icon>
      <Icon label="下一个匹配" disabled={!count} onClick={() => move(1)}><ChevronDown /></Icon>
    </div>
    {view.issue && <p role="alert" className="reader-error">{view.issue}</p>}
    {stale && <p role="alert" className="reader-error">原文位置已变化，请重新查找。</p>}
    <div ref={area} role="region" tabIndex={0} aria-label="对照原文" className="reader-text" style={{ fontSize: size }}>
      <ReaderText text={view.text} from={from} length={query.length} />
    </div>
    <div className="reader-footer row">
      <span className={view.unsaved ? "reader-unsaved" : ""} role="status">{view.busy ? "正在读取…" : view.status}</span>
      <Icon label="刷新对照文稿" onClick={refresh} disabled={view.busy || view.unsaved}
        title={view.unsaved ? "保存后可从磁盘刷新" : "从磁盘刷新对照文稿"}><RefreshCw /></Icon>
      <Icon label="缩小对照字号" disabled={size <= 12} onClick={() => resize(size - 1)}><Minus /></Icon>
      <span aria-label="对照字号">{size}</span>
      <Icon label="放大对照字号" disabled={size >= 26} onClick={() => resize(size + 1)}><Plus /></Icon>
    </div>
  </div>
}

export function SideReader({ book, desk, background, path, hit, serial, onPick, close }: Props) {
  const [size, setSize] = useState(16)
  const source = readerSource(book.id, path, desk, background)
  const options = useMemo(() => book.files.map(file =>
    <option key={file} value={file}>{file.replace(/\.(md|markdown)$/i, "")}</option>), [book.files])
  return <aside className="side-reader" aria-label="只读对照">
    <div className="reader-head bar">
      <BookOpen aria-hidden /><strong>只读对照</strong>
      <button type="button" className="push" onClick={close}><MessageSquare aria-hidden />返回对话</button>
    </div>
    <select aria-label="对照文稿" title={path} value={path} onChange={e => onPick(e.target.value)}>
      {!book.files.includes(path) && <option value={path} disabled>{path}</option>}
      {options}
    </select>
    <ReaderPage key={serial} project={book.id} path={path} hit={hit} source={source} size={size} resize={setSize} />
  </aside>
}

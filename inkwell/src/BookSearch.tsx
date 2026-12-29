import { useEffect, useRef, useState, type FormEvent } from "react"
import { ChevronLeft, ChevronRight, Columns2, Search } from "lucide-react"
import {
  bookSearchScopes, openBookSearch, searchPageSize, searchQueryLimit,
  type BookSearchGroup, type BookSearchHit, type BookSearchScope
} from "../shared/book-search.ts"
import type { Project } from "../shared/types.ts"
import { api, errorText } from "./api.ts"
import type { Desk } from "./desk.ts"
import { Modal } from "./ui.tsx"
import "./book-search.css"

type Props = {
  book: Project; desk?: Desk; background: Desk[]; close: () => void
  go: (hit: BookSearchHit, compare?: boolean) => Promise<void>
}
type Result = { search: ReturnType<typeof openBookSearch>; groups: BookSearchGroup[] }
const labels = { body: "仅正文", writing: "正文和创作资料", notes: "仅创作资料", references: "仅参考资料" }
const displayPath = (path: string) => path.replace(/\.(?:md|markdown)$/i, "")

export function BookSearch({ book, desk, background, close, go }: Props) {
  const [query, setQuery] = useState(() => {
    const text = desk?.selected ?? ""
    return text.length <= searchQueryLimit && !/[\r\n]/.test(text) ? text : ""
  })
  const [scope, setScope] = useState<BookSearchScope>("body")
  const [result, setResult] = useState<Result>()
  const [progress, setProgress] = useState("")
  const [opening, setOpening] = useState(false)
  const [error, setError] = useState("")
  const input = useRef<HTMLInputElement>(null)
  const sequence = useRef(0)
  const tooLong = query.length > searchQueryLimit
  useEffect(() => {
    input.current?.focus()
    input.current?.select()
    return () => { sequence.current++ }
  }, [])
  const reset = () => {
    sequence.current++
    setResult(undefined)
    setProgress("")
    setError("")
  }
  const run = async (event: FormEvent) => {
    event.preventDefault()
    if (opening || progress || !query.trim() || tooLong) return
    reset()
    const id = sequence.current
    const search = openBookSearch(book, scope, query, desk ? [desk, ...background] : background,
      (paths, offset, limit) => api("book-search", { project: book.id, query, scope, paths, offset, limit }))
    setProgress("正在查找…")
    try {
      const groups = await search.scan(done => {
        if (id !== sequence.current) return false
        setProgress("正在查找 " + done + " / " + search.size + " 份文稿…")
        return true
      })
      if (id === sequence.current && groups) setResult({ search, groups })
    } catch (e) {
      if (id === sequence.current) setError(errorText(e))
    } finally {
      if (id === sequence.current) setProgress("")
    }
  }
  const reveal = async (hit: BookSearchHit, compare = false) => {
    setOpening(true)
    setError("")
    try { await go(hit, compare) }
    catch (e) { setError(errorText(e)) }
    finally { setOpening(false) }
  }
  return <Modal wide title="全书查找" close={close} busy={opening}>
    <form className="book-search-form" onSubmit={run}>
      <input ref={input} aria-label="查找内容" placeholder="输入人名、称呼或一句原文" value={query}
        aria-invalid={tooLong} disabled={opening} onChange={e => { reset(); setQuery(e.target.value) }} />
      <select aria-label="查找范围" value={scope} disabled={opening}
        onChange={e => { reset(); setScope(e.target.value as BookSearchScope) }}>
        {bookSearchScopes.map(s => <option key={s} value={s}>{labels[s]}</option>)}
      </select>
      <button type="submit" className="primary" disabled={!query.trim() || tooLong || !!progress || opening}><Search />查找</button>
    </form>
    {tooLong ? <p className="error" role="alert">查找内容过长，请缩短到 {searchQueryLimit} 个字符以内。</p> :
      <p className="hint">逐字查找，区分大小写和空格。只在本机查找，包含未保存的修改。</p>}
    {progress && <div role="status" className="hint">{progress}</div>}
    {error && <p role="alert" className="error">{error}</p>}
    {result && <SearchResults result={result} opening={opening} reveal={reveal} />}
  </Modal>
}

function SearchResults({ result, opening, reveal }: {
  result: Result; opening: boolean; reveal: Props["go"]
}) {
  const [path, setPath] = useState("")
  const [page, setPage] = useState(0)
  const [items, setItems] = useState<BookSearchGroup[]>()
  const [error, setError] = useState("")
  const { search, groups } = result
  const matches = groups.filter(g => g.count)
  const skipped = groups.filter(g => g.error)
  const total = matches.reduce((n, group) => n + group.count, 0)
  const count = matches.find(g => g.path === path)?.count ?? total
  const pages = Math.ceil(count / searchPageSize)
  useEffect(() => {
    let active = true
    setItems(undefined)
    setError("")
    void search.preview(path ? groups.filter(g => g.path === path) : groups, page)
      .then(items => { if (active) setItems(items) })
      .catch(e => { if (active) setError(errorText(e)) })
    return () => { active = false }
  }, [search, groups, path, page])
  return <div className="book-search-results">
    {skipped.length > 0 && <details className="book-search-skipped">
      <summary>有 {skipped.length} 份文稿未能读取</summary>
      {skipped.map(g => <div key={g.path}>{g.path} · {g.error}</div>)}
    </details>}
    <div className="book-search-summary">
      <strong aria-live="polite">{total ? matches.length + " 份文稿，共 " + total + " 处" :
        !search.size ? "此范围内没有文稿。" : skipped.length === search.size ? "未能读取此范围内的文稿。" :
        skipped.length ? "已读文稿中没有找到这段文字。" : "没有找到这段文字。"}</strong>
      {matches.length > 1 && <select aria-label="命中文稿" value={path} disabled={opening}
        onChange={e => { setPath(e.target.value); setPage(0) }}>
        <option value="">全部命中文稿</option>
        {matches.map(g => <option key={g.path} value={g.path}>{displayPath(g.path)} · {g.count} 处</option>)}
      </select>}
    </div>
    {error ? <p role="alert" className="error">{error}</p> :
      !items && total > 0 ? <div className="hint" role="status">正在读取原文…</div> :
        !!items?.length && <div className="book-search-list" key={path + ":" + page}>
          {items.map(group => <section key={group.path}>
            <h3 title={group.path}>
              <span>{displayPath(group.path).replace(/^正文\//, "")}</span>
              {search.drafts.has(group.path) && <small>编辑器草稿</small>}
              <small>{group.count} 处</small>
            </h3>
            {group.hits.map(({ line, ...hit }) => <div className="book-search-result" key={hit.from}>
              <button type="button" className="book-search-hit" disabled={opening}
                onClick={() => void reveal({ ...hit, hash: group.hash })}>
                <small>第 {line} 行</small>
                <span>{hit.before.slice(hit.before.lastIndexOf("\n") + 1)}<mark>{hit.text}</mark>{hit.after.split("\n", 1)[0]}</span>
              </button>
              <button type="button" className="book-search-compare" disabled={opening} title="在右侧对照，留在当前章"
                aria-label={"在右侧对照 " + group.path + " 第 " + line + " 行"}
                onClick={() => void reveal({ ...hit, hash: group.hash }, true)}><Columns2 />对照</button>
            </div>)}
          </section>)}
        </div>}
    {pages > 1 && <div className="book-search-pages">
      <button type="button" className="text-btn" disabled={opening || page === 0} onClick={() => setPage(page - 1)}>
        <ChevronLeft />上一页</button>
      <span>第 {page + 1} / {pages} 页</span>
      <button type="button" className="text-btn" disabled={opening || page + 1 >= pages} onClick={() => setPage(page + 1)}>
        下一页<ChevronRight /></button>
    </div>}
  </div>
}

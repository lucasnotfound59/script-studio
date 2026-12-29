import { useEffect, useMemo, useRef, useState } from "react"
import { Bookmark, Check, ChevronRight, Edit3, Link2, Plus, Search, Trash2, Undo2 } from "lucide-react"
import { anchorFor, findMark, markKinds, noteLimit, type MarkAnchor, type MarkKind, type MarksPage, type WritingMark } from "../shared/marks.ts"
import type { BookSearchHit } from "../shared/book-search.ts"
import { title, type Project } from "../shared/types.ts"
import type { Desk } from "./desk.ts"
import { api, ApiError, errorText } from "./api.ts"
import { Icon, Modal } from "./ui.tsx"
import { showMarks } from "./markLayer.ts"
import "./marks.css"

type Surface = "marks" | "addMark"
type Props = {
  book: Project; desk?: Desk; surface?: Surface; close: () => void
  go: (hit: BookSearchHit) => Promise<void>
}

function selected(desk?: Desk) {
  if (!desk) throw new Error("请先打开一份文稿。")
  if (desk.file.conflict) throw new Error("请先处理磁盘版本冲突。")
  return anchorFor(desk.path, desk.file.text, desk.view.state.selection.main)
}

// Keep loading/version state above the dialog so the editor can show saved
// marks, including after reopening a project. No file is created just by looking.
export function MarksPanel({ book, desk, surface, close, go }: Props) {
  const [page, setPage] = useState<MarksPage>()
  const [issue, setIssue] = useState("")
  const [refresh, setRefresh] = useState(0)
  const epoch = useMemo(() => Symbol(surface), [surface, refresh])
  const [loaded, setLoaded] = useState<symbol>()
  useEffect(() => {
    let alive = true
    setIssue("")
    void api<MarksPage>("marks", { project: book.id, op: "list" }).then(result => {
      if (alive) { setPage(result); setLoaded(epoch) }
    }).catch(e => { if (alive) setIssue(errorText(e)) })
    return () => { alive = false }
  }, [book.id, epoch])
  const hash = desk?.file.disk.hash
  useEffect(() => {
    if (desk && page) showMarks(desk.view, page.items.filter(item => item.path === desk.path))
  }, [desk, hash, page])
  if (!surface) return null
  if (issue || !page || loaded !== epoch) return <Modal title="书签与批注" close={close}>
    {issue ? <><p className="error" role="alert">{issue}</p>
      <button className="quiet" onClick={() => setRefresh(x => x + 1)}>重新读取</button></> : <p role="status">正在读取书签…</p>}
  </Modal>

  return <MarksDialog key={surface} book={book} desk={desk} surface={surface} close={close} go={go}
    page={page} save={setPage} />
}

type Draft = {
  item?: WritingMark; kind: MarkKind; note: string; anchor: MarkAnchor; rebind: boolean; version: string
  conflict?: { latest?: WritingMark }
}
function newMark(desk: Desk | undefined, version: string, item?: WritingMark): Draft {
  const anchor = item ?? selected(desk)
  return { item, anchor, version, note: item?.note ?? "", kind: item?.kind ?? "书签", rebind: false }
}

function MarksDialog({ book, desk, surface, close, go, page, save }: Props & {
  page: MarksPage; save: (page: MarksPage) => void
}) {
  const [draft, setDraft] = useState<Draft>()
  const [query, setQuery] = useState("")
  const [kind, setKind] = useState<MarkKind | "全部" | "已完成">("全部")
  const [onlyHere, setOnlyHere] = useState(false)
  const [message, setMessage] = useState("")
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState<"remove" | "discard">()
  const lock = useRef(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const begin = (item?: WritingMark) => {
    setConfirm(undefined)
    setMessage("")
    try { setDraft(newMark(desk, page.version, item)) }
    catch (err) { setMessage(errorText(err)) }
  }
  useEffect(() => { if (surface === "addMark") begin() }, [])
  useEffect(() => { if (draft) input.current?.focus() }, [draft?.item?.id, !!draft])
  const dirty = !!draft && (draft.note !== (draft.item?.note ?? "") || draft.rebind ||
    draft.kind !== (draft.item?.kind ?? "书签"))
  useEffect(() => {
    if (!dirty && !busy) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true }
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [busy, dirty])
  const leave = () => {
    if (lock.current) return
    if (dirty && confirm !== "discard") {
      setConfirm("discard")
      return
    }
    if (!draft || surface === "addMark") close()
    else { setDraft(undefined); setConfirm(undefined); setMessage("") }
  }
  const change = async (body: Record<string, unknown> | (() => Promise<void>)) => {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setMessage("")
    try {
      if (typeof body === "function") { await body(); return }
      const next = await api<MarksPage>("marks", { project: book.id, version: draft?.version ?? page.version, ...body })
      save(next)
      setConfirm(undefined)
      setDraft(undefined)
      if (surface === "addMark") {
        close()
        desk?.alert("已保存到书签与批注。")
      }
    } catch (err) {
      if (typeof body !== "function" && err instanceof ApiError && err.status === 409) {
        // Keep the author's input. Never retry a write or deletion automatically.
        try {
          const fresh = await api<MarksPage>("marks", { project: book.id, op: "list" })
          save(fresh)
          setConfirm(undefined)
          if (draft) {
            const latest = fresh.items.find(mark => mark.id === draft.item?.id)
            const conflict = draft.item && (draft.conflict || JSON.stringify(latest) !== JSON.stringify(draft.item))
            setDraft({ ...draft, version: fresh.version, conflict: conflict ? { latest } : undefined })
            if (conflict) return
          }
          setMessage("其他窗口改动了书签，列表已刷新。请核对后再试。")
        } catch (readError) { setMessage(errorText(readError)) }
      } else setMessage(errorText(err))
    }
    finally { lock.current = false; setBusy(false) }
  }
  const submit = () => {
    if (!draft) return
    const { item, kind, note, anchor, rebind } = draft
    if ((!item || rebind) && (!desk || desk.path !== anchor.path || desk.file.conflict ||
        desk.file.text.slice(anchor.from, anchor.to) !== anchor.text)) {
      setMessage("原文已变化，请重新选中要标记的内容。")
      return
    }
    const update = item && !draft.conflict
    const { path, from, to, text, before, after, repeated } = anchor
    void change({ op: update ? "update" : "add", id: update ? item.id : undefined,
      anchor: !update || rebind ? { path, from, to, text, before, after, repeated } : undefined,
      content: { kind, note: note.trim(), done: update ? item.done : false } })
  }
  const keyword = query.trim().toLocaleLowerCase()
  const liveText = desk?.file.text
  const detachedIds = useMemo(() => new Set(page.items.filter(item => liveText !== undefined && desk?.path === item.path &&
    !findMark(liveText, item)).map(item => item.id)), [liveText, desk?.path, page.items])
  const visible = page.items.filter(item =>
    (kind === "已完成" ? item.done : !item.done && (kind === "全部" || kind === item.kind)) &&
    (!onlyHere || item.path === desk?.path) &&
    (!keyword || [item.note, item.text, item.path].some(s => s.toLocaleLowerCase().includes(keyword))))
  const original = draft?.item
  const name = draft ? (original ? "编辑书签" : "添加书签或批注") : "书签与批注"
  const label = draft?.conflict ? "另存为新书签" : original ? "保存修改" : "保存书签"
  return <Modal title={name} close={leave} busy={busy}>
    <div className="marks-panel" aria-busy={busy} data-unsaved={dirty}>
      {message && <p role="alert" className="error">{message}</p>}
      {draft ? <form onSubmit={e => { e.preventDefault(); if (!confirm) submit() }}>
        {draft.conflict && <div className="marks-source" role="alert">
          {draft.conflict.latest ? <>
            <small>其他窗口改了这条书签，另存可以保留两个版本。</small>
            <blockquote>{draft.conflict.latest.kind} · {draft.conflict.latest.note || draft.conflict.latest.text}</blockquote>
          </> : <small>其他窗口已删除这条书签。你可以把这次的修改另存一份。</small>}
        </div>}
        <div className="marks-source">
          <small>{draft.rebind ? "将重新关联到 " : ""}{title(draft.anchor.path)}</small>
          <blockquote>{draft.anchor.text}</blockquote>
        </div>
        {original && desk && !!desk.selected && <button type="button" className="text-btn" disabled={busy} onClick={() => {
          try {
            setDraft({ ...draft, anchor: draft.rebind ? original : selected(desk), rebind: !draft.rebind })
            setMessage("")
          } catch (err) { setMessage(errorText(err)) }
        }}><Link2 />{draft.rebind ? "取消重新关联" : "重新关联到当前选区"}</button>}
        <div className="marks-filter" role="group" aria-label="标记类型">
          {markKinds.map(item => <button type="button" disabled={busy} key={item} aria-pressed={draft.kind === item}
            onClick={() => setDraft({ ...draft, kind: item })}>{item}</button>)}
        </div>
        <label className="field">批注（可选）
          <textarea rows={4} ref={input} aria-label="批注内容" maxLength={noteLimit} value={draft.note}
            placeholder="写给自己的一句话…" disabled={busy} onChange={e => setDraft({ ...draft, note: e.target.value })}
            onKeyDown={e => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !e.nativeEvent.isComposing && !confirm) submit()
            }}/>
        </label>
        <small>只保存在作品文件夹，不会自动交给 AI，也不会写进导出的正文。</small>
        {confirm ? <div className="buttons" role="alert">
          <span>{confirm === "remove" ? "只删除这条书签，正文保留。" : "放弃还没保存的批注？"}</span>
          <button className="quiet" type="button" onClick={() => setConfirm(undefined)}>返回编辑</button>
          <button className="quiet mark-danger" type="button" disabled={busy}
            onClick={() => confirm === "remove" ? void change({ op: "remove", id: original?.id }) : leave()}>
            {confirm === "remove" ? "确认删除" : "放弃修改"}</button>
        </div> : <div className="buttons">
          {original && !draft.conflict && <button className="text-btn mark-danger" type="button" disabled={busy} onClick={() => setConfirm("remove")}><Trash2 />删除书签</button>}
          <button type="button" className="quiet push" disabled={busy} onClick={leave}>取消</button>
          <button className="primary" disabled={busy}>{label}</button>
        </div>}
      </form> : <>
        <div className="row marks-search">
          <div className="search"><Search /><input type="search" aria-label="查找书签" value={query}
            placeholder="搜索原句、批注或文件名" onChange={e => setQuery(e.target.value)} /></div>
          <button type="button" className="primary" disabled={!desk || busy} onClick={() => begin()}><Plus/>添加书签</button>
        </div>
        <div className="marks-filter" role="group" aria-label="筛选书签">
          {(["全部", ...markKinds, "已完成"] as const).map(k =>
            <button type="button" key={k} aria-pressed={kind === k} onClick={() => setKind(k)}>{k}</button>)}
          {desk && <label className="check push"><input type="checkbox" checked={onlyHere}
            onChange={e => setOnlyHere(e.target.checked)} />仅当前文稿</label>}
        </div>
        <div className="marks-list">
          {visible.map(item => {
            const missing = !book.files.includes(item.path)
            const detached = detachedIds.has(item.id)
            return <div key={item.id} className="marks-row">
              <button type="button" className="marks-jump" title={item.path} disabled={busy || missing}
                onClick={() => void change(() => go(item))}>
                <span className="marks-header"><b data-kind={item.kind}>{item.kind}</b>
                  <small>{title(item.path)}</small>{(missing || detached) && <em>原文需核对</em>}</span>
                <span className="marks-quote">{item.text}</span>
                {item.note && <span className="marks-note">{item.note}</span>}
              </button>
              <Icon label={item.done ? "重新打开书签" : "标为完成"} disabled={busy}
                onClick={() => void change({ op: "update", id: item.id, content: { kind: item.kind, note: item.note, done: !item.done } })}>
                {item.done ? <Undo2/> : <Check/>}
              </Icon>
              <Icon label="编辑书签" disabled={busy} onClick={() => begin(item)}><Edit3/></Icon>
              <ChevronRight aria-hidden />
            </div>
          })}
          {!visible.length && <div className="marks-empty">
            <Bookmark/><p>{page.items.length ? "这里还没有符合条件的书签。" : "把想回看的地方留在这里。"}</p>
            <small>选中正文或把光标放在段落里，再点「添加书签」。</small>
          </div>}
        </div>
      </>}
    </div>
  </Modal>
}

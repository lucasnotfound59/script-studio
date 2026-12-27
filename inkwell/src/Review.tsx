import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { diffChars, diffLines } from "diff"
import { ArrowRight, Check, FileDiff, MessagesSquare, X } from "lucide-react"
import type { Attribution, Revision, RevisionText } from "../shared/workbench.ts"
import { title } from "../shared/types.ts"
import type { Desk } from "./desk.ts"
import { api, errorText } from "./api.ts"
import { Modal } from "./ui.tsx"
import { VariantPicker } from "./WritingChoices.tsx"

interface Row {
  left?: number
  right?: number
  id?: number
  kind: "removed" | "added" | "same" | "fold"
  content: ReactNode
}

function lines(value: string) {
  return value.split("\n").slice(0, value.endsWith("\n") ? -1 : undefined)
}
function colored(before: string, after: string, plus: boolean) {
  const changes = diffChars(before, after, { timeout: 20, maxEditLength: 1000 })
  if (!changes) return plus ? after : before
  return changes.map((part, i) => {
    if (part.added || part.removed) {
      return Boolean(part.added) === plus ? <mark key={i}>{part.value}</mark> : null
    }
    return part.value
  })
}
function delta(before: string, after: string, full: boolean, expanded: Set<number>) {
  const result: Row[] = []
  let left = 1, right = 1, added = 0, removed = 0
  const changes = diffLines(before, after, { timeout: 180, maxEditLength: 3000 }) ?? [
    { value: before, removed: true, added: false }, { value: after, added: true, removed: false }
  ]
  changes.forEach((part, partIndex) => {
    const rows = lines(part.value)
    const neighbour = changes[partIndex + (part.removed ? 1 : -1)]
    const adjacent = ((part.removed && neighbour?.added) || (part.added && neighbour?.removed)) ? lines(neighbour.value) : []
    rows.forEach((line, index) => {
      const other = adjacent[index]
      if (part.removed) {
        result.push({ left: left++, kind: "removed", content: other && rows.length < 120 ? colored(line, other, false) : line })
        removed++
      } else if (part.added) {
        result.push({ right: right++, kind: "added", content: other && rows.length < 120 ? colored(other, line, true) : line })
        added++
      } else {
        const start = partIndex === 0 ? 0 : 2
        const end = rows.length - (partIndex === changes.length - 1 ? 0 : 2)
        if (!full && !expanded.has(partIndex) && end - start > 2 && index >= start && index < end) {
          if (index === start) result.push({ kind: "fold", id: partIndex, content: "展开省略的 " + (end - start) + " 行相同内容" })
          left++; right++
        } else result.push({ left: left++, right: right++, kind: "same", content: line })
      }
    })
  })
  return { result, added, removed }
}

export function Diff({ before, after }: { before: string; after: string }) {
  const [full, setFull] = useState(false)
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set())
  useEffect(() => { setExpanded(new Set()) }, [before, after])
  const { result, added, removed } = useMemo(() => delta(before, after, full, expanded), [before, after, full, expanded])
  if (before === after) return <p className="hint">两个版本内容相同。</p>
  return <div className="comparison">
    <div className="diff-head"><span>原行　新行</span><strong>+{added}</strong><b>−{removed}</b>
      <button type="button" className="text-btn push" onClick={() => {
        if (full) { setFull(false); setExpanded(new Set()) }
        else setFull(true)
      }}>{full ? "仅看变化" : "显示全文"}</button></div>
    <div className="diff-body">{result.map((r, i) => r.kind === "fold" ?
      <button type="button" className="fold" key={"fold-" + r.id} onClick={() => setExpanded(prev => {
        const next = new Set(prev)
        if (r.id !== undefined) next.add(r.id)
        return next
      })}>{r.content}</button> :
      <div className={"delta " + r.kind} key={i}>
        <small>{r.left ?? ""}</small><small>{r.right ?? ""}</small>
        <b>{r.kind === "added" ? "+" : r.kind === "removed" ? "−" : " "}</b>
        <span>{r.content || " "}</span>
      </div>)}</div>
    {before.endsWith("\n") !== after.endsWith("\n") && <small>{after.endsWith("\n") ? "添加" : "移除"}了文末换行</small>}
  </div>
}

const who = (r: Attribution) => r.kind === "agent" ? "AI · " + r.label : r.label
const when = (time: number) => new Date(time).toLocaleString("zh-CN", { hour12: false, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" })
export function ReviewDialog({ desk, close }: { desk: Desk; close: () => void }) {
  const [tab, setTab] = useState(desk.pending.length ? "pending" : "history")
  const [records, setRecords] = useState<Revision[]>([])
  const [filter, setFilter] = useState("all")
  const [choice, setChoice] = useState("")
  const [left, setLeft] = useState("")
  const [right, setRight] = useState("")
  const [record, setRecord] = useState<RevisionText>()
  const [pair, setPair] = useState<string[]>()
  const [notice, setNotice] = useState("")
  const [loading, setLoading] = useState(false)
  const [loadingRecord, setLoadingRecord] = useState(false)
  const [loadingPair, setLoadingPair] = useState(false)
  const [more, setMore] = useState(false)
  const [restore, setRestore] = useState(false)
  const loadedForRef = useRef<Desk | undefined>(undefined)
  const query = (id: string) => api<RevisionText>("revision", { ...desk.file.ref, id })
  const visible = records.filter(r => filter === "all" || r.kind === filter)
  const load = async (before?: string) => {
    setLoading(true)
    if (!before) setNotice("")
    try {
      if (!desk.file.conflict && !await desk.file.flush()) setNotice("有未保存的内容，下方只列出已记录的修改。")
      const batch = await api<Revision[]>("revisions", { ...desk.file.ref, before })
      setRecords(existing => before ? [...existing, ...batch] : batch)
      if (!before) {
        setChoice(prev => prev && batch.some(r => r.id === prev) ? prev : batch[0]?.id ?? "")
        setLeft(prev => prev && batch.some(r => r.id === prev) ? prev : batch.at(-1)?.id ?? "")
      }
      setMore(batch.length === 200)
    } catch (e) {
      if (!before) loadedForRef.current = undefined
      setNotice(errorText(e))
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    if (tab === "pending" || loadedForRef.current === desk) return
    loadedForRef.current = desk
    void load()
  }, [desk, tab])
  const selected = visible.find(r => r.id === choice) ?? visible[0]
  useEffect(() => {
    let current = true
    setRecord(undefined); setRestore(false)
    if (selected && tab === "history") {
      setLoadingRecord(true)
      void query(selected.id).then(value => {
        if (current) setRecord(value)
      }).catch(e => {
        if (current) setNotice(errorText(e))
      }).finally(() => {
        if (current) setLoadingRecord(false)
      })
    } else setLoadingRecord(false)
    return () => { current = false }
  }, [selected?.id, tab])
  useEffect(() => {
    let current = true
    setPair(undefined)
    if (tab === "compare" && left) {
      setLoadingPair(true)
      void Promise.all([query(left), right ? query(right) : undefined])
        .then(([a, b]) => { if (current) setPair([a.before, b?.after ?? desk.file.text]) })
        .catch(e => { if (current) setNotice(errorText(e)) })
        .finally(() => { if (current) setLoadingPair(false) })
    } else setLoadingPair(false)
    return () => { current = false }
  }, [left, right, tab])
  const options = records.map(r => <option key={r.id} value={r.id}>{when(r.time)} · {who(r)} · {r.action}</option>)
  const conflict = desk.file.conflict
  const restoreReason = conflict ? "磁盘版本有冲突，请先对比并处理冲突" :
    desk.readOnly ? "当前文稿为只读，无法恢复" :
    desk.running ? "请先等待当前协作结束" :
    record?.kind === "workflow" ? "工作台自动记录不支持直接恢复" :
    !record ? "请先选择一条修改记录" : ""
  return <Modal title={"审阅 · " + title(desk.path)} close={close} wide>
    <div className="segment full" role="tablist" aria-label="审阅视图">
      <button type="button" role="tab" aria-selected={tab === "pending"} className={tab === "pending" ? "selected" : ""} onClick={() => setTab("pending")}>待处理 {desk.pending.length}</button>
      <button type="button" role="tab" aria-selected={tab === "history"} className={tab === "history" ? "selected" : ""} onClick={() => setTab("history")}>修改记录</button>
      <button type="button" role="tab" aria-selected={tab === "compare"} className={tab === "compare" ? "selected" : ""} onClick={() => setTab("compare")}>版本对比</button>
    </div>
    {conflict && tab === "pending" && <p className="error" role="alert">磁盘版本已变化，暂停接受或拒绝建议，请先对比并处理冲突。</p>}
    {notice && <p className="error" role="alert">{notice}</p>}
    {tab === "pending" ? <div className="all-reviews">
      {!desk.pending.length && <p className="hint">这份文稿暂时没有待处理的建议。</p>}
      {desk.pending.map(r => {
        const origin = desk.owner(r.id)
        return <section key={r.id}>
          <div className="row">
            <button type="button" className="text-btn" onClick={() => { if (origin) desk.switchChat(origin.id); desk.reveal(r.id); close() }}>
              <MessagesSquare />{origin?.name} · 第 {r.line} 行</button>
            {r.state === "conflict" ? <small>这一段也被改过，保留当前稿</small> :
              <button type="button" className="primary push" disabled={desk.readOnly || desk.applying || conflict} onClick={() => {
                setNotice("")
                void desk.accept(r.id).catch(e => setNotice(errorText(e)))
              }}><Check />接受</button>}
            <button type="button" className="quiet" disabled={conflict} onClick={() => {
              setNotice("")
              try {
                if (r.state === "conflict") desk.dismiss(r.id)
                else desk.reject(r.id)
              } catch (e) { setNotice(errorText(e)) }
            }}><X />{r.state === "conflict" ? "保留我的版本" : "拒绝"}</button>
          </div>
          {r.state === "conflict" && <div className="excerpt">当前稿　{desk.file.text.slice(r.paragraphFrom, r.paragraphTo)}</div>}
          <VariantPicker desk={desk} review={r} />
          <Diff before={r.original} after={r.replacement} />
        </section>
      })}
    </div> : tab === "history" ? <>
      <div className="chips filters">{Object.entries({ all: "全部", author: "我", agent: "AI", workflow: "工作台", external: "外部" }).map(([id, label]) =>
        <button type="button" key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}</button>)}</div>
      <div className="history-layout timeline">
        <div className="snapshots">
          {visible.map(r => <button type="button" key={r.id} className={r.id === selected?.id ? "current" : ""} aria-current={r.id === selected?.id ? "true" : undefined} onClick={() => setChoice(r.id)}>
            <FileDiff />{who(r)}<small>{r.action}</small><small>{when(r.time)}</small>
          </button>)}
          {more && <button type="button" onClick={() => void load(records.at(-1)?.id)}>更早的记录</button>}
        </div>
        <div className="diff-scroll">{loading || loadingRecord ? <p className="hint">正在读取…</p> : record ? <Diff before={record.before} after={record.after} /> :
          <p className="hint">尚无此来源的记录。历史稿不会被推测性地归到某人名下。</p>}</div>
      </div>
      <div className="buttons">
        {restoreReason && <small>{restoreReason}</small>}
        {restore && <><small>先保存当前版本，再把正文恢复至修改前。</small>
          <button type="button" className="quiet" onClick={() => setRestore(false)}>取消</button></>}
        <button type="button" className={restore ? "primary" : "quiet"} disabled={!!restoreReason} title={restoreReason || undefined}
          onClick={() => {
            if (!restore) setRestore(true)
            else void desk.restore(record!.before, { sourceType: "revision", sourceId: record?.id }).then(close).catch(e => setNotice(errorText(e)))
          }}>{restore ? "确认恢复" : "恢复至此次修改前"}</button>
      </div>
    </> : <>
      <div className="compare-select">
        <label className="field">起点 · 这次修改前<select disabled={!records.length} value={left} onChange={e => setLeft(e.target.value)}>{options}</select></label>
        <ArrowRight />
        <label className="field">终点 · 这次修改后<select disabled={!records.length} value={right} onChange={e => setRight(e.target.value)}><option value="">当前正文</option>{options}</select></label>
      </div>
      <div className="diff-scroll">{loading || loadingPair ? <p className="hint">正在读取…</p> :
        !records.length ? <p className="hint">暂无可对比的修改记录。</p> :
        pair ? <Diff before={pair[0]} after={pair[1]} /> : <p className="hint">请选择修改记录。</p>}</div>
    </>}
  </Modal>
}

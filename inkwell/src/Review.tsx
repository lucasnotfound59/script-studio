import { useEffect, useMemo, useState, type ReactNode } from "react"
import { diffChars, diffLines } from "diff"
import { ArrowRight, Check, FileDiff, MessagesSquare, X } from "lucide-react"
import type { Attribution, Revision, RevisionText } from "../shared/workbench.ts"
import { title } from "../shared/types.ts"
import type { Desk } from "./desk.ts"
import { api, errorText } from "./api.ts"
import { Modal } from "./ui.tsx"

interface Row {
  left?: number
  right?: number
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
function delta(before: string, after: string, full: boolean) {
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
        if (!full && end - start > 2 && index >= start && index < end) {
          if (index === start) result.push({ kind: "fold", content: "省略 " + (end - start) + " 行相同内容" })
          left++; right++
        } else result.push({ left: left++, right: right++, kind: "same", content: line })
      }
    })
  })
  return { result, added, removed }
}

export function Diff({ before, after }: { before: string; after: string }) {
  const [full, setFull] = useState(false)
  const { result, added, removed } = useMemo(() => delta(before, after, full), [before, after, full])
  if (before === after) return <p className="hint">两个版本内容相同。</p>
  return <div className="comparison">
    <div className="diff-head"><span>原行　新行</span><strong>+{added}</strong><b>−{removed}</b>
      <button className="text-btn push" onClick={() => setFull(!full)}>{full ? "仅看变化" : "显示全文"}</button></div>
    <div className="diff-body">{result.map((r, i) => r.kind === "fold" ?
      <button className="fold" key={i} onClick={() => setFull(true)}>{r.content}</button> :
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
  const [loading, setLoading] = useState(true)
  const [more, setMore] = useState(false)
  const [restore, setRestore] = useState(false)
  const query = (id: string) => api<RevisionText>("revision", { ...desk.file.ref, id })
  const visible = records.filter(r => filter === "all" || r.kind === filter)
  const load = async (before?: string) => {
    setLoading(true)
    if (!desk.file.conflict && !await desk.file.flush()) setNotice("有未保存的内容，下方只列出已记录的修改。")
    const batch = await api<Revision[]>("revisions", { ...desk.file.ref, before })
    setRecords(existing => before ? [...existing, ...batch] : batch)
    if (!before) { setChoice(batch[0]?.id ?? ""); setLeft(batch.at(-1)?.id ?? "") }
    setMore(batch.length === 200)
    setLoading(false)
  }
  useEffect(() => { if (tab !== "pending") void load().catch(e => { setNotice(errorText(e)); setLoading(false) }) }, [desk, tab])
  const selected = visible.find(r => r.id === choice) ?? visible[0]
  useEffect(() => {
    let current = true
    setRecord(undefined); setRestore(false)
    if (selected && tab === "history") void query(selected.id).then(value => {
      if (current) setRecord(value)
    }).catch(e => setNotice(errorText(e)))
    return () => { current = false }
  }, [selected?.id, tab])
  useEffect(() => {
    let current = true
    setPair(undefined)
    if (tab === "compare" && left) void Promise.all([query(left), right ? query(right) : undefined])
      .then(([a, b]) => { if (current) setPair([a.before, b?.after ?? desk.file.text]) }).catch(e => setNotice(errorText(e)))
    return () => { current = false }
  }, [left, right, tab])
  const options = records.map(r => <option key={r.id} value={r.id}>{when(r.time)} · {who(r)} · {r.action}</option>)
  return <Modal title={"审阅 · " + title(desk.path)} close={close} wide>
    <div className="segment full">
      <button className={tab === "pending" ? "selected" : ""} onClick={() => setTab("pending")}>待处理 {desk.pending.length}</button>
      <button className={tab === "history" ? "selected" : ""} onClick={() => setTab("history")}>修改记录</button>
      <button className={tab === "compare" ? "selected" : ""} onClick={() => setTab("compare")}>版本对比</button>
    </div>
    {notice && <p className="error">{notice}</p>}
    {tab === "pending" ? <div className="all-reviews">
      {!desk.pending.length && <p className="hint">这份文稿暂时没有待处理的建议。</p>}
      {desk.pending.map(r => {
        const origin = desk.owner(r.id)
        return <section key={r.id}>
          <div className="row">
            <button className="text-btn" onClick={() => { if (origin) desk.switchChat(origin.id); desk.reveal(r.id); close() }}>
              <MessagesSquare />{origin?.name} · 第 {r.line} 行</button>
            {r.state === "conflict" ? <small>这一段也被改过，保留当前稿</small> :
              <button className="primary push" disabled={desk.readOnly || desk.applying} onClick={() => void desk.accept(r.id)}><Check />接受</button>}
            <button className="quiet" onClick={() => desk.reject(r.id)}><X />拒绝</button>
          </div>
          {r.state === "conflict" && <div className="excerpt">当前稿　{desk.file.text.slice(r.paragraphFrom, r.paragraphTo)}</div>}
          <Diff before={r.original} after={r.replacement} />
        </section>
      })}
    </div> : tab === "history" ? <>
      <div className="chips filters">{Object.entries({ all: "全部", author: "我", agent: "AI", workflow: "工作台", external: "外部" }).map(([id, label]) =>
        <button key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}</button>)}</div>
      <div className="history-layout timeline">
        <div className="snapshots">
          {visible.map(r => <button key={r.id} className={r.id === selected?.id ? "current" : ""} onClick={() => setChoice(r.id)}>
            <FileDiff />{who(r)}<small>{r.action}</small><small>{when(r.time)}</small>
          </button>)}
          {more && <button onClick={() => void load(records.at(-1)?.id).catch(e => setNotice(errorText(e)))}>更早的记录</button>}
        </div>
        <div className="diff-scroll">{record ? <Diff before={record.before} after={record.after} /> :
          <p className="hint">{loading ? "正在读取…" : "尚无此来源的记录。历史稿不会被推测性地归到某人名下。"}</p>}</div>
      </div>
      <div className="buttons">{restore && <small>先保存当前版本，再把正文恢复至修改前。</small>}
        <button className={restore ? "primary" : "quiet"} disabled={!record || desk.readOnly || !!desk.running || desk.file.conflict || record?.kind === "workflow"}
          onClick={() => {
            if (!restore) setRestore(true)
            else void desk.restore(record!.before).then(close).catch(e => setNotice(errorText(e)))
          }}>{restore ? "确认恢复" : "恢复至此次修改前"}</button>
      </div>
    </> : <>
      <div className="compare-select">
        <label className="field">起点 · 这次修改前<select value={left} onChange={e => setLeft(e.target.value)}>{options}</select></label>
        <ArrowRight />
        <label className="field">终点 · 这次修改后<select value={right} onChange={e => setRight(e.target.value)}><option value="">当前正文</option>{options}</select></label>
      </div>
      <div className="diff-scroll">{pair ? <Diff before={pair[0]} after={pair[1]} /> : <p className="hint">请选择修改记录。</p>}</div>
    </>}
  </Modal>
}

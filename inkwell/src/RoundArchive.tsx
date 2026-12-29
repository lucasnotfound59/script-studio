import { useEffect, useState } from "react"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { handoffNote, roundNumber, roundStatus, type RoundRecord, type RoundSummary } from "../shared/rounds.ts"
import { sceneLimit } from "../shared/scene.ts"
import { title } from "../shared/types.ts"
import { ConfirmedList } from "./RoundPanel.tsx"
import { Modal } from "./ui.tsx"
import { errorText } from "./api.ts"
import type { Cowrite } from "./cowrite.ts"

type Props = { studio: Cowrite; initial: string; close: () => void; copy: (text: string) => void }

function StoredRound({ record }: { record: RoundRecord }) {
  const { state, feedback } = record
  const p = state.pending
  return <div className="archive-copy">
    <h3>{roundStatus(state)} · 第 {state.rev} 轮</h3>
    <p>{state.brief}</p>
    {state.next && <p><strong>接续提示　</strong>{state.next}</p>}
    {feedback && <p><strong>作者当时的反馈　</strong>{feedback}</p>}
    {!!state.confirmed.length && <details open><summary>已定内容 · {state.confirmed.length} 项</summary>
      <ConfirmedList items={state.confirmed}/></details>}
    {p && <>
      <h3>{p.focus}</h3>
      {p.original && <details><summary>对照原文</summary><p className="trial-prose">{p.original}</p></details>}
      {p.draft && <p className="trial-prose">{p.draft}</p>}
      {p.points?.length ? <details><summary>当时的局部建议</summary>{p.points.map((point, i) => <p key={i}>{point}</p>)}</details> : null}
      {p.source_round && <p className="hint">这份试读稿接自第 {p.source_round} 轮，旧候选保留原编号。</p>}
      {Object.entries(p.local ?? {}).map(([key, text]) => <p key={key} className="trial-prose">{roundNumber(key)} {text}</p>)}
      {Object.entries(p.options).map(([key, option]) => <div key={key} className="round-option">
        <p className="trial-prose">{roundNumber(key)} {option.text}</p>
        {p.kind === "plan" && <small>{option.effect}</small>}
      </div>)}
    </>}
  </div>
}

export function RoundArchive({ studio, initial, close, copy }: Props) {
  const r = studio.rounds, d = studio.desk
  const [items, setItems] = useState<RoundSummary[]>()
  const [id, setId] = useState(initial)
  const [revision, setRevision] = useState<number>()
  const [item, setItem] = useState<RoundRecord>()
  const [error, setError] = useState("")
  const [target, setTarget] = useState<"selection" | "end">()
  const [saving, setSaving] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const selected = items?.find(row => row.scene === id)
  const version = revision ?? selected?.rev
  const current = item?.state.rev === version && item?.state.scene.normalize("NFC") === id.normalize("NFC") ? item : undefined
  useEffect(() => {
    let live = true
    setError(""); setItems(undefined); setItem(undefined); setTarget(undefined)
    void r.call<RoundSummary[]>({ op: "files" }).then(rows => { if (live) setItems(rows) })
      .catch(e => { if (live) setError(errorText(e)) })
    return () => { live = false }
  }, [r, refresh])
  useEffect(() => {
    setItem(undefined); setTarget(undefined)
    if (!selected || !version) return
    let live = true
    setError("")
    void r.call<RoundRecord>({ op: "read", scene: selected.scene, rev: version })
      .then(res => { if (live) setItem(res) }).catch(e => { if (live) setError(errorText(e)) })
    return () => { live = false }
  }, [selected, version, r])

  const { from, to } = d.view.state.selection.main
  const original = current?.meta?.split ? current.meta.origin.original : current?.state.pending?.original
  const selectedText = d.file.text.slice(from, to)
  const match = !!selectedText.trim() && selectedText.length <= sceneLimit && (!original || original === selectedText)
  const busy = d.file.saving || d.file.dirty || d.applying || studio.working
  const locked = d.readOnly || d.file.conflict || busy || studio.unfiled
  const bind = async () => {
    if (!current || !target || !selected || locked || saving || (target === "selection" && !match)) return
    setSaving(true); setError("")
    try {
      const end = d.file.text.length
      await r.adopt(current, selected.rev, target === "selection" ? { from, to } : { from: end, to: end })
      close()
    } catch (e) { setError(errorText(e)) }
    finally { setSaving(false) }
  }
  return <Modal wide title="接续存档" close={close} busy={saving}>
    <div className="round-archive">
      <p className="hint">可以接着写以前用小说共写技能存下的场景。先选一场，核对文字和位置。另存后，原存档和正文章节都会保留。</p>
      <div className="archive-picker">
        <select className="round-select" aria-label="选择存档场景" value={id} disabled={saving}
          onChange={e => { setId(e.target.value); setRevision(undefined); setError("") }}>
          <option value="">选择要接着写的场景</option>
          {items?.map(row => {
            const local = [...r.list, ...studio.list].find(entry => entry.scene === row.scene)
            return <option key={row.scene} value={row.scene}>{local?.brief ? local.brief + " · " + row.scene.slice(-6) : row.scene} · 第 {row.rev} 轮</option>
          })}
        </select>
        <button className="text-btn" disabled={saving} onClick={() => { setRevision(undefined); setRefresh(x => x + 1) }}>重新读取</button>
      </div>
      {selected && version && <div className="scene-actions">
        <button className="quiet" disabled={saving || version === 1} onClick={() => setRevision(version - 1)}><ChevronLeft/>上一轮</button>
        <span>第 {version} / {selected.rev} 轮</span>
        <button className="quiet" disabled={saving || version === selected.rev} onClick={() => setRevision(version + 1)}>下一轮<ChevronRight/></button>
        {version !== selected.rev && <button className="text-btn" disabled={saving} onClick={() => setRevision(undefined)}>最新一轮</button>}
      </div>}
      {error && <p className="error" role="alert">{error}</p>}
      {!error && (!items || (selected && !current)) && <p role="status">正在读取存档…</p>}
      {items && !items.length && <p>本书还没有存档。先写一场，或者从包含原存档的作品文件夹打开。</p>}
      {current && <>
        <StoredRound record={current}/>
        <div className="scene-actions">
          <button className="text-btn" onClick={() => copy(handoffNote(d.book.name, d.path, current.state))}>复制接续提示</button>
          <button className="text-btn" onClick={() => copy(JSON.stringify(current.state, null, 2))}>复制这轮完整记录</button>
        </div>
        <p><strong>接到《{title(d.path)}》</strong>　请先核对这段内容是否已写入章节，避免重复。</p>
        <label className="check"><input type="radio" name="attach" checked={target === "end"} disabled={saving}
          onChange={() => setTarget("end")}/>接在当前章末</label>
        <label className="check"><input type="radio" name="attach" checked={target === "selection"} disabled={saving || !match}
          onChange={() => setTarget("selection")}/>以后审阅时替换当前选区</label>
        {target === "selection" && match && <blockquote className="trial-prose">{selectedText}</blockquote>}
        {!match && <p className="hint">{original ?
          "若要替换原文，先关闭此窗口，在章节中选中与存档完全相同的原文。" : "如需替换，请先在章节里选中原文。"}</p>}
        {locked && <p className="memory-warn">请先完成核读，处理未存的文字或原稿冲突。</p>}
      </>}
      {saving && <p role="status">正在另存为新分支…</p>}
    </div>
    <div className="buttons">
      <button className="quiet" disabled={saving} onClick={close}>返回</button>
        {current && !target && <button className="text-btn" onClick={e => e.currentTarget.closest("dialog")?.querySelector<HTMLInputElement>("input[name=attach]")?.focus()}>选择接续位置 ↓</button>}
        <button className="primary" disabled={!current || !target || saving || locked || (target === "selection" && !match)}
          onClick={() => void bind()}>另存并接续</button>
    </div>
  </Modal>
}

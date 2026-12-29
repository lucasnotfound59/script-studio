import { useEffect, useRef, useState } from "react"
import { Copy, Download } from "lucide-react"
import type { Scene, SceneInfo, SceneRevision } from "../shared/scene.ts"
import {
  comparisonReport, contextWarning, limits, questions, responses, startComparison,
  type Comparison, type Impressions, type ReadingNotes
} from "../shared/scene-comparison.ts"
import type { Cowrite } from "./cowrite.ts"
import { api, errorText } from "./api.ts"
import { Modal } from "./ui.tsx"
import { scenePhases } from "./SceneHistory.tsx"
import "./scene-comparison.css"

type Picked = { scene: string; rev?: number }
const empty: ReadingNotes = { premise: "", differences: "", impression: "", reflection: "" }

function download(report: string) {
  const url = URL.createObjectURL(new Blob([report], { type: "text/plain;charset=utf-8" }))
  const link = document.createElement("a")
  link.href = url
  link.download = "同场盲读-复盘.txt"
  document.body.appendChild(link)
  try { link.click() }
  finally {
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }
}

function roundLabel(r: SceneRevision) {
  const label = "第 " + r.rev + " 轮 · "
  if (r.unavailable) return label + "无法读取"
  const time = new Date(r.time).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })
  return label + (r.blind ? "待盲选" : scenePhases[r.phase]) + " · " + time
}

export function SceneComparison({ studio, close }: { studio: Cowrite; close: () => void }) {
  const file = studio.desk.file.ref
  const initial = useRef(studio.history?.selected ?? studio.sheet)
  const [scenes, setScenes] = useState<SceneInfo[]>()
  const [reload, setReload] = useState(0)
  const [picks, setPicks] = useState<Picked[]>([])
  const [rounds, setRounds] = useState<Record<string, SceneRevision[]>>({})
  const [session, setSession] = useState<Comparison>()
  const [votes, setVotes] = useState<Impressions>({})
  const [notes, setNotes] = useState(empty)
  const [revealed, setRevealed] = useState(false)
  const [confirmedCopy, setConfirmedCopy] = useState("")
  const [discard, setDiscard] = useState<"close" | "restart">()
  const [working, setWorking] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const anchor = useRef<HTMLDivElement>(null)
  const first = picks[0]?.scene, second = picks[1]?.scene
  const report = session && revealed ? comparisonReport(session, votes, notes) : ""
  const dirty = (Object.values(notes).some(Boolean) || Object.keys(votes).length > 0) &&
    (!report || report !== confirmedCopy)

  useEffect(() => {
    let active = true
    setScenes(undefined)
    setPicks([])
    setRounds({})
    setError("")
    void api<SceneInfo[]>("cowrite", { ...file, op: "list" }).then(rows => {
      if (!active) return
      setScenes(rows)
      if (!rows.length) return
      const current = initial.current
      const scene = rows.find(row => row.scene === current?.scene) ?? rows.find(row => !row.unavailable) ?? rows[0]
      const other = current?.fromRounds?.compare
      setPicks([{ scene: scene.scene, rev: scene.scene === current?.scene ? current.rev : scene.rev },
        other && rows.some(r => r.scene === other.scene && !r.unavailable) ? other : { scene: scene.scene }])
    }).catch(e => { if (active) setError(errorText(e)) })
    return () => { active = false }
  }, [file, reload])

  // Only enumerate the selected scenes. The prose itself is requested by
  // exact revision and stamp when the author starts the comparison.
  useEffect(() => {
    if (!first || !second) return
    let active = true
    setRounds({})
    setError("")
    void Promise.all([...new Set([first, second])].map(async scene => {
      const history = await api<SceneRevision[]>("cowrite", { ...file, op: "history", scene })
      return [scene, history] as const
    })).then(entries => {
      if (active) setRounds(Object.fromEntries(entries))
    }).catch(e => { if (active) setError(errorText(e)) })
    return () => { active = false }
  }, [file, first, second])

  useEffect(() => {
    if (!dirty) return
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = true }
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [dirty])
  useEffect(() => { anchor.current?.scrollIntoView({ block: "start" }) }, [session, revealed])

  const leave = (action: "close" | "restart", confirmed = false) => {
    if (working) return
    if (!confirmed && dirty) { setDiscard(action); return }
    if (action === "close") { close(); return }
    setDiscard(undefined)
    setSession(undefined)
    setVotes({})
    setNotes({ ...empty, premise: notes.premise, differences: notes.differences })
    setRevealed(false)
    setConfirmedCopy("")
    setNotice("")
    setError("")
  }

  const pick = (index: number, value: Picked) => {
    setPicks(picks.map((p, i) => i === index ? value : p))
    setError("")
  }
  const chosen = picks.map(p => rounds[p.scene]?.find(r => r.rev === p.rev && !r.unavailable))
  const same = !!first && first === second && !!picks[0].rev && picks[0].rev === picks[1].rev
  const ready = !same && chosen.length === 2 && chosen.every(Boolean)
  const start = async () => {
    if (working || !ready) return
    setError("")
    setWorking(true)
    try {
      const [a, b] = await Promise.all(picks.map(async ({ scene, rev }, index) => {
        const r = chosen[index]
        if (!r || r.unavailable) throw new Error("轮次无法读取，请重新选择。")
        const sheet = await api<Scene>("cowrite", { ...file, op: "read", scene, rev, stamp: r.stamp })
        if (sheet.rev !== rev || sheet.scene !== scene) throw new Error("所选版本已变化，请刷新后重选。")
        return sheet
      }))
      setSession(startComparison(a, b))
    } catch (e) { setError(errorText(e)) }
    finally { setWorking(false) }
  }
  const keep = async (copy: boolean) => {
    if (!report || working) return
    setWorking(true)
    setError("")
    setNotice("")
    try {
      if (copy) {
        await navigator.clipboard.writeText(report)
        setConfirmedCopy(report)
        setNotice("已复制复盘。")
      } else {
        download(report)
        setNotice("已请求保存，请核对下载文件。")
      }
    } catch (e) { setError(errorText(e)) }
    finally { setWorking(false) }
  }
  const note = (key: keyof ReadingNotes, label: string, hint: string) =>
    <label className="field">{label}
      <textarea rows={2} aria-label={label} value={notes[key]} placeholder={hint} maxLength={4000}
        disabled={working} onChange={e => { setNotice(""); setNotes({ ...notes, [key]: e.target.value }) }} />
    </label>
  const loading = !error && (!scenes || picks.some(p => !rounds[p.scene]))
  return <Modal title="同场盲读" wide close={() => leave("close")} busy={working}>
    <div className="scene-comparison" ref={anchor} data-unsaved={dirty} data-blind={!!session && !revealed}>
      {!session ? <>
        <p className="hint">从本章选两份试读稿，或选同一场的两轮。开始后会随机排列，先读文字，再看来源。全程在本机完成。</p>
        {scenes && !scenes.length && <p>本章还没有试读稿。逐段共写时，可以先点「拼成试读稿」。</p>}
        {picks.map((p, i) => {
          const label = i ? "第二份" : "第一份"
          const available = rounds[p.scene] ?? []
          return <div key={i} className="comparison-pick">
            <label className="field">{label} · 场景
              <select aria-label={label + "场景"} value={p.scene} disabled={working} onChange={e => pick(i, { scene: e.target.value })}>
                {scenes?.map((s, n) => <option value={s.scene} key={s.scene}>{n + 1} · {s.brief}</option>)}
              </select>
            </label>
            <label className="field">{label} · 轮次
              <select aria-label={label + "轮次"} value={chosen[i]?.rev ?? ""} disabled={working || !available.length}
                onChange={e => pick(i, { scene: p.scene, rev: Number(e.target.value) })}>
                <option value="" disabled>选择轮次</option>
                {available.map(r => <option value={r.rev} key={r.rev} disabled={r.unavailable}>{roundLabel(r)}</option>)}
              </select>
            </label>
          </div>
        })}
        {same && <p className="hint">两份选的是同一轮，请换一份。</p>}
        {picks.length > 0 && !loading && <details>
          <summary>记下共同前提和差异（可选）</summary>
          {note("premise", "共同前提", "从哪里开始，写到哪里停？此时人物知道什么？参考了哪些原文和约定？")}
          {note("differences", "差异备注", "两稿的情节、视角或要求有变化吗？")}
        </details>}
      </> : <>
        <p className="hint">{limits}</p>
        {session.differentContext && <p className="comparison-caution">{contextWarning}</p>}
        <div className="comparison-pair">
          {session.pair.map((item, i) => {
            const name = i ? "乙稿" : "甲稿"
            return <section key={name}>
              <h3>{name}{revealed && <small>　{item.source} · 第 {item.rev} 轮</small>}</h3>
              <div tabIndex={0} role="region" aria-label={name + "正文"} className="comparison-prose">{item.text}</div>
              {revealed && <details>
                <summary>查看{name}来源记录</summary>
                <p>{scenes?.find(s => s.scene === item.scene)?.brief}</p>
                <small className="comparison-id">{item.scene}</small>
              </details>}
            </section>
          })}
        </div>
        {questions.map(q => <div key={q} role="group" aria-label={q} className="comparison-vote">
          <span>{q}</span>
          {revealed ? <strong>{votes[q] ?? "未定"}</strong> :
            <div>{responses.map(option => <button key={option} type="button" aria-pressed={votes[q] === option}
              onClick={() => setVotes({ ...votes, [q]: option })}>{option}</button>)}</div>}
        </div>)}
        {revealed ? <>
          {(notes.impression || notes.premise || notes.differences) && <details>
            <summary>回看盲读随记和前提</summary>
            {notes.premise && <p><strong>共同前提　</strong>{notes.premise}</p>}
            {notes.differences && <p><strong>差异备注　</strong>{notes.differences}</p>}
            {notes.impression && <p><strong>盲读随记　</strong>{notes.impression}</p>}
          </details>}
          {note("reflection", "揭晓后补充", "看到来源后，有什么想补充的？")}
          <small>复盘只包含来源编号、轮次、选择和你写的备注。关闭后不会自动保存。</small>
        </> : <>
          {note("impression", "盲读随记", "哪些地方打动了你，哪些地方想换一种写法？")}
          <small>先选一项感受，其余可留作未定。揭晓后会保留刚才的选择。</small>
        </>}
      </>}
      {error && <p role="alert" className="error">{error}</p>}
      {notice && <p aria-live="polite" className="hint">{notice}</p>}
      <div className="buttons comparison-actions">
        {discard ? <>
          <span role="alert">请确认已保留需要的内容。未复制或导出的{discard === "close" ? "记录" : "选择和随记"}会丢失。</span>
          <button className="quiet" onClick={() => setDiscard(undefined)}>返回盲读</button>
          <button className="quiet" onClick={() => leave(discard, true)}>{discard === "close" ? "确认关闭" : "确认重选"}</button>
        </> : working || loading ? <span role="status">{loading ? "正在读取场景记录…" : "正在处理…"}</span> :
          !session ? <>
            <button className="text-btn" onClick={() => setReload(n => n + 1)}>刷新记录</button>
            <button className="primary" disabled={!ready} onClick={() => void start()}>开始盲读</button>
          </> : <>
            <button className="text-btn" onClick={() => leave("restart")}>重新选稿</button>
            {revealed ? <>
              <button className="quiet" onClick={() => void keep(true)}><Copy/>复制复盘</button>
              <button className="primary" onClick={() => void keep(false)}><Download/>导出复盘</button>
            </> : <button className="primary" disabled={!Object.keys(votes).length} onClick={() => setRevealed(true)}>揭晓来源</button>}
          </>}
      </div>
    </div>
  </Modal>
}

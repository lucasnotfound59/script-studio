import { useRef, useState, type ReactNode } from "react"
import { ChevronRight, Copy, RotateCcw } from "lucide-react"
import { handoffNote, numberedChoice, paragraphs, roundNumber, roundStatus, type RoundKind, type SkillChoice, type SkillPending } from "../shared/rounds.ts"
import { sceneLimit } from "../shared/scene.ts"
import type { Selection } from "../shared/types.ts"
import type { Cowrite } from "./cowrite.ts"
import { Icon } from "./ui.tsx"
import "./rounds.css"

type Props = { studio: Cowrite }
type CopyText = (text: string) => void
const choiceNames: Record<string, string> = { author: "自写", merge: "拼合", original: "保留原文", delete: "删除", accept: "整场通过" }

export function ConfirmedList({ items }: { items: SkillChoice[] }) {
  return <ol className="round-decisions">{items.map((row, i) => <li key={i}>
    <small>{i + 1} · {row.kind === "plan" ? "构思" : "正文"} · {choiceNames[row.choice] ?? "选" + roundNumber(row.choice)}</small>
    <p className="trial-prose">{row.choice === "delete" ? "已标记删除 · " + row.focus : row.text}</p>
  </li>)}</ol>
}

export function ExitRounds({ studio, label }: Props & { label: string }) {
  const [leave, setLeave] = useState(false)
  if (leave && studio.unfiled) return <div className="scene-note" role="alert">
    <p>离开后，这次没有存档的文字将丢失。已存的轮次仍然保留。</p>
    <div className="scene-actions">
      <button className="quiet" onClick={() => setLeave(false)}>留下继续</button>
      <button className="text-btn" onClick={() => studio.startAnother()}>放弃并离开</button>
    </div>
  </div>
  return <button type="button" className="text-btn" onClick={() => studio.unfiled ? setLeave(true) : studio.startAnother()}>
    {label}<ChevronRight /></button>
}

export function RoundSettings({ studio, children }: Props & { children: ReactNode }) {
  return <details className="scene-effects round-tools">
    <summary>盲选与存档</summary>
    <div className="scene-actions">{children}</div>
    <label className="check"><input type="checkbox" checked={studio.pureBlind}
      onChange={e => { studio.pureBlind = e.target.checked; studio.desk.refresh() }} />选句前隐藏效果说明</label>
    <label className="check"><input type="checkbox" checked={studio.temporary}
      onChange={e => { studio.temporary = e.target.checked; studio.desk.refresh() }} />本场临时试写，不保存共写记录</label>
    <p>临时稿只在当前窗口保留。模型服务仍按各自的方式处理主动发送的内容。</p>
  </details>
}

export function RoundButtons({ studio, canSend }: Props & { canSend: boolean }) {
  const r = studio.rounds
  const current = r.current
  const editable = !studio.desk.readOnly && !studio.changed && !studio.conflict
  const original = r.body?.original
  return <>
    <div className="scene-actions">
      <button className="quiet" disabled={!canSend || !editable} onClick={() => void studio.prepare("plan")}>
        {current ? "再选构思" : "先选构思"}</button>
      <button className={current ? "primary" : "quiet"} disabled={!canSend || !editable}
        onClick={() => void studio.prepare("paragraph")}>{!current ? "逐段盲选" : original ? "盲选当前段" : "盲选下一段"}</button>
      <button className="text-btn" disabled={!editable} onClick={() => r.edit("prose")}>
        {current ? "自己写一段" : "自己起笔"}</button>
    </div>
    {current && <div className="scene-actions">
      <button className="quiet" disabled={!canSend || !editable} onClick={() => void studio.prepare("draft")}>试写余下整场</button>
      <button className="text-btn" disabled={!editable} onClick={() => r.edit("plan")}>写下构思</button>
      {original && <button className="text-btn" disabled={!editable} onClick={() => r.edit("prose", original)}>自己改原段</button>}
    </div>}
  </>
}

export function RoundNotes({ studio }: Props) {
  const r = studio.rounds
  if (studio.temporary) return null
  return <details className="scene-effects">
    <summary>记下理由和下次提示（可选）</summary>
    <label>这一轮为什么这样选
      <textarea aria-label="本轮取舍理由" placeholder="只留给自己看，不会自动加入提示词。" rows={2}
        className="scene-instruction" value={r.feedback} maxLength={2000}
        onChange={e => { r.feedback = e.target.value; studio.desk.refresh() }} />
    </label>
    <label>下次从哪里继续
      <textarea aria-label="下次提示" rows={2} maxLength={1000} className="scene-instruction" value={r.reminder}
        onChange={e => { r.reminder = e.target.value; studio.desk.refresh() }} />
    </label>
    <p>随下一轮一起存档，不会发给模型或自动变成写作规则。</p>
  </details>
}

function Choices({ studio, pending, input }: Props & { pending: SkillPending; input: React.RefObject<HTMLTextAreaElement | null> }) {
  const r = studio.rounds
  const [fragment, setFragment] = useState<{ key: string; text: string }>()
  const plan = pending.kind === "plan"
  const options = Object.entries(pending.options)
  const put = (key: string, value: string) => {
    const draft = r.compose
    if (!draft) { void r.choose({ op: "resolve", choice: key }); return }
    const text = fragment?.key === key && fragment.text ? fragment.text : value
    const start = input.current?.selectionStart ?? draft.text.length
    const end = input.current?.selectionEnd ?? draft.text.length
    const next = draft.text.slice(0, start) + text + draft.text.slice(end)
    if (next.length > sceneLimit) { studio.desk.alert("拼合结果过长，请缩短。"); return }
    draft.text = next
    draft.merge = true
    studio.desk.refresh()
    requestAnimationFrame(() => {
      input.current?.focus()
      input.current?.setSelectionRange(start + text.length, start + text.length)
    })
  }
  return <>
    <strong>{plan ? "这场怎么走" : "只选这一段"}</strong>
    <p className="hint">{pending.focus}</p>
    {pending.original && <div className="scene-note"><small>原文</small><p className="trial-prose">{pending.original}</p></div>}
    {options.map(([key, item]) => <section key={key} className="scene-option">
      <b>{roundNumber(key)}</b>
      <p className="trial-prose" onMouseUp={e => {
        const sel = window.getSelection()
        setFragment(sel && e.currentTarget.contains(sel.anchorNode) && e.currentTarget.contains(sel.focusNode)
          ? { key, text: sel.toString() } : undefined)
      }}>{item.text}</p>
      {plan && <small>{item.effect}</small>}
      <button type="button" className="text-btn" onClick={() => put(key, item.text)}>
        {r.compose ? (fragment?.key === key ? "摘入选中文字" : "插入") : "选"}{roundNumber(key)}</button>
    </section>)}
    {!plan && !studio.pureBlind && <details className="scene-effects">
      <summary>看各版效果与后文影响</summary>
      {options.map(([key, item]) => <p key={key}>{roundNumber(key)} {item.effect}</p>)}
    </details>}
  </>
}

export function RoundEditor({ studio }: Props) {
  const r = studio.rounds
  const draft = r.compose!
  const pending = r.current?.state.pending
  const input = useRef<HTMLTextAreaElement>(null)
  const [confirm, setConfirm] = useState(false)
  const kind = draft.kind
  const setKind = (kind: RoundKind) => { draft.kind = kind; studio.desk.refresh() }
  const close = () => {
    r.compose = undefined
    if (!pending) r.feedback = r.reminder = ""
    studio.desk.refresh()
  }
  return <>
    {draft.origin && <div className="scene-note"><small>{draft.origin.original ? "对应最初选中的原稿" : "接在打开自写时的章末"}</small>
      {draft.origin.original && <p className="trial-prose">{draft.origin.original}</p>}
      {studio.conflict && <p className="memory-warn">原文有改动。可以保留手写稿，但要重新核对位置才可送审。</p>}
    </div>}
    {pending ? <Choices studio={studio} pending={pending} input={input} /> :
      <div className="scene-actions"><strong>自己来写</strong>
        <button className="quiet" aria-pressed={kind === "prose"} onClick={() => setKind("prose")}>正文</button>
        <button className="quiet" aria-pressed={kind === "plan"} onClick={() => setKind("plan")}>构思</button>
      </div>}
    <p className="hint">{kind === "plan" ? "构思只用于本场，不拼进正文。" :
      pending ? "选中文字后点摘入，或自己写。按你在这里确认的文字原样保留。" :
        r.body?.original ? "这里的文字会替换工作稿中的当前段，未处理的原文会保留。" : "按你写的标点和分段保留。不会直接改正文。"}</p>
    <textarea ref={input} className="scene-instruction trial-prose" rows={5} aria-label="自写或拼合内容" maxLength={sceneLimit}
      value={draft.text} onChange={e => { draft.text = e.target.value; studio.desk.refresh() }} />
    <RoundNotes studio={studio}/>
    {confirm ? <div className="scene-actions" role="alert">放弃未存的手写内容？
      <button className="quiet" onClick={() => setConfirm(false)}>返回编辑</button>
      <button className="text-btn" onClick={close}>放弃修改</button>
    </div> : <div className="scene-actions">
      <button type="button" className="primary" disabled={!draft.text.trim() || studio.desk.readOnly}
        onClick={() => void r.choose(pending ? { op: "resolve", choice: draft.merge ? "merge" : "author", text: draft.text }
          : { op: "direct", kind, text: draft.text })}>{kind === "plan" ? "确认构思" : "确认这一段"}</button>
      <button className="text-btn" onClick={() => r.dirty ? setConfirm(true) : close()}>取消自写</button>
    </div>}
  </>
}

function Rewind({ studio }: Props) {
  const r = studio.rounds
  const rows = r.current!.state.confirmed
  const [keep, setKeep] = useState(rows.length - 1)
  const [check, setCheck] = useState(false)
  if (!rows.length || studio.temporary) return null
  return <details className="scene-effects">
    <summary>退回之前的选择</summary>
    <label>保留到<select className="round-select" aria-label="保留到哪一项" value={keep}
      onChange={e => { setKeep(Number(e.target.value)); setCheck(false) }}>
      <option value="0">回到开头</option>
      {rows.slice(0, -1).map((row, i) => <option key={i} value={i + 1}>第 {i + 1} 项 · {row.text.slice(0, 24) || "删除原段"}</option>)}
    </select></label>
    <p>以下 {rows.length - keep} 项{r.current!.state.pending ? "和待选内容" : ""}会退出当前稿，旧版本仍在。已写入的章节保持原样。</p>
    <ConfirmedList items={rows.slice(keep)} />
    <label className="check"><input type="checkbox" checked={check} onChange={e => setCheck(e.target.checked)} />已核对退回范围</label>
    <button className="quiet" disabled={!check || studio.changed || studio.desk.readOnly}
      onClick={() => void r.choose({ op: "rewind", keep })}>确认退回</button>
  </details>
}

function ArchivedDraft({ studio, pending }: Props & { pending: SkillPending }) {
  const [range, setRange] = useState<Selection>()
  const lines = paragraphs(pending.draft ?? "")
  return <>
    <h3>上次的试读稿</h3>
    <textarea className="trial-text trial-prose" aria-label="接续的试读正文" readOnly rows={7} value={pending.draft}
      onSelect={e => {
        const { selectionStart: from, selectionEnd: to } = e.currentTarget
        setRange(from !== to && pending.draft?.slice(from, to).trim() ? { from, to } : undefined)
      }} />
    {pending.local && <>
      <p className="hint">旧记录没有标明要替换哪句。请在上面的试读稿里圈出原句，再恢复当时的盲选。</p>
      <select className="round-select" aria-label="定位原段" value={lines.findIndex(line => line.from === range?.from && line.to === range.to)}
        onChange={e => {
          const line = lines[Number(e.target.value)]
          setRange(line ? { from: line.from, to: line.to } : undefined)
        }}>
        <option value={-1}>也可以直接选择完整原段</option>
        {lines.map((line, i) => <option key={i} value={i}>第 {i + 1} 段 · {line.text.slice(0, 32)}</option>)}
      </select>
      {Object.entries(pending.local).map(([n, text]) => <p key={n} className="trial-prose">{roundNumber(n)} {text}</p>)}
      {range && <p className="scene-note">将替换「{pending.draft?.slice(range.from, range.to)}」</p>}
    </>}
    <button className="primary" disabled={!!pending.local && !range || studio.changed || !!studio.conflict}
      onClick={() => void studio.rounds.assemble(range)}>{pending.local ? "恢复局部盲选" : "继续整场试读"}</button>
  </>
}

export function RoundPanel({ studio, canSend, copy, direction, count, archive }: Props & {
  canSend: boolean; copy: CopyText; direction: ReactNode; count: ReactNode; archive: () => void
}) {
  const r = studio.rounds, current = r.current!
  const { state } = current, p = state.pending
  const body = r.body!
  const number = !studio.question && numberedChoice(studio.direction)
  const [removing, setRemoving] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const active = !studio.changed && !studio.conflict && !studio.desk.readOnly
  const resolve = (choice: string) => void r.choose({ op: "resolve", choice })
  const noted = !!(r.feedback || r.reminder)
  return <div className="round-panel">
    <div className="scene-heading">
      <strong>{roundStatus(state)} · 第 {state.rev} 轮</strong>
      {!studio.temporary && <button type="button" className="text-btn push" onClick={archive}>回看轮次</button>}
      <Icon label="复制接续提示" onClick={() => copy(handoffNote(studio.desk.book.name, studio.desk.path, state))}><Copy /></Icon>
    </div>
    <p className="hint">{state.brief}</p>
    {current.meta.purpose === "parallel" && <p className="hint">同场另一稿 · 不带入对照稿。拼好后可匿名比较。</p>}
    {state.next && <p className="scene-note">上次留给自己　{state.next}</p>}
    {!active && <p role="alert" className="memory-warn">正文或必读资料有变化。仍可复制和查看，核对后可从存档另开分支。</p>}
    {!!body.plans.length && <details className="scene-effects" open={!p}><summary>本场已定构思 · {body.plans.length}</summary>
      {body.plans.map((text, i) => <p key={i}>{text}</p>)}
    </details>}
    {body.prefix && <details className="scene-effects" open={!p}><summary>已选正文 · {body.count} 段</summary>
      <p className="trial-prose">{body.prefix}</p></details>}
    {p && body.prefix && <div className="scene-lead"><small>接上文</small><p className="trial-prose">{body.prefix.trimEnd().split("\n").at(-1)?.slice(-80)}</p></div>}
    {r.compose ? <RoundEditor studio={studio} /> : p?.draft ? <ArchivedDraft studio={studio} pending={p} /> : p ? <>
      <Choices studio={studio} pending={p} input={input}/>
      <div className="scene-actions">
        <button className="quiet" onClick={() => r.edit(p.kind)}>拼合 / 自写</button>
        {p.original && <button className="text-btn" onClick={() => resolve("original")}>保留原文</button>}
        {p.original && p.kind === "prose" && <button className="text-btn" onClick={() => setRemoving(true)}>删这一段</button>}
      </div>
      {removing && <div className="scene-actions" role="alert">只标记工作稿中的原段。
        <button className="quiet" onClick={() => setRemoving(false)}>取消删除</button>
        <button className="text-btn" onClick={() => resolve("delete")}>确认删段</button></div>}
      <RoundNotes studio={studio}/>
      {direction}
      {number ? <button className="primary" disabled={!p.options[number]} onClick={() => resolve(number)}>
        {p.options[number] ? "选" + roundNumber(number) + "，继续共写" : "本轮没有这个编号"}</button> :
        <div className="scene-actions">
          {count}
          <button type="button" className="quiet" disabled={!canSend || !active}
            onClick={() => void studio.prepare(p.kind === "plan" ? "plan" : "paragraph", undefined, true)}>都不要，换一组</button>
          <button className="text-btn" onClick={() => resolve("retry")}>这一组都不用</button>
        </div>}
      {p.kind === "prose" && <button className="text-btn" disabled={!canSend || !active || noted}
        onClick={() => void studio.prepare("draft")}>保留这组，改试整场</button>}
    </> : <>
      {current.feedback && <details className="scene-effects"><summary>上次的取舍理由</summary><p>{current.feedback}</p></details>}
      {r.lastEffect && <details className="scene-effects"><summary>刚选的写法有什么影响</summary><p>{r.lastEffect}</p></details>}
      {body.original && <div className="scene-note"><small>原稿第 {body.count + 1} 段，共 {body.total} 段</small>
        <p className="trial-prose">{body.original}</p></div>}
      {direction}
      <div className="scene-actions">{count}</div>
      <RoundButtons studio={studio} canSend={canSend}/>
      {!!body.count && <div className="scene-end">
        <div className="scene-actions">
          <button className="primary" disabled={!active || !body.assembled.trim()}
            onClick={() => void r.assemble()}>拼成试读稿</button>
          <button className="quiet" disabled={!canSend || !active || !body.assembled.trim()}
            onClick={() => void studio.prepare("audit")}>整场审读</button>
        </div>
        <p className="hint">只拼已选正文。{body.remaining ? "未处理的 " + body.remaining + " 段保留原文。" : ""}拼好先试读，确认后仍需审阅。</p>
        {studio.audit && <div className="scene-note"><strong>审读意见</strong><p>{studio.audit}</p></div>}
      </div>}
    </>}
    {!r.compose && <>
      {!!state.confirmed.length && <details className="scene-effects"><summary>确认记录 · {state.confirmed.length} 项</summary>
        <ConfirmedList items={state.confirmed}/></details>}
      <Rewind studio={studio}/>
      <div className="scene-end"><ExitRounds studio={studio} label="回到场景记录"/></div>
    </>}
  </div>
}

export function RetryRound({ studio, copy }: Props & { copy: CopyText }) {
  const r = studio.rounds
  const [discard, setDiscard] = useState(false)
  return <>
    <p className="hint">复制的接续记录包含候选、已定文字和你的取舍，请只放在安全的地方。</p>
    <button className="quiet" onClick={() => copy(JSON.stringify({
      path: studio.desk.path, current: r.current?.state, request: r.failed, feedback: r.feedback, next: r.reminder
    }, null, 2))}>复制接续记录</button>
    <button className="text-btn" disabled={studio.busy} onClick={() => void r.retry()}><RotateCcw />重试存档</button>
    {discard ? <div role="alert" className="scene-actions">放弃这次未存档的选择？
      <button className="quiet" onClick={() => setDiscard(false)}>继续保留</button>
      <button className="text-btn" onClick={() => {
        r.failed = undefined; studio.error = ""; studio.desk.refresh()
      }}>确认放弃</button>
    </div> : <button className="text-btn" onClick={() => setDiscard(true)}>放弃未存修改</button>}
  </>
}

export function RoundResume({ studio, archive }: Props & { archive: (name?: string) => void }) {
  return <div className="scene-history round-resume">
    <div className="scene-heading">
      <strong>构思与逐段记录</strong>
      <button type="button" className="text-btn push" onClick={() => archive()}>接续存档<ChevronRight/></button>
    </div>
    {studio.rounds.list.map(item => <button key={item.scene}
      onClick={() => item.status ? void studio.rounds.resume(item.scene) : archive(item.scene)}>
      <span><small>{item.status ?? "需核对存档"} · 第 {item.rev} 轮 · {new Date(item.time).toLocaleDateString("zh-CN")}</small>
        {item.brief || item.scene}</span><ChevronRight/>
    </button>)}
    {!studio.rounds.list.length && <p className="hint">可以从本书已有的共写存档接着写。</p>}
  </div>
}

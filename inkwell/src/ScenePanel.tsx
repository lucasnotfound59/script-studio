import { useEffect, useRef, useState } from "react"
import { ArrowLeft, BookOpen, Check, ChevronRight, Copy, Expand, Feather, RotateCcw, Square } from "lucide-react"
import { hanCount, title, type Selection } from "../shared/types.ts"
import { confirmsScene, passageAt, sceneInstruction, sceneLimit, type Passage } from "../shared/scene.ts"
import type { Desk } from "./desk.ts"
import type { Cowrite } from "./cowrite.ts"
import { HandoffPanel } from "./Google.tsx"
import { SceneHistory, scenePhases as phases } from "./SceneHistory.tsx"
import { Icon, Modal } from "./ui.tsx"
import { errorText } from "./api.ts"
import "./scene.css"

const positions = ["①", "②", "③", "④", "⑤"]
const names = { draft: "试写一场", blind: "局部盲选", audit: "整场审读", plan: "先选构思", paragraph: "逐段盲选" }

function BlindCount({ studio }: { studio: Cowrite }) {
  return <label className="scene-count">盲选
    <select aria-label="盲选数量" value={studio.count} onChange={e => {
      studio.count = Number(e.target.value)
      studio.desk.refresh()
    }}>{[2, 3, 4, 5].map(n => <option key={n} value={n}>{n} 版</option>)}</select>
  </label>
}

function Direction({ studio, placeholder, approval = false }: { studio: Cowrite; placeholder: string; approval?: boolean }) {
  return <textarea className="scene-instruction" rows={3} maxLength={7000} aria-label="本场要求"
    onKeyDown={e => {
      if (approval && e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229 &&
          confirmsScene(e.currentTarget.value) && !studio.conflict && !studio.changed && !studio.question) {
        e.preventDefault()
        void studio.finish("confirmed")
      }
    }}
    value={studio.direction} placeholder={placeholder} onChange={e => {
      studio.direction = e.target.value
      studio.desk.refresh()
    }} />
}

function PassagePicker({ target, studio }: { target: Passage; studio: Cowrite }) {
  const key = target.from + ":" + target.to
  const saved = studio.editDraft?.key === key ? studio.editDraft.text : undefined
  const [edit, setEdit] = useState(target.options.length === 0 || saved !== undefined)
  const [custom, setText] = useState(saved ?? (target.options.length === 0 ? target.quote : ""))
  const setCustom = (value: string) => { studio.editDraft = { key, text: value }; setText(value) }
  const [fragment, setFragment] = useState<{ index: number; text: string }>()
  const input = useRef<HTMLTextAreaElement>(null)
  const lead = studio.sheet!.text.slice(0, target.from).trimEnd().split("\n").at(-1)?.slice(-64)
  const put = (text: string) => void studio.choose(target, text)
  const append = (text: string) => {
    const start = input.current?.selectionStart ?? custom.length
    const end = input.current?.selectionEnd ?? custom.length
    const next = custom.slice(0, start) + text + custom.slice(end)
    if (next.length > sceneLimit) { studio.desk.alert("拼合后太长，请少选一些。"); return }
    setCustom(next)
    requestAnimationFrame(() => {
      input.current?.focus()
      input.current?.setSelectionRange(start + text.length, start + text.length)
    })
  }
  return <div className="passage-picker">
    {lead && <div className="scene-lead"><small>接上文</small><p className="trial-prose">{lead}</p></div>}
    <small>原句</small>
    <p className="trial-prose">{target.quote}</p>
    {target.options.map((o, index) => <section key={index} className="scene-option">
      <b>{positions[index]}</b>
      <p className="trial-prose" onMouseUp={e => {
        const picked = window.getSelection()
        setFragment(picked && e.currentTarget.contains(picked.anchorNode) && e.currentTarget.contains(picked.focusNode)
          ? { index, text: picked.toString() } : undefined)
      }}>{o.text}</p>
      {edit ? <button type="button" className="text-btn"
        onClick={() => append(fragment?.index === index && fragment.text ? fragment.text : o.text)}>
        {fragment?.index === index && fragment.text ? "摘入选中文字" : "插入"}{positions[index]}
      </button> :
        <button type="button" className="text-btn" onClick={() => put(o.text)}>用{positions[index]}</button>}
    </section>)}
    {!!target.options.length && <details className="scene-effects">
      <summary>看各版效果与后文影响</summary>
      {target.options.map((o, i) => <p key={i}>{positions[i]} {o.effect}</p>)}
    </details>}
    {edit ? <>
      <textarea className="scene-instruction" ref={input} aria-label="拼合或自写" rows={5} value={custom}
        placeholder="在上面摘句，或直接写下你的版本。" maxLength={sceneLimit} onChange={e => setCustom(e.target.value)} />
      <div className="scene-actions">
        <button className="primary" disabled={!custom.trim()} onClick={() => put(custom)}>放回试读稿</button>
        <button className="text-btn" onClick={() => append(target.quote)}>插入原句</button>
      </div>
    </> : <button className="quiet" type="button" onClick={() => setEdit(true)}>拼合 / 自写</button>}
    <div className="scene-actions">
      <button className="text-btn" onClick={() => put(target.quote)}>保留原句</button>
      {studio.sheet!.text.length > target.quote.length && <button className="text-btn" onClick={() => put("")}>从试读稿删去</button>}
    </div>
  </div>
}

function Trial({ studio, canSend }: { studio: Cowrite; canSend: boolean }) {
  const s = studio.sheet!
  const [selection, setSelection] = useState<Selection>()
  const picked = studio.focus
  const setPicked = (target?: Passage) => { studio.focus = target; studio.desk.refresh() }
  const [large, setLarge] = useState(false)
  const draft = s.phase === "draft"
  const focus = s.local ?? picked
  const count = hanCount(s.text) || s.text.length
  const choose = (p: Passage) => { setPicked(p); setSelection(undefined) }
  const selected = selection && s.text.slice(selection.from, selection.to).trim() ? selection : undefined
  const manual = !!focus && !focus.options.length
  const approve = () => void studio.finish("confirmed")
  const command = sceneInstruction(studio.direction)
  const point = s.points.find(p => p.number === command?.point)
  const option = command?.kind === "pick" ? point?.options[command.option - 1] : undefined
  const preview = (expanded = false) => <textarea className="trial-text trial-prose"
    aria-label={expanded ? "放大试读稿" : "场景试读稿"} readOnly value={s.text}
    rows={Math.min(14, Math.max(4, Math.ceil(count / 18) + s.text.split("\n").length))}
    onSelect={event => {
      const { selectionStart: from, selectionEnd: to } = event.currentTarget
      if (from !== to && draft && !s.local) {
        setSelection({ from, to })
        setPicked(undefined)
      }
    }} />
  return <>
    <div className="scene-heading">
      <strong>{draft ? "试读稿" : phases[s.phase]}</strong>
      <small>第 {s.rev} 轮 · {count} 字</small>
      <button type="button" className="text-btn push" onClick={() => void studio.openHistory(s.scene)}>历史版本</button>
      <Icon label="放大试读" onClick={() => setLarge(true)}><Expand /></Icon>
      <Icon label="复制工作稿" onClick={() => void copy(studio.desk, s.text)}><Copy /></Icon>
    </div>
    {s.forkedFrom && <small>从第 {s.forkedFrom.rev} 轮另存的新稿</small>}
    {s.local ? <details className="scene-effects"><summary>回看完整试读稿</summary>{preview()}</details> : preview()}
    {large && <Modal title="整场试读" wide close={() => setLarge(false)}>
      {preview(true)}
      <div className="buttons"><button className="primary" onClick={() => setLarge(false)}>
        {selected ? "带回选段" : "返回共写"}</button></div>
    </Modal>}
    {!studio.staged && (studio.conflict || studio.changed) && <p className="memory-warn" role="alert">
      {studio.changed ? "写作资料已变，请手动核对，无法直接送审。" : "正文有变化。到「历史版本」手动核对位置，可另存新稿。"}
    </p>}
    {s.origin.original && <details className="scene-effects"><summary>对照原稿</summary>
      <p className="trial-prose">{s.origin.original}</p></details>}
    {draft && !focus && !selected && <small>选中试读稿中的任意一句，可盲选或自己改写。</small>}
    {draft && !s.local && selected && <div className="scene-actions">
      <button type="button" className="quiet" onClick={() => choose({ ...passageAt(s.text, selected), options: [] })}>
        改选中的 {selected.to - selected.from} 字</button>
      <button className="text-btn" onClick={() => setSelection(undefined)}>取消选区</button>
    </div>}
    {draft && !focus && s.note.trim() && <p className="hint">{s.note}</p>}
    {draft && !s.local && !!s.points.length && <div className="scene-points">
      <b>可以再斟酌</b>
      {s.points.map(p => <button key={p.number} type="button" aria-pressed={p === picked}
        onClick={() => choose(p)}><span>{positions[p.number - 1]}</span><span>{p.quote}</span><ChevronRight /></button>)}
    </div>}
    {focus && draft && <div className="scene-focus">
      <div className="scene-heading"><strong>{s.local ? "局部盲选" : manual ? "改这一处" : "比较写法"}</strong>
        {!s.local && <button type="button" className="text-btn push" onClick={() => setPicked(undefined)}>返回整场</button>}</div>
      <PassagePicker key={s.rev + "-" + focus.from + "-" + focus.to + "-" + focus.options.length} target={focus} studio={studio}/>
      <Direction studio={studio} placeholder="比如“这一句再冷一点”。只改这一处，其余文字保留。" />
      <div className="scene-actions">
        <BlindCount studio={studio}/>
        <button type="button" className="quiet" disabled={!canSend || !!studio.conflict}
          onClick={() => void studio.prepare("blind", focus, !!s.local)}>{s.local ? "都不要，换一组" : "只盲选这一处"}</button>
      </div>
    </div>}
    {draft && !focus && <>
      <Direction studio={studio} approval placeholder={s.points.length ? "例如「第" + positions[s.points[0].number - 1] + "处改冷一点」，或输入「过」并回车。" : "给审读补充要求，或输入「过」并回车确认整场。"} />
      {command ? <div className="scene-actions">
        {!point || command.kind === "pick" && !option ? <p role="alert" className="memory-warn">请对照本轮编号，这个位置或写法已不可选。</p> :
          <><p className="trial-prose">{option?.text ?? point.quote}</p>
            <button className="primary" type="button"
              disabled={studio.changed || !!studio.conflict || (command.kind === "revise" && !canSend)}
              onClick={() => studio.followInstruction()}>
              {command.kind === "revise" ? "只改第" + positions[point.number - 1] + "处" :
                command.approve ? "换用此句并通过整场" : "换用此句，继续试读"}
            </button></>}
      </div> : <div className="scene-actions">
        <button type="button" className="primary" onClick={approve} disabled={studio.changed || !!studio.conflict}>
          <Check />过，确认整场</button>
        <button type="button" className="quiet" disabled={!canSend || confirmsScene(studio.direction)}
          onClick={() => void studio.prepare("audit")}>整场审读</button>
      </div>}
      <small>通过只存工作稿。送入正文审阅后，点接受才写入。</small>
    </>}
    {studio.audit && <div className="scene-note"><strong>审读意见</strong><p>{studio.audit}</p></div>}
    {s.phase === "confirmed" && <>
      <p className="hint">{studio.staged ? "已送入对话，采纳情况以审阅记录为准。" : "已确认工作稿。请在正文审阅中核对写入位置。"}</p>
      <button type="button" className="primary" disabled={!!studio.conflict || studio.changed || studio.desk.readOnly || !!studio.staged}
        onClick={() => void studio.stage()}>{studio.staged ? "已送审" : "送入正文审阅"}</button>
    </>}
    <div className="scene-actions scene-end">
      {draft && <button type="button" className="text-btn" onClick={() => void studio.finish("shelved")}>搁置此稿</button>}
      <button type="button" className="text-btn push" onClick={() => studio.startAnother()}>
        {draft ? "场景记录" : "另起一场"}<ChevronRight /></button>
    </div>
  </>
}

async function copy(desk: Desk, text: string) {
  try { await navigator.clipboard.writeText(text); desk.alert("已复制到剪贴板。") }
  catch (error) { desk.alert(errorText(error)) }
}

function Resume({ studio }: { studio: Cowrite }) {
  if (!studio.list.length) return null
  return <div className="scene-history">
    <strong>本章的场景记录</strong>
    {studio.list.map(item => <button type="button" key={item.scene}
      onClick={() => void (item.unavailable ? studio.openHistory(item.scene) : studio.resume(item.scene))}>
      <span>{item.unavailable ? <small>查看历史版本</small> :
        <small>{item.blind ? "待盲选" : phases[item.phase]} · 第 {item.rev} 轮 · {new Date(item.time).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</small>}
        {item.fromRev && "第 " + item.fromRev + " 轮另存 · "}{item.brief}</span><ChevronRight />
    </button>)}
  </div>
}

function NewScene({ studio, canSend }: { studio: Cowrite; canSend: boolean }) {
  const d = studio.desk
  const selected = d.selected
  return <>
    <h3>先读一场，再挑细节</h3>
    <p className="hint">从章末往下写，或圈出一段手稿。先看一份连贯试读稿，最多挑三处比较。原稿不会自动改动。</p>
    {selected && <label className="check"><input type="checkbox" checked={studio.useSelection}
      onChange={e => { studio.useSelection = e.target.checked; d.refresh() }}/>以选中的 {hanCount(selected) || selected.length} 字为范围</label>}
    <Direction studio={studio} placeholder="想写什么？可以是一幅画面、一句台词，或两个人各自要做的事。" />
    <div className="scene-actions">
      <button className="primary" disabled={!canSend} onClick={() => void studio.prepare("draft")}>
        <Feather />{studio.useSelection && selected ? "试写选段" : "试写一场"}</button>
      <button className="quiet" disabled={!canSend} onClick={() => void studio.prepare("audit")}>只审读</button>
    </div>
    {!!selected && studio.useSelection && <div className="scene-actions">
      <BlindCount studio={studio}/>
      <button className="quiet" disabled={!canSend} onClick={() => void studio.prepare("blind")}>盲选这段</button>
    </div>}
    {studio.audit && <div className="scene-note"><strong>审读意见</strong><p>{studio.audit}</p></div>}
    <p className="hint">发送前可核对资料。工作稿和落选版本保存在本书的 .fiction-cowrite 文件夹，换对话可以接着选。只审读不存档。</p>
    <Resume studio={studio}/>
  </>
}

function SceneScope({ preview }: { preview: NonNullable<Cowrite["preview"]> }) {
  const { request, bundle } = preview
  const task = request.scene!
  const selection = request.text.slice(request.selection.from, request.selection.to)
  const range = task.range
  const passage = range ? task.work?.slice(range.from, range.to) : selection
  const action = task.action === "audit" ? "只提意见，不改正文" : task.action === "blind" ?
    "只比较这段 · " + task.count + " 版" : selection ? "只试写选区" : "接在章末 · 一份试读稿"
  return <>
    <h3>{names[task.action]} · 发送前核对</h3>
    <div className="scene-note">
      <strong>{action}</strong>
      {passage && <p className="trial-prose">{passage}</p>}
      <p>{request.prompt}</p>
    </div>
    <details className="scene-effects">
      <summary>核对本次资料 · {bundle.parts.filter(p => !p.excluded).length} 项</summary>
      {bundle.parts.filter(p => !p.excluded).map(p => <details className="scene-effects" key={p.id}>
        <summary>{p.name}</summary>
        {p.id === "working-scene" ? <>
          {task.brief && <p>最初的构想　{task.brief}</p>}
          {task.work ? <p className="trial-prose">{task.work}</p> : <p>{action}</p>}
        </> : <p>{p.text}</p>}
      </details>)}
    </details>
  </>
}

function DiscardTrial({ studio }: { studio: Cowrite }) {
  const [confirm, setConfirm] = useState(false)
  if (!confirm) return <button className="text-btn" disabled={studio.busy} onClick={() => setConfirm(true)}>放弃未存修改</button>
  return <>
    <p role="alert">放弃这次未存档的修改？已经存档的版本仍然保留。</p>
    <button className="quiet" onClick={() => setConfirm(false)}>保留修改</button>
    <button className="text-btn" disabled={studio.busy} onClick={() => {
      studio.unsaved = undefined; studio.error = ""; studio.startAnother()
    }}>确认放弃</button>
  </>
}

export function ScenePanel({ desk, enabled, provider, config, reading, back }: {
  desk: Desk; enabled: boolean; provider: string; config: () => void; reading: () => void; back: () => void
}) {
  const studio = desk.cowrite
  const { sheet, preview, job, unsaved } = studio
  const scroll = useRef<HTMLDivElement>(null)
  useEffect(() => { if (scroll.current) scroll.current.scrollTop = 0 }, [sheet?.rev, preview, !!job, studio.history?.selected.rev])
  const canSend = enabled && !studio.changed
  return <section className="scene-panel" aria-label="场景共写">
    <div className="scene-heading">
      <button className="text-btn" onClick={back}><ArrowLeft />对话</button>
      <strong>场景共写</strong>
      <small className="push" title={desk.path}>{title(desk.path)}</small>
    </div>
    <div className="scene-scroll" ref={scroll}>
      {studio.error && <p role="alert" className="error">{studio.error}</p>}
      {!desk.gate.open && <button className="locked-link" onClick={reading}><BookOpen />{desk.gate.reason}</button>}
      {!enabled && desk.gate.open && !job && !studio.history && <button className="text-btn" onClick={config}>连接 AI 服务</button>}
      {studio.question && !studio.history && <div className="scene-note"><strong>先定下这一点</strong><p>{studio.question}</p></div>}
      {unsaved ? <div className="scene-note">
        <p className="trial-prose">{unsaved.text}</p>
        <button className="quiet" onClick={() => void copy(desk, JSON.stringify(unsaved, null, 2))}>复制接续记录</button>
        <button className="text-btn" onClick={() => void studio.retrySave()} disabled={studio.busy}><RotateCcw/>重试存档</button>
        <DiscardTrial studio={studio} />
      </div> : job ? <div className="scene-note">
        <p role="status">{job.status}</p>
        <button type="button" className="quiet" onClick={() => job.controller.abort()}><Square />停止生成</button>
        {job.transfer && <HandoffPanel task={job.transfer} project={desk.book.id} onCancel={() => job.controller.abort()} />}
        <p className="trial-prose">{job.text}</p>
      </div> : preview ? <div className="scene-preview">
        <SceneScope preview={preview} />
        <p className="hint">{desk.handoff ? "生成桌面交接包" : "发送给 " + provider}
          {desk.custom && "base" in desk.custom && " · " + new URL(desk.custom.base).host + " · 可能单独计费"}</p>
        <div className="scene-actions">
          <button type="button" className="primary" disabled={!enabled || studio.busy} onClick={() => void studio.send()}>确认发送</button>
          <button type="button" className="text-btn" onClick={() => studio.clearPreview()}>返回调整</button>
        </div>
        {preview.bundle.warnings.map((note, i) => <p className="memory-warn" key={i}>{note}</p>)}
        <p className="hint">包含正文、写作要求和核读资料。不会附带其他候选或聊天记录。</p>
      </div> : studio.busy ? <p role="status">正在核对场景…</p> :
        studio.history ? <SceneHistory studio={studio} copy={text => void copy(desk, text)} /> :
        sheet ? <Trial key={sheet.rev} studio={studio} canSend={canSend} /> : <NewScene studio={studio} canSend={canSend} />}
    </div>
  </section>
}

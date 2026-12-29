import { useEffect, useRef, useState } from "react"
import { ArrowLeft, BookOpen, Check, ChevronRight, Copy, Expand, Feather, RotateCcw, Square } from "lucide-react"
import { hanCount, title, type Selection } from "../shared/types.ts"
import { confirmsScene, passageAt, sceneInstruction, sceneLimit, type Passage } from "../shared/scene.ts"
import type { Desk } from "./desk.ts"
import type { Cowrite } from "./cowrite.ts"
import { HandoffPanel } from "./Google.tsx"
import { SceneHistory, scenePhases as phases } from "./SceneHistory.tsx"
import { SceneComparison } from "./SceneComparison.tsx"
import { SceneBrief } from "./SceneBrief.tsx"
import { RoundArchive } from "./RoundArchive.tsx"
import { ExitRounds, RetryRound, RoundButtons, RoundEditor, RoundNotes, RoundPanel, RoundResume, RoundSettings } from "./RoundPanel.tsx"
import { numberedChoice, roundNumber } from "../shared/rounds.ts"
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
      const pending = studio.rounds.current?.state.pending
      const chosen = pending && numberedChoice(e.currentTarget.value)
      if (chosen && !studio.question && pending?.options[chosen] && e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
        e.preventDefault()
        void studio.rounds.choose({ op: "resolve", choice: chosen })
        return
      }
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
  const [discard, setDiscard] = useState(false)
  const setCustom = (value: string) => {
    studio.editDraft = { key, text: value }
    setText(value)
    studio.desk.refresh()
  }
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
      <b>{roundNumber(index + 1)}</b>
      <p className="trial-prose" onMouseUp={e => {
        const picked = window.getSelection()
        setFragment(picked && e.currentTarget.contains(picked.anchorNode) && e.currentTarget.contains(picked.focusNode)
          ? { index, text: picked.toString() } : undefined)
      }}>{o.text}</p>
      {edit ? <button type="button" className="text-btn"
        onClick={() => append(fragment?.index === index && fragment.text ? fragment.text : o.text)}>
        {fragment?.index === index && fragment.text ? "摘入选中文字" : "插入"}{roundNumber(index + 1)}
      </button> :
        <button type="button" className="text-btn" onClick={() => put(o.text)}>用{roundNumber(index + 1)}</button>}
    </section>)}
    {!!target.options.length && !studio.pureBlind && <details className="scene-effects">
      <summary>看各版效果与后文影响</summary>
      {target.options.map((o, i) => <p key={i}>{roundNumber(i + 1)} {o.effect}</p>)}
    </details>}
    {edit ? <>
      <textarea className="scene-instruction" ref={input} aria-label="拼合或自写" rows={5} value={custom}
        placeholder="在上面摘句，或直接写下你的版本。" maxLength={sceneLimit} onChange={e => setCustom(e.target.value)} />
      <div className="scene-actions">
        <button className="primary" disabled={!custom.trim()} onClick={() => put(custom)}>放回试读稿</button>
        <button className="text-btn" onClick={() => append(target.quote)}>插入原句</button>
        {saved !== undefined && <button className="text-btn" onClick={() => setDiscard(true)}>放弃自写</button>}
      </div>
      {discard && <div className="scene-actions" role="alert">清除刚才的手写内容？
        <button className="quiet" onClick={() => setDiscard(false)}>继续编辑</button>
        <button className="text-btn" onClick={() => {
          studio.editDraft = undefined; setText(target.options.length ? "" : target.quote)
          setDiscard(false); setEdit(!target.options.length); studio.desk.refresh()
        }}>确认清除</button>
      </div>}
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
  const writing = !!studio.editDraft?.text.trim()
  const setPicked = (target?: Passage) => {
    if (writing) { studio.desk.alert("请先放回手写内容或明确放弃。"); return }
    studio.focus = target; studio.desk.refresh()
  }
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
      if (from !== to && draft && !s.local && !writing) {
        setSelection({ from, to })
        setPicked(undefined)
      }
    }} />
  return <>
    <div className="scene-heading">
      <strong>{draft ? "试读稿" : phases[s.phase]}</strong>
      <small>第 {s.rev} 轮 · {count} 字</small>
      {!studio.temporary && <button type="button" className="text-btn push" onClick={() => void studio.openHistory(s.scene)}>历史版本</button>}
      <Icon label="放大试读" onClick={() => setLarge(true)}><Expand /></Icon>
      <Icon label="复制工作稿" onClick={() => void copy(studio.desk, s.text)}><Copy /></Icon>
    </div>
    {s.forkedFrom && <small>从第 {s.forkedFrom.rev} 轮另存的新稿</small>}
    {s.annotation?.next && <p className="scene-note">上次留给自己　{s.annotation.next}</p>}
    {studio.pureBlind && studio.chosenEffect && <details className="scene-effects">
      <summary>刚选的写法有什么影响</summary><p>{studio.chosenEffect}</p></details>}
    {s.fromRounds && <details className="scene-effects"><summary>来自第 {s.fromRounds.rev} 轮共写</summary>
      {s.fromRounds.plans.map((plan, i) => <p key={i}>已定构思　{plan}</p>)}
      {s.fromRounds.prefix && <p className="trial-prose">原样保留的前文　{s.fromRounds.prefix}</p>}
      {s.fromRounds.points?.map((point, i) => <p key={i}>原轮建议　{point}</p>)}
    </details>}
    {s.fromRounds?.prefix && <small>前 {hanCount(s.fromRounds.prefix)} 字是已选开头，只调整后面的续写。</small>}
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
      <button type="button" className="quiet" disabled={selected.from < (s.fromRounds?.prefix.length ?? 0)}
        onClick={() => choose({ ...passageAt(s.text, selected), options: [] })}>
        改选中的 {selected.to - selected.from} 字</button>
      <button className="text-btn" onClick={() => setSelection(undefined)}>取消选区</button>
    </div>}
    {draft && !focus && s.note.trim() && <p className="hint">{s.note}</p>}
    {draft && !s.local && !!s.points.length && <div className="scene-points">
      <b>可以再斟酌</b>
      {s.points.map(p => <button key={p.number} type="button" disabled={writing} aria-pressed={p === picked}
        onClick={() => choose(p)}><span>{positions[p.number - 1]}</span><span>{p.quote}</span><ChevronRight /></button>)}
    </div>}
    {focus && draft && <div className="scene-focus">
      <div className="scene-heading"><strong>{s.local ? "局部盲选" : manual ? "改这一处" : "比较写法"}</strong>
        {!s.local && <button type="button" className="text-btn push" disabled={writing} onClick={() => setPicked(undefined)}>返回整场</button>}</div>
      <PassagePicker key={s.rev + "-" + focus.from + "-" + focus.to + "-" + focus.options.length} target={focus} studio={studio}/>
      <RoundNotes studio={studio}/>
      <Direction studio={studio} placeholder="比如“这一句再冷一点”。只改这一处，其余文字保留。" />
      <div className="scene-actions">
        <BlindCount studio={studio}/>
        <button type="button" className="quiet" disabled={!canSend || !!studio.conflict || writing}
          onClick={() => void studio.prepare("blind", focus, !!s.local)}>{s.local ? "都不要，换一组" : "只盲选这一处"}</button>
      </div>
    </div>}
    {draft && !focus && <>
      <Direction studio={studio} approval placeholder={s.points.length ? "例如「第" + positions[s.points[0].number - 1] + "处改冷一点」，或输入「过」并回车。" : "给审读补充要求，或输入「过」并回车确认整场。"} />
      <RoundNotes studio={studio}/>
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
      <small>{studio.temporary ? "通过后仍是临时稿，可以复制或自行存档。" : "通过只存工作稿。送入正文审阅后，点接受才写入。"}</small>
    </>}
    {studio.audit && <div className="scene-note"><strong>审读意见</strong><p>{studio.audit}</p></div>}
    {studio.temporary && <button type="button" className="quiet" disabled={!!studio.conflict || studio.changed}
      onClick={() => void studio.persistTrial()}>存为普通试读稿</button>}
    {s.phase === "confirmed" && !studio.temporary && <>
      <p className="hint">{studio.staged ? "已送入对话，采纳情况以审阅记录为准。" : "已确认工作稿。请在正文审阅中核对写入位置。"}</p>
      <button type="button" className="primary" disabled={!!studio.conflict || studio.changed || studio.desk.readOnly || !!studio.staged}
        onClick={() => void studio.stage()}>{studio.staged ? "已送审" : "送入正文审阅"}</button>
      {!s.origin.original && !studio.staged && <div className="scene-actions">
        <button type="button" className="quiet" disabled={studio.changed || !!studio.conflict || studio.desk.readOnly}
          onClick={() => void studio.rounds.derive("continue")}>接着写下一场</button>
        <small>保留这场，接着试写。之后可以一起送审。</small>
      </div>}
    </>}
    {!studio.temporary && !studio.staged && !focus && !s.fromRounds && s.phase !== "shelved" && <details className="scene-effects">
      <summary>同一起点，换种写法</summary>
      <p>沿用原稿位置和最初的要求，逐段另写一份。不会带上这份试读稿和落选句。拼好后可点「同场盲读」。</p>
      <button className="quiet" disabled={studio.changed || !!studio.conflict || studio.desk.readOnly || !!studio.direction.trim()}
        onClick={() => void studio.rounds.derive("parallel")}>从同一起点逐段写</button>
    </details>}
    <div className="scene-actions scene-end">
      {draft && <button type="button" className="text-btn" disabled={writing} onClick={() => void studio.finish("shelved")}>搁置此稿</button>}
      <ExitRounds studio={studio} label={draft ? "场景记录" : "另起一场"} />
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

function NewScene({ studio, canSend, archive }: { studio: Cowrite; canSend: boolean; archive: (name?: string) => void }) {
  const d = studio.desk
  const [brief, setBrief] = useState(false)
  const selected = d.selected
  return <>
    <h3>先读一场，再挑细节</h3>
    <p className="hint">从章末往下写，或圈出一段手稿。先看一份连贯试读稿，最多挑三处比较。原稿不会自动改动。</p>
    <div className="scene-heading"><strong>本场要求</strong>
      <button type="button" className="text-btn push" onClick={() => setBrief(true)}>理清这一场</button>
    </div>
    {brief && <SceneBrief studio={studio} close={() => setBrief(false)}/>}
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
    <RoundButtons studio={studio} canSend={canSend}/>
    <RoundSettings studio={studio}>{!(selected && studio.useSelection) && <BlindCount studio={studio}/>}</RoundSettings>
    {studio.audit && <div className="scene-note"><strong>审读意见</strong><p>{studio.audit}</p></div>}
    {!studio.temporary && <p className="hint">发送前可核对资料。工作稿和落选版本保存在本书的 .fiction-cowrite 文件夹，换对话可以接着选。只审读不存档。</p>}
    <Resume studio={studio}/>
    <RoundResume studio={studio} archive={archive}/>
  </>
}

function SceneScope({ preview }: { preview: NonNullable<Cowrite["preview"]> }) {
  const { request, bundle } = preview
  const task = request.scene!
  const selection = request.text.slice(request.selection.from, request.selection.to)
  const range = task.range
  const passage = range ? task.work?.slice(range.from, range.to) : selection
  const action = task.action === "plan" ? "只比较构思和后果，不写正文" :
    task.action === "paragraph" ? "只给这一段的 " + task.count + " 种写法" :
    task.action === "draft" && task.sequence?.prefix ? "已选前文原样保留，只生成后文" :
    task.action === "audit" ? "只提意见，不改正文" : task.action === "blind" ?
    "只比较这段 · " + task.count + " 版" : selection ? "只试写选区" : "接在章末 · 一份试读稿"
  return <>
    <h3>{names[task.action]} · 发送前核对</h3>
    <div className="scene-note">
      <strong>{action}</strong>
      {task.clarification && <><p>先前要求　{task.clarification.request}</p><p>待确认的问题　{task.clarification.question}</p></>}
      {task.sequence?.original && <p className="trial-prose">{task.sequence.original}</p>}
      {passage && !task.sequence?.original && <p className="trial-prose">{passage}</p>}
      {!!task.sequence?.plans.length && <p>已定构思　{task.sequence.plans.join("\n")}</p>}
      {task.sequence?.prefix && <p className="trial-prose">已选前文　{task.sequence.prefix}</p>}
      <p>{task.clarification && "你的回答　"}{request.prompt}</p>
    </div>
    <details className="scene-effects">
      <summary>核对本次资料 · {bundle.parts.filter(p => !p.excluded).length} 项</summary>
      {bundle.parts.filter(p => !p.excluded).map(p => <details className="scene-effects" key={p.id}>
        <summary>{p.name}</summary>
        {p.id === "working-scene" ? <>
          {task.brief && <p>最初的构想　{task.brief}</p>}
          {task.sequence?.plans.map((plan, i) => <p key={i}>已定构思　{plan}</p>)}
          {task.sequence?.prefix && <p className="trial-prose">已选前文　{task.sequence.prefix}</p>}
          {task.sequence?.original && <p className="trial-prose">本次原段　{task.sequence.original}</p>}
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
  const [compare, setCompare] = useState(false)
  const [archive, setArchive] = useState<string>()
  const round = studio.rounds.current
  const scroll = useRef<HTMLDivElement>(null)
  useEffect(() => { if (scroll.current) scroll.current.scrollTop = 0 }, [sheet?.rev, round?.state.rev, preview, !!job, studio.history?.selected.rev])
  const canSend = enabled && !studio.changed
  return <section className="scene-panel" aria-label="场景共写">
    <div className="scene-heading">
      <button className="text-btn" onClick={back}><ArrowLeft />对话</button>
      <strong>场景共写</strong>
      <button className="text-btn push" onClick={() => setCompare(true)} disabled={studio.working || !!preview} title="两份试读稿并排看，选完再揭晓">同场盲读</button>
      <small title={desk.path}>{title(desk.path)}</small>
    </div>
    <div className="scene-scroll" ref={scroll}>
      {studio.error && <p role="alert" className="error">{studio.error}</p>}
      {studio.temporary && <p className="memory-warn">临时试写 · 请在离开前复制或存档。</p>}
      {!desk.gate.open && <button className="locked-link" onClick={reading}><BookOpen />{desk.gate.reason}</button>}
      {!enabled && desk.gate.open && !job && !studio.history && <button className="text-btn" onClick={config}>连接 AI 服务</button>}
      {studio.question && !studio.history && !preview && !job && <div className="scene-note">
        <strong>先定下这一点</strong><p>{studio.question}</p>
        <textarea rows={2} maxLength={900} className="scene-instruction" aria-label="补充回答" value={studio.reply}
          placeholder="只回答这个问题，不会选中下面的候选。"
          onChange={e => { studio.reply = e.target.value; desk.refresh() }}/>
        <div className="scene-actions">
          <button className="quiet" disabled={!canSend || !studio.reply.trim() || studio.working}
            onClick={() => void studio.replyToQuestion()}>带着回答继续</button>
          <button className="text-btn" disabled={!!studio.reply.trim() || studio.working} onClick={() => studio.clearQuestion()}>先不回答</button>
        </div>
      </div>}
      {studio.rounds.failed ? <RetryRound studio={studio} copy={value => void copy(desk, value)} /> : unsaved ? <div className="scene-note">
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
        sheet ? <Trial key={sheet.rev} studio={studio} canSend={canSend} /> :
        round ? <RoundPanel key={round.state.scene + round.state.rev} studio={studio} canSend={canSend}
          count={<BlindCount studio={studio}/>} copy={text => void copy(desk, text)} archive={() => setArchive(round.state.scene)}
          direction={<Direction studio={studio} placeholder={round.state.pending ? "输入编号回车选择，或写下想换的方向。" : "下一段想写什么？也可以直接接着写。"}/>} /> :
        studio.rounds.compose ? <RoundEditor studio={studio} /> :
        <NewScene studio={studio} canSend={canSend} archive={name => setArchive(name ?? "")} />}
    </div>
    {compare && <SceneComparison studio={studio} close={() => setCompare(false)} />}
    {archive !== undefined && <RoundArchive studio={studio} initial={archive} close={() => setArchive(undefined)}
      copy={text => void copy(desk, text)} />}
  </section>
}

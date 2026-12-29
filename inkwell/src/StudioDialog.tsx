import { useEffect, useState } from "react"
import { ArrowRight, Check, ChevronRight, CircleAlert, FileText, Plus, RefreshCw, Sparkles, X } from "lucide-react"
import { title, type Project } from "../shared/types.ts"
import type { Active, Approval, Flow, Scan } from "../shared/workbench.ts"
import { api, errorText } from "./api.ts"
import { Icon, Modal } from "./ui.tsx"
import { Diff } from "./Review.tsx"
import type { NewFile } from "../server/files.ts"
import type { Desk } from "./desk.ts"

const prompts: Record<string, string> = {
  立项: "按立项要求核对当前这份设定。保留我已确定的内容，缺少决定时先问我两三个问题。可以确定的部分请直接提出结构化替换，清理已完成的模板说明。",
  人物: "对照项目设定，完善当前人物小传。保持三个标题，补足固定设定、个性化台词，删除填写说明。不要改写已有状态日志。",
  大纲: "对照项目设定、人物与总览，只完善当前这份分集资料。严格保留表头、集号和 Markdown 格式，用结构化替换。",
  分场: "依据本集写作包拟出完整分场表。保留原表头，场号从本集第 1 场开始连续编号，每行五列。只修改当前分场表。",
  写作: "按核读过的写作包与已确认分场逐场写本集剧本。从尚未完成的下一场开始，沿用场景头、人物行、△动作和台词。不要输出校验码或读取回执。",
  审稿: "对照本集资料逐场审稿。在当前审稿单上补齐九项结论、场号依据、修改记录和待决定的问题。不要替编剧验收、不要添加日期或凭据。",
  更新前情: "只依据本集已验收净稿填写当前前情草案。四节摘要合计不超过 800 字。状态按「- 人物名：变化」，伏笔按「- 埋下 F01：内容」或「- 回收 F01」，秘密按「- S01：人物名得知」或「- S01：公开揭晓」。没有变化填无。压缩前情需要填写时提供完整版本，不要写截止集和指纹。",
  复查: "核对本集摘要与前一集的衔接，检查状态变化、伏笔和秘密。仅修正有依据的内容，保留四个标题。"
}
function actionFor(task: Active) {
  if (task.resume) return ["resume", "继续未完成的写入"]
  if (task.status === "待编剧确认") return ["show", "查看待确认版本"]
  if (["拼包", "回改"].includes(task.step)) return ["pack", "生成写作包与分场表"]
  if (task.step === "分场") return ["prepare", "预览并确认分场"]
  if (task.step === "写作" && !task.reading) return ["prepare", "核读资料，准备写作"]
  if (task.step === "写作") return ["prepare", task.strictWriter ? "提交写作验收" : "提交审稿"]
  if (task.step === "审稿") return ["prepare", "检查并提交正文验收"]
  if (["更新前情", "复查"].includes(task.step)) return ["prepare", "预览前情与状态更新"]
  return ["prepare", "提交本步验收"]
}

function ApprovalPane({ plan, confirm, cancel, busy }: {
  plan: Approval; confirm: (values: Record<string, unknown>) => void; cancel: () => void; busy: boolean
}) {
  const [selected, setSelected] = useState(0)
  const [read, setRead] = useState(new Set([0]))
  const [rules, setRules] = useState(["", "", ""])
  const [accepted, setAccepted] = useState<string[]>([])
  const writing = plan.kind === "核读写作"
  const docs = [...plan.documents.map(d => d.path), ...plan.changes.map(d => d.path)]
  const item = plan.documents[selected]
  const patch = plan.changes[selected - plan.documents.length]
  const next = docs.findIndex((_, i) => !read.has(i))
  const pick = (i: number) => { setSelected(i); setRead(new Set(read).add(i)) }
  const labels: Record<string, string> = { 核读写作: "核读完成，开始写作", 确认分场: "确认这版分场", 正文验收: "验收正文并归档",
    进入审稿: "进入审稿", 写作交接: "完成写作，交给独立审稿", 前情更新: "写入已核对的更新", 任务验收: "确认并完成任务", 确认复查: "确认复查结果" }
  return <div className="approval">
    <div className="row"><strong>{plan.kind}</strong><small className="push">本次预览 {plan.ticket.slice(0, 10)}</small></div>
    <p className="hint">{writing ? "查看完整写作包和分场表，记录本集必须遵守的三条约束。已有稿件会先备份，请逐字核实旧稿与新资料一致。" :
      plan.kind === "确认分场" ? "确认将封存当前分场表。后续变动需要再次展示。" :
      plan.details || "请核对下列稿件，任何变动都会使本次确认失效。"}</p>
    <div className="history-layout">
      <div className="snapshots">{docs.map((path, i) => <button key={i} title={path} className={selected === i ? "current" : ""} onClick={() => pick(i)}>
        {read.has(i) ? <Check /> : <FileText />}{title(path)}
        <small>{i >= plan.documents.length ? "更新对比" : path.split("/")[0]}</small>
      </button>)}</div>
      {item ? <div className="reading" key={item.path}>{item.text}</div> :
        patch && <div className="diff-scroll" key={patch.path}><Diff before={patch.before ?? ""} after={patch.after} /></div>}
    </div>
    {writing && <div className="constraints">{rules.map((s, i) => <input key={i} aria-label={"约束 " + (i + 1) + "（必填）"} maxLength={240} value={s}
      placeholder={["1 · 世界观或文风硬规则（必填）", "2 · 人物状态或禁区（必填）", "3 · 场次或伏笔要求（必填）"][i]}
      onChange={e => setRules(rules.map((v, j) => j === i ? e.target.value : v))} />)}</div>}
    {!!plan.exceptions.length && <p className="error">仍有下列硬规则例外。请逐条确认或退回修改。</p>}
    {plan.exceptions.map((e, i) => <label className="check" key={i} title={e}>
      <input type="checkbox" checked={accepted.includes(e)} onChange={() => setAccepted(accepted.includes(e) ? accepted.filter(t => t !== e) : [...accepted, e])} />
      <span>接受本次例外　{e}</span>
    </label>)}
    {(() => {
      const missingRules = writing && rules.some(s => !s.trim())
      const missingExceptions = accepted.length !== plan.exceptions.length
      if (!(next < 0 || !writing) || (!missingRules && !missingExceptions)) return null
      const reasons = [missingRules && "请先填完三条必填约束", missingExceptions && "请先勾选全部硬规则例外"].filter(Boolean)
      return <p className="hint" style={{ color: "var(--amber)", marginTop: 6 }}>{reasons.join("，")}后才能确认。</p>
    })()}
    <div className="buttons"><button className="quiet" disabled={busy} onClick={cancel}>退回修改</button>
      {next >= 0 && writing ? <button className="primary" onClick={() => pick(next)}>阅读下一份</button> :
        <button className="primary" disabled={busy || (writing && rules.some(s => !s.trim())) || accepted.length !== plan.exceptions.length}
          onClick={() => confirm({ ticket: plan.ticket, constraints: rules, exceptions: plan.exceptions.filter(e => accepted.includes(e)) })}>
          <Check />{labels[plan.kind] ?? "确认"}</button>}
    </div>
  </div>
}

export function StudioDialog({ book, desk, close, select, changed, create, backgroundBusy }: {
  book: Project; desk?: Desk; select: (path: string, prompt?: string) => void; close: () => void
  changed: (book: Project, focus?: string) => Promise<void>; create: (kind: NewFile["kind"], name?: string) => void
  backgroundBusy: boolean
}) {
  const [flow, setFlow] = useState<Flow>()
  const [tab, setTab] = useState<"active" | "queue" | "changes" | "rework" | "basis">("active")
  const [source, setSource] = useState<{ cutoff: number; docs: { path: string; text: string }[]; mirror: boolean; ticket: string }>()
  const [compact, setCompact] = useState("")
  const [compactInitial, setCompactInitial] = useState("")
  const [batch, setBatch] = useState(0)
  const [seen, setSeen] = useState(0)
  const [scan, setScan] = useState<Scan>()
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [expanded, setExpanded] = useState("")
  const [episode, setEpisode] = useState("")
  const [reason, setReason] = useState("")
  const [pendingLeave, setPendingLeave] = useState<{ kind: "close" } | { kind: "tab"; target: "active" | "queue" | "changes" | "rework" | "basis" }>()
  const run = async (action: string, extra: Record<string, unknown> = {}) => {
    if (busy) return
    setBusy(true); setError("")
    try {
      if (!["inspect", "scan", "show"].includes(action)) {
        if (backgroundBusy || desk?.running || desk?.applying) throw new Error("请等待当前请求结束或先停止生成，再切换工作步骤。")
        if (desk && !await desk.file.flush()) throw new Error("当前稿件没有保存完成，请先处理。")
      }
      const data = { project: book.id, version: flow?.version, task: flow?.active?.id, action, ...extra }
      if (action === "historySources") {
        const latest = await api<NonNullable<typeof source>>("workflow", data)
        setSource(latest); setBatch(0); setSeen(0)
        const combined = latest.docs.map(d => d.text.split("\n").slice(1).join("\n").trim()).join("\n\n")
        const seedCompact = combined.length <= 5000 ? combined : ""
        setCompact(seedCompact); setCompactInitial(seedCompact)
        setTab("basis")
        return
      }
      if (action === "scan") {
        setScan(await api<Scan>("workflow", data)); setTab("changes")
        return
      }
      const result = await api<Flow & { project: Project }>("workflow", data)
      if (action !== "inspect" && action !== "show" && action !== "runtime") await changed(result.project, result.focus)
      setFlow(result)
      if (action === "rebuild") { setCompact(""); setCompactInitial("") }
      if (action === "recheck" || action === "rework") { setEpisode(""); setReason("") }
      if (action !== "inspect" || flow) setTab("active")
      setScan(undefined)
      setPendingLeave(undefined)
    } catch (e) { setError(errorText(e)) }
    finally { setBusy(false) }
  }
  useEffect(() => { void run("inspect") }, [book.id])
  const dirty = (tab === "basis" && compact !== compactInitial) || (tab === "rework" && (!!episode.trim() || !!reason.trim()))
  const requestClose = () => {
    if (busy) return
    if (dirty) { setPendingLeave({ kind: "close" }); return }
    close()
  }
  const requestTab = (target: "active" | "queue" | "changes" | "rework" | "basis") => {
    if (busy || !flow || target === tab) return
    if (dirty) { setPendingLeave({ kind: "tab", target }); return }
    if (target === "changes") void run("scan")
    else setTab(target)
  }
  const confirmLeave = () => {
    const pending = pendingLeave
    setPendingLeave(undefined)
    if (!pending) return
    if (pending.kind === "close") close()
    else if (pending.target === "changes") void run("scan")
    else setTab(pending.target)
  }
  const active = flow?.active
  const plan = flow?.preview
  const action = active && actionFor(active)
  const next = flow?.tasks.find(t => t.id === flow.next)
  const done = flow?.tasks.filter(t => t.status === "已完成").length ?? 0
  const episodePrompt = (path: string) => {
    if (!active) return ""
    if (active.step === "审稿" && path.startsWith("正文/")) return "按照本轮审稿意见仅修改有问题的场次。保持场景头和人物设定，不要改回执。"
    return prompts[active.step] ?? "依据本阶段提示词审读必读资料，在当前报告中列出问题、具体依据和建议。编剧决定留给我填写。"
  }
  const links = (paths: string[], writable = false) => <div className="flow-files">{paths.map(path => {
    const available = book.files.includes(path)
    const creatable = path.startsWith("分集大纲/第")
    return <div className="row" key={path}>
      <button disabled={!available && !creatable} onClick={() => available ? select(path) : create("outline", /第(\d+)集/.exec(path)?.[1])}>
        {available ? <FileText /> : creatable ? <Plus /> : <FileText style={{ opacity: 0.45 }} />}{path}{!available && " · 待建"}</button>
      {writable && available && active?.status.startsWith("进行中") && <Icon className="push" label={"协作编辑 " + title(path)}
        onClick={() => select(path, episodePrompt(path))}><Sparkles /></Icon>}
    </div>
  })}</div>
  const showStarHint = !!active && active.step !== "待完成" && active.status.startsWith("进行中") && active.targets.some(path => book.files.includes(path))
  const statusColor = (status: string) => {
    if (status === "已完成") return "var(--accent-ink)"
    if (status.startsWith("进行中") || status === "待编剧确认") return "var(--accent)"
    if (status === "需复查") return "var(--amber)"
    return "var(--muted)"
  }
  const steps = active ? (active.episode ? ["拼包", "分场", "写作", "审稿", "更新前情", "待完成"] : ["立项", "人物", "大纲", "主线检查", "伏笔检查", "人物检查"]) : []
  const mappedStep = active ? (active.step === "回改" ? "拼包" : active.step === "复查" ? "更新前情" : active.step) : ""
  const currentStepIdx = steps.indexOf(mappedStep)
  const unreadBatches = source ? Math.max(0, Math.ceil(source.cutoff / 5) - (seen + 1)) : 0
  return <Modal title="剧本工作台" close={requestClose} wide>
    <div className="flow-header" aria-busy={busy || (!flow && !error)}>
      <button aria-pressed={tab === "active"} disabled={busy || !flow} onClick={() => requestTab("active")}>当前任务</button>
      <button aria-pressed={tab === "queue"} disabled={busy || !flow} onClick={() => requestTab("queue")}>进度{flow && " " + done + "/" + flow.tasks.length}</button>
      <button aria-pressed={tab === "changes"} disabled={busy || !flow} onClick={() => requestTab("changes")}>核对改动</button>
      <button aria-pressed={tab === "rework"} disabled={busy || !flow} onClick={() => requestTab("rework")}>回改与复查</button>
      <Icon className="push" label="刷新工作台" disabled={busy} onClick={() => void run("inspect")}><RefreshCw /></Icon>
    </div>
    {pendingLeave && <div className="flow-error" role="alert">
      <CircleAlert />
      <span>当前输入尚未保存，确定放弃修改并继续？</span>
      <button type="button" className="text-btn push" onClick={() => setPendingLeave(undefined)}>留在这里</button>
      <button type="button" className="quiet" style={{ color: "var(--rust)", borderColor: "var(--rust)" }} onClick={confirmLeave}>放弃修改</button>
    </div>}
    {error && <div className="flow-error" role="alert"><CircleAlert />{error}<Icon label="关闭错误" onClick={() => setError("")}><X /></Icon></div>}
    {busy && <p className="hint" role="status">正在核对本地文件…</p>}
    {tab === "active" && !plan && flow && <>
      {flow.message && <p className="flow-message">{flow.message}</p>}
      {active ? <>
        <div className="stage-line">
          {steps.map((step, i) => {
            const isDone = currentStepIdx >= 0 && i < currentStepIdx
            const isOn = i === currentStepIdx
            return <span key={step}
              className={isDone ? "done" : isOn ? "on" : ""}
              aria-current={isOn ? "step" : undefined}
              style={isDone ? { color: "var(--accent-ink)", borderColor: "var(--accent)" } : undefined}>
              {isDone ? "✓ " : ""}{step}
            </span>
          })}
        </div>
        <div className="row"><h3>{active.id}　{active.name} · {active.step}</h3><small className="push" style={{ color: statusColor(active.status), fontWeight: 500 }}>{active.status}</small></div>
        {active.reason && <p className="flow-message">{active.reason}</p>}
        <p className="hint">{active.pending ? "等待确认 · " + active.pending :
          ({ 立项: "补全项目配置、世界观与文风，移除模板说明。", 人物: "一人一份小传。填写固定设定、台词样例，状态日志先留空。",
            大纲: "先写总览、伏笔与秘密，再逐集补齐细纲。", 拼包: "按本集计划提取出场人物、前情、上一集最后一场和本集禁区。",
            分场: "核读本集写作包，按场号连续填写五列分场表。", 写作: "核读后按已确认的场次写正文，工作台自动维护回执。",
            审稿: "完成九项审读与修改记录，检查文风和读取回执，再由编剧验收。", 更新前情: "打开前情草案填写四节摘要。只在编剧确认后写入人物、伏笔、秘密和全剧前情。",
            回改: "按回改原因重新拼包并修订对应集数。", 复查: "核对本集摘要与前后衔接，确认状态、伏笔与秘密更新。"
          } as Record<string, string>)[active.step] ?? "按当前任务核对资料和产出，确认无误后提交。"}</p>
        <div className="flow-grid">
          <div><h4>本步稿件{showStarHint ? " · 点星标带入协作要求" : ""}</h4>{links(active.targets, active.step !== "待完成")}
            {active.step === "人物" && <button className="text-btn" onClick={() => create("character")}><Plus />新建人物小传</button>}</div>
          <div><h4>本步资料</h4>{links(active.sources.filter(path => book.files.includes(path) && !active.targets.includes(path)))}
            {!active.sources.length && <p className="hint">依照当前步骤核对本地资料。</p>}</div>
        </div>
        <div className="buttons flow-actions">
          {active.status === "待编剧确认" && !active.resume && <button disabled={busy} className="quiet" onClick={() => void run("cancel")}>退回修改</button>}
          {!active.pending && active.episode > 1 && ["回改", "拼包", "更新前情"].includes(active.step) && <button className="quiet" disabled={busy} onClick={() => void run("historySources")}>整理前情</button>}
          {!active.pending && ["分场", "写作", "审稿"].includes(active.step) && <button className="quiet" disabled={busy} onClick={() => void run("pack")}>重新拼包</button>}
          {!active.pending && (active.step === "审稿" || (active.step === "写作" && active.reading)) &&
            <button className="quiet" disabled={busy} onClick={() => void run("runtime")}>核对文风与回执</button>}
          {!active.pending && active.step === "审稿" && <button className="quiet" disabled={busy} onClick={() => void run("round")}>第二轮审稿</button>}
          {action && <button className="primary" disabled={busy} onClick={() => void run(action[0])}>{action[1]}<ArrowRight /></button>}
        </div>
      </> : <>
        <h3>{next ? "下一步　" + next.name : done === flow.tasks.length ? "已完成全剧任务" : "暂无可认领的任务"}</h3>
        <p className="hint">{flow.hint}</p>
        <div className="buttons">{next && <button className="primary" disabled={busy} onClick={() => void run("claim", { task: next.id })}>开始{next.name}<ArrowRight /></button>}</div>
      </>}
    </>}
    {tab === "active" && plan && <ApprovalPane key={plan.ticket} plan={plan} busy={busy}
      confirm={values => void run("confirm", values)} cancel={() => void run("cancel")} />}
    {tab === "queue" && flow && <>
      <p className="hint">{flow.hint}</p>
      <div className="tasks">{flow.tasks.map(row => <div className="task" key={row.id}>
        <button aria-expanded={expanded === row.id} onClick={() => setExpanded(expanded === row.id ? "" : row.id)}>
          <ChevronRight /><span>{row.id}　{row.name}</span>
          <span className="push" style={{ color: statusColor(row.status), fontWeight: row.status === "待做" ? 400 : 600 }}>{row.status}</span>
        </button>
        {expanded === row.id && <div className="task-files">
          <small>前置　{row.required.join("、") || "无"}</small>
          {row.note && <p>{row.note.replace(/[a-f0-9]{64}/g, code => code.slice(0, 10) + "…")}</p>}
          {!!row.episode && links(book.files.filter(f => f.split("/").length === 2 && f.includes("第" + String(row.episode).padStart(3, "0") + "集")))}
          {!row.episode && row.id === "1-1" && links(book.files.filter(f => /^(设定|文风)\//.test(f)))}
          {["待做", "需复查"].includes(row.status) && <>
            <button className="quiet" disabled={busy || !!active} onClick={() => void run("claim", { task: row.id })}>开始此任务</button>
            {!!active && <small className="hint" style={{ marginLeft: 8 }}>请先完成或退回当前任务「{active.name}」</small>}
          </>}
          {(row.status.startsWith("进行中") || row.status === "待编剧确认") && <button className="quiet" onClick={() => void run("inspect", { task: row.id })}>继续此任务</button>}
        </div>}
      </div>)}</div>
      <div className="buttons"><button className="quiet" onClick={() => select("进度.md")}>查看原进度表</button></div>
    </>}
    {tab === "changes" && scan && <>
      <p className="hint">对照上次验收的文件。确认后会记录基线，并为未升版的手动修改补升修订号。不会代替编剧验收。</p>
      <div className="tasks">{scan.changes.map(c => <div className="row item-change" key={c.path + c.type}>{c.path}<small className="push">{c.type}</small></div>)}
        {!scan.changes.length && <p>没有未核对的改动。</p>}</div>
      <div className="buttons"><button disabled={!scan.changes.length || busy || !!active?.pending} className="primary" onClick={() => void run("applyScan", { ticket: scan.ticket })}>确认已核对上述改动</button></div>
    </>}
    {tab === "basis" && source && <>
      <h3>重编截至第 {source.cutoff} 集的前情</h3>
      <p className="hint">此处只展示截止集内已核实的分集摘要，每批五集。请按批核读并撰写压缩稿。{source.mirror ? "将同时更新同一截止集的全剧前情。" : "不会覆盖较晚的全剧前情。"}保存之前会再次校验全部摘要依据。</p>
      <div className="dual">
        <div className="reading" key={batch}>{source.docs.slice(batch * 5, batch * 5 + 5).map(d => d.text).join("\n\n")}</div>
        <textarea className="prompt-text compact-history" aria-label="压缩前情正文" value={compact} maxLength={5000} onChange={e => setCompact(e.target.value)} />
      </div>
      {unreadBatches > 0 && <p className="hint" style={{ color: "var(--amber)" }}>还有 {unreadBatches} 批摘要未核读，请点「下一批」逐批看完后再保存。</p>}
      <div className="buttons">
        <button className="quiet" disabled={batch === 0} onClick={() => setBatch(batch - 1)}>上一批</button>
        <small>{batch + 1} / {Math.ceil(source.cutoff / 5)}</small>
        <button className="quiet" disabled={(batch + 1) * 5 >= source.cutoff} onClick={() => { setBatch(batch + 1); setSeen(Math.max(seen, batch + 1)) }}>下一批</button>
        <small>{compact.length} / 5000</small>
        <button className="primary" disabled={!compact.trim() || busy || unreadBatches > 0} onClick={() => void run("rebuild", { ticket: source.ticket, text: compact })}>确认核读并保存</button>
      </div>
    </>}
    {tab === "rework" && <>
      <p className="hint">对已完成的分集创建独立回改任务，或只复查摘要和状态。会写回原进度表。</p>
      <label className="field">集号<input type="number" min={1} max={999} value={episode} onChange={e => setEpisode(e.target.value)} /></label>
      <label className="field">原因<textarea required value={reason} maxLength={400} onChange={e => setReason(e.target.value)} /></label>
      <div className="buttons">
        <button className="quiet" disabled={busy || !episode || !reason.trim()} onClick={() => void run("recheck", { episode: Number(episode), reason })}>只复查状态</button>
        <button className="primary" disabled={busy || !episode || !reason.trim()} onClick={() => void run("rework", { episode: Number(episode), reason })}>新增回改任务</button>
      </div>
    </>}
  </Modal>
}

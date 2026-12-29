import type { ChangeDesc } from "@codemirror/state"
import type { ContextBundle } from "../shared/memory.ts"
import type { RequestBody, Review, Selection, Transfer } from "../shared/types.ts"
import { chapterAnchor, passageAt, replacePassage, savedSceneTarget, sceneInstruction, sceneLimit, scenePrefix,
  type Origin, type Passage, type Scene, type SceneAction, type SceneInfo, type SceneRevision, type SceneTarget, type SceneTask } from "../shared/scene.ts"
import { move } from "../shared/edits.ts"
import { api, errorText, stream } from "./api.ts"
import { sha256Hex } from "./plugins.ts"
import type { Desk } from "./desk.ts"
import { RoundClient } from "./roundClient.ts"

type Preview = { request: RequestBody; bundle: ContextBundle; key: string; retry?: boolean }
type Working = { controller: AbortController; session: string; status: string; text: string; transfer?: Transfer }
type History = { rounds: SceneRevision[]; latest: Scene; selected: Scene; text: string; hash: string }

export const scenePrompts = {
  plan: "先想清这一场要发生什么，列出可选方向和各自对后文的影响。",
  paragraph: "只写接下来的一段，保留人物所知和已定前文，给几种能接上的写法。",
  draft: "顺着本章写到一个自然的场景终点，保留人物的口气和留白。",
  blind: "只改这段，保留原意、视角和已知事实，试几种不同的落笔方式。",
  audit: "请读完整场，指出最影响阅读的衔接和节奏问题，只给意见。"
}

// One local workspace per open chapter. It survives a conversation switch, but
// no model sees a previous conversation, unchosen options or the archive itself.
export class Cowrite {
  desk: Desk
  readonly rounds = new RoundClient(this)
  temporary = false
  pureBlind = false
  chosenEffect = ""
  open = false
  busy = false
  closed = false
  job?: Working
  preview?: Preview
  sheet?: Scene
  history?: History
  list: SceneInfo[] = []
  error = ""
  audit = ""
  question = ""
  reply = ""
  private followUp?: { request: string; task: SceneTask; selection: Selection; hash: string; retry?: boolean }
  direction = ""
  focus?: Passage
  editDraft?: { key: string; text: string }
  count = 4
  useSelection = false
  private anchor?: Review
  unsaved?: Scene
  constructor(desk: Desk) { this.desk = desk }

  get available() { return this.desk.mode === "novel" && !this.desk.book.studio && this.desk.gate.stage === "小说正文" }
  get conflict() { return this.anchor?.state === "conflict" || this.desk.file.conflict }
  get working() { return this.busy || !!this.job }
  get changed() {
    const origin = this.sheet?.origin ?? this.rounds.current?.meta.origin
    return !!origin && origin.identity !== this.desk.gate.identity
  }
  get unfiled() {
    return !!(this.unsaved || this.rounds.dirty || this.editDraft?.text.trim() ||
      (!this.job && (this.direction.trim() || this.reply.trim())) ||
      (this.temporary && (this.sheet || this.rounds.current || this.job)))
  }
  get staged() { return this.sheet && this.desk.entries.some(e => e.id === this.sheet?.scene) }

  private update() { if (!this.closed) this.desk.refresh() }
  private archive<T>(payload: Record<string, unknown>) {
    return api<T>("cowrite", { ...this.desk.file.ref, ...payload })
  }
  async run(operation: () => Promise<void>) {
    if (this.working || this.closed) return
    this.busy = true
    this.error = ""
    this.update()
    try { await operation() }
    catch (e) { this.error = this.job?.controller.signal.aborted ? "已停止。本轮内容未替换原稿。" : errorText(e) }
    finally { this.busy = false; this.job = undefined; this.update() }
  }

  change(desc: ChangeDesc) {
    if (this.anchor?.state === "pending") this.anchor = move(this.anchor, desc)
  }
  close() { this.closed = true; this.job?.controller.abort() }
  clearPreview() { this.preview = undefined; this.update() }
  clearQuestion() {
    this.reply = this.question = ""
    this.followUp = undefined
    this.update()
  }
  replyToQuestion() {
    const prior = this.followUp
    if (!prior || !this.reply.trim()) return
    return this.prepare(prior.task.action, prior.task.range, prior.retry, true)
  }

  async validateSources(s: Pick<Scene, "origin" | "references">) {
    const sources = s.references ?? s.origin.refs
    if (this.desk.referencesBusy(sources.map(r => r.path))) throw new Error("请先保存改动中的参考资料。")
    const status = await api<{valid: boolean}>("memory", { ...this.desk.file.ref, action: "check", sources, revision: s.origin.memoryRevision })
    if (!status.valid) throw new Error("这场的参考资料或作者决定已更新。请保留原稿，按新资料另起一场。")
  }

  show() {
    this.open = true
    if (!this.sheet && !this.rounds.current && !this.rounds.compose && !this.direction)
      this.useSelection = !!this.desk.selected && this.desk.selectionShared
    this.update()
    if (!this.sheet && !this.rounds.current && !this.unsaved && !this.history) void this.refreshList()
  }
  refreshList() {
    return this.run(async () => {
      const [scenes] = await Promise.all([this.archive<SceneInfo[]>({ op: "list" }), this.rounds.refresh()])
      this.list = scenes
    })
  }
  startAnother() {
    if (this.working || this.unsaved) return
    this.sheet = this.anchor = this.preview = this.focus = this.editDraft = this.history = undefined
    this.rounds.reset()
    this.temporary = false
    this.chosenEffect = this.audit = this.direction = this.reply = this.question = this.error = ""
    this.followUp = undefined
    this.useSelection = false
    void this.refreshList()
  }
  resume(scene: string) {
    return this.run(async () => {
      if (this.unfiled) throw new Error("请先处理未保存的输入，或清空本场要求。")
      const sheet = await this.archive<Scene>({ op: "read", scene })
      const text = this.desk.file.text
      this.useSheet(sheet, text, await sha256Hex(text))
    })
  }
  restoreAnchor(sheet: Pick<Scene, "origin" | "position">, scene: string, text: string, hash: string) {
    this.sheet = this.focus = this.history = this.preview = this.editDraft = undefined
    this.chosenEffect = ""
    this.reply = this.question = ""
    this.followUp = undefined
    const located = { ...sheet.origin, ...sheet.position }
    this.anchor = chapterAnchor({ text, version: scene, selection: located }, located)
    if (sheet.position?.conflict || located.hash !== hash || text !== this.desk.file.text) this.anchor.state = "conflict"
  }
  private useSheet(sheet: Scene, text: string, hash: string) {
    this.temporary = false
    this.restoreAnchor(sheet, sheet.scene, text, hash)
    this.rounds.reset()
    this.sheet = sheet
    this.focus = this.editDraft = this.history = this.preview = undefined
    this.audit = this.direction = this.question = ""
  }

  // Looking back must never replace the open sheet or its live CodeMirror anchor.
  openHistory(scene: string) {
    return this.run(async () => {
      if (this.unsaved) return
      const rounds = await this.archive<SceneRevision[]>({ op: "history", scene })
      const first = rounds.find(r => !r.unavailable)
      if (!first || first.unavailable) throw new Error("这场没有可读取的试读稿。请核对存档。")
      const latest = await this.archive<Scene>({ op: "read", scene, rev: first.rev, stamp: first.stamp })
      const text = this.desk.file.text
      this.history = { rounds, latest, selected: latest, text, hash: await sha256Hex(text) }
    })
  }
  viewRound(rev: number) {
    return this.run(async () => {
      const h = this.history
      const round = h?.rounds.find(item => item.rev === rev)
      if (!h || !round || round.unavailable) return
      h.selected = rev === h.latest.rev ? h.latest :
        await this.archive<Scene>({ op: "read", scene: h.latest.scene, rev, stamp: round.stamp })
    })
  }
  closeHistory() {
    if (this.working) return
    this.history = undefined
    this.error = ""
    this.update()
  }
  get historyTarget(): SceneTarget | undefined {
    const h = this.history
    if (!h) return
    const { text } = this.desk.file
    const saved = !this.conflict && h.text === text && savedSceneTarget(h.selected, text, h.hash)
    if (saved) return saved
    const original = h.selected.origin.original
    if (!original) return { from: text.length, to: text.length, kind: "end" }
    const { from, to } = this.desk.view.state.selection.main
    if (text.slice(from, to) === original) return { from, to, kind: "selection" }
  }
  get forkIssue() {
    const sheet = this.history?.selected
    const d = this.desk
    if (!sheet || this.unsaved || !this.available || d.readOnly || sheet.origin.identity !== d.gate.identity)
      return "必读资料或写作规则有变化。仍可查看和复制旧版。"
    if (d.file.conflict) return "请先处理正文的版本冲突。"
    if (d.file.dirty || d.file.saving || d.applying || d.view.composing) return "等正文保存后再另存。"
    const sources = sheet.references ?? sheet.origin.refs
    if (d.referencesBusy([...d.gate.docs.map(r => r.path), ...sources.map(r => r.path)])) return "请先保存改动中的参考资料。"
    return ""
  }
  forkRound(target: SceneTarget) {
    return this.run(async () => {
      const h = this.history
      const round = h?.rounds.find(r => r.rev === h.selected.rev)
      if (!h || !round || round.unavailable) return
      const text = this.desk.file.text
      const hash = await sha256Hex(text)
      const live = this.historyTarget
      if (this.closed || this.forkIssue || this.desk.file.text !== text || !live ||
          live.kind !== target.kind || live.from !== target.from || live.to !== target.to)
        throw new Error(this.forkIssue || "正文或选区有变化，请重新核对。")
      const next = await this.archive<Scene>({ op: "fork", scene: h.selected.scene,
        rev: round.rev, stamp: round.stamp, head: h.rounds[0].rev, target: { ...target, hash } })
      if (!this.closed) this.useSheet(next, text, hash)
    })
  }

  async currentPosition(origin: Origin) {
    const target = this.anchor
    if (!target) return
    const text = this.desk.file.text
    const { from, to } = target
    const conflict = target.state !== "pending" || this.desk.file.conflict || text.slice(from, to) !== origin.original
    return { from, to, conflict: !!conflict, hash: await sha256Hex(text) }
  }

  async manualOrigin() {
    const d = this.desk
    if (!this.available || d.readOnly || d.file.conflict || d.view.compositionStarted)
      throw new Error("请先核对本章资料并完成输入。")
    const text = d.file.text, sel = d.view.state.selection.main
    const { from, to } = this.useSelection && !sel.empty ? sel : { from: text.length, to: text.length }
    if (to - from > sceneLimit) throw new Error("选区超过 1.6 万字符，请缩小范围。")
    if (from !== to) passageAt(text, { from, to })
    const hash = await sha256Hex(text)
    if (text !== d.file.text) throw new Error("正文已更改，请重新核对选区。")
    const origin: Origin = { from, to, original: text.slice(from, to), prefix: from === to ? scenePrefix(text) : "",
      identity: d.gate.identity, hash, refs: [] }
    this.anchor = chapterAnchor({ text, selection: { from, to }, version: hash }, origin)
    return origin
  }

  async save(next: Scene) {
    try {
      // An author's explanation belongs only to the round being saved.
      const feedback = this.rounds.feedback.trim() ? this.rounds.feedback : undefined
      const reminder = this.rounds.reminder.trim() ? this.rounds.reminder : undefined
      next = { ...next, annotation: feedback || reminder ? { feedback, next: reminder } : undefined }
      // Save the mapped selection and the corresponding document fingerprint
      // together. Edits elsewhere during generation need not invalidate a resume.
      const position = await this.currentPosition(next.origin)
      if (position) next = { ...next, position }
      const saved = this.temporary ? { ...next, scene: "临时试读", rev: next.rev + 1 } :
        await this.archive<Scene>({ op: "save", sheet: next })
      this.sheet = saved
      this.chosenEffect = ""
      this.rounds.reset()
      this.focus = this.editDraft = undefined
      this.unsaved = undefined
      this.preview = undefined
      this.audit = this.question = this.reply = ""
      this.followUp = undefined
    } catch (err) {
      this.unsaved = next
      throw new Error("这一版尚未存档，可复制接续记录。" + errorText(err))
    }
  }
  retrySave() { return this.run(async () => { if (this.unsaved) await this.save(this.unsaved) }) }
  persistTrial() {
    return this.run(async () => {
      if (!this.sheet || !this.temporary || this.changed || this.conflict) return
      if (this.editDraft?.text.trim()) throw new Error("手写句子还没有放回试读稿。")
      await this.validateSources(this.sheet)
      this.temporary = false
      await this.save({ ...this.sheet, scene: "", rev: 0, phase: "draft" })
    })
  }
  choose(target: Passage, text: string, approve = false) {
    return this.run(async () => {
      if (this.sheet) {
        if (this.editDraft?.text.trim() && this.editDraft.text !== text) throw new Error("请先放回手写内容或明确放弃。")
        if (this.reply.trim()) throw new Error("请先核对还没发出的补充回答。")
        const number = target.options.findIndex(o => o.text === text) + 1
        const choice: Scene["choice"] = { at: target.quote, action: number ? "replace" :
          text === target.quote ? "keep" : !text ? "delete" : "compose", ...(number ? { number } : {}) }
        await this.save({ ...replacePassage(this.sheet, target, text), choice })
        this.chosenEffect = target.options[number - 1]?.effect ?? ""
        this.direction = ""
        if (approve && !this.conflict && !this.changed) await this.save({ ...this.sheet, phase: "confirmed" })
      }
    })
  }
  followInstruction() {
    const cmd = sceneInstruction(this.direction)
    const point = this.sheet?.points.find(p => p.number === cmd?.point)
    if (!cmd || !point || this.sheet?.local) return
    if (cmd.kind === "pick") {
      const option = point.options[cmd.option - 1]
      if (option) void this.choose(point, option.text, cmd.approve)
    } else {
      this.focus = point
      this.direction = cmd.prompt
      void this.prepare("blind", point)
    }
  }
  finish(phase: "confirmed" | "shelved") {
    return this.run(async () => {
      const s = this.sheet
      if (!s || this.unsaved || s.phase !== "draft" || (phase === "confirmed" && (s.local || this.conflict || this.changed))) return
      if (this.editDraft?.text.trim() || this.reply.trim()) throw new Error("请先处理手写内容或补充回答。")
      await this.save({ ...s, phase, local: undefined })
      this.direction = ""
    })
  }

  stage() {
    return this.run(async () => {
      const s = this.sheet
      if (!s || s.phase !== "confirmed" || this.staged || this.unsaved || this.changed || this.temporary || !this.anchor) return
      const current = await this.archive<Scene>({ op: "read", scene: s.scene })
      if (current.rev !== s.rev || current.text !== s.text) throw new Error("工作稿已改变，请重新打开。")
      if (this.closed || this.conflict || this.desk.readOnly || this.desk.applying) throw new Error("稿本有变化。请保留两版并手动核对。")
      const text = s.origin.prefix + s.text
      if (text === s.origin.original) throw new Error("工作稿与原文相同，无需写入。")
      this.desk.stageScene(s, { ...this.anchor, replacement: text, note: "作者已确认工作稿。点「接受」才会写入正文。" })
      // The local range used for positioning is now marked by the review. Do
      // not open the chat's “send selection” popover over its Accept button.
      const selection = this.desk.view.state.selection.main
      if ((s.forkedFrom || s.fromRounds) && !selection.empty && !this.desk.selectionShared &&
          selection.from === this.anchor.from && selection.to === this.anchor.to) this.desk.clearSelection()
      else if (!selection.empty && !this.desk.selectionShared) this.desk.quietSelection = true
      this.open = false
    })
  }

  prepare(action: SceneAction, range?: Selection, retry = false, answering = false) {
    return this.run(async () => {
      const d = this.desk, s = this.sheet
      const round = this.rounds.current
      if (this.editDraft?.text.trim()) throw new Error("请先放回手写内容或明确放弃。")
      if (!answering && this.reply.trim()) throw new Error("请先核对还没发出的补充回答。")
      const follow = answering ? this.followUp : undefined
      if (!this.available || !d.gate.open || this.changed || d.file.conflict || this.unsaved || this.rounds.failed ||
          (this.conflict && action !== "audit" && (round || s))) throw new Error("请先核对正文、存档和必读资料。")
      const req = d.sceneRequest((follow ? this.reply.trim() : this.direction.trim()) ||
        (action === "draft" && this.useSelection && !round && d.selected ? "保住手稿里的画面、原意和人称，只试写选中的内容。" : scenePrompts[action]))
      const sel = d.view.state.selection.main
      req.selection = follow ? follow.selection : this.useSelection && !s && !round && !sel.empty ? { from: sel.from, to: sel.to }
        : (s || round) && this.anchor && !this.conflict ? { from: this.anchor.from, to: this.anchor.to }
        : { from: req.text.length, to: req.text.length }
      if (req.selection.to - req.selection.from > sceneLimit) throw new Error("选区超过 1.6 万字符，请选一场或一段。")
      const selected = req.text.slice(req.selection.from, req.selection.to)
      const task: SceneTask = { action, brief: s?.brief ?? round?.state.brief }
      if (s?.fromRounds) task.sequence = { plans: s.fromRounds.plans, prefix: "" }
      else if (!s) task.sequence = this.rounds.sequence(action, selected)
      if (action === "plan" || action === "paragraph") {
        task.count = this.count
        if (retry && !follow) req.prompt += "\n这轮没有合适的选择。请换一种思路，避免只改几个词。"
      }
      if (action === "blind") {
        const work = s?.text ?? req.text.slice(req.selection.from, req.selection.to)
        if (!work.trim()) throw new Error("请先选择想比较的文字。")
        const target = range ?? { from: 0, to: work.length }
        if (s?.fromRounds && target.from < s.fromRounds.prefix.length) throw new Error("不能重写已选前文。请只选续写部分。")
        passageAt(work, target)
        task.work = work
        task.range = { from: target.from, to: target.to }
        task.count = this.count
        if (retry && !follow) req.prompt += "\n上一组均未采用，请从另一个观察角度或句式切入，不要只换同义词。"
      }
      if (action === "audit" && s) task.work = s.text
      if (action === "audit" && round) task.work = this.rounds.body?.assembled || undefined
      if (follow && (follow.hash !== await sha256Hex(req.text) || !this.question || !this.reply.trim()))
        throw new Error("正文或原问题有变化，请核对后重新提问。")
      req.scene = follow ? { ...follow.task, clarification: { request: follow.request, question: this.question } } : task
      const key = d.key
      if (round) await this.rounds.check()
      const bundle = await api<ContextBundle>("memory", { project: d.book.id, action: "context", ask: req })
      if (key !== d.key || req.conversation !== d.conversation) throw new Error("对话已切换，请重新核对。")
      if (bundle.requests !== 1) throw new Error("请缩小范围，场景共写一次只处理一场。")
      if (d.referencesBusy([...d.gate.docs.map(r => r.path), ...bundle.trace.map(r => r.path)]))
        throw new Error("有参考稿正在修改，请先保存后再试。")
      if (s) await this.validateSources(s)
      this.preview = { request: req, bundle, key, retry }
    })
  }

  send() {
    return this.run(async () => {
      const d = this.desk, preview = this.preview
      if (!preview || d.job || !d.gate.open || this.changed) return
      this.preview = undefined
      const { request, bundle, key, retry } = preview
      const task = request.scene!
      const refs = [...d.gate.docs.map(r => r.path), ...bundle.trace.map(r => r.path)]
      if (this.rounds.current) await this.rounds.check()
      if (this.sheet) await this.validateSources(this.sheet)
      if (key !== d.key || request.conversation !== d.conversation || request.text !== d.file.text ||
          request.gate !== d.gate.identity || d.file.conflict || request.role !== d.session.role || d.referencesBusy(refs))
        throw new Error("正文、对话或规则已变，请重新核对后发送。")
      if ((this.sheet || this.rounds.current) && task.action !== "audit" && this.conflict) throw new Error("原稿定位已变化，请先核对两版。")
      const controller = new AbortController()
      const job: Working = { controller, session: d.conversation, status: "正在准备…", text: "" }
      this.job = job
      this.update()
      const req = { ...request, context: { ...request.context, preview: bundle.stamp } }
      if (d.custom) {
        if ("route" in d.custom) req.google = { model: d.custom.model, confirmed: true }
        else req.custom = d.custom
      }
      const { from, to } = req.selection
      const origin: Origin = { from, to, original: req.text.slice(from, to), hash: bundle.currentHash,
        identity: d.gate.identity, refs: bundle.trace, memoryRevision: bundle.memoryRevision,
        prefix: from === to ? scenePrefix(req.text) : "" }
      if (!this.sheet && !this.rounds.current && task.action !== "audit") this.anchor = chapterAnchor(req, origin)
      const { answer } = await stream(req, controller.signal, event => {
        if (event.type === "status") job.status = event.message
        if (event.type === "preview" && (task.action === "draft" || task.action === "audit")) job.text = event.reply
        if (event.type === "handoff") job.transfer = event
        this.update()
      })
      controller.signal.throwIfAborted()
      if (this.closed) return
      if (answer.version !== req.version || !answer.scene || d.referencesBusy(refs))
        throw new Error("回复版本或参考资料已变，没有使用过期结果。请重新核对。")
      const result = answer.scene
      if (result.question) {
        this.question = result.question
        this.followUp = { request: task.clarification?.request ?? request.prompt, task, selection: request.selection, hash: bundle.currentHash, retry }
        this.direction = this.reply = ""
        return
      }
      const brief = task.clarification ? [task.clarification.request, request.prompt].join("\n") : request.prompt
      if (task.action === "audit") { this.audit = result.note; this.direction = ""; this.clearQuestion(); return }
      if (task.action === "plan" || task.action === "paragraph") {
        const first = !this.rounds.current
        await this.rounds.commit({
          start: first ? { origin, brief: task.clarification ? brief : this.direction.trim() || (task.action === "plan" ? "本场构思" : "逐段共写") } : undefined,
          change: { op: "offer", kind: task.action === "plan" ? "plan" : "prose",
            focus: this.direction.trim() || scenePrompts[task.action], options: result.options, retry },
          references: bundle.trace, memoryRevision: bundle.memoryRevision
        })
        return
      }
      if (this.rounds.current && task.action === "draft") {
        await this.rounds.trial(result, bundle.trace, bundle.memoryRevision)
        return
      }
      const next: Scene = this.sheet ?? { scene: "", rev: 0, origin, phase: "draft",
        brief, text: result.text || task.work!, points: result.points, note: result.note }
      if (task.action === "blind") {
        const target = passageAt(next.text, task.range!)
        const old = new Set(next.local?.options.map(o => o.text.trim()))
        const options = result.options.filter(o => !old.has(o.text.trim()))
        if (options.length < 2) throw new Error("新写法与上一组重复，已保留原组选项。可以说说想换个什么角度。")
        const refs = new Map((next.references ?? next.origin.refs).map(r => [r.path, r]))
        for (const item of bundle.trace) refs.set(item.path, item)
        await this.save({ ...next, references: [...refs.values()], local: { ...target, options } })
      } else await this.save(next)
      this.direction = ""
    })
  }
}

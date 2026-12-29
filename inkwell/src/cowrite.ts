import type { ChangeDesc } from "@codemirror/state"
import type { ContextBundle } from "../shared/memory.ts"
import type { RequestBody, Review, Selection, Transfer } from "../shared/types.ts"
import { chapterAnchor, passageAt, replacePassage, sceneInstruction, sceneLimit, scenePrefix,
  type Origin, type Passage, type Scene, type SceneAction, type SceneInfo, type SceneTask } from "../shared/scene.ts"
import { move } from "../shared/edits.ts"
import { api, errorText, stream } from "./api.ts"
import { sha256Hex } from "./plugins.ts"
import type { Desk } from "./desk.ts"

type Preview = { request: RequestBody; bundle: ContextBundle; key: string }
type Working = { controller: AbortController; session: string; status: string; text: string; transfer?: Transfer }

export const scenePrompts = {
  draft: "顺着本章写到一个自然的场景终点，保留人物的口气和留白。",
  blind: "只改这段，保留原意、视角和已知事实，试几种不同的落笔方式。",
  audit: "请读完整场，指出最影响阅读的衔接和节奏问题，只给意见。"
}

// One local workspace per open chapter. It survives a conversation switch, but
// no model sees a previous conversation, unchosen options or the archive itself.
export class Cowrite {
  desk: Desk
  open = false
  busy = false
  closed = false
  job?: Working
  preview?: Preview
  sheet?: Scene
  list: SceneInfo[] = []
  error = ""
  audit = ""
  question = ""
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
  get changed() { return !!this.sheet && this.sheet.origin.identity !== this.desk.gate.identity }
  get staged() { return this.sheet && this.desk.entries.some(e => e.id === this.sheet?.scene) }

  private update() { if (!this.closed) this.desk.refresh() }
  private archive<T>(payload: Record<string, unknown>) {
    return api<T>("cowrite", { ...this.desk.file.ref, ...payload })
  }
  private async run(operation: () => Promise<void>) {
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

  show() {
    this.open = true
    this.useSelection = !!this.desk.selected && this.desk.selectionShared
    this.update()
    if (!this.sheet && !this.unsaved) void this.refreshList()
  }
  refreshList() {
    return this.run(async () => {
      this.list = await this.archive<SceneInfo[]>({ op: "list" })
    })
  }
  startAnother() {
    if (this.working || this.unsaved) return
    this.sheet = this.anchor = this.preview = this.focus = this.editDraft = undefined
    this.audit = this.direction = this.question = this.error = ""
    this.useSelection = false
    void this.refreshList()
  }
  resume(scene: string) {
    return this.run(async () => {
      const sheet = await this.archive<Scene>({ op: "read", scene })
      const text = this.desk.file.text
      const digest = await sha256Hex(text)
      const located = { ...sheet.origin, ...sheet.position }
      this.anchor = chapterAnchor({ text, version: sheet.scene, selection: located }, located)
      if (sheet.position?.conflict || digest !== located.hash || text !== this.desk.file.text) this.anchor.state = "conflict"
      this.sheet = sheet
      this.focus = this.editDraft = undefined
      this.audit = this.direction = this.question = ""
      this.preview = undefined
    })
  }

  private async save(next: Scene) {
    try {
      // Save the mapped selection and the corresponding document fingerprint
      // together. Edits elsewhere during generation need not invalidate a resume.
      const target = this.anchor
      if (target) {
        const text = this.desk.file.text
        const { from, to } = target
        const conflict = target.state !== "pending" || this.desk.file.conflict || text.slice(from, to) !== next.origin.original
        next = { ...next, position: { from, to, conflict: !!conflict, hash: await sha256Hex(text) } }
      }
      const saved = await this.archive<Scene>({ op: "save", sheet: next })
      this.sheet = saved
      this.focus = this.editDraft = undefined
      this.unsaved = undefined
      this.preview = undefined
      this.audit = this.question = ""
    } catch (err) {
      this.unsaved = next
      throw new Error("这一版尚未存档，可复制接续记录。" + errorText(err))
    }
  }
  retrySave() { return this.run(async () => { if (this.unsaved) await this.save(this.unsaved) }) }
  choose(target: Passage, text: string, approve = false) {
    return this.run(async () => {
      if (this.sheet) {
        const number = target.options.findIndex(o => o.text === text) + 1
        const choice: Scene["choice"] = { at: target.quote, action: number ? "replace" :
          text === target.quote ? "keep" : !text ? "delete" : "compose", ...(number ? { number } : {}) }
        await this.save({ ...replacePassage(this.sheet, target, text), choice })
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
      await this.save({ ...s, phase, local: undefined })
      this.direction = ""
    })
  }

  stage() {
    return this.run(async () => {
      const s = this.sheet
      if (!s || s.phase !== "confirmed" || this.staged || this.unsaved || this.changed || !this.anchor) return
      const current = await this.archive<Scene>({ op: "read", scene: s.scene })
      if (current.rev !== s.rev || current.text !== s.text) throw new Error("工作稿已改变，请重新打开。")
      if (this.closed || this.conflict || this.desk.readOnly || this.desk.applying) throw new Error("稿本有变化。请保留两版并手动核对。")
      const text = s.origin.prefix + s.text
      if (text === s.origin.original) throw new Error("工作稿与原文相同，无需写入。")
      this.desk.stageScene(s, { ...this.anchor, replacement: text, note: "作者已确认工作稿。点「接受」才会写入正文。" })
      this.open = false
    })
  }

  prepare(action: SceneAction, range?: Selection, retry = false) {
    return this.run(async () => {
      const d = this.desk, s = this.sheet
      if (!this.available || !d.gate.open || this.changed || d.file.conflict || this.unsaved) throw new Error("请先核对正文、存档和必读资料。")
      const req = d.sceneRequest(this.direction.trim() ||
        (action === "draft" && this.useSelection && d.selected ? "保住手稿里的画面、原意和人称，只试写选中的内容。" : scenePrompts[action]))
      const sel = d.view.state.selection.main
      req.selection = this.useSelection && !s && !sel.empty ? { from: sel.from, to: sel.to }
        : s && this.anchor && !this.conflict ? { from: this.anchor.from, to: this.anchor.to }
        : { from: req.text.length, to: req.text.length }
      if (req.selection.to - req.selection.from > sceneLimit) throw new Error("选区超过 1.6 万字符，请选一场或一段。")
      const task: SceneTask = { action, brief: s?.brief }
      if (action === "blind") {
        const work = s?.text ?? req.text.slice(req.selection.from, req.selection.to)
        if (!work.trim()) throw new Error("请先选择想比较的文字。")
        const target = range ?? { from: 0, to: work.length }
        passageAt(work, target)
        task.work = work
        task.range = { from: target.from, to: target.to }
        task.count = this.count
        if (retry) req.prompt += "\n上一组均未采用，请从另一个观察角度或句式切入，不要只换同义词。"
      }
      if (action === "audit" && s) task.work = s.text
      req.scene = task
      const key = d.key
      const bundle = await api<ContextBundle>("memory", { project: d.book.id, action: "context", ask: req })
      if (key !== d.key || req.conversation !== d.conversation) throw new Error("对话已切换，请重新核对。")
      if (bundle.requests !== 1) throw new Error("请缩小范围，场景共写一次只处理一场。")
      if (d.referencesBusy([...d.gate.docs.map(r => r.path), ...bundle.trace.map(r => r.path)]))
        throw new Error("有参考稿正在修改，请先保存后再试。")
      if (s && action === "blind") {
        const prior = s.references ?? s.origin.refs
        const status = await api<{valid: boolean}>("memory", { ...d.file.ref, action: "check", sources: prior, revision: s.origin.memoryRevision })
        if (!status.valid) throw new Error("这场的参考资料或作者决定已更新。请保留原稿，按新资料另起一场。")
      }
      this.preview = { request: req, bundle, key }
    })
  }

  send() {
    return this.run(async () => {
      const d = this.desk, preview = this.preview
      if (!preview || d.job || !d.gate.open || this.changed) return
      this.preview = undefined
      const { request, bundle, key } = preview
      const task = request.scene!
      const refs = [...d.gate.docs.map(r => r.path), ...bundle.trace.map(r => r.path)]
      if (key !== d.key || request.conversation !== d.conversation || request.text !== d.file.text ||
          request.gate !== d.gate.identity || d.file.conflict || request.role !== d.session.role || d.referencesBusy(refs))
        throw new Error("正文、对话或规则已变，请重新核对后发送。")
      if (this.sheet && task.action !== "audit" && this.conflict) throw new Error("原稿定位已变化，请先核对两版。")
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
      if (!this.sheet && task.action !== "audit") this.anchor = chapterAnchor(req, origin)
      const { answer } = await stream(req, controller.signal, event => {
        if (event.type === "status") job.status = event.message
        if (event.type === "preview" && task.action !== "blind") job.text = event.reply
        if (event.type === "handoff") job.transfer = event
        this.update()
      })
      controller.signal.throwIfAborted()
      if (this.closed) return
      if (answer.version !== req.version || !answer.scene || d.referencesBusy(refs))
        throw new Error("回复版本或参考资料已变，没有使用过期结果。请重新核对。")
      const result = answer.scene
      if (result.question) { this.question = result.question; return }
      if (task.action === "audit") { this.audit = result.note; return }
      const next: Scene = this.sheet ?? { scene: "", rev: 0, origin, phase: "draft",
        brief: request.prompt, text: result.text || task.work!, points: result.points, note: result.note }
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

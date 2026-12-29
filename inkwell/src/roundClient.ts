import { advanceRound, roundText, sourceOf, trialFromRounds,
  type RoundKind, type RoundMeta, type RoundOperation, type RoundRecord,
  type RoundSummary, type SkillState } from "../shared/rounds.ts"
import { sceneLimit, type Origin, type SceneResult, type SceneTask } from "../shared/scene.ts"
import type { Selection } from "../shared/types.ts"
import type { Cowrite } from "./cowrite.ts"
import { api, errorText } from "./api.ts"
import { sha256Hex } from "./plugins.ts"

type BoundRound = RoundRecord & { meta: RoundMeta }
type Beginning = { origin: Origin; brief: string }
type PendingWrite = { change: RoundOperation; start?: Beginning; references?: Origin["refs"]; memoryRevision?: string }

// The branch outlives a chat tab. There is no background generation, and
// feedback, rejected candidates and pending options have no path to the model.
export class RoundClient {
  studio: Cowrite
  current?: BoundRound
  list: RoundSummary[] = []
  compose?: { kind: RoundKind; text: string; merge: boolean; origin?: Origin }
  feedback = ""
  reminder = ""
  lastEffect = ""
  failed?: PendingWrite
  constructor(studio: Cowrite) { this.studio = studio }

  get desk() { return this.studio.desk }
  get dirty() { return !!(this.compose?.text || this.feedback || this.reminder || this.failed) }
  get body() {
    if (this.current) return roundText(this.current.state, this.current.meta)
  }
  reset() {
    this.current = this.compose = this.failed = undefined
    this.feedback = this.reminder = this.lastEffect = ""
  }
  call<T>(request: Record<string, unknown>) {
    return api<T>("cowrite-rounds", { ...this.desk.file.ref, ...request })
  }
  async refresh() { this.list = await this.call<RoundSummary[]>({ op: "list" }) }
  async check() {
    const c = this.current
    if (!c) return
    const refs = c.meta.references ?? c.meta.origin.refs
    if (this.desk.referencesBusy(refs.map(r => r.path))) throw new Error("请先保存改动中的参考资料。")
    if (this.studio.temporary) await this.studio.validateSources(c.meta)
    else await this.call({ op: "check", ref: sourceOf(c) })
  }
  async open(record: RoundRecord) {
    if (!record.meta) throw new Error("该场景需要先核对接续位置。请从「接续存档」打开。")
    const { state, meta } = record
    roundText(state, meta)
    const text = this.desk.file.text
    const hash = await sha256Hex(text)
    if (this.studio.closed) return
    this.reset()
    this.studio.temporary = false
    this.studio.restoreAnchor(meta, state.scene, text, hash)
    this.current = { ...record, meta }
    this.studio.direction = this.studio.question = this.studio.audit = ""
    this.studio.useSelection = false
    this.desk.refresh()
  }
  resume(scene: string) {
    return this.studio.run(async () => {
      if (this.studio.unfiled) throw new Error("请先处理未保存的输入，或清空本场要求。")
      const record = await this.call<RoundRecord>({ op: "read", scene })
      await this.open(record)
    })
  }
  derive(purpose: "parallel" | "continue") {
    return this.studio.run(async () => {
      const s = this.studio, sheet = s.sheet
      if (!sheet || s.staged || s.unfiled || s.changed || s.conflict || s.temporary || s.direction.trim())
        throw new Error("请先处理当前未提交的文字和修改。")
      if (!await this.desk.file.flush() || this.desk.file.dirty || this.desk.file.conflict) throw new Error("请先保存正文。")
      const ref = { scene: sheet.scene, rev: sheet.rev, stamp: await sha256Hex(JSON.stringify(sheet)) }
      const record = await this.call<RoundRecord>({ op: "derive", purpose, ref })
      await this.open(record)
    })
  }
  async adopt(record: RoundRecord, head: number, range: Selection) {
    const d = this.desk
    if (this.studio.working || d.readOnly || d.file.dirty || d.file.saving || d.file.conflict || d.view.composing)
      throw new Error("请先处理原稿保存和核读。")
    const text = d.file.text
    const hash = await sha256Hex(text)
    if (text !== d.file.text || d.file.conflict || this.studio.closed) throw new Error("正文已变化，请重新选择。")
    const adopted = await this.call<RoundRecord>({ op: "adopt", ref: sourceOf(record), head, target: { ...range, hash } })
    await this.open(adopted)
  }

  async commit(payload: PendingWrite) {
    const { change, start } = payload
    const d = this.desk, s = this.studio, current = this.current
    if (d.readOnly || s.changed || (!start && !current)) throw new Error("请先核对本章的必读资料。")
    const prior = current?.state ?? { scene: "临时场景", rev: 1, brief: start!.brief, pending: null, confirmed: [] }
    const meta: RoundMeta = current?.meta ?? { path: d.path, origin: start!.origin, split: !!start!.origin.original }
    const feedback = this.feedback.trim() ? this.feedback : undefined
    const next = this.reminder.trim() ? this.reminder : undefined
    // Validate before attempting I/O. A repeated suggestion should simply leave
    // the pending round on screen, not turn into an unsaved-write warning.
    const state: SkillState = advanceRound(prior, meta, change, next)
    const position = await s.currentPosition(meta.origin)
    if (s.temporary) {
      await this.check()
      const refs = new Map((meta.references ?? meta.origin.refs).map(r => [r.path, r]))
      for (const ref of payload.references ?? []) {
        if (refs.has(ref.path) && refs.get(ref.path)!.hash !== ref.hash) throw new Error("参考资料发生变化，请重新核对。")
        refs.set(ref.path, ref)
      }
      this.current = { state, action: change.op, feedback, stamp: "", time: Date.now(),
        meta: { ...meta, position, references: [...refs.values()],
          origin: { ...meta.origin, memoryRevision: meta.origin.memoryRevision ?? payload.memoryRevision } } }
    } else {
      try {
        this.current = await this.call<BoundRound>({
          op: "change", ref: current && sourceOf(current), ...payload, position, feedback, next
        })
      } catch (err) {
        this.failed = payload
        throw new Error("本轮尚未存档。请保留手稿并核对后重试。" + errorText(err))
      }
    }
    this.lastEffect = change.op === "resolve" ? prior.pending?.options[change.choice]?.effect ?? "" : ""
    this.compose = this.failed = undefined
    this.feedback = this.reminder = s.direction = s.audit = ""
    s.clearQuestion()
  }
  choose(change: RoundOperation) {
    return this.studio.run(async () => {
      if (this.studio.reply.trim()) throw new Error("请先处理尚未发出的补充回答。")
      let start: Beginning | undefined
      if (!this.current) {
        if (change.op !== "direct") throw new Error("请先打开待选轮次。")
        const origin = this.compose?.origin
        if (!origin) throw new Error("手稿定位丢失，请复制文字并重新选择原文。")
        start = { origin, brief: this.studio.direction.trim() || (change.kind === "plan" ? "作者构思" : "作者手稿") }
      }
      await this.commit({ change, start })
    })
  }
  retry() { return this.studio.run(async () => { if (this.failed) await this.commit(this.failed) }) }

  sequence(action: SceneTask["action"], selection: string) {
    const current = this.current
    const p = current?.state.pending
    if (p && (p.kind === "plan" ? action !== "plan" : action !== "paragraph" && action !== "draft"))
      throw new Error("请先处理本轮待选内容。")
    const body = this.body
    if (!body) {
      if (action === "paragraph" && selection) return {
        prefix: "", plans: [], original: selection.split("\n").find(line => line.trim())
      }
      return
    }
    const original = action === "paragraph" ? (p?.original ?? body.original) :
      action === "draft" && body.tail ? body.tail : undefined
    return { plans: body.plans, prefix: action === "audit" ? "" : body.prefix, original }
  }
  async trial(result?: SceneResult, refs?: Origin["refs"], revision?: string, localRange?: Selection) {
    const current = this.current
    if (!current) return
    // While a turn was in flight the author may have edited the same paragraph.
    // Save the arriving trial with its conflict marker so both drafts survive.
    if (this.studio.changed || (this.studio.conflict && !result)) throw new Error("请核对资料或重新指定接续位置。")
    await this.check()
    const sheet = trialFromRounds(current.state, current.meta, result, localRange)
    if (revision && !sheet.origin.memoryRevision) sheet.origin = { ...sheet.origin, memoryRevision: revision }
    const sources = new Map((sheet.references ?? sheet.origin.refs).map(r => [r.path, r]))
    for (const ref of refs ?? []) sources.set(ref.path, ref)
    sheet.references = [...sources.values()]
    await this.studio.save(sheet)
    this.studio.direction = ""
  }
  assemble(range?: Selection) {
    return this.studio.run(() => this.trial(undefined, undefined, undefined, range))
  }
  edit(kind: RoundKind, value = "") {
    if (value.length > sceneLimit) { this.desk.alert("请缩短这一段。"); return }
    if (!this.current) {
      void this.studio.run(async () => {
        const origin = await this.studio.manualOrigin()
        this.compose = { kind, text: value, merge: false, origin }
      })
      return
    }
    this.compose = { kind, text: value, merge: false }
    this.desk.refresh()
  }
}

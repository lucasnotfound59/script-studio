import { authorEdit, type Gate, type Attribution, type Patch } from "../shared/workbench.ts"
import type { ContextBundle, ContextChoice, MemoryStats, HistoryTurn } from "../shared/memory.ts"
import { type ChangeDesc, type Transaction } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { isolateHistory } from "@codemirror/commands"
import { api, ApiError, stream, errorText } from "./api.ts"
import { aiAction, makeEditor, markReviews, setLocked } from "./editor.ts"
import { AutoSave, channelStore, type Conversation } from "./storage.ts"
import { applicable, move, reconcile } from "../shared/edits.ts"
import {
  hanCount, type ChatEntry, type Destination, type Transfer, type DocumentData, type Frame, type Mode,
  type Policy, type Project, type RequestBody
} from "../shared/types.ts"

type Job = { frame: Frame; changes: ChangeDesc[]; controller: AbortController; status: string; preview: string; transfer?: Transfer }
const openDesks=new Set<Desk>()
export class Desk {
  book: Project
  mode: Mode
  file: AutoSave
  view: EditorView
  count: number
  sessions: Conversation[] = []
  stats?:MemoryStats
  memoryIssue=""
  deferred=false
  private choices=new Map<string,ContextChoice>()
  private bundles=new Map<string,ContextBundle>()
  get choice(){return this.choices.get(this.conversation)??{}}
  get lastBundle(){return this.bundles.get(this.conversation)}
  setChoice(value:ContextChoice){
    this.choices.set(this.conversation,value)
    this.refresh()
  }
  async memoryStatus(){
    try {
      const data=await api<MemoryStats & {deferred?:boolean}>("memory",{project:this.book.id,action:"state"})
      if(this.closed)return
      this.deferred=!!data.deferred
      this.stats=data.deferred?undefined:data
      this.file.autoSaveMs=data.settings.autoSaveMs
      this.file.editIdleMs=data.settings.editIdleMs
      this.memoryIssue=""
    }catch(error){this.memoryIssue=errorText(error)}
    if(!this.closed)this.refresh()
  }
  private selectedId = ""
  private jobs = new Map<string, Job>()
  custom?: Destination
  gate: Gate
  notice = ""
  applying = false
  private listeners = new Set<() => void>()
  private tick = 0
  private persistTimer?: number
  private closed = false
  private painting = false
  private persistError = false
  private restoreAction = ""
  private checkTimer: number
  private checking = false
  private queue: Promise<void> = Promise.resolve()
  ready = false

  constructor(book: Project, data: DocumentData, mode: Mode, gate: Gate, custom?: Destination) {
    this.book = book
    this.mode = mode
    this.custom = custom
    this.gate = gate
    this.file = new AutoSave(book.id, data, mode, () => {
      this.refresh()
      if (this.file?.gateStale && !this.checking) void this.checkGate()
    })
    this.count = hanCount(data.text)
    this.view = makeEditor({ ...data, readOnly: this.readOnly }, mode, tr => this.change(tr), () => void this.file.flush())
    openDesks.add(this)
    this.resetSessions()
    void this.loadChat()
    this.checkTimer = window.setInterval(() => {
      if (document.visibilityState === "visible" && this.view.dom.isConnected) void this.checkGate()
    }, book.studio ? 9500 : 7000)
  }
  private resetSessions() {
    this.selectedId = "original"
    this.sessions = [this.makeSession(this.selectedId, "主对话", "")]
  }
  private makeSession(id: string, name: string, role: string): Conversation {
    return { id, name, role, log: [], refs: [], draft: "", updated: Date.now(),
      policy: this.file.disk.readOnly ? "advice" : "suggest" }
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  version = () => this.tick
  refresh = () => { this.tick++; for (const fn of this.listeners) fn() }
  get path() { return this.file.ref.path }
  get selected() {
    const { from, to } = this.view.state.selection.main
    return this.view.state.sliceDoc(from, to)
  }
  selectionShared = false
  shareSelection(shared = true) {
    this.selectionShared = shared && this.selected.length > 0
    this.refresh()
  }
  clearSelection() {
    this.selectionShared = false
    const { to } = this.view.state.selection.main
    this.view.dispatch({ selection: { anchor: to } })
    this.refresh()
  }
  get session() { return this.sessions.find(s => s.id === this.selectedId) ?? this.sessions[0] }
  get conversation() { return this.session.id }
  get log() { return this.session.log }
  get entries() { return this.sessions.flatMap(s => s.log) }
  recordFeedback(entry: ChatEntry, rating: "up" | "down", tags: string[], note: string) {
    entry.feedback = { rating, tags, note, savedAt: Date.now() }
    this.persist()
    this.refresh()
  }
  get refs() { return this.session.refs }
  set refs(v: string[]) {
    this.session.refs = v
    for (const path of Object.keys(this.session.excerpts ?? {})) if (!v.includes(path)) delete this.session.excerpts![path]
    this.persist()
  }
  get policy() { return this.session.policy }
  set policy(v: Policy) { this.session.policy = v; this.persist() }
  get job() { return this.jobs.get(this.conversation) }
  get running() { return this.jobs.size }
  isRunning(id: string) { return this.jobs.has(id) }
  get reviews() { return this.entries.flatMap(m => m.reviews) }
  get readOnly() { return this.file.disk.readOnly || !this.gate.open }
  get route() { return this.custom ? ("route" in this.custom ? this.custom.route : "custom") : "codex" }
  get handoff() { return this.route.endsWith("-app") }
  get key() {
    return JSON.stringify([this.book.id, this.path, this.mode, this.custom ? ["route" in this.custom ? this.custom.route : this.custom.base, this.custom.model] : "codex"])
  }
  get pending() { return this.reviews.filter(r => r.state === "pending" || r.state === "conflict") }
  owner(id: string) { return this.sessions.find(c => c.log.some(m => m.reviews.some(r => r.id === id))) }
  alert(message: string) { this.notice = message; this.refresh() }

  updateGate(gate: Gate) {
    if (this.closed) return
    this.gate = gate
    setLocked(this.view, this.readOnly)
    if (this.file.gateStale && gate.open) {
      this.file.gateStale = false
      void this.file.flush()
    }
    this.refresh()
  }
  async checkGate() {
    if (this.checking || this.closed) return
    this.checking = true
    const previous = this.gate
    try {
      const info = await api<Gate>("gate", this.file.ref)
      if (this.gate === previous && (info.identity !== previous.identity || this.file.gateStale)) this.updateGate(info)
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 0)) this.alert(errorText(error))
    } finally { this.checking = false }
  }
  private async loadChat() {
    const key = this.key
    try {
      const channel = await channelStore(key)
      if (this.closed || key !== this.key) return
      if (channel) {
        this.selectedId = channel.conversation
        if (channel.sessions?.length) this.sessions = channel.sessions
        else this.sessions = [{ ...this.makeSession(channel.conversation, "主对话", ""), log: channel.log ?? [] }]
        for (const entry of this.entries) {
          if (entry.inFlight) { entry.inFlight = false; entry.stopped = true; entry.reply ||= "上次请求未完成，可以重新发送。" }
        }
        const text = this.file.text
        for (const r of this.reviews) {
          if (r.state === "pending" && (channel.hash !== this.file.disk.hash || this.file.dirty || !applicable(r, text))) {
            r.state = "conflict"
          }
          r.from = Math.min(r.from, text.length)
          r.to = Math.min(r.to, text.length)
          r.paragraphFrom = Math.min(r.paragraphFrom, text.length)
          r.paragraphTo = Math.min(r.paragraphTo, text.length)
        }
        this.paint()
      }
    } catch (error) { this.alert("无法恢复对话。" + errorText(error)) }
    finally {
      if (key === this.key) { this.ready = true; this.refresh() }
    }
  }
  async flushForClose() {
    if (this.closed) return true
    if (this.applying || this.view.compositionStarted || !await this.file.flush()) return false
    if (!this.ready || this.file.dirty || this.file.saving) return false
    clearTimeout(this.persistTimer)
    await channelStore(this.key, {
      conversation: this.conversation, sessions: this.sessions, hash: this.file.disk.hash
    })
    return !this.file.dirty && !this.file.saving
  }
  private persist() {
    if (!this.ready) return
    clearTimeout(this.persistTimer)
    void channelStore(this.key, {
      conversation: this.conversation, sessions: this.sessions,
      hash: this.file.dirty ? "" : this.file.disk.hash
    }).catch(error => {
      if (!this.persistError) this.alert("对话未能保存在浏览器中。" + errorText(error))
      this.persistError = true
    })
  }
  setDraft(value: string) {
    this.session.draft = value
    clearTimeout(this.persistTimer)
    this.persistTimer = window.setTimeout(() => this.persist(), 200)
    this.refresh()
  }
  newChat(name: string, role: string) {
    const session = this.makeSession(crypto.randomUUID(), name, role)
    this.sessions.push(session)
    this.switchChat(session.id)
  }
  switchChat(id: string) {
    const session = this.sessions.find(s => s.id === id)
    if (!session) return
    this.selectedId = id
    session.unread = false
    this.paint()
    this.persist()
    this.refresh()
  }
  rename(name: string, role: string) {
    if (this.job) return
    this.session.name = name
    this.session.role = role
    this.persist()
    this.refresh()
  }
  async provider(config?: Destination) {
    if (this.running || this.applying) throw new Error("请先停止当前请求。")
    this.persist()
    this.custom = config
    this.choices.clear()
    this.bundles.clear()
    this.ready = false
    this.resetSessions()
    this.paint()
    this.refresh()
    await this.loadChat()
  }
  close() {
    this.closed = true
    openDesks.delete(this)
    clearInterval(this.checkTimer)
    for (const job of this.jobs.values()) job.controller.abort()
    this.persist()
    this.file.close()
    this.view.destroy()
  }
  private paint() {
    if (this.painting || this.closed) return
    this.painting = true
    const update = () => {
      if (this.closed) return
      if (this.view.composing) { window.setTimeout(update, 80); return }
      this.painting = false
      markReviews(this.view, this.reviews)
    }
    queueMicrotask(update)
  }

  private change(tr: Transaction) {
    if (tr.docChanged) {
      const action = tr.effects.find(e => e.is(aiAction))?.value
      const target = this.reviews.find(r => r.id === action?.id)
      const owner = target && this.owner(target.id)
      const request = owner?.log.find(m => m.reviews.includes(target!))
      const historical = tr.isUserEvent("undo") || tr.isUserEvent("redo")
      const undoLabel = tr.isUserEvent("undo") ? "撤销" : "重做"
      let by: Attribution = authorEdit
      if (action && owner && !historical) by = {
        kind: "agent", label: (this.custom?.model ?? "Codex").slice(0, 42) + " · " + owner.name, channel: owner.id,
        proposal:action.id,request:request?.prompt,provider:this.route,model:request?.model?.slice(0,240),reason:request?.reply.slice(0,4000),
        action: request?.policy === "direct" ? "直接编辑" : "采纳建议"
      }
      else if (historical) by = { ...authorEdit,proposal:action?.id,channel:owner?.id, action: undoLabel + (owner ? " · " + owner.name : "") }
      else if (this.restoreAction) by = { ...authorEdit, action: this.restoreAction }
      const patches: Patch[] = []
      tr.changes.iterChanges((from, to, start, _end, inserted) => {
        patches.push({ from: start, to: start + to - from, insert: inserted.toString() })
        this.count += hanCount(inserted.toString()) - hanCount(tr.startState.sliceDoc(from, to))
      })
      this.file.change(tr.newDoc.toString(), by, patches)
      for (const job of this.jobs.values()) job.changes.push(tr.changes.desc)
      for (const m of this.entries) {
        if (!m.reviews.length) continue
        m.reviews = m.reviews.map(r => {
          if (action && action.id === r.id) {
            const from = tr.changes.mapPos(r.from, -1)
            const to = Math.min(from + (action.accepted ? r.replacement : r.original).length, tr.newDoc.length)
            return { ...r, state: action.accepted ? "accepted" : "undone", from, to,
              paragraphFrom: tr.newDoc.lineAt(from).from, paragraphTo: tr.newDoc.lineAt(to).to }
          }
          return move(r, tr.changes, !!target && target.version === r.version)
        })
      }
      if (this.reviews.length) {
        this.paint()
        clearTimeout(this.persistTimer)
        this.persistTimer = window.setTimeout(() => this.persist(), 1400)
      }
    }
    this.refresh()
  }

  reveal(id: string) {
    const r = this.reviews.find(r => r.id === id)
    if (r && r.state !== "invalid") this.view.dispatch({ effects: EditorView.scrollIntoView(r.from, { y: "center" }) })
  }
  reject(id: string) {
    const r = this.reviews.find(r => r.id === id)
    if (!r || !["pending", "conflict", "invalid"].includes(r.state)) return
    r.state = "rejected"
    const entry=this.entries.find(m=>m.reviews.includes(r))
    void api("memory",{...this.file.ref,action:"event",event:{before:r.original,after:r.replacement,action:"拒绝建议",
      from:Math.max(0,r.from),provider:this.route,model:entry?.model,channel:entry?.channel,request:entry?.prompt,
      proposal:r.id,reason:entry?.reply.slice(0,4000)}}).catch(error=>this.alert("已拒绝建议，记忆记录失败。"+errorText(error)))
    this.paint()
    this.persist()
    this.refresh()
  }
  private async snapshotStable(reason: string) {
    // The writer may continue typing while fsync runs. Repeat for the newest
    // text, or defer rather than apply without a matching pre-image.
    for (let i = 0; i < 4; i++) {
      if (this.closed || this.file.conflict) throw new Error("请先处理磁盘版本。")
      if (this.view.composing) throw new Error("输入法正在组字，已保留建议，请稍后接受。")
      const text = this.file.text
      await this.file.snapshot(reason, text)
      if (!this.closed && this.file.text === text && !this.view.composing) return text
    }
    throw new Error("文稿正在变化，已保留建议。请稍后接受。")
  }
  private async waitForComposition(signal: AbortSignal) {
    const deadline = performance.now() + 25_000
    while (!this.closed && this.view.compositionStarted && !signal.aborted && performance.now() < deadline) {
      await new Promise<void>(resolve => window.setTimeout(resolve, 45))
    }
  }
  accept(id: string, signal?: AbortSignal) {
    const task = this.queue.then(() => this.applyOne(id, signal))
    this.queue = task
    return task
  }
  private changedReference(entry?:ChatEntry) {
    return !!entry&&[...openDesks].some(other=>other!==this&&other.book.id===this.book.id&&entry.refs.includes(other.path)&&
      (other.file.dirty||other.file.saving||other.file.conflict))
  }
  private async applyOne(id: string, signal?: AbortSignal) {
    if (this.closed || this.readOnly || this.file.conflict) return
    this.applying = true
    this.refresh()
    try {
      if (signal) await this.waitForComposition(signal)
      if (signal?.aborted || this.closed) return
      const entry = this.entries.find(m => m.reviews.some(r => r.id === id))
      const gated = await api<Gate>("gate", this.file.ref)
      this.updateGate(gated)
      const changed=entry?.sources && !(await api<{valid:boolean}>("memory",{...this.file.ref,action:"check",
        sources:entry.sources,revision:entry.memoryRevision})).valid
      if (changed || this.changedReference(entry) || !gated.open || (entry?.identity && entry.identity !== gated.identity)) {
        const proposal = this.reviews.find(r => r.id === id)
        if (proposal?.state === "pending") {
          proposal.state = "invalid"
          proposal.note = "写作依据已有变化，请重新生成建议。"
          this.paint()
          this.persist()
        }
        return
      }
      const text = await this.snapshotStable("AI修改前")
      if (signal?.aborted || this.closed) return
      const review = this.reviews.find(r => r.id === id)
      if (!review || review.state !== "pending") return
      if (this.file.conflict || this.file.text !== text || !applicable(review, text)) {
        review.state = "conflict"
        this.paint()
        this.persist()
        return
      }
      const changes = this.view.state.changes({ from: review.from, to: review.to, insert: review.replacement })
      const scroll = this.view.scrollSnapshot().map(changes)
      const effect = aiAction.of({ id, accepted: true })
      this.view.dispatch({
        changes, effects: effect, annotations: isolateHistory.of("full"),
        userEvent: "input.inkwell"
      })
      // Resolve the mapped position against the new document. In a single
      // dispatch CodeMirror clips a scroll effect to the pre-edit length.
      if (scroll) this.view.dispatch({ effects: scroll })
      void this.file.flush()
      this.persist()
    } catch (error) { this.alert(errorText(error)) }
    finally { this.applying = false; this.refresh() }
  }

  replace(text: string) {
    // A protected file may also need to refresh from disk after an external edit.
    this.view.dispatch({
      changes: { from: 0, to: this.view.state.doc.length, insert: text },
      annotations: isolateHistory.of("full"), selection: { anchor: 0 }, scrollIntoView: true
    })
  }
  async restore(text: string) {
    if (this.readOnly || this.applying || this.running) throw new Error("请在请求结束后恢复可编辑的文稿。")
    const current = await this.snapshotStable("恢复前")
    if (current !== this.file.text) throw new Error("刚发生了编辑，请重新确认。")
    this.restoreAction = "版本恢复"
    try { this.replace(text) } finally { this.restoreAction = "" }
    if (!await this.file.flush()) throw new Error(this.file.error || "未能保存恢复版本。")
  }

  stop() {
    this.job?.controller.abort()
  }
  private request(prompt:string,policy:Policy,choice:ContextChoice,preview:boolean){
    const session=this.session
    const {from,to,head}=this.view.state.selection.main
    const share = this.selectionShared || (to > from && /选中|选区|这段|该段|此段|这句|此句|段落/.test(prompt))
    const frame:Frame={text:this.view.state.doc.toString(),selection:share?{from,to}:{from:0,to:0},version:crypto.randomUUID().slice(0,8)}
    const last=session.log.filter(m=>!m.error&&!m.stopped&&!m.inFlight&&!m.stale&&m.identity===this.gate.identity&&(m.role||"")===session.role).at(-1)
    const turns:HistoryTurn[]=session.log.filter(m=>!m.error&&!m.stopped&&!m.inFlight&&!m.stale&&m.identity===this.gate.identity&&
      m.continuity===last?.continuity&&(m.role||"")===session.role).slice(-6).flatMap(m=>[
        {role:"user" as const,content:m.prompt.slice(0,8000)},
        {role:"assistant" as const,content:m.reviews.length||m.currentHash!==last?.currentHash?"（历史稿件已变化，须以当前正文为准。）":m.reply.slice(0,8000)}
      ])
    const req:RequestBody={
      ...this.file.ref,...frame,prompt,mode:this.mode,policy:this.readOnly?"advice":policy,provider:this.route,
      excerpts:session.excerpts,refs:[...this.refs],conversation:session.id,role:session.role,gate:this.gate.identity,
      context:{...choice,cursor:head,baseHash:this.file.saving?undefined:this.file.disk.hash,liveActions:this.file.actions,dirty:this.file.dirty,priorHash:last?.currentHash,priorScope:last?.continuity,
        history:!this.custom && session.log.length ? turns:undefined}
    }
    if(this.custom){
      if(!preview){
        if("route" in this.custom)req.google={model:this.custom.model,confirmed:true}
        else req.custom=this.custom
      }
      req.prior=turns
    }
    return {req,frame}
  }
  previewContext(prompt:string,choice:ContextChoice){
    const {req}=this.request(prompt,this.policy,choice,true)
    return api<ContextBundle>("memory",{project:this.book.id,action:"context",ask:req})
  }
  async submit(prompt: string, policy = this.policy) {
    if (!prompt.trim() || !this.ready || this.job || this.applying || this.closed || !this.gate.open) return
    const session = this.session
    const {req,frame}=this.request(prompt,policy,this.choice,false)
    const job: Job = { frame, changes: [], controller: new AbortController(), status: "准备发送…", preview: "" }
    this.jobs.set(session.id, job)
    const entry: ChatEntry = { id: crypto.randomUUID(), prompt, reply: "", policy: req.policy, refs: req.refs, reviews: [] }
    entry.role = session.role
    entry.sentAt = session.updated = Date.now()
    entry.inFlight = true
    entry.channel = session.id
    session.log.push(entry)
    this.persist()
    this.refresh()
    try {
      const response = await stream(req, job.controller.signal, event => {
        if (event.type === "preview") {
          entry.reply = event.reply
          job.preview = event.replacement
        }
        if (event.type === "handoff") {
          job.transfer = event
          job.status = "等待桌面应用回复…"
        }
        if (event.type === "context") {
          entry.identity = event.identity
          entry.stage = event.stage
          entry.refs = [...new Set([...event.docs, ...entry.refs])]
          if(event.bundle){
            const b=event.bundle
            this.bundles.set(session.id,b)
            entry.sources=b.trace
            entry.memoryRevision=b.memoryRevision
            entry.currentHash=b.currentHash
            entry.memoryProfile=b.profile
            entry.contextWarnings=b.warnings.slice(0,5)
            entry.continuity=b.continuity
            entry.refs=[...new Set([...event.docs,...b.trace.map(s=>s.path)])]
            this.choices.delete(session.id)
          }
        }
        if (event.type === "status") job.status = event.message
        this.refresh()
      })
      job.controller.signal.throwIfAborted()
      if (this.closed) return
      if(this.changedReference(entry)){
        response.answer.version="stale-"+frame.version
        response.answer.reply+="\n\n有引用资料正在修改。请先核对最新版本，再重新生成。"
      }
      entry.reply = response.answer.reply
      entry.stale=response.answer.version!==frame.version
      entry.model = response.model
      if (req.policy !== "advice") {
        entry.reviews = reconcile(frame, response.answer, job.changes, this.file.text)
        this.paint()
        this.persist()
        this.refresh()
        if (req.policy === "direct") {
          job.preview = ""
          for (const r of entry.reviews) {
            if (job.controller.signal.aborted) break
            if (r.state === "pending") await this.accept(r.id, job.controller.signal)
          }
        }
      }
    } catch (error) {
      if (job.controller.signal.aborted) {
        entry.stopped = true
        entry.reply ||= "已停止生成。"
      } else {
        entry.error = true
        entry.reply = errorText(error)
      }
    } finally {
      this.jobs.delete(session.id)
      entry.inFlight = false
      session.updated = Date.now()
      session.unread = this.session !== session
      if (entry.error) void this.checkGate()
      this.persist()
      this.refresh()
    }
  }
}

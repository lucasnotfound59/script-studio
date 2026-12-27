import { api, ApiError, errorText } from "./api.ts"
import { memoryDefaults } from "../shared/memory.ts"
import type { ChatEntry, ChoiceCount, DocumentData, Mode, Policy } from "../shared/types.ts"

import { authorEdit, type ChangeGroup, type Attribution, type Patch } from "../shared/workbench.ts"
export interface Conversation {
  id: string
  name: string
  role: string
  draft: string
  refs: string[]
  excerpts?: Record<string, import("../shared/workbench.ts").Snippet>
  policy: Policy
  choiceCount?: ChoiceCount
  log: ChatEntry[]
  unread?: boolean
  updated: number
}
export type Channel = { conversation: string; sessions?: Conversation[]; log?: ChatEntry[]; hash: string }
export interface Draft { hash: string; text: string; time: number; key: string }
const page = crypto.randomUUID()

export function readPref<T>(key: string, initial: T): T {
  try {
    const raw = localStorage.getItem("ink-" + key)
    return raw === null ? initial : JSON.parse(raw) as T
  } catch (error) {
    console.warn("无法读取本地偏好", errorText(error))
    return initial
  }
}

export function writePref(key: string, value: unknown) {
  try { localStorage.setItem("ink-" + key, JSON.stringify(value)) }
  catch (error) { console.warn("无法保存本地偏好", errorText(error)) }
}

let db: Promise<IDBDatabase> | undefined
function database() {
  db ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("inkwell-editor", 1)
    request.onupgradeneeded = () => request.result.createObjectStore("conversations")
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  return db
}

export async function channelStore(key: string, save?: Channel) {
  const store = (await database()).transaction("conversations", save ? "readwrite" : "readonly")
  return new Promise<Channel | undefined>((resolve, reject) => {
    const obj = store.objectStore("conversations")
    const req = save ? obj.put(save, key) : obj.get(key)
    store.oncomplete = () => resolve(save ? undefined : req.result as Channel | undefined)
    store.onabort = () => reject(store.error)
    // This transaction has exactly one write. Start committing it now so a
    // reload just after picking a variant cannot cancel an idle transaction.
    if (save) store.commit?.()
  })
}

// Import drafts have a separate, non-conversation key. The project export
// cursor only reads keys beginning with a JSON array of project identifiers.
export async function scriptDraft<T>(value?: T | null, scope = "") {
  const tx = (await database()).transaction("conversations", value === undefined ? "readonly" : "readwrite")
  return new Promise<T | undefined>((resolve, reject) => {
    const table = tx.objectStore("conversations")
    const key = "unfinished-script-import-v1" + scope
    const op = value === undefined ? table.get(key) : value === null ? table.delete(key) : table.put(value, key)
    tx.oncomplete = () => resolve(value === undefined ? op.result as T | undefined : undefined)
    tx.onabort = () => reject(tx.error)
  })
}

export async function chatDirectory(project: string) {
  const store = (await database()).transaction("conversations", "readonly").objectStore("conversations")
  return new Promise<{ key: string; rows: Conversation[] }[]>((resolve, reject) => {
    const prefix = JSON.stringify([project]).slice(0, -1) + ","
    const request = store.openCursor(IDBKeyRange.bound(prefix, prefix + "\uffff"))
    const data: { key: string; rows: Conversation[] }[] = []
    request.onsuccess = () => {
      const row = request.result
      if (!row) { resolve(data); return }
      const saved = row.value as Channel
      if (saved.sessions?.length) data.push({ key: String(row.key), rows: saved.sessions })
      else if (saved.log?.length) data.push({ key: String(row.key), rows: [{
        id: saved.conversation, name: "主对话", role: "", draft: "", log: saved.log, policy: "suggest", refs: [], updated: 0
      }] })
      row.continue()
    }
    request.onerror = () => reject(request.error)
  })
}

// Import as transcript copies in one transaction. Never overwrite a local
// conversation or reactivate an imported edit or provider credential.
export async function importSessions(incoming: Map<string, Conversation[]>) {
  const tx = (await database()).transaction("conversations", "readwrite")
  return new Promise<void>((resolve, reject) => {
    const table = tx.objectStore("conversations")
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error)
    for (const [key, rows] of incoming) {
      const req = table.get(key)
      req.onsuccess = () => {
        const original: Channel = req.result ?? { conversation: "original", hash: "" }
        const prior = original.sessions ?? [{ id: original.conversation, name: "主对话", role: "", draft: "", refs: [],
          log: original.log ?? [], policy: "suggest", updated: 0 }]
        table.put({ conversation: original.conversation, hash: original.hash, sessions: [...prior, ...rows] }, key)
      }
    }
  })
}

export type FileRef = { project: string; path: string; mode: Mode }
export class AutoSave {
  disk: DocumentData
  ref: FileRef
  text: string
  private key: string
  private prefix: string
  private notify: () => void
  private timer?: number
  private writing?: Promise<boolean>
  private firstDirty?: number
  private checkpoint?:number
  private lastEdit=0
  private groupClosed=false
  autoSaveMs=memoryDefaults.autoSaveMs
  editIdleMs=memoryDefaults.editIdleMs
  private retryAt = 0
  private closed = false
  draftError = false
  conflict = false
  error = ""
  recovered: Draft[] = []
  private changes: ChangeGroup[] = []
  traceWarning = ""
  gateStale = false
  constructor(project: string, doc: DocumentData, mode: Mode, notify: () => void) {
    this.ref = { project, path: doc.path, mode }
    this.disk = doc
    this.text = doc.text
    this.notify = notify
    this.prefix = "ink-draft-" + JSON.stringify([project, doc.path]) + "-"
    this.key = this.prefix + page
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i)
        if (!k?.startsWith(this.prefix)) continue
        const item = readPref<Draft | null>(k.slice(4), null)
        if (item && item.text !== this.disk.text) this.recovered.push({ ...item, key: k })
      }
      this.recovered.sort((a, b) => b.time - a.time)
    } catch (error) {
      console.warn("浏览器恢复存储不可用", errorText(error))
      this.draftError = true
    }
    window.addEventListener("beforeunload", this.unload)
    window.addEventListener("focus", this.checkDisk)
    document.addEventListener("visibilitychange", this.visibility)
    this.poll = window.setInterval(this.checkDisk, 5000)
  }
  get actions(){
    return this.changes.slice(-10).map(g=>({actor:g.kind==="agent"?"agent" as const:"author" as const,action:g.action,
      position:g.edits.at(-1)?.from??0}))
  }
  get dirty() { return this.text !== this.disk.text }
  get saving() { return !!this.writing }
  get state() {
    if (this.disk.readOnly) return "只读"
    if (this.conflict) return "版本冲突"
    if (this.error) return "保存失败"
    if (this.saving) return "保存中…"
    if (this.dirty) return "待保存"
    return "已保存"
  }
  private poll: number
  private unload = (event: BeforeUnloadEvent) => {
    if (this.dirty || this.saving) {
      event.preventDefault()
      event.returnValue = true
    }
  }
  private visibility = () => {
    if (document.hidden) void this.flush()
    else void this.checkDisk()
  }
  close() {
    this.closed = true
    clearInterval(this.poll)
    clearTimeout(this.checkpoint)
    clearTimeout(this.timer)
    window.removeEventListener("beforeunload", this.unload)
    window.removeEventListener("focus", this.checkDisk)
    document.removeEventListener("visibilitychange", this.visibility)
  }
  private journal() {
    try {
      if (!this.dirty && !this.writing) localStorage.removeItem(this.key)
      else localStorage.setItem(this.key, JSON.stringify({ text: this.text, hash: this.disk.hash, time: Date.now() }))
      this.draftError = false
    } catch (error) {
      this.draftError = true
      console.warn("恢复副本写入失败", errorText(error))
    }
  }
  change(text: string, actor: Attribution = authorEdit, edits?: Patch[]) {
    const previous = this.changes.at(-1)
    const batch = edits ?? [{ from: 0, to: this.text.length, insert: text }]
    const now=Date.now()
    if (previous && !this.groupClosed && now-this.lastEdit<this.editIdleMs && actor.action===authorEdit.action &&
        previous.kind === actor.kind && previous.label === actor.label &&
        previous.action === actor.action && previous.channel === actor.channel) previous.edits.push(...batch)
    else this.changes.push({ ...actor, at:now, eventId:crypto.randomUUID(), edits: batch })
    this.lastEdit=now
    this.groupClosed=false
    this.text = text
    clearTimeout(this.checkpoint)
    this.journal()
    clearTimeout(this.timer)
    this.firstDirty ??= Date.now()
    this.checkpoint=window.setTimeout(()=>{
      this.groupClosed=true
      if(this.closed||this.saving||this.conflict||!this.changes.length)return
      void api("memory",{...this.ref,action:"draft",text:this.text,base:this.disk.hash,changes:this.changes}).catch(e=>{
        this.traceWarning="未能同步草稿记忆，自动保存仍会继续。"+errorText(e)
        this.notify()
      })
    },this.editIdleMs)
    const delay=Math.min(this.autoSaveMs,Math.max(0,Math.max(this.autoSaveMs,12000)-(now-this.firstDirty)))
    this.timer = window.setTimeout(() => void this.flush(),this.draftError || this.changes.length>=180 || batch.length>=9000 ? 0 : delay)
  }

  private checkDisk = async () => {
    if (this.closed || this.conflict || this.writing || document.hidden) return
    if (this.error && this.dirty && Date.now() > this.retryAt) { await this.flush(); return }
    if (this.dirty) return
    const hash = this.disk.hash
    try {
      const fresh = await api<DocumentData>("read", this.ref)
      if (this.disk.hash !== hash || this.closed || this.writing) return
      if (fresh.hash !== hash) { this.conflict = true; this.notify() }
      else if (this.error) { this.error = ""; this.notify() }
    } catch (err) {
      if (!this.closed && !this.writing) { this.error = errorText(err); this.notify() }
    }
  }

  private async write() {
    const changes = this.changes
    this.changes = []
    try {
      const saved = await api<DocumentData & { traceWarning?: string }>("save", { ...this.ref, hash: this.disk.hash, text: this.text, changes })
      this.traceWarning = saved.traceWarning ?? ""
      this.disk = saved
      this.gateStale = false
      this.error = ""
      return true
    } catch (err) {
      this.changes = changes.concat(this.changes)
      if (err instanceof ApiError && err.status === 409) this.conflict = true
      if (err instanceof ApiError && (err.status === 428 || err.status === 422)) this.gateStale = true
      this.error = errorText(err)
      this.retryAt = Date.now() + 3500
      return false
    }
  }

  async flush(): Promise<boolean> {
    if (this.closed || this.conflict) return false
    if (this.writing) return (await this.writing) && this.flush()
    clearTimeout(this.timer)
    this.firstDirty = undefined
    if (!this.dirty && !this.changes.length) return true
    this.writing = this.write()
    this.notify()
    const ok = await this.writing
    this.writing = undefined
    this.journal()
    this.notify()
    if (ok && (this.dirty||this.changes.length)) return this.flush()
    return ok
  }
  snapshot(reason: string, text = this.text) {
    return api<{ id: string }>("snapshot", { ...this.ref, text, reason })
  }
  async safeDraft(draft: Draft) {
    await this.snapshot("冲突草稿", draft.text)
    const current = readPref<Draft | null>(draft.key.slice(4), null)
    if (current?.time === draft.time) localStorage.removeItem(draft.key)
    this.recovered = this.recovered.filter(d => d !== draft)
    this.notify()
  }
  async resolveConflict(fresh: DocumentData, choice: "disk" | "editor", replace: (text: string) => void) {
    const text = this.text
    await this.snapshot("冲突草稿", text)
    await this.snapshot("磁盘版本", fresh.text)
    if (this.text !== text) throw new Error("你刚刚修改了文稿，请再次确认。")
    if ((await api<DocumentData>("read", this.ref)).hash !== fresh.hash || this.text !== text) {
      throw new Error("内容又有变化，请重新打开版本对比。")
    }
    this.disk = fresh
    this.changes = []
    this.error = ""
    this.conflict = false
    if (choice === "disk") {
      replace(fresh.text)
      this.changes = []
    } else if (this.dirty) {
      this.changes = [{ ...authorEdit, action: "解决磁盘冲突", edits: [{ from: 0, to: fresh.text.length, insert: this.text }] }]
    }
    this.journal()
    this.notify()
    return this.flush()
  }
}

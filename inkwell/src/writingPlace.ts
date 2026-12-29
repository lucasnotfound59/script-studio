import type { Transaction } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { isChapter } from "../shared/workbench.ts"
import type { Desk } from "./desk.ts"
import { readPref, writePref } from "./storage.ts"

type WritingPlace = { path: string; head: number; hash: string; at: number }
const lastKey = (id: string) => "latest-writing-" + id
const fileKey = (d: Desk) => "position-" + JSON.stringify([d.book.id, d.path, d.mode])

export function lastWriting(id: string): WritingPlace | undefined {
  const pos = readPref<WritingPlace | null>(lastKey(id), null)
  return pos && typeof pos.path === "string" && Number.isInteger(pos.head) && pos.head >= 0 &&
    typeof pos.hash === "string" && Number.isFinite(pos.at) ? pos : undefined
}

// Locations contain offsets and the saved disk fingerprint, never a second
// copy of the manuscript. Programmatic jumps don't move the writing bookmark.
export class WritingPosition {
  private desk: Desk
  private waiting = false
  private latest?: WritingPlace
  private updateLast = false
  private timer?: number
  private attached = false
  private moved = false

  constructor(desk: Desk) {
    this.desk = desk
    const last = lastWriting(desk.book.id)
    if (last && last.path === desk.path && last.hash === desk.file.disk.hash && last.head <= desk.file.text.length)
      this.latest = last
  }
  attach() {
    if (this.attached) return
    this.attached = true
    const d = this.desk, saved = readPref<WritingPlace | null>(fileKey(d), null)
    if (this.moved || !saved || saved.path !== d.path || saved.hash !== d.file.disk.hash ||
      !Number.isInteger(saved.head) || saved.head <= 0 || saved.head > d.view.state.doc.length) return
    d.view.dispatch({ selection: { anchor: saved.head }, effects: EditorView.scrollIntoView(saved.head, { y: "center" }) })
  }
  track(tr: Transaction, manual: boolean, replacing = false) {
    this.moved = true
    const d = this.desk
    if (replacing) {
      this.latest = undefined
      this.updateLast = false
    } else if (manual && (d.book.studio ? d.path.startsWith("正文/") : isChapter(d.path))) {
      this.latest = { head: tr.newSelection.main.head, hash: "", at: Date.now(), path: d.path }
      this.updateLast = true
    } else if (this.latest && tr.docChanged) {
      this.latest.head = tr.changes.mapPos(this.latest.head, tr.isUserEvent("redo") ? 1 : -1)
      this.updateLast = true
    }
    this.waiting = true
    window.clearTimeout(this.timer)
    this.timer = window.setTimeout(() => this.flush(), 350)
  }
  flush() {
    const d = this.desk
    if (!this.waiting || d.file.dirty || d.file.saving || d.file.conflict || d.view.compositionStarted) return
    this.waiting = false
    clearTimeout(this.timer)
    const hash = d.file.disk.hash
    writePref(fileKey(d), { path: d.path, head: d.view.state.selection.main.head, hash })
    if (this.latest && this.updateLast) {
      this.updateLast = false
      const old = lastWriting(d.book.id)
      if (!old || old.at < this.latest.at ||
          (old.at === this.latest.at && old.path === this.latest.path && old.hash === this.latest.hash)) {
        this.latest.hash = hash
        writePref(lastKey(d.book.id), this.latest)
      }
    }
  }
  close() {
    this.flush()
    clearTimeout(this.timer)
  }
}

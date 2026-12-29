import { Compartment, EditorState, StateEffect, StateField, type Range, type Transaction } from "@codemirror/state"
import {
  Decoration, EditorView, WidgetType, ViewPlugin, type ViewUpdate, type DecorationSet,
  keymap, placeholder, highlightActiveLine
} from "@codemirror/view"
import { defaultKeymap, historyKeymap, history, invertedEffects, isolateHistory } from "@codemirror/commands"
import { search, searchKeymap } from "@codemirror/search"
import { markdown } from "@codemirror/lang-markdown"
import type { Review, Mode, DocumentData } from "../shared/types.ts"
import { markLayer } from "./markLayer.ts"

const access = new Compartment()
const accessExtensions = (locked: boolean) => [EditorState.readOnly.of(locked), EditorView.editable.of(!locked)]
export function setLocked(view: EditorView, locked: boolean) {
  if (view.state.readOnly !== locked) view.dispatch({ effects: access.reconfigure(accessExtensions(locked)) })
}
export const aiAction = StateEffect.define<{ id: string; proposal: string; accepted: boolean; sceneReview?: boolean }>()
const paint = StateEffect.define<DecorationSet>()
const reviewField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(current, tr) {
    for (const e of tr.effects) if (e.is(paint)) return e.value
    return current.map(tr.changes)
  },
  provide: field => EditorView.decorations.from(field)
})

class Revision extends WidgetType {
  text: string
  constructor(text: string) { super(); this.text = text }
  eq(other: Revision) { return other.text === this.text }
  toDOM() {
    const el = document.createElement("span")
    el.className = "proposal"
    el.textContent = this.text || "〔删除〕"
    el.title = "建议稿，尚未写入文件"
    return el
  }
}

export function markReviews(view: EditorView, reviews: Review[]) {
  const marks: Range<Decoration>[] = []
  for (const r of reviews) {
    if (r.from < 0 || r.to > view.state.doc.length || r.from > r.to) continue
    if (r.state === "pending") {
      if (r.to > r.from) marks.push(Decoration.mark({ class: "before-edit" }).range(r.from, r.to))
      marks.push(Decoration.widget({ widget: new Revision(r.replacement), side: 1 }).range(r.to))
    }
    if (r.state === "accepted" && r.to > r.from && view.state.sliceDoc(r.from, r.to) === r.replacement) {
      marks.push(Decoration.mark({ class: "after-edit" }).range(r.from, r.to))
    }
    if (r.state === "conflict" && r.paragraphTo <= view.state.doc.length && r.paragraphTo > r.paragraphFrom) {
      marks.push(Decoration.mark({ class: "overlap" }).range(r.paragraphFrom, r.paragraphTo))
    }
  }
  // Keep the mapped scroll target from the edit. A second snapshot here
  // would measure the old scrollTop against the new height map before layout.
  view.dispatch({ effects: paint.of(Decoration.set(marks, true)) })
}

function typography(view: EditorView, mode: Mode) {
  const items: Range<Decoration>[] = []
  const doc = view.state.doc
  const active = view.hasFocus ? doc.lineAt(view.state.selection.main.head).number : -1
  const visited = new Set<number>()
  for (const { from, to } of view.visibleRanges) {
    for (let n = doc.lineAt(from).number; n <= doc.lineAt(to).number; n++) {
      if (visited.has(n)) continue
      visited.add(n)
      const line = doc.line(n)
      const heading = /^(#{1,6})\s/.exec(line.text)
      const hide = n !== active && !view.composing
      if (heading) {
        items.push(Decoration.line({ class: "heading h" + heading[1].length }).range(line.from))
        if (hide) items.push(Decoration.replace({}).range(line.from, line.from + heading[0].length))
      } else if (mode === "script") {
        if (/^\d+-\d+\s/.test(line.text)) items.push(Decoration.line({ class: "scene" }).range(line.from))
        if (/^△/.test(line.text)) items.push(Decoration.line({ class: "action" }).range(line.from))
        const name = /^[^\s△：:]{1,12}[：:]/.exec(line.text)
        if (name) items.push(Decoration.mark({ class: "role" }).range(line.from, line.from + name[0].length))
      }
      if (line.text.startsWith("> ")) items.push(Decoration.line({ class: "quotation" }).range(line.from))
      if (/^(?:[-+*] |\d+\. |\|)/.test(line.text)) items.push(Decoration.line({ class: "list-item" }).range(line.from))
      const rules: [RegExp, string, number, number][] = [
        [/\*\*([^*]+)\*\*/g, "strong", 2, 2], [/(?<!\*)\*(?!\*)([^*]+)\*(?!\*)/g, "emphasis", 1, 1],
        [/~~([^~]+)~~/g, "strike", 2, 2], [/<u>(.+?)<\/u>/g, "underline", 3, 4],
        [/<mark>(.+?)<\/mark>/g, "highlight", 6, 7]
      ]
      for (const [pattern, name, open, close] of rules) {
        for (const match of line.text.matchAll(pattern)) {
          const a = line.from + match.index, b = a + match[0].length
          items.push(Decoration.mark({ class: name }).range(a + open, b - close))
          if (hide) items.push(Decoration.replace({}).range(a, a + open), Decoration.replace({}).range(b - close, b))
        }
      }
    }
  }
  return Decoration.set(items, true)
}

const localized = EditorState.phrases.of({
  "Find": "查找", "Replace": "替换", "next": "下一个", "previous": "上一个", "all": "全部",
  "match case": "区分大小写", "regexp": "正则", "by word": "整词", "replace": "替换", "replace all": "全部替换", "close": "关闭"
})

export function makeEditor(file: DocumentData, mode: Mode, edit: (tr: Transaction) => void, save: () => void) {
  const formatting = ViewPlugin.fromClass(class {
    decorations: DecorationSet
    constructor(view: EditorView) { this.decorations = typography(view, mode) }
    update(u: ViewUpdate) {
      if (u.docChanged || u.selectionSet || u.viewportChanged || u.focusChanged) this.decorations = typography(u.view, mode)
    }
  }, { decorations: plugin => plugin.decorations })
  return new EditorView({
    state: EditorState.create({
      doc: file.text,
      extensions: [
        access.of(accessExtensions(file.readOnly)),
        EditorView.contentAttributes.of({ "aria-label": "正文编辑器", "lang": "zh-CN", "spellcheck": "false", autocorrect: "off" }),
        keymap.of([
          { key: "Mod-b", run: view => { if (view.state.readOnly) return false; format(view, "bold"); return true } },
          { key: "Mod-i", run: view => { if (view.state.readOnly) return false; format(view, "italic"); return true } },
          { key: "Mod-u", run: view => { if (view.state.readOnly) return false; format(view, "underline"); return true } },
          { key: "Mod-s", run: () => { save(); return true } },
          ...historyKeymap, ...searchKeymap, ...defaultKeymap
        ]), history(), localized, search({ top: true }), markdown({ addKeymap: false }),
        invertedEffects.of(tr => tr.effects.filter(e => e.is(aiAction)).map(e =>
          aiAction.of({ ...e.value, accepted: !e.value.accepted }))),
        formatting, reviewField, markLayer, EditorView.lineWrapping, highlightActiveLine(),
        placeholder(mode === "novel" ? "写下这一章的第一句…" : "从场景头开始…"),
        EditorView.updateListener.of(update => {
          for (const tr of update.transactions) if (tr.docChanged || tr.selection) edit(tr)
        })
      ]
    })
  })
}

const inline: Record<string, [string, string]> = {
  bold: ["**", "**"], italic: ["*", "*"], strike: ["~~", "~~"], underline: ["<u>", "</u>"], highlight: ["<mark>", "</mark>"]
}
export type Format = "h1" | "h2" | "h3" | "body" | "italic" | "strike" | "underline" | "highlight" | "quote" | "unordered" | "ordered" | "clear" | "rule" | "bold" | "scene" | "action" | "role" | "dialogue"
export function format(view: EditorView, kind: Format, episode = 1) {
  if (view.state.readOnly || view.composing) return
  const { from, to } = view.state.selection.main
  const selected = view.state.sliceDoc(from, to)
  if (inline[kind]) {
    const [open, close] = inline[kind]
    const surroundingBoldOnly = (pos: number, dir: -1 | 1) => {
      if (kind !== "italic") return false
      if (dir === -1) return view.state.sliceDoc(Math.max(0, pos - 2), pos) === "**" && view.state.sliceDoc(Math.max(0, pos - 3), pos) !== "***"
      return view.state.sliceDoc(pos, pos + 2) === "**" && view.state.sliceDoc(pos, pos + 3) !== "***"
    }
    const innerBoldOnly = kind === "italic" && selected.startsWith("**") && selected.endsWith("**") && !(selected.startsWith("***") && selected.endsWith("***"))
    const removeOuter = from >= open.length && view.state.sliceDoc(from - open.length, from) === open &&
      view.state.sliceDoc(to, to + close.length) === close && !surroundingBoldOnly(from, -1) && !surroundingBoldOnly(to, 1)
    const removeInner = !removeOuter && selected.length >= open.length + close.length &&
      selected.startsWith(open) && selected.endsWith(close) && !innerBoldOnly
    if (removeOuter) {
      const start = from - open.length
      view.dispatch({
        changes: { from: start, to: to + close.length, insert: selected },
        selection: { anchor: start, head: start + selected.length }, annotations: isolateHistory.of("full")
      })
    } else if (removeInner) {
      const unwrapped = selected.slice(open.length, selected.length - close.length)
      view.dispatch({
        changes: { from, to, insert: unwrapped },
        selection: { anchor: from, head: from + unwrapped.length }, annotations: isolateHistory.of("full")
      })
    } else {
      const start = from + open.length
      view.dispatch({
        changes: { from, to, insert: open + selected + close },
        selection: { anchor: start, head: start + selected.length }, annotations: isolateHistory.of("full")
      })
    }
  } else if (kind === "rule") {
    const pos = view.state.doc.lineAt(to).to
    const insert = "\n\n---\n\n"
    view.dispatch({ changes: { from: pos, insert }, selection: { anchor: pos + insert.length }, annotations: isolateHistory.of("full") })
  } else if (["quote", "ordered", "unordered", "clear", "body", "h1", "h2", "h3"].includes(kind)) {
    const doc = view.state.doc
    const first = doc.lineAt(from).number
    const last = doc.lineAt(Math.max(from, to - 1)).number
    const blockMatch = kind === "quote" ? /^> / : kind === "unordered" ? /^[-+*] / : kind === "ordered" ? /^\d+\. / : null
    const targetLines = []
    for (let n = first; n <= last; n++) {
      const line = doc.line(n)
      if (line.text || first === last) targetLines.push({ n, line })
    }
    const toggleOff = !!blockMatch && targetLines.length > 0 && targetLines.every(({ line }) => blockMatch.test(line.text))
    const changes = []
    for (const { n, line } of targetLines) {
      const old = line.text.match(/^(?:#{1,6}|>|[-+*]|\d+\.) /)?.[0] ?? ""
      const prefix = toggleOff ? "" : kind === "h1" ? "# " : kind === "h2" ? "## " : kind === "h3" ? "### " :
        kind === "quote" ? "> " : kind === "ordered" ? String(n - first + 1) + ". " : kind === "unordered" ? "- " : ""
      if (kind === "clear") {
        const plain = line.text.slice(old.length).replace(/\*\*([^*]+)\*\*|\*([^*]+)\*|~~([^~]+)~~|<u>(.+?)<\/u>|<mark>(.+?)<\/mark>/g,
          (_, a, b, c, d, e) => a || b || c || d || e)
        changes.push({ from: line.from, to: line.to, insert: plain })
      } else changes.push({ from: line.from, to: line.from + old.length, insert: prefix })
    }
    view.dispatch({ changes, annotations: isolateHistory.of("full") })
  } else {
    const doc = view.state.doc
    const line = doc.lineAt(from === 0 && to === 0 ? doc.length : to)
    const at = line.to
    const number = 1 + Math.max(0, ...Array.from(view.state.sliceDoc().matchAll(/^(\d+)-(\d+)\s/gm))
      .filter(m => Number(m[1]) === episode).map(m => Number(m[2])))
    const prefix = kind === "scene" ? episode + "-" + number + " 日 内 地点" :
      kind === "action" ? "△" : kind === "role" ? "人物：" : "角色：台词"
    const insert = (line.text ? "\n" : "") + prefix
    const end = at + insert.length
    const selection = kind === "role" ? { anchor: end - 3, head: end - 1 } :
      kind === "dialogue" ? { anchor: end - 2, head: end } :
      kind === "scene" ? { anchor: end - 2, head: end } : { anchor: end }
    view.dispatch({ changes: { from: at, insert }, selection, scrollIntoView: true, annotations: isolateHistory.of("full") })
  }
  view.focus()
}

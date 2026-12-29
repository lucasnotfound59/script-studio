import { StateEffect, StateField } from "@codemirror/state"
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view"
import { findMark, type WritingMark } from "../shared/marks.ts"

const setMarks = StateEffect.define<WritingMark[]>()
type Layer = { items: WritingMark[]; decorations: DecorationSet }

function decorate(text: string, items: WritingMark[]): Layer {
  const ranges = items.flatMap(item => {
    const range = findMark(text, item)
    if (!range) return []
    return [Decoration.mark({
      class: "ink-mark", quote: item.text,
      attributes: { "data-kind": item.kind, title: [item.kind, item.note].filter(Boolean).join(" · ") }
    }).range(range.from, range.to)]
  })
  return { items, decorations: Decoration.set(ranges, true) }
}

// Decorations move with ordinary edits. Touched quotes disappear until a
// validated match returns, including immediate undo before an autosave.
export const markLayer = StateField.define<Layer>({
  create: () => ({ items: [], decorations: Decoration.none }),
  update(previous, tr) {
    const reset = tr.effects.find(e => e.is(setMarks))
    if (reset) return decorate(tr.newDoc.toString(), reset.value)
    if (!tr.docChanged || !previous.items.length) return previous
    if (tr.isUserEvent("undo") || tr.isUserEvent("redo")) return decorate(tr.newDoc.toString(), previous.items)
    let next = previous.decorations.map(tr.changes)
    tr.changes.iterChangedRanges((_a, _b, from, to) => {
      next = next.update({
        filterFrom: from, filterTo: to,
        filter: (a, b, value) => b - a === value.spec.quote.length && tr.newDoc.sliceString(a, b) === value.spec.quote
      })
    })
    return { items: previous.items, decorations: next }
  },
  provide: field => EditorView.decorations.from(field, value => value.decorations)
})

export function showMarks(view: EditorView, items: WritingMark[]) {
  view.dispatch({ effects: setMarks.of(items.filter(item => !item.done)) })
}

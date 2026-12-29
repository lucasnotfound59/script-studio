import { markdownLanguage } from "@codemirror/lang-markdown"
import { hanCount, maxChars, title, type DocumentData } from "./types.ts"
import { chapterNumber, episodePath } from "./manuscript-files.ts"

export { chapterFiles, manuscriptLimit, type ChapterFile } from "./manuscript-files.ts"

export type ManuscriptFormat = "docx" | "md" | "txt"
export type Chapter = { heading: string; body: string; script: boolean; count: number }

// Keep this input narrower than Desk. Reviews, chat and scene archives are
// intentionally unavailable to the export code.
type EditorText = { file: { text: string; disk: DocumentData; conflict: boolean; error: string }; applying: boolean }
export function editorIssue(editors: EditorText[]) {
  if (editors.some(d => d.file.conflict)) return "编辑器与磁盘版本冲突，请回到这一篇核对。"
  if (editors.some(d => d.file.error)) return "保存遇到问题，请先回到这一篇检查。"
  if (editors.some(d => d.applying)) return "正在修改正文，请稍后重新读取。"
  if (editors.some(d => d.file.text !== editors[0].file.text)) return "同一篇正文在不同编辑器里不一致，请先核对。"
  return ""
}
export function manuscriptText(disk: DocumentData, editors: EditorText[] = []) {
  const issue = editorIssue(editors)
  if (issue) throw new Error(issue)
  if (editors.some(({ file }) => file.disk.path !== disk.path || (file.disk.hash !== disk.hash && file.text !== disk.text))) {
    throw new Error("编辑器与磁盘版本冲突，请回到这一篇核对。")
  }
  return editors[0]?.file.text ?? disk.text
}

const headingLine = /^ {0,3}(#{1,6})[ \t]+(.+)$/
const compact = (s: string) => s.normalize("NFKC").replace(/\s+/g, "")
export function parseChapter(path: string, source: string): Chapter {
  if (source.length > maxChars) throw new Error("单篇超过一百万字符，请先拆分。")
  if (/【(?:本集读取回执|回执结束|校验[:：])/.test(source)) {
    throw new Error("正文里还有工作台标记，请先核对读取回执。")
  }
  const text = source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").replace(/^(?:[^\S\n]*\n)+/, "")
  const first = text.split("\n", 1)[0]
  const marked = headingLine.exec(first)
  const name = title(path)
  const label = (marked?.[2] ?? first).trim()
  const number = chapterNumber.exec(label.normalize("NFKC"))?.[0]
  // Imported chapter numbers can differ from the filename (第一章 vs 第001章).
  // An ordinary opening sentence such as “第一章从海上开始。” is still prose.
  const standalone = number && number !== "正文" && label.length <= 80 && !/[，。！？；…]/.test(label) &&
    (number.length === label.length || /[\s·:：、.－—-]/.test(label[number.length]))
  const isTitle = compact(label) === compact(name) || marked?.[1] === "#" || (number && (marked || standalone))
  const heading = isTitle && label ? label : name
  const body = (isTitle ? text.slice(first.length) : text)
    .replace(/^(?:[^\S\n]*\n)+/, "").trimEnd()
  if (!body.trim()) throw new Error("正文为空，请补上内容或取消勾选。")
  return { heading, body, script: episodePath.test(path), count: hanCount(body) }
}

// Only consume matched inline delimiters from the editor's Markdown parser.
// A list marker, an escaped star or a multiplication sign stays in the text.
export type Mark = "bold" | "italic" | "strike" | "underline" | "highlight"
type Delimiter = { from: number; to: number; mark: Mark; open: boolean }
export function inlineText(line: string, run: (text: string, marks: Mark[]) => string, outer: Mark[] = []): string {
  if (!/[*~]|<(?:u|mark)>/i.test(line)) return run(line, outer)
  // Indentation is manuscript whitespace in Inkwell, not a fenced code block.
  const indent = /^[ \t]+/.exec(line)?.[0]
  if (indent) return run(indent, outer) + inlineText(line.slice(indent.length), run, outer)
  const marks: Delimiter[] = [], tags: Delimiter[] = []
  markdownLanguage.parser.parse(line).iterate({ enter(n) {
    const { name, from, to } = n
    if (name === "HTMLTag") {
      const tag = /^<(\/?)(u|mark)>$/i.exec(line.slice(from, to))
      if (!tag) return
      const mark = tag[2].toLowerCase() === "u" ? "underline" : "highlight"
      if (!tag[1]) tags.push({ from, to, mark, open: true })
      else if (tags.at(-1)?.mark === mark) marks.push(tags.pop()!, { from, to, mark, open: false })
      return
    }
    if (name !== "EmphasisMark" && name !== "StrikethroughMark") return
    const span = n.node.parent
    if (!span || line[from] === "_") return
    const mark = span.name === "Emphasis" ? "italic" : span.name === "StrongEmphasis" ? "bold" : "strike"
    if (mark === "italic" && /\d/.test(line[span.from - 1]) && /\d/.test(line[span.to]) &&
      /^\d+(?:\.\d+)?$/.test(line.slice(span.from + 1, span.to - 1))) return
    marks.push({ from, to, mark, open: from === span.from })
  } })
  let offset = 0, out = ""
  const active = [...outer]
  for (const { from, to, mark, open } of marks.sort((a, b) => a.from - b.from)) {
    if (from > offset) out += run(line.slice(offset, from), active)
    if (open) active.push(mark)
    else active.splice(active.lastIndexOf(mark), 1)
    offset = to
  }
  return offset < line.length ? out + run(line.slice(offset), active) : out
}

export function plainLine(line: string) {
  return inlineText(line.replace(headingLine, "$2"), text => text)
}

export function manuscriptString(name: string, chapters: Chapter[], format: "md" | "txt") {
  const md = format === "md"
  const heading = (md ? "# " : "") + name.trim()
  return [heading, ...chapters.map(({ heading, body }) => {
    const text = body.split("\n").map(line => md ? line.replace(headingLine, (_, marks: string, label: string) =>
      "#".repeat(Math.min(6, Math.max(3, marks.length + 1))) + " " + label) : plainLine(line)).join("\n")
    return (md ? "## " + heading : plainLine(heading)) + "\n\n" + text
  })].join("\n\n") + "\n"
}

export function manuscriptFilename(name: string, format: ManuscriptFormat) {
  const safe = name.replace(/[\/\\:*?"<>|\p{Cc}\p{Cf}]+/gu, "_").trim().replace(/^\.+|\.+$/g, "")
  return (Array.from(safe).slice(0, 60).join("") || "作品") + "-合稿." + format
}

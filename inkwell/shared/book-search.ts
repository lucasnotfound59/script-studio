import { title, type Project } from "./types.ts"
import { isChapter } from "./workbench.ts"

export const bookSearchScopes = ["body", "writing", "notes", "references"] as const
export type BookSearchScope = typeof bookSearchScopes[number]
export const searchBatchSize = 64
export const searchPageSize = 40
export const searchQueryLimit = 256

export type BookSearchHit = {
  path: string; from: number; to: number; text: string; before: string; after: string
  hash?: string
}
export type BookSearchGroup = {
  path: string; count: number; hits: (BookSearchHit & { line: number })[]
  error?: string; hash?: string
}

// Match directory names, not substrings in chapter titles such as "历史的一页".
const archived = /^(?:(?:自动|手动|正文|文稿)?备份|旧稿|旧版本?|历史(?:版本|记录|稿件)?|版本历史|快照|废稿|回收站|backups?|archives?|history|snapshots?|old(?:[-_ ]drafts?)?)(?:[\s._-]*\d[\d\s._-]*)?$/i
const materialFolder = /^(?:资料|创作资料|参考资料|素材|设定|文风|前情|人物|人物小传|笔记|写作笔记|分集大纲|大纲|notes?|outlines?)$/i
const materialName = /笔记|札记|备忘|大纲|细纲|提纲|分场|分镜|梗概|摘要|设定|世界观|人物|角色|小传|资料|素材|时间线|年表|伏笔|文风|前情|提示词|写作规范|待核对|清单|目录|说明|readme|(?:^|[\s._-])(?:notes?|outline|timeline)(?:$|[\s._-])/i
const numbered = /^(?:第\s*[一二三四五六七八九十百千万零〇两\d]+\s*[章回集节篇]|(?:chapter|episode|ch\.?|ep\.?)\s*\d+|\d+[\s._-])/i

export function bookSearchPaths(book: Pick<Project, "files" | "studio">, scope: BookSearchScope) {
  return book.files.filter(path => {
    if (/^(?:审稿\/|写作包\/|全剧阅读本\.|进度\.md$)|(?:^|\/)(?:[._]|导入原件\/|Word审阅稿\/)/.test(path)) return false
    const folders = path.normalize("NFKC").split("/").slice(0, -1)
    if (folders.some(folder => archived.test(folder.trim()))) return false
    if (path.startsWith("参考资料/")) return scope === "references"
    // A named materials folder takes precedence over a numbered filename. In
    // chapter folders the explicit chapter number wins over words in the title.
    const name = title(path).normalize("NFKC").trim()
    const chapter = (!book.studio || path.startsWith("正文/")) &&
      !folders.some(folder => materialFolder.test(folder.trim())) &&
      (numbered.test(name) || (isChapter(path) && !materialName.test(name)))
    return scope === "writing" || scope === (chapter ? "body" : "notes")
  })
}

// The editor and Book.read both use UTF-16 offsets and LF. Preserve those offsets
// exactly, even for duplicate, overlapping or punctuation-only matches.
export function searchBookText(path: string, text: string, query: string, offset = 0, limit = searchPageSize): BookSearchGroup {
  const group: BookSearchGroup = { path, count: 0, hits: [] }
  if (!query) return group
  let line = 1
  let newline = limit ? text.indexOf("\n") : -1
  for (let from = text.indexOf(query); from >= 0; from = text.indexOf(query, from + 1)) {
    group.count++
    if (group.count <= offset || group.hits.length >= limit) continue
    while (newline >= 0 && newline < from) {
      line++
      newline = text.indexOf("\n", newline + 1)
    }
    const to = from + query.length
    const before = text.slice(Math.max(0, from - 48), from).replace(/^[\uDC00-\uDFFF]/, "")
    const after = text.slice(to, to + 48).replace(/[\uD800-\uDBFF]$/, "")
    group.hits.push({ path, from, to, text: query, before, after, line })
  }
  return group
}

// A page crosses at most searchPageSize files. Only its first file can begin
// partway through its matches. A large book needs no full rescan to turn a page.
export function bookSearchPage(groups: BookSearchGroup[], page: number) {
  let offset = page * searchPageSize
  const files: (BookSearchGroup & { offset: number; limit: number })[] = []
  let remaining = searchPageSize
  for (const group of groups) {
    if (offset >= group.count) { offset -= group.count; continue }
    const limit = Math.min(remaining, group.count - offset)
    files.push({ ...group, offset, limit })
    remaining -= limit
    if (remaining <= 0) break
    offset = 0
  }
  return files
}

type OpenDocument = {
  book: { id: string }; path: string; file: { text: string; dirty: boolean; conflict: boolean }
}
type ReadBatch = (paths: string[], offset: number, limit: number) => Promise<BookSearchGroup[]>

// Search unsaved text in the window. A draft replaces its on-disk counterpart,
// including when the author has just removed the last occurrence of a word.
export function openBookSearch(book: Project, scope: BookSearchScope, query: string, open: OpenDocument[], read: ReadBatch) {
  const paths = bookSearchPaths(book, scope)
  const drafts = new Map<string, string>()
  for (const doc of open) {
    if (doc.book.id === book.id && (doc.file.dirty || doc.file.conflict) && !drafts.has(doc.path) && paths.includes(doc.path)) {
      drafts.set(doc.path, doc.file.text)
    }
  }
  async function scan(progress: (done: number) => boolean) {
    const groups: BookSearchGroup[] = []
    for (let i = 0; i < paths.length; i += searchBatchSize) {
      const batch = paths.slice(i, i + searchBatchSize)
      const disk = batch.filter(path => !drafts.has(path))
      const found = disk.length ? await read(disk, 0, 0) : []
      const indexed = new Map(found.map(group => [group.path, group]))
      for (const path of batch) {
        const draft = drafts.get(path)
        const group = draft === undefined ? indexed.get(path) : searchBookText(path, draft, query, 0, 0)
        if (group && (group.count || group.error)) groups.push(group)
      }
      if (!progress(i + batch.length)) return
    }
    return groups
  }
  async function preview(groups: BookSearchGroup[], page: number) {
    const files = bookSearchPage(groups, page)
    const disk = files.filter(file => !drafts.has(file.path))
    const found = disk.length ? await read(disk.map(f => f.path), disk[0].offset, searchPageSize) : []
    return files.map(file => {
      const draft = drafts.get(file.path)
      const current = draft === undefined ? found.find(f => f.path === file.path)
        : searchBookText(file.path, draft, query, file.offset, file.limit)
      if (!current || current.hash !== file.hash || current.hits.length < file.limit) {
        throw new Error("查找期间文稿发生变化，请重新查找。")
      }
      return { ...current, hits: current.hits.slice(0, file.limit) }
    })
  }
  return { size: paths.length, drafts, scan, preview }
}

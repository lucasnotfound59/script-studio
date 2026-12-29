import { setImmediate } from "node:timers/promises"
import { z } from "zod"
import {
  bookSearchPaths, bookSearchScopes, searchBatchSize, searchBookText, searchPageSize, searchQueryLimit,
  type BookSearchGroup
} from "../shared/book-search.ts"
import { maxChars } from "../shared/types.ts"
import { type Book, Problem } from "./files.ts"

const request = z.strictObject({
  project: z.string(),
  query: z.string().min(1).max(searchQueryLimit).refine(q => !!q.trim() && !/[\r\n\0]/.test(q)),
  scope: z.enum(bookSearchScopes).default("body"),
  paths: z.array(z.string().min(1)).min(1).max(searchBatchSize).optional(),
  offset: z.int().min(0).max(maxChars).default(0),
  limit: z.int().min(0).max(searchPageSize).default(searchPageSize)
})

export async function bookSearch(book: Book, data: Record<string, unknown>): Promise<BookSearchGroup[]> {
  const { project, query, scope, paths, offset, limit } = request.parse(data)
  if (project !== book.info.id || !book.attached()) throw new Problem("作品目录已变化，请重新打开。", 409)
  const available = bookSearchPaths(book.info, scope)
  const requested = paths && new Set(paths)
  const files = requested ? available.filter(path => requested.has(path)) : available
  if (paths && files.length !== paths.length) throw new Problem("查找范围已变化，请刷新目录后再试。", 409)

  // Count every occurrence, but never retain whole manuscripts or materialize
  // more snippets than the visible page. Yield between reads for autosave.
  const groups: BookSearchGroup[] = []
  let remaining = limit
  let nextYield = performance.now() + 8
  for (const path of files) {
    if (performance.now() >= nextYield) {
      await setImmediate()
      nextYield = performance.now() + 8
    }
    try {
      const doc = book.read(path)
      const group = searchBookText(path, doc.text, query, path === files[0] ? offset : 0, remaining)
      if (group.count) groups.push({ ...group, hash: doc.hash })
      remaining -= group.hits.length
    } catch (error) {
      // A damaged file should be visible to the author without hiding matches in
      // other chapters. Do not expose absolute filesystem paths in OS messages.
      if (!book.attached()) throw new Problem("作品目录已变化，请重新打开。", 409)
      if (!(error instanceof Problem) && !(error instanceof Error && "code" in error)) throw error
      groups.push({ path, count: 0, hits: [], error: error instanceof Problem ? error.message : "无法读取，请检查文件位置和权限。" })
    }
  }
  return groups
}

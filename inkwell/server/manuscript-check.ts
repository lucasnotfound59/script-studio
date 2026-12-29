import { z } from "zod"
import { chapterFiles, manuscriptLimit } from "../shared/manuscript-files.ts"
import { type Book, Problem } from "./files.ts"

const items = z.array(z.strictObject({
  path: z.string().min(1).max(1000),
  hash: z.string().regex(/^[a-f0-9]{64}$/)
})).min(1).max(5000)

// A last, bounded check in one server turn. Returning only a verdict keeps
// manuscript bytes out of the extra request, including any unsaved overlay.
export function checkManuscript(book: Book, files: unknown) {
  const selected = items.parse(files)
  const allowed = new Set(chapterFiles(book.info).map(f => f.path))
  let length = 0
  for (const { path, hash } of selected) {
    if (!allowed.delete(path)) throw new Problem("合稿清单有重复或未列入正文的文件，请重新选择。")
    const disk = book.read(path)
    if (disk.hash !== hash) return { valid: false, changed: path }
    length += disk.text.length
    if (length > manuscriptLimit) throw new Problem("稿件超过合稿上限，请分批导出。")
  }
  return { valid: true }
}

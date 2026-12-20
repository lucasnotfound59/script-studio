export interface SourceText { name: string; text: string }
export interface Batch extends SourceText { source: number; first: number; episode: number; offset?: number }
export const categories = ["扉页", "剧本正文", "小说正文", "人物小传", "世界设定", "故事大纲", "分集大纲", "分场表", "文风规范",
  "时间线", "伏笔", "秘密", "前情", "审稿意见", "创作笔记", "参考资料", "待核对"] as const
export type Category = typeof categories[number]
export type ImportMode = "novel" | "script" | "reference"
export interface SliceEdit {
  category?: Category; title?: string; episode?: number; continuation?: boolean
}
export interface ImportSlice {
  id: string; category: Category; suggested: Category; title: string; episode: number
  source: number; start: number; end: number; line: number; lastLine: number
  continuation: boolean; uncertain: boolean; destination: string
}
export interface ImportOptions {
  name: string; episodes?: number; minutes?: number; strict: boolean
  numbers: Record<string, number>; titles: Record<string, string>
  boundaries?:Record<string,boolean>
  mode?: "auto" | ImportMode; referenceProject?: string; corrections?: Record<string, SliceEdit>
}
export const initialOptions: ImportOptions = { name: "", strict: false, numbers: {}, titles: {} }
export interface Preview {
  token: string; name: string; total: number; people: string[]; warnings: string[]
  mode: ImportMode; slices: ImportSlice[]
  episodes: { id: string; number: number; title: string; scenes: number; original: number }[]
  files: { path: string; text: string }[]
}
export const maxBatch = 32_000
export const maxImport = 2_000_000
export const maxSources = 100
export const scriptExt = [".txt",".md",".markdown",".docx",".pdf",".doc",".rtf",".odt",".fountain",".epub",".csv",".json",".html",".htm",".srt",".vtt"]

function numberOf(str: string) {
  const digits = str.replaceAll("〇","零").replaceAll("两","二")
  if (/^\d+$/.test(digits)) return Number(digits)
  let total = 0, current = 0
  for (const s of digits) {
    if (s === "十" || s === "百") { total += (current || 1) * (s === "十" ? 10 : 100); current = 0 }
    else {
      const d = "零一二三四五六七八九".indexOf(s)
      if (d < 0) return 0
      current = current * 10 + d
    }
  }
  return total + current
}

export function episodeTag(line: string) {
  const raw = line.trim().normalize("NFKC").replace(/^[#*【[(\s]+/, "")
  if (raw.length > 100 || /(?:完|结束|剧终)[】)\]\s]*$/.test(raw)) return 0
  const m = /^(?:第\s*([一二三四五六七八九十百零〇两\d]{1,7})\s*[集回]|(?:EP(?:ISODE)?\.?\s*|E)(\d{1,3})\b)/i.exec(raw)
  const n = m ? numberOf(m[1] || m[2]) : 0
  return n <= 999 ? n : 0
}

export const numberedScene = /^\s*(?:#{1,6}\s*)?(\d{1,3})\s*[-—－.．–]\s*(\d{1,4})\s+(.+)$/u

// Only used to resume a partially processed 0.5 import with its original hashes.
export function batches(sources: SourceText[]) {
  if (sources.length > maxSources || sources.reduce((n, s) => n + s.text.length, 0) > maxImport)
    throw new Error("一次可导入 100 份文件、合计 200 万字符。请分批处理。")
  const result: Batch[] = []
  for (const [source, file] of sources.entries()) {
    if (!file.text.trim() || file.text.includes("\0") || file.text.length > 1_000_000)
      throw new Error("「" + file.name + "」为空、编码异常或超过 100 万字符。")
    const lines = file.text.split("\n")
    const named = file.name.normalize("NFKC").match(/第\s*[一二三四五六七八九十百零〇两\d]{1,7}\s*集|EP(?:ISODE)?\.?\s*\d{1,3}/i)
    let episode = episodeTag(named?.[0] ?? "")
    let start = 0
    while (start < lines.length) {
      let end = start, size = 0, marker = 0, scene = 0, count = 0
      while (end < lines.length) {
        const line = lines[end]
        if (line.length > maxBatch) throw new Error("单行超过 3.2 万字符，请先按场次换行。")
        if (size + line.length + (end > start ? 1 : 0) > maxBatch || end - start >= 2500) {
          if (marker > start) end = marker
          else if (scene > start) end = scene
          break
        }
        const n = episodeTag(line)
        if (n && ++count > 2) break
        if (n && count > 1) marker = end
        if (numberedScene.test(line)) scene = end
        size += line.length + (end > start ? 1 : 0)
        end++
      }
      const text = lines.slice(start, end).join("\n")
      const heading = episodeTag(lines[start])
      if (text.trim()) result.push({ source, name: file.name, text, first: start + 1, episode: heading || episode })
      for (let k = start; k < end; k++) episode = episodeTag(lines[k]) || Number(numberedScene.exec(lines[k])?.[1]) || episode
      start = end
    }
  }
  if (result.length > 240) throw new Error("拆分后超过 240 批，请减少本次文件。")
  return result
}

// Size limits are for transport only. Agents decide the semantic boundaries.
// These windows partition the source exactly, including CR-normalized newlines,
// empty lines, and a paragraph that may occupy several model requests.
export function readingWindows(sources: SourceText[]) {
  if (sources.length > maxSources || sources.reduce((n, s) => n + s.text.length, 0) > maxImport)
    throw new Error("一次最多导入 100 份、合计 200 万字符。")
  const output: Batch[] = []
  for (const [source, file] of sources.entries()) {
    const { text, name } = file
    if (!text.trim() || text.includes("\0") || text.length > 1_000_000)
      throw new Error("「" + name + "」为空、编码异常或超过 100 万字符。")
    let first = 1
    let offset = 0
    while (offset < text.length) {
      let end = Math.min(text.length, offset + maxBatch)
      const preview = text.slice(offset, end)
      let count = 0
      for (let i = 0; i < preview.length; i++) if (preview[i] === "\n" && ++count === 2200) {
        end = offset + i + 1
        break
      }
      if (end < text.length) {
        const part = text.slice(offset, end)
        // Prefer paragraph and sentence boundaries over a hard character cut.
        const near = [part.lastIndexOf("\n\n") + 2, part.lastIndexOf("\n") + 1,
          Math.max(...["。","！","？",".","!","?","；"].map(c => part.lastIndexOf(c))) + 1]
          .find(index => index >= part.length * 0.7)
        if (near) end = offset + near
        if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--
      }
      const content = text.slice(offset, end)
      output.push({ source, name, offset, text: content, first, episode: 0 })
      first += (content.match(/\n/g) ?? []).length
      offset = end
    }
  }
  if (output.length > 240) throw new Error("原稿分批超过 240 次，请减少本次文件。")
  return output
}

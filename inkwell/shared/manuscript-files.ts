import { maxChars, title, type Project } from "./types.ts"

export type ChapterFile = { path: string; selected: boolean }
export const manuscriptLimit = 4 * maxChars

// The sidebar's isChapter also admits loose notes. Only use chapter locations
// here, and never include an unnumbered file in a bulk selection by accident.
export const episodePath = /^正文\/第\d+集\.md$/
export const chapterNumber = /^(?:第\s*[一二三四五六七八九十百千万零〇两\d]+\s*[章回集节篇]|(?:chapter|episode|ch\.?|ep\.?)\s*\d+|序章|楔子|尾声|终章|番外|正文$)/i
// Classify complete labels rather than substrings in story titles. A chapter
// named “小人物” is different from a workbench file labelled “人物小传”.
const technical = /^(?:readme|agents|claude|gemini|credentials?|secrets?|tokens?|passwords?|config|auth|登录凭据|登录凭证|凭据|凭证|密钥|令牌|配置|提示词|模板|读取回执|回执)$/i
const material = /^(?:(?:故事|分集|章节|全书|剧情)?(?:大纲|细纲|提纲|分场表?|分镜|梗概|提要)|(?:人物|角色)(?:小传|卡|设定|关系表)|(?:写作|创作|参考|背景|研究)?(?:资料|素材|笔记)|世界观设定|写作包|审稿|审阅|审稿记录|历史版本|版本历史|操作记录|快照|备份|共写(?:草稿|记录)?|试读稿|工作稿|改稿建议|进度|清单|目录|说明|合稿|review|history|backup|outline|notes?|prompt|cowrite)$/i
const ambiguous = /^(?:人物|角色|小传|设定|世界观|参考|札记|备忘|伏笔|文风|前情|历史|对话|记忆|记录|日志|密码|登录|草稿|旧稿|旧版|副本|修订版|修订稿|修改稿|校对|批注|建议|候选|备注|修改意见|未采用|未采纳|弃稿|draft|copy|rev\d*|v\d+)$/i
const revision = /(?:\(\d+\)|修改意见|修改建议|备忘录|备注|未采用|未采纳|草稿|旧稿|副本\d*|修订稿|修改稿|审稿意见|批注|候选|待核对|待确认|笔记|大纲|审阅稿|备份|快照|记录表|建议稿|说明书)$/i

export function chapterFiles(book: Pick<Project, "files" | "studio">): ChapterFile[] {
  const result: ChapterFile[] = []
  for (const path of new Set(book.files)) {
    if (book.studio) {
      // This exact path form is the one Book.read strips workflow receipts from.
      if (episodePath.test(path)) result.push({ path, selected: true })
      continue
    }
    if (!/^(?:(?:正文|章节)\/)?[^/\\._\s][^/\\]*\.(?:md|markdown)$/i.test(path) || /[\p{Cc}\p{Cf}]/u.test(path)) continue
    const name = title(path).normalize("NFKC")
    const inBook = path.includes("/")
    const prefix = chapterNumber.exec(name)?.[0] ?? (inBook ? /^\d+(?=$|[\s._-])/.exec(name)?.[0] : undefined)
    if (!prefix && !inBook) continue
    const label = name.slice(prefix?.length ?? 0).trim()
    const parts = label.split(/[\s._·:—–()\[\]【】\-]+/).filter(Boolean)
    if (parts.some(s => technical.test(s) || material.test(s)) || /api[\s._-]*(?:keys?|密钥)/i.test(label)) continue
    if (!prefix && /^(?:密码|登录|历史|记录|日志)$/.test(label)) continue
    result.push({ path, selected: !!prefix && !parts.some(s => ambiguous.test(s)) && !revision.test(label) })
  }
  return result
}

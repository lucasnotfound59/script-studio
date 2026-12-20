import { hash, Problem, validName } from "./files.ts"
import type { Reviewed, Reading } from "./script-reading.ts"
import type { Fragment } from "./slices.ts"
import type { ImportMode, ImportOptions, Preview, SourceText } from "../shared/script.ts"

type FileSet = Preview["files"]
const numberTag = (n: number) => String(n).padStart(3, "0")
const ep = (n: number) => "第" + numberTag(n) + "集"
const oneLine = (text: string) => text.replace(/[\p{Cc}\u2028\u2029]+/gu, " ").replaceAll("|", "｜").trim()
const basename = (value: string, fallback: string) => {
  const clean = Array.from(oneLine(value).replace(/[\\/:：]/g, " ").replace(/^[._ ]+|[ .]+$/g, "")).slice(0, 44).join("").trim()
  return clean && !/^(?:AGENTS|CLAUDE|GEMINI|说明|导入原件|node_modules|dist)$/i.test(clean) ? clean : fallback
}
const quote = (text: string) => text.trim().split("\n").map(line => "> " + line).join("\n")

export function combine(pieces: Fragment[]) {
  return pieces.map((f,i) => {
    if (!i || (pieces[i-1].source === f.source && pieces[i-1].end === f.start)) return f.text
    return "\n" + f.text
  }).join("")
}

export function importMode(options: ImportOptions, pieces: Fragment[], results: Reading[]): ImportMode {
  if (options.referenceProject) return "reference"
  if (options.mode === "script" || options.mode === "novel") return options.mode
  if (!pieces.length) return "script"
  const length = (kind: "小说正文" | "剧本正文") => pieces.reduce((size,f) => size + (f.category === kind ? f.text.length : 0), 0)
  const novel = length("小说正文"), script = length("剧本正文")
  if (novel || script) return novel > script ? "novel" : "script"
  return pieces.some(p => ["分集大纲", "分场表"].includes(p.category)) || results.some(r => r.format === "剧本") ? "script" : "novel"
}

function groups(items: Fragment[], destination: (f: Fragment) => string) {
  const list = new Map<string, Fragment[]>()
  for (const piece of items) {
    const path = destination(piece)
    piece.destination = path
    const members = list.get(path) ?? []
    members.push(piece)
    list.set(path, members)
  }
  return list
}

function homeFor(f: Fragment) {
  if (f.category === "参考资料") return "参考资料/" + basename(f.title,"参考资料") + ".md"
  if (f.category === "分集大纲" || f.category === "分场表") {
    return "资料/" + f.category + (f.episode ? "/" + ep(f.episode) : "") + ".md"
  }
  return "资料/" + f.category + ".md"
}

export function plainProject(mode: "novel" | "reference", pieces: Fragment[], results: Reading[], warnings: Set<string>) {
  const files: FileSet = []
  const chapters: Preview["episodes"] = []
  const people = new Set<string>()
  const paths = new Map<string,string>()
  let order = 0
  const grouped = groups(pieces, piece => {
    const { category, title, episode } = piece
    if (category === "人物小传") people.add(title)
    // Preserve a continuous scene or chapter across context windows. No extra
    // characters are inserted when a window ends in the middle of a sentence.
    if (piece.continuation && paths.has(piece.mergeKey)) return paths.get(piece.mergeKey)!
    if (mode === "reference") {
      const file = category + "/" + numberTag(++order) + " " + basename(title,category) + ".md"
      paths.set(piece.id, file)
      return file
    }
    if (category === "小说正文") {
      const number = episode || ((chapters.at(-1)?.number ?? 0) + 1)
      if (chapters.some(c => c.number === number)) warnings.add("第 " + number + " 章出现多次，已分别保留。")
      const chapterTitle = basename(title.replace(/^第[一二三四五六七八九十百零〇两\d]+章\s*/, ""), "")
      const chapter = "第" + numberTag(number) + "章" + (chapterTitle ? " " + chapterTitle : "")
      const path = "正文/" + chapter + ".md"
      const actual = [...paths.values()].some(v => v.toLowerCase() === path.toLowerCase()) ?
        "正文/" + chapter + "（片段" + (order + 1) + "）.md" : path
      order++
      paths.set(piece.id, actual)
      chapters.push({ id: piece.id, number, original: episode, title: chapterTitle, scenes: 0 })
      return actual
    }
    if (category === "人物小传") return "人物/" + basename(title, "未命名人物" + numberTag(people.size)) + ".md"
    return homeFor(piece)
  })
  for (const [path, items] of grouped) {
    files.push({ path, text: combine(items) })
  }
  if (mode === "novel" && !grouped.has("资料/故事大纲.md")) {
    const synopsis = [...new Set(results.filter((_,i) => pieces.some(f => f.batch === i && f.category === "小说正文"))
      .map(r => oneLine(r.story)).filter(Boolean))].join("\n\n")
    files.push({ path: "资料/故事大纲.md", text: "# 故事大纲\n\n" + (synopsis ? "以下为 Agent 据正文整理的草稿，需核对。\n\n" + synopsis : "") + "\n" })
    warnings.add(synopsis ? "未找到独立大纲，已另存一份待核对的剧情梗概。" : "原文没有独立大纲，可以在写作前补充。")
  }
  if (mode === "novel" && !chapters.length) warnings.add("尚无小说正文，已保留全部资料，可稍后新建章节。")
  return { files, episodes: chapters, total: chapters.length, people: [...people] }
}

// Workbench-managed documents keep their official section names and receipts.
// Attach source quotations only in places that support free text.
export function assignScriptFiles(pieces: Fragment[], files: FileSet, remap: Map<number,number>, warnings: Set<string>) {
  const byPath = new Map(files.map(f => [f.path,f]))
  const grouped = groups(pieces.filter(p => !p.destination), p => {
    const n = remap.get(p.episode) ?? p.episode
    switch (p.category) {
      case "人物小传": {
        const card = [...byPath.keys()].find(path => path.toLowerCase().normalize("NFC") === ("人物/" + p.title + ".md").toLowerCase().normalize("NFC"))
        return card ?? "资料/待核对.md"
      }
      case "故事大纲":
      case "世界设定": return "设定/世界观与主线.md"
      case "文风规范": return "文风/规范.md"
      case "前情": return "资料/导入前情草稿.md"
      case "秘密": return "设定/秘密.md"
      case "伏笔": return "伏笔.md"
      case "分集大纲": return n ? "分集大纲/" + ep(n) + ".md" : homeFor(p)
      case "分场表": return n ? "分集大纲/" + ep(n) + "_分场.md" : homeFor(p)
      case "剧本正文": throw new Problem("有场次未定位到分集正文，请重新核对。")
      default: return homeFor(p)
    }
  })
  for (const [path, items] of grouped) {
    const file = byPath.get(path)
    if (!file && path.endsWith("_分场.md")) {
      const n = Number(/第(\d+)集/.exec(path)![1])
      files.push({ path, text: "【校验:SCENE" + numberTag(n) + "-r1】\n# " + ep(n) + " 分场表\n\n" +
        "| 场号 | 场景头 | 出场人物 | 本场任务 | 预计长度 |\n|---|---|---|---|---|\n\n> 导入原文\n" + quote(combine(items)) + "\n" })
      warnings.add(ep(n) + "原分场计划已附在分场表中。正式写作前请核对并确认场次。")
    } else if (!file && path.startsWith("分集大纲/")) {
      const n = Number(/第(\d+)集/.exec(path)![1])
      const title = oneLine(items[0].title) || "标题待定"
      const header = ep(n) + " " + title
      files.push({ path, text: "【校验:EP" + numberTag(n) + "-r1】\n# " + header + "\n\n## 梗概\n" + quote(combine(items)) +
        "\n\n## 场景\n\n## 结尾钩子\n\n" })
      byPath.get("分集大纲/总览.md")!.text += "| " + n + " | " + title + " | — | — | — |\n"
      warnings.add(ep(n) + "只有大纲，未虚构分场或正文。请在大纲阶段补充。")
    } else if (!file) {
      files.push({ path, text: combine(items) })
    } else if (path === "设定/世界观与主线.md") {
      const world = items.filter(f => f.category === "世界设定")
      const story = items.filter(f => f.category === "故事大纲")
      if (world.length) file.text = file.text.replace("\n## 硬规则", () => "\n" + quote(combine(world)) + "\n\n## 硬规则")
      if (story.length) file.text += "\n" + quote(combine(story)) + "\n"
    } else {
      const quoted = "\n> 导入原文\n" + quote(combine(items)) + "\n"
      const section = path.startsWith("人物/") ? "台词样例" : path.startsWith("分集大纲/") && !path.endsWith("_分场.md") ? "场景" :
        path === "文风/规范.md" ? "范例片段" : ""
      if (section) file.text = file.text.replace("\n## " + section, () => quoted + "\n## " + section)
      else file.text += "\n" + quoted
    }
  }
}

type Generated = Pick<Preview, "name" | "mode" | "total" | "people" | "episodes" | "files">
export function completePreview(project: Generated, sources: SourceText[], readings: Reviewed[], pieces: Fragment[],
                                warnings: Set<string>, options: ImportOptions) : Preview {
  const { files, name, mode } = project
  const reference = mode === "reference"
  sources.forEach((file,i) => files.push({ path: "导入原件/" + numberTag(i+1) + ".txt", text: file.text }))
  const tracked = new Set(files.map(f => f.path))
  const slices = pieces.map(piece => {
    if (!tracked.has(piece.destination)) throw new Problem("片段没有对应文件，未写入。")
    const { id, category, title, suggested, source, line, lastLine, start, end, uncertain, continuation, episode, destination } = piece
    return { id, category, title, suggested, source, line, lastLine, start, end, uncertain, continuation, episode, destination }
  })
  const models = [...new Set(readings.map(r => r.provider + " · " + r.model))]
  const report = [
    "# 《" + name + "》导入清单", "",
    "共 " + sources.length + " 份原稿、" + slices.length + " 个片段、" + new Set(slices.map(f => f.category)).size + " 个类别。原文定位已核对。",
    "由 " + models.map(oneLine).join("、") + " 整理。原稿与编辑器中的分类修订均保留来源。", "",
    mode === "script" ? "已导入 " + project.episodes.length + " 集正文。请从立项核对原稿，导入不产生读取回执、审稿、验收或正式前情。" :
      mode === "novel" ? "已导入 " + project.episodes.length + " 章正文。写作前请核对大纲及必读资料。" : "仅存入当前项目的参考资料库，不改动原章节、人物卡或验收进度。",
    "", "## 待核对", "", [...warnings].map(w => "- " + oneLine(w)).join("\n") || "请根据原稿核对分类。", "",
    "## 原始提取文本", "",
    ...sources.map((src,i) => "- 导入原件/" + numberTag(i+1) + ".txt　" + oneLine(src.name) + "　SHA-256 " + hash(src.text)),
    "", "## 分类与去向", "",
    ...slices.map(s => "- " + oneLine(sources[s.source].name) + " · 第 " + s.line + "–" + s.lastLine + " 行　" +
      "字符 [" + s.start + ", " + s.end + ")　" + s.category + "　" + oneLine(s.title) + " → " + s.destination + (options.corrections?.[s.id]||options.boundaries?.[s.id] ? "（人工核对）" : ""))
  ].join("\n") + "\n"
  files.unshift({ path: reference ? "导入清单.md" : "资料/导入清单.md", text: report })
  const used = new Set<string>()
  if (files.length > 4850) throw new Problem("文件总数太多，请减少本次导入内容。")
  for (const file of files) {
    for (const part of file.path.split("/")) if (part !== "导入原件") validName(part)
    const key = file.path.normalize("NFC").toLowerCase()
    if (used.has(key)) throw new Problem("归档文件「" + file.path + "」重名，请核对片段标题。")
    used.add(key)
    if (file.text.length > 1_000_000 || file.text.includes("\0")) throw new Problem("「" + file.path + "」过大或包含无效字符。")
  }
  const token = hash(JSON.stringify([mode, name, options.referenceProject, files, slices]))
  return { ...project, warnings: [...warnings], slices, token }
}

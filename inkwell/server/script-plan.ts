import { z } from "zod"
import { dirname, join, sep } from "node:path"
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmdirSync, writeFileSync } from "node:fs"
import { atomic, Book, hash, newStudio, Problem, studioConfig, validName } from "./files.ts"
import { batches, episodeTag, maxSources, numberedScene, readingWindows, type Preview, type Batch, type ImportOptions } from "../shared/script.ts"
import { classify, correction, type Fragment } from "./slices.ts"
import { importMode, plainProject, assignScriptFiles, completePreview, combine } from "./import-files.ts"
import { locate, reviewed, sourceHash, type Reading } from "./script-reading.ts"
import { planEpisodes, workflow } from "./studio.ts"
import { importRevision } from "./revisions.ts"
import type { Flow } from "../shared/workbench.ts"

const episodeNumber = z.int().min(1).max(999)
const requestSchema = z.strictObject({
  sources: z.array(z.strictObject({ name: z.string().min(1).max(255), text: z.string().min(1).max(1_000_000) })).min(1).max(maxSources),
  readings: z.array(reviewed).min(1).max(240),
  options: z.strictObject({
    name: z.string().trim().max(80), episodes: episodeNumber.optional(), minutes: z.int().min(1).max(600).optional(),
    strict: z.boolean(), numbers: z.record(z.string().regex(/^\d+_\d+$/), episodeNumber),
    titles: z.record(z.string().regex(/^\d+_\d+$/), z.string().trim().max(100)),
    mode: z.enum(["auto","script","novel","reference"]).optional(),
    referenceProject: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    boundaries: z.record(z.string().regex(/^\d+_\d+$/),z.boolean()).refine(o=>Object.keys(o).length<=4500).optional(),
    corrections: z.record(z.string().regex(/^\d+_\d+$/), correction).optional()
  })
})
export type ScriptPlanInput = z.input<typeof requestSchema>

type Person = Reading["people"][number]
type Scene = Reading["episodes"][number]["scenes"][number] & { source: Batch; body: string; fragment?: Fragment }
type Episode = { id: string; number: number; original: number; source: number; title: string;
  summaries: string[]; hooks: string[]; scenes: Scene[] }

const plain = (value: string) => value.replace(/[\p{Cc}\u2028\u2029]+/gu, " ").replaceAll("|", "｜").trim()
const compact = (list: string[]) => [...new Set(list.map(plain).filter(Boolean))]
const joinNotes = (list: string[], fallback = "原稿未交代") => compact(list).join(" ") || fallback
const nameParts = (value: string) => plain(value).replace(/[（(][^()（）]*[)）]/g, "").split(/[,，/、／\s]+/u)
const safeName = (name: string) => /^[\p{L}\p{N}·•_-]{1,40}$/u.test(name) &&
  !/^(_|说明$|无$|待核|无名$|人物$|角色$|AGENTS$|CLAUDE$|GEMINI$)/iu.test(name)
const pad = (n: number) => String(n).padStart(3, "0")
const code = (n: number) => "第" + pad(n) + "集"
const receipt = /^\s*【(?:本集读取回执|回执结束|校验[:：]|归档凭据)/u
const stamped = (tag: string, text: string, version = 1) => "【校验:" + tag + "-r" + version + "】\n" + text.trimEnd() + "\n"
const table = (cols: string[], rows: string[][]) => [cols, cols.map(() => "---"), ...rows]
  .map(row => "| " + row.map(cell => plain(cell) || "—").join(" | ") + " |").join("\n")
const blank = (name: string): Person => ({ name, code: "", identity: "", personality: "", voice: "", relations: "", habits: "" })
const looksLikeHeader = /^(?:第[一二三四五六七八九十百零〇两\d]+场|(?:INT|EXT|INT\/EXT)[.．\s]|场景\s*\d{1,3}[.．\s:：])/i

function groupScenes(batches: Batch[], results: Reading[], warnings: Set<string>, fragments?: Fragment[], edits?: ImportOptions["corrections"]) {
  const groups: Episode[] = []
  const notes: string[] = []
  const people = new Map<string, Person[]>()
  const examples = new Map<string, Set<string>>()
  const nameMap = new Map<string, string>()
  function remember(name: string, person?: Person) {
    if (!safeName(name)) return ""
    const key = name.normalize("NFC").toLowerCase()
    const id = nameMap.get(key) ?? name.normalize("NFC")
    nameMap.set(key, id)
    const entries = people.get(id) ?? []
    if (person) entries.push(person)
    people.set(id, entries)
    return id
  }
  const bodies = new Map<string, Fragment[]>()
  for (const f of fragments ?? []) if (f.category === "剧本正文") {
    const group = bodies.get(f.mergeKey) ?? []
    group.push(f)
    bodies.set(f.mergeKey, group)
  }
  batches.forEach((batch, k) => {
    const result = results[k]
    const lines = batch.text.split("\n")
    const relevant = fragments?.filter(s => s.batch === k && (s.category === "人物小传" || s.category === "剧本正文"))
    for (const fragment of relevant ?? []) {
      if (fragment.category === "人物小传" && !remember(fragment.title)) {
        fragment.category = "待核对"
        fragment.uncertain = true
        warnings.add("人物姓名不适合用作文件名，已保留在待核对区。")
      }
    }
    for (const person of result.people) {
      const name = plain(person.name)
      if (relevant && !relevant.some(s => s.text.includes(name))) continue
      if (!batch.text.includes(name) || !remember(name, person)) {
        warnings.add("未在原稿中确认人名「" + name + "」，请核对。")
      }
    }
    type Entry = { episode: Reading["episodes"][number]; scene: Reading["episodes"][number]["scenes"][number]; i: number; fragment?: Fragment }
    const all: Entry[] = relevant ? relevant.filter(f => f.category === "剧本正文" && !f.continuation).map(f => {
      const summary = result.episodes.find(ep => ep.number === f.episode)
      return { episode: summary ?? { number: f.episode, title: "", summary: "", hook: "", scenes: [] },
        i: f.episode, fragment: f, scene: { line: f.line, anchor: "", heading: f.title, cast: f.cast, goal: f.goal } }
    }) : result.episodes.flatMap((episode, i) => episode.scenes.map(s => ({ episode, scene: s, i })))
    const markers = new Set(all.map(entry => entry.scene.line))
    // A missed standard scene must not vanish into the previous scene body.
    if (!fragments) for (const [index, line] of lines.entries()) {
      const header = numberedScene.exec(line)
      const pos = batch.first + index
      if (!header || markers.has(pos)) continue
      const number = Number(header[1])
      if (!number || Number(header[2]) < 1) continue
      const i = result.episodes.findIndex(ep => ep.number === number)
      const episode = result.episodes[i] ?? { number, title: "", summary: "", hook: "", scenes: [] }
      all.push({ episode, i: i >= 0 ? i : 100 + number,
        scene: { line: pos, anchor: line, heading: header[3], cast: [], goal: "本场内容待核对" } })
      warnings.add(batch.name + " 第 " + pos + " 行的场次由本机补回，请核对分场。")
    }
    all.sort((a,b) => a.scene.line - b.scene.line)
    const before = lines.slice(0, all.length ? all[0].scene.line - batch.first : lines.length).join("\n").trim()
    if (!fragments && before) notes.push("### " + plain(batch.name) + " · 第 " + batch.first + " 行起\n\n" + before)
    if (!fragments && !all.length) {
      warnings.add(batch.name + " 第 " + batch.first + " 行起未识别出剧本场次，该段放入「导入附记」。")
      for (const e of result.episodes) if (e.summary) notes.push(plain(e.title) + "\n" + plain(e.summary))
    }
    all.forEach(({ episode: entry, scene, i, fragment }, index) => {
      const at = scene.line - batch.first
      const local = fragment ? combine(bodies.get(fragment.id)!).trim().split("\n") : undefined
      const line = (local ? local[0] : lines[at]).trim()
      const header = numberedScene.exec(line)
      const checked = header && Number(header[1]) > 0 && Number(header[2]) > 0 ? header : null
      const n = fragment?.episode || Number(checked?.[1]) || entry.number || batch.episode
      if (checked && entry.number && Number(checked[1]) !== entry.number) warnings.add("原稿场号与识别集号不一致，请核对第 " + scene.line + " 行。")
      const id = (fragment ? batch.source : k) + "_" + i
      let episode = groups.at(-1)
      if (fragment && n && checked && Number(checked[2]) > 1) {
        const prior = groups.filter(item => item.original === n)
        if (prior.length === 1 && prior[0].scenes.length + 1 === Number(checked[2])) episode = prior[0]
      }
      const continuation = !n && batch.first > 1 && index === 0 && episode?.source === batch.source
      const nextScene = fragment && checked && episode?.original === n && episode.scenes.length + 1 === Number(checked[2])
      if (!episode || (!nextScene && episode.source !== batch.source) || (!continuation && episode.id !== id && (!n || episode.original !== n)) ||
          (n && n !== episode.original)) {
        episode = { number: n, original: n, id, source: batch.source, title: plain(entry.title), summaries: [], hooks: [], scenes: [] }
        groups.push(episode)
      }
      if (!episode.summaries.includes(entry.summary)) episode.summaries.push(entry.summary)
      if (!episode.hooks.includes(entry.hook)) episode.hooks.push(entry.hook)
      const end = (all[index + 1]?.scene.line ?? batch.first + lines.length) - batch.first
      const headerRows = checked || looksLikeHeader.test(line) ? 1 : 0
      const raw = local ? local.slice(headerRows) : lines.slice(at + headerRows, end)
      while (raw.length && (!raw.at(-1)!.trim() || (!local && episodeTag(raw.at(-1)!)))) raw.pop()
      const cast = new Set<string>()
      for (const person of scene.cast.flatMap(nameParts)) {
        if (batch.text.includes(person)) {
          const name = remember(person)
          if (name) cast.add(name)
        }
      }
      for (const bodyLine of raw) {
        const row = bodyLine.trim().replace(/^\*{1,2}/,"")
        const actorList = /^(?:出场人物|人物|角色|出场)[：:](.*)/u.exec(row)
        if (actorList) {
          for (const person of nameParts(actorList[1])) {
            const name = remember(person)
            if (name) cast.add(name)
          }
          continue
        }
        const dialogue = /^([\p{L}\p{N}·_-]{1,16})(?:[（(][^（）()]{0,50}[)）])?[：:]\s*(.+)/u.exec(row)
        if (dialogue && !/^(时间|地点|旁白说明|场景|注|备注|字幕|音效|特写|镜头|内景|外景|画面|动作|场号|第.+集)$/u.test(dialogue[1])) {
          const name = remember(dialogue[1])
          if (!name) continue
          cast.add(name)
          const quotes = examples.get(name) ?? new Set<string>()
          if (quotes.size < 5 && dialogue[2].length <= 500) quotes.add(dialogue[2])
          examples.set(name, quotes)
        }
      }
      // Only canonical scene headers are reconstructed. Dialogue, punctuation
      // and directions are copied from the extraction, never generated by AI.
      const revised = fragment && edits?.[fragment.id]?.title
      const heading = plain(revised || checked?.[3] || scene.heading).replace(/^\d+[-—]\d+\s+/, "") || "时间待核 内外待核 地点待核"
      if (!checked) warnings.add(batch.name + " 第 " + scene.line + " 行采用整理后的场景头，请和原文核对。")
      const body = raw.map(s => receipt.test(s) ? "＞ " + s : s).join("\n").replace(/^\n+|\n+$/g, "")
      if (!body) warnings.add(batch.name + " 第 " + scene.line + " 行缺少场内正文，请补写。")
      episode.scenes.push({ ...scene, body, heading, cast: [...cast], goal: plain(scene.goal) || "待核对", source: batch, fragment })
    })
  })
  if (!groups.length && !fragments) throw new Problem("没有找到可以导入的场次。请添加包含正文、场景头和台词的剧本，或用参考资料库导入纯设定。")
  if (groups.length > 999 || people.size > 600) throw new Problem("本次集数或人物过多，请检查剧本格式。")
  return { groups, notes, people, examples }
}

function card(name: string, id: string, entries: Person[], samples: string[]) {
  const field = (key: keyof Person) => joinNotes(entries.map(p => p[key])).slice(0, 1600)
  const lines = ["# " + name, "", "## 固定设定", "- 年龄与身份：" + field("identity"),
    "- 性格：" + field("personality"), "- 口吻：" + field("voice"), "- 口头禅：原稿未单独标注",
    "- 关系：" + field("relations"), "- 禁忌（不会说的话、不会做的事）：原稿未单独标注",
    "- 习惯：" + field("habits"), "", "## 台词样例",
    ...(samples.length ? samples : [""]).map(s => "- " + name + "：" + s), "", "## 状态日志", ""]
  return stamped("R-" + id, lines.join("\n"))
}

function plotTables(results: Reading[], people: Map<string, Person[]>, total: number, warnings: Set<string>) {
  const plots: string[][] = [], secrets: string[][] = []
  const possible = { "伏笔": [] as string[], "秘密": [] as string[] }
  const seen = new Set<string>()
  for (const { clues } of results) {
    for (const clue of clues) {
      const detail = plain(clue.detail)
      if (!detail || seen.has(detail)) continue
      seen.add(detail)
      const related = compact(clue.related).filter(person => people.has(person))
      if (clue.end > 0 && clue.end <= total && clue.start <= clue.end && (clue.kind === "秘密" || clue.start > 0)) {
        if (clue.kind === "秘密") {
          secrets.push(["S" + String(secrets.length + 1).padStart(2,"0"), detail, related.join("、"), "—", String(clue.end), "—", "—"])
        } else {
          plots.push(["F" + String(plots.length + 1).padStart(2,"0"), detail, String(clue.start), String(clue.end), "待埋", "—", "—"])
        }
      } else possible[clue.kind].push("- " + detail + (clue.start ? "（第 " + clue.start + " 集起）" : ""))
    }
  }
  function pending(kind: "伏笔" | "秘密") {
    if (!possible[kind].length) return ""
    warnings.add("有 " + possible[kind].length + " 条" + kind + "缺少完整集号，已列入对应文件的待核对区。")
    return "\n\n## 导入待核对\n\n" + possible[kind].join("\n")
  }
  return {
    plots: stamped("FORESHADOW", "# 伏笔\n\n" + table(["编号", "内容", "埋设集", "计划回收集", "状态", "实际埋设集", "实际回收集"], plots) + pending("伏笔"), 2),
    secrets: stamped("SECRETS", "# 秘密\n\n" + table(["编号", "内容", "相关人物", "知情（自第几集）", "计划揭晓集", "实际知情（自第几集）", "实际揭晓集"], secrets) + pending("秘密"), 2),
    ids: (n: number) => plots.filter(row => row[2] === String(n) || row[3] === String(n)).map(row => row[0]).join("、")
  }
}

export function planScript(data: unknown): Preview {
  const { sources, options, readings } = requestSchema.parse(data)
  const smart = readings[0].result.slices !== undefined
  if (readings.some(r => (r.result.slices !== undefined) !== smart)) throw new Problem("不同版本的导入结果不能混用。")
  if ((options.mode === "reference") !== !!options.referenceProject) throw new Problem("请从当前作品的参考资料库发起分类。")
  if (!smart && (options.mode || options.referenceProject || options.corrections)) throw new Problem("旧版导入需要重新分析才能调整分类。")
  let parts: Batch[]
  try { parts = smart ? readingWindows(sources) : batches(sources) } catch (error) {
    throw new Problem(error instanceof Error ? error.message : "原稿格式有误。")
  }
  if (parts.length !== readings.length) throw new Problem("尚未读完所有批次，不能生成导入清单。")
  const results = readings.map((piece, index) => {
    if (piece.hash !== sourceHash(parts[index])) throw new Problem("分析后原稿发生变化，请重新阅读。", 409)
    return locate(parts[index], piece.result)
  })
  const warnings = new Set<string>(compact(results.flatMap(r => r.questions)))
  const fragments = smart ? classify(parts, sources, results.map(r => r.slices!), options, warnings) : []
  const mode = importMode(options, fragments, results)
  if (fragments.some(f => f.category === "剧本正文") && fragments.some(f => f.category === "小说正文"))
    warnings.add("原稿含小说及剧本，另一种正文会单独保存在资料中。")
  const titleHint = compact(results.map(r => r.name))[0] || sources[0].name.replace(/\.[^.]+$/, "")
  let name = options.name || plain(titleHint).replace(/[《》/\\:：]/g, " ").trim().slice(0, 80)
  if (!options.name) {
    try { validName(name) } catch {
      name = "导入剧本"
      warnings.add("没有识别到可以用作文件夹名称的剧名，请在预览里修改。")
    }
  }
  validName(name)
  if (mode !== "script") {
    const generated = plainProject(mode, fragments, results, warnings)
    return completePreview({ ...generated, name, mode }, sources, readings, fragments, warnings, options)
  }
  const { groups, notes, people, examples } = groupScenes(parts, results, warnings, smart ? fragments : undefined, options.corrections)
  if (!groups.length) warnings.add("没有识别到实写场次。已保留识别到的设定与资料，未创建虚构正文。")
  if (!options.minutes) warnings.add("请在立项时补充单集时长。")
  const numbers = new Set<number>()
  let last = 0
  for (const [idx, ep] of groups.entries()) {
    ep.id = ep.source + "_" + idx
    const override = options.numbers[ep.id]
    const taken = ep.original && numbers.has(ep.original)
    let n = override || ep.original
    if (!n || (taken && !override)) {
      n = last + 1
      while (numbers.has(n)) n++
      warnings.add("第 " + n + " 集的原始集号" + (taken ? "重复" : "不明确") + "，已按顺序暂排，请核对。")
    }
    if (n > 999 || numbers.has(n)) throw new Problem("集号重复或超过 999，请修改集号后更新预览。")
    numbers.add(n)
    ep.number = last = n
    ep.title = plain(options.titles[ep.id] || ep.title) || "标题待定"
  }
  const max = Math.max(1, ...numbers, ...fragments.filter(f => f.category === "分集大纲" || f.category === "分场表").map(f => f.episode))
  const total = options.episodes ?? max
  if (total < max) throw new Problem("总集数不能小于已识别的最大集号 " + max + "。")
  if (total !== numbers.size) warnings.add("共 " + total + " 集，还缺 " + (total - numbers.size) + " 集原稿。未提供的集保留待办，需要另补大纲。")
  if (!people.size) warnings.add("未识别出有姓名的人物。请在人物步骤补充小传。")
  const remap = new Map<number, number>()
  for (const ep of groups) {
    if (ep.original) remap.set(ep.original, remap.has(ep.original) ? 0 : ep.number)
  }
  for (const result of results) for (const clue of result.clues) {
    clue.start = remap.get(clue.start) ?? clue.start
    clue.end = remap.get(clue.end) ?? clue.end
  }
  groups.sort((a,b) => a.number - b.number)
  const files: Preview["files"] = []
  const add = (path: string, text: string) => {
    if (text.length > 1_000_000 || text.includes("\0")) throw new Problem("「" + path + "」过长或包含非法字符，请先拆分。")
    files.push({ path, text })
  }
  add("设定/项目配置.md", studioConfig(name, { ...options, name, episodes: total }))
  const content = results.filter((_,i) => !smart || fragments.some(f => f.batch === i &&
    !["待核对","审稿意见","参考资料","创作笔记","扉页"].includes(f.category)))
  const facts = compact(content.map(r => r.world))
  const story = compact(content.map(r => r.story))
  add("设定/世界观与主线.md", stamped("WORLD", "# 世界观与主线\n\n## 世界观\n" + (facts.join("\n") || "原稿未明确，待编剧补充") +
    "\n\n## 硬规则\n- 遵守已确认的时间、地点及人物关系。未交代的设定由编剧确认。\n\n## 主线\n" + (story.join("\n") || "待编剧补充"), 2))
  const sample = groups.flatMap(ep => ep.scenes).find(scene => scene.body)?.body.split("\n").filter(s => s.trim()).slice(0, 6).map(s => "> " + s).join("\n")
  add("文风/规范.md", stamped("STYLE", "# 文风规范\n\n## 硬规则\n- 对白占比下限：70%\n- 单段动作最多行数：2\n- 每场必须有场景头：是\n\n## 软规则\n- " +
    joinNotes(content.map(r => r.style), "保留原稿的叙事节奏和人物口吻。") + "\n\n## 范例片段\n" + (sample || "待编剧补充"), 2))
  const used = new Set<string>()
  for (const [person, rows] of people) {
    validName(person)
    let id = rows.map(p => p.code.toUpperCase()).find(s => /^[A-Z][A-Z0-9]{0,29}$/.test(s) && s !== "TEMPLATE" && !used.has(s))
    if (!id) {
      let index = used.size + 1
      do { id = "IMP" + pad(index++) } while (used.has(id))
    }
    used.add(id)
    const samples = [...examples.get(person) ?? []]
    if (!samples.length) warnings.add(person + "未找到可直接引用的台词，人物阶段请核对并补充。")
    add("人物/" + person + ".md", card(person, id, rows.length ? rows : [blank(person)], samples))
  }
  const plot = plotTables(content, people, total, warnings)
  add("伏笔.md", plot.plots)
  add("设定/秘密.md", plot.secrets)
  const overview: string[][] = [], locations: string[] = [], earlier: string[] = []
  for (const ep of groups) {
    const n = ep.number
    const title = "# " + code(n) + " " + ep.title
    const summary = joinNotes(ep.summaries, "待编剧补充")
    const outline: string[] = [], draft: string[] = [], rows: string[][] = []
    for (const [i, scene] of ep.scenes.entries()) {
      if (scene.fragment) for (const piece of fragments) {
        if (piece.mergeKey === scene.fragment.id) piece.destination = "正文/" + code(n) + ".md"
      }
      const num = n + "-" + (i + 1)
      const cast = scene.cast.join("、") || "—"
      const detail = num + " " + scene.heading
      outline.push("- " + detail + "：" + scene.goal)
      rows.push([num, scene.heading, cast, scene.goal, "约" + scene.body.replace(/\s/g, "").length + "字"])
      draft.push(detail + "\n" + (/^\s*人物[：:]/.test(scene.body) ? "" : "人物：" + cast + "\n") + scene.body)
      locations.push("- " + num + "　" + plain(scene.source.name) + " · 第 " + scene.line + " 行")
    }
    overview.push([String(n), ep.title, compact(ep.scenes.flatMap(s => s.cast)).join("、"), plot.ids(n), compact(ep.scenes.map(s => s.heading)).join("、")])
    add("分集大纲/" + code(n) + ".md", stamped("EP" + pad(n), title + "\n\n## 梗概\n" + summary + "\n\n## 场景\n" +
      outline.join("\n") + "\n\n## 结尾钩子\n" + joinNotes(ep.hooks, "原稿未明确，待确认")))
    add("分集大纲/" + code(n) + "_分场.md", stamped("SCENE" + pad(n), "# " + code(n) + " 分场表\n\n" +
      table(["场号","场景头","出场人物","本场任务","预计长度"], rows)))
    add("正文/" + code(n) + ".md", stamped("TXT" + pad(n), draft.join("\n\n")))
    earlier.push("## " + code(n) + " " + ep.title + "\n" + summary)
  }
  add("分集大纲/总览.md", stamped("OVERVIEW", "# 分集大纲总览\n\n" + table(["集","标题","出场人物","关联伏笔","场景"], overview), 2))
  add("资料/导入前情草稿.md", "# 导入前情草稿\n\n以下来自未验收的旧稿，仅用于核对。正式前情在每集验收后更新。\n\n" + earlier.join("\n\n") + "\n")
  const episodes = groups.map(e => ({ id: e.id, number: e.number, title: e.title, original: e.original, scenes: e.scenes.length }))
  if (smart) {
    assignScriptFiles(fragments, files, remap, warnings)
    return completePreview({ mode, name, total, people: [...people.keys()], episodes, files }, sources, readings, fragments, warnings, options)
  }
  if (notes.length) add("资料/导入附记.md", "# 分场前的原文与独立资料\n\n" + notes.join("\n\n") + "\n")
  sources.forEach((src,i) => add("导入原件/" + pad(i+1) + ".txt", src.text))
  const models = compact(readings.map(r => r.provider + " · " + r.model))
  const report = "# 《" + name + "》导入清单\n\n" + models.join("、") + " 参与整理，共 " + readings.length + " 批。\n\n" +
    "共导入 " + groups.length + " 集、" + locations.length + " 场、" + people.size + " 份人物小传。所有内容供编剧核对。场景头与人物行按工作台格式整理，正文来自原稿。\n\n" +
    "点「工作台进度」从立项开始，逐步确认人物和大纲。分场表和正文已预填，写作前仍须完成核读。导入不产生验收记录，正式前情未变。\n\n## 待核对\n\n" +
    ([...warnings].map(s => "- " + s).join("\n") || "请逐项复核人物、世界观和剧情。") + "\n\n## 原始提取文本\n\n" +
    sources.map((s,i) => "- 导入原件/" + pad(i+1) + ".txt　" + plain(s.name) + "　SHA-256 " + hash(s.text)).join("\n") +
    "\n\n## 分场来源\n\n" + locations.join("\n") + "\n"
  files.unshift({ path: "资料/导入清单.md", text: report })
  return { name, total, mode, slices: [], people: [...people.keys()], warnings: [...warnings], episodes, files, token: hash(JSON.stringify(files)) }
}

export async function installScript(parent: string, storage: string, data: unknown, token: string, current?: Book) {
  const parsed = requestSchema.parse(data)
  const plan = planScript(parsed)
  if (token !== plan.token) throw new Problem("导入内容或设置已改变，请更新预览后再确认。", 409)
  const reference = plan.mode === "reference"
  let folder = realpathSync(parent)
  if (reference) {
    if (!current || current.info.id !== parsed.options.referenceProject || current.root !== folder)
      throw new Problem("参考资料所选作品已变化，请返回原作品重试。", 409)
    if (plan.files.length + current.refresh().files.length > 4800) throw new Problem("该作品的文件较多，请减少本次导入。")
    folder = join(folder, "参考资料")
    if (!lstatSync(folder, { throwIfNoEntry: false })) mkdirSync(folder, { mode: 0o700 })
    if (!lstatSync(folder).isDirectory() || realpathSync(folder) !== folder) throw new Problem("参考资料目录不是本地普通文件夹。")
  }
  const target = join(folder, plan.name)
  const taken = () => new Problem("已有同名作品或资料夹。请修改名称并更新预览，已有文件不会覆盖。", 409)
  if (lstatSync(target, { throwIfNoEntry: false })) throw taken()
  const staging = mkdtempSync(join(folder, ".inkwell-import-"))
  const temp = plan.mode === "script" ? newStudio(staging, plan.name, { ...parsed.options, name: plan.name, episodes: plan.total })
    : join(staging,plan.name)
  if (plan.mode !== "script") mkdirSync(temp, { mode: 0o700 })
  if (plan.mode === "novel") for (const folder of ["资料","正文","人物","参考资料"])
    mkdirSync(join(temp,folder), { mode: 0o700 })
  // The preview is recomputed above, never accepted as a list of paths from
  // the model or the browser. Work only on a private copy of the template.
  for (const file of plan.files) {
    const path = join(temp, file.path)
    if (!path.startsWith(temp + sep)) throw new Problem("导入文件路径无效。")
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    if (realpathSync(dirname(path)) !== dirname(path)) throw new Problem("临时目录发生变化，已停止。")
    if (plan.mode === "script" && /^(?:设定\/(?:世界观与主线|项目配置|秘密)|分集大纲\/总览|文风\/规范|伏笔)\.md$/.test(file.path)) {
      if (readFileSync(path, "utf8") !== file.text) atomic(path, file.text)
    } else writeFileSync(path, file.text, { flag: "wx", mode: 0o600, flush: true })
  }
  if (plan.mode === "script") {
    await planEpisodes(temp)
    const state = await workflow<Flow>(new Book(temp, storage), { action: "inspect" })
    if (state.next !== "1-1" || state.active || state.tasks.some(t => t.status !== "待做")) {
      throw new Problem("无法确认新项目的待办任务，请检查工作台版本。")
    }
  }
  if (realpathSync(folder) !== folder || realpathSync(temp) !== temp) throw new Problem("目标文件夹已变化，已停止。")
  // Claim a new empty directory exclusively. The final rename cannot clobber
  // a nonempty directory, even if another writer adds a file in the meantime.
  try { mkdirSync(target, { mode: 0o700 }) }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") throw taken(); throw error }
  renameSync(temp, target)
  rmdirSync(staging)
  const book = reference ? current! : new Book(target, storage)
  if (reference) book.refresh()
  const scope = reference ? "参考资料/" + plan.name + "/" : ""
  const openPath = reference ? scope + "导入清单.md" : "资料/导入清单.md"
  const installed = { target: book.root, openPath, mode: plan.mode }
  const model = compact(parsed.readings.map(r => r.model)).join("、")
  try {
    for (const file of plan.files) {
      const path = scope + file.path
      if (book.info.files.includes(path)) importRevision(book, path, model)
    }
  } catch {
    return { ...installed, warning: "导入已完成，部分修改记录未能保存。原文副本与导入清单仍在作品目录。" }
  }
  return { ...installed, warning: "" }
}

import { existsSync, mkdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { atomic, hash, Problem, type Book } from "./files.ts"
import { workflow, type StageContext } from "./studio.ts"
import { defaults, isChapter, characterPath, type Flow, type Gate, type Preferences, type ReadingItem } from "../shared/workbench.ts"
import type { Mode } from "../shared/types.ts"

const preferences = z.object({
  novel: z.string().max(12000), script: z.string().max(12000),
  stages: z.record(z.string().min(1).max(60), z.string().max(30000)),
  creativity: z.enum(["preserve", "balanced", "explore"]).default("balanced"),
  required: z.array(z.string().min(1).max(1000)).max(120).nullable(),
  includePeople: z.boolean(), authorRequired: z.boolean()
}).strict()

function readLocal<T>(book: Book, file: string, fallback: T): T {
  const path = join(book.state, file)
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) as T : fallback
}
function writeLocal(book: Book, file: string, value: unknown) {
  mkdirSync(book.state, { recursive: true, mode: 0o700 })
  atomic(join(book.state, file), JSON.stringify(value, null, 2))
}
function pref(book: Book) {
  return preferences.parse(readLocal(book, "writing.json", defaults))
}
export function automaticReading(paths: string[]) {
  const candidates = paths.filter(f => !characterPath(f) && !isChapter(f) &&
    /大纲|世界观|设定|故事梗概|人物小传|文风|创作规则|写作规范/.test(f) &&
    !/^(审稿|写作包|参考资料)\//.test(f) && !/秘密|知情范围|未来剧情|结局|待核对|后续计划/.test(f))
  return candidates.length ? candidates : ["资料/故事大纲.md"]
}

export async function settings(book: Book) {
  const value = pref(book)
  const official = book.info.studio ? await workflow<Record<string, string>>(book, { action: "prompts" }) : {}
  return { value, auto: automaticReading(book.info.files), official, signature: hash(JSON.stringify(value)) }
}

export function saveSettings(book: Book, data: Record<string, unknown>) {
  const current = pref(book)
  if (data.signature !== hash(JSON.stringify(current))) throw new Problem("规则已在其他窗口更新，请重新打开设置。", 409)
  const next = preferences.parse(data.value)
  if (next.required) {
    next.required = [...new Set(next.required)]
    for (const file of next.required) {
      if (!book.info.files.includes(file) && !current.required?.includes(file)) throw new Problem("必读资料不在当前项目内。")
    }
  }
  if (!book.info.studio && next.required !== null && !next.required.length &&
      !(next.includePeople && book.info.files.some(characterPath))) throw new Problem("请至少保留一份写作前必读资料，或选择自动识别。")
  writeLocal(book, "writing.json", next)
}

function digestGate(value: Omit<Gate, "identity">): Gate {
  const { docs, creativity: _c, ...rest } = value
  void _c
  return { ...value, identity: hash(JSON.stringify([rest, docs.map(d => [d.path, d.hash])])) }
}

function novelGate(book: Book, path: string, mode: Mode, prefs: Preferences, withText: boolean): Gate {
  const required = prefs.required ?? automaticReading(book.info.files)
  const material = !isChapter(path) || required.includes(path)
  const stage = characterPath(path) ? "人物小传" : material ? "创作资料" : mode === "novel" ? "小说正文" : "剧本草稿"
  const records = readLocal<Record<string, string>>(book, "reading.json", {})
  const paths = new Set(material ? [] : required)
  if (!material && prefs.includePeople) for (const f of book.info.files.filter(characterPath)) paths.add(f)
  const docs: ReadingItem[] = []
  for (const name of paths) {
    if (!book.info.files.includes(name)) {
      docs.push({ path: name, missing: true, reviewed: false, hash: "" })
      continue
    }
    try {
      const file = book.read(name)
      const missing = !file.text.replace(/^#{1,6} .*$/gm, "").trim()
      docs.push({ path: name, hash: file.hash, missing, reviewed: !missing && records[name] === file.hash,
        ...(withText ? { text: file.text } : {}) })
    } catch (e) {
      if (!(e instanceof Problem) || ![404, 409].includes(e.status)) throw e
      docs.push({ path: name, hash: "", missing: true, reviewed: false })
    }
  }
  const absent = docs.find(d => d.missing)
  const unread = docs.filter(d => !d.reviewed).length
  const reason = !material && !docs.length ? "请在设置中选择写作前必读文档。" :
    absent ? "请先补全「" + absent.path + "」或调整清单。" :
    prefs.authorRequired && unread ? "开写前请阅读 " + unread + " 份资料。" : ""
  const prompt = [prefs[mode], prefs.stages[stage]].filter(Boolean).join("\n\n")
  return digestGate({ open: !reason, reason, stage, task: "", docs, prompt, creativity: prefs.creativity, authorRequired: prefs.authorRequired })
}

export function acknowledge(book: Book, path: string, mode: Mode, signature: string) {
  if (book.info.studio) throw new Problem("剧本请在工作台内核读写作包与分场表。")
  const gate = novelGate(book, path, mode, pref(book), false)
  if (gate.identity !== signature) throw new Problem("资料版本已改变，请重新阅读。", 409)
  if (!gate.docs.length || gate.docs.some(d => d.missing)) throw new Problem("先补齐缺少或空白的必读资料。")
  const marks = readLocal<Record<string, string>>(book, "reading.json", {})
  for (const item of gate.docs) marks[item.path] = item.hash
  writeLocal(book, "reading.json", marks)
}

export async function writingGate(book: Book, path: string, mode: Mode, withText = false): Promise<Gate> {
  const settings = pref(book)
  const independent = (f: string) => f.startsWith("参考资料/") || (book.info.studio && f.startsWith("资料/"))
  if (independent(path)) {
    const allowed = book.info.files.filter(f => f !== path && independent(f))
    return digestGate({ open: true, stage: "独立研读", task: "", docs: [], reason: "", allowed,
      prompt: settings.stages["独立研读"] ?? defaults.stages["独立研读"], creativity: settings.creativity, authorRequired: false })
  }
  if (!book.info.studio) return novelGate(book, path, mode, settings, withText)
  const flow = await workflow<Flow>(book, { action: "inspect" })
  const active = flow.active
  const step = active?.step || "未开始"
  const closed = (reason: string) => digestGate({ open: false, reason, stage: step, task: active?.id ?? "",
    docs: [], allowed: [], prompt: "", creativity: settings.creativity, authorRequired: true })
  if (!active) return closed("请从剧本工作台开始任务。")
  if (active.resume || active.pending || active.status === "待编剧确认") return closed("请先在工作台处理待确认的版本。")
  if (!active.targets.includes(path)) return closed("当前任务为「" + step + "」，请打开对应稿件。")
  if (step === "写作" && !active.reading) return closed("请先核读写作包和已确认的分场表。")
  try {
    const info = await workflow<StageContext>(book, { action: "context", task: active.id, path })
    const instructions = settings.stages[step] ?? info.prompt
    const prompt = [settings.script, info.extra, instructions, info.constraints].filter(Boolean).join("\n\n")
    const docs = info.documents.map(d => ({
      path: d.path, reviewed: true, missing: false, hash: hash(d.text), ...(withText ? { text: d.text } : {})
    }))
    const allowed = ["立项", "大纲"].includes(step)
      ? [...info.allowed, ...book.info.files.filter(independent)] : info.allowed
    return digestGate({ open: true, stage: step, task: active.id, reason: "", allowed, docs, prompt, creativity: settings.creativity, authorRequired: true })
  } catch (e) {
    if (!(e instanceof Problem)) throw e
    return closed(e.message)
  }
}

export async function allowWrite(book: Book, path: string, mode: Mode) {
  if (book.info.studio) {
    if (/^(?:资料|参考资料)\//.test(path)) return
    await workflow(book, { action: "canWrite", path })
    return
  }
  const gate = novelGate(book, path, mode, pref(book), false)
  if (!gate.open) throw new Problem(gate.reason, 428)
}

export async function injection(book: Book, path: string, mode: Mode, expected?: string) {
  const gate = await writingGate(book, path, mode, true)
  if (!gate.open) throw new Problem(gate.reason, 428)
  if (expected && gate.identity !== expected) throw new Problem("必读资料、工作步骤或提示词已改变，请核对后重试。", 428)
  return gate
}

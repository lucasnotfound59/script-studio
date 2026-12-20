import { createHash, randomUUID } from "node:crypto"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import {
  closeSync, cpSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync,
  readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync
} from "node:fs"
import { basename, dirname, join, resolve, sep } from "node:path"
import { maxChars, type DocumentData, type Project, type Snapshot, type StudioOptions } from "../shared/types.ts"
import { sample } from "./sample.ts"

export class Problem extends Error {
  status: number
  constructor(message: string, status = 400) {
    super(message)
    this.status = status
  }
}

export function hash(value: string | Buffer) {
  return createHash("sha256").update(value).digest("hex")
}

const template = resolve(import.meta.dirname, "../../template")
const filePattern = /\.(md|markdown)$/i
const ignoreName = /^(?:[._]|node_modules$|dist$|导入原件$|Word审阅稿$|AGENTS\.md$|CLAUDE\.md$|GEMINI\.md$|00_先读我\.md$)/i
const revision = /^【校验:([A-Z0-9-]+)-r(\d+)】[ \t]*(?:\n|$)/
const ensureDir = (dir: string) => mkdirSync(dir, { recursive: true, mode: 0o700 })

export function validName(name: string) {
  if (!name.trim() || /[\\/:\p{Cc}]/u.test(name) || ignoreName.test(name) ||
      name.length > 120 || name.trim() !== name || name.endsWith(".")) throw new Problem("请换个简短的文件名，不含斜线、冒号或首尾空格。")
}

function create(path: string, text: string) {
  try {
    writeFileSync(path, text, { flag: "wx", mode: 0o600, flush: true })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") throw new Problem("已存在同名文件，请换个名字。", 409)
    throw e
  }
}

// Create and fsync the new bytes in the destination directory. Never truncate a manuscript.
export function atomic(path: string, text: string, check?: () => void, mode = 0o600) {
  const tmp = join(dirname(path), ".inkwell-" + randomUUID())
  const fd = openSync(tmp, "wx", mode)
  try {
    try {
      writeFileSync(fd, text)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    check?.()
    renameSync(tmp, path)
  } finally {
    if (existsSync(tmp)) unlinkSync(tmp)
  }
}

function scan(root: string, folder = "", out: string[] = [], depth = 0) {
  if (depth > 16 || out.length > 5000) throw new Problem("目录过大，请只选择一部作品所在的文件夹。")
  for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
    const name = entry.name
    if (ignoreName.test(name) || entry.isSymbolicLink()) continue
    const rel = join(folder, name)
    if (entry.isDirectory()) scan(root, rel, out, depth + 1)
    if (entry.isFile() && filePattern.test(name)) out.push(rel)
  }
  return out
}

function verify(root: string, rel: string) {
  if (realpathSync(root) !== root) throw new Problem("文件夹已移动，请重新选择。", 409)
  let path = root
  for (const part of rel.split("/")) {
    if (!part || ignoreName.test(part) || part.includes("\\")) throw new Problem("路径无效。")
    path = join(path, part)
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (!stat || stat.isSymbolicLink()) throw new Problem("文件已移动或被替换。请另存草稿并刷新目录。", 409)
  }
  if (realpathSync(path) !== path || !path.startsWith(root + sep)) throw new Problem("只允许访问项目里的普通文件。")
  return path
}

export async function chooseFolder() {
  if (process.platform !== "darwin") throw new Problem("系统选取器需要 macOS。可通过 INKWELL_PROJECT 启动。")
  try {
    const result = await promisify(execFile)("osascript", [
      "-e", 'POSIX path of (choose folder with prompt "选择作品文件夹")'
    ], { timeout: 180_000 })
    return result.stdout.replace(/\n$/, "")
  } catch (e) {
    if (e instanceof Error && e.message.includes("-128")) return null
    throw new Problem("无法打开系统文件夹选取器，请检查本地服务的文件访问权限。")
  }
}

type Current = DocumentData & { front: string; raw: string; full: string; modeBits: number }
export type NewFile = { kind: "reference" | "chapter" | "episode" | "material" | "import" | "scene" | "outline" | "character"; name: string; content?: string; code?: string }

function directoryKey(root:string){
  const st=lstatSync(root,{bigint:true})
  if(!st.isDirectory()||st.isSymbolicLink()||realpathSync(root)!==root)throw new Problem("作品文件夹已移动，请重新选择。",409)
  return hash([st.dev,st.ino,st.birthtimeNs].join(":"))
}

export class Book {
  readonly folderId:string
  root: string
  state: string
  info: Project
  constructor(directory: string, storage: string, isSample = false) {
    this.root = realpathSync(directory)
    this.folderId=directoryKey(this.root)
    if (this.root === sep || this.root === template || this.root.startsWith(template + sep)) {
      throw new Problem("请选择作品文件夹，请勿直接编辑工具模板。")
    }
    const id = hash(this.root)
    this.state = join(storage, "books", id)
    this.info = { id, directory: this.root, name: basename(this.root), files: [], studio: false, sample: isSample }
    this.refresh()
  }

  attached(){
    try{return directoryKey(this.root)===this.folderId}catch{return false}
  }
  refresh() {
    if(!this.attached())throw new Problem("作品目录已移动，请重新选择。",409)
    const files = scan(this.root)
    const studio = files.includes("进度.md") && files.includes("设定/项目配置.md") &&
      lstatSync(join(this.root, "00_先读我.md"), { throwIfNoEntry: false })?.isFile() === true
    const visible = files.filter(f => !studio || basename(f) !== "说明.md")
    const order = (f: string) => f.startsWith("正文/") ? 0 : f.startsWith("设定/") ? 1 : 2
    // Chinese chapter numbers and regular Arabic sequence numbers sort naturally.
    const sortKey = (s: string) => s.replace(/第([一二三四五六七八九十百零〇两千]+)([章集回])/g, (_, digits: string, unit: string) => {
      let n = 0, part = 0
      for (const c of digits.replaceAll("两", "二").replaceAll("〇", "零")) {
        const scale = ({ 十: 10, 百: 100, 千: 1000 } as Record<string, number>)[c]
        if (scale) { n += (part || 1) * scale; part = 0 }
        else part = "零一二三四五六七八九".indexOf(c)
      }
      return "第" + (n + part) + unit
    })
    visible.sort((a, b) => order(a) - order(b) || sortKey(a).localeCompare(sortKey(b), "zh-CN", { numeric: true }))
    this.info = { ...this.info, files: visible, studio }
    if (studio) {
      this.info.progress = this.read("进度.md").text.split("\n")[0]
    }
    return this.info
  }

  private current(path: string): Current {
    if(!this.attached())throw new Problem("作品目录已变化，请重新打开。",409)
    if (!this.info.files.includes(path)) throw new Problem("请先从本项目的目录中选择文件。", 404)
    const full = verify(this.root, path)
    const stat = lstatSync(full)
    if (!stat.isFile() || stat.size > maxChars * 4) throw new Problem("仅支持不超过一百万字的 Markdown 文件。")
    const bytes = readFileSync(full)
    const raw = bytes.toString("utf8")
    if (raw.includes("\0") || !Buffer.from(raw).equals(bytes)) throw new Problem("请将这份文件转换为 UTF-8 文本后再打开。")
    let text = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n")
    const marker = this.info.studio ? text.match(revision) : null
    if (marker) text = text.slice(marker[0].length)
    // Workbench receipts are owned by the workflow. Keep them outside the editable document.
    const front = this.info.studio && /^正文\/第\d+集\.md$/.test(path)
      ? text.match(/^【本集读取回执】\n[\s\S]*?\n【回执结束】(?:\n|$)/)?.[0] ?? "" : ""
    text = text.slice(front.length)
    if (text.length > maxChars) throw new Problem("这份文稿过长，请分章打开。")
    const protectedFile = this.info.studio && (path === "进度.md" || path.startsWith("写作包/") || /^审稿\/(分场确认|历史版本|操作记录|验收快照|审稿起点)\//.test(path) || /^(前情\/|全剧阅读本\.)/.test(path))
    return { path, raw, front, full, modeBits: stat.mode & 0o777, text, hash: hash(bytes), revision: marker?.[0].trim(), readOnly: protectedFile }
  }

  read(path: string): DocumentData {
    const { path: rel, text, hash, revision, readOnly } = this.current(path)
    return { path: rel, text, hash, revision, readOnly }
  }

  save(path: string, before: string, text: string) {
    const current = this.current(path)
    if (current.readOnly) throw new Problem("这个文件由剧本工作台维护，请从工作台发起变更。")
    if (this.info.studio && /^正文\//.test(path) && /【(?:本集读取回执|回执结束)】/.test(text)) {
      throw new Problem("读取回执由工作台维护，请只填写正文。")
    }
    if (text.length > maxChars || text.includes("\0")) throw new Problem("无法保存，请检查字数上限和非法字符。")
    if (current.text === text) return this.read(path)
    const conflict = () => { throw new Problem("磁盘上的版本已改变，已暂停自动保存。", 409) }
    if (before !== current.hash) conflict()
    const marker = current.revision?.replace(/-r(\d+)】$/, (_, n: string) => "-r" + (Number(n) + 1) + "】")
    const bom = current.raw.startsWith("\uFEFF") ? "\uFEFF" : ""
    const updated = (marker ? marker + "\n" : "") + current.front + text
    const raw = bom + (current.raw.includes("\r\n") ? updated.replaceAll("\n", "\r\n") : updated)
    const last = this.history(path)[0]
    if (!last || Date.now() - last.created >= 10 * 60_000) this.snapshot(path, current.text, "自动备份")
    atomic(current.full, raw, () => {
      if (this.current(path).hash !== before) conflict()
    }, current.modeBits)
    return this.read(path)
  }

  private historyDir(path: string) {
    if (!this.info.files.includes(path)) throw new Problem("文件不在目录中。")
    return join(this.state, "history", hash(path))
  }

  history(path: string): Snapshot[] {
    const dir = this.historyDir(path)
    if (!existsSync(dir)) return []
    return readdirSync(dir).filter(id => /^\d+-[0-9a-f-]+-.+\.md$/.test(id)).sort().reverse().map(id => ({
      id, created: Number(id.split("-")[0]), reason: id.split("-").at(-1)!.slice(0, -3)
    }))
  }

  snapshot(path: string, text: string, reason: string) {
    const dir = this.historyDir(path)
    if (!/^[\p{Script=Han}AI]{2,16}$/u.test(reason)) throw new Problem("快照名称无效。")
    ensureDir(dir)
    const id = Date.now() + "-" + randomUUID() + "-" + reason + ".md"
    create(join(dir, id), text)
    return id
  }

  preview(path: string, id: string) {
    if (!this.history(path).some(s => s.id === id)) throw new Problem("未找到这个快照。", 404)
    return readFileSync(join(this.historyDir(path), id), "utf8")
  }

  create(spec: NewFile) {
    if(!this.attached())throw new Problem("作品目录已变更，未新建文稿。",409)
    const { kind, content = "" } = spec
    const name = spec.name.trim().replace(/\.(md|markdown)$/i, "")
    validName(name)
    let rel = name + ".md"
    let text = content
    const { studio, files } = this.info
    if (kind === "reference") {
      if (!content.trim()) throw new Problem("请提供资料正文。")
      rel = "参考资料/" + rel
    } else if (kind === "episode" || kind === "scene" || kind === "outline") {
      if (!/^\d{1,3}$/.test(name) || Number(name) < 1) throw new Problem("请填写 1 到 999 的集号。")
      const n = String(Number(name)).padStart(3, "0")
      const ep = "第" + n + "集"
      const prefix = kind === "episode" ? "TXT" : kind === "scene" ? "SCENE" : "EP"
      rel = kind === "episode" ? "正文/" + ep + ".md" : "分集大纲/" + ep + (kind === "scene" ? "_分场" : "") + ".md"
      if (kind === "episode") text = content || Number(n) + "-1 日 内 地点\n人物：\n△\n"
      else {
        const source = kind === "scene" ? "_分场模板.md" : "_细纲模板.md"
        text = readFileSync(join(template, "分集大纲", source), "utf8").replace(revision, "").replaceAll("NNN", n).replace(/^（.*）\n/gm, "")
      }
      if (studio) text = "【校验:" + prefix + n + "-r1】\n" + text
    } else if (kind === "character") {
      if (studio && (!spec.code || !/^[A-Z0-9]{1,30}$/.test(spec.code))) throw new Problem("请填写由大写拼音和数字组成的人物代号。")
      rel = "人物/" + name + ".md"
      const id = "R-" + spec.code
      if (studio && files.some(f => f.startsWith("人物/") && this.read(f).revision?.startsWith("【校验:" + id + "-r"))) {
        throw new Problem("人物代号重复，请在末尾增加数字。")
      }
      text = studio ? "【校验:" + id + "-r1】\n" +
        readFileSync(join(template, "人物", "_人物卡模板.md"), "utf8").replace(revision, "").replace(/^# .*$/m, () => "# " + name)
          .replace(/^（.*）\n/gm, "").replace("- 第N集：…", "").replace("- 人物名：", "- " + name + "：")
        : "# " + name + "\n\n## 身份与来历\n\n\n## 外貌与习惯\n\n\n## 欲望与困境\n\n\n## 人物关系\n\n\n## 语言与口吻\n\n\n## 经历与变化\n\n"
    } else if (kind === "material" || studio) {
      rel = "资料/" + rel
      text = content || "# " + name + "\n\n"
    } else {
      if (files.some(f => f.startsWith("正文/"))) rel = "正文/" + rel
      if (kind === "chapter") text = "# " + name + "\n\n"
    }
    if (text.length > maxChars || text.includes("\0")) throw new Problem("内容过长或包含非法字符。")
    const folder = dirname(rel)
    if (realpathSync(this.root) !== this.root) throw new Problem("文件夹已移动。")
    if (folder !== ".") {
      const directory = join(this.root, folder)
      if (!lstatSync(directory, { throwIfNoEntry: false })) mkdirSync(directory, { mode: 0o700 })
      verify(this.root, folder)
    }
    create(join(this.root, rel), text)
    this.refresh()
    return { project: this.info, path: rel }
  }
}

export function newNovel(parent: string, name: string, idea: string) {
  validName(name)
  const root = join(realpathSync(parent), name)
  try {
    mkdirSync(root, { mode: 0o700 })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") throw new Problem("这里已有同名作品。请换个书名，或直接打开已有作品。", 409)
    throw e
  }
  for (const folder of ["正文", "资料", "人物", "参考资料"]) mkdirSync(join(root, folder), { mode: 0o700 })
  create(join(root, "资料", "故事大纲.md"), "# 故事大纲\n\n" + idea + "\n")
  create(join(root, "正文", "第一章.md"), "# 第一章\n\n")
  return root
}

export function newStudio(parent: string, name: string, options?: StudioOptions) {
  validName(name)
  const root = join(realpathSync(parent), name)
  if (existsSync(root)) throw new Problem("已存在同名文件夹，请更换剧名。")
  mkdirSync(root, { mode: 0o700 })
  const filter = (file: string) => {
    if (lstatSync(file).isSymbolicLink()) throw new Problem("模板包含链接，已停止复制。")
    return !["__pycache__", ".DS_Store"].includes(basename(file)) && !file.endsWith(".pyc")
  }
  for (const child of readdirSync(template)) {
    cpSync(join(template, child), join(root, child), { recursive: true, errorOnExist: true, force: false, filter })
  }
  const config = join(root, "设定", "项目配置.md")
  atomic(config, studioConfig(name, options))
  return root
}

export function studioConfig(name: string, options?: StudioOptions) {
  const values: Record<string, string> = { 剧名: name, 剧种: "长集连续剧",
    集数: options?.episodes?.toString() ?? "", 单集时长: options?.minutes ? options.minutes + "分钟" : "",
    严格模式: options?.strict ? "开" : "关", 分段模式: "关", 阅读本自动生成间隔: "5", 导入批次大小: "2" }
  return readFileSync(join(template, "设定/项目配置.md"), "utf8").replace("CONFIG-r1", "CONFIG-r2")
    .replace(/^- ([^：\n]+)：$/gm, (line, key: string) => line + (values[key] || ""))
}

export class Library {
  storage: string
  books = new Map<string, Book>()
  private attach(root:string) {
    const book=new Book(root,this.storage,root===join(this.storage,"雾港来信"))
    // Project memory travels in .inkwell under its UUID. Bind this Mac's
    // separate chat/history store to the folder identity as well, so a rename
    // preserves the old path-based key and a new folder cannot inherit it.
    const folder=join(this.storage,"bindings")
    ensureDir(folder)
    const place=book.info.id
    const record=join(folder,"folder-"+book.folderId)
    const owner=join(folder,"path-"+place)
    let id=place
    if(existsSync(record)) {
      id=readFileSync(record,"utf8")
      if(!/^[0-9a-f]{64}$/.test(id))throw new Problem("本地作品标识异常，请检查应用支持目录。")
    }else{
      if(existsSync(owner)&&readFileSync(owner,"utf8")!==book.folderId)id=hash(place+book.folderId)
      atomic(record,id)
    }
    if(!existsSync(owner))atomic(owner,book.folderId)
    book.info.id=id
    book.state=join(this.storage,"books",id)
    return book
  }
  get(id: string) {
    const book = this.books.get(id)
    if (book) {
      if(!book.attached())throw new Problem("作品目录已变化，请保存副本后重新打开。",409)
      return book
    }
    // A surviving browser tab may reconnect after the local process restarts.
    const last = join(this.storage, "last.json")
    if (existsSync(last)) {
      const { root } = JSON.parse(readFileSync(last, "utf8"))
      if (typeof root === "string" && existsSync(root) && realpathSync(root) === root) {
        const reopened = this.attach(root)
        if(reopened.info.id!==id)throw new Problem("当前作品已变化，请重新打开。",409)
        this.books.set(id, reopened)
        return reopened
      }
    }
    throw new Problem("请重新打开作品文件夹。", 404)
  }
  constructor(storage: string) {
    this.storage = storage
    ensureDir(storage)
  }
  open(root: string) {
    const book = this.attach(root)
    this.books.set(book.info.id, book)
    atomic(join(this.storage, "last.json"), JSON.stringify({ root: book.root }))
    return book.info
  }
  initial() {
    const last = join(this.storage, "last.json")
    if (process.env.INKWELL_PROJECT) return this.open(process.env.INKWELL_PROJECT)
    if (existsSync(last)) {
      const { root } = JSON.parse(readFileSync(last, "utf8"))
      if (existsSync(root) && realpathSync(root) === root) return this.open(root)
    }
    return this.sample()
  }
  sample() {
    const root = join(this.storage, "雾港来信")
    if (!existsSync(root)) {
      for (const [path, text] of Object.entries(sample)) {
        ensureDir(dirname(join(root, path)))
        create(join(root, path), text)
      }
    }
    return this.open(root)
  }
}

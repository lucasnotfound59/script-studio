import { desktopMode, helper } from "./desktop.ts"
import { execFile } from "node:child_process"
import { resolve } from "node:path"
import { type Book, Problem } from "./files.ts"

// Only run the script shipped in this repository, never Python from an opened project.
const python = desktopMode ? helper("InkwellStudio") : "python3"
const tool = resolve(import.meta.dirname, "../../template/_工具/脚本/studio.py")

// Invoked exclusively for newly created projects. Subsequent workflow commands use the original queue protocol.
export function planEpisodes(root: string) {
  return new Promise<void>((accept, reject) => {
    execFile(python, ["-I", "-B", tool, "--root", root, "init-episodes"], { timeout: 12000 }, err => {
      if (err) reject(new Problem("已创建项目文件夹，但未能生成分集任务。请检查 Python 后用原工作台初始化分集。"))
      else accept()
    })
  })
}

export function styleReport(book: Book, path: string) {
  const episode = /^正文\/第(\d{3})集\.md$/.exec(path)
  if (!episode || !book.info.studio) throw new Problem("请先打开剧本工作台的分集正文。")
  for (const name of [path, "文风/格式.md", "文风/规范.md"]) book.read(name)
  return new Promise<string>((accept, reject) => {
    execFile(python, ["-I", "-B", tool, "--root", book.root, "check-style", String(Number(episode[1]))],
      { timeout: 10_000, maxBuffer: 100_000 }, (err, stdout, stderr) => {
        if (err?.code === 2 && stderr.trim().startsWith("错误：")) {
          reject(new Problem(stderr.trim().slice(0, 600)))
          return
        }
        if (err && !(err.code === 1 && stdout.includes("违规"))) {
          reject(new Problem("文风检查未完成。请核对文风文件的格式和 Python 环境。"))
        } else accept(stdout.trim())
      })
  })
}

export interface StageContext {
  task: string
  step: string
  prompt: string
  extra: string
  constraints: string
  allowed: string[]
  documents: { path: string; text: string }[]
}

export function workflow<T>(book: Book, data: Record<string, unknown>): Promise<T> {
  if (!book.info.studio) return Promise.reject(new Problem("请先打开或新建剧本工作台项目。"))
  return new Promise((accept, reject) => {
    const bridge = resolve(import.meta.dirname, "workflow", "bridge.py")
    const child = execFile(python, ["-I", "-B", bridge, book.root],
      { timeout: 45000, maxBuffer: 32_000_000 }, (err, stdout, stderr) => {
        if (err) {
          console.error("Workflow command failed", err.code, stderr.split("\n").at(-2)?.split(":")[0])
          reject(new Problem("剧本工作台未完成操作。请检查 Python 3、项目权限和任务进度。", 500))
          return
        }
        try {
          const response = JSON.parse(stdout)
          if (response.error) reject(new Problem(response.error, 422))
          else accept(response.result)
        } catch (error) {
          reject(new Problem("工作台返回内容异常，未继续执行。" + (error instanceof SyntaxError ? "请核对项目结构。" : "")))
        }
      })
    child.stdin?.on("error", () => reject(new Problem("无法将操作发送给本地工作台。")))
    child.stdin?.end(JSON.stringify(data))
  })
}

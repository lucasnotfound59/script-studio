import { desktopMode, helper } from "./desktop.ts"
import { execFile } from "node:child_process"
import { Problem } from "./files.ts"
import { maxChars } from "../shared/types.ts"

export function extractLocal(bytes: Buffer, extension: string) {
  const pdf = extension === "pdf"
  if (!["pdf", "doc", "rtf", "odt", "html", "htm"].includes(extension)) throw new Problem("无法识别这种资料。")
  if (!pdf && process.platform !== "darwin") throw new Problem("此文件类型需要 macOS 文本转换器。")
  if (pdf && !bytes.subarray(0, 1024).includes("%PDF-")) throw new Problem("请检查文件是否是有效的 PDF。")
  const args = pdf && desktopMode ? [] : pdf ? ["-enc", "UTF-8", "-", "-"] :
    ["-convert", "txt", "-format", extension === "htm" ? "html" : extension, "-encoding", "utf-8",
      "-noload", "-nostore", "-stdin", "-stdout"]
  return new Promise<string>((resolve, reject) => {
    const child = execFile(pdf ? (desktopMode ? helper("InkwellPDF") : "pdftotext") : "textutil", args, { maxBuffer: maxChars * 4, timeout: 25000 },
      (error, stdout) => {
        if (error) {
          reject(new Problem(error.code === "ENOENT" ? "本机缺少文本提取工具。PDF 请先安装 Poppler，或导入纯文本版本。" :
            "本机无法提取文字，请检查文档是否加密、损坏或过大。"))
          return
        }
        const data = stdout.replaceAll("\f", "\n\n").replace(/\r\n?/g, "\n").trim()
        if (!data) { reject(new Problem("未识别到文字。扫描件请先完成 OCR 再导入。")); return }
        if (data.length > maxChars) { reject(new Problem("超过单份资料的字数限制，请按章节拆分。")); return }
        resolve(data + "\n")
      })
    child.stdin?.on("error", error => {
      if ((error as NodeJS.ErrnoException).code !== "EPIPE") reject(new Problem("读取文档失败。"))
      // An early exit is reported by the execFile callback with its conversion error.
    })
    child.stdin?.end(bytes)
  })
}

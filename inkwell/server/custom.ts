import { request as httpRequest, type IncomingMessage } from "node:http"
import { request as httpsRequest } from "node:https"
import { Problem } from "./files.ts"
import { writingTask, StreamPreview, type Emit } from "./protocol.ts"
import type { CustomConfig } from "../shared/types.ts"

export function endpoint(base: string) {
  let url: URL
  try { url = new URL(base.trim()) } catch { throw new Problem("请填写完整的 API 地址。") }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) {
    throw new Problem("外部服务必须使用 HTTPS。本机服务可使用 HTTP。")
  }
  if (url.search || url.hash || url.username || url.password) throw new Problem("请勿在地址里填写密钥、账号或查询参数。")
  url.pathname = url.pathname.replace(/\/+$/, "")
  if (!url.pathname.endsWith("/chat/completions")) url.pathname = url.pathname.replace(/\/$/, "") + "/chat/completions"
  return url
}

type Message = { role: "user" | "assistant"; content: string }
type Chunk = { choices?: { delta?: { content?: string }; message?: { content?: string }; finish_reason?: string | null }[]; error?: unknown }

function sanitizeErrorText(text: string, secret?: string) {
  let cleaned = text.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim()
  if (secret && secret.length >= 6) cleaned = cleaned.split(secret).join("[已隐藏]")
  cleaned = cleaned.replace(/sk-[a-zA-Z0-9_-]{8,}/g, "[已隐藏]")
  return cleaned.length > 200 ? cleaned.slice(0, 200) + "…" : cleaned
}

export async function readUpstreamError(response: { destroy(): unknown } & AsyncIterable<unknown>, status: number, secret?: string) {
  const chunks: Buffer[] = []
  let size = 0
  try {
    for await (const part of response) {
      const buf = Buffer.isBuffer(part) ? part : Buffer.from(String(part))
      const remain = 512 - size
      if (remain <= 0) break
      chunks.push(buf.length > remain ? buf.subarray(0, remain) : buf)
      size += Math.min(buf.length, remain)
      if (size >= 512) break
    }
  } catch {
    // Fall back to HTTP status alone when the error body cannot be read.
  } finally {
    response.destroy()
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim()
  let detail = ""
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as { error?: { message?: unknown } | string; message?: unknown }
      if (typeof parsed.error === "string") detail = parsed.error
      else if (parsed.error && typeof parsed.error.message === "string") detail = parsed.error.message
      else if (typeof parsed.message === "string") detail = parsed.message
    } catch {
      if (!raw.startsWith("<")) detail = raw
    }
  }
  const safe = detail ? sanitizeErrorText(detail, secret) : ""
  return "自定义 API 返回 HTTP " + status + (safe ? "：" + safe : "") + "，请检查地址、模型及授权。"
}

export async function testCustom(config: CustomConfig, signal: AbortSignal) {
  const url = endpoint(config.base)
  try {
    const body = JSON.stringify({
      model: config.model,
      max_tokens: 1,
      stream: false,
      messages: [{ role: "user", content: "hi" }]
    })
    const send = url.protocol === "https:" ? httpsRequest : httpRequest
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const outgoing = send(url, {
        method: "POST", agent: false,
        headers: {
          "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body), "Accept-Encoding": "identity",
          ...(config.key ? { Authorization: "Bearer " + config.key } : {})
        },
        signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)])
      }, resolve)
      outgoing.on("error", reject)
      outgoing.end(body)
    })
    const status = response.statusCode ?? 0
    if (status < 200 || status >= 300) {
      throw new Problem(await readUpstreamError(response, status, config.key), 502)
    }
    response.destroy()
    return { ok: true, model: config.model, status, message: "连接成功（HTTP " + status + "，模型：" + config.model + "）。" }
  } catch (error) {
    if (error instanceof Problem) throw error
    throw new Problem("自定义 API 连接失败，请检查地址、网络或 TLS 证书。", 502)
  }
}

export async function askCustom(config: CustomConfig, prompt: string, prior: Message[], emit: Emit, signal: AbortSignal, task = writingTask) {
  const url = endpoint(config.base)
  const preview = new StreamPreview(emit)
  emit({ type: "status", message: "正在连接 " + url.host + "…" })
  try {
    const body = JSON.stringify({
      model: config.model, stream: true,
      messages: [{ role: "system", content: task.instructions + "\nJSON schema: " + JSON.stringify(task.outputSchema) },
        ...prior, { role: "user", content: prompt }]
    })
    // The Mac runtime is JIT-less. node:http uses its native HTTP parser
    // without WebAssembly and never follows redirects to another provider.
    const send = url.protocol === "https:" ? httpsRequest : httpRequest
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const outgoing = send(url, {
        method: "POST", agent: false,
        headers: {
          "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body), "Accept-Encoding": "identity",
          ...(config.key ? { Authorization: "Bearer " + config.key } : {})
        },
        signal: AbortSignal.any([signal, AbortSignal.timeout(360_000)])
      }, resolve)
      outgoing.on("error", reject)
      outgoing.end(body)
    })
    const status = response.statusCode ?? 0
    if (status < 200 || status >= 300) {
      throw new Problem(await readUpstreamError(response, status, config.key), 502)
    }
    response.setEncoding("utf8")
    if (response.headers["content-type"]?.includes("application/json")) {
      let raw = ""
      for await (const part of response) {
        raw += part
        if (raw.length > 1_000_000) throw new Problem("自定义 API 的回复过长。")
      }
      const result = JSON.parse(raw) as Chunk
      const choice = result.choices?.[0]
      if (result.error || !choice?.message?.content || choice.finish_reason === "length") throw new Problem("自定义 API 未返回完整回复。")
      preview.delta(choice.message.content)
    } else {
      const reader = response[Symbol.asyncIterator]()
      let buffer = "", complete = false
      try {
        while (true) {
          const { value, done } = await reader.next()
          buffer += value || ""
          const lines = buffer.split(/\r?\n/)
          buffer = done ? "" : lines.pop()!
          if (buffer.length > 1_000_000) throw new Problem("自定义 API 的单条消息过长。")
          for (const line of lines) {
            if (!line.startsWith("data:")) continue
            const data = line.slice(5).trim()
            if (data === "[DONE]") { complete = true; break }
            const chunk = JSON.parse(data) as Chunk
            if (chunk.error) throw new Problem("自定义 API 报错，已停止接收。")
            const choice = chunk.choices?.[0]
            const token = choice?.delta?.content
            if (typeof token === "string") preview.delta(token)
            if (choice?.finish_reason === "stop") complete = true
            else if (choice?.finish_reason) throw new Problem("自定义 API 未返回完整回复。")
          }
          if (done || complete) break
        }
      } finally {
        response.destroy()
      }
      if (!complete || !preview.raw) throw new Problem("自定义 API 连接中断，没有应用任何修改。")
    }
    return { raw: preview.raw, model: config.model, deltas: preview.deltas }
  } catch (error) {
    if (error instanceof Problem) throw error
    throw new Problem("自定义 API 连接或解析失败，未自动重发。请检查兼容性。", 502)
  }
}

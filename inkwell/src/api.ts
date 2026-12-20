import type { RequestBody, StreamEvent } from "../shared/types.ts"
import type { Reviewed } from "../server/script-reading.ts"

export class ApiError extends Error {
  status: number
  constructor(message: string, status: number) { super(message); this.status = status }
}

async function request(path: string, data: unknown, signal?: AbortSignal) {
  let response
  try {
    response = await fetch("/api/" + path, {
      method: "POST", headers: { "Content-Type": "application/json", "X-Inkwell": "local" },
      body: JSON.stringify(data), signal
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new ApiError("本地服务未连接。请重新启动 Inkwell，保留此页面以便重试。", 0)
  }
  if (!response.ok) throw new ApiError((await response.json()).message, response.status)
  return response
}
export async function api<T>(path: string, data: unknown = {}): Promise<T> {
  const response = await request(path, data)
  return response.json()
}
export function errorText(error: unknown) {
  return error instanceof Error ? error.message : "操作未完成，请重试。"
}

export async function stream(req: RequestBody, signal: AbortSignal, receive: (e: StreamEvent) => void) {
  const response = await request("chat", req, signal)
  for await (const event of lines(response)) {
    if (event.type === "result") return event
    if (event.type !== "reading") receive(event)
  }
  throw new Error("回复中途断开，未应用建议。可重新连接后重试。")
}

export async function readScript(data: unknown, signal: AbortSignal, status: (text: string) => void) {
  const response = await request("script-read", data, signal)
  for await (const event of lines(response)) {
    if (event.type === "reading") return event.reading
    if (event.type === "preview" && event.reply) status(event.reply)
    if (event.type === "status") status(event.message)
  }
  throw new Error("阅读中断，已完成的批次会保留。")
}

async function* lines(response: Response) {
  if (!response.body) throw new Error("本地服务未返回数据。")
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ""
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += value
      const lines = buffer.split("\n")
      buffer = lines.pop()!
      for (const line of lines) {
        if (!line.trim()) continue
        const event = JSON.parse(line) as StreamEvent | { type: "reading"; reading: Reviewed }
        if (event.type === "error") throw new Error(event.message)
        yield event
      }
    }
  } finally { reader.releaseLock() }
}

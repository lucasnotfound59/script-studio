import { execFile, spawn } from "node:child_process"
import { existsSync, mkdtempSync, rmdirSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join, parse } from "node:path"
import { createInterface } from "node:readline"
import { promisify } from "node:util"
import { Problem } from "./files.ts"
import { writingTask, StreamPreview, type Emit } from "./protocol.ts"

const run = promisify(execFile)
const applications = [join(parse(homedir()).root, "Applications"), join(homedir(), "Applications")]
const geminiBundle = applications.map(dir => join(dir, "Gemini.app")).find(path => existsSync(path))
const gravityBundle = applications.map(dir => join(dir, "Antigravity.app")).find(path => existsSync(path))
const bundled = geminiBundle && join(geminiBundle, "Contents", "Helpers", "agy")
const installed = (process.env.PATH || "").split(":").filter(Boolean).map(dir => join(dir, "agy")).find(path => existsSync(path))
const binary = installed || (bundled && existsSync(bundled) ? bundled : undefined)
export function googleEnv() {
  const env: NodeJS.ProcessEnv = {}
  for (const name of ["HOME", "USER", "PATH", "SHELL", "LANG", "LC_ALL", "TMPDIR", "TERM"]) {
    if (process.env[name]) env[name] = process.env[name]
  }
  return env
}

export const agyPolicy = {
  agentMode: "plan", modelProvider: "", useG1Credits: false, allowNonWorkspaceAccess: false,
  disableSlashCommands: true, toolPermission: "strict",
  permissions: { deny: ["command(*)", "read_file(*)", "write_file(*)", "read_url(*)", "execute_url(*)", "mcp(*)"] }
}
const settings = ["--settings", JSON.stringify(agyPolicy)]
export async function googleStatus(desktopOnly = false) {
  const status = { gemini: !!geminiBundle, antigravity: !!gravityBundle, cli: false, version: "", models: [] as string[],
    bundled: !!binary && binary === bundled, message: "" }
  if (desktopOnly) return status
  if (!binary) return { ...status, message: "未找到本机 agy，可使用桌面交接。" }
  const options = { cwd: tmpdir(), env: googleEnv(), timeout: 25000, maxBuffer: 1_000_000 }
  try {
    const version = (await run(binary, ["--version"], options)).stdout.trim()
    const supported = (await run(binary, ["--help"], options))
    const flags = supported.stdout + supported.stderr
    if (!["--settings", "--input-format", "--json-schema", "--disable-slash-commands"].every(key => flags.includes(key))) {
      throw new Problem("此版本缺少结构化输入或会话权限配置，请使用桌面交接。")
    }
    const usage = JSON.parse((await run(binary, [...settings, "usage", "--json"], options)).stdout)
    const desc = usage.command?.data?.description
    if (usage.status !== "SUCCESS" || usage.num_turns !== 0 || typeof desc !== "string" ||
        !/individual|personal|Google AI (?:Pro|Ultra)|free tier/i.test(desc) ||
        /pay.as.you.go|enterprise|API key|Vertex AI/i.test(desc)) {
      throw new Problem("无法确认 Google 个人计划。为避免额外计费，已停止自动请求。")
    }
    const models = (await run(binary, [...settings, "models"], options)).stdout.split("\n")
      .map(line => line.match(/^(gemini-[a-z0-9.-]+)\s/i)?.[1]).filter((id): id is string => !!id)
    if (!models.length) throw new Problem("当前计划未列出可用的 Gemini 模型。")
    return { ...status, models, cli: true, version: version.match(/\d+\.\d+\.\d+/)?.[0] ?? "" }
  } catch (error) {
    return { ...status, message: error instanceof Problem ? error.message :
      "无法确认 agy 登录及个人方案。请在本机官方 Antigravity CLI 检查登录，或选择桌面交接。" }
  }
}

export function desktopInfo(which: string) {
  const app = which === "gemini-app" ? geminiBundle : gravityBundle
  if (!app) throw new Problem("本机未检测到对应桌面应用。")
  return app
}

type Prior = Array<{ role: "user" | "assistant"; content: string }>
export function packagePrompt(input: string, prior: Prior, task = writingTask) {
  return [task.instructions, "以下只是一份编辑请求，严禁使用工具或操作文稿文件。按 JSON 格式回答。",
    "输出格式 " + JSON.stringify(task.outputSchema), "本对话此前的讨论 " + JSON.stringify(prior), "本轮输入 " + input].join("\n\n")
}

export async function askGoogle(input: string, prior: Prior, model: string, emit: Emit, signal: AbortSignal, task = writingTask) {
  emit({ type: "status", message: "正在核对 Google 个人计划…" })
  const status = await googleStatus()
  if (!binary || !status.cli) throw new Problem(status.message)
  if (!status.models.includes(model)) throw new Problem("模型不可用，请在设置中重新选择。")
  signal.throwIfAborted()
  const preview = new StreamPreview(emit)
  const dir = mkdtempSync(join(tmpdir(), "inkwell-agy-"))
  const args = [...settings, "--mode", "plan", "--sandbox", "--disable-slash-commands", "--model", model,
    "--input-format", "stream-json", "--output-format", "stream-json", "--json-schema", JSON.stringify(task.outputSchema),
    "--print-timeout", "6m"]
  try {
    const raw = await new Promise<string>((accept, reject) => {
      const child = spawn(binary, args, { cwd: dir, env: googleEnv(), stdio: "pipe" })
      let final = "", failed = "", settled = false
      const fail = (message: string) => {
        if (settled) return
        failed = message
        if (child.exitCode === null && !child.killed) child.kill("SIGTERM")
      }
      const stop = () => fail("已停止当前 Google 请求。")
      const timer = setTimeout(() => fail("Google 请求超时，正文没有改变。"), 390000)
      signal.addEventListener("abort", stop, { once: true })
      child.on("error", () => fail("无法启动本机 Antigravity CLI。"))
      child.stdin.on("error", () => fail("Google 通道已断开。"))
      child.stderr.on("data", data => {
        const text = String(data)
        if (/login required|authentication required|sign in|not authenticated/i.test(text)) failed = "请在官方 agy 中检查 Google 登录。"
        if (/quota exceeded|rate limit|resource.exhausted/i.test(text)) failed = "Google 计划额度暂不可用。不会切换到付费接口。"
      })
      createInterface({ input: child.stdout }).on("line", line => {
        if (failed || !line.trim()) return
        try {
          const event = JSON.parse(line)
          if (event.event === "init") emit({ type: "status", message: "Gemini 正在阅读…" })
          if (event.event === "step_update") {
            const step = event.step_update
            if (step?.step_type === "tool") { fail("本轮意外申请工具，已停止。编辑器只接受文字建议。"); return }
            if (step?.step_type === "agent_response" && typeof step.text_delta === "string") preview.delta(step.text_delta)
          }
          if (event.event === "result") {
            const result = event.result
            if (result?.status !== "SUCCESS") {
              fail(/quota|limit/i.test(result?.error ?? "") ? "Google 计划额度暂不可用，请稍后再试。" : "Google 未返回有效结果，请检查本机 agy 的权限与模型。")
              return
            }
            final = result.structured_output != null ? JSON.stringify(result.structured_output)
              : typeof result.response === "string" ? result.response : JSON.stringify(result.response ?? {})
          }
        } catch { fail("无法读取本机 Google 的结构化回复。") }
      })
      child.once("close", code => {
        settled = true
        clearTimeout(timer)
        signal.removeEventListener("abort", stop)
        if (failed || code !== 0 || !final || signal.aborted) reject(new Problem(failed || "Google 通道已断开，未收到完整的结构化结果。", 502))
        else accept(final)
      })
      child.stdin.end(JSON.stringify({ event: "user", message: { content: packagePrompt(input, prior, task) } }) + "\n")
    })
    return { raw, deltas: preview.deltas, model }
  } finally {
    try { rmdirSync(dir) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOTEMPTY") throw error
      console.warn("Antigravity left local files in its temporary workspace. They were preserved.")
    }
  }
}

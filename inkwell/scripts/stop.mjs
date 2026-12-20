import { setTimeout as delay } from "node:timers/promises"
const origin = "http://127.0.0.1:" + Number(process.env.INKWELL_PORT || 4318)
let res
try {
  res = await fetch(origin + "/_health", { redirect: "error" })
} catch (error) {
  if (error.cause?.code !== "ECONNREFUSED") throw error
  process.stdout.write("Inkwell 未运行。\n")
  process.exit(0)
}
if (!res.ok || (await res.json()).app !== "inkwell-local") throw new Error("当前端口运行的是其他程序。")
const stopped = await fetch(origin + "/api/quit", {
  method: "POST", redirect: "error", headers: { Origin: origin, "Content-Type": "application/json", "X-Inkwell": "local" }, body: "{}"
})
if (!stopped.ok) throw new Error("无法关闭，请先停止生成。")
await stopped.json()
for (let i = 0; i < 40; i++) {
  try {
    await fetch(origin + "/_health", { redirect: "error", headers: { Connection: "close" }, signal: AbortSignal.timeout(800) })
  } catch (error) {
    if (error.cause?.code === "ECONNREFUSED") {
      process.stdout.write("Inkwell 已停止。\n")
      process.exit(0)
    }
    if (error.cause?.code !== "UND_ERR_SOCKET" && error.cause?.code !== "ECONNRESET") throw error
  }
  await delay(75)
}
throw new Error("未能确认服务已经停止。")

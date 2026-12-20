import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { makeServer } from "./http.ts"
import { DesktopBridge, desktopMode } from "./desktop.ts"

const storage = process.env.INKWELL_HOME ? resolve(process.env.INKWELL_HOME) :
  process.platform === "darwin" ? join(homedir(), "Library", "Application Support", "Inkwell") : join(homedir(), ".inkwell")
const desktop = desktopMode ? new DesktopBridge() : undefined
const port = desktop ? Number(process.argv[3] ?? 0) : Number(process.env.INKWELL_PORT || 4318)
const { server, codex } = makeServer(storage, desktop)
server.once("error", (error: NodeJS.ErrnoException) => {
  if (desktop) process.stdout.write(JSON.stringify({ event: "error", code: error.code }) + "\n")
  else process.stderr.write("无法启动 Inkwell，端口或权限异常。" + error.code + "\n")
  process.exitCode = 1
})
server.listen(port, "127.0.0.1", () => {
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Unexpected local address")
  if (desktop) desktop.attach(address.port, close)
  else process.stdout.write("Inkwell 已启动  http://127.0.0.1:" + address.port + "/\n")
})
let stopping = false
function close() {
  if (stopping) return
  stopping = true
  codex.disconnect()
  server.close()
  server.closeAllConnections()
  if (desktop) {
    process.stdin.pause()
    const deadline = setTimeout(() => process.exit(0), 5000)
    deadline.unref()
  }
}
process.on("SIGTERM", close)
process.on("SIGINT", close)

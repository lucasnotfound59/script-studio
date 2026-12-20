import { execFileSync, spawn } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, statSync, closeSync, openSync } from "node:fs"
import { resolve, join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"

process.chdir(resolve(import.meta.dirname, ".."))
const [major, minor] = process.versions.node.split(".").map(Number)
if (major < 22 || major === 22 && minor < 18) throw new Error("请安装 Node.js 22.18 或更新版本。")
const port = Number(process.env.INKWELL_PORT || 4318)
const address = "http://127.0.0.1:" + port + "/"
async function running() {
  let res
  try {
    res = await fetch(address + "_health", { signal: AbortSignal.timeout(1300), redirect: "manual" })
  } catch (error) {
    if (error.cause?.code === "ECONNREFUSED") return false
    throw new Error("无法确认端口状态，请检查本地网络。")
  }
  if (res.ok && res.headers.get("Content-Type")?.includes("application/json") &&
      (await res.json()).app === "inkwell-local") return true
  throw new Error("本机端口 " + port + " 已由其他应用占用。")
}

function latest(path) {
  const stat = statSync(path)
  if (!stat.isDirectory()) return stat.mtimeMs
  return Math.max(stat.mtimeMs, ...readdirSync(path).map(name => latest(join(path, name))))
}

if (!await running()) {
  if (!existsSync("node_modules/.bin/vite") || !existsSync("node_modules/.bin/tsc") || !existsSync("node_modules/zod") || !existsSync("node_modules/diff")) {
    process.stdout.write("正在安装本地依赖…\n")
    execFileSync("npm", ["ci", "--no-audit", "--no-fund", "--ignore-scripts", "--registry=https://registry.npmjs.org"], { stdio: "inherit" })
  }
  const sources = ["src", "shared", "index.html", "public", "package-lock.json", "vite.config.ts"].filter(existsSync)
  if (!process.env.INKWELL_DIST && (!existsSync("dist/index.html") || sources.some(p => latest(p) > latest("dist/index.html")))) {
    execFileSync("npm", ["run", "build"], { stdio: "inherit" })
  }
  mkdirSync(".runtime", { recursive: true, mode: 0o700 })
  const fd = openSync(".runtime/launcher.log", "a", 0o600)
  const child = spawn(process.execPath, ["server/main.ts"], { detached: true, stdio: ["ignore", fd, fd] })
  closeSync(fd)
  child.unref()
  for (let i = 0; i < 80; i++) {
    await delay(130)
    if (await running()) break
    if (child.exitCode !== null || i === 79) throw new Error("启动未完成，请检查 .runtime/launcher.log。")
  }
}

process.stdout.write("Inkwell 已就绪  " + address + "\n")
if (process.platform === "darwin" && process.env.INKWELL_NO_OPEN !== "1") execFileSync("open", [address])

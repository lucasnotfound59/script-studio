import { randomBytes, timingSafeEqual } from "node:crypto"
import { dirname, join } from "node:path"
import { createInterface } from "node:readline"
import type { IncomingMessage } from "node:http"

export const desktopMode = process.argv[2] === "--desktop"
export const helper = (name: string) => join(dirname(process.execPath), name)
type FolderKind = "open" | "novel" | "script"
type FolderRequest = { resolve: (path: string | null) => void; reject: (error: Error) => void }

// This private pipe connects the embedded process to its parent AppKit window.
// No credential, session port or chosen location is accepted from a web page.
export class DesktopBridge {
  private readonly secret = randomBytes(32).toString("hex")
  private pending = new Map<number, FolderRequest>()
  private seq = 0
  private emit(event: object) { process.stdout.write(JSON.stringify(event) + "\n") }

  authorize(req: IncomingMessage) {
    const cookie = req.headers.cookie?.split(/;\s*/).find(s => s.startsWith("InkwellWindow="))
    if (!cookie) return false
    const bytes = Buffer.from(cookie.slice("InkwellWindow=".length))
    return bytes.length === this.secret.length && timingSafeEqual(bytes, Buffer.from(this.secret))
  }

  choose(kind: FolderKind): Promise<string | null> {
    return new Promise((resolve, reject) => {
      if (this.pending.size) { reject(new Error("A folder panel is already open")); return }
      const id = ++this.seq
      this.pending.set(id, { resolve, reject })
      this.emit({ event: "folder", id, kind })
    })
  }

  attach(port: number, onExit: () => void) {
    const lines = createInterface({ input: process.stdin })
    lines.on("line", text => {
      try {
        const response = JSON.parse(text)
        if (response.event === "shutdown") { lines.close(); process.stdin.pause(); return }
        const job = this.pending.get(response.id)
        if (!job) return
        this.pending.delete(response.id)
        if (response.path === null || typeof response.path === "string") job.resolve(response.path)
        else job.reject(new Error("Invalid folder response"))
      } catch {
        process.stderr.write("Invalid desktop bridge message.\n")
      }
    })
    lines.once("close", () => {
      for (const job of this.pending.values()) job.resolve(null)
      this.pending.clear()
      onExit()
    })
    this.emit({ event: "ready", port, secret: this.secret })
  }
}

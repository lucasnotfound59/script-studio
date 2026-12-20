type CloseStatus = "saved" | "busy" | "working" | "composition" | "unsaved"

declare global {
  interface Window {
    webkit?: { messageHandlers?: { inkwell?: { postMessage(data: Record<string, string>): void } } }
    inkwellWindow?: {
      prepareClose(): Promise<CloseStatus>
      command(name: string): void
      updateNotice(version: string): void
    }
  }
}

const bridge = window.webkit?.messageHandlers?.inkwell
export const desktop = !!bridge

export function notifyWindow(action: "ready" | "title" | "theme" | "codexHelp" | "networkMode" | "updates", value = "") {
  bridge?.postMessage({ action, value })
}

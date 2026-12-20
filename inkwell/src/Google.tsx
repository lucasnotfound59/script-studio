import { useEffect, useState } from "react"
import { Copy, FolderOpen, Send, SquareArrowOutUpRight } from "lucide-react"
import { api, errorText } from "./api.ts"
import type { Destination, GoogleRoute, GoogleStatus, Transfer } from "../shared/types.ts"
import { Buttons } from "./ui.tsx"

export function GoogleOptions({ close, current, save, disabled }: {
  close: () => void; current?: Destination; save: (config: Destination) => Promise<void>; disabled: boolean
}) {
  const [status, setStatus] = useState<GoogleStatus>()
  const [error, setError] = useState("")
  const [route, setRoute] = useState<GoogleRoute>(current && "route" in current ? current.route : "antigravity")
  const [model, setModel] = useState("")
  const [consent, setConsent] = useState(false)
  useEffect(() => {
    let live = true
    setError("")
    setStatus(undefined)
    void api<GoogleStatus>("google", { desktop: route !== "antigravity" }).then(s => {
      if (!live) return
      setStatus(s)
      setModel((current && "route" in current && current.route === "antigravity" ? current.model : "") ||
        s.models.find(m => m.endsWith("-low")) || s.models[0] || "")
    }).catch(e => { if (live) setError(errorText(e)) })
    return () => { live = false }
  }, [current, route])
  const auto = route === "antigravity"
  const available = auto ? status?.cli && model : route === "gemini-app" ? status?.gemini : status?.antigravity
  return <>
    <label className="field">Google 接入方式<select value={route} onChange={e => { setRoute(e.target.value as GoogleRoute); setConsent(false) }}>
      <option value="antigravity">Antigravity CLI · 自动回复</option>
      <option value="gemini-app">Gemini App · 桌面交接</option>
      <option value="antigravity-app">Antigravity App · 桌面交接</option>
    </select></label>
    {!status && !error && <p className="hint" role="status">正在检查本机应用和个人计划，不发送文稿…</p>}
    {auto ? <>
      {status?.cli ? <><small>已检测到 agy {status.version} · {status.bundled ? "Gemini App 随附的 CLI" : "本机 CLI"}</small>
        <label className="field">Gemini 模型<select value={model} onChange={e => setModel(e.target.value)}>{status.models.map(v =>
          <option value={v} key={v}>{v}</option>)}</select></label></> : <p className="hint">{status?.message}</p>}
      <p className="hint">官方 agy 处理本次文字请求，使用 Google 个人计划。已请求关闭超额积分、API Key 路由及外部工具。每次只启动本轮子进程，不访问已有的桌面聊天历史。</p>
    </> : <>
      <p className="hint">点发送后在本机生成一份独立任务。你可以复制给桌面应用，或只让应用打开本次交接目录。生成的「回复.json」会自动进入建议审阅，也可粘贴回复。</p>
      <p className="hint">不读取桌面应用登录信息，不自动代发，不接管应用中的现有对话。交接文件保存在本机，桌面应用的额度与数据设置由你管理。</p>
      {status && !available && <p className="error">未找到相应的桌面应用。</p>}
    </>}
    <label className="check"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />
      {auto ? "我同意主动发送时把当前稿件、必读、作品记忆及引用资料、分工与本通道最近六轮讨论交给 Google 处理。" :
        "我了解交接包包含本次稿件、资料和对话上下文，只将本次任务交给所选应用。"}</label>
    {error && <p className="error">{error}</p>}
    <Buttons close={close}><button className="primary" disabled={!consent || disabled || !available} onClick={() => {
      void save({ route, model: auto ? model : route === "gemini-app" ? "Gemini App" : "Antigravity App" }).then(close).catch(e => setError(errorText(e)))
    }}>{auto ? "使用 Antigravity CLI" : "使用桌面交接"}</button></Buttons>
  </>
}

export function HandoffPanel({ task, project }: { task: Transfer; project: string }) {
  const [raw, setRaw] = useState("")
  const [notice, setNotice] = useState("")
  const action = async (type: string) => {
    try {
      if (type === "copy") {
        await navigator.clipboard.writeText(task.prompt)
        setNotice("已复制本轮提示和稿件，请粘贴到新对话中。")
      } else {
        await api("handoff", { project, id: task.id, action: type, raw: type === "import" ? raw : undefined })
        setNotice(type === "folder" ? "仅共享这个文件夹。让应用读「任务.md」，写入同目录的「回复.json」。" : "在桌面应用中新开一条对话，提交本轮任务。")
      }
    } catch (e) { setNotice(errorText(e)) }
  }
  return <section className="handoff">
    <strong>{task.label} · {task.version}</strong>
    <p>复制任务到桌面应用，或让它只读本次交接目录。请勿共享整部作品。</p>
    <div className="chips">
      <button onClick={() => void action("copy")}><Copy />复制任务</button>
      <button onClick={() => void action("app")}><SquareArrowOutUpRight />打开应用</button>
      <button onClick={() => void action("folder")}><FolderOpen />交接目录</button>
    </div>
    <p>自动等待「回复.json」，也可以在下方粘贴应用的 JSON 回复。</p>
    <textarea aria-label="桌面应用回复" rows={4} value={raw} onChange={e => setRaw(e.target.value)} />
    <button className="quiet" disabled={!raw.trim()} onClick={() => void action("import")}><Send />导入回复</button>
    {notice && <p className="hint">{notice}</p>}
  </section>
}

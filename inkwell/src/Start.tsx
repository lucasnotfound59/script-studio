import { useEffect, useRef, useState } from "react"
import { ArrowRight, BookOpen, ChevronRight, Clapperboard, Feather, FileInput, FolderOpen, Library, MessageCircle, ScrollText, X } from "lucide-react"
import { Buttons, Icon, Modal } from "./ui.tsx"
import { errorText } from "./api.ts"
import { desktop, notifyWindow } from "./native.ts"
import { modelBytes } from "../shared/memory.ts"
import { disk } from "./knowledge.ts"
import type { Destination, Project } from "../shared/types.ts"

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent)
const modKey = isMac ? "⌘" : "Ctrl+"
const shiftKey = isMac ? "⇧" : "Shift+"

export type StartAction = "open" | "sample" | "continue" | "novel" | "studio" | "guide" | "teach" | "skip" | "bring"
type WelcomeProps = {
  book?: Project; connected: boolean; guided: boolean; choose: (action: StartAction) => void
  busy: boolean; issue: string; availableVersion: string
  custom?: Destination; localOnly?: boolean
}

function statusText(connected: boolean, custom?: Destination, localOnly?: boolean) {
  if (custom) {
    if ("route" in custom) {
      return (custom.route === "antigravity" ? "Antigravity CLI" : custom.model) + " · 已配置"
    }
    return "自定义 API · " + custom.model + " · 已配置"
  }
  if (localOnly) return "纯本地写作 · 已暂停 AI 连接"
  return connected ? "Codex 已连接 · 发送时才联网推理" : "本地写作 · 可稍后连接 AI"
}

export function Welcome({ book, connected, availableVersion, guided, choose, busy, issue, custom, localOnly }: WelcomeProps) {
  const el = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = el.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  const aiReady = !!custom || (connected && !localOnly)
  return <dialog className="welcome" ref={el} aria-label="欢迎使用 Inkwell" onCancel={e => { e.preventDefault(); if (!busy) choose(guided ? "skip" : "continue") }}>
    <div className="welcome-art" aria-hidden="true">
      <div className="wordmark"><img alt="" src="/inkwell.svg" />Inkwell</div>
      <div className="welcome-quote">
        <span>渡船靠岸的时候，<br />雾还没有散。</span>
        <small>《雾港来信》 · 示例小说</small>
      </div>
      <img className="shore" alt="" src="/harbor.svg" />
    </div>
    <div className="welcome-choices">
      <Icon className="start-close" label="进入工作台" disabled={busy} onClick={() => choose(guided ? "skip" : "continue")}><X /></Icon>
      {guided && <div className="first-step">新手教程　1 / 4</div>}
      <h1>{guided ? "先选一部作品" : book && !book.sample ? "继续创作" : "开始创作"}</h1>
      <p>{guided ? <>接下来一起设置排版、AI 和写作规则。<br/>还没想好写什么？可以先试读示例。</> : <>作品保存在你选择的文件夹里。<br/>不用登录，也能离线写作。</>}</p>
      {book && !book.sample && <button className="continue-book" disabled={busy} onClick={() => choose("continue")}><BookOpen />
        <span>继续《{book.name}》</span><ArrowRight /></button>}
      <div className="welcome-list">
        <button disabled={busy} onClick={() => choose("novel")}><Feather /><span>新建小说<small>从大纲、人物和第一章开始</small></span><ChevronRight /></button>
        <button disabled={busy} onClick={() => choose("studio")}><Clapperboard /><span>新建剧本<small>从立项到分集、审稿和验收</small></span><ChevronRight /></button>
        <button disabled={busy} onClick={() => choose("bring")}><FileInput /><span>智能导入<small>由 AI 助手自动切片，分类整理小说或剧本</small></span><ChevronRight /></button>
        <button disabled={busy} onClick={() => choose("open")}><FolderOpen /><span>打开已有作品<small>选择小说或剧本的文件夹</small></span><ChevronRight /></button>
      </div>
      {issue && <p className="error">{issue}</p>}
      <div className="welcome-bottom">
        <button disabled={busy} onClick={() => choose("sample")}><BookOpen />试读示例</button>
        <button disabled={busy} onClick={() => choose("guide")}>使用指南</button>
        <button disabled={busy} onClick={() => choose(guided ? "skip" : "teach")}>{guided ? "跳过教程" : "新手教程"}</button>
      </div>
      <div className="start-status"><i className={aiReady ? "available" : ""} />{statusText(connected, custom, localOnly)}
        {desktop && <button className="push" onClick={() => notifyWindow("updates")}>{availableVersion ? "新版本 " + availableVersion : "软件更新"}</button>}
      </div>
    </div>
  </dialog>
}

export function NewNovel({ create, close }: { create: (name: string, idea: string) => Promise<boolean>; close: () => void }) {
  const [name, setName] = useState("")
  const [idea, setIdea] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  return <Modal title="新建小说" close={() => { if (!busy) close() }}>
    <form onSubmit={e => {
      e.preventDefault()
      setBusy(true); setError("")
      void create(name.trim(), idea.trim()).catch(e => setError(errorText(e))).finally(() => setBusy(false))
    }}>
      <label className="field">书名<input value={name} autoFocus required maxLength={72} placeholder="也可以先用暂定名" onChange={e => setName(e.target.value)} /></label>
      <label className="field">一句话大纲（选填）<textarea rows={4} maxLength={6000} placeholder="谁想做什么，又遇到了什么阻碍？" value={idea} onChange={e => setIdea(e.target.value)} /></label>
      <p className="hint">接下来选择存放作品的上级文件夹。Inkwell 会新建独立目录，准备第一章、大纲、人物和参考资料。已有同名作品会提示你换名。</p>
      {error && <p className="error" role="alert">{error}</p>}
      <Buttons close={() => { if (!busy) close() }}><button disabled={!name.trim() || busy} className="primary">选择存放位置</button></Buttons>
    </form>
  </Modal>
}

export function Guide({ connected, action, close }: {
  connected: boolean; action: (name: "welcome" | "config" | "transfer") => void; close: () => void
}) {
  const modelSize = disk(modelBytes)
  return <Modal title="使用指南" close={close}>
    <div className="learn">
      <section><Feather /><div><h3>从第一章开始</h3><p>先写几句故事大纲。打开第一章，点「查看必读」核对资料，确认后即可写作。在「写作设置」里可以调整清单和文风。</p></div></section>
      <section><Clapperboard /><div><h3>按步骤写剧本</h3><p>点「剧本工作台」开始立项。每个阶段的稿件和所需资料都在那里。分场与定稿由你确认。</p></div></section>
      <section><FileInput /><div><h3>把已有原稿搬进来</h3><p>点「智能导入」，选择混合文件、资料文件夹或粘贴原文。确认阅读服务后，AI 助手会自动切片分类。预览时可调整分类和分界，核对原文和文件去向。只想整理当前项目的资料，请从「参考资料库」进入。</p></div></section>
      <section><Library /><div><h3>让 AI 助手跟上你的修改</h3><p>左侧「作品记忆」能查人物、事件和近期修改。在「检索原文」试着搜一句话。点回复下方「存为作者决定」可跨对话沿用。右侧「本次上下文」列出准备提交的原文和来源，可取消可选引用。</p>
        <p>默认轻量检索无需下载。写作时点正文顶部的「作品记忆」即可选择标准模式，标准模式首次需要下载约 {modelSize} 本机模型。深度分析单独确认，提取的候选需你核对。</p></div></section>
      <section><Library /><div><h3>保存与找回</h3><p>正文会自动保存为通用文本，右下角显示保存状态。从时钟查看快照，从「审阅」核对改动。备份时请复制整个作品文件夹。</p></div></section>
      <section><MessageCircle /><div><h3>{connected ? "已连接 Codex" : "可选的 AI 助手协作"}</h3><p>{connected ? "选中文字，在右侧写要求。默认先展示建议，接受后才会写入。" : "可以直接写作。需要 AI 助手时，使用已登录的 Codex CLI，或在设置中选择 Google 或自定义服务。"}</p>
        <p>对话中点发送或按回车才会提交文稿。发送前可点「本次上下文」核对引用。智能导入和深度分析单独授权。</p>
        {!connected && desktop && <button className="text-btn" onClick={() => notifyWindow("codexHelp")}>查看 Codex 官方安装说明 ↗</button>}
      </div></section>
      <section><ScrollText /><div><h3>常用快捷键</h3><p>{modKey}S 保存　{modKey}F 查找　{modKey}B 加粗　{shiftKey}{modKey}F 专注</p>
        <button className="text-btn" onClick={() => action("transfer")}>从浏览器迁移对话</button></div></section>
    </div>
    <div className="buttons"><button className="quiet" onClick={() => action("config")}>AI 设置</button>
      <button className="primary" onClick={() => action("welcome")}>作品首页</button></div>
  </Modal>
}

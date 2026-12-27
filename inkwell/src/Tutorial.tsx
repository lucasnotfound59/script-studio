import { useEffect, useState } from "react"
import { ArrowLeft, ArrowRight, Check, CircleCheck, CloudOff, Feather, Moon, RotateCcw, Sun, X } from "lucide-react"
import type { Project, Destination } from "../shared/types.ts"
import { modelBytes, type MemorySettings, type MemoryStats } from "../shared/memory.ts"
import { disk, knowledge } from "./knowledge.ts"
import { fonts, initialType } from "./Typography.tsx"
import { desktop, notifyWindow } from "./native.ts"
import { errorText } from "./api.ts"
import { Modal } from "./ui.tsx"
import { VariantButtons } from "./WritingChoices.tsx"

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent)
const undoShortcut = isMac ? "⌘Z" : "Ctrl+Z"

export type Step = 0 | 1 | 2 | 3 | 4
type Props = {
  book: Project; step: Step; dark: boolean; style: typeof initialType; connected: boolean; custom?: Destination
  memoryMode: "light" | "standard"; openMemoryMode: () => void
  change: (value: typeof initialType) => void; theme: (value: boolean) => void
  previous: () => void; next: () => void; skip: () => void; settings: () => void; rules: () => void
  offline: () => Promise<void>; useCodex: () => Promise<void>; localOnly: boolean
  defer?: () => void
}

const practiceChoices = [
  { title: "留白", text: "雾还没有散。" },
  { title: "听觉", text: "雾里传来一声短哨。" },
  { title: "细节", text: "缆绳上凝着一排细小的水珠。" }
]

function Rehearsal() {
  const [practice, setPractice] = useState<"pending" | "accepted" | "rejected">("pending")
  const [variant, setVariant] = useState(0)
  const chosen = practiceChoices[variant].text
  return <div className="rehearsal">
    <div className="row"><b>挑一种写法，再试着接受</b><small>本地练习，不改原稿，不调用 AI 助手</small></div>
    {practice === "pending" && <VariantButtons options={practiceChoices} selected={variant} onChoose={setVariant} />}
    <div className="practice-sentence">渡船靠岸的时候，
      {practice === "pending" ? <><del>雾很大。</del><ins>{chosen}</ins></> :
        practice === "accepted" ? chosen : "雾很大。"}
    </div>
    <div className="row">{practice === "pending" ? <>
      <button className="quiet" onClick={() => setPractice("accepted")}><Check />接受建议</button>
      <button className="text-btn" onClick={() => setPractice("rejected")}><X />保留原文</button>
    </> : <>
      <button className="quiet" onClick={() => setPractice("pending")}><RotateCcw />撤销练习</button>
      <small>{practice === "accepted" ? `已换成建议。写作时按 ${undoShortcut} 就能撤销。` : "保留了原文。可以再试一遍。"}</small>
    </>}</div>
  </div>
}

export function Tutorial(p: Props) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [memStats, setMemStats] = useState<MemoryStats>()
  const [memMode, setMemMode] = useState<"light" | "standard">(p.memoryMode)
  const [memBusy, setMemBusy] = useState(false)
  const [memStatus, setMemStatus] = useState("")
  const { step, book, style, change, custom, connected } = p
  const modelSize = disk(modelBytes)
  useEffect(() => { setMemMode(p.memoryMode) }, [p.memoryMode])
  useEffect(() => {
    if (step !== 4) return
    let active = true
    void knowledge<MemoryStats>(book.id, "enable")
      .then(s => { if (active) { setMemStats(s); setMemMode(s.settings.mode) } })
      .catch(e => { if (active) setError("暂时无法读取作品记忆状态：" + errorText(e)) })
    return () => { active = false }
  }, [step, book.id])
  const setMemoryMode = async (mode: MemorySettings["mode"]) => {
    setMemBusy(true); setMemStatus(""); setError("")
    try {
      const current = memStats ?? await knowledge<MemoryStats>(book.id, "enable")
      await knowledge(book.id, "config", { settings: { ...current.settings, mode }, consent: false })
      const refreshed = await knowledge<MemoryStats>(book.id, "state")
      setMemStats(refreshed)
      setMemMode(refreshed.settings.mode)
      setMemStatus(mode === "standard" ? `已设为标准模式（首次检索需下载约 ${modelSize} 本机模型）。` : "已设为轻量模式。")
    } catch (e) { setError(errorText(e)) }
    finally { setMemBusy(false) }
  }
  const use = async (choice: "local" | "codex") => {
    setBusy(true); setError("")
    try {
      await (choice === "local" ? p.offline() : p.useCodex())
    } catch (e) { setError(errorText(e)) }
    finally { setBusy(false) }
  }
  const pauseTutorial = p.defer ?? p.skip
  const target = custom ? "route" in custom ? custom.route === "antigravity" ? "Antigravity CLI" : custom.model :
    "自定义 API · " + custom.model : p.localOnly ? "纯本地写作" : connected ? "Codex 订阅" : "暂未连接 AI 助手"
  return <Modal title="新手教程" wide close={() => { if (!busy && !memBusy) pauseTutorial() }}>
    <div className="tour">
      <div className="tour-nav" aria-label="设置进度">
        {["选择作品", "阅读排版", "AI 助手", "动笔之前"].map((name, i) =>
          <div key={name} className={i + 1 < step ? "done" : i + 1 === step ? "here" : ""} aria-current={i + 1 === step ? "step" : undefined}>
            <span>{i + 1 < step ? <Check /> : i + 1}</span>{name}</div>)}
      </div>
      <div className="tour-body">
        {step === 2 ? <>
          <h3>把书页调到你喜欢的样子</h3>
          <p className="hint">只改变阅读效果，正文仍是 Markdown。以后点工具栏里的 Aa 就能重新调整。</p>
          <div className="tour-layout">
            <div className="tour-preview" style={{ fontFamily: fonts[style.font]?.face, fontSize: style.size, lineHeight: style.height, fontWeight: style.weight }}>
              <Feather /><p style={{ textIndent: style.indent ? "2em" : "" }}>渡船靠岸的时候，雾还没有散。</p>
              <p style={{ textIndent: style.indent ? "2em" : "" }}>岸上有人喊她的小名。她循声望去，只看见一个穿蓝布衫的老人。</p>
            </div>
            <div>
              <div className="segment full">
                <button aria-pressed={!p.dark} className={p.dark ? "" : "selected"} onClick={() => p.theme(false)}><Sun />暖白</button>
                <button aria-pressed={p.dark} className={p.dark ? "selected" : ""} onClick={() => p.theme(true)}><Moon />深色</button>
              </div>
              <label className="field">正文字体<select value={style.font} onChange={e => change({ ...style, font: e.target.value as keyof typeof fonts })}>
                {Object.entries(fonts).map(([id, font]) => <option key={id} value={id}>{font.name}</option>)}</select></label>
              <label className="slider">字号<input type="range" min="13" max="34" value={style.size} aria-label="字号" onChange={e => change({ ...style, size: +e.target.value })} /><span>{style.size} px</span></label>
              <label className="slider">行距<input type="range" min="1.3" max="2.8" step="0.05" value={style.height} aria-label="行距" onChange={e => change({ ...style, height: +e.target.value })} /><span>{style.height} 倍</span></label>
              <label className="check"><input type="checkbox" checked={style.indent} onChange={e => change({ ...style, indent: e.target.checked })} />小说首行缩进两字</label>
            </div>
          </div>
        </> : step === 3 ? <>
          <h3>想不想请 AI 助手一起写？</h3>
          <p className="hint">离线也能写完一部作品。只有主动提交任务，所选服务才会收到本次文稿、要求和附带资料。设置时不消耗模型额度。</p>
          <div className="tour-services">
            <button disabled={busy} aria-pressed={!custom && connected && !p.localOnly} onClick={() => void use("codex")}>
              <span><b>Codex 订阅</b><small>{connected ? "已检测到本机 ChatGPT 登录。无需填写 API Key。" : "使用已登录的 Codex CLI。安装后点这里重新检查。"}</small></span>
              {!custom && connected && !p.localOnly ? <CircleCheck /> : <ArrowRight />}</button>
            <button disabled={busy} aria-pressed={!!custom} onClick={p.settings}>
              <span><b>Google 或自定义 API</b><small>选择 Antigravity、Gemini App 或自己的服务。可能单独计费。</small></span>
              {custom ? <CircleCheck /> : <ArrowRight />}</button>
            <button disabled={busy} aria-pressed={p.localOnly && !custom} onClick={() => void use("local")}>
              <span><b>纯本地写作</b><small>暂停自动检查新版，不连接 AI 助手，下次启动也不检查登录。以后可从右上角连接。</small></span>
              {p.localOnly && !custom ? <CircleCheck /> : <CloudOff />}</button>
          </div>
          {busy && <p role="status" className="hint">正在检查连接…</p>}
          {error && <p role="alert" className="error">{error}</p>}
          {!connected && !p.localOnly && !custom && (desktop
            ? <button className="text-btn" disabled={busy} onClick={() => notifyWindow("codexHelp")}>打开官方安装说明 ↗</button>
            : <a href="https://developers.openai.com/codex/cli/" target="_blank" rel="noreferrer">查看官方安装说明 ↗</a>)}
          <p className="hint">当前选择 · {target}{custom && "。切换作品或重开应用后需要重新选择，密钥不会保存。"}</p>
        </> : <>
          <h3 className="tour-title">准备好写《{book.name}》了</h3>
          <div className="tour-folder" title={book.directory}>{book.sample ? "这是可试写的示例作品，自己的原稿不会受影响。" : "自动保存到 " + book.directory}</div>
          <p>{book.studio ? "从「剧本工作台」查看下一步。先完成立项、人物和大纲。进入写作时，按提示核读本集写作包和分场表。" :
            "在左边选一章，点「查看必读」，核对大纲和人物后开始写。没有大纲时，先新建一份或指定已有资料。"}
            <button className="text-btn" onClick={p.rules}>设置提示词与必读资料</button></p>
          <Rehearsal />
          <p className="hint">左侧「作品记忆」会在本机整理已保存的章节。输入请求后，点右侧「本次上下文」核对必读、未保存的文字和引用。分工不同可以新开对话，采纳后在「审阅」查看改动。</p>
          <div className="tour-memory tour-memory-prominent">
            <div className="row"><b>先选择作品记忆模式</b><strong>{memMode === "standard" ? "标准模式 · 推荐" : "轻量模式 · 当前"}</strong></div>
            <p className="hint">标准模式会在本机按意思查找相似剧情，首次下载约 {modelSize} 模型。轻量模式不用下载，关键词查找更快，但同义改写和隐含线索召回较弱。</p>
            <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              <button className={memMode === "light" ? "primary" : "quiet"} disabled={memBusy} onClick={() => void setMemoryMode("light")}>设为轻量模式</button>
              <button className={memMode === "standard" ? "primary" : "quiet"} disabled={memBusy} onClick={() => void setMemoryMode("standard")}>设为标准模式</button>
              <button className="text-btn" disabled={memBusy} onClick={p.openMemoryMode}>详细说明</button>
            </div>
            {memStatus && <p className="hint" role="status">{memStatus}</p>}
            {error && <p role="alert" className="error">{error}</p>}
          </div>
        </>}
      </div>
      <div className="buttons">
        <button className="text-btn" disabled={busy || memBusy} onClick={p.previous}><ArrowLeft />上一步</button>
        <button className="text-btn push" disabled={busy || memBusy} onClick={p.skip}>永久跳过教程</button>
        <button className="quiet" disabled={busy || memBusy} onClick={pauseTutorial}>稍后继续</button>
        <button className="primary" disabled={busy || memBusy} onClick={p.next}>{step === 4 ? (book.studio ? "打开剧本工作台" : "开始写作") :
          step === 3 && !connected && !custom && !p.localOnly ? "稍后连接，继续" : "下一步"}<ArrowRight /></button>
      </div>
    </div>
  </Modal>
}

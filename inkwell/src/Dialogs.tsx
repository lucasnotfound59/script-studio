import { desktop, notifyWindow } from "./native.ts"
import { GoogleOptions } from "./Google.tsx"
import { useEffect, useState } from "react"
import { BookOpen, Check, Clock3, Download, Plus, Puzzle, RefreshCw, ShieldCheck } from "lucide-react"
import type { Destination, DocumentData, Project, Snapshot, Mode, StudioOptions } from "../shared/types.ts"
import type { Desk } from "./desk.ts"
import type { NewFile } from "../server/files.ts"
import { api, errorText } from "./api.ts"
import { Buttons, Modal } from "./ui.tsx"

type Close = { close: () => void }
const apiPresets = [
  { id: "deepseek", label: "DeepSeek", base: "https://api.deepseek.com", model: "deepseek-chat" },
  { id: "kimi", label: "Kimi（月之暗面）", base: "https://api.moonshot.cn/v1", model: "moonshot-v1-8k" },
  { id: "qwen", label: "通义千问", base: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-plus" },
  { id: "custom", label: "自定义服务", base: "", model: "" }
] as const
type ApiPreset = typeof apiPresets[number]["id"]
const normalizeBase = (value: string) => value.trim().replace(/\/+$/, "").toLowerCase()

export function ProviderDialog({ custom, connected, close, configure, connect, disconnect, busy, writing, knowledge, plugins, initialTab }: Close & {
  writing?: () => void; knowledge?:()=>void; plugins?: () => void
  initialTab?: "codex" | "google" | "api"
  custom?: Destination; connected: boolean; configure: (custom?: Destination) => Promise<void>;
  connect: () => Promise<void>; disconnect: () => Promise<void>; busy: boolean
}) {
  const activeTab: "codex" | "google" | "api" = custom ? ("route" in custom ? "google" : "api") : "codex"
  const [tab, setTab] = useState(initialTab ?? activeTab)
  const external = tab === "api"
  const stored = custom && "base" in custom ? custom : undefined
  const [base, setBase] = useState(stored?.base ?? "")
  const [model, setModel] = useState(stored?.model ?? "")
  const [key, setKey] = useState(stored?.key ?? "")
  const [preset, setPreset] = useState<ApiPreset>(() => {
    const found = apiPresets.find(item => item.base && normalizeBase(item.base) === normalizeBase(stored?.base ?? "") && item.model === stored?.model)
    return found?.id ?? "custom"
  })
  const [consent, setConsent] = useState(false)
  const [error, setError] = useState("")
  const [testNotice, setTestNotice] = useState("")
  const [testing, setTesting] = useState(false)
  const [working, setWorking] = useState(false)
  function validateCustomUrl() {
    const url = new URL(base.trim())
    if ((url.protocol !== "https:" && !(["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) && url.protocol === "http:"))
        || url.search || url.hash || url.username || url.password) {
      throw new Error("外部地址需用 HTTPS。本机可用 HTTP。请勿在地址里放密钥或查询参数。")
    }
    if (!model.trim()) throw new Error("请填写模型名称。")
    return url
  }
  async function runTest() {
    setTesting(true)
    setError("")
    setTestNotice("")
    try {
      const url = validateCustomUrl()
      const result = await api<{ ok: boolean; message: string }>("custom-test", {
        base: url.href, model: model.trim(), key: key.trim()
      })
      setTestNotice(result.message || "连接成功。")
    } catch (e) {
      setError(errorText(e))
    } finally {
      setTesting(false)
    }
  }
  async function run(action: () => Promise<void>) {
    setWorking(true)
    setError("")
    try { await action() } catch (e) { setError(errorText(e)) }
    finally { setWorking(false) }
  }
  return <Modal title="设置" close={close}>
    {writing && <button className="writing-link" onClick={writing}><BookOpen />自动提示词与写作前必读<span className="push">›</span></button>}
    {knowledge&&<button aria-label="作品记忆设置" className="writing-link" onClick={knowledge}><ShieldCheck/>作品记忆设置<span className="push">›</span></button>}
    {plugins && <button type="button" className="writing-link" onClick={plugins}><Puzzle />插件管理<span className="push">›</span></button>}
    {desktop && writing && <button className="writing-link" onClick={() => notifyWindow("updates")}><Download />软件更新与版本<span className="push">›</span></button>}
    <h3 className="kicker">AI 服务与隐私</h3>
    <div className="segment full">
      <button className={tab === "codex" ? "selected" : ""} onClick={() => setTab("codex")}>Codex 订阅{activeTab === "codex" ? "（当前使用中）" : ""}</button>
      <button className={external ? "selected" : ""} onClick={() => setTab("api")}>自定义 API{activeTab === "api" ? "（当前使用中）" : ""}</button>
      <button className={tab === "google" ? "selected" : ""} onClick={() => setTab("google")}>Google{activeTab === "google" ? "（当前使用中）" : ""}</button>
    </div>
    {tab === "google" ? <GoogleOptions current={custom} save={configure} close={close} disabled={busy} /> : <form onSubmit={e => {
      e.preventDefault()
      void run(async () => {
        if (external) {
          const url = validateCustomUrl()
          if (!consent) throw new Error("请确认服务商隐私说明。")
          await configure({ base: url.href, model: model.trim(), key: key.trim() })
        } else await configure()
        close()
      })
    }}>
      {external ? <>
        <p className="hint">使用兼容 Chat Completions 的服务。地址填写到版本路径，如本机的 http://127.0.0.1:1234/v1。密钥只在本页内存和当次请求中使用。</p>
        <label className="field">服务预设<select aria-label="服务预设" value={preset} onChange={e => {
          const next = apiPresets.find(item => item.id === e.target.value)!
          const baseChanged = normalizeBase(next.base) !== normalizeBase(base)
          setPreset(next.id); setBase(next.base); setModel(next.model); setTestNotice(""); setError("")
          if (baseChanged) { setKey(""); setConsent(false) }
        }}>{apiPresets.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
        <label className="field">服务地址<input type="url" required autoComplete="off" value={base} onChange={e => {
          const nextBase = e.target.value
          if (normalizeBase(nextBase) !== normalizeBase(base)) setConsent(false)
          setBase(nextBase); setPreset("custom"); setTestNotice("")
        }} placeholder="https://…/v1" /></label>
        <label className="field">模型名称<input required autoComplete="off" value={model} onChange={e => {
          setModel(e.target.value); setPreset("custom"); setTestNotice("")
        }} /></label>
        <label className="field">API Key（按服务需要）<input type="password" value={key} autoComplete="off" onChange={e => { setKey(e.target.value); setTestNotice("") }} /></label>
        <div className="row">
          <button type="button" className="quiet" disabled={testing || working || !base.trim() || !model.trim()} onClick={() => void runTest()}>
            <RefreshCw />{testing ? "测试中…" : "测试连接"}
          </button>
          <small className="hint">仅发送最小连接测试，不含稿件。</small>
        </div>
        {testNotice && <p className="hint" role="status">{testNotice}</p>}
        <p className="hint">每个服务与模型拥有独立的对话列表，切换后原有对话仍保留在原服务下。</p>
        <label className="check"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />
          我同意发送时将当前文稿、自动注入的必读资料和提示词、作品记忆与引用的文档和本服务最近 6 轮对话交给该地址。可能单独计费，不使用 Codex 订阅。</label>
      </> : <>
        <div className="auth-line"><ShieldCheck />{connected ? "已连接本机 Codex · ChatGPT 账号" : "尚未连接本机 Codex"}</div>
        <p>使用本机已有的 Codex 登录。发送时会提交当前文稿、选区、自动提示词、必读资料、作品记忆和引用资料。可在「本次上下文」核对。深度分析另行授权。推理会联网，受订阅额度和工作区规则约束。</p>
        <p className="hint">正文保存在项目文件夹。历史快照留在本机，对话与应急草稿保存在当前浏览器。Codex 会按自身设置保存会话。应用不读取登录凭证，也不自动切换服务。每个服务与模型拥有独立的对话列表。</p>
        {!connected && desktop && <div className="offline-help">
          <p className="hint">不用 AI 也能完整写作。需要 Codex 时，请先在本机安装官方客户端并用 ChatGPT 登录，再点「重新连接」。</p>
          <button className="text-btn" type="button" onClick={() => notifyWindow("codexHelp")}>查看官方安装说明 ↗</button>
        </div>}
        <button className="text-btn" disabled={working || busy} type="button" onClick={() => void run(connected ? disconnect : connect)}>
          <RefreshCw />{connected ? "断开本编辑器的 Codex" : "重新连接"}
        </button>
      </>}
      {error && <p className="error" role="alert">{error}</p>}
      {busy && <p className="hint">请先停止生成，再切换服务。</p>}
      <Buttons close={close}><button className="primary" disabled={working || busy || (external && !consent)}>{external ? "使用自定义 API" : "使用 Codex"}</button></Buttons>
    </form>}
  </Modal>
}

export function CreateDialog({ book, mode, imported, close, submit, initial, smart }: Close & {
  smart?: () => void
  initial?: { kind: NewFile["kind"]; name?: string }
  book: Project; mode: Mode; imported?: { name: string; content: string }
  submit: (data: NewFile) => Promise<void>
}) {
  const script = mode === "script"
  const [kind, setKind] = useState<NewFile["kind"]>(imported ? "import" : initial?.kind ?? (book.studio ? "material" : script ? "episode" : "chapter"))
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [name, setName] = useState(imported?.name || initial?.name || "")
  const [code, setCode] = useState("")
  const number = ["episode", "scene", "outline"].includes(kind)
  const next = Math.max(0, ...book.files.map(f => Number(/^正文\/第(\d+)集\.md$/.exec(f)?.[1] || 0))) + 1
  return <Modal title={imported ? "导入 DOCX 正文" : script ? "新建剧本文件" : "新建文稿"} close={close}>
    <form onSubmit={e => {
      e.preventDefault()
      setError(""); setBusy(true)
      void submit({ kind, name: name.trim() || (number ? String(next) : ""), code, content: imported?.content })
        .then(close).catch(e => setError(errorText(e))).finally(() => setBusy(false))
    }}>
      {!imported && <label className="field">类型<select value={kind} onChange={e => { setKind(e.target.value as NewFile["kind"]); setName("") }}>
        {script ? <>
          {!book.studio && <option value="episode">分集正文</option>}<option value="scene">分场表</option>
          <option value="outline">分集细纲</option>
        </> : !book.studio && <option value="chapter">小说章节</option>}
        <option value="character">人物小传</option><option value="material">资料</option>
      </select></label>}
      <label className="field">{number ? "集号" : kind === "character" ? "人物名" : "文件名"}
        <input autoFocus required={!number} value={name} onChange={e => setName(e.target.value)}
          placeholder={number ? String(next) : "不需要填写扩展名"} maxLength={100} />
      </label>
      {kind === "character" && book.studio && <label className="field">人物代号（拼音大写）<input required value={code} onChange={e => setCode(e.target.value.toUpperCase())} /></label>}
      {number && <p className="hint">按剧本工作台命名，集号自动补足三位。{book.studio && "仅新建稿件，原工作台的进度和验收保持不变。"}</p>}
      {imported && <p className="hint">另存为 Markdown，原始 DOCX 保持不变。只导入文字和常用标题，图片与复杂排版不保留。{book.studio && " 导入内容将放入资料目录。"}</p>}
      {imported && smart && <button type="button" className="text-btn" disabled={busy} onClick={smart}>让 Agent 切片分类，另建作品</button>}
      {error && <p className="error">{error}</p>}
      <Buttons close={close}><button className="primary" disabled={busy}><Plus />{imported ? "导入" : "新建"}</button></Buttons>
    </form>
  </Modal>
}

export function NewStudio({ close, create }: Close & { create: (options: StudioOptions) => Promise<boolean> }) {
  const [episodes, setEpisodes] = useState("")
  const [minutes, setMinutes] = useState("")
  const [strict, setStrict] = useState(false)
  const [name, setName] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  return <Modal title="新建剧本项目" close={close}>
    <form onSubmit={e => {
      e.preventDefault(); setBusy(true)
      void create({ name: name.trim(), episodes: episodes ? Number(episodes) : undefined, minutes: minutes ? Number(minutes) : undefined, strict }).catch(e => setError(errorText(e))).finally(() => setBusy(false))
    }}>
      <label className="field">剧名<input autoFocus required value={name} onChange={e => setName(e.target.value)} /></label>
      <div className="dual">
        <label className="field">集数<input type="number" min={1} max={999} placeholder="可稍后决定" value={episodes} onChange={e => setEpisodes(e.target.value)} /></label>
        <label className="field">单集时长（分钟）<input type="number" min={1} max={600} placeholder="可稍后决定" value={minutes} onChange={e => setMinutes(e.target.value)} /></label>
      </div>
      <label className="check"><input type="checkbox" checked={strict} onChange={e => setStrict(e.target.checked)} />严格模式，写作与审稿分成独立任务</label>
      <p className="hint">接下来选择上级目录。将按剧本工作台模板新建作品文件夹，填写集数后自动生成分集和收尾任务。如果已有一部剧，请取消并用左下角「打开项目」选中那部剧的根目录。</p>
      {error && <p className="error">{error}</p>}
      <Buttons close={close}><button className="primary" disabled={busy || !name.trim()}>选择存放位置</button></Buttons>
    </form>
  </Modal>
}

const when = (time: number) => new Date(time).toLocaleString("zh-CN", { hour12: false })
export function HistoryDialog({ desk, close }: Close & { desk: Desk }) {
  const [items, setItems] = useState<Snapshot[]>([])
  const [selected, setSelected] = useState("")
  const [preview, setPreview] = useState<string>()
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const list = async () => {
    const snapshots = await api<Snapshot[]>("history", desk.file.ref)
    setItems(snapshots)
    setSelected(snapshots[0]?.id || "")
  }
  useEffect(() => { void list().catch(e => setError(errorText(e))) }, [desk])
  useEffect(() => {
    let live = true
    setPreview(undefined)
    if (selected) void api<{ text: string }>("preview", { ...desk.file.ref, id: selected }).then(v => {
      if (live) setPreview(v.text)
    }).catch(e => setError(errorText(e)))
    return () => { live = false }
  }, [selected, desk])
  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    try { await action() } catch (e) { setError(errorText(e)) }
    finally { setBusy(false) }
  }
  return <Modal title="版本历史" close={close} wide>
    <div className="history-layout">
      <div className="snapshots">
        <button className="text-btn" disabled={busy} onClick={() => void run(async () => {
          await desk.file.snapshot("手动快照"); await list()
        })}><Plus />保留当前版本</button>
        {items.map(item => <button key={item.id} className={selected === item.id ? "current" : ""} onClick={() => setSelected(item.id)}>
          <Clock3 />{item.reason}<small>{when(item.created)}</small></button>)}
      </div>
      <div className="reading">{preview ?? (items.length ? "读取中…" : "还没有历史版本。第一次保存和采纳 AI 修改前会自动备份。")}</div>
    </div>
    <p className="hint">恢复前会备份当前内容，恢复操作也可以撤销。</p>
    {error && <p className="error">{error}</p>}
    <Buttons close={close}><button className="primary" disabled={preview == null || !!desk.job || desk.readOnly || busy || desk.file.conflict}
      onClick={() => void run(async () => { await desk.restore(preview!, { sourceType: "snapshot", sourceId: selected }); close() })}>恢复此版本</button></Buttons>
  </Modal>
}

export function CompareDialog({ desk, close, draft }: Close & { desk: Desk; draft: boolean }) {
  const [fresh, setFresh] = useState<DocumentData>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const copy = draft ? desk.file.recovered[0] : undefined
  useEffect(() => {
    if (!draft) void api<DocumentData>("read", desk.file.ref).then(setFresh).catch(e => setError(errorText(e)))
  }, [desk, draft])
  const run = async (useRight: boolean) => {
    setBusy(true); setError("")
    try {
      if (copy) {
        if (useRight) await desk.restore(copy.text, { sourceType: "draft", sourceId: copy.key })
        await desk.file.safeDraft(copy)
      } else if (fresh) {
        const saved = await desk.file.resolveConflict(fresh, useRight ? "disk" : "editor", value => desk.replace(value))
        if (!saved) throw new Error(desk.file.error || "未完成保存，请稍后重试。")
      }
      close()
    } catch (e) { setError(errorText(e)) } finally { setBusy(false) }
  }
  return <Modal wide title={draft ? "恢复未保存的输入" : "文件在外部发生变化"} close={close}>
    <p className="hint">{copy ? "发现 " + when(copy.time) + " 的浏览器草稿。选择后草稿仍可在历史中找到。" : "自动保存已暂停。选择任一版本前都会保留双方快照，可从版本历史找回。"}</p>
    <div className="compare"><div><h3>编辑器中的版本</h3><div className="reading">{desk.file.text}</div></div>
      <div><h3>{draft ? "恢复草稿" : "磁盘中的版本"}</h3><div className="reading">{copy?.text ?? fresh?.text ?? "正在读取…"}</div></div></div>
    {error && <p className="error">{error}</p>}
    <div className="buttons">
      <button className="quiet" onClick={() => download(desk)}><Download />导出当前稿</button>
      <button className="quiet" disabled={busy || (!copy && !fresh) || !!desk.job || desk.readOnly} onClick={() => void run(false)}>{draft ? "仅归档草稿" : "保留编辑器版本"}</button>
      <button className="primary" disabled={busy || (!copy && !fresh) || !!desk.job || (draft && desk.readOnly)} onClick={() => void run(true)}><Check />{draft ? "恢复草稿" : "使用磁盘版本"}</button>
    </div>
  </Modal>
}
export function download(desk: Desk) {
  const anchor = document.createElement("a")
  const url = URL.createObjectURL(new Blob([desk.file.text], { type: "text/markdown;charset=utf-8" }))
  anchor.href = url; anchor.download = desk.path.split("/").at(-1)!.replace(/\.(md|markdown)$/i, "-副本.md")
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 60000)
}

export function ProjectMenu({ book, close, open, studio, novel, transfer, bring }: Close & { book?: Project; open: () => void; studio: () => void; novel: () => void; transfer: () => void; bring: () => void }) {
  return <Modal title="作品文件夹" close={close}>
    {book && <div className="directory"><BookOpen /><strong>{book.name}</strong><p>{book.directory}</p></div>}
    <p className="hint">打开已有作品，或者在系统选取器里新建一个空文件夹开始写小说。只列出可见的 Markdown 文稿，不读取隐藏目录。</p>
    <div className="row"><button className="text-btn" onClick={bring}>智能导入</button>
      <button className="text-btn" onClick={transfer}>迁移项目对话</button></div>
    <div className="buttons"><button className="quiet" onClick={novel}>新建小说</button><button className="quiet" onClick={studio}>新建剧本项目</button><button className="primary" onClick={open}>打开文件夹</button></div>
  </Modal>
}

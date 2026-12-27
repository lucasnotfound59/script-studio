import { useEffect, useMemo, useRef, useState } from "react"
import { ArrowLeft, ArrowUp, ArrowDown, BookOpen, Check, FileText, FolderPlus, LoaderCircle, ShieldCheck, Square, Upload, X } from "lucide-react"
import type { Reviewed } from "../server/script-reading.ts"
import type { Destination, Project } from "../shared/types.ts"
import { batches, initialOptions, maxImport, maxSources, readingWindows, scriptExt, type SourceText, type Preview, type ImportOptions } from "../shared/script.ts"
import { SliceReview } from "./SliceReview.tsx"
import { api, errorText, readScript } from "./api.ts"
import { ProviderDialog } from "./Dialogs.tsx"
import { convert } from "./ReferenceLibrary.tsx"
import { scriptDraft } from "./storage.ts"
import { Icon, Modal } from "./ui.tsx"

export type ScriptDraft = { sources: SourceText[]; readings: Reviewed[]; options: ImportOptions }
// A web view can discard an outstanding IndexedDB transaction on reload.
// Keep a synchronous copy only while a pasted source has not joined the batch.
type Props = {
  seed?: SourceText[]; reference?: Project
  custom?: Destination; connected: boolean; blocked: boolean
  connect: () => Promise<void>; disconnect: () => Promise<void>; close: () => void
  install: (plan: ScriptDraft, token: string) => Promise<boolean>
}

function routeLabel(config?: Destination) {
  return !config ? "Codex 订阅" : "base" in config ? new URL(config.base).host + " · " + config.model :
    config.route === "antigravity" ? "Antigravity CLI · " + config.model : config.model
}

function FilePreview({ file }: { file: Preview["files"][number] }) {
  const [raw, setRaw] = useState(false)
  const show = file.text.replace(/^【校验:[^\n]*】\n/, "").split("\n")
  const first = show.findIndex(s => s.startsWith("| "))
  let last = first
  if (first >= 0) while (show[last]?.startsWith("| ")) last++
  const isTable = first >= 0 && /^\| ---/.test(show[first + 1] ?? "")
  const cells = (line: string) => line.split("|").slice(1, -1).map(v => v.trim())
  const clean = (lines: string[]) => lines.join("\n").replace(/^#{1,3} /gm, "").replace(/^> /gm, "").trim()
  return <section className="preview-doc">
    <div className="row"><strong title={file.path}>{file.path}</strong>
      <button className="text-btn push" onClick={() => setRaw(!raw)}>{raw ? "阅读视图" : "查看源文件"}</button></div>
    <div className="preview-scroll" aria-label="文件预览" role="region">
      {raw || file.path.endsWith(".txt") ? <pre>{file.text}</pre> : isTable ? <>
        <pre>{clean(show.slice(0,first))}</pre>
        <table><thead><tr>{cells(show[first]).map((s,i) => <th key={i}>{s}</th>)}</tr></thead>
          <tbody>{show.slice(first+2,last).map((line,i) => <tr key={i}>{cells(line).map((s,j) => <td key={j}>{s}</td>)}</tr>)}</tbody>
        </table>
        <pre>{clean(show.slice(last))}</pre>
      </> : <pre>{clean(show)}</pre>}
    </div>
  </section>
}

type DroppedEntry = {
  isFile: boolean; isDirectory: boolean; name: string
  file?: (ok: (file: File) => void, fail: (err: unknown) => void) => void
  createReader?: () => { readEntries: (ok: (entries: DroppedEntry[]) => void, fail: (err: unknown) => void) => void }
}

async function readDroppedItems(transfer: DataTransfer): Promise<{ files: File[]; paths: WeakMap<File, string>; hasDir: boolean }> {
  const paths = new WeakMap<File, string>()
  const collected: File[] = []
  let hasDir = false
  const items = Array.from(transfer.items ?? [])
  const entries: DroppedEntry[] = []
  for (const item of items) {
    const raw = (item as DataTransferItem & { webkitGetAsEntry?: () => unknown }).webkitGetAsEntry?.()
    if (raw && typeof raw === "object" && "isFile" in raw && "isDirectory" in raw && "name" in raw) {
      entries.push(raw as DroppedEntry)
    }
  }
  if (!entries.length) {
    const raw = Array.from(transfer.files)
    for (const file of raw) if (file.webkitRelativePath) { paths.set(file, file.webkitRelativePath); hasDir = true }
    return { files: raw, paths, hasDir }
  }
  const walk = async (entry: DroppedEntry, prefix: string): Promise<void> => {
    const current = prefix ? prefix + "/" + entry.name : entry.name
    if (entry.isFile && entry.file) {
      const file = await new Promise<File>((resolve, reject) => entry.file!(resolve, reject))
      paths.set(file, current)
      collected.push(file)
      return
    }
    if (entry.isDirectory && entry.createReader) {
      hasDir = true
      const reader = entry.createReader()
      while (true) {
        const batch = await new Promise<DroppedEntry[]>((resolve, reject) => reader.readEntries(resolve, reject))
        if (!batch.length) break
        for (const child of batch) await walk(child, current)
      }
    }
  }
  for (const entry of entries) await walk(entry, "")
  return { files: collected, paths, hasDir }
}

export function ScriptImport(p: Props) {
  const scope = p.reference ? ":refs:" + p.reference.id : ""
  const typingKey = "ink-unsent-script-text-v1" + scope
  const baseOptions: ImportOptions = p.reference ? { ...initialOptions, mode: "reference", referenceProject: p.reference.id } : initialOptions
  const [sources, setSources] = useState<SourceText[]>([])
  const [readings, setReadings] = useState<Reviewed[]>([])
  const [options, setOptions] = useState<ImportOptions>(baseOptions)
  const [additional, setAdditional] = useState<SourceText[]>([])
  const [view, setView] = useState<"files" | "slices">("slices")
  const [preview, setPreview] = useState<Preview>()
  const [stale, setStale] = useState(false)
  const [paste, setPaste] = useState("")
  const [pasting, setPasting] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [destination, setDestination] = useState(p.custom)
  const [settings, setSettings] = useState(false)
  const [status, setStatus] = useState("正在检查本机导入草稿…")
  const [error, setError] = useState("")
  const [folderInfo, setFolderInfo] = useState("")
  const [folderName, setFolderName] = useState("")
  const [skippedDetails, setSkippedDetails] = useState<{ name: string; reason: string }[]>([])
  const [cacheError, setCacheError] = useState("")
  const [busy, setBusy] = useState(true)
  const [reading, setReading] = useState(false)
  const [showClear, setShowClear] = useState(false)
  const [fileIndex, setFileIndex] = useState(0)
  const [resumed, setResumed] = useState(false)
  const [sourceIndex, setSourceIndex] = useState(-1)
  const [dragging, setDragging] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const folderIntent = useRef(false)
  const dragDepth = useRef(0)
  const inspectTimer = useRef<number | undefined>(undefined)
  const controller = useRef<AbortController | undefined>(undefined)
  const locked = useRef(false)
  const available = destination ? !("route" in destination) || destination.route === "antigravity" : p.connected
  const plan: ScriptDraft = { sources, readings, options }
  const latestPlan = useRef(plan)
  latestPlan.current = plan
  const legacy = readings.length > 0 && !readings[0].result.slices
  const chunks = useMemo(() => (legacy ? batches : readingWindows)(sources), [sources, legacy])
  const done = !!sources.length && readings.length === chunks.length
  const provider = routeLabel(destination)

  useEffect(() => () => {
    if (inspectTimer.current !== undefined) window.clearTimeout(inspectTimer.current)
  }, [])

  useEffect(() => {
    let mounted = true
    let pending = ""
    try { pending = localStorage.getItem(typingKey) || "" }
    catch { setCacheError("临时文字存储不可用，请在关闭前添加原稿。") }
    if (pending) { setPaste(pending); setPasting(true) }
    void scriptDraft<ScriptDraft & { paste?: string }>(undefined,scope).then(saved => {
      if (!mounted) return
      const seed = p.seed ?? []
      if (!saved?.sources.length) {
        if (!pending && saved?.paste) { setPaste(saved.paste); setPasting(true) }
        if (seed.length) {
          readingWindows(seed)
          setSources(seed)
          void cache({ sources: seed, readings: [], options: baseOptions, paste: pending || saved?.paste })
        }
        return
      }
      const previous = saved.readings.length && !saved.readings[0].result.slices
      if (saved.options.referenceProject !== p.reference?.id) throw new Error("导入草稿所对应的作品已变化。")
      const group = previous ? batches : readingWindows
      group(saved.sources)
      setAdditional(seed.filter(file => !saved.sources.some(s => s.text === file.text)))
      if (!pending && saved.paste) { setPaste(saved.paste); setPasting(true) }
      setSources(saved.sources)
      setReadings(saved.readings)
      setOptions(saved.options)
      setResumed(saved.sources.length > 0)
    }).catch(e => setCacheError("检查导入文件时遇到问题。" + errorText(e)))
      .finally(() => { if (mounted) { setBusy(false); setStatus("") } })
    return () => { mounted = false; controller.current?.abort() }
  }, [])
  const cache = async (next: (ScriptDraft & { paste?: string }) | null) => {
    try { await scriptDraft(next, scope); setCacheError(""); return true }
    catch { setCacheError("本机无法保存导入草稿。请保持窗口打开，避免重复阅读。"); return false }
  }
  const savePaste = (text: string) => {
    setPaste(text)
    try {
      if (text) localStorage.setItem(typingKey, text)
      else localStorage.removeItem(typingKey)
    } catch {
      // An unavailable or full Web Storage area can still have room in IndexedDB.
      void cache({ ...plan, paste: text })
    }
  }
  const replace = (list: SourceText[]) => {
    // Appending files preserves every earlier batch, including its source
    // index. Reordering is only offered before the first successful turn.
    if (inspectTimer.current !== undefined) { window.clearTimeout(inspectTimer.current); inspectTimer.current = undefined }
    const appended = list.length > sources.length && sources.every((source, i) => source === list[i])
    const group = legacy && appended ? batches : readingWindows
    group(list)
    const completed = appended ? readings : []
    setSources(list)
    setReadings(completed)
    setPreview(undefined)
    setResumed(false)
    setShowClear(false)
    setConfirm(false)
    setSourceIndex(-1)
    if (!list.length) { setFolderInfo(""); setFolderName(""); setSkippedDetails([]) }
    const next = appended ? options : { ...baseOptions, name: options.name }
    setOptions(next)
    return cache(list.length ? { sources: list, readings: completed, options: next } : null)
  }
  const change = (patch: Partial<ImportOptions>) => {
    const next = { ...options, ...patch }
    setOptions(next)
    setStale(true)
    const nextPlan: ScriptDraft = { sources, readings, options: next }
    latestPlan.current = nextPlan
    if (sources.length) void cache({ ...nextPlan, options: next })
    if (preview && !legacy && (patch.boundaries !== undefined || patch.corrections !== undefined)) {
      if (inspectTimer.current !== undefined) window.clearTimeout(inspectTimer.current)
      inspectTimer.current = window.setTimeout(() => {
        inspectTimer.current = undefined
        if (!locked.current) void inspect(latestPlan.current, true).catch(e => setError(errorText(e)))
      }, 320)
    }
  }
  const run = async (task: () => Promise<void>) => {
    if (locked.current || busy) return
    locked.current = true
    setBusy(true); setError("")
    try { await task() }
    catch (e) { setError(controller.current?.signal.aborted ? "阅读已停止。可以从未完成的这批继续。" : errorText(e)) }
    finally { setReading(false); setBusy(false); setStatus(""); locked.current = false; controller.current = undefined }
  }
  const pick = (folder: boolean) => {
    const node = picker.current
    if (!node) return
    folderIntent.current = folder
    node.toggleAttribute("webkitdirectory", folder)
    node.click()
  }
  const load = (files: File[], folderOverride?: boolean, relPaths?: WeakMap<File, string>) => run(async () => {
    if (!files.length) return
    setFolderInfo("")
    setSkippedDetails([])
    const pathOf = (file: File) => relPaths?.get(file) || file.webkitRelativePath || file.name
    const folder = (folderOverride ?? folderIntent.current) || files.some(f => !!(relPaths?.get(f) || f.webkitRelativePath))
    folderIntent.current = false
    const rootName = folder ? (files.map(pathOf).find(s => s.includes("/"))?.split("/")[0] || "已选文件夹") : ""
    setFolderName(rootName)
    const skipped: { name: string; reason: string }[] = []
    const safe = (file: File) => {
      const rel = pathOf(file)
      if (rel.split("/").some(seg => seg.startsWith(".") || ["node_modules", "_工具", "_备份", "导入原件"].includes(seg))) {
        skipped.push({ name: rel, reason: "隐藏或系统目录" }); return false
      }
      if (/^(?:AGENTS|CLAUDE|GEMINI)\.md$|^~\$/i.test(file.name)) {
        skipped.push({ name: rel, reason: "配置或临时文件" }); return false
      }
      if (!scriptExt.some(ext => file.name.toLowerCase().endsWith(ext))) {
        skipped.push({ name: rel, reason: "暂不支持的文件格式" }); return false
      }
      return true
    }
    const list = folder
      ? files.filter(safe).sort((a, b) => pathOf(a).localeCompare(pathOf(b), "zh", { numeric: true }))
      : files
    if (!list.length) {
      setSkippedDetails(skipped)
      throw new Error(folder ? "这个文件夹里没有支持的文稿。" : "未找到支持的文稿。")
    }
    let duplicates = 0
    let empty = 0
    let failedCount = 0
    const inputs = sources.slice()
    if (inputs.length >= maxSources) throw new Error("一次最多导入 100 份文档。")
    let characters = inputs.reduce((sum, item) => sum + item.text.length, 0)
    for (const file of list) {
      const display = pathOf(file)
      if (inputs.length >= maxSources) {
        skipped.push({ name: display, reason: "超出单次 100 份文档上限" })
        continue
      }
      if (!folder && !scriptExt.some(ext => file.name.toLowerCase().endsWith(ext))) {
        failedCount++
        skipped.push({ name: display, reason: "暂不支持该文件格式" })
        continue
      }
      setStatus("本地提取 · " + file.name)
      let text = ""
      try { text = (await convert(file)).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n") }
      catch (err) {
        failedCount++
        skipped.push({ name: display, reason: errorText(err) || "无法提取文字" })
        continue
      }
      if (!text.trim()) {
        empty++
        skipped.push({ name: display, reason: "没有可导入的文字（扫描件需先做 OCR）" })
        continue
      }
      if (inputs.some(f => f.text === text)) {
        duplicates++
        skipped.push({ name: display, reason: "内容与已选文稿重复" })
        continue
      }
      if (characters + text.length > maxImport) {
        skipped.push({ name: display, reason: "加入后将超过 200 万字符上限" })
        continue
      }
      characters += text.length
      const rel = folder && display.includes("/") ? display.split("/").slice(1).join("/") : display
      inputs.push({ name: rel.length <= 255 ? rel : file.name, text })
    }
    setSkippedDetails(skipped)
    const added = inputs.length - sources.length
    if (folder) {
      const detail = failedCount ? "；无法提取 " + failedCount + " 份" : ""
      setFolderInfo("只读来源「" + rootName + "」：读入 " + added + " 份，跳过 " + skipped.length + " 份隐藏、重复、空白或无法提取的文件" + detail + "。其余文件仍可交给 Agent 分类，请逐份核对。")
    } else if (skipped.length) {
      const prefix = added > 0 ? "已添加 " + added + " 份有效文稿，另有 " + skipped.length + " 份未导入：" : "未能导入所选文稿："
      setError(prefix + skipped.map(item => "「" + item.name + "」(" + item.reason + ")").join("、"))
    }
    if (added > 0) await replace(inputs)
  })
  const move = (i: number, offset: number) => {
    const list = sources.slice()
    const target = i + offset
    const item = list.splice(i, 1)[0]
    list.splice(target, 0, item)
    replace(list)
  }
  const inspect = async (complete: ScriptDraft, silent = false) => {
    if (!silent) setStatus("正在逐段比对原文，检查分类和文件去向…")
    const value = await api<Preview>("script-preview", complete)
    if (complete.options.name !== value.name) {
      const next = { ...complete.options, name: value.name }
      setOptions(next)
      await cache({ ...complete, options: next })
    }
    if (!preview) setView(value.slices.length ? "slices" : "files")
    setPreview(value)
    setStale(false)
    if (!silent || fileIndex >= value.files.length) setFileIndex(0)
    setResumed(false)
  }
  const analyze = () => run(async () => {
    if (done) return inspect(plan)
    if (!confirm || !available || !sources.length || p.blocked) throw new Error("请先选择服务，并确认本次阅读范围。")
    const abort = new AbortController()
    controller.current = abort
    setReading(true)
    const saved = [...readings]
    const auth = !destination ? { provider: "codex" } : "base" in destination ? { provider: "custom", custom: destination } :
      { provider: "antigravity", google: { confirmed: true, model: destination.model } }
    for (let i = saved.length; i < chunks.length; i++) {
      abort.signal.throwIfAborted()
      setStatus("正在准备第 " + (i+1) + " 批…")
      const last = saved.at(-1)
      const tail = last?.result.slices?.at(-1)
      // Do not forward any earlier provider output on resume or a service change.
      const previous = i > readings.length && tail && !tail.uncertain && chunks[i-1]?.source === chunks[i].source && last?.provider === auth.provider
        ? { category: tail.category, title: tail.title, episode: tail.episode } : undefined
      const result = await readScript({ ...auth, batch: chunks[i], previous, confirmed: true }, abort.signal, setStatus)
      if (!legacy && !result.result.slices) throw new Error("没有收到 Agent 的切片结果，请重新启动应用后再试。")
      saved.push(result)
      setReadings([...saved])
      await cache({ ...plan, readings: saved })
    }
    await inspect({ ...plan, readings: saved })
  })
  const install = () => run(async () => {
    if (!preview || stale || !done) return
    setStatus(p.reference ? "正在将资料写入独立的分类文件夹…" : "请选择新项目的存放位置，确认后会创建独立作品。")
    if (await p.install(plan, preview.token)) await cache(null)
  })
  const close = () => {
    if (busy) return
    if (pasting && paste.trim()) { setError("这段文字还没加入原稿。请先添加，或取消粘贴。"); return }
    p.close()
  }
  if (settings) return <ProviderDialog connected={p.connected} custom={destination} connect={p.connect} disconnect={p.disconnect}
    busy={p.blocked} configure={async value => {
      if (!value && !p.connected) await p.connect()
      setDestination(value); setConfirm(false)
    }} close={() => setSettings(false)} />
  const fileStatus = (index: number) => {
    const idxs: number[] = []
    chunks.forEach((c, ci) => { if (c.source === index) idxs.push(ci) })
    if (!idxs.length) return "待读"
    if (idxs.every(ci => ci < readings.length)) return "已读"
    if (reading && idxs.includes(readings.length)) return "进行中"
    if (!reading && error && idxs.includes(readings.length)) return "失败"
    return "待读"
  }
  const item = preview?.files[fileIndex]
  return <Modal title={p.reference ? "参考资料 · 智能分类" : "智能导入"} wide close={close}>
    <div className="script-in">
      <div className="tour-nav">{["选择原稿", legacy ? "继续旧版阅读" : "Agent 自动切片分类", "核对与归档"].map((label, i) => {
        const current = preview ? 2 : reading || readings.length ? 1 : 0
        return <div key={label} className={i < current ? "done" : i === current ? "here" : ""} aria-current={i === current ? "step" : undefined}><span>{i < current ? <Check /> : i + 1}</span>{label}</div>
      })}</div>
      {!preview ? <>
        <p className="hint">{p.reference ? "按主题和用途切成独立文档，保存在《" + p.reference.name + "》的参考资料库。不会改动已有作品。" :
          "把已有作品的整个文件夹作为只读原件放进来。Agent 会阅读文件夹中的全部支持文稿，判断片段边界、类别和归档位置。核对后会在你指定的工作区新建独立小说或剧本，原文件夹不会被写入。"}</p>
        {!p.reference && <p className="import-readonly"><ShieldCheck /><span><strong>{folderName ? "只读来源：" + folderName : "原件只读"}</strong>　分类和整理只作用于新项目，原文件夹、原文件名和原文内容保持不变。</span></p>}
        {resumed && <p className="import-ok">已找回上次导入的 {sources.length} 份原稿。已完成 {readings.length} / {chunks.length} 批，无需重新发送已读部分。</p>}
        {legacy && <p className="hint">这是旧版导入草稿，可以按原流程继续。若要重新切片，请保留原文件，再清空导入草稿并重新添加。</p>}
        {additional.length > 0 && <div className="row import-extra"><span>另选了 {additional.length} 份新资料。</span>
          <button className="quiet" disabled={busy} onClick={() => void run(async () => {
            await replace([...sources, ...additional]); setAdditional([])
          })}>追加到当前草稿</button>
          <button className="text-btn" onClick={() => setAdditional([])}>仅继续原草稿</button></div>}
        {!busy && (pasting ? <>
          <label className="field">粘贴原稿文字<textarea rows={5} value={paste} onChange={e => savePaste(e.target.value)} maxLength={1000000} /></label>
          <div className="row"><button className="quiet" onClick={() => {
            setPasting(false); savePaste(""); setError(""); void cache(sources.length ? plan : null)
          }}>取消粘贴</button>
          <button className="primary" disabled={!paste.trim()} onClick={() => void run(async () => {
            const stored = await replace([...sources, { name: "粘贴原稿" + (sources.length + 1) + ".txt", text: paste.replace(/\r\n?/g, "\n") }])
            if (stored) {
              try { localStorage.removeItem(typingKey) }
              catch { setCacheError("草稿已加入，但临时存储不可用。") }
            }
            setPasting(false); setPaste("")
          })}>添加到原稿</button></div>
        </> : <div className={"import-drop" + (dragging ? " dragging" : "")}
          style={dragging ? { borderColor: "var(--accent)", background: "var(--active)" } : undefined}
          onDragEnter={e => { e.preventDefault(); dragDepth.current++; setDragging(true) }}
          onDragOver={e => e.preventDefault()}
          onDragLeave={e => { e.preventDefault(); dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDragging(false) }}
          onDrop={e => {
            e.preventDefault()
            dragDepth.current = 0
            setDragging(false)
            void readDroppedItems(e.dataTransfer)
              .then(({ files, paths, hasDir }) => load(files, hasDir, paths))
              .catch(err => setError(errorText(err)))
          }}>
          <input hidden type="file" ref={picker} multiple accept={scriptExt.join(",")} onChange={e => {
            const files = Array.from(e.target.files ?? []); const folder = folderIntent.current; folderIntent.current = false; e.target.value = ""; void load(files, folder)
          }} />
          <div className="row"><button className="quiet" onClick={() => pick(false)}><Upload />{readings.length ? "追加原稿文件" : "选择原稿文件"}</button>
            <button className="quiet" onClick={() => pick(true)}>选择资料文件夹</button>
            <button className="text-btn" onClick={() => setPasting(true)}>粘贴文字</button></div>
          <small>或拖入文件 / 文件夹到这里 · Word、TXT、Markdown、文字 PDF、EPUB、Fountain、字幕等</small>
        </div>)}
        {folderInfo && <p className="hint">{folderInfo}</p>}
        {skippedDetails.length > 0 && <details className="import-warnings"><summary>查看跳过的 {skippedDetails.length} 份文件及原因</summary>
          <ul>{skippedDetails.map((entry, idx) => <li key={idx}>{entry.name} — {entry.reason}</li>)}</ul></details>}
        {sources.length > 0 && <div className="source-list">{sources.map((source, i) => {
          const state = fileStatus(i)
          return <div key={i}><div className="row"><button className="source-name" onClick={() => setSourceIndex(sourceIndex === i ? -1 : i)}>
            <FileText /><span>{i + 1}. {source.name}</span></button>
            <small className="push" style={state === "失败" ? { color: "var(--rust)" } : state === "已读" ? { color: "var(--accent-ink)" } : undefined}>{state}</small>
            <small>{source.text.length.toLocaleString()} 字符</small>
            {!readings.length && !busy && <>
              <Icon label="上移" disabled={!i} onClick={() => move(i, -1)}><ArrowUp /></Icon>
              <Icon label="下移" disabled={i === sources.length - 1} onClick={() => move(i, 1)}><ArrowDown /></Icon>
              <Icon label="移除原稿" onClick={() => replace(sources.filter((_, j) => j !== i))}><X /></Icon></>}
          </div>{sourceIndex === i && <pre>{source.text}</pre>}</div>
        })}</div>}
        {(reading || readings.length > 0) && <>
          <div className="row"><b>已读 {readings.length} / {chunks.length} 批{reading ? " · 阅读中" : error ? " · 已暂停" : done ? " · 已完成" : " · 已暂停"}</b>
            {!legacy && <small>已识别 {readings.reduce((sum, r) => sum + (r.result.slices?.length || 0), 0)} 个片段</small>}
            <small className="push">{provider}</small></div>
          <progress value={readings.length} max={chunks.length} />
        </>}
        {!reading && !done && <>
          <div className="row import-service"><strong>{provider}</strong>
            <button className="text-btn" disabled={busy || p.blocked} onClick={() => setSettings(true)}>选择阅读服务</button>
            {!destination && !p.connected && <button className="quiet push" disabled={busy || p.blocked} onClick={() => void run(p.connect)}>连接本机 Codex</button>}
          </div>
          {!available && <p className="hint">{destination ? "桌面手动交接不能自动分批整理。请选择 Codex、Antigravity CLI 或自定义 API。" : "请先连接使用 ChatGPT 登录的 Codex，或选择其他服务。"}</p>}
          <label className="check"><input disabled={!available || busy || !sources.length || !!additional.length} type="checkbox" checked={confirm} onChange={e => setConfirm(e.target.checked)} />
            我同意把{readings.length ? "剩余批次的文件名及文字" : "以上文件名及提取的全文"}交给 {provider} 整理。预计还需 {chunks.length - readings.length} 次请求，{destination ? "遵循所选服务的额度与计费规则。" : "使用现有订阅额度。"}不会附带其他项目内容。</label>
        </>}
        <p className="hint">导入草稿保存在这台设备，完成或清空后移除。最多 100 份，单份 32 MB、100 万字符，合计 200 万字符。扫描件须先做文字识别。</p>
      </> : <>
        <div className="review-content" inert={busy}>
        <div className="import-stats"><strong>{preview.mode === "script" ?
          preview.episodes.length + " 集 · " + preview.episodes.reduce((a, b) => a + b.scenes, 0) + " 场 · " + preview.people.length + " 人" :
          preview.mode === "novel" ? preview.episodes.length + " 章 · " + preview.people.length + " 人" : "当前作品的参考资料"}</strong>
          {!!preview.slices.length && <span>{preview.slices.length} 个片段 · {new Set(preview.slices.map(s => s.category)).size} 类</span>}
          {!p.reference && !legacy && <label className="import-destination push">归档为
            <select aria-label="归档为" value={options.mode ?? "auto"} onChange={e => change({ mode: e.target.value as ImportOptions["mode"], titles: {}, numbers: {} })}>
              <option value="auto">自动识别 · {preview.mode === "novel" ? "小说" : "剧本"}</option>
              <option value="novel">小说项目</option><option value="script">剧本项目</option>
            </select></label>}</div>
        <details className="import-meta">
          <summary>项目设定 · 《{options.name || preview.name}》{preview.mode === "script" ? ` · ${options.episodes ?? preview.total} 集 · ${options.minutes ?? "待补"} 分钟 · ${options.strict ? "严格审稿" : "常规审稿"}` : ""}（点击展开编辑）</summary>
          <div className={"import-inputs " + preview.mode}>
            <label className="field">{preview.mode === "script" ? "剧名" : preview.mode === "novel" ? "书名" : "资料夹名称"}<input value={options.name}
              placeholder={preview.name} maxLength={80} onChange={e => change({ name: e.target.value })} /></label>
            {preview.mode === "script" && <>
            <label className="field">总集数<input type="number" min={1} max={999} value={options.episodes ?? ""} placeholder={String(preview.total)}
              onChange={e => change({ episodes: +e.target.value || undefined })} /></label>
            <label className="field">单集分钟<input type="number" min={1} max={600} value={options.minutes ?? ""} placeholder="待补"
              onChange={e => change({ minutes: +e.target.value || undefined })} /></label>
            <label className="check"><input type="checkbox" checked={options.strict} onChange={e => change({ strict: e.target.checked })} />严格审稿</label>
            </>}
          </div>
          {preview.mode === "script" && !!preview.episodes.length && <details><summary>调整集号与标题 · {preview.episodes.length} 集</summary><div className="episode-fixes">
            {preview.episodes.map((ep, i) => <div className="row" key={ep.id}><span>原稿 {ep.original || "未标"}</span>
              <input aria-label={"集号 " + (i + 1)} type="number" min={1} max={999} value={options.numbers[ep.id] ?? ep.number}
                onChange={e => change({ numbers: { ...options.numbers, [ep.id]: +e.target.value } })} />
              <input aria-label={"标题 " + (i + 1)} value={options.titles[ep.id] ?? ep.title} maxLength={100}
                onChange={e => change({ titles: { ...options.titles, [ep.id]: e.target.value } })} /><small>{ep.scenes} 场</small></div>)}
          </div></details>}
        </details>
        {preview.warnings.length > 0 && <details className="import-warnings"><summary>{preview.warnings.length} 项待核对</summary>
          <ul>{preview.warnings.map(w => <li key={w}>{w}</li>)}</ul></details>}
        {preview.slices.length > 0 && <div className="slice-tabs">
          <button aria-pressed={view === "slices"} onClick={() => setView("slices")}>原文切片 · {preview.slices.length}</button>
          <button aria-pressed={view === "files"} onClick={() => setView("files")}>归档文件 · {preview.files.length}</button>
          <small className="push">{stale ? "正在自动刷新本地预览…" : "调整分类无需再次调用 AI"}</small>
        </div>}
        {view === "slices" && preview.slices.length > 0 ? <SliceReview preview={preview} sources={sources} options={options} stale={stale}
          change={change} openFile={path => {
            const idx = preview.files.findIndex(f => f.path === path)
            if (idx >= 0) { setFileIndex(idx); setView("files") }
            else setError("未找到目标预览文件：" + path)
          }} /> :
        <div className="import-preview">
          <nav aria-label="待创建文件">{preview.files.map((file, i) => <button key={file.path} className={i === fileIndex ? "selected" : ""} onClick={() => setFileIndex(i)}>{file.path}</button>)}</nav>
          {item && <FilePreview key={preview.token + item.path} file={item} />}
        </div>}
        </div>
        <p className="hint">{stale ? "设置已变化。更新预览只在本机处理，不再消耗额度。" :
          p.reference ? "将存入《" + p.reference.name + "》的参考资料/" + preview.name + "，不会覆盖同名文件夹。" :
          "将新建《" + preview.name + "》，保留原文提取副本。" + (preview.mode === "script" ? "分场、审稿、验收和正式前情仍由你确认。" : "可在导入清单中追溯每个片段。")}</p>
      </>}
      {p.blocked && <p className="error">请先结束编辑器内正在进行的协作，再导入原稿。</p>}
      {busy && <p role="status" className="row hint"><LoaderCircle className="spin" />{status || "正在整理…"}</p>}
      {cacheError && <p className="error">{cacheError}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {error && done && !preview && !legacy && <button className="quiet" disabled={busy}
        onClick={() => void run(async () => {
          setOptions(baseOptions)
          await cache({ ...plan, options: baseOptions })
          await inspect({ ...plan, options: baseOptions })
        })}>使用原始分类重新预览</button>}
      <div className="buttons">
        {reading ? <button className="quiet" onClick={() => controller.current?.abort()}><Square />停止阅读</button> :
          preview ? <>
            <button className="text-btn" disabled={busy} onClick={() => {
              if (inspectTimer.current !== undefined) { window.clearTimeout(inspectTimer.current); inspectTimer.current = undefined }
              setPreview(undefined)
            }}><ArrowLeft />返回原稿</button>
            <button className="quiet push" disabled={busy} onClick={close}>稍后继续</button>
            {stale ? <button className="primary" disabled={busy} onClick={() => void run(() => inspect(plan))}>更新预览</button> :
              <button className="primary" disabled={busy || p.blocked} onClick={() => void install()}><FolderPlus />{p.reference ? "确认存入参考资料库" : "确认并选择存放位置"}</button>}
          </> : <>
            {!!sources.length && !pasting && (showClear ? <>
              <button disabled={busy} className="quiet" style={{ color: "var(--rust)", borderColor: "var(--rust)" }} onClick={() => {
                replace([]); setOptions(baseOptions); setError(""); setShowClear(false)
              }}>确认清空导入草稿</button>
              <button disabled={busy} className="text-btn" onClick={() => setShowClear(false)}>取消清空</button>
            </> : <button disabled={busy} className="text-btn" style={{ color: "var(--rust)" }} onClick={() => setShowClear(true)}>清空导入草稿</button>)}
            {!pasting && <button className="quiet push" disabled={busy} onClick={close}>{sources.length ? "稍后继续" : "取消"}</button>}
            <button className="primary" disabled={busy || p.blocked || pasting || !!additional.length || (!done && (!sources.length || !available || !confirm))}
              onClick={() => void analyze()}><BookOpen />{done ? "查看文件预览" : readings.length ? "继续阅读" : "开始阅读并整理"}</button>
          </>}
      </div>
    </div>
  </Modal>
}

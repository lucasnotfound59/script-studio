import { desktop, notifyWindow } from "./native.ts"
import { Guide, NewNovel, Welcome, type StartAction } from "./Start.tsx"
import { Tutorial, type Step } from "./Tutorial.tsx"
import { ScriptImport, type ScriptDraft } from "./ScriptImport.tsx"
import type { SourceText } from "../shared/script.ts"
import { TransferDialog } from "./Transfer.tsx"
import { openSearchPanel } from "@codemirror/search"
import { undo, redo } from "@codemirror/commands"
import { ReferenceLibrary } from "./ReferenceLibrary.tsx"
import { lazy, Suspense, useCallback, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react"
import { createRoot } from "react-dom/client"
import { X } from "lucide-react"
import type { NewFile } from "../server/files.ts"
import { title, type Mode, type Project, type Destination, type DocumentData, type StudioOptions } from "../shared/types.ts"
import { Sidebar, Toolbar, Manuscript, Empty, Grip, shortcut, type Dialog } from "./Workspace.tsx"
import { CompareDialog, CreateDialog, HistoryDialog, NewStudio, ProjectMenu, ProviderDialog, download } from "./Dialogs.tsx"
import { Chat } from "./Chat.tsx"
import { EditorView } from "@codemirror/view"
import { BookSearch } from "./BookSearch.tsx"
import { MarksPanel } from "./MarksPanel.tsx"
import { SideReader } from "./SideReader.tsx"
import { lastWriting } from "./writingPlace.ts"
import { atAnchor, findMark } from "../shared/marks.ts"
import type { BookSearchHit } from "../shared/book-search.ts"
import { StudioDialog } from "./StudioDialog.tsx"
import { WritingRules, ReadingDesk } from "./WritingRules.tsx"
import { initialType, fonts, Typography } from "./Typography.tsx"
import { format, type Format } from "./editor.ts"
import { ReviewDialog } from "./Review.tsx"
import type { Gate } from "../shared/workbench.ts"
import { Desk } from "./desk.ts"
import { readPref, writePref } from "./storage.ts"
import { api, errorText } from "./api.ts"
import { docxText } from "./docx.ts"
import { Icon, Modal } from "./ui.tsx"
import "./style.css"
import "./studio.css"
import "./desktop.css"
import { MemoryPanel } from "./MemoryPanel.tsx"
import { KnowledgeSettings } from "./KnowledgeSettings.tsx"
import { MemoryModeDialog } from "./MemoryModeDialog.tsx"
import type { MemoryItem } from "../shared/memory.ts"
import type { PluginSummary } from "../shared/plugins.ts"
import { PluginManager } from "./PluginManager.tsx"
import { PluginPanel } from "./PluginPanel.tsx"
import { emitPluginEvent, getSuggestionFeedbackConfig, hasSubscribedPlugin, isSha256Hex, listPlugins, sha256Hex, syncPluginSubscriptions } from "./plugins.ts"
import "./memory.css"
import "./writing-tools.css"

const blankSubscribe = () => () => {}
const zero = () => 0
const BookExport = lazy(async () => ({ default: (await import("./BookExport.tsx")).BookExport }))

function ToastStack({ notice, deskNotice, onClearNotice, onClearDeskNotice, dialogKey, release }: {
  notice: string; deskNotice: string; onClearNotice: () => void; onClearDeskNotice: () => void; dialogKey?: string
  release: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [update, setUpdate] = useState("")
  useEffect(() => {
    const key = "updateShown-" + release
    if (!release || dialogKey || readPref(key, false)) return
    // Chat and reference pickers own native dialogs outside App's dialog state.
    // Watch only while an announcement is waiting for one of them to close.
    const observer = new MutationObserver(() => present())
    const present = () => {
      if (document.hidden) return
      if (document.querySelector("dialog[open]")) {
        observer.observe(document.body, { subtree: true, childList: true, attributeFilter: ["open"] })
        return
      }
      observer.disconnect()
      document.removeEventListener("visibilitychange", present)
      writePref(key, true)
      setUpdate(release)
    }
    document.addEventListener("visibilitychange", present)
    present()
    return () => {
      observer.disconnect()
      document.removeEventListener("visibilitychange", present)
      setUpdate("")
    }
  }, [release, dialogKey])
  useEffect(() => {
    if (!update) return
    const timer = window.setTimeout(() => setUpdate(""), 12000)
    return () => clearTimeout(timer)
  }, [update])
  const items = [
    ...(notice ? [{ id: "app", text: notice, clear: onClearNotice }] : []),
    ...(deskNotice ? [{ id: "desk", text: deskNotice, clear: onClearDeskNotice }] : [])
  ]
  const visible = items.length > 0 || !!update
  useEffect(() => {
    const el = ref.current as (HTMLDivElement & { showPopover?: () => void; hidePopover?: () => void }) | null
    if (!el) return
    try {
      if (visible) {
        if (el.matches(":popover-open")) el.hidePopover?.()
        el.showPopover?.()
      } else {
        el.hidePopover?.()
      }
    } catch {
      // Fallback for environments without Popover API support.
    }
  }, [visible, dialogKey])
  return <div ref={ref} popover="manual" className="toast-stack" aria-live="polite">
    {update && <div className="toast" role="status">
      <span>Inkwell {update} 已发布</span>
      <button type="button" className="text-btn" onClick={() => {
        setUpdate("")
        notifyWindow("updates")
      }}>查看更新</button>
      <Icon label="稍后查看新版" onClick={() => setUpdate("")}><X /></Icon>
    </div>}
    {items.map(item => <div key={item.id} className="toast" role="status">
      <span>{item.text}</span>
      <Icon label="关闭提示" onClick={item.clear}><X /></Icon>
    </div>)}
  </div>
}

function App() {
  const [book, setBook] = useState<Project>()
  const [desk, setDesk] = useState<Desk>()
  const [seeding, setSeeding] = useState<{ kind: NewFile["kind"]; name?: string }>()
  const background = useRef(new Map<string, Desk>())
  const [, updateBackground] = useState(0)
  const working = Array.from(background.current.values()).some(d => d.running || d.applying)
  const deskRef = useRef<Desk | undefined>(undefined)
  const revealFocus = useRef<Desk | undefined>(undefined)
  useSyncExternalStore(desk?.subscribe ?? blankSubscribe, desk?.version ?? zero)
  const [mode, setMode] = useState<Mode>("novel")
  const [custom, setCustom] = useState<Destination>()
  const providerTab: "codex" | "google" | "api" = custom ? ("route" in custom ? "google" : "api") : "codex"
  const [step, setStep] = useState<Step>(() => readPref<Step>("tutorial", desktop && !readPref("didStart", false) ? 1 : 0))
  const [dialog, setDialog] = useState<Dialog | undefined>(() => step > 1 ? "tutorial" : step === 1 ? "welcome" : undefined)
  const [knowledgeTab, setKnowledgeTab] = useState<string>()
  const [localOnly, setLocalOnly] = useState(() => readPref("offline", false))
  const [availableVersion, setAvailableVersion] = useState("")
  const loginCheck = useRef(0)
  const [startIssue, setStartIssue] = useState("")
  const returnHome = useRef(false)
  const [notice, setNotice] = useState("")
  const [loading, setLoading] = useState(true)
  const switching = useRef(false)
  const [changing, setChanging] = useState(false)
  const [connected, setConnected] = useState(false)
  const [imported, setImported] = useState<{ name: string; content: string }>()
  const [importSeed, setImportSeed] = useState<{ sources: SourceText[]; reference?: Project }>()
  const input = useRef<HTMLInputElement>(null)
  const [focus, setFocus] = useState(false)
  const [panes, setPanes] = useState({ left: true, right: true })
  const [reader, setReader] = useState<{project: string; path: string; hit?: BookSearchHit; serial: number}>()
  const comparePath = reader && reader.project === book?.id ? reader.path : undefined
  const pickReader = (path: string, hit?: BookSearchHit) => {
    if (!book) return
    setReader(previous => ({ project: book.id, path, hit, serial: (previous?.serial ?? 0) + 1 }))
    setFocus(false)
    setPanes(p => ({ ...p, right: true }))
  }
  const [report, setReport] = useState("")
  const [style, setStyle] = useState(() => ({ ...initialType, ...readPref("type", initialType) }))
  const [sizes, setSizes] = useState(() => readPref("sizes", { left: 0, right: 0 }))
  const [dark, setDark] = useState(() => readPref("dark", false))
  const [width, setWidth] = useState(innerWidth)
  const [plugins, setPlugins] = useState<PluginSummary[]>([])
  const [activePluginId, setActivePluginId] = useState("")

  const openKnowledge = (tab?: string) => {
    setKnowledgeTab(tab)
    setDialog("knowledge")
  }
  const show = (name: Dialog) => {
    if (name === "bring") setImportSeed(undefined)
    if (name === "knowledge") setKnowledgeTab(undefined)
    if (name === "import") input.current?.click()
    else if (name === "create" || name === "character") {
      setSeeding(name === "character" ? { kind: "character" } : undefined)
      setDialog("create")
    } else setDialog(name)
  }
  const openPluginPanel = (pluginId: string) => {
    setActivePluginId(pluginId)
    setDialog("pluginPanel")
  }
  const handlePluginsChanged = useCallback((next: PluginSummary[]) => {
    syncPluginSubscriptions(next)
    setPlugins(next)
  }, [])
  const close = () => {
    if (step > 1) setDialog("tutorial")
    else if (returnHome.current) { returnHome.current = false; setDialog("welcome") }
    else setDialog(undefined)
  }
  const tutorial = (num: Step) => {
    writePref("tutorial", num)
    setStep(num)
    returnHome.current = false
    if (num === 0) writePref("didStart", true)
    setDialog(num > 1 ? "tutorial" : num === 1 ? "welcome" : undefined)
  }
  const finishStart = () => {
    tutorial(step === 1 ? 2 : 0)
    setStartIssue("")
  }
  const warn = (error: unknown) => setNotice(errorText(error))
  const connect = async () => {
    const id = ++loginCheck.current
    try {
      await api("account")
      if (id !== loginCheck.current) return
      setLocalOnly(false)
      writePref("offline", false)
      setConnected(true)
    } catch (e) { if (id === loginCheck.current) { setConnected(false); throw e } }
  }
  const disconnect = async () => {
    ++loginCheck.current
    await api("disconnect")
    setConnected(false)
    setLocalOnly(true)
    writePref("offline", true)
  }
  const configure = async (value?: Destination) => {
    if (working || desk?.running || desk?.applying) throw new Error("请先等当前协作结束。")
    if (!value && !connected) await connect()
    if (desk && desk.custom !== value) await desk.provider(value)
    setCustom(value)
  }
  const goOffline = async () => {
    if (working || desk?.running || desk?.applying) throw new Error("请先等当前协作结束。")
    await disconnect()
    if (desk?.custom) await desk.provider()
    setCustom(undefined)
  }

  async function load(project: Project, path?: string, viewMode?: Mode, thread?: string, insertPrompt?: string) {
    const nextMode = viewMode || readPref<Mode>("mode-" + project.id, project.studio ? "script" : "novel")
    const preferred = path || readPref("last-" + project.id, "")
    // On a newly selected folder, list titles first. A parent folder may
    // contain several books or unrelated Markdown documents.
    const fallback = project.sample ? "正文/第一章 退潮以前.md" : project.studio ? "设定/项目配置.md" : undefined
    const target = project.files.includes(preferred) ? preferred :
      fallback && project.files.includes(fallback) ? fallback : undefined
    let next: Desk | undefined
    const params = { project: project.id, path: target, mode: nextMode }
    const [file, gate] = target ? await Promise.all([api<DocumentData>("read", params), api<Gate>("gate", params)]) : []
    const previous = deskRef.current
    if (previous?.cowrite.unfiled) throw new Error("共写中有未存文字。请先回到共写，保存、复制或放弃后再切换文稿。")
    if (previous?.file.dirty || previous?.file.conflict || previous?.applying) {
      throw new Error("当前文稿刚发生变化，请在保存后切换。")
    }
    const sameProject = project.id === book?.id
    if (!sameProject) setReader(undefined)
    if (sameProject && previous && target && previous.path !== target && hasSubscribedPlugin(project.id)) {
      const prevPath = previous.path
      const prevText = previous.file.text
      const prevHashPromise = !previous.file.dirty && isSha256Hex(previous.file.disk.hash)
        ? Promise.resolve(previous.file.disk.hash)
        : sha256Hex(prevText)
      void prevHashPromise.then(hash => emitPluginEvent(project.id, {
        type: "document.checkpoint",
        at: Date.now(),
        projectId: project.id,
        path: prevPath,
        hash,
        text: prevText,
        reason: "chapter_switch"
      })).catch(() => {
        // Plugin checkpoint failures must never disrupt switching documents.
      })
      void emitPluginEvent(project.id, {
        type: "document.switched",
        at: Date.now(),
        projectId: project.id,
        fromPath: prevPath,
        toPath: target,
        text: file?.text,
        ...(isSha256Hex(file?.hash) ? { hash: file.hash } : {})
      })
    }
    if (!sameProject) setCustom(undefined)
    const backgroundKey = [project.id, nextMode, target].join("\0")
    if (file && gate) {
      const cached = background.current.get(backgroundKey)
      if (cached) {
        next = cached
        next.book = project
        next.updateGate(gate)
        background.current.delete(backgroundKey)
      } else next = new Desk(project, file, nextMode, gate, sameProject ? custom : undefined)
      writePref("last-" + project.id, target)
    }
    if (previous?.running) {
      const key = [previous.book.id, previous.mode, previous.path].join("\0")
      background.current.set(key, previous)
      const off = previous.subscribe(() => {
        if (background.current.get(key) !== previous) { off(); return }
        if (!previous.running && !previous.applying) {
          off()
          void previous.file.flush().then(ok => {
            if (ok && !previous.cowrite.unfiled && !previous.cowrite.audit && !previous.cowrite.question && background.current.get(key) === previous) {
              previous.close()
              background.current.delete(key)
            }
            setNotice(title(previous.path) + (ok && !previous.cowrite.unfiled ? " 的协作回复已就绪。" : " 有未保存的改动，请打开检查。"))
            updateBackground(n => n + 1)
          })
        }
      })
    } else previous?.close()
    if (next && (thread || insertPrompt)) {
      const targetDesk = next
      const apply = () => {
        if (thread) targetDesk.switchChat(thread)
        if (insertPrompt) {
          if (targetDesk.session.draft) targetDesk.newChat(targetDesk.gate.stage, "")
          targetDesk.setDraft(insertPrompt)
        }
      }
      if (targetDesk.ready) apply()
      else {
        const off = targetDesk.subscribe(() => { if (targetDesk.ready) { off(); apply() } })
      }
    }
    deskRef.current = next
    setDesk(next); setBook(project); setMode(nextMode)
    writePref("mode-" + project.id, nextMode)
    document.title = (target ? title(target) + " · " : "") + project.name + " · Inkwell"
    notifyWindow("title", document.title)
  }
  const switchingTask = async (work: () => Promise<void>, parallel = false) => {
    if (switching.current) throw new Error("请等待上一次切换完成。")
    switching.current = true
    setChanging(true)
    try {
      const current = deskRef.current
      if (current?.cowrite.unfiled) throw new Error("共写中有未存文字。请先回到共写，保存、复制或放弃后再切换文稿。")
      if (current?.applying || (!parallel && (current?.running || working))) throw new Error("切换作品或执行工作流前，请等当前协作请求结束。")
      if (current && !await current.file.flush()) throw new Error("请先解决当前文稿的保存问题。")
      await work()
    } finally { switching.current = false; setChanging(false) }
  }
  const jump = (path: string, id?: string, prompt?: string) => {
    close()
    if (id || prompt) setReader(undefined)
    if (!book) return
    if (desk?.path === path) {
      if (id) desk.switchChat(id)
      if (prompt) {
        if (desk.session.draft) desk.newChat(desk.gate.stage, "")
        desk.setDraft(prompt)
      }
    } else void switchingTask(() => load(book, path, mode, id, prompt), true).catch(warn)
    setPanes(p => ({ ...p, right: true }))
  }
  const open = async () => {
    await switchingTask(async () => {
      const project = await api<Project | null>("folder")
      if (project) { await load(project); finishStart() }
    })
  }
  const createBook = async (kind: "new-novel" | "new-studio", options: StudioOptions | { name: string; idea: string }) => {
    let created = false
    await switchingTask(async () => {
      const project = await api<Project | null>(kind, options)
      if (!project) return
      await load(project, project.studio ? "设定/项目配置.md" : "资料/故事大纲.md", project.studio ? "script" : "novel")
      finishStart()
      setNotice(project.studio ? "新项目已创建。点「工作台进度」开始立项。" : "先写下故事大纲。准备好后，点左边的第一章。")
      created = true
    })
    return created
  }
  const createStudio = (options: StudioOptions) => createBook("new-studio", options)
  const installScript = async (plan: ScriptDraft, token: string) => {
    let created = false
    await switchingTask(async () => {
      const result = await api<{ project: Project; warning: string; openPath: string; reference?: boolean } | null>("script-install", { plan, token })
      if (!result) return
      if (result.reference) {
        if (book?.id !== result.project.id) throw new Error("请重新打开导入资料的作品。")
        setBook(result.project)
        if (desk) { desk.book = result.project; await desk.checkGate() }
        setDialog(undefined)
        setNotice(result.warning || "已按类别存入参考资料库，正文未变动。")
        created = true
        return
      }
      await load(result.project, result.openPath, result.project.studio ? "script" : "novel")
      setFocus(false); setPanes({ left: true, right: true })
      finishStart()
      setNotice(result.warning || (result.project.studio ? "剧本已导入。先看清单，再点「工作台进度」核对各步骤。" : "小说已导入。点左侧章节，在动笔前核对必读资料。"))
      created = true
    })
    return created
  }
  const start = (name: StartAction) => {
    setStartIssue("")
    if (name === "teach") { tutorial(1); return }
    if (name === "skip") { tutorial(0); return }
    if (name === "continue") { finishStart(); return }
    if (name === "open") { void open().catch(e => setStartIssue(errorText(e))); return }
    if (name === "sample") {
      void switchingTask(async () => {
        const demo = await api<Project>("sample")
        await load(demo, "正文/第一章 退潮以前.md", "novel")
        finishStart()
      }).catch(e => setStartIssue(errorText(e)))
      return
    }
    returnHome.current = true
    show(name)
  }
  const create = async (spec: NewFile) => switchingTask(async () => {
    const result = await api<{ project: Project; path: string }>("create", { project: book!.id, ...spec })
    await load(result.project, result.path, mode)
  })
  const refresh = async () => {
    const project = await api<Project>("list", { project: book!.id })
    setBook(project)
    if (desk) desk.book = project
    else await load(project)
    setNotice("文件列表已刷新。")
  }
  const changeMode = (value: Mode) => {
    if (value === mode || !book) return
    void switchingTask(() => load(book, desk?.path, value)).catch(warn)
  }
  const styleCheck = async () => {
    if (!desk || !await desk.file.flush()) throw new Error("请先保存文稿。")
    const result = await api<{ report: string }>("style", desk.file.ref)
    setReport(result.report)
    show("report")
  }
  useEffect(() => {
    void api<Project>("initial").then(project => {
      setBook(project)
      return load(project)
    }).catch(e => {
      if (desktop || step) { tutorial(1); setStartIssue("上次的文件夹暂时无法打开。请选择其他作品。") }
      else warn(e)
    }).finally(() => setLoading(false))
    if (!localOnly) void connect().catch(e => {
      if (!desktop) warn(e)
      else setConnected(false)
    })
    void listPlugins().then(result => setPlugins(result.plugins)).catch(() => {
      // Plugin subsystem is optional; keep startup silent if unavailable.
    })
    const resize = () => setWidth(innerWidth)
    window.addEventListener("resize", resize)
    return () => {
      window.removeEventListener("resize", resize)
      deskRef.current?.close()
      for (const parked of background.current.values()) parked.close()
    }
  }, [])
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(""), 6200)
    return () => clearTimeout(timer)
  }, [notice])
  const deskNotice = desk?.notice ?? ""
  useEffect(() => {
    if (!desk || !deskNotice) return
    const current = desk
    const timer = window.setTimeout(() => current.alert(""), 6200)
    return () => clearTimeout(timer)
  }, [desk, deskNotice])

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light"
    writePref("dark", dark)
    notifyWindow("theme", dark ? "dark" : "light")
  }, [dark])
  useEffect(() => writePref("type", style), [style])
  useEffect(() => writePref("sizes", sizes), [sizes])

  const toggleFocus = useCallback(() => {
    setFocus(value => !value)
    deskRef.current?.view.focus()
  }, [])
  const saveDesk = useCallback(() => {
    const current = deskRef.current
    if (!current) return
    if (current.file.conflict) setDialog("compare")
    else if (current.readOnly && !current.file.dirty) current.alert("当前文稿为只读，无法保存。")
    else void current.file.flush()
  }, [])
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (e.isComposing || dialog || document.querySelector("dialog[open]")) return
      if (e.key === "Escape" && focus) {
        if (e.defaultPrevented || (e.target instanceof Element && e.target.closest(".cm-panel"))) return
        e.preventDefault()
        setFocus(false)
      }
      if (e.metaKey || e.ctrlKey) {
        if (e.altKey && !e.shiftKey && e.code === "KeyF" && book) { e.preventDefault(); setDialog("searchBook") }
        if (e.shiftKey && !e.altKey && e.code === "KeyM" && desk) { e.preventDefault(); setDialog("addMark") }
        if (!e.altKey && e.shiftKey && e.key.toLowerCase() === "f") { e.preventDefault(); toggleFocus() }
        if (!e.shiftKey && !e.altKey && e.key.toLowerCase() === "s") { e.preventDefault(); saveDesk() }
      }
    }
    window.addEventListener("keydown", keys)
    return () => window.removeEventListener("keydown", keys)
  }, [book, desk, dialog, focus, toggleFocus, saveDesk])

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if ([deskRef.current, ...background.current.values()].some(d => d?.cowrite.unfiled)) {
        event.preventDefault()
        event.returnValue = true
      }
    }
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [])

  useEffect(() => {
    if (!desktop) return
    window.inkwellWindow = {
      updateNotice: setAvailableVersion,
      async prepareClose() {
        if (switching.current || document.querySelector("dialog[open] [role=status], .marks-panel[aria-busy=true]")) return "working"
        if (document.querySelector("dialog[open] [data-unsaved=true]")) return "unsaved"
        const all = [deskRef.current, ...background.current.values()].filter((d): d is Desk => !!d)
        if (all.some(d => d.view.compositionStarted)) return "composition"
        if (all.some(d => d.cowrite.unfiled)) return "unsaved"
        if (all.some(d => d.applying)) return "working"
        try {
          if ((await Promise.all(all.map(d => d.flushForClose()))).includes(false)) return "unsaved"
        } catch (error) { warn(error); return "unsaved" }
        return all.some(d => d.running) ? "busy" : "saved"
      },
      command(name) {
        const current = deskRef.current
        if (name === "reconnected") {
          setNotice("已重新连接本地服务。")
          if (current) void current.file.flush().catch(warn)
          if (!localOnly) void connect().catch(warn)
          return
        }
        if (name === "undo" || name === "redo") {
          if (document.activeElement?.matches("input,textarea")) document.execCommand(name)
          else if (current && !current.readOnly && !dialog && !document.activeElement?.closest(".side-reader") &&
            !document.querySelector("dialog[open]")) {
            if (name === "undo") undo(current.view)
            else redo(current.view)
            current.view.focus()
          }
          return
        }
        if (loading || switching.current || document.querySelector("dialog[open] [data-unsaved=true]")) return
        if (dialog && dialog !== "welcome") return
        if (name === "tutorial") { tutorial(1); return }
        if (dialog === "welcome" && (name === "novel" || name === "studio" || name === "guide" || name === "bring")) { start(name); return }
        if (name === "folder") { void open().catch(warn); return }
        if (name === "settings") { show("config"); return }
        if (name === "theme") { setDark(d => !d); return }
        if (name === "welcome" || name === "guide" || name === "novel" || name === "studio" || name === "bring") { show(name); return }
        if (!book) { show("welcome"); return }
        if (["searchBook", "exportBook", "marks", "addMark"].includes(name)) {
          if ((!current && name === "addMark") || document.querySelector("dialog[open]")) return
          show(name as Dialog)
          return
        }
        if (name === "rules" || name === "transfer" || name === "create" || name === "library") { show(name); return }
        if (name === "docx") { show("import"); return }
        if (!current || dialog) return
        if (name === "save") saveDesk()
        if (name === "export") download(current)
        if (name === "focus") toggleFocus()
        if (name === "find") {
          const reader = document.activeElement?.closest(".side-reader")
          if (reader) reader.querySelector<HTMLInputElement>("input[type=search]")?.select()
          else openSearchPanel(current.view)
        }
        if (name === "type" || name === "history" || name === "review") show(name)
      }
    }
    return () => { delete window.inkwellWindow }
  })
  useEffect(() => { if (!loading) notifyWindow("ready", localOnly ? "offline" : "online") }, [loading])
  useEffect(() => { notifyWindow("networkMode", localOnly ? "offline" : "online") }, [localOnly])

  useEffect(()=>{
    if(!desk)return
    let alive=true,timer=0
    const check=async()=>{
      if(!document.hidden||!desk.stats||desk.stats.queued>0)await desk.memoryStatus()
      if(alive)timer=window.setTimeout(()=>void check(),desk.stats?.queued||desk.stats?.running?1600:3200)
    }
    void check()
    return ()=>{alive=false;window.clearTimeout(timer)}
  },[desk])

  useEffect(() => {
    if (dialog || !desk || revealFocus.current !== desk) return
    // React may commit a chapter switch after the next animation frame.
    // Wait for Manuscript to mount and the preceding modal to restore focus.
    revealFocus.current = undefined
    if (!document.querySelector("dialog[open]")) desk.view.focus()
  }, [dialog, desk])

  async function revealPassage(hit: BookSearchHit, target: "bookmark" | "search" | "side") {
    if (!book || !book.files.includes(hit.path)) throw new Error("找不到原文件，请先刷新目录。")
    if (target === "side") {
      pickReader(hit.path, hit)
      revealFocus.current = deskRef.current
      close()
      return
    }
    const bookmark = target === "bookmark"
    const locate = (text: string) => bookmark ? findMark(text, hit) :
      atAnchor(text, hit) ? { from: hit.from, to: hit.to } : undefined
    const moved = bookmark ? "原句已修改或无法唯一定位。请选中正确的文字，再编辑书签重新关联。" : "原文位置已变化，请重新查找。"
    if (hit.hash) {
      const disk = await api<DocumentData>("read", { project: book.id, path: hit.path, mode })
      if (disk.hash !== hit.hash) throw new Error(moved)
    }
    if (deskRef.current?.path !== hit.path) {
      await switchingTask(async () => {
        const cached = background.current.get([book.id, mode, hit.path].join("\u0000"))
        const text = cached?.file.text ?? (await api<DocumentData>("read", { project: book.id, path: hit.path, mode })).text
        if (!locate(text)) throw new Error(moved)
        await load(book, hit.path, mode)
      }, true)
    }
    const d = deskRef.current
    if (!d || d.book.id !== book.id || d.path !== hit.path) throw new Error("文稿已切换。")
    const range = locate(d.file.text)
    if (hit.hash && d.file.disk.hash !== hit.hash) throw new Error(moved)
    if (!range || d.file.conflict) throw new Error(d.file.conflict ? "请先处理磁盘冲突。" : moved)
    revealFocus.current = d
    d.shareSelection(false)
    d.view.dispatch({ selection: { anchor: range.from, head: range.to },
      effects: EditorView.scrollIntoView(range.from, { y: "center" }) })
    d.quietSelection = true
    d.cowrite.useSelection = false
    close()
  }
  async function returnToWriting() {
    if (!book) return
    await switchingTask(async () => {
      const d = deskRef.current
      d?.position.flush()
      const pos = lastWriting(book.id)
      if (!pos) throw new Error("写下第一段后，就能从这里回到最近动笔的位置。")
      if (!book.files.includes(pos.path)) throw new Error("最近写作的文稿已移动，请先刷新目录。")
      if (d?.path !== pos.path) await load(book, pos.path, mode)
      const active = deskRef.current
      if (!active || active.path !== pos.path || active.file.dirty || active.file.conflict ||
          active.file.disk.hash !== pos.hash || pos.head > active.view.state.doc.length) {
        throw new Error("文稿已变化，已打开文件，请核对上次写作的位置。")
      }
      active.view.dispatch({ selection: { anchor: pos.head }, effects: EditorView.scrollIntoView(pos.head, { y: "center" }) })
      if (active.view.dom.isConnected) active.view.focus()
      else revealFocus.current = active
    }, true)
  }
  async function revealSource(item:MemoryItem){
    if(!book||!item.path)return
    close()
    if(desk?.path!==item.path)await switchingTask(()=>load(book,item.path,mode),true)
    const current=deskRef.current
    if(!current||current.path!==item.path)return
    const size=current.view.state.doc.length
    const anchor=Math.max(0,Math.min(item.from,size)),head=Math.max(anchor,Math.min(item.to,size))
    if(item.version&&item.status==="失效")current.alert("来源版本已变化，请在新版原文中核对。")
    else if(item.kind==="原文"&&current.file.text.slice(anchor,head)!==item.text){
      current.alert("原文已改变，请刷新后再定位。");return
    }
    current.view.dispatch({selection:{anchor,head:head-anchor>6000?anchor:head},scrollIntoView:true})
    current.view.focus()
  }
  const showLeft = !focus && panes.left && !!book
  const showRight = !focus && panes.right && !!(desk || comparePath)
  const effectiveWidth = Math.max(850, width)
  const leftMax = Math.min(365, effectiveWidth * .29)
  const leftSize = showLeft ? Math.round(Math.min(Math.max(192, sizes.left || effectiveWidth * .19), leftMax)) : 0
  const rightMax = Math.max(0, Math.min(550, effectiveWidth - leftSize - 395))
  const rightMin = Math.min(278, rightMax)
  const rightSize = showRight ? Math.round(Math.min(Math.max(rightMin, sizes.right || effectiveWidth * .255), rightMax)) : 0
  const parkedDesks = Array.from(background.current.values())
  const pluginLinks = plugins
    .filter(plugin => plugin.enabled && plugin.compatible && plugin.hasUi)
    .map(plugin => ({ id: plugin.id, label: plugin.manifest.ui?.navLabel || plugin.manifest.name }))
  const activePlugin = plugins.find(plugin => plugin.id === activePluginId)
  const suggestionFeedback = plugins.length ? getSuggestionFeedbackConfig(book?.id) : undefined
  const css = {
    "--left": leftSize + "px", "--right": Math.max(0, rightSize) + "px",
    "--body-size": style.size + "px", "--body-leading": style.height, "--body-font": fonts[style.font]?.face ?? "var(--song)",
    "--tracking": style.tracking + "em", "--measure": style.width + "em", "--weight": style.weight,
    "--para-gap": style.gap, "--body-align": style.align, "--indent": mode === "novel" && style.indent ? "2em" : "0"
  } as CSSProperties
  return <div className={"workbench" + (focus ? " focused" : "")} style={css}>
    {book && <div className="left-pane" hidden={!showLeft}>
      <Sidebar key={book.id} book={book} mode={mode} desk={desk} background={parkedDesks} availableVersion={availableVersion} select={path => jump(path)} changeMode={changeMode} show={show} dark={dark} toggleTheme={() => setDark(!dark)}
        comparePath={comparePath} onCompare={path => comparePath === path && showRight ? setReader(undefined) : pickReader(path)}
        returnToWriting={() => void returnToWriting().catch(warn)}
        folder={() => void open().catch(warn)} refresh={() => void refresh().catch(warn)}
        pluginLinks={pluginLinks} openPlugin={openPluginPanel} />
    </div>}
    {showLeft && <Grip side="left" value={leftSize} min={192} max={leftMax} resize={left => setSizes({ ...sizes, left })} />}
    <main>
      <Toolbar desk={desk} show={show} focus={focus} panes={panes} toggleFocus={toggleFocus}
        left={() => setPanes({ ...panes, left: !panes.left })} right={() => setPanes({ ...panes, right: !panes.right })}
        openMemoryMode={() => show("memoryMode")} />
      {desk ? <Manuscript desk={desk} show={show} styleCheck={() => void styleCheck().catch(warn)} /> :
        loading ? <div className="empty">正在打开 Inkwell…</div> : book ? <Empty show={show} files={book.files.length} showLeft={showLeft} openLeft={() => setPanes(p => ({ ...p, left: true }))} /> :
          <div className="empty"><h2>Inkwell</h2><button type="button" className="primary" onClick={() => void open().catch(warn)}>打开项目文件夹</button></div>}
    </main>
    {showRight && <Grip side="right" value={rightSize} min={rightMin} max={rightMax} resize={right => setSizes({ ...sizes, right })} />}
    {book && <div className="right-pane" hidden={!showRight}>
      {comparePath && reader && <SideReader book={book} desk={desk} background={parkedDesks} path={comparePath} hit={reader.hit} serial={reader.serial}
        onPick={pickReader} close={() => setReader(undefined)} />}
      {desk && <div className="chat-slot" hidden={!!comparePath} style={{height: "100%"}}>
      <Chat key={desk.key} desk={desk} settings={()=>show("knowledge")} changing={changing} reading={() => show(desk.book.studio && !desk.gate.open ? "queue" : "read")}
        jump={jump} background={parkedDesks} active={showRight && !comparePath && !dialog}
        config={() => show("config")} rules={() => show("rules")} mark={() => show("addMark")}
        connected={connected} connect={() => void connect().catch(warn)}
        suggestionFeedback={suggestionFeedback} />
      </div>}
    </div>}
    <input hidden ref={input} type="file" accept=".docx" onChange={e => {
      const file = e.target.files?.[0]
      e.target.value = ""
      if (file) void docxText(file).then(content => {
        setImported({ name: file.name.replace(/\.docx$/i, ""), content })
        setDialog("import")
      }).catch(warn)
    }} />
    <ToastStack notice={notice} deskNotice={deskNotice} onClearNotice={() => setNotice("")} onClearDeskNotice={() => desk?.alert("")}
      dialogKey={dialog} release={localOnly || focus || loading ? "" : availableVersion} />
    {dialog === "welcome" && <Welcome book={book} connected={connected} custom={custom} localOnly={localOnly} availableVersion={availableVersion} guided={step === 1} choose={start} issue={startIssue} busy={changing || loading} />}
    {dialog === "tutorial" && book && !loading && <Tutorial book={book} step={step} style={style} change={setStyle} dark={dark} theme={setDark}
      memoryMode={desk?.stats?.settings.mode ?? "light"} openMemoryMode={() => show("memoryMode")}
      connected={connected} custom={custom} settings={() => show("config")} rules={() => show("rules")} localOnly={localOnly}
      useCodex={() => configure()} offline={goOffline} previous={() => tutorial(step === 4 ? 3 : step === 3 ? 2 : 1)}
      defer={() => setDialog(undefined)} skip={() => tutorial(0)} next={() => {
        if (step < 4) { tutorial(step === 2 ? 3 : 4); return }
        tutorial(0)
        if (book.studio) show("queue")
        else if (desk && !desk.gate.open) show("read")
        else if (!book.files.length) { setSeeding({ kind: "material", name: "故事大纲" }); setDialog("create") }
      }} />}
    {dialog === "guide" && <Guide close={close} connected={connected} action={choice => {
      if (choice === "welcome") returnHome.current = false
      show(!book && choice === "transfer" ? "welcome" : choice)
    }} />}
    {dialog === "novel" && <NewNovel create={(name, idea) => createBook("new-novel", { name, idea })} close={close} />}
    {dialog === "transfer" && book && <TransferDialog book={book} desk={desk} busy={working || !!desk?.running || !!desk?.applying} appCustom={custom} openConfig={() => setDialog("config")} close={close} />}
    {dialog === "searchBook" && book && <BookSearch book={book} desk={desk} background={parkedDesks} close={close}
      go={(hit, compare) => revealPassage(hit, compare ? "side" : "search")} />}
    {book && <MarksPanel key={book.id} book={book} desk={desk} close={close} go={hit => revealPassage(hit, "bookmark")}
      surface={dialog === "marks" || dialog === "addMark" ? dialog : undefined} />}
    {dialog === "exportBook" && book && <Suspense fallback={<Modal title="合稿导出" close={close}><p role="status">正在准备导出…</p></Modal>}>
      <BookExport book={book} desk={desk} background={parkedDesks} close={close} />
    </Suspense>}
    {dialog==="memory"&&book&&<MemoryPanel book={book} desk={desk} connected={connected} close={close} settings={()=>show("knowledge")} open={m=>void revealSource(m).catch(warn)}/>}
    {dialog==="knowledge"&&book&&<KnowledgeSettings book={book} desk={desk} connected={connected} initialTab={knowledgeTab} currentPath={desk?.path} close={()=>{setKnowledgeTab(undefined);close()}} memory={()=>show("memory")} openMode={()=>show("memoryMode")}/>}
    {dialog==="memoryMode"&&book&&<MemoryModeDialog book={book} desk={desk} bookId={book.id} onOpenModels={()=>openKnowledge("本地模型")} close={close}/>}
    {dialog === "config" && <ProviderDialog initialTab={providerTab} knowledge={book?()=>show("knowledge"):undefined} plugins={() => show("plugins")} close={close} custom={custom} connected={connected} busy={!!desk?.running || !!desk?.applying || working} writing={() => show("rules")}
      connect={connect} disconnect={disconnect} configure={configure} />}
    {dialog === "plugins" && <PluginManager book={book} close={close} openPanel={openPluginPanel} onChanged={handlePluginsChanged} />}
    {dialog === "pluginPanel" && activePluginId && (
      <PluginPanel
        pluginId={activePluginId}
        fallbackTitle={activePlugin?.manifest.ui?.panelTitle || activePlugin?.manifest.name}
        projectId={book?.id}
        projectName={book?.name}
        theme={dark ? "dark" : "light"}
        close={close}
        notify={setNotice}
      />
    )}
    {(dialog === "create" || dialog === "import") && book &&
      <CreateDialog initial={seeding} close={close} book={book} mode={mode} imported={dialog === "import" ? imported : undefined} submit={create}
        smart={imported ? () => { setImportSeed({ sources: [{ name: imported.name + ".docx", text: imported.content }] }); setDialog("bring") } : undefined} />}
    {dialog === "library" && book && <ReferenceLibrary book={book} close={close} open={path => jump(path)}
      classify={sources => { setImportSeed({ sources, reference: book }); setDialog("bring") }} updated={project => {
      setBook(project)
      if (desk) { desk.book = project; void desk.checkGate() }
    }} />}
    {dialog === "studio" && <NewStudio close={close} create={createStudio} />}
    {dialog === "bring" && <ScriptImport seed={importSeed?.sources} reference={importSeed?.reference} custom={custom} connected={connected} blocked={working || !!desk?.running || !!desk?.applying}
      connect={connect} disconnect={disconnect} close={close} install={installScript} />}
    {dialog === "history" && desk && <HistoryDialog close={close} desk={desk} />}
    {(dialog === "compare" || dialog === "draft") && desk && <CompareDialog close={close} desk={desk} draft={dialog === "draft"} />}
    {dialog === "project" && <ProjectMenu book={book} close={close} novel={() => show("novel")} transfer={() => show("transfer")} open={() => void open().catch(warn)} studio={() => show("studio")} bring={() => show("bring")} />}
    {dialog === "queue" && book && <StudioDialog book={book} desk={desk} close={close} backgroundBusy={working}
      select={(path, prompt) => jump(path, undefined, prompt)}
      changed={async (project, focus) => {
        await load(project, focus || desk?.path, "script")
      }} create={(kind, name) => { setSeeding({ kind, name }); setDialog("create") }} />}
    {dialog === "rules" && book && <WritingRules book={book} mode={mode} close={close} saved={async () => {
      if (desk) await desk.checkGate()
    }} />}
    {dialog === "read" && desk && <ReadingDesk desk={desk} close={close} setup={() => show("rules")} open={path => jump(path)}
      create={name => create({ kind: "material", name })} />}
    {dialog === "review" && desk && <ReviewDialog desk={desk} close={close} />}
    {dialog === "report" && <Modal title="剧本文风检查" close={close}><div className="reading">{report}</div></Modal>}
    {dialog === "tools" && desk && <Modal title="正文格式" close={close}>
      <div className="format-more">{Object.entries({ bold: `加粗 ${shortcut("⌘B")}`, italic: `斜体 ${shortcut("⌘I")}`, underline: `下划线 ${shortcut("⌘U")}`, strike: "删除线", highlight: "高亮", quote: "引用段落", unordered: "项目列表", ordered: "编号列表", rule: "分隔线", clear: "清除整段格式" }).map(([id, label]) =>
        <button type="button" key={id} onClick={() => { close(); requestAnimationFrame(() => format(desk.view, id as Format)) }}>{label}</button>)}</div>
      <p className="hint">这些操作会改变 Markdown。下划线和高亮使用内嵌标记。字号、字体等阅读偏好在 Aa 中调整。</p>
    </Modal>}
    {dialog === "type" && <Typography value={style} change={setStyle} close={close} mode={mode} />}
  </div>
}

createRoot(document.getElementById("root")!).render(<App />)

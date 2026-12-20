import { useLayoutEffect, useRef, useState, type PointerEvent as Pointer, type ReactNode } from "react"
import {
  NotebookText, Bold, FileDiff, Italic, Ellipsis, BookOpen, BookText, Check, ChevronDown, ChevronRight, ChevronsUpDown, CircleAlert, Clapperboard, Clock3,
  Download, FileText, FileInput, FolderOpen, Focus, History, List, LoaderCircle, Maximize2, Minimize2, Moon,
  PanelLeft, PanelRight, Plus, Redo2, RefreshCw, Search, Settings2, Sun, Undo2, Users, X
} from "lucide-react"
import { undo, redo, undoDepth, redoDepth } from "@codemirror/commands"
import { openSearchPanel } from "@codemirror/search"
import { characterPath, isChapter } from "../shared/workbench.ts"
import { title, hanCount, type Mode, type Project } from "../shared/types.ts"
import { format, type Format } from "./editor.ts"
import { Icon } from "./ui.tsx"
import { download } from "./Dialogs.tsx"
import { knowledge, memoryLabel } from "./knowledge.ts"
import { errorText } from "./api.ts"
import { notifyWindow } from "./native.ts"
import type { Desk } from "./desk.ts"

export type Dialog = "memory" | "knowledge" | "memoryMode" | "config" | "project" | "create" | "history" | "compare" | "draft" | "import" | "studio" | "report" | "type" | "queue" | "rules" | "read" | "review" | "character" | "tools" | "library" | "welcome" | "guide" | "novel" | "transfer" | "tutorial" | "bring"
type Show = (name: Dialog) => void

function Group({ name, children, count, action }: { name: string; children: ReactNode; count: number; action?: ReactNode }) {
  const [expanded, setExpanded] = useState(true)
  return <section className="file-group">
    <div className="group-top">
      <button className="kicker" onClick={() => setExpanded(!expanded)} aria-expanded={expanded}>
        {expanded ? <ChevronDown /> : <ChevronRight />}{name}<small>{count}</small>
      </button>{action}
    </div>
    {expanded && children}
  </section>
}

export function Sidebar({ book, mode, desk, availableVersion, select, changeMode, show, dark, toggleTheme, refresh, folder }: {
  availableVersion: string
  book: Project; mode: Mode; desk?: Desk; select: (path: string) => void; show: Show
  changeMode: (mode: Mode) => void; dark: boolean; toggleTheme: () => void; refresh: () => void; folder: () => void
}) {
  const [query, setQuery] = useState("")
  const script = mode === "script"
  const files = book.files.filter(f => f.toLowerCase().includes(query.toLowerCase()))
  const chapters = files.filter(path => book.studio ? path.startsWith("正文/") : isChapter(path))
  const people = files.filter(characterPath)
  const resources = files.filter(path => path.startsWith("参考资料/"))
  const notes = files.filter(f => !resources.includes(f) && !chapters.includes(f) && !characterPath(f) &&
    !/^审稿\/(?:历史版本|操作记录|审稿起点|分场确认|验收快照)\//.test(f))
  const summarize = (f: string) => /人物|角色/.test(f) ? <Users /> : /大纲|目录/.test(f) ? <List /> : /设定|世界/.test(f) ? <BookText /> : <FileText />
  const list = (paths: string[], main: boolean) => paths.map(path => {
    const dir = path.split("/").slice(0, -1).join("/")
    const label = path.startsWith("参考资料/") && dir !== "参考资料" ? dir.split("/").at(-1) + " / " + title(path) :
      book.studio && !main && dir && !["资料", "人物"].includes(dir) ? dir + " / " + title(path) : title(path)
    const active = desk?.path === path
    return <button className={"file-row" + (active ? " selected" : "")} key={path} onClick={() => select(path)} title={path}
      aria-current={active ? "page" : undefined}>
      {main ? <FileText /> : summarize(path)}<span>{label}</span>{active && desk?.file.dirty && <i className="dot" />}
    </button>
  })
  return <aside className="library" aria-label="作品目录">
    <div className="brand bar"><button className="home-button" aria-label="作品首页" title="作品首页与新建作品" onClick={() => show("welcome")}><img src="/inkwell.svg" width="29" height="29" alt="" /><span>Inkwell</span></button>
      <Icon className="push" label="刷新文件列表" onClick={refresh}><RefreshCw /></Icon>
    </div>
    {availableVersion && <button className="studio-link" onClick={() => notifyWindow("updates")}>
      <Download />有新版本 {availableVersion}<ChevronRight className="push" /></button>}
    <button className="book" onClick={() => show("project")} title={book.directory}>
      <span className="book-spine"><span /></span>
      <strong>{book.name}</strong>{book.sample && <small>示例</small>}<ChevronsUpDown className="push" />
    </button>
    <div className="segment">
      <button aria-pressed={!script} className={!script ? "selected" : ""} onClick={() => changeMode("novel")}><BookOpen />小说</button>
      <button aria-pressed={script} className={script ? "selected" : ""} onClick={() => changeMode("script")}><Clapperboard />剧本</button>
    </div>
    <button className="studio-link prominent-settings" onClick={() => show("config")}><Settings2 />设置<ChevronRight className="push" /></button>
    <div className="search library-search"><Search /><input aria-label="查找文件" value={query} onChange={e => setQuery(e.target.value)} placeholder="查找文件" />
      {query && <Icon label="清除查找" onClick={() => setQuery("")}><X /></Icon>}
    </div>
    <button className="studio-link memory-link" onClick={()=>show("memory")}><NotebookText/>作品记忆<ChevronRight className="push"/></button>
    {script && !book.studio && <button className="studio-link" onClick={() => show("studio")}><Clapperboard />新建剧本项目<ChevronRight className="push" /></button>}
    {book.studio && <button className="studio-link" aria-label="工作台进度" onClick={() => show("queue")}>
      <Clock3 />工作台进度{desk?.gate.task && <small>{desk.gate.stage}</small>}<ChevronRight className="push" />
    </button>}
    <nav>
      <Group name={script ? "分集正文" : "章节目录"} count={chapters.length} action={<Icon label={script ? "新建分集" : "新建章节"} onClick={() => show(book.studio ? "queue" : "create")}><Plus /></Icon>}>
        {list(chapters, true)}
        {!chapters.length && !query && <button className="add-first" onClick={() => show(book.studio ? "queue" : "create")}><Plus />{book.studio ? "从工作台开始" : script ? "新建第一集" : "新建第一章"}</button>}
      </Group>
      <Group name="人物小传" count={people.length} action={<Icon label="新建人物小传" onClick={() => show("character")}><Plus /></Icon>}>
        {list(people, false)}
        {!people.length && !query && <button className="add-first" onClick={() => show("character")}><Users />添加人物</button>}
      </Group>
      {notes.length > 0 && <Group name={script ? "剧本资料" : "创作资料"} count={notes.length}>{list(notes, false)}</Group>}
      {!!resources.length && <Group name="参考资料" count={resources.length} action={<Icon label="添加参考资料" onClick={() => show("library")}><Plus /></Icon>}>{list(resources, false)}</Group>}
      {!files.length && query && <p className="hint">没有找到文稿。</p>}
    </nav>
    <div className="library-bottom">
      <button onClick={() => show("bring")}><FileInput />智能导入</button>
      <button onClick={() => show("create")}><Plus />{script ? "新建剧本文件" : book.studio ? "新建资料" : "新建章节"}</button>
      <button onClick={() => show("import")}><FileInput />导入 DOCX</button>
      <button onClick={() => show("library")}><BookOpen />参考资料库</button>
      <button onClick={() => show("rules")}><BookText />写作设置</button>
      <div className="bottom-row">
        <button onClick={folder}><FolderOpen />打开项目</button>
        <Icon className="push" label={dark ? "浅色模式" : "深色模式"} onClick={toggleTheme}>{dark ? <Sun /> : <Moon />}</Icon>
      </div>
    </div>
  </aside>
}

export function Toolbar({ desk, show, focus, toggleFocus, left, right, settings, openMemoryMode }: {
  desk?: Desk; show: Show; focus: boolean; toggleFocus: () => void; left: () => void; right: () => void; settings: () => void; openMemoryMode: () => void
}) {
  const view = desk?.view
  const disabled = !view || !!desk?.readOnly
  const current = view?.state.doc.lineAt(view.state.selection.main.head).text ?? ""
  const level = current.startsWith("### ") ? "h3" : current.startsWith("## ") ? "h2" : current.startsWith("# ") ? "h1" : "body"
  const apply = (kind: Format) => {
    if (view && desk) format(view, kind, Number(/第(\d+)集/.exec(desk.path)?.[1]) || 1)
  }
  return <header className="toolbar bar">
    {!focus && <><Icon label="切换目录栏" onClick={left}><PanelLeft /></Icon><span className="divider" /></>}
    <Icon label="撤销 ⌘Z" disabled={disabled || !undoDepth(view!.state)} onClick={() => { undo(view!); view!.focus() }}><Undo2 /></Icon>
    <Icon label="重做 ⇧⌘Z" disabled={disabled || !redoDepth(view!.state)} onClick={() => { redo(view!); view!.focus() }}><Redo2 /></Icon>
    <span className="divider" />
    <label className="format-select">
      <select aria-label="段落样式" disabled={disabled} value={level} onChange={e => apply(e.target.value as Format)}>
        <option value="body">正文</option><option value="h1">标题</option><option value="h2">小标题</option><option value="h3">三级标题</option>
      </select><ChevronDown />
    </label>
    <Icon label="加粗 ⌘B" disabled={disabled} onClick={() => apply("bold")}><Bold /></Icon>
    <Icon label="斜体 ⌘I" className="optional-format" disabled={disabled} onClick={() => apply("italic")}><Italic /></Icon>
    <Icon label="更多格式" disabled={disabled} onClick={() => show("tools")}><Ellipsis /></Icon>
    <Icon label="排版" className="type-btn" onClick={() => show("type")}>Aa</Icon>
    <div className="spacer" />
    {desk && <button className={"toolbar-mode " + (desk.stats?.settings.mode === "standard" ? "standard" : "light")} onClick={openMemoryMode} aria-label={`作品记忆模式：${desk.stats?.settings.mode === "standard" ? "标准模式" : "轻量模式"}`} title="切换作品记忆模式">
      <span className="toolbar-mode-dot" /><span><small>作品记忆</small><strong>{desk.stats?.settings.mode === "standard" ? "标准模式" : "轻量模式"}</strong></span><ChevronDown />
    </button>}
    <button className="toolbar-settings" onClick={settings} aria-label="设置" title="打开设置"><Settings2 /><span>设置</span></button>
    <span className="divider" />
    <Icon label="查找与替换 ⌘F" disabled={!view} onClick={() => view && openSearchPanel(view)}><Search /></Icon>
    <button className="review-btn" aria-label="审阅修改" title="审阅修改与版本对比" disabled={!desk} onClick={() => show("review")}><FileDiff /><span>审阅</span></button>
    <Icon label="版本历史" disabled={!view} onClick={() => show("history")}><History /></Icon>
    <Icon label={focus ? "退出专注模式" : "专注模式"} onClick={toggleFocus}>{focus ? <Minimize2 /> : <Maximize2 />}</Icon>
    {!focus && <><span className="divider" /><Icon label="切换对话栏" onClick={right}><PanelRight /></Icon></>}
  </header>
}

export function Manuscript({ desk, show, styleCheck }: { desk: Desk; show: Show; styleCheck: () => void }) {
  const mount = useRef<HTMLDivElement>(null)
  const file = desk.file
  useLayoutEffect(() => {
    const node = mount.current!
    node.appendChild(desk.view.dom)
    desk.view.requestMeasure()
    return () => desk.view.dom.remove()
  }, [desk])
  const styles = { scene: "场景头", role: "人物", action: "动作", dialogue: "台词" } as const
  const ep = Number(/第(\d+)集/.exec(desk.path)?.[1])
  return <>
    {!desk.gate.open && !desk.file.disk.readOnly && <div className="status-banner required-banner">
      <BookOpen /><span>{desk.gate.reason}</span>
      <button className="push" onClick={() => show(desk.book.studio ? "queue" : "read")}>{desk.book.studio ? "前往工作台" : "查看必读"}</button>
    </div>}
    {desk.file.traceWarning && <div className="status-banner">{desk.file.traceWarning}</div>}
    {desk.mode === "script" && desk.gate.stage !== "独立研读" && <div className="scene-tools">
      <Clapperboard />
      {Object.entries(styles).map(([kind, label]) => <button key={kind} disabled={desk.readOnly} onClick={() => format(desk.view, kind as Format, ep || 1)}>{label}</button>)}
      {desk.book.studio && /^正文\/第\d+集\.md$/.test(desk.path) && <button className="push" onClick={styleCheck}>检查文风</button>}
    </div>}
    {(file.conflict || file.error || file.draftError || file.recovered.length > 0) && <div className="status-banner" role="alert">
      <CircleAlert />
      {file.conflict ? <>磁盘版本已变化，暂停保存。<button onClick={() => show("compare")}>对比两版</button></> :
        file.error ? <>{file.error}<button onClick={() => void file.flush()}>重试</button><button onClick={() => download(desk)}>导出</button></> :
        file.draftError ? <>浏览器无法保留应急草稿，请检查本地存储空间。</> :
          <>发现未保存的输入。<button onClick={() => show("draft")}>查看草稿</button></>}
    </div>}
    <div className="editor" ref={mount} />
    <footer className="editor-foot">
      <span title="仅统计汉字，不含标点和标记">{desk.count.toLocaleString()} 字</span>
      {desk.selected && <span>选中 {hanCount(desk.selected)} 字</span>}
      {file.disk.revision && <small>{file.disk.revision}</small>}
      {desk.pending.length > 0 && <button className="pending" onClick={() => show("review")}>{desk.pending.length} 条待审阅</button>}
      <span className="spacer" />
      <button className="kb-state" onClick={()=>show("knowledge")} title={desk.memoryIssue||desk.stats?.lastError||"作品记忆设置"}>
        {desk.memoryIssue?"知识库暂不可用":desk.deferred?"启用作品记忆":file.dirty?"草稿优先":memoryLabel(desk.stats)}
      </button>
      {(desk.memoryIssue||desk.stats?.lastError||!!desk.stats?.errors)&&<button className="text-btn kb-retry" onClick={()=>{
        void knowledge(desk.book.id,"retry").then(()=>desk.memoryStatus()).catch(e=>desk.alert(errorText(e)))
      }}>重试</button>}
      <button className="save" aria-label="保存文稿" onClick={() => file.conflict ? show("compare") : void file.flush()} title={desk.path + " · ⌘S"}>
        {file.saving ? <LoaderCircle className="spin" /> : file.error || file.conflict ? <CircleAlert /> : file.dirty ? <Clock3 /> : <Check />}
        {desk.applying ? "核对修改…" : desk.readOnly && !file.dirty ? "只读" : file.state}
      </button>
    </footer>
  </>
}

export function Empty({ show, files }: { show: Show; files: number }) {
  return <div className="empty">
    <Focus /><h2>{files ? "选择一份文稿" : "开始写作"}</h2>
    <p>{files ? "找到 " + files + " 份文稿。点击左侧文件名开始编辑。" : "这里还没有 Markdown 文稿。新建第一章，或导入 DOCX 正文。"}</p>
    <button className="primary" onClick={() => show("create")}><Plus />新建文稿</button>
  </div>
}

export function Grip({ side, resize }: { side: "left" | "right"; resize: (pixels: number) => void }) {
  function move(e: Pointer) {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) resize(side === "left" ? e.clientX : innerWidth - e.clientX)
  }
  return <div className={"grip " + side} role="separator" aria-orientation="vertical" aria-label={side === "left" ? "调整目录宽度" : "调整对话宽度"}
    onPointerDown={e => e.currentTarget.setPointerCapture(e.pointerId)} onPointerMove={move}
    onPointerUp={e => e.currentTarget.releasePointerCapture(e.pointerId)} onDoubleClick={() => resize(0)} />
}

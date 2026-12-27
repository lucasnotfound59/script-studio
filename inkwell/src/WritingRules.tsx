import { useEffect, useMemo, useState } from "react"
import { BookOpen, Check, PencilLine, RotateCcw, Search, Settings2, Undo2 } from "lucide-react"
import { api, errorText } from "./api.ts"
import { Buttons, Modal } from "./ui.tsx"
import { creativityLabels, defaults, type Gate, type Preferences } from "../shared/workbench.ts"
import { title, type Mode, type Project } from "../shared/types.ts"
import type { Desk } from "./desk.ts"

type Options = { value: Preferences; auto: string[]; official: Record<string, string>; signature: string }

function folderOf(path: string): string {
  const slash = path.lastIndexOf("/")
  return slash < 0 ? "根目录" : path.slice(0, slash)
}

export function WritingRules({ book, mode, close, saved }: {
  book: Project; mode: Mode; close: () => void; saved: () => Promise<void>
}) {
  const activeMode: "novel" | "script" = book.studio ? "script" : mode
  const [options, setOptions] = useState<Options>()
  const [value, setValue] = useState<Preferences>(defaults)
  const [panel, setPanel] = useState<"prompt" | "docs">("prompt")
  const [section, setSection] = useState<string>(activeMode)
  const [query, setQuery] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [undoPrompt, setUndoPrompt] = useState<{ section: string; label: string; text: string; wasCustom: boolean }>()

  useEffect(() => {
    void api<Options>("settings", { project: book.id }).then(o => { setOptions(o); setValue(o.value) }).catch(e => setError(errorText(e)))
  }, [book.id])

  const original = { ...defaults.stages, ...options?.official }
  const fields: Record<string, string> = activeMode === "script"
    ? { script: "剧本 · 通用", ...Object.fromEntries(Object.keys(original).map(k => [k, k])) }
    : { novel: "小说 · 通用", ...Object.fromEntries(Object.keys(original).map(k => [k, k])) }

  const safeSection = Object.hasOwn(fields, section) ? section : activeMode
  const isGlobal = safeSection === "novel" || safeSection === "script"
  const content = isGlobal ? value[safeSection] : value.stages[safeSection] ?? original[safeSection] ?? ""

  const isCustomized = (key: string): boolean => {
    if (key === "novel" || key === "script") return value[key] !== defaults[key]
    return Object.hasOwn(value.stages, key) && value.stages[key] !== (original[key] ?? "")
  }

  const update = (text?: string) => {
    if (isGlobal) setValue({ ...value, [safeSection]: text ?? defaults[safeSection] })
    else {
      const stages = { ...value.stages }
      if (text == null) delete stages[safeSection]
      else stages[safeSection] = text
      setValue({ ...value, stages })
    }
  }

  const restoreDefault = () => {
    const wasCustom = isCustomized(safeSection)
    const previousText = content
    if (wasCustom) {
      setUndoPrompt({ section: safeSection, label: fields[safeSection] ?? safeSection, text: previousText, wasCustom })
    }
    update()
  }

  const undoRestore = () => {
    if (!undoPrompt) return
    const target = undoPrompt
    setUndoPrompt(undefined)
    if (target.section === "novel" || target.section === "script") {
      setValue(prev => ({ ...prev, [target.section]: target.text }))
    } else {
      setValue(prev => ({ ...prev, stages: { ...prev.stages, [target.section]: target.text } }))
    }
    setSection(target.section)
  }

  const list = value.required ?? options?.auto ?? []
  const pending = Boolean(options && JSON.stringify(value) !== JSON.stringify(options.value))
  const allPaths = useMemo(() => Array.from(new Set([...list, ...book.files])), [list, book.files])
  const filteredPaths = useMemo(() => {
    const q = query.trim().toLowerCase()
    return q ? allPaths.filter(p => p.toLowerCase().includes(q)) : allPaths
  }, [allPaths, query])
  const groupedPaths = useMemo(() => {
    const groups = new Map<string, string[]>()
    for (const p of filteredPaths) {
      const folder = folderOf(p)
      const items = groups.get(folder) ?? []
      items.push(p)
      groups.set(folder, items)
    }
    return [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0], "zh-CN"))
  }, [filteredPaths])

  const requestClose = () => {
    if (pending) setConfirmDiscard(true)
    else close()
  }

  const save = async () => {
    setBusy(true); setError("")
    try {
      await api("configure", { project: book.id, signature: options!.signature, value })
      await saved()
      close()
    } catch (e) { setError(errorText(e)) } finally { setBusy(false) }
  }

  return <Modal wide title="写作设置" close={requestClose}>
    <div className="segment full">
      <button type="button" className={panel === "prompt" ? "selected" : ""} onClick={() => setPanel("prompt")}><PencilLine />自动提示词</button>
      <button type="button" className={panel === "docs" ? "selected" : ""} onClick={() => setPanel("docs")}><BookOpen />写作前必读</button>
    </div>
    {panel === "prompt" && options && <>
      <p className="hint">每次发送时自动附带「通用提示词 + 当前步骤 + 对话分工」。修改只对《{book.name}》生效，保留项目原版。读写范围、审批和安全校验由应用执行。</p>
      <label className="field">创作自由度<select value={value.creativity} onChange={e => setValue({ ...value, creativity: e.target.value as Preferences["creativity"] })}>
        {Object.entries(creativityLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <p className="creativity-help">保守编辑更适合校对和平稳回改。平衡协作保留设定，同时允许自然尝试表达。放开创作会主动提供更大胆的动作、对白、意象和候选剧情，但新增设定仍需你确认。文学创作不会把模型自身的免责声明和防御性措辞塞进正文或创作方案。</p>
      <label className="field">选择提示词<select value={safeSection} onChange={e => setSection(e.target.value)}>
        {Object.entries(fields).map(([key, label]) => <option key={key} value={key}>{label}{isCustomized(key) ? " · 已自定义" : ""}</option>)}
      </select></label>
      <textarea aria-label="提示词内容" className="prompt-text" value={content} onChange={e => update(e.target.value)}
        maxLength={isGlobal ? 12000 : 30000} spellCheck={false} />
      <div className="row">
        <button type="button" className="text-btn" disabled={!isCustomized(safeSection)} onClick={restoreDefault}><RotateCcw />恢复本项默认</button>
        <small className="push">{content.length.toLocaleString()} 字</small>
      </div>
      {undoPrompt && (
        <div className="memory-row memory-warn" role="status">
          <span>已恢复「{undoPrompt.label}」为默认内容</span>
          <button type="button" className="quiet" onClick={undoRestore}><Undo2 />撤销</button>
          <button type="button" className="text-btn push" onClick={() => setUndoPrompt(undefined)}>关闭</button>
        </div>
      )}
    </>}
    {panel === "docs" && options && (book.studio ? <>
      <p>剧本沿用工作台原有的分步阅读范围。编剧确认分场后，必须核读写作包与分场表，填写三条约束才能开写。</p>
      <div className="fixed-rules">{[
        ["立项", "项目配置、世界观与主线、文风规范和格式"],
        ["人物", "项目设定、秘密与人物卡模板"], ["大纲", "设定、人物卡、总览、细纲模板、伏笔与秘密"],
        ["分场", "仅使用本集写作包和当前分场稿"], ["写作与审稿", "本集写作包、已确认分场表、本集稿件及审稿记录"],
        ["更新前情", "本集已验收稿、写作包、审稿记录和全剧前情"]
      ].map(([k, v]) => <div key={k}><strong>{k}</strong><span>{v}</span></div>)}</div>
      <p className="hint">必读版本被改动时，工作台会要求重新核读。其他集完整正文不能附加到写作请求中。</p>
    </> : <>
      <p className="hint">正文开始前按版本核读。AI 助手每次都会收到这些文档的实际内容，缺失或空白时暂停写作。准备大纲、人物和资料时不受正文限制。</p>
      <label className="check"><input type="checkbox" checked={value.authorRequired} onChange={e => setValue({ ...value, authorRequired: e.target.checked })} />我也要先读完并确认，才可编辑正文</label>
      <label className="check"><input type="checkbox" checked={value.includePeople} onChange={e => setValue({ ...value, includePeople: e.target.checked })} />新建的独立人物小传自动加入必读清单</label>
      <div className="row">
        <strong>{value.required === null ? "自动识别" : "自定义清单"}</strong>
        <small style={{ marginLeft: 8 }}>已选 {list.length} / {allPaths.length} 份</small>
        <button type="button" className="push text-btn" onClick={() => setValue({ ...value, required: null })}>恢复自动识别</button>
      </div>
      <div className="search" style={{ marginBlock: 8 }}>
        <Search />
        <input aria-label="搜索必读文件" value={query} placeholder="按文件名或目录筛选" onChange={e => setQuery(e.target.value)} />
      </div>
      <div className="choices">
        {groupedPaths.map(([folder, paths]) => {
          const checkedCount = paths.filter(p => list.includes(p)).length
          return <details key={folder} open>
            <summary>{folder} <small>（已选 {checkedCount} / {paths.length}）</small></summary>
            {paths.map(path => <label key={path}>
              <input type="checkbox" checked={list.includes(path)}
                onChange={() => setValue({ ...value, required: list.includes(path) ? list.filter(p => p !== path) : [...list, path] })} />
              {title(path)}{!book.files.includes(path) ? "（待创建）" : ""}
              <small className="push" style={{ opacity: 0.7 }}>{path}</small>
            </label>)}
          </details>
        })}
        {!groupedPaths.length && <p className="hint">没有匹配的文件。</p>}
      </div>
      <small>勾选的文件按资料处理，可单独打开补写。只选你愿意在主动发送请求时提供给 AI 助手的资料。文件过多可能占用发送容量。</small>
    </>)}
    {error && <p className="error">{error}</p>}
    {confirmDiscard ? (
      <div className="memory-row memory-warn">
        <span>有尚未保存的写作设置，放弃修改并关闭？</span>
        <button type="button" className="quiet" onClick={() => setConfirmDiscard(false)}>继续编辑</button>
        <button type="button" className="primary" onClick={close}>放弃并关闭</button>
      </div>
    ) : (
      <Buttons close={requestClose}><button type="button" className="primary" disabled={busy || !options} onClick={() => void save()}>保存写作设置</button></Buttons>
    )}
  </Modal>
}

export function ReadingDesk({ desk, close, setup, open, create }: {
  desk: Desk; close: () => void; setup: () => void; open: (file: string) => void; create: (file: string) => Promise<void>
}) {
  const [gate, setGate] = useState<Gate>()
  const [visited, setVisited] = useState(new Set<number>())
  const [index, setIndex] = useState(0)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    void api<Gate>("gate", { ...desk.file.ref, withText: true }).then(value => {
      setGate(value)
      const start = value.docs.findIndex(d => !d.reviewed)
      setIndex(start < 0 ? value.docs.length ? 0 : -1 : start)
      setVisited(new Set([start]))
    }).catch(e => setError(errorText(e)))
  }, [desk])
  const select = (i: number) => { setIndex(i); setVisited(new Set(visited).add(i)) }
  const nextUnread = gate?.docs.findIndex((item, i) => !item.reviewed && !visited.has(i)) ?? -1
  const item = gate?.docs[index]
  const totalDocs = gate?.docs.length ?? 0
  const reviewedCount = gate?.docs.filter((doc, i) => doc.reviewed || visited.has(i)).length ?? 0
  const totalChars = gate?.docs.reduce((sum, doc) => sum + (doc.text?.length ?? 0), 0) ?? 0
  const perform = async (task: () => Promise<void>) => {
    setBusy(true); setError("")
    try { await task(); close() } catch (e) { setError(errorText(e)) } finally { setBusy(false) }
  }
  const canCreateMaterial = Boolean(item && item.missing && !desk.book.files.includes(item.path) && (item.path === "资料/故事大纲.md" || item.path.startsWith("资料/")))
  const createName = item?.path.replace(/^资料\//, "").replace(/\.(md|markdown)$/i, "") ?? ""
  return <Modal wide title="写作前核读" close={close}>
    {gate && <>
      <div className="row">
        <span>{gate.task && gate.task + " · "}{gate.stage}</span>
        {totalDocs > 0 && <small style={{ marginLeft: 10 }}>已核读 {reviewedCount} / {totalDocs} 份 · 约 {totalChars.toLocaleString()} 字</small>}
        <button type="button" className="push text-btn" onClick={setup}><Settings2 />写作设置</button>
      </div>
      <p className="hint">{gate.reason || "项目规则和下列资料将在每次发送时自动附带。单独打开此窗口不会调用 AI 助手。"}</p>
      <div className="history-layout reader-layout">
        <div className="snapshots">
          {gate.docs.map((doc, i) => <button type="button" title={doc.path} key={doc.path} className={index === i ? "current" : ""} onClick={() => select(i)}>
            {doc.reviewed || visited.has(i) ? <Check /> : <BookOpen />}{title(doc.path)}
            <small>{doc.missing ? "待补全" : doc.reviewed ? "已核读" : visited.has(i) ? "已查看" : "未读"}</small>
          </button>)}
          <button type="button" className={index < 0 ? "current" : ""} onClick={() => select(-1)}><PencilLine />自动提示词</button>
        </div>
        <div className="reading" key={index}>
          {item?.missing ? <>
            <p>{item.path} 还没有有效内容。</p>
            <div className="memory-row">
              {desk.book.files.includes(item.path) ? (
                <button type="button" className="primary" onClick={() => open(item.path)}>打开补写</button>
              ) : <>
                {canCreateMaterial && (
                  <button type="button" className="primary" disabled={busy} onClick={() => void perform(() => create(createName))}>新建此文件</button>
                )}
                <button type="button" className="quiet" onClick={setup}>前往写作设置移除</button>
              </>}
            </div>
          </> : item?.text ?? [gate.prompt, desk.session.role].filter(Boolean).join("\n\n") ?? ""}
        </div>
      </div>
      {error && <p className="error">{error}</p>}
      <div className="buttons">
        {item && !item.missing && desk.book.files.includes(item.path) && <button type="button" className="quiet" onClick={() => open(item.path)}>打开原文</button>}
        {gate.open || desk.book.studio ? <button type="button" className="primary" onClick={close}>完成</button> :
          nextUnread >= 0 ? <button type="button" className="primary" onClick={() => select(nextUnread)}>阅读下一份</button> :
          <button type="button" className="primary" disabled={busy || !gate.docs.length || gate.docs.some(d => d.missing)}
            onClick={() => void perform(async () => desk.updateGate(await api<Gate>("ack", { ...desk.file.ref, signature: gate.identity })))}>我已核读，开始写作</button>}
      </div>
    </>}
    {!gate && <p className={error ? "error" : "hint"}>{error || "正在读取最新版本…"}</p>}
  </Modal>
}

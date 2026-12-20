import { useEffect, useState } from "react"
import { BookOpen, Check, PencilLine, RotateCcw, Settings2 } from "lucide-react"
import { api, errorText } from "./api.ts"
import { Buttons, Modal } from "./ui.tsx"
import { creativityLabels, defaults, type Gate, type Preferences } from "../shared/workbench.ts"
import { title, type Mode, type Project } from "../shared/types.ts"
import type { Desk } from "./desk.ts"

type Options = { value: Preferences; auto: string[]; official: Record<string, string>; signature: string }

export function WritingRules({ book, mode, close, saved }: {
  book: Project; mode: Mode; close: () => void; saved: () => Promise<void>
}) {
  const [options, setOptions] = useState<Options>()
  const [value, setValue] = useState<Preferences>(defaults)
  const [panel, setPanel] = useState<"prompt" | "docs">("prompt")
  const [section, setSection] = useState<string>(book.studio ? "script" : mode)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    void api<Options>("settings", { project: book.id }).then(o => { setOptions(o); setValue(o.value) }).catch(e => setError(errorText(e)))
  }, [book.id])
  const global = section === "novel" || section === "script"
  const original = { ...defaults.stages, ...options?.official }
  const fields = { novel: "小说 · 通用", script: "剧本 · 通用", ...Object.fromEntries(Object.keys(original).map(k => [k, k])) }
  const content = global ? value[section] : value.stages[section] ?? original[section] ?? ""
  const update = (text?: string) => {
    if (global) setValue({ ...value, [section]: text ?? defaults[section] })
    else {
      const stages = { ...value.stages }
      if (text == null) delete stages[section]
      else stages[section] = text
      setValue({ ...value, stages })
    }
  }
  const list = value.required ?? options?.auto ?? []
  const save = async () => {
    setBusy(true); setError("")
    try {
      await api("configure", { project: book.id, signature: options!.signature, value })
      await saved()
      close()
    } catch (e) { setError(errorText(e)) } finally { setBusy(false) }
  }
  return <Modal wide title="写作设置" close={close}>
    <div className="segment full">
      <button className={panel === "prompt" ? "selected" : ""} onClick={() => setPanel("prompt")}><PencilLine />自动提示词</button>
      <button className={panel === "docs" ? "selected" : ""} onClick={() => setPanel("docs")}><BookOpen />写作前必读</button>
    </div>
    {panel === "prompt" && options && <>
      <p className="hint">每次发送自动注入「通用提示词 + 当前步骤 + 对话分工」。修改只对《{book.name}》生效，保留项目原版。读写范围、审批和安全校验由应用执行。</p>
      <label className="field">创作自由度<select value={value.creativity} onChange={e => setValue({ ...value, creativity: e.target.value as Preferences["creativity"] })}>
        {Object.entries(creativityLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <p className="creativity-help">保守编辑更适合校对和平稳回改。平衡协作保留设定，同时允许自然尝试表达。放开创作会主动提供更大胆的动作、对白、意象和候选剧情，但新增设定仍需你确认。文学创作不会把模型自身的免责声明和防御性措辞塞进正文或创作方案。</p>
      <label className="field">选择提示词<select value={section} onChange={e => setSection(e.target.value)}>
        {Object.entries(fields).map(([key, label]) => <option key={key} value={key}>{label}{Object.hasOwn(value.stages, key) && value.stages[key] !== defaults.stages[key] ? " · 已自定义" : ""}</option>)}
      </select></label>
      <textarea aria-label="提示词内容" className="prompt-text" value={content} onChange={e => update(e.target.value)}
        maxLength={global ? 12000 : 30000} spellCheck={false} />
      <div className="row"><button className="text-btn" onClick={() => update()}><RotateCcw />恢复本项默认</button>
        <small className="push">{content.length.toLocaleString()} 字符</small></div>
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
      <p className="hint">正文开始前按版本核读。AI 每次都会收到这些文档的实际内容，缺失或空白时暂停写作。准备大纲、人物和资料时不受正文限制。</p>
      <label className="check"><input type="checkbox" checked={value.authorRequired} onChange={e => setValue({ ...value, authorRequired: e.target.checked })} />我也要先读完并确认，才可编辑正文</label>
      <label className="check"><input type="checkbox" checked={value.includePeople} onChange={e => setValue({ ...value, includePeople: e.target.checked })} />新建的独立人物小传自动加入必读清单</label>
      <div className="row"><strong>{value.required === null ? "自动识别" : "自定义清单"}</strong>
        <button className="push text-btn" onClick={() => setValue({ ...value, required: null })}>恢复自动识别</button></div>
      <div className="choices">{Array.from(new Set([...list, ...book.files])).map(path => <label key={path}>
        <input type="checkbox" checked={list.includes(path)}
          onChange={() => setValue({ ...value, required: list.includes(path) ? list.filter(p => p !== path) : [...list, path] })} />
        {path}{!book.files.includes(path) ? "（待创建）" : ""}</label>)}</div>
      <small>勾选的文件按资料处理，可单独打开补写。只选你愿意在主动发送请求时提供给模型的资料。</small>
    </>)}
    {error && <p className="error">{error}</p>}
    <Buttons close={close}><button className="primary" disabled={busy || !options} onClick={() => void save()}>保存写作设置</button></Buttons>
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
  const perform = async (task: () => Promise<void>) => {
    setBusy(true); setError("")
    try { await task(); close() } catch (e) { setError(errorText(e)) } finally { setBusy(false) }
  }
  return <Modal wide title="写作前核读" close={close}>
    {gate && <>
      <div className="row">
        <span>{gate.task && gate.task + " · "}{gate.stage}</span>
        <button className="push text-btn" onClick={setup}><Settings2 />写作设置</button>
      </div>
      <p className="hint">{gate.reason || "项目规则和下列资料将在发送时自动附带。单独打开此窗口不会调用模型。"}</p>
      <div className="history-layout reader-layout">
        <div className="snapshots">
          {gate.docs.map((doc, i) => <button title={doc.path} key={doc.path} className={index === i ? "current" : ""} onClick={() => select(i)}>
            {doc.reviewed || visited.has(i) ? <Check /> : <BookOpen />}{title(doc.path)}
            <small>{doc.missing ? "待补全" : doc.reviewed ? "已核读" : visited.has(i) ? "已查看" : "未读"}</small>
          </button>)}
          <button className={index < 0 ? "current" : ""} onClick={() => select(-1)}><PencilLine />自动提示词</button>
        </div>
        <div className="reading" key={index}>
          {item?.missing ? <>
            <p>{item.path} 还没有有效内容。</p>
            {desk.book.files.includes(item.path) ?
              <button className="primary" onClick={() => open(item.path)}>打开补写</button> :
              item.path === "资料/故事大纲.md" && <button className="primary" disabled={busy} onClick={() => void perform(() => create("故事大纲"))}>创建故事大纲</button>}
          </> : item?.text ?? [gate.prompt, desk.session.role].filter(Boolean).join("\n\n") ?? ""}
        </div>
      </div>
      {error && <p className="error">{error}</p>}
      <div className="buttons">
        {item && !item.missing && desk.book.files.includes(item.path) && <button className="quiet" onClick={() => open(item.path)}>打开原文</button>}
        {gate.open || desk.book.studio ? <button className="primary" onClick={close}>完成</button> :
          nextUnread >= 0 ? <button className="primary" onClick={() => select(nextUnread)}>阅读下一份</button> :
          <button className="primary" disabled={busy || !gate.docs.length || gate.docs.some(d => d.missing)}
            onClick={() => void perform(async () => desk.updateGate(await api<Gate>("ack", { ...desk.file.ref, signature: gate.identity })))}>我已核读，开始写作</button>}
      </div>
    </>}
    {!gate && <p className={error ? "error" : "hint"}>{error || "正在读取最新版本…"}</p>}
  </Modal>
}

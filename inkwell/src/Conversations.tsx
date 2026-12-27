import { useEffect, useState } from "react"
import { ArrowRight, Check, MessageCircle, PencilLine, Plus, Trash2 } from "lucide-react"
import { title } from "../shared/types.ts"
import { Buttons, Icon, Modal } from "./ui.tsx"
import { chatDirectory, type Conversation } from "./storage.ts"
import type { Desk } from "./desk.ts"
import { errorText } from "./api.ts"

const roles = [
  ["文字润色", "只负责语言、意象和叙述节奏，保留情节与人物立场。"],
  ["人物对白", "专注人物说话习惯、潜台词和关系变化，不擅自更改设定。"],
  ["情节校对", "核对时间线、因果和伏笔。标明依据，缺乏证据时先问作者。"],
  ["分场设计", "按分集目标规划场次、地点、人物和每场任务，检查衔接和冲突。"]
]

type Other = { path: string; session: Conversation }
export function Conversations({ desk, create, close, jump, background }: {
  desk: Desk; create: boolean; close: () => void
  jump: (path: string, id: string) => void; background: Desk[]
}) {
  const [screen, setScreen] = useState<"list" | "edit" | "create">(create ? "create" : "list")
  const [editingId, setEditingId] = useState("")
  const [name, setName] = useState("")
  const [role, setRole] = useState("")
  const [others, setOthers] = useState<Other[]>([])
  const [otherServiceCount, setOtherServiceCount] = useState(0)
  const [error, setError] = useState("")
  useEffect(() => {
    let current = true
    void chatDirectory(desk.book.id).then(directory => {
      const rows: Other[] = []
      const activeService = JSON.stringify(JSON.parse(desk.key)[3])
      let foreignCount = 0
      for (const { key, rows: sessions } of directory) {
        const [project, path, mode, service] = JSON.parse(key)
        if (project !== desk.book.id || mode !== desk.mode || !desk.book.files.includes(path)) continue
        const meaningful = sessions.filter(s => s.log.length || s.draft || s.id !== "original")
        if (JSON.stringify(service) !== activeService) {
          foreignCount += meaningful.length
          continue
        }
        if (path === desk.path) continue
        for (const session of meaningful) rows.push({ path, session })
      }
      if (current) {
        setOthers(rows.sort((a, b) => b.session.updated - a.session.updated))
        setOtherServiceCount(foreignCount)
      }
    }).catch(e => setError(errorText(e)))
    return () => { current = false }
  }, [desk, screen])
  const edit = (s: Conversation) => {
    setEditingId(s.id)
    setName(s.name)
    setRole(s.role)
    setScreen("edit")
  }
  const remove = (s: Conversation) => {
    if (desk.isRunning(s.id)) return
    const pending = s.log.flatMap(m => m.reviews).filter(r => ["pending", "conflict"].includes(r.state)).length
    if (s.log.length || pending) {
      const detail = pending ? `含 ${s.log.length} 轮记录和 ${pending} 条待审建议` : `含 ${s.log.length} 轮记录`
      if (!window.confirm(`确定删除对话「${s.name}」（${detail}）吗？此操作无法撤销。`)) return
    }
    desk.deleteChat(s.id)
  }
  const row = (s: Conversation, path: string, local: boolean) => {
    const live = local ? desk : background.find(d => d.path === path)
    const pending = s.log.flatMap(m => m.reviews).filter(r => ["pending", "conflict"].includes(r.state)).length
    const onlyEmpty = local && desk.sessions.length === 1 && !s.log.length && !s.draft
    return <div key={path + s.id} className={"dialogue-row" + (local && s === desk.session ? " current" : "")}>
      <button onClick={() => { if (local) desk.switchChat(s.id); else jump(path, s.id); close() }}>
        <MessageCircle /><span><strong>{s.name}</strong><small>{local ? s.role || s.log.at(-1)?.prompt || "自由协作" : title(path)}</small></span>
        {live?.isRunning(s.id) ? <small>生成中</small> : pending ? <small>{pending} 条待审</small> : s.unread ? <i className="unread" /> : null}
        {!local && <ArrowRight />}
      </button>
      {local && <Icon label={"编辑分工 " + s.name} disabled={desk.isRunning(s.id)} onClick={() => edit(s)}><PencilLine /></Icon>}
      {local && !onlyEmpty && <Icon label={"删除对话 " + s.name} disabled={desk.isRunning(s.id)} onClick={() => remove(s)}><Trash2 /></Icon>}
    </div>
  }
  return <Modal title={screen === "list" ? "协作对话" : screen === "edit" ? "对话分工" : "新建对话"} close={close}>
    {screen === "list" ? <>
      <div className="session-list">
        <p className="kicker">{title(desk.path)}</p>
        {desk.sessions.map(s => row(s, desk.path, true))}
        {!!others.length && <><p className="kicker">项目中的其他文稿</p>{others.map(o => row(o.session, o.path, false))}</>}
        {otherServiceCount > 0 && <p className="hint">其他 AI 服务或模型下另有 {otherServiceCount} 条对话，切换对应服务后可查看。</p>}
      </div>
      <div className="buttons"><button className="primary" onClick={() => { setName(""); setRole(""); setEditingId(""); setScreen("create") }}><Plus />新建对话</button></div>
    </> : <form onSubmit={e => {
      e.preventDefault()
      if (!name.trim()) return
      if (screen === "edit") desk.renameById(editingId, name.trim(), role.trim())
      else desk.newChat(name.trim(), role.trim())
      close()
    }}>
      <p className="hint">每条对话有独立上下文和分工。不同对话可以同时处理这份稿件，原有记录和建议都会保留。</p>
      <div className="chips">{roles.map(([label, content]) => <button key={label} type="button" onClick={() => { setName(label); setRole(content) }}>{label}</button>)}</div>
      <label className="field">对话名称<input autoFocus maxLength={42} value={name} onChange={e => setName(e.target.value)} required placeholder="例如，第三幕对白" /></label>
      <label className="field">分工说明<textarea rows={4} maxLength={3000} value={role} onChange={e => setRole(e.target.value)} placeholder="这条对话每次都会自动带上这段说明。" /></label>
      {screen === "edit" && <p className="hint">修改分工后保留历史，后续请求改用独立的模型上下文。</p>}
      <Buttons close={() => setScreen("list")}><button className="primary" disabled={!name.trim()}><Check />{screen === "create" ? "创建对话" : "保存分工"}</button></Buttons>
    </form>}
    {error && <p className="error" role="alert">{error}</p>}
  </Modal>
}

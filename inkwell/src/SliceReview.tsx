import { useState } from "react"
import { Scissors, ArrowUpRight, CircleAlert, ListFilter, RotateCcw } from "lucide-react"
import { readingWindows, categories, type Category, type ImportOptions, type ImportSlice, type Preview, type SliceEdit, type SourceText } from "../shared/script.ts"
import "./slices.css"

interface Props {
  preview: Preview; sources: SourceText[]; options: ImportOptions
  change: (patch: Partial<ImportOptions>) => void
  stale: boolean; openFile: (path: string) => void
}

function location(s: ImportSlice) {
  return "第 " + s.line + (s.lastLine === s.line ? "" : "–" + s.lastLine) + " 行"
}

export function SliceReview({ preview, sources, options, change, stale, openFile }: Props) {
  const [cut,setCut]=useState<{id:string;position:number}>()
  const [filter, setFilter] = useState<Category | "">("")
  const [selection, select] = useState("")
  const available = categories.filter(kind => preview.slices.some(s => s.category === kind))
  const active = filter && available.includes(filter) ? filter : ""
  const list = preview.slices.filter(s => !active || s.category === active)
  const slice = list.find(s => s.id === selection) || list[0]
  if (!slice) return null
  const source = sources[slice.source]
  const overrides = options.corrections ?? {}
  const edit = overrides[slice.id]
  const current = { ...slice, ...edit }
  const correct = (patch?: SliceEdit) => {
    const corrections = { ...overrides }
    if (patch) corrections[slice.id] = { ...edit, ...patch }
    else delete corrections[slice.id]
    change({ corrections })
  }
  const dividing=cut?.id===slice.id
  const original=source.text.slice(slice.start,slice.end)
  const split=dividing?cut.position:0
  const valid=!!original.slice(0,split).trim()&&!!original.slice(split).trim()&&!/[\uDC00-\uDFFF]/.test(original[split])
  const adjust=(add:boolean)=>{
    const key=add?slice.source+"_"+(slice.start+split):slice.id
    const corrections={...overrides}
    if(!add)delete corrections[key]
    change({boundaries:{...options.boundaries,[key]:add},corrections})
    setCut(undefined);setFilter("")
    select(add?key:"")
  }
  const body = current.category === "剧本正文" || current.category === "小说正文"
  const numbered = body || ["分场表","分集大纲","前情","审稿意见"].includes(current.category)
  return <div className="slice-grid import-preview">
    <div className="slice-left">
      <label className="slice-filter"><ListFilter />
        <select aria-label="按类别筛选片段" value={active} onChange={e => { setFilter(e.target.value as Category | ""); select("") }}>
          <option value="">全部类别 · {preview.slices.length}</option>
          {available.map(kind => <option key={kind} value={kind}>{kind} · {preview.slices.filter(s => s.category === kind).length}</option>)}
        </select>
      </label>
      <nav aria-label="原稿片段" key={active}>
        {list.map(s => <button key={s.id} className={s.id === slice.id ? "selected" : ""}
          aria-current={s.id === slice.id ? "true" : undefined} onClick={() => select(s.id)}>
          <strong>{overrides[s.id]?.title || s.title || s.category}</strong>
          <small>{s.uncertain && !overrides[s.id]?.category && <CircleAlert />}{overrides[s.id]?.category ?? s.category} · {location(s)}</small>
        </button>)}
      </nav>
    </div>
    <section className="slice-text">
      <div className="slice-origin">
        <span title={source.name}>{source.name}</span><small>{location(slice)} · {slice.end - slice.start} 字符</small>
        <button className="text-btn" disabled={stale&&!dividing} onClick={()=>setCut(dividing?undefined:{id:slice.id,position:0})}><Scissors/>{dividing?"取消调整":"调整分界"}</button>
        {edit && <button className="text-btn" onClick={() => correct()}><RotateCcw />恢复识别</button>}
      </div>
      {dividing?<><textarea readOnly aria-label="设置片段分界" value={original}
        onSelect={e=>setCut({id:slice.id,position:e.currentTarget.selectionStart})} />
        <div className="slice-adjust row"><small>点击原文中的分界位置 · 第 {split} 字符</small>
          <button className="text-btn" disabled={!valid||stale} onClick={()=>adjust(true)}>在此拆分</button>
          {slice.start>0&&!readingWindows([source]).some(p=>p.offset===slice.start)&&
            <button className="text-btn" disabled={stale} onClick={()=>adjust(false)}>并入上一个片段</button>}
        </div></>:<pre aria-label="片段原文" key={slice.id}>{original}</pre>}
      {slice.uncertain && !edit?.category && <div className="slice-care"><CircleAlert />归属未确定。建议分类为「{slice.suggested}」，核对前单独存放。</div>}
      <div className="slice-fields">
        <label className="field">分类<select aria-label="片段分类" value={current.category}
          onChange={e => correct({ category: e.target.value as Category, continuation: false })}>
          {categories.map(kind => <option key={kind}>{kind}</option>)}
        </select></label>
        <label className="field">{current.category === "人物小传" ? "原文中的人物姓名" : "片段标题"}
          <input aria-label="片段标题" maxLength={120} value={current.title} onChange={e => correct({ title: e.target.value })} /></label>
        {numbered && <label className="field slice-number">{current.category === "小说正文" ? "章号" : "集号"}
          <input type="number" aria-label="片段编号" min="1" max="999" placeholder="自动" value={current.episode || ""}
            onChange={e => correct({ episode: Number(e.target.value) || 0 })}/></label>}
      </div>
      <div className="slice-dest">
        {body && <label className="check"><input type="checkbox" disabled={!preview.slices.some(f =>
          f.source === slice.source && f.start < slice.start && (overrides[f.id]?.category ?? f.category) === current.category)}
          checked={current.continuation} onChange={e => correct({ continuation: e.target.checked })} />
          接上{current.category === "小说正文" ? "一章" : "一场"}</label>}
        <button className="text-btn push" disabled={stale} title={slice.destination} onClick={() => openFile(slice.destination)}>
          <span>{stale ? "更新预览后查看去向" : slice.destination}</span><ArrowUpRight /></button>
      </div>
    </section>
  </div>
}

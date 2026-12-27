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
  const [cut, setCut] = useState<{ id: string; position: number }>()
  const [filter, setFilter] = useState<Category | "__uncertain__" | "">("")
  const [selection, select] = useState("")
  const overrides = options.corrections ?? {}
  const isUncertain = (s: ImportSlice) => s.uncertain && !overrides[s.id]?.category
  const uncertainCount = preview.slices.filter(isUncertain).length
  const available = categories.filter(kind => preview.slices.some(s => s.category === kind))
  const active = filter === "__uncertain__"
    ? (uncertainCount > 0 ? "__uncertain__" : "")
    : filter && available.includes(filter) ? filter : ""
  const list = preview.slices.filter(s =>
    active === "__uncertain__" ? isUncertain(s) : !active || s.category === active
  )
  const slice = list.find(s => s.id === selection) || list[0]
  if (!slice) return null
  const source = sources[slice.source]
  const edit = overrides[slice.id]
  const current = { ...slice, ...edit }
  const correct = (patch?: SliceEdit) => {
    const corrections = { ...overrides }
    if (patch) corrections[slice.id] = { ...edit, ...patch }
    else delete corrections[slice.id]
    change({ corrections })
  }
  const dividing = cut?.id === slice.id
  const original = source.text.slice(slice.start, slice.end)
  const split = dividing ? cut.position : 0
  const valid = !!original.slice(0, split).trim() && !!original.slice(split).trim() && !/[\uDC00-\uDFFF]/.test(original[split])
  const splitLine = slice.line + (original.slice(0, split).match(/\n/g) ?? []).length
  const beforeTail = original.slice(0, split).replace(/\s+$/g, "").slice(-16).replace(/\n/g, "↵")
  const afterHead = original.slice(split).replace(/^\s+/g, "").slice(0, 16).replace(/\n/g, "↵")
  const adjust = (add: boolean) => {
    const key = add ? slice.source + "_" + (slice.start + split) : slice.id
    const corrections = { ...overrides }
    if (!add) delete corrections[key]
    const sliceIndex = preview.slices.findIndex(s => s.id === slice.id)
    const previousId = !add && sliceIndex > 0 ? preview.slices[sliceIndex - 1].id : ""
    change({ boundaries: { ...options.boundaries, [key]: add }, corrections })
    setCut(undefined)
    setFilter("")
    select(add ? key : previousId)
  }
  const body = current.category === "剧本正文" || current.category === "小说正文"
  const numbered = body || ["分场表", "分集大纲", "前情", "审稿意见"].includes(current.category)
  return <div className="slice-grid import-preview">
    <div className="slice-left">
      <label className="slice-filter"><ListFilter />
        <select aria-label="按类别筛选片段" value={active} onChange={e => { setFilter(e.target.value as Category | "__uncertain__" | ""); select("") }}>
          <option value="">全部类别 · {preview.slices.length}</option>
          {uncertainCount > 0 && <option value="__uncertain__">仅看未确定 · {uncertainCount}</option>}
          {available.map(kind => <option key={kind} value={kind}>{kind} · {preview.slices.filter(s => s.category === kind).length}</option>)}
        </select>
      </label>
      <nav aria-label="原稿片段" key={active}>
        {list.map(s => <button key={s.id} className={s.id === slice.id ? "selected" : ""}
          aria-current={s.id === slice.id ? "true" : undefined} onClick={() => select(s.id)}>
          <strong>{overrides[s.id]?.title || s.title || s.category}</strong>
          <small>{isUncertain(s) && <CircleAlert />}{overrides[s.id]?.category ?? s.category} · {location(s)}</small>
        </button>)}
      </nav>
    </div>
    <section className="slice-text">
      <div className="slice-origin">
        <span title={source.name}>{source.name}</span><small>{location(slice)} · {slice.end - slice.start} 字符</small>
        <button className="text-btn" disabled={stale && !dividing} onClick={() => setCut(dividing ? undefined : { id: slice.id, position: 0 })}><Scissors />{dividing ? "取消调整" : "调整分界"}</button>
        {edit && <button className="text-btn" onClick={() => correct()}><RotateCcw />恢复识别</button>}
      </div>
      {dividing ? <><textarea readOnly aria-label="设置片段分界" value={original}
        onSelect={e => setCut({ id: slice.id, position: e.currentTarget.selectionStart })} />
        <div className="slice-adjust row">
          <small>
            第 {splitLine} 行 · {beforeTail || "（开头）"} <Scissors aria-hidden style={{ width: 12, height: 12, verticalAlign: "-2px" }} /> {afterHead || "（结尾）"}
            {!valid && split === 0 ? "（点击原文设置分界位置）" : !valid ? "（不能切在空白边缘或无效字符处）" : ""}
          </small>
          <button className="text-btn" disabled={!valid || stale} onClick={() => adjust(true)}>在此拆分</button>
          {slice.start > 0 && !readingWindows([source]).some(p => p.offset === slice.start) &&
            <button className="text-btn" disabled={stale} onClick={() => adjust(false)}>并入上一个片段</button>}
        </div></> : <pre aria-label="片段原文" key={slice.id}>{original}</pre>}
      {isUncertain(slice) && <div className="slice-care">
        <CircleAlert />
        <span>归属未确定。建议分类为「{slice.suggested}」，核对前单独存放。</span>
        {slice.suggested && categories.includes(slice.suggested) &&
          <button type="button" className="text-btn push" onClick={() => correct({ category: slice.suggested })}>采纳建议分类</button>}
      </div>}
      <div className="slice-fields">
        <label className="field">分类<select aria-label="片段分类" value={current.category}
          onChange={e => correct({ category: e.target.value as Category, continuation: false })}>
          {categories.map(kind => <option key={kind}>{kind}</option>)}
        </select></label>
        <label className="field">{current.category === "人物小传" ? "原文中的人物姓名" : "片段标题"}
          <input aria-label="片段标题" maxLength={120} value={current.title} onChange={e => correct({ title: e.target.value })} /></label>
        {numbered && <label className="field slice-number">{current.category === "小说正文" ? "章号" : "集号"}
          <input type="number" aria-label="片段编号" min="1" max="999" placeholder="自动" value={current.episode || ""}
            onChange={e => correct({ episode: Number(e.target.value) || 0 })} /></label>}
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

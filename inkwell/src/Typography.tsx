import { useState } from "react"
import type { Mode } from "../shared/types.ts"
import { Modal } from "./ui.tsx"

export const fonts = {
  song: { name: "宋体", face: "var(--song)" },
  sans: { name: "苹方 / 黑体", face: "var(--ui)" },
  kai: { name: "楷体", face: '"Kaiti SC", STKaiti, KaiTi, var(--song)' },
  fang: { name: "仿宋", face: 'STFangsong, FangSong, var(--song)' },
  hiragino: { name: "冬青黑体", face: '"Hiragino Sans GB", var(--ui)' },
  georgia: { name: "Georgia", face: "Georgia, var(--song)" },
  times: { name: "Times New Roman", face: '"Times New Roman", var(--song)' },
  pen: { name: "手写体", face: '"HanziPen SC", "Kaiti SC", var(--song)' },
  mono: { name: "等宽", face: 'Menlo, Consolas, "PingFang SC", monospace' }
}

export const initialType = {
  font: "song" as keyof typeof fonts, size: 19, height: 1.95, tracking: 0.02, width: 38,
  weight: 400, gap: 0.92, align: "left" as "left" | "justify", indent: false
}

export function Typography({ value, change, close, mode }: { value: typeof initialType; change: (style: typeof initialType) => void; close: () => void; mode?: Mode }) {
  const [saved] = useState(value)
  const script = mode === "script"
  const cancel = () => { change(saved); close() }
  const indent = !script && value.indent ? "2em" : ""
  return <Modal title="正文排版" close={close}>
    <div className="type-sample" style={{ fontFamily: fonts[value.font]?.face, fontSize: value.size, fontWeight: value.weight,
      lineHeight: value.height, letterSpacing: value.tracking + "em", textAlign: value.align }}>
      <p style={{ margin: 0, marginBottom: value.gap + "em", textIndent: indent }}>天色渐亮，纸上的墨迹已经干了。</p>
      <p style={{ margin: 0, textIndent: indent }}>风穿过窗缝，翻动了昨晚停下的那一页。Inkwell · 0123456789</p>
    </div>
    <div className="dual">
      <label className="field">正文字体<select value={value.font} onChange={e => change({ ...value, font: e.target.value as keyof typeof fonts })}>
        {Object.entries(fonts).map(([key, font]) => <option value={key} key={key}>{font.name}</option>)}</select></label>
      <label className="field">字重<select value={value.weight} onChange={e => change({ ...value, weight: +e.target.value })}>
        <option value="300">细体</option><option value="400">常规</option><option value="500">中等</option>
        <option value="600">半粗体</option><option value="700">粗体</option></select></label>
    </div>
    {([["size", "字号", 13, 34, 1, "px"], ["height", "行距", 1.3, 2.8, 0.05, "倍"], ["gap", "段落间距", 0.4, 2.5, 0.02, "倍"],
      ["tracking", "字间距", 0, 0.2, 0.01, "em"], ["width", "行宽上限", 20, 58, 1, "字"]] as const).map(([key, label, min, max, step, unit]) =>
        <label key={key} className="slider"><span>{label}</span>
          <input type="range" aria-label={label} min={min} max={max} step={step} value={value[key]}
            onChange={e => change({ ...value, [key]: +e.target.value })} />
          <span>{value[key]} {unit}</span></label>)}
    <div className="row type-options">
      <label className="check" title={script ? "剧本模式不使用首行缩进" : undefined}>
        <input type="checkbox" disabled={script} checked={value.indent} onChange={e => change({ ...value, indent: e.target.checked })} />
        <span>小说首行缩进{script && <small>（剧本模式不适用）</small>}</span>
      </label>
      <label className="check"><input type="checkbox" checked={value.align === "justify"} onChange={e => change({ ...value, align: e.target.checked ? "justify" : "left" })} />两端对齐</label>
    </div>
    <p className="hint">使用本机字体，缺少时自动回退。只改变阅读排版，不改动 Markdown 源文件。</p>
    <div className="buttons">
      <button type="button" className="quiet" onClick={() => change(initialType)}>恢复默认</button>
      <button type="button" className="quiet push" onClick={cancel}>取消</button>
      <button type="button" className="primary" onClick={close}>完成</button>
    </div>
  </Modal>
}

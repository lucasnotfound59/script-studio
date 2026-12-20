import { useState } from "react"
import { memoryKinds, type MemoryItem } from "../shared/memory.ts"
import { knowledge } from "./knowledge.ts"
import { Buttons, Modal } from "./ui.tsx"
import { errorText } from "./api.ts"

export const newMemory=(text="",kind="作者决定",title=""):MemoryItem=>({
  id:"",kind,title,text,path:"",version:0,from:0,to:0,status:"确认",origin:"作者",pinned:false,character:"",
  chapter:0,scene:0,location:"",time:0,knownBy:[],reveal:0
})

export function MemoryEditor({project,item,close,done}:{project:string;item:MemoryItem;close:()=>void;done:(saved:MemoryItem)=>void}){
  const [value,setValue]=useState(item)
  const [names,setNames]=useState(item.knownBy.join("、"))
  const [busy,setBusy]=useState(false)
  const [warning,setWarning]=useState("")
  const update=(patch:Partial<MemoryItem>)=>setValue({...value,...patch})
  const save=async(status:string)=>{
    setBusy(true);setWarning("")
    try{
      const result=await knowledge<MemoryItem>(project,"put",{item:{...value,status,
        knownBy:names.split(/[、，,；;\s]+/).filter(Boolean),title:value.title.trim()||value.text.trim().slice(0,24)}})
      done(result)
    }catch(e){setWarning(errorText(e))}
    finally{setBusy(false)}
  }
  const numeric=(name:"chapter"|"scene"|"reveal",label:string)=>
    <label className="field">{label}<input type="number" min="0" step="1" value={value[name]||""} placeholder="未指定"
      onChange={e=>update({[name]:Number(e.target.value)})}/></label>
  return <Modal title={value.id?"编辑记忆":"新建记忆"} close={close} wide>
    <form onSubmit={e=>{e.preventDefault();void save("确认")}}>
      <div className="memory-fields">
        <label className="field">类别<select value={value.kind} onChange={e=>update({kind:e.target.value})}>
          {memoryKinds.filter(k=>k!=="待核对").map(k=><option key={k}>{k}</option>)}
          {value.kind==="待核对"&&<option>待核对</option>}
        </select></label>
        <label className="field memory-long">标题<input value={value.title} maxLength={160} placeholder="可选" onChange={e=>update({title:e.target.value})}/></label>
      </div>
      <label className="field">记忆内容<textarea required className="memory-input" value={value.text} maxLength={6000} rows={5} autoFocus onChange={e=>update({text:e.target.value})}/></label>
      <div className="memory-fields">
        <label className="field">关联人物<input maxLength={120} value={value.character} onChange={e=>update({character:e.target.value})}/></label>
        <label className="field">地点<input maxLength={160} value={value.location} onChange={e=>update({location:e.target.value})}/></label>
        <label className="field">知情人<input value={names} maxLength={500} placeholder="用顿号分隔" onChange={e=>setNames(e.target.value)}/></label>
        {numeric("chapter","从第几章或集生效")}{numeric("scene","场次")}{numeric("reveal","第几章或集公开")}
      </div>
      <label className="check"><input type="checkbox" checked={value.pinned} onChange={e=>update({pinned:e.target.checked})}/>固定记忆，在阅读范围内优先引用</label>
      <p className="hint">{value.path?"来源 "+value.path+" · 第 "+value.version+" 版。":""}仅修改作品记忆。候选不会自动作为事实，正式确认后才参与检索。秘密未指定公开章节时，只在全局规划或对应知情人视角使用。</p>
      {value.path&&<button type="button" className="text-btn" onClick={()=>update({path:"",version:0,id:"",sourceHash:undefined,origin:"作者",from:0,to:0})}>另存为独立的作者记忆</button>}
      {warning&&<p role="alert" className="error">{warning}</p>}
      <Buttons close={close}>
        <button type="button" className="quiet" disabled={busy||!value.text.trim()} onClick={()=>void save("候选")}>留待核对</button>
        <button className="primary" disabled={busy||!value.text.trim()||value.kind==="待核对"}>确认记忆</button>
      </Buttons>
    </form>
  </Modal>
}

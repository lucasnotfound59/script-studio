import type { ChangeGroup } from "../../shared/workbench.ts"
import type { ChunkRow } from "./db.ts"
import type { Piece } from "./chunks.ts"

type Span={from:number;to:number}
export type RangeWindow={prefix:number[];suffix:number[]}
export type WindowPlan={
  scenes:Map<string,Span[]>; pieces:Map<string,Piece>
  windows:Map<string,RangeWindow>; reused:number; from:number; to:number
}

// Transactions refer to the draft produced by their predecessor. Track untouched
// prefix/suffix lengths, not absolute positions from different revisions.
export function changedBounds(before:string,after:string,groups:ChangeGroup[]){
  let size=before.length,from=size,suffix=size
  for(const g of groups)for(const edit of g.edits){
    from=Math.min(from,edit.from)
    suffix=Math.min(suffix,size-edit.to)
    size+=edit.insert.length-(edit.to-edit.from)
  }
  if(!groups.length||size!==after.length||from+suffix>Math.min(before.length,after.length)||
    before.slice(0,from)!==after.slice(0,from)||before.slice(before.length-suffix)!==after.slice(after.length-suffix)) {
    from=0;suffix=0
  }
  // A paste, snapshot restore or external change might be one large replace.
  const limit=Math.min(before.length,after.length)
  while(from<limit-suffix && before[from]===after[from])from++
  while(suffix<limit-from && before[before.length-suffix-1]===after[after.length-suffix-1])suffix++
  return {from,oldEnd:before.length-suffix,to:after.length-suffix}
}

export function reusePlan(before:string,after:string,groups:ChangeGroup[],rows:ChunkRow[]):WindowPlan {
  const {from,oldEnd,to}=changedBounds(before,after,groups)
  const delta=after.length-before.length
  const plan:WindowPlan={scenes:new Map(),pieces:new Map(),windows:new Map(),reused:0,from,to}
  const leaves=new Map<string,ChunkRow[]>()
  for(const row of rows){
    if(row.level===2){
      const list=leaves.get(row.parent_id)??[]
      list.push(row);leaves.set(row.parent_id,list)
    }
    const shift=row.end_offset<=from?0:row.start_offset>=oldEnd?delta:undefined
    if(shift===undefined||!row.level)continue
    const start=row.start_offset+shift,end=row.end_offset+shift
    const meta=JSON.parse(row.meta)
    plan.pieces.set([row.level,start,end].join(":"),{
      from:start,to:end,level:row.level,parent:-1,scene:row.scene,title:row.title,category:row.category,location:row.location,
      text:row.body,digest:row.hash,keywords:meta.keywords,people:meta.people,events:meta.events,source:meta.source
    })
  }
  for(const row of rows){
    if(row.level!==1)continue
    const children=leaves.get(row.id)
    if(!children?.length)continue
    const start=row.start_offset,end=row.end_offset
    const offset=end<=from?0:start>=oldEnd?delta:undefined
    // Only an exact section range is eligible. New heading or scene markers
    // naturally fall back to the full local calculation.
    if(offset!==undefined) {
      plan.scenes.set((start+offset)+":"+(end+offset),children.map(c=>({from:c.start_offset+offset,to:c.end_offset+offset})))
    }else if(start<=from&&oldEnd<=end && children[0].start_offset===start && children.at(-1)!.end_offset===end) {
      const prefix=children.filter(c=>c.end_offset<from-720).map(c=>c.end_offset)
      const suffix=children.filter(c=>c.start_offset>=oldEnd).map(c=>c.end_offset+delta)
      if(prefix.length||suffix.length>1)plan.windows.set(start+":"+(end+delta),{prefix,suffix})
    }
  }
  return plan
}

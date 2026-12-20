import { characterPath } from "../../shared/workbench.ts"
import { title } from "../../shared/types.ts"
import type { MemoryItem } from "../../shared/memory.ts"

// Only compare a single unambiguous age for a named person. Multiple ages
// or multiple people in the same passage require the author's judgment.
function ages(text:string){
  const items=new Set<string>()
  for(const m of text.matchAll(/(?:年龄[：:为是 ]*)?(\d{1,3})\s*岁|年龄[：:为是 ]*(\d{1,3})/g))items.add(m[1]||m[2])
  return items
}
export class CurrentAges {
  private values=new Map<string,string>()
  add(path:string,text:string){
    const hits=ages(text)
    if(hits.size!==1)return
    const age=[...hits][0]
    if(characterPath(path)) {
      this.values.set(title(path),age)
      const names=/(?:别名|小名|又名|化名)[：:为是 ]\s*([^。；\n]{1,65})/.exec(text)?.[1]
      for(const alias of names?.split(/[、，,\s]/)??[])if(alias)this.values.set(alias,age)
    }
  }
  conflicts(text:string,character=""){
    if(!this.values.size||!/岁|年龄/.test(text))return false
    for(const line of text.split(/\n|。/)){
      const candidates=ages(line)
      if(candidates.size!==1)continue
      const named=[...this.values.keys()].filter(n=>line.includes(n))
      const active=named.length===1?named[0]:!named.length?character:""
      const known=this.values.get(active)
      if(known&&!candidates.has(known))return true
    }
    return false
  }
}
export function currentGuard(path:string,text:string,required:{path:string;text?:string}[]) {
  const known=new CurrentAges()
  for(const d of required)if(d.text)known.add(d.path,d.text)
  known.add(path,text)
  const latest=ages(text)
  return (other:string,item?:MemoryItem)=>{
    if(known.conflicts(other,item?.character))return true
    if(latest.size!==1)return false
    if(item && item.character && characterPath(path)&&!item.character.split("、").includes(title(path)))return false
    return [...ages(other)].some(v=>!latest.has(v))
  }
}

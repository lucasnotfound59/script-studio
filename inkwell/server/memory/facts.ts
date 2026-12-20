import { type MemoryItem, type MemoryKind } from "../../shared/memory.ts"
import { hash } from "../files.ts"
import { itemDefaults, type DocRow } from "./db.ts"
import type { Piece } from "./chunks.ts"
import { characterPath } from "../../shared/workbench.ts"

const nameList=(s:string) => s.split(/[、，,;/；\s]/).map(i=>i.trim()).filter(Boolean)

export function factsFor(doc:DocRow,piece:Piece,_chunk:string) {
  const output:MemoryItem[]=[]
  const add=(kind:MemoryKind,title:string,text:string,from:number,status="明确",extra:Partial<MemoryItem>={})=>{
    const id="src-"+hash([doc.id,kind,text].join("\0")).slice(0,40)
    output.push({...itemDefaults,id,kind,title:title.slice(0,145),text:text.slice(0,1200),path:doc.path,version:doc.version,
      origin:doc.origin,from,to:from+text.length,status,chapter:doc.chapter,scene:piece.scene,location:piece.location,
      time:doc.updated,character:piece.people.join("、").slice(0,118),...extra})
  }
  if(piece.level===0) {
    if (doc.category!=="待核对" && !doc.path.startsWith("参考资料/"))
      add("章节摘要",doc.title,piece.text,0,"明确",{to:doc.body.length,reason:"本机摘取开头和结尾"})
    return output
  }
  if (piece.level!==2 || doc.path.startsWith("参考资料/")) return output
  let offset=piece.from
  for (const raw of piece.text.split("\n")) {
    const line=raw.trim()
    const start=offset+Math.max(0,raw.indexOf(line))
    offset+=raw.length+1
    if (!line || /^#|^【校验|^\|[- |]+\|$|^（.*）$/.test(line)) continue
    const text=line.slice(0,650)
    const actor=characterPath(doc.path)?doc.title:piece.people[0]||doc.title
    const explicit=characterPath(doc.path) || doc.category==="人物档案"
    const secret=/秘密|知情|隐瞒|尚不知|不知情|不知真相/.test(text) || doc.category==="秘密"
    const plot=/伏笔|埋下|回收|揭晓/.test(text) || doc.category==="伏笔"
    const character=explicit ? actor : piece.people.join("、").slice(0,115)
    const chapter=Number(/第\s*(\d+)\s*[集章]/.exec(line)?.[1])||doc.chapter
    if(explicit && !secret) {
      const state=/状态|心情|变化|第.{1,6}[章集]/.test(text)
      const alias=/(?:别名|化名|又名|小名|曾用名)[：:为是 ]\s*([^。；\n]{1,65})/.exec(text)?.[1]
      add(state?"人物状态":"人物档案",actor,text,start,"明确",{chapter,character,details:alias||""})
    }
    if (/父亲|母亲|家人|舅舅|弟弟|姐姐|兄妹|师徒|搭档|同事|恋人|挚友|关系[：:]|朋友/.test(text))
      add("人物关系",actor,text,start,explicit?"明确":"推断",{chapter,character})
    if(secret) {
      const names=/(?:知情人|已知者|知情范围)[：:]\s*([^。；|\n]+)/.exec(text)?.[1]
      const reveal=Number(/第\s*(\d+)\s*[章集](?:时|才)?(?:公开|揭晓)/.exec(text)?.[1])||0
      add("秘密",doc.title,text,start,"明确",{chapter,character,knownBy:names?nameList(names).slice(0,48):[],reveal})
    }
    if(plot) add("伏笔",doc.title,text,start,doc.category==="伏笔"?"明确":"推断",{chapter,character})
    if(/(?:[12]\d{3}年|[一二三四五六七八九十\d]+[年月日天周岁]后|清晨|次日|当天|翌日|当晚|多年后|第二天|时间[：:]|生日|出生|毕业)/.test(text) || doc.category==="时间线")
      add("时间线",actor,text,start,"明确",{chapter,character})
    if(doc.category==="世界观")add("世界观",doc.title,text,start)
    if(doc.category==="文风记忆")add("文风记忆",doc.title,text,start)
    if(doc.category==="待核对" && !doc.path.endsWith("导入清单.md"))add("待核对",doc.title,text,start,"待核对")
    if(/因此|由于|导致|为了|结果|得知|确认|发现|遇见|离开|失踪|死亡|抵达|重逢|转折|解开|交给|揭开|决定/.test(text) || doc.category==="大纲")
      add("剧情事件",piece.title||doc.title,text,start,doc.category==="大纲"?"明确":"推断",{chapter,character})
    if(output.length>=24)break
  }
  return output
}

export function keyChange(before:string,after:string,whole:string,name:string) {
  if(!before.trim() && !after.trim())return []
  const combined=[before,after].join(" ")
  const age=/岁|年龄|出生|毕业|年纪/.test(combined) || (/\d/.test(combined)&&/岁|年龄|出生/.test(whole))
  const role=/知道|不知|秘密|得知|知情|真相|身世/.test(combined)
  const related=/关系|丈夫|舅舅|父亲|母亲|兄妹|同事|身份|职业/.test(combined)
  if(!age && !role && !related && combined.length<4)return []
  return [...new Set([name,...(age?["岁","年龄","年纪","出生","生日","毕业","工作","工龄","入职","年后"]:[]),
    ...(role?["秘密","真相","得知","知情","公开"]:[]),...(related?["身份","关系","职业"]:[]),before.trim().slice(0,18)])].filter(Boolean)
}

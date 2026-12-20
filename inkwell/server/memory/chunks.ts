import { hash } from "../files.ts"
import type { WindowPlan, RangeWindow } from "./incremental.ts"
import { episodeTag } from "../../shared/script.ts"
import { characterPath, isChapter } from "../../shared/workbench.ts"
import { title } from "../../shared/types.ts"
import type { SourceMap } from "../../shared/memory.ts"

export const chapter = (path: string) => {
  const file = title(path).normalize("NFKC")
  const hit = /第\s*([一二三四五六七八九十百零〇两\d]{1,7})\s*[集回章]/.exec(file)
  if (hit) {
    const digits = hit[1]
    return /^\d+$/.test(digits) ? Number(digits) : episodeTag("第"+digits+"集")
  }
  return Number(/^(?:EP(?:ISODE)?|CH(?:APTER)?)?\s*0*(\d+)(?:\D|$)/i.exec(file)?.[1]) || 0
}

export function categoryOf(path: string, studio=false) {
  if (path.startsWith("参考资料/")) return "参考资料"
  if (characterPath(path)) return "人物档案"
  if (/秘密|知情/.test(path)) return "秘密"
  if (/伏笔/.test(path)) return "伏笔"
  if (/待核对|导入清单|附记/.test(path)) return "待核对"
  if (/文风|写作规范|视角规则|禁用/.test(path)) return "文风记忆"
  if (/时间线|年表/.test(path)) return "时间线"
  if (/人物|角色/.test(path) && !path.startsWith("正文/")) return "人物档案"
  if (/大纲|分场|规划|结局/.test(path) && !path.startsWith("正文/")) return "大纲"
  if (/世界|地理|设定|道具|组织/.test(path) && !path.startsWith("正文/")) return "世界观"
  if (/^前情\//.test(path)) return "章节摘要"
  if (isChapter(path)) return studio ? "剧本正文" : "小说正文"
  return "创作资料"
}

export const sourceCategory = (section:string, fallback:string) => ({
  人物小传:"人物档案",世界设定:"世界观",分集大纲:"大纲",故事大纲:"大纲",文风规范:"文风记忆",
  秘密:"秘密",伏笔:"伏笔",参考资料:"参考资料",时间线:"时间线",待核对:"待核对"
} as Record<string,string>)[section] ?? fallback

// An inexpensive estimate for UI budgeting. The GGUF helper uses the actual
// model tokenizer for inference and returns its exact input token count.
export function tokens(text:string) {
  let count=0
  for(let i=0;i<text.length;i++) {
    const n=text.charCodeAt(i)
    count += n<128 ? (n===10 ? 0.4 : 0.3) : 1
  }
  return Math.ceil(count)
}
export function withinBudget(text:string,limit:number) {
  let used=0,i=0
  for(const c of text) {
    used += c.charCodeAt(0)<128 ? (c==="\n"?0.4:0.3) : c.length
    if(used>limit) break
    i+=c.length
  }
  return text.slice(0,i)
}
export function terms(text:string, singles=false) {
  const result=new Set<string>()
  const value=text.normalize("NFKC").toLowerCase()
  for(const match of value.matchAll(/[\p{Script=Han}]+|[\p{L}\p{N}]+/gu)) {
    const word=match[0]
    if (/^\p{Script=Han}/u.test(word)) {
      const chars=Array.from(word)
      if (singles || chars.length===1) for(const c of chars) result.add(c)
      for(let i=0;i<chars.length-1;i++) result.add(chars[i]+chars[i+1])
    } else result.add(word.slice(0,80))
  }
  return [...result]
}
export function queryTerms(text:string) {
  const stop = /^(?:如何|这段|帮我|什么|的是|请问|哪些|当前|一下|角色|人物|剧情|原文|以及|可以|怎么|请你|之前|相关|一个|我们|他们|时候|请|的|了|吗|和|是|在|我|你|他|她|与|到|人|有|中|于|这|哪|上|用)$/
  const words=terms(text).filter(w=>!stop.test(w))
  return (words.length ? words : terms(text)).slice(0,48)
}

export type Piece = { parent: number; level: number; from:number; to:number; scene:number; title:string; text:string;
  category:string; digest:string; people:string[]; location:string; keywords:string[]; events:string[]; source?:string }

function excerpt(value:string, limit:number) {
  const plain=value.replace(/\s+/gu," ").trim()
  if(plain.length<=limit) return plain
  return plain.slice(0,limit-55)+" … "+plain.slice(-50)
}
function who(body:string, cards:string[]) {
  const names = new Set<string>()
  for(const n of cards) if(n && body.includes(n)) names.add(n)
  for (const line of body.matchAll(/(?:^|\n)(?:人物|出场人物|角色)[：:]([^\n]{1,120})/g)) {
    for(const n of line[1].split(/[、，,\s]/)) if(n && n.length<=20) names.add(n)
  }
  return [...names].slice(0,30)
}
function locationOf(value:string) {
  return /^(?:#+\s*)?\d+-\d+\s+\S+\s+\S+\s+([^\n]{1,30})/m.exec(value)?.[1]?.trim() ||
    /(?:地点|场景|位置)[：:]\s*([^\n，。；]{1,40})/.exec(value)?.[1]?.trim() ||
    /(?:来到|走进|在|抵达|回到)([\p{Script=Han}]{1,7}(?:车站|站台|公园|码头|街口|书房|房间|港口|老宅|学校|门口|医院|旅馆|工厂|渡口|河边))/u.exec(value)?.[1] || ""
}

// Paragraph/sentence boundaries are anchored in the text, so later edits do
// not force rechunking the entire chapter. Ranges are UTF-16 offsets like CM6.
function ranges(text:string, start:number, end:number, prior?:RangeWindow) {
  const units: Array<{from:number;to:number}> = []
  let at=start, weight=0, best=0
  if(prior)for(const to of prior.prefix){units.push({from:at,to});at=to}
  const firstSuffix=prior?.suffix[0]??end
  for(let i=at; i<end; i++) {
    const n=text.charCodeAt(i)
    weight += n<128 ? 0.3 : 1
    const sentence="。？！；…\n.!?".includes(text[i])
    if (sentence && weight>=300) best=i+1
    const anchor=sentence && weight>=320 && ((text.charCodeAt(i-2)*17 + text.charCodeAt(i-4))%5===0)
    if ((weight>=490 && sentence) || weight>=680 || anchor) {
      let cut=best || i+1
      if (/[\uD800-\uDBFF]/.test(text[cut-1])) cut--
      if (cut<=at) continue
      units.push({from:at,to:cut})
      at=cut; weight=tokens(text.slice(cut,i+1));best=0
      if(prior&&cut>=firstSuffix&&cut<end) {
        const aligned=prior.suffix.indexOf(cut)
        if(aligned>=0){
          for(const to of prior.suffix.slice(aligned+1)){units.push({from:at,to});at=to}
          break
        }
      }
    }
  }
  if(at<end) {
    if(units.length && tokens(text.slice(at,end))<80) units[units.length-1].to=end
    else units.push({from:at,to:end})
  }
  return units.map((u,i)=>{
    if (!i) return u
    let from=u.from, weight=0
    const tail=Math.round(tokens(text.slice(units[i-1].from,u.from))*0.12)
    while(from>units[i-1].from && weight<tail) weight+=text.charCodeAt(--from)<128?0.3:1
    if (/[\uDC00-\uDFFF]/.test(text[from])) from--
    return {from,to:u.to}
  })
}

export type ImportMark = Pick<SourceMap,"category"|"title"|"id"> & {from:number;to:number}
export function sliceText(path:string, text:string, studio:boolean, cards:string[]=[], imported:ImportMark[]=[], plan?:WindowPlan) {
  const category=categoryOf(path,studio)
  const nodes:Piece[]=[]
  if(!text.trim()) return nodes
  const heading=title(path)
  function add(level:number,parent:number,from:number,to:number,name:string,scene:number,place:string,mark?:ImportMark) {
    const raw=text.slice(from,to)
    const cached=plan?.pieces.get([level,from,to].join(":"))
    const kind=mark && category!=="参考资料" ? sourceCategory(mark.category,category):category
    if(cached&&cached.title===name&&cached.category===kind&&cached.source===mark?.id&&
       (level!==2 || cached.text===raw)&&(place||locationOf(cached.text))===cached.location){
      nodes.push({...cached,parent,scene})
      plan!.reused++
      return nodes.length-1
    }
    const body=level===2?raw:excerpt(raw,level===0?370:260)
    const people=who(body,cards)
    if (characterPath(path) && !people.includes(heading)) people.unshift(heading)
    nodes.push({ level,parent,from,to,title:name,scene,text:body,digest:hash(body),
      category:kind,
      people,location:place||locationOf(body),keywords:[...new Set([...people,...terms(name),...terms(body)])].slice(0,32),
      events:body.split(/[。！？\n]/).filter(v=>/得知|确认|发现|遇见|离开|失踪|死亡|抵达|出生|重逢|解开|交给|揭开|决定/.test(v)).slice(0,3).map(v=>v.slice(0,120)),
      source:mark?.id })
    return nodes.length-1
  }
  const doc=add(0,-1,0,text.length,heading,0,"")
  const boundaries = new Set<number>([0,text.length])
  for (const match of text.matchAll(/^(?:(?:#{1,5}\s+)?(?:\d+-\d+\s+\S+|第[\p{Script=Han}\d]{1,7}[场节幕]|(?:INT|EXT)\.\s+)|#{2,5}\s+|\*{3,}\s*$|—{3,}\s*$)/gimu)) boundaries.add(match.index!)
  for(const m of imported) {
    if (m.from>=0 && m.to<=text.length && m.to>m.from) { boundaries.add(m.from); boundaries.add(m.to) }
  }
  const points=[...boundaries].sort((a,b)=>a-b)
  let sequence=0
  for(let i=1;i<points.length;i++){
    const start=points[i-1],end=points[i]
    const raw=text.slice(start,end)
    if (!raw.trim()) continue
    const mark=imported.find(m=>m.from<=start&&m.to>=end)
    const head=raw.trimStart().slice(0,90).split("\n")[0]
    const name=mark?.title || (/^(?:#|\d+-\d+|第)/.test(head)?head.replace(/^#+\s*/,""):heading)
    sequence++
    const scene=Number(/^\d+-(\d+)\s/.exec(head)?.[1]) || sequence
    const place=locationOf(raw.slice(0,220))
    const parent=add(1,doc,start,end,name,scene,place,mark)
    const key=start+":"+end
    const slices=plan?.scenes.get(key)??ranges(text,start,end,plan?.windows.get(key))
    for(const r of slices) if(text.slice(r.from,r.to).trim()) add(2,parent,r.from,r.to,name,scene,place,mark)
  }
  return nodes
}

export function changeSpan(before:string, after:string) {
  let from=0, left=before.length, right=after.length
  while(from<left && from<right && before[from]===after[from]) from++
  while(left>from && right>from && before[left-1]===after[right-1]) {left--; right--}
  if (from>0 && /[\uDC00-\uDFFF]/.test(before[from]||after[from]||"")) from--
  return {from,to:right,before:before.slice(from,left),after:after.slice(from,right)}
}

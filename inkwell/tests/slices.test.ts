import test from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { Book } from "../server/files.ts"
import { allowWrite } from "../server/rules.ts"
import { planScript, installScript, type ScriptPlanInput } from "../server/script-plan.ts"
import { sourceHash } from "../server/script-reading.ts"
import { locateStarts, type Identification } from "../server/slices.ts"
import { readingWindows, initialOptions, type Category, type SourceText } from "../shared/script.ts"
import { mixedScript, mixedNovel } from "./mixed-source.ts"

const temp = () => mkdtempSync(join(tmpdir(),"inkwell-slice-test-"))
function entry(source: SourceText, line: number, category: Category, title: string, episode = 0): Identification {
  return { line, anchor: source.text.split("\n")[line-1].slice(0,24), category, title, episode,
    continuation: false, uncertain: false, cast: [], goal: "" }
}
function create(sources: SourceText[], slices: Identification[][], format: "小说"|"剧本"|"资料" = "剧本"): ScriptPlanInput {
  const readings = readingWindows(sources).map((part,i) => {
    const digest = sourceHash(part)
    return { hash: digest, provider: "custom" as const, model: "local fixture", deltas: 3,
      result: { format, slices: slices[i], name: "文字整理", reply: "", version: digest.slice(0,16),
        world:"", story:"", style:"", episodes: [], people: [], clues: [], questions: [] } }
  })
  return { sources, readings, options: { ...initialOptions, minutes: 45 } }
}
function drama() {
  const source = mixedScript
  return create([source],[[
    entry(source,1,"扉页","剧名"),entry(source,2,"人物小传","罗静"),entry(source,3,"人物小传","许一"),
    entry(source,4,"世界设定","红旗"),entry(source,5,"扉页","集标题",1),
    entry(source,6,"剧本正文","日 内 候船室",1),entry(source,11,"创作笔记","节奏"),
    entry(source,12,"剧本正文","夜 外 河堤",1),entry(source,16,"分集大纲","第二集",2),
    entry(source,17,"参考资料","检票钳")
  ]])
}
const original = (data: ScriptPlanInput, i = 0) => planScript(data).slices.filter(s => s.source === i)
  .map(s => data.sources[i].text.slice(s.start,s.end)).join("")
const file = (d: ScriptPlanInput, path: string) => planScript(d).files.find(f => f.path === path)!.text

test("agent slice boundaries route interleaved notes, bios and outlines without polluting dialogue", async () => {
  const d = drama()
  const preview = planScript(d)
  assert.equal(preview.mode,"script")
  assert.equal(preview.slices.length,10)
  assert.equal(preview.episodes[0].scenes,2)
  assert.equal(preview.total,2)
  assert.equal(original(d),mixedScript.text)
  assert.ok(preview.slices.every(s => preview.files.some(f => s.destination === f.path)))
  assert.equal(file(d,"资料/创作笔记.md").trim(),mixedScript.text.split("\n")[10])
  assert.doesNotMatch(file(d,"正文/第001集.md"),/笔记|检票钳|第二集大纲|售票员/)
  assert.match(file(d,"人物/罗静.md"),/怕水/)
  assert.doesNotMatch(file(d,"人物/许一.md"),/怕水/)
  assert.match(file(d,"分集大纲/第002集.md"),/船厂/)
  assert.ok(!preview.files.some(f => f.path === "正文/第002集.md"))
  const home = temp()
  const installed = await installScript(home,home,d,preview.token)
  const book = new Book(installed.target,home)
  assert.ok(book.info.studio)
  assert.match(book.read("进度.md").text,/1-1 立项与设定 \| 待做/)
  await assert.rejects(allowWrite(book,"正文/第001集.md","script"))
})

test("no scene regex overrides agent labels; unresolved or omitted sections stay apart", () => {
  const source = {name:"合集",text:"未归类的开头\n1-1 日 内 只是一张计划表\n某个碎片\n李四：终究没能见面。"}
  const d = create([source],[[entry(source,2,"分场表","构想",1),{...entry(source,3,"剧本正文","不确定"),uncertain:true},
    entry(source,4,"剧本正文","夜 外 操场",1)]])
  const result = planScript(d)
  assert.deepEqual(result.slices.map(s => s.category), ["待核对","分场表","待核对","剧本正文"])
  assert.doesNotMatch(file(d,"正文/第001集.md"), /计划表|碎片|开头/)
  assert.equal(original(d),source.text)
  const id = result.slices[2].id
  d.options.corrections = {[id]: {category:"审稿意见",title:"补充"}}
  assert.notEqual(planScript(d).token,result.token)
  assert.match(file(d,"资料/审稿意见.md"),/某个碎片/)
  d.options.corrections = {"0_999": {category:"创作笔记"}}
  assert.throws(() => planScript(d), /找不到原片段/)
})

test("semantic windows permit a continuous section across the former two-episode and long-line limits", () => {
  const text = "第一集\n第二集\n第三集\n"
  assert.equal(readingWindows([{name:"测试",text}]).length,1)
  const source = { name:"未分行原稿.txt", text:"风".repeat(31999)+"🌿"+"月".repeat(7500) }
  const windows = readingWindows([source])
  assert.equal(windows.length,2)
  assert.equal(windows[1].text.at(0),"🌿".at(0))
  assert.equal(windows.map(w => w.text).join(""),source.text)
  const input = create([source],windows.map((part,i) => [{...entry(part,1,"小说正文","潮汐",1),continuation:i>0}]),"小说")
  const preview = planScript(input)
  assert.equal(preview.episodes.length,1)
  assert.equal(preview.slices[0].destination,preview.slices[1].destination)
  assert.equal(file(input,preview.slices[0].destination),source.text)
  input.sources = [{...source,text:source.text+"一"}]
  assert.throws(()=>planScript(input),/发生变化/)
})

test("same-line anchors permit semantic cuts; ambiguous, overlapping and reversed locations fail closed", () => {
  const s = {name:"混排.txt",text:"唐青是店主。世界只有一条街道。这里只有一条街道。\n\n后记"}
  const batch = readingWindows([s])[0]
  const one = {...entry(s,1,"人物小传","唐青"),anchor:"唐青是店主。"}
  const two = {...entry(s,1,"世界设定","街道"),anchor:"世界只有一条街道。"}
  const three = entry(s,3,"创作笔记","尾声")
  const d = create([s],[[one,two,three]],"小说")
  assert.equal(file(d,"人物/唐青.md"),"唐青是店主。")
  assert.equal(original(d),s.text)
  assert.throws(()=>locateStarts(batch,[{...two,anchor:"一条街道。"}]),/唯一定位/)
  assert.throws(()=>locateStarts(batch,[two,one]),/顺序异常/)
  assert.throws(()=>locateStarts(batch,[one,one]),/重复/)
  assert.throws(()=>locateStarts(batch,[]),/未返回切片/)
})

test("a new novel keeps exact separate chapters, source quotes and names with review protections", async () => {
  const s = mixedNovel
  const input = create([s],[[entry(s,1,"扉页","标题"),entry(s,2,"故事大纲","故事"),entry(s,3,"人物小传","唐青"),
    entry(s,4,"小说正文","雪落以前",1),entry(s,7,"创作笔记","时间"),entry(s,8,"小说正文","来信",2),
    entry(s,10,"参考资料","胶片")]],"小说")
  const preview = planScript(input)
  assert.equal(preview.mode,"novel")
  assert.equal(preview.episodes.length,2)
  assert.equal(original(input),s.text)
  assert.match(file(input,"资料/故事大纲.md"),/旧友/)
  assert.doesNotMatch(file(input,"正文/第001章 雪落以前.md"),/作者备忘/)
  const base = temp()
  const installed = await installScript(base,base,input,preview.token)
  const book = new Book(installed.target,base)
  assert.equal(book.info.studio,false)
  assert.equal(book.read("正文/第002章 来信.md").text,s.text.split("\n").slice(7,9).join("\n")+"\n")
  await assert.rejects(allowWrite(book,"正文/第002章 来信.md","novel"),/阅读/)
  assert.equal(readFileSync(join(book.root,"导入原件/001.txt"),"utf8"),s.text)
})

test("classified references are isolated by project, refuse symlinks and collisions, and never replace writing", async () => {
  const home = temp()
  const book = new Book(home,temp())
  const story = join(home,"手稿.md")
  writeFileSync(story,"不许覆盖。")
  const d = drama()
  d.options = {...initialOptions,mode:"reference",referenceProject:book.info.id}
  const p = planScript(d)
  assert.equal(p.mode,"reference")
  const other = temp()
  await assert.rejects(installScript(other,temp(),d,p.token,new Book(other,temp())),/作品已变化/)
  const installed = await installScript(home,temp(),d,p.token,book)
  assert.ok(installed.openPath.startsWith("参考资料/"))
  assert.match(book.read(installed.openPath).text,/归档|分类/)
  assert.ok(book.info.files.some(path=>path.startsWith("参考资料/文字整理/人物小传/")))
  assert.equal(readFileSync(story,"utf8"),"不许覆盖。")
  await assert.rejects(installScript(home,temp(),d,p.token,book),/同名/)
  const symlinkBook = new Book(temp(),temp())
  const outside = temp()
  symlinkSync(outside,join(symlinkBook.root,"参考资料"))
  d.options.referenceProject = symlinkBook.info.id
  await assert.rejects(installScript(symlinkBook.root,temp(),d,planScript(d).token,symlinkBook),/普通文件夹/)
  assert.ok(!existsSync(join(outside,p.name)))
})

test("model labels cannot become arbitrary project paths or system prompt files", () => {
  const source = {name:"测试",text:"原文没有这些路径。\n有人说了句你好。"}
  const d = create([source],[[entry(source,1,"参考资料","../../无效"),entry(source,2,"人物小传","AGENTS")]],"资料")
  const plan = planScript(d)
  assert.ok(!plan.files.some(f=>f.path.includes("/../")||f.path.endsWith("AGENTS.md")))
  assert.equal(plan.slices[1].category,"待核对")
  assert.throws(()=>planScript({...d,options:{...d.options,name:"../别的目录"}}),/文件名/)
  assert.throws(()=>planScript({...d,options:{...d.options,mode:"reference"}}),/参考资料库/)
})

test("manual character cuts, timeline corrections and merges preserve exact source and reject partial code points",()=>{
  const source={name:"混合.md",text:"第一章 风雨\n窗边的灯亮了🌧。时间线：三年后他回到镇上。\n"}
  const d=create([source],[[entry(source,1,"小说正文","风雨",1)]],"小说")
  const cut=source.text.indexOf("时间线")
  d.options.boundaries={["0_"+cut]:true}
  const preview=planScript(d)
  assert.deepEqual(preview.slices.map(m=>m.category),["小说正文","待核对"])
  assert.equal(preview.slices[1].line,2)
  assert.equal(original(d),source.text)
  d.options.corrections={["0_"+cut]:{category:"时间线",title:"重逢"}}
  assert.equal(file(d,"资料/时间线.md"),source.text.slice(cut))
  assert.equal(original(d),source.text)
  d.options.corrections={}
  d.options.boundaries={["0_"+cut]:false}
  assert.equal(planScript(d).slices.length,1)
  assert.equal(original(d),source.text)
  d.options.boundaries={["0_"+(source.text.indexOf("🌧")+1)]:true}
  assert.throws(()=>planScript(d),/分界/)
})

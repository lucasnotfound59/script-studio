import assert from "node:assert/strict"
import test from "node:test"
import { advanceRound, numberedChoice, paragraphs, roundText, trialFromRounds,
  type RoundMeta, type SkillState } from "../shared/rounds.ts"
import { confirmsScene, replacePassage, sceneInstruction } from "../shared/scene.ts"

const original = "\n  第一段。\n \n第二段。  \n\n\n　第三段。\n"
const meta: RoundMeta = {
  path: "正文/第一章.md", split: true,
  origin: { original, from: 0, to: original.length, hash: "h", identity: "g", prefix: "", refs: [] }
}
const state: SkillState = { scene: "开场", rev: 1, brief: "一段长镜头", confirmed: [], pending: null }
const options = [{ text: "门开了。", effect: "动作在前。" }, { text: "有人敲门。", effect: "稍后揭晓。" }]
const offer = { op: "offer" as const, kind: "prose" as const, focus: "比较这段", options }

test("a number in a question or a compliment cannot select prose or approve a scene", () => {
  assert.equal(numberedChoice("选②"), "2")
  assert.equal(numberedChoice("我用第三版。"), "3")
  for (const text of ["选2吗", "第②句很好", "选1和2", "我喜欢2", "再看看", "比较一下"]) {
    assert.equal(numberedChoice(text), undefined)
    assert.equal(confirmsScene(text), false)
  }
  assert.deepEqual(sceneInstruction("换成②的第二句，其余过"), { kind: "pick", point: 2, option: 2, approve: true })
  assert.equal(sceneInstruction("换成②的第二句，其余过吗？"), undefined)
})

test("mixing plans, original prose, deletions and hand edits preserves untouched separators", () => {
  assert.deepEqual(paragraphs(original).map(p => p.text), ["  第一段。","第二段。  ","　第三段。"])
  const withPlan = advanceRound(state,meta,{op:"direct",kind:"plan",text:"这句不进正文。"})
  const first = advanceRound(withPlan,meta,offer)
  const chosen = advanceRound(first,meta,{op:"resolve",choice:"original"})
  assert.equal(roundText(chosen,meta).assembled, original)
  assert.equal(roundText(chosen,meta).original,"第二段。  ")
  const next = advanceRound(chosen,meta,offer)
  const deleted = advanceRound(next,meta,{op:"resolve",choice:"delete"})
  assert.equal(trialFromRounds(deleted,meta).text, "\n  第一段。\n\n\n　第三段。\n")
  const third = advanceRound(deleted,meta,{op:"direct",kind:"prose",text:"🪶 雨\n  雾  "})
  assert.equal(roundText(third,meta).assembled, "\n  第一段。\n\n\n🪶 雨\n  雾  \n")
  assert.equal(advanceRound(third,meta,{op:"rewind",keep:2}).confirmed.length,2)
  assert.equal(state.confirmed.length,0)
})

test("a retry of an imported prose offer still names the original and rejects a recycled batch", () => {
  const adopted = { ...meta,split:false }
  const old = { ...state,pending:{kind:"prose" as const,focus:"等人",original:"原来的句子。",options:{"1":options[0],"2":options[1]}}}
  assert.throws(()=>advanceRound(old,adopted,{...offer,retry:true}),/不足/)
  const newRound = advanceRound(old,adopted,{...offer,retry:true,options:[
    {...options[0],text:"原来的句子。"}, {...options[0],text:"她停在第三级台阶。"}, {...options[1],text:"她问起船期。"}
  ]})
  assert.equal(newRound.pending?.original,old.pending.original)
  assert.equal(Object.keys(newRound.pending!.options).length,2)
  assert.equal(advanceRound(newRound,adopted,{op:"resolve",choice:"original"}).confirmed[0].text,old.pending.original)
})

test("a saved single newline stays single on re-adoption, and the confirmed prefix cannot be edited", () => {
  const saved = { ...meta,split:false,joinedAfter:1 }
  const head = advanceRound(state,saved,{op:"direct",kind:"prose",text:"旧句。\n"})
  const ready = { ...head,pending:{kind:"prose" as const,focus:"接写",draft:"第二句。",options:{}} }
  const trial = trialFromRounds(ready,saved)
  assert.equal(trial.text,"旧句。\n第二句。")
  assert.throws(()=>replacePassage(trial,{from:0,to:3,quote:"旧句。"},"新句。"),/已选前文/)
  assert.equal(roundText(advanceRound(ready,saved,{op:"resolve",choice:"accept"}),saved).assembled,trial.text)
  assert.equal(replacePassage(trial,{from:4,to:8,quote:"第二句。"},"封口。").text,"旧句。\n封口。")
})

test("an unsettled plan cannot turn into prose, a blind selection needs an explicit range", () => {
  const planned = advanceRound(state,meta,{...offer,kind:"plan"})
  assert.throws(()=>trialFromRounds(planned,meta),/构思/)
  assert.throws(()=>advanceRound(planned,meta,{op:"resolve",choice:"delete"}))
  assert.throws(()=>advanceRound(planned,meta,{op:"direct",kind:"prose",text:"越过。" }))
  const pending = {kind:"prose" as const,focus:"等",draft:"雨。雨。",options:{},local:{"1":"又下雨。","2":"刮起风。"}}
  const loaded = {...state,pending}
  assert.throws(()=>trialFromRounds(loaded,{...meta,split:false}),/圈出/)
  const trial = trialFromRounds(loaded,{...meta,split:false},undefined,{from:2,to:4})
  assert.equal(replacePassage(trial,trial.local!,trial.local!.options[1].text).text,"雨。刮起风。")
})

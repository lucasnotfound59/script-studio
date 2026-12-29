import { type Book, Problem } from "../files.ts"
import { type Codex } from "../codex.ts"
import { askCustom } from "../custom.ts"
import { askGoogle } from "../google.ts"
import { askDesktop } from "../handoff.ts"
import { parseScene } from "../scene-model.ts"
import { type Emit, parseAnswer, writingModel } from "../protocol.ts"
import { writingGate } from "../rules.ts"
import { discussionText } from "../../shared/choices.ts"
import type { Answer, RequestBody } from "../../shared/types.ts"
import type { Gate } from "../../shared/workbench.ts"
import type { HistoryTurn } from "../../shared/memory.ts"
import { assemble, dependenciesValid } from "./context.ts"
import type { MemoryHub } from "./hub.ts"

export async function respond(hub:MemoryHub,book:Book,ask:RequestBody,gate:Gate,codex:Codex,
  emit:Emit,signal:AbortSignal,start:()=>void) {
  if(ask.scene&&!ask.context?.preview)throw new Problem("请先核对本场资料和写作范围。",409)
  const {bundle,packets,history}=await assemble(hub,book,ask,gate)
  const valid=async()=>{
    const live=await writingGate(book,ask.path,ask.mode)
    if(!live.open || live.identity!==gate.identity || !dependenciesValid(book,bundle.trace))return false
    return !bundle.memoryRevision || await hub.call(book,"revision")===bundle.memoryRevision
  }
  signal.throwIfAborted()
  if(!await valid())throw new Problem("引用或写作规则刚有变化，请刷新上下文后重试。",409)
  if(!ask.scene&&ask.provider==="codex"&&bundle.memoryRevision)await hub.call(book,"invalidateThread",{scope:bundle.scope})
  start()
  emit({type:"context",stage:gate.stage,docs:gate.docs.map(d=>d.path),identity:gate.identity,bundle})
  const answer:Answer={version:ask.version,reply:"",edits:[]}
  let model="",deltas=0
  for(const [i,packet] of packets.entries()){
    signal.throwIfAborted()
    if(i && !await valid())throw new Problem("资料已改变，已停止后续分段检查。请刷新后重新检查全文。")
    const multipart=packets.length>1
    const prefix=multipart?answer.reply+(i?"\n\n":"")+"第 "+(i+1)+" / "+packets.length+" 段\n":""
    const relay:Emit=e=>{
      // A choice has no public number or position until the entire offer
      // is valid and shuffled. Even malformed partial JSON stays private.
      if(e.type==="preview"&&ask.scene&&["plan","paragraph","blind"].includes(ask.scene.action))return
      emit(e.type==="preview"&&packet.ask.policy==="advice"?{...e,reply:prefix+e.reply,replacement:""}:e)
    }
    if(multipart)emit({type:"status",message:"正在检查全文 "+(i+1)+" / "+packets.length})
    const {input}=packet
    const task = writingModel(packet.ask)
    const result=ask.provider==="codex"
      ?await codex.ask(multipart || ask.scene ? undefined : book,bundle.thread+"-"+i,input,relay,signal,task,
        history.length?JSON.stringify({...JSON.parse(input),discussion:undefined}):undefined)
      :ask.provider==="custom"?await askCustom(ask.custom!,input,history,relay,signal,task)
      :ask.provider==="antigravity"?await askGoogle(input,history,ask.google!.model,relay,signal,task)
      :await askDesktop(book,packet.ask,input,relay,signal)
    signal.throwIfAborted()
    const parsed="answer" in result ? result.answer : ask.scene ? parseScene(result.raw,ask.scene) : parseAnswer(result.raw,packet.ask)
    if (parsed.scene) answer.scene = parsed.scene
    model=result.model
    deltas+=result.deltas
    if(parsed.version!==ask.version)answer.version="stale-"+ask.version
    if(multipart)answer.reply=prefix+discussionText(parsed)
    else {
      answer.reply=parsed.reply
      if(parsed.ideas)answer.ideas=parsed.ideas
      answer.edits=parsed.edits.map(e=>({...e,line:e.line+packet.lineOffset}))
    }
  }
  if(!await valid()){
    answer.reply+="\n\n引用、作者决定或工作步骤在生成期间发生变化。以下内容仅供参考，请重新核对后生成。"
    answer.version="stale-"+ask.version
  }
  if(ask.scene&&answer.version!==ask.version)delete answer.scene
  const discussion=discussionText(answer)
  if(!ask.scene && answer.version===ask.version && !answer.edits.length && packets.length===1 && discussion.length<=8000){
    const turns:HistoryTurn[]=[...history.slice(-10),{role:"user",content:ask.prompt},{role:"assistant",content:discussion}]
    hub.notify(book,"recentTurns",{scope:bundle.scope,turns,thread:ask.provider==="codex"?bundle.thread:undefined,profile:bundle.profile,currentHash:bundle.currentHash})
  }
  emit({type:"result",answer,model,deltas})
}

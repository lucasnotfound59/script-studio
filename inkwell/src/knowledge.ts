import { useCallback, useEffect, useRef, useState } from "react"
import { api, errorText } from "./api.ts"
import type { Desk } from "./desk.ts"
import type { MemoryStats } from "../shared/memory.ts"

export function knowledge<T>(project:string,action:string,values:Record<string,unknown>={}){
  return api<T>("memory",{project,action,...values})
}
export function useKnowledge(project:string,desk?:Desk){
  const [stats,setStats]=useState<MemoryStats|undefined>(desk?.stats)
  const [error,setError]=useState("")
  const [message,setMessage]=useState("")
  const [working,setWorking]=useState(false)
  const sequence=useRef(0)
  const refresh=useCallback(async(init=false)=>{
    const id=++sequence.current
    try{
      const value=await knowledge<MemoryStats>(project,init?"enable":"state")
      if(id===sequence.current)setStats(value)
    }catch(e){if(id===sequence.current)setError(errorText(e))}
  },[project])
  useEffect(()=>{
    void refresh(true)
    const timer=window.setInterval(()=>void refresh(),1800)
    return ()=>{sequence.current++;window.clearInterval(timer)}
  },[refresh])
  async function run(op:()=>Promise<unknown>,ok=""){
    if(working)return
    setWorking(true);setError("");setMessage("")
    try{
      await op()
      await refresh()
      if(desk)void desk.memoryStatus()
      setMessage(ok)
    }catch(e){setError(errorText(e))}
    finally{setWorking(false)}
  }
  return {stats,working,run,refresh,message,error,setError}
}
export function disk(n:number){
  return n>999999999?(n/1e9).toFixed(2)+" GB":n>999999?(n/1e6).toFixed(1)+" MB":n>999?(n/1000).toFixed(1)+" KB":n+" B"
}
export function memoryLabel(s?:MemoryStats) {
  if(!s)return "正在连接作品记忆"
  if(s.paused)return "索引已暂停"
  if(s.errors)return s.errors+" 份文档同步失败"
  if(s.lastError)return "检查作品记忆"
  if(s.queued)return "正在同步 "+s.done+"/"+Math.max(s.total,s.queued+s.done)
  if(!s.settings.enabled)return "自动检索已关闭"
  if(s.settings.mode==="standard"){
    if(["missing","error","paused","downloading","checking"].includes(s.model.state))return "轻量检索 · 模型未就绪"
    if(s.pendingVectors)return "向量更新 "+s.embeddings+"/"+s.chunks
  }
  return "作品记忆已同步"
}
export function downloadData(raw:string, filename?:string) {
  const url=URL.createObjectURL(new Blob([raw],{type:"application/json"}))
  const a=document.createElement("a")
  a.href=url
  a.download=filename || ((raw.includes("\"rating\"")?"Inkwell-本地反馈-":"Inkwell-作品记忆-")+new Date().toISOString().slice(0,10)+".json")
  a.click()
  window.setTimeout(()=>URL.revokeObjectURL(url),60000)
}

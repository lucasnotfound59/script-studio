import { spawn, type ChildProcessWithoutNullStreams, type ChildProcess } from "node:child_process"
import { createHash } from "node:crypto"
import { createReadStream, existsSync, lstatSync, mkdirSync, renameSync, unlinkSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { modelBytes, modelHash, modelFile, modelURL, type MemorySettings, type ModelStatus } from "../../shared/memory.ts"

export function normalise(vector: Float32Array, dimensions: number) {
  if (dimensions > vector.length || ![512,1024].includes(dimensions)) throw new Error("向量维度不匹配。")
  const out = vector.slice(0,dimensions)
  let sum = 0
  for (let i=0;i<dimensions;i++) sum += out[i]*out[i]
  if (sum <= 0 || !Number.isFinite(sum)) throw new Error("向量长度异常。")
  const scale = 1/Math.sqrt(sum)
  for (let i=0;i<dimensions;i++) out[i] *= scale
  return out
}
export const queryInstruction = (instruction: string, q: string) => "Instruct: " + instruction.trim() + "\nQuery:" + q.trim()

function size(file: string) {
  const stat = lstatSync(file, { throwIfNoEntry:false })
  return stat?.isFile() && stat.nlink === 1 ? stat.size : 0
}
export async function verifyModel(file: string) {
  if (size(file) !== modelBytes) return false
  const hash = createHash("sha256")
  for await (const bytes of createReadStream(file)) hash.update(bytes)
  return hash.digest("hex") === modelHash
}

type Vector = { tokens: number; vector: Float32Array }
export class LocalModel {
  readonly dir: string
  readonly file: string
  readonly part: string
  readonly binary: string
  private verifiedAt = ""
  private state: ModelStatus["state"] = "missing"
  private failure = ""
  private backend = ""
  private threads = 2
  private network?: ChildProcess
  private cancelled = false
  private controller?: ChildProcessWithoutNullStreams
  private starting?: Promise<void>
  private queue: Promise<void> = Promise.resolve()
  private idle?: NodeJS.Timeout
  private active = 0
  private pending?: { complete:(r:Vector)=>void; fail:(e:Error)=>void; countOnly:boolean }
  private cache = new Map<string,Vector>()
  constructor(storage: string, binary?: string) {
    this.dir = resolve(storage, "models")
    this.file = join(this.dir,modelFile)
    this.part = this.file + ".part"
    this.binary = binary || (process.argv[2] === "--desktop" || process.execPath.endsWith("/InkwellNode")
      ? join(dirname(process.execPath),"InkwellEmbed") : resolve(import.meta.dirname,"../../.runtime/rag/build/InkwellEmbed"))
  }
  private stamp() {
    const s = lstatSync(this.file,{throwIfNoEntry:false})
    return s?.isFile() && s.nlink === 1 && s.size === modelBytes ? [s.ino,s.mtimeMs,s.ctimeMs].join("-") : ""
  }
  status(): ModelStatus {
    const bytes = size(this.file), partial = size(this.part)
    let state = this.state
    if (!["checking","downloading","loading","ready","error"].includes(state)) {
      state = bytes===modelBytes ? "installed" : partial>0 ? "paused" : "missing"
    }
    return { state, bytes, partial, error: this.failure, verified: !!this.verifiedAt && this.verifiedAt === this.stamp(),
      backend:this.backend, threads:this.threads, inUse:!!this.active }
  }
  private safeFolder() {
    mkdirSync(this.dir,{recursive:true,mode:0o700})
    if (!lstatSync(this.dir).isDirectory()) throw new Error("模型缓存路径不可用。")
    for (const path of [this.file,this.part]) {
      const stat = lstatSync(path,{throwIfNoEntry:false})
      if (stat && (!stat.isFile() || stat.nlink!==1)) throw new Error("本地模型必须为普通文件。")
    }
  }
  async verify() {
    this.safeFolder()
    const stamp = this.stamp()
    if (stamp && stamp === this.verifiedAt) return
    if (!stamp) throw new Error("未安装完整的 Qwen3 本地模型，当前使用轻量检索。")
    if (!await verifyModel(this.file) || stamp !== this.stamp()) throw new Error("模型 SHA-256 不匹配，已停止加载。请删除损坏的模型后重新下载。")
    this.verifiedAt = stamp
  }
  download() {
    this.safeFolder()
    if (this.network || this.starting || this.controller || this.state === "checking") throw new Error("模型正在使用，请先释放。")
    if (existsSync(this.file)) throw new Error("本机已有模型文件。请先检查或删除损坏的模型。")
    if (size(this.part)>modelBytes) throw new Error("下载缓存异常，请先清除模型文件。")
    this.cancelled=false
    this.failure=""
    const check = async () => {
      this.state="checking"
      if (!await verifyModel(this.part)) {
        if (size(this.part)>=modelBytes) renameSync(this.part,this.part+"-invalid-"+Date.now())
        throw new Error("模型校验失败，已隔离不完整文件。可以重新下载。")
      }
      this.safeFolder()
      if (this.cancelled) { this.state="paused"; return }
      if (existsSync(this.file)) throw new Error("模型文件已存在，未覆盖。")
      renameSync(this.part,this.file)
      this.verifiedAt=this.stamp()
      this.state="installed"
    }
    const fail = (err: unknown) => { this.state="error"; this.failure=err instanceof Error?err.message:"模型下载失败，可重试。" }
    if (size(this.part)===modelBytes) { void check().catch(fail); return }
    this.state="downloading"
    const command = spawn("/usr/bin/curl",["--disable","--proto","=https","--proto-redir","=https","--max-redirs","8",
      "--location","--fail","--silent","--connect-timeout","30","--retry","2","--speed-limit","1024","--speed-time","100",
      "--max-filesize",String(modelBytes),"--continue-at","-","--output",this.part,modelURL],
      {stdio:"ignore", env:{PATH:"/usr/bin:/bin",LANG:"en_US.UTF-8"}})
    this.network=command
    command.on("error",() => fail(new Error("本机下载工具不可用。")))
    command.once("close",code=>{
      if (this.network !== command) return
      this.network=undefined
      if (this.cancelled) this.state="paused"
      else if (code===0) void check().catch(fail)
      else fail(new Error("模型下载中断，已保留下载进度。检查网络后继续。"))
    })
  }
  cancel() { this.cancelled=true; this.network?.kill("SIGTERM") }
  remove() {
    if (this.network || this.starting || this.state==="checking") throw new Error("请先等待校验或取消下载。")
    this.safeFolder()
    this.release()
    for (const path of [this.file, this.part]) if (existsSync(path)) unlinkSync(path)
    this.failure=""; this.verifiedAt=""; this.state="missing"
  }
  release() {
    if (this.starting) throw new Error("请等待模型完成加载。")
    clearTimeout(this.idle)
    const proc = this.controller
    this.controller=undefined
    this.pending?.fail(new Error("本地模型已释放。"))
    this.pending=undefined
    this.cache.clear()
    this.backend=""
    this.state="missing"
    if (proc) { proc.stdin.end(); proc.kill("SIGTERM") }
  }
  private arm(minutes:number) {
    clearTimeout(this.idle)
    this.idle = setTimeout(()=>{ if(!this.active && !this.starting) this.release(); else this.arm(minutes) },minutes*60_000)
    this.idle.unref()
  }
  async load(settings: Pick<MemorySettings,"threads"|"unloadMinutes">) {
    if (this.controller && this.state === "ready") {
      if (this.verifiedAt !== this.stamp()) { this.release(); throw new Error("模型文件已更改，需重新校验。") }
      this.arm(settings.unloadMinutes)
      return
    }
    if (this.starting) return this.starting
    if (this.network || this.state === "checking") throw new Error("模型仍在下载或校验中，当前使用轻量检索。")
    this.failure=""; this.state="loading"
    this.starting = this.launch(settings.threads).then(()=>this.arm(settings.unloadMinutes)).catch(error=>{
      this.failure=error instanceof Error ? error.message : "本地模型加载失败。"
      this.state="error"
      throw error
    }).finally(()=>{this.starting=undefined})
    return this.starting
  }
  private async launch(threads:number) {
    await this.verify()
    this.threads=threads
    await new Promise<void>((ok,fail)=>{
      const proc = spawn(this.binary,[this.file,String(threads)],{stdio:"pipe",cwd:this.dir, env:{PATH:"/usr/bin:/bin", LANG:"en_US.UTF-8", TMPDIR:process.env.TMPDIR}})
      this.controller=proc
      let buffer: Buffer=Buffer.alloc(0)
      let ready=false
      const timer=setTimeout(()=>stop("本地模型加载超时。"),120000)
      const stop=(message:string)=>{
        if(this.controller!==proc) return
        clearTimeout(timer)
        this.controller=undefined; this.backend=""; this.state="error"; this.failure=message
        if(!proc.killed && proc.exitCode===null) proc.kill("SIGTERM")
        const error=new Error(message)
        this.pending?.fail(error);this.pending=undefined
        if(!ready) fail(error)
      }
      proc.on("error",()=>stop("无法启动本地向量引擎，请检查安装包。"))
      proc.once("exit",()=>stop("本地向量引擎已断开，已回到轻量模式。"))
      proc.stdin.on("error",()=>stop("本地向量通道已关闭。"))
      proc.stderr.resume()
      proc.stdout.on("data",(data:Buffer)=>{
        if(this.controller!==proc) return
        buffer=Buffer.concat([buffer,data])
        if(!ready){
          const i=buffer.indexOf(10)
          if(i<0) return
          const match=/^ready (Metal|CPU) 1024$/.exec(buffer.subarray(0,i).toString())
          if(!match) { stop("向量引擎返回格式不符。");return }
          buffer=buffer.subarray(i+1)
          ready=true; this.backend=match[1]; this.state="ready"
          clearTimeout(timer);ok()
        }
        const req=this.pending
        if(!req || buffer.length<4) return
        const tokens=buffer.readInt32LE(0)
        const bytes=req.countOnly || tokens<0 ? 4 : 4100
        if(buffer.length<bytes) return
        const vector = new Float32Array(buffer.buffer.slice(buffer.byteOffset+4,buffer.byteOffset+bytes))
        buffer=buffer.subarray(bytes)
        this.pending=undefined
        if(tokens<=0) req.fail(new Error(tokens < -1 ? "检索片段超过 2048 token，已保留全文索引。" : "本地向量推理失败。"))
        else req.complete({tokens,vector})
      })
    })
  }
  async embed(text:string, settings: Pick<MemorySettings,"threads"|"unloadMinutes"|"dimensions">, countOnly=false):Promise<Vector> {
    if(!text.trim()) throw new Error("向量输入为空。")
    const previous=this.queue
    let next!:()=>void
    this.queue = new Promise<void>(resolve=>{next=resolve})
    this.active++
    try {
      await previous
      await this.load(settings)
      const id=createHash("sha256").update(text).digest("hex")
      let answer=this.cache.get(id)
      if(!answer) {
        const raw=Buffer.from(text)
        if(raw.length>512000) throw new Error("向量输入过长。")
        const head=Buffer.alloc(4); head.writeInt32LE(countOnly ? -raw.length : raw.length)
        answer=await new Promise<Vector>((resolve,reject)=>{
          const timer=setTimeout(()=>this.release(),45000)
          this.pending={complete:value=>{clearTimeout(timer);resolve(value)},fail:error=>{clearTimeout(timer);reject(error)},countOnly}
          this.controller!.stdin.write(Buffer.concat([head,raw]))
        })
        if(!countOnly) {
          if(this.cache.size>=96) this.cache.delete(this.cache.keys().next().value!)
          this.cache.set(id,answer)
        }
      }
      return {tokens:answer.tokens, vector:countOnly? new Float32Array():normalise(answer.vector,settings.dimensions)}
    } finally { this.active--;next();this.arm(settings.unloadMinutes) }
  }
}

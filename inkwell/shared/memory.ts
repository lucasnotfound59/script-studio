export const modelName = "Qwen3-Embedding-0.6B"
export const modelVariant = "Q8_0"
export const modelCommit = "370f27d7550e0def9b39c1f16d3fbaa13aa67728"
export const modelFile = modelName + "-" + modelVariant + ".gguf"
export const modelBytes = 639150592
export const modelHash = "06507c7b42688469c4e7298b0a1e16deff06caf291cf0a5b278c308249c3e439"
export const modelURL = "https://huggingface.co/Qwen/" + modelName + "-GGUF/resolve/" + modelCommit + "/" + modelFile
export const vectorKey = (dim: number) => [modelName, modelHash, "llama-v1.2.0-last-l2-v1", dim].join(":")
export const memoryKinds = ["人物档案","人物状态","人物关系","剧情事件","世界观","时间线","伏笔","秘密","文风记忆","作者决定","章节摘要","参考资料","待核对"] as const
export type MemoryKind = typeof memoryKinds[number]
export const retrievalTasks = ["剧情","人物心理","文风"] as const
export type RetrievalTask = typeof retrievalTasks[number]
export const analysisModes = ["facts","author"] as const
export type AnalysisMode = typeof analysisModes[number]
export const analysisModeLabels:Record<AnalysisMode,string> = {
  facts: "作品事实",
  author: "作者资料学习"
}
export type Viewpoint = "normal" | "global" | "character"
export const memoryDefaults = {
  enabled: true, mode: "light" as "light"|"standard", dimensions: 1024 as 1024 | 512,
  method: "hybrid" as "hybrid"|"fulltext"|"semantic", results: 7,
  budget: 24000, keywordWeight: 1, semanticWeight: 1, adjacent: true,
  autoSaveMs: 3000, editIdleMs: 2000, vectorIdleMs: 15000, unloadMinutes: 10, threads: 2,
  viewpoint: "normal" as Viewpoint, character: "", references: false,
  idleAnalysis: false, finishAnalysis: false, analysisDelay: 600, analysisBatch: 2,
  prompts: {
    剧情: "检索与当前剧情发展、事件因果关系、人物行为及故事背景有关的原文片段。",
    人物心理: "检索能够体现目标人物心理变化、隐藏动机、潜台词和关系变化的文学片段。",
    文风: "检索与当前段落在叙事视角、语言风格、句式结构和情绪表达方面相近的原文。"
  }
}
export type MemorySettings = typeof memoryDefaults
export type ModelStatus = {
  state: "missing"|"downloading"|"paused"|"checking"|"installed"|"loading"|"ready"|"error"
  bytes: number; partial: number; verified: boolean; error: string; backend: string; threads: number; inUse: boolean
}
export type MemoryStats = {
  uuid: string; documents: number; chunks: number; embeddings: number; facts: number
  queued: number; errors: number; pendingVectors: number; analysis: number; bytes: number
  done: number; total: number; lastError: string; paused: boolean; model: ModelStatus
  settings: MemorySettings; updated: number; running: boolean; backupCount: number
}
export type HealthJob = {
  path: string; kind: string; state: string; error: string; updated: number; tries: number
  status: "failed" | "stale" | "pending" | "running"
}
export type StorageBreakdown = {
  dbBytes: number; authorMemoryBytes: number; sourcesBytes: number; backupsBytes: number
}
export type MemoryHealth = {
  failed: HealthJob[]; stale: HealthJob[]; pending: HealthJob[]; jobs: HealthJob[]
  unvectorized: number; spoilerGated: number; storage: StorageBreakdown
  lastError: string; paused: boolean; updated: number
  documents: number; chunks: number; embeddings: number; totalVectors: number
  mode: MemorySettings["mode"]; modelState: ModelStatus["state"]
}
export type BackupInfo = { name: string; bytes: number; at: number }
export type DocAnalysisStatus = {
  path: string; hash: string; analyzedHash: string; analyzedState: string; status: "none" | "done" | "changed"
}
export type DiagnosticReport = {
  format: "inkwell-diagnostic-1"
  generatedAt: string
  projectUuid: string
  mode: MemorySettings["mode"]
  settings: {
    enabled: boolean; mode: MemorySettings["mode"]; dimensions: 512 | 1024
    method: MemorySettings["method"]; results: number; budget: number
    keywordWeight: number; semanticWeight: number; adjacent: boolean
    autoSaveMs: number; editIdleMs: number; vectorIdleMs: number
    unloadMinutes: number; threads: number; viewpoint: Viewpoint; references: boolean
    idleAnalysis: boolean; finishAnalysis: boolean; analysisDelay: number; analysisBatch: number
  }
  health: {
    documents: number; chunks: number; embeddings: number; unvectorized: number; spoilerGated: number
    paused: boolean; hasLastError: boolean; failedCount: number; staleCount: number; pendingCount: number
    storage: StorageBreakdown
    failedJobs: { kind: string; status: HealthJob["status"]; tries: number; updated: number; hasError: boolean }[]
  }
  model: {
    state: ModelStatus["state"]; bytes: number; partial: number; verified: boolean; backend: string; threads: number
  }
  backupCount: number
  analysisSummary: Record<string, number>
}
export type MemoryItem = {
  id: string; kind: string; title: string; text: string; path: string; version: number
  from: number; to: number; status: string; origin: string; pinned: boolean; character: string
  chapter: number; scene: number; location: string; time: number; knownBy: string[]; reveal: number
  sourceHash?: string; reason?: string; updated?: number; details?: string; score?: number; methods?: string[]; parent?: string
}
export type MemorySearch = {
  q: string; kind?: string; character?: string; fromChapter?: number; toChapter?: number; scene?: number
  location?: string; path?: string; status?: string; activeOnly?: boolean; origin?: string; timeline?: string
  afterTime?:number; beforeTime?:number; version?:number; page?: number; task?: RetrievalTask; method?: MemorySettings["method"]; viewpoint?: Viewpoint; perspective?: string
}
export type ContextPart = {
  id: string; label: string; name: string; text: string; tokens: number; required: boolean
  path?: string; hash?: string; version?: number; reason: string; methods?: string[]; from?: number; to?: number; excluded?: boolean
}
export type ContextBundle = {
  stamp: string; thread: string; parts: ContextPart[]; tokens: number; budget: number; warnings: string[]
  trace: { path: string; hash: string }[]; task: RetrievalTask; viewpoint: Viewpoint; elapsed: number; scope: string
  requests:number; profile:string; currentHash:string; memoryRevision?:string; continuity?:string
}
export type ContextChoice = { omit?:string[]; task?:RetrievalTask; mode?:Viewpoint; character?:string; preview?:string;
  allowedForCharacter?:{path:string;hash:string}[]; baseHash?:string; liveActions?:{actor:"author"|"agent";action:string;position:number}[]; history?:HistoryTurn[]; allowBatch?:boolean; dirty?:boolean; cursor?:number; priorHash?:string; priorScope?:string }
export type HistoryTurn = {role:"user"|"assistant"; content:string}
export type LiveEdit = { path: string; hash: string; text: string; version: string; time: number }
export type SourceMap = { destination: string; line: number; lastLine: number; start: number; end: number;
  source: number; id: string; category: string; title: string; episode: number; continuation?: boolean }

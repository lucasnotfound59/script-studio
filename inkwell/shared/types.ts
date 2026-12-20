export type Mode = "novel" | "script"
export type Policy = "suggest" | "direct" | "advice"
export type GoogleRoute = "antigravity" | "gemini-app" | "antigravity-app"
export type Provider = "codex" | "custom" | GoogleRoute
export type Destination = CustomConfig | { route: GoogleRoute; model: string }
export type Transfer = { type: "handoff"; id: string; label: string; prompt: string; version: string }
export type GoogleStatus = { gemini: boolean; antigravity: boolean; cli: boolean; version: string; models: string[]; bundled: boolean; message: string }
export interface StudioOptions {
  name: string
  episodes?: number
  minutes?: number
  strict: boolean
}
export interface Project {
  id: string
  name: string
  directory: string
  files: string[]
  studio: boolean
  sample: boolean
  progress?: string
}
export interface DocumentData {
  path: string
  text: string
  hash: string
  revision?: string
  readOnly: boolean
}
export interface Snapshot {
  id: string
  created: number
  reason: string
}
export interface CustomConfig {
  base: string
  model: string
  key: string
}
export interface Selection { from: number; to: number }
export interface Frame {
  text: string
  version: string
  selection: Selection
}
export interface RawEdit {
  line: number
  original: string
  replacement: string
}
export interface Answer {
  version: string
  reply: string
  edits: RawEdit[]
}
export interface RequestBody extends Frame {
  context?: import("./memory.ts").ContextChoice
  project: string
  path: string
  mode: Mode
  policy: Policy
  prompt: string
  refs: string[]
  provider: Provider
  conversation: string
  role?: string
  gate?: string
  excerpts?: Record<string, import("./workbench.ts").Snippet>
  prior?: { role: "user" | "assistant"; content: string }[]
  custom?: CustomConfig
  google?: { confirmed: true; model: string }
}
export type StreamEvent = Transfer
  | { type: "status"; message: string }
  | { type: "context"; stage: string; docs: string[]; identity: string; bundle?: import("./memory.ts").ContextBundle }
  | { type: "preview"; reply: string; replacement: string }
  | { type: "result"; answer: Answer; deltas: number; model: string }
  | { type: "error"; message: string }
export type ReviewState = "pending" | "accepted" | "rejected" | "conflict" | "invalid" | "undone"
export interface Review extends RawEdit, Selection {
  id: string
  version: string
  state: ReviewState
  paragraphFrom: number
  paragraphTo: number
  note?: string
}
export interface ChatEntry {
  feedback?: { rating: "up" | "down"; tags: string[]; note: string; savedAt: number }
  sources?: {path:string;hash:string}[]
  contextWarnings?:string[]
  memoryProfile?:string
  memoryRevision?:string
  continuity?:string
  stale?:boolean
  currentHash?:string
  id: string
  prompt: string
  policy: Policy
  reply: string
  model?: string
  refs: string[]
  reviews: Review[]
  error?: boolean
  stopped?: boolean
  channel?: string
  stage?: string
  identity?: string
  role?: string
  sentAt?: number
  inFlight?: boolean
}
export const maxChars = 1_000_000
export const maxContext = 90_000
export const title = (path: string) => path.split("/").at(-1)!.replace(/\.(md|markdown)$/i, "")
export const hanCount = (text: string) => (text.match(/\p{Script=Han}/gu) || []).length

/** Types shared by the main process, the preload scripts and the renderer. */

/** One source file of a document, as `paper.open` lists it. */
export interface SourceFile {
  /** Path from the paper's folder, with forward slashes. */
  path: string
  /** 0 for the document itself, 1 for a file it includes, and so on. */
  depth: number
  /** The line of the include that pulls this file in. */
  include_line: number | null
}

/** A document that is rendered on its own: the manuscript, or the SI. */
export interface PaperDocument {
  path: string
  title: string
  files: SourceFile[]
}

/** The answer to the backend's `paper.open`. */
export interface PaperInfo {
  version: string
  repo: string
  name: string
  title: string
  work_dir: string
  documents: PaperDocument[]
  others: string[]
  python: string | null
  reviews_dir: string
  /** The scriptorium plugin for Claude Code, when the backend runs from a checkout that has it. */
  plugin_dir: string | null
  has_config: boolean
}

/** A round of a coauthor's comments, as `ledger.rounds` lists it. */
export interface ReviewRound {
  prefix: string
  reviewer: string
  round: number | null
  received: string | null
  source: string | null
  folder: string
  total: number
  counts: Record<string, number>
  /** Comments not yet closed: open, partly applied, or deferred. */
  open: number
}

export type CommentState = 'same' | 'moved' | 'edited' | 'gone' | 'anchored'

/** Where a comment's sentence is in the sources. */
export interface CommentPlace {
  file: string
  line: number
  state: CommentState | null
}

export interface TextChange {
  old: string
  new: string
  file?: string
  line?: number
}

export interface CommentLinks {
  duplicate_of?: string | null
  repeat_of?: string | null
  related?: string[]
  conflicts?: string[]
}

/** One reviewer comment, as `ledger.comments` gives it. */
export interface ReviewComment {
  id: string
  seq: number
  round: string
  reviewer: string
  author: string | null
  created: string | null
  page: number | null
  type: string | null
  comment: string | null
  quote: string | null
  context: string | null
  replies: { author?: string; text?: string; comment?: string }[] | null
  /** The picture of the page around the comment, as a path from the paper's folder. */
  crop: string | null
  crop_size: [number, number] | null
  kind: string | null
  status: string
  open: boolean
  response: string | null
  links: CommentLinks | null
  group: string | null
  proposal: TextChange | null
  suggestion: TextChange | null
  flags: string[] | null
  updated: string | null
  anchor: { file: string; line: number; text: string } | null
  /** Where the ledger last recorded the sentence. */
  where: CommentPlace | null
}

export const COMMENT_STATUSES = ['open', 'applied', 'partial', 'answered', 'declined', 'deferred', 'duplicate', 'noted'] as const

/** Where the sign-in to Google stands, from what is kept on this computer. */
export interface GoogleStatus {
  /** Google's client libraries are installed with the backend. */
  installed: boolean
  /** An OAuth client is saved, so signing in needs no file. */
  client: boolean
  signed_in: boolean
  account: string | null
}

export interface ReplyShare {
  /** A coauthor's initials, or the address itself. */
  who: string
  email: string | null
  role: string | null
  date: string | null
}

/** A round's diff PDF: the changes since the version the reviewer read, with each comment's ID in the margin. */
export interface ReplyDiff {
  /** The PDF, in the round's folder. */
  path: string
  built: string | null
  /** What has changed since it was built: the text, or only the statuses that colour its margin IDs. */
  behind: 'text' | 'status' | null
  /** It was built from edits that are not committed. */
  uncommitted: boolean
  /** Its link in Drive, once it has gone up with the Doc. */
  url: string | null
  /** The one in Drive is this build. */
  uploaded: boolean
}

/** One row of a reply's table: the comment it answers, and where the Doc says it is. */
export interface ReplyRow {
  /** The comment the row is for. */
  id: string
  /** Comments that repeat it, folded into the row. */
  also: string[]
  /** The page in the version the reviewer read, or "-". */
  page: string
  section: string
  /** Where the change is now, as the Doc cites it, or "-". */
  now: string
}

/** A reply within a comment thread in a Google Doc. */
export interface ReplyNote {
  id: string | null
  author: string
  /** Written by whoever is signed in to Google here. */
  mine: boolean
  content: string
  created: string | null
  /** A reply that closed the thread, or opened it again. */
  action: 'resolve' | 'reopen' | null
}

/** A comment someone made in a round's Google Doc, with its replies. */
export interface ReplyThread {
  id: string
  author: string
  mine: boolean
  content: string
  created: string | null
  resolved: boolean
  /** The words it was made on, if any. */
  quoted: string | null
  /** The comment whose row it is about; null when it is about the reply as a whole, or cannot be told. */
  about: string | null
  replies: ReplyNote[]
}

/** A round's reply as `reply.rounds` gives it: its Google Doc and how far along the answers are. */
export interface ReplyRound {
  prefix: string
  reviewer: string
  initials: string
  doc: { id: string; url: string | null } | null
  /** The round's diff PDF, once one is built. */
  diff: ReplyDiff | null
  /** The commit the reviewer read, shortened. Without it there is nothing to build a diff against. */
  base: string | null
  published: string | null
  /** The Doc no longer says what the ledger says. */
  stale: boolean
  shared: ReplyShare[]
  /** The table's rows, in the Doc's order. */
  rows: ReplyRow[]
  /** Comments the table has a row for (repeats are folded into the comment they repeat). */
  total: number
  unanswered: string[]
  open: string[]
}

/** Someone the paper knows an address for. */
export interface ReplyPerson {
  initials: string
  name: string | null
  email: string
}

export interface ReplyState {
  rounds: ReplyRound[]
  people: ReplyPerson[]
}

/** Someone who can open a Doc, as Google lists them. */
export interface ReplyAccess {
  email: string | null
  name: string | null
  role: string | null
  type: string | null
}

export const SHARE_ROLES = ['commenter', 'reader', 'writer'] as const
export type ShareRole = (typeof SHARE_ROLES)[number]

/** Trouble the app deals with itself: signing in again, waiting for the network, a Doc deleted in Drive. */
export type TroubleKind = 'sign-in' | 'offline' | 'gone'

/** What a backend call came to, for callers that act on the kind of failure. */
export type BackendAnswer<T> = { ok: true; result: T } | { ok: false; message: string; kind: TroubleKind | null }

// ---------------------------------------------------------------------------
// The assistant in the window
// ---------------------------------------------------------------------------

/** Who the author can talk to in the window. Each runs through that maker's own
 * command-line agent, signed in by the author, so it is paid for by the plan they
 * already have: the app never sees or keeps that sign-in. */
export type AssistantId = 'claude' | 'chatgpt' | 'gemini' | 'local'

export const ASSISTANT_IDS: readonly AssistantId[] = ['claude', 'chatgpt', 'gemini', 'local']

/** Whether an Anthropic API key is kept on this computer. The key itself never leaves the main process. */
export interface KeyStatus {
  present: boolean
  /** Its last four characters, to tell one key from another. */
  hint: string | null
}

/** One setting of how long a model thinks before it answers. */
export interface EffortLevel {
  /** As the assistant's own program names it: low, medium, high, xhigh, max. */
  value: string
  /** What the maker says of it, when it says anything. */
  description: string
}

export interface ChatModel {
  value: string
  name: string
  description: string
  /** The full model id a short name such as "opus" stands for, when the session says. */
  resolved: string | null
  /** The effort levels it offers, least first; none when it has no such setting. */
  efforts: EffortLevel[]
  /** The level it uses when the author has not chosen one. */
  defaultEffort: string | null
}

/** Where an assistant stands on this computer. */
export type AssistantState =
  /** Not looked at yet. */
  | 'unknown'
  | 'ready'
  /** Its program is here, but nobody is signed in to it. */
  | 'signed-out'
  /** Its program is not installed (or, for local models, not running). */
  | 'missing'

export interface AssistantInfo {
  id: AssistantId
  /** "Claude", "ChatGPT", "Gemini", "On this Mac". */
  name: string
  /** The program that does the work: "Claude Code", "Codex", "Gemini CLI", "Ollama". */
  engine: string
  state: AssistantState
  /** What it runs on, to finish the sentence "It runs on ...": "your Claude Max plan". */
  account: string | null
  /** What to do when it is not ready. */
  help: string | null
  /** The models known so far; the list is filled in when the assistant is first looked at or started. */
  models: ChatModel[]
  /** The author's choice of model; null for the assistant's own default. */
  model: string | null
  /** The author's choice of effort; null for the model's own. */
  effort: string | null
  /** The last chat with it about this paper, if it can be continued. */
  last: { sessionId: string; at: string } | null
}

/** How Claude signs in: with the plan Claude Code is signed in to on this computer, or with an API key kept by the app. */
export type ClaudeAuth = 'plan' | 'key'

/** A part of what the assistant said: words, or a tool it used. */
export type ChatBlock =
  | { kind: 'text'; text: string }
  | { kind: 'tool'; id: string; name: string; input: Record<string, unknown> }

/** One question the assistant puts to the author, with the choices it offers. */
export interface ChatQuestion {
  question: string
  header: string
  options: { label: string; description: string }[]
  multiSelect: boolean
}

/** A file as it is and as the assistant wants it, for showing what an edit would change. */
export interface EditPreview {
  /** Path from the paper's folder, or absolute for a file outside it. */
  path: string
  before: string
  after: string
  /** The file does not exist yet. */
  created: boolean
}

/** Something the assistant needs the author's say on before it goes on. */
export type ChatAsk =
  | {
      kind: 'tool'
      tool: string
      /** The tool call this is about, as the chat knows it. */
      toolId: string
      /** The sentence the assistant's own program would show, when it gives one. */
      title: string | null
      input: Record<string, unknown>
      /** "Allow for the rest of this chat" can be offered. */
      canAlways: boolean
      /** The files it would change, each as it is and as it would be. The first is the one shown in the editor. */
      edits: EditPreview[]
    }
  | { kind: 'question'; toolId: string; questions: ChatQuestion[] }

/** The author's say: go ahead (once, or for the rest of the chat), don't (with why), or the answers to questions. */
export type ChatAnswer = { allow: 'once' | 'always' } | { deny: string } | { answers: Record<string, string> }

export type ChatPhase = 'off' | 'starting' | 'idle' | 'running'

/** What the main process tells the window about the chat, in the order it happens. */
export type ChatEvent =
  | { type: 'phase'; phase: ChatPhase; error?: string }
  | { type: 'init'; sessionId: string; model: string; skills: string[]; plugins: string[] }
  /** More words of the answer under way. */
  | { type: 'delta'; text: string }
  | { type: 'assistant'; id: string; blocks: ChatBlock[] }
  | { type: 'tool-result'; toolId: string; ok: boolean; text: string }
  | { type: 'ask'; id: string; ask: ChatAsk }
  /** A question that was withdrawn before it was answered (the turn was stopped). */
  | { type: 'ask-closed'; id: string }
  | { type: 'result'; ok: boolean; costUsd: number; seconds: number; error?: string; stopped?: boolean }

/** What the window knows before any chat: who can be talked to, who is chosen, and how Claude signs in. */
export interface ChatStatus {
  current: AssistantId
  assistants: AssistantInfo[]
  claudeAuth: ClaudeAuth
  key: KeyStatus
}

/** An earlier message of a chat that is being continued. */
export interface ChatPast {
  role: 'user' | 'assistant'
  text: string
}

/** What an assistant can ask the window through its `app` tools. */
export type AppToolName = 'editor_state' | 'open_location' | 'show_comment' | 'refresh_preview'

export type RenderFormat = 'html' | 'pdf'
export type RenderStatus = 'idle' | 'queued' | 'rendering' | 'ok' | 'failed'

export interface RenderJob {
  doc: string
  format: RenderFormat
}

/** Where one document stands in one format. A failed render keeps the last good output. */
export interface RenderState extends RenderJob {
  status: RenderStatus
  /** How long the last finished render took. */
  seconds?: number
  exitCode?: number | null
  finishedAt?: number
  /** Absolute path of the last good output. */
  output?: string
  /** Goes up by one with every good render, so a viewer knows to reload. */
  outputVersion: number
  /** The end of the log of a failed render. */
  error?: string
}

export interface BackendStatus {
  state: 'starting' | 'ready' | 'down'
  version?: string
  error?: string
}

export interface FileChange {
  path: string
  exists: boolean
}

export interface FileContent {
  text: string
  mtimeMs: number
}

export interface Layout {
  sidebarWidth: number
  dockWidth: number
  marginWidth: number
  sidebarOpen: boolean
  dockOpen: boolean
  marginOpen: boolean
  logOpen: boolean
  /** What the right pane shows: the rendered paper, the reply to a round, or the chat with the assistant. */
  dockTab: 'paper' | 'reply' | 'chat'
}

export interface PaperMemory {
  open: string[]
  active: string | null
  previewDoc: string | null
}

export interface Settings {
  /** The command that starts the backend; `serve --paper <folder>` is added to it. */
  backendCommand: string
  recent: string[]
  layout: Layout
  papers: Record<string, PaperMemory>
  /** Bring a round's Google Doc up to date whenever its answers change. */
  replyAuto: boolean
  /** Who the author talks to in the window. */
  assistant: AssistantId
  /** The model and the effort chosen for each assistant; null leaves it to the assistant's own default. */
  choices: Record<AssistantId, { model: string | null; effort: string | null }>
  /** How Claude signs in. Null until chosen: the plan if Claude Code is signed in to one, otherwise a saved key. */
  claudeAuth: ClaudeAuth | null
  /** The last chat about each paper with each assistant, to go back to. */
  chats: Record<string, Partial<Record<AssistantId, { sessionId: string; at: string }>>>
}

export interface InitialState {
  /** The paper to open at launch, if any. */
  paper: string | null
  /** file:// URL of the preload script the preview runs. */
  previewPreload: string
  settings: Settings
}

export type MenuAction =
  | 'open-paper'
  | 'save'
  | 'save-all'
  | 'close-tab'
  | 'quick-open'
  | 'toggle-sidebar'
  | 'toggle-dock'
  | 'toggle-margin'
  | 'toggle-log'
  | 'locate-comments'
  | 'show-reply'
  | 'update-reply'
  | 'build-diff'
  | 'show-chat'
  | 'new-chat'
  | 'render-html'
  | 'render-pdf'
  | 'save-all-and-close'

export const renderKey = (job: RenderJob): string => `${job.doc}:${job.format}`

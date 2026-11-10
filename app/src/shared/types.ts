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
  /** What the right pane shows: the rendered paper, or the reply to a round. */
  dockTab: 'paper' | 'reply'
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
  | 'render-html'
  | 'render-pdf'
  | 'save-all-and-close'

export const renderKey = (job: RenderJob): string => `${job.doc}:${job.format}`

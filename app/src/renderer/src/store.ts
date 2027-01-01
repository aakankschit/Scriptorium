import { create } from 'zustand'
import { EMPTY_CHAT, type ChatState } from './lib/transcript'
import type { DraftChat } from './draftChats'
import type { ReviewRun } from './reviewRuns'
import type { WorkflowRun } from './lib/workflow'
import type { ExportState } from './formats'
import type { JournalsState } from './journals'
import type { NewPaperState } from './newPaper'
import type { CiteState, ReferencesState } from './references'
import type { ConflictViewState, GetLatestState, OpenFromGitHubState, SyncCheckState } from './lib/sync'
import type {
  AgentList,
  BackendStatus,
  ChangeCandidate,
  LocatedChange,
  ChangeState,
  ChatAbout,
  ChatStatus,
  CommentDraft,
  CommentTemplate,
  CheckReport,
  CommentPlace,
  CompareTarget,
  DoctorReport,
  EnvList,
  GitHubPeople,
  GitHubStatus,
  GoogleStatus,
  HistoryStatus,
  Layer,
  Layout,
  Overlap,
  PaperFormat,
  PaperInfo,
  PythonEnv,
  RefIndex,
  RemoteStatus,
  RenderJob,
  RenderFormat,
  RenderState,
  ReplyPerson,
  ReplyRound,
  ReplyThread,
  RestoreResult,
  ReviewComment,
  ReviewRound,
  Settings,
  SubmitPreview,
  SubmitResult,
  TimelineEntry,
  Touched,
  TroubleKind,
  TurnDone,
  UndoResult,
  ZoteroStatus,
} from '@shared/types'

/** A comment being written: the selected words, and what is said about them. `key` is set when a draft is being edited. */
export interface Composer {
  key: string | null
  file: string
  line: number
  end_line: number
  quote: string
  context: string
  comment: string
  template: CommentTemplate
  detail: string
  /** The box to suggest a change is open. */
  suggesting: boolean
  replacement: string
  assignees: string[]
  busy: boolean
  error: string | null
}

/** The submit window: which drafts are ticked and what the backend said it would do about them. */
export interface SubmitState {
  phase: 'review' | 'busy' | 'done'
  picked: Record<string, boolean>
  preview: SubmitPreview | null
  previewing: boolean
  /** Why the preview could not be made (signed out, not on GitHub, offline). */
  blocked: string | null
  acknowledged: boolean
  result: SubmitResult | null
  error: string | null
}

/** A status change that would reach GitHub, waiting for the person to say yes or no. */
export interface PostAsk {
  comment: string
  status: string
  slug: string | null
  words: string[]
  always: boolean
}

/** The sign-in to GitHub. */
export interface GitHubSignIn {
  phase: 'idle' | 'starting' | 'waiting' | 'failed'
  code: string | null
  url: string | null
  why: string | null
}

/** Signing out of GitHub: asking first, then working. `note` is what to say afterwards (another account may show). */
export interface GitHubSignOut {
  phase: 'idle' | 'asking' | 'working' | 'failed'
  why: string | null
  note: string | null
}

/** Reading the issues from GitHub. `why` is what went wrong, when something did. */
export interface IssueSyncState {
  busy: boolean
  at: number | null
  why: string | null
}

export type Phase = 'loading' | 'welcome' | 'opening' | 'ready'

export interface Cursor {
  line: number
  column: number
}

export interface PdfComparison {
  rev: string
  label: string
  status: 'building' | 'ready' | 'same' | 'failed'
  version: number
  stale: boolean
  pdf?: string
  error?: string
}

export interface AppState {
  phase: Phase
  platform: NodeJS.Platform
  /** Why the last attempt to open a paper failed. */
  openError: string | null
  info: PaperInfo | null
  /** Names only, kept separate from the sources read into editor buffers. */
  dataFiles: { repo: string; paths: string[] } | null
  appVersion: string
  backend: BackendStatus
  settings: Settings | null
  previewPreload: string
  /** Each source file's text as it is on disk. */
  texts: Record<string, string>
  /** The text of files with unsaved edits, refreshed as the user pauses. */
  drafts: Record<string, string>
  tabs: string[]
  active: string | null
  dirty: Record<string, boolean>
  /** Files that changed on disk while they had unsaved edits here. */
  conflicts: Record<string, boolean>
  renders: Record<string, RenderState>
  logs: Record<string, string>
  previewDoc: string | null
  previewFormat: RenderFormat
  syncScroll: boolean
  /** When each document's sources were last saved, to tell a PDF is behind. */
  savedAt: Record<string, number>
  cursor: Cursor | null
  sendView: 'send' | 'status' | null
  sendTo: string | null
  importReviewer: { initials: string; name: string } | null
  templateOpen: boolean
  importReviewOpen: boolean
  rounds: ReviewRound[]
  comments: ReviewComment[]
  /** Where each comment's sentence is now, following the editor's unsaved text. */
  places: Record<string, CommentPlace>
  selectedComment: string | null
  /** True only while a comment the user opened is on display. */
  commentReveal: boolean
  issuesMinimized: boolean
  responseDrafts: Record<string, string>
  commentFilter: CommentFilter
  /** Comments made here and not yet sent to GitHub, as the backend keeps them. */
  commentDrafts: CommentDraft[]
  /** The comment being written, if any. */
  composer: Composer | null
  /** The submit window, while it is open. */
  submitting: SubmitState | null
  /** A status change waiting for the person to say whether it goes to GitHub. */
  postAsk: PostAsk | null
  /** Who is signed in to GitHub and what the paper's repository is; null until asked. */
  github: GitHubStatus | null
  /** Who can be given an issue, and which coauthor is which login; null until asked. */
  githubPeople: GitHubPeople | null
  githubSignIn: GitHubSignIn
  githubSignOut: GitHubSignOut
  /** The GitHub window is showing. */
  githubOpen: boolean
  issueSync: IssueSyncState
  /** The comments whose change is being sent to GitHub now. */
  issuePosting: string[]
  /** The sign-in to Google; null until the backend has said. */
  google: GoogleStatus | null
  /** A sign-in is under way in the browser. */
  googleBusy: boolean
  /** Each round's reply: its Google Doc and how far along the answers are. */
  replies: ReplyRound[]
  people: ReplyPerson[]
  /** The round the Reply pane shows. */
  replyRound: string | null
  /** Where bringing each round's Doc up to date stands. */
  replySync: Record<string, ReplySync>
  /** Each round's Doc as last fetched from Google, saved as a page. */
  replyViews: Record<string, ReplyView>
  /** The comments people have made in each round's Doc, as last read from Google. */
  replyThreads: Record<string, ReplyThreads>
  /** What the Reply pane shows of the round: the responses, to write; its Doc as Google has it; or its diff PDF. */
  replyShow: ReplyShow
  /** Rounds whose diff is being built, with when the build began. */
  replyDiffing: Record<string, number>
  /** Why each round's last diff build failed. */
  replyDiffErrors: Record<string, string>
  shareOpen: boolean
  /** Who can be talked to, who is chosen, and how each is signed in; null until the main process has said. */
  assist: ChatStatus | null
  /** Available Scriptorium writing agents and reusable rulesets for this paper. */
  agents: AgentList | null
  /** The Manage Agents & Writing Rules dialog is open. */
  agentsDialogOpen: boolean
  draftChats: DraftChat[]
  chatView: string
  /** Temporary full-window view for a pair of conversations. */
  expandPair: boolean
  chatSaveProblem: string | null
  applyingDraft: string | null
  reviewRuns: ReviewRun[]
  runsOpen: boolean
  /** Deterministic check findings keyed by `TurnDone.turn` id. */
  turnChecks: Record<string, CheckReport>
  /** Active multi-step writing workflow run, if any. */
  workflow: WorkflowRun | null
  /** The chat with the assistant about this paper. */
  chat: ChatState
  /** Messages typed while Claude was at work, sent one by one as its turns end. */
  chatQueue: { text: string; about: ChatAbout }[]
  /** What is in the message box. */
  chatDraft: string
  chatWithContext: boolean
  /** The review comment the next message is about, when a card's button asked for that. */
  chatComment: string | null
  chatSettingsOpen: boolean
  /** The paper's Python: as its files describe it at first, then as it answered when run. */
  env: PythonEnv | null
  /** The interpreter is being run, to see what it has. */
  envChecking: boolean
  /** Why the environment could not be checked or changed, when it could not. */
  envError: string | null
  /** The environments found on this computer; null until the dialog has asked. */
  envList: EnvList | null
  /** The setting being written (a row was chosen), until the backend has answered. */
  envChoosing: string | null
  /** The Python environment dialog is showing. */
  envOpen: boolean
  /** The formats the paper can be typeset in, as the backend lists them; empty until it has. */
  formats: PaperFormat[]
  /** The format the PDF is set in: an id from `formats`, the paper's own to begin with. */
  pdfStyle: string
  /** The Export Submission window, while it is open. */
  exporting: ExportState | null
  /** The Journals window, while it is open. */
  journals: JournalsState | null
  /** The New Paper window, while it is open. */
  newPaper: NewPaperState | null
  initOpen: boolean
  /** What a command run for the author has printed (the fix for the paper's Python); null when there is none to show. */
  taskLog: string | null
  taskRunning: boolean
  /** What `scriptorium doctor` found; null until it has run. */
  doctor: DoctorReport | null
  doctorChecking: boolean
  /** The list of doctor's findings is showing. */
  checksOpen: boolean
  /** The paper's references as its .bib files have them (`refs.list`); null until read, or when they
   * could not be. Zotero has no part in it. */
  refs: RefIndex | null
  /** The backend has no `refs.list`: it is older than the app. Said only in the palette and the dialog. */
  refsOld: boolean
  /** Why the references could not be read, when they could not. */
  refsError: string | null
  /** Where Zotero stands (`zotero.status`); null until the palette or the References dialog has asked. */
  zotero: ZoteroStatus | null
  zoteroChecking: boolean
  /** How many citations of the active file the paper's references do not have, spelled so. */
  citeUnknown: number
  /** The citation palette, while it is open. */
  cite: CiteState | null
  /** The References dialog, while it is open. */
  references: ReferencesState | null
  /** An edit Claude has asked to make, shown in the editor in place of the file: which ask, which file. */
  proposal: { askId: string; path: string } | null
  /** Where the paper stands against its last commit; null until the backend has said. */
  history: HistoryStatus | null
  /** For each comment with a recorded change: whether it still stands, and what replaced it. */
  changeStates: Record<string, ChangeState>
  editVisit: { comment: string; change: LocatedChange } | null
  /** The passages more than one comment has to do with. */
  overlaps: Overlap[]
  /** The version the editor compares every file with, and how to name it; null shows the files plain. */
  compare: { rev: string; label: string } | null
  /** For an edit the assistant is asking to make: the comments whose changes it would rewrite. */
  touched: Record<string, Touched[]>
  /** A comment is being marked applied: the changes it can be tied to, and which are ticked. */
  applying: { comment: string; candidates: ChangeCandidate[]; picked: Record<string, boolean>; busy: boolean } | null
  /** A turn is about to be taken back: what would happen to each file. */
  undoing: { turn: TurnDone; plan: UndoResult; busy: boolean } | null
  /** The list of what has changed since the last commit is showing. */
  changesOpen: boolean
  /** The assistant's latest turns that changed files, as the paper's checkpoints have them: a turn stays undoable after its chat is gone. */
  turns: TurnDone[]
  /** Where the branch stands against its remote: what is not pushed, when the last version was saved. */
  remote: RemoteStatus | null
  /** The Save a Version dialog, while it is open. */
  saving: { message: string; picked: Record<string, boolean>; name: string; busy: boolean; error: string | null; errorKind?: string | null } | null
  /** The Push dialog, while it is open. */
  pushing: { busy: boolean; checking: boolean; error: string | null; errorKind?: string | null } | null
  /** Getting coauthors' versions: the Get the Latest window, while it is open. */
  getLatest: GetLatestState | null
  /** A merge that is not finished: its window (the question on opening, then the files to decide); null when none is showing. */
  conflictView: ConflictViewState | null
  /** The paper is in the middle of a merge: Save a Version and Push Versions wait for it. */
  merging: boolean
  /** Looking for coauthors' versions in the background (the `↓ n` item in the status bar). */
  syncCheck: SyncCheckState
  /** The Open from GitHub window, while it is open. */
  openFromGitHub: OpenFromGitHubState | null
  /** The paper's history, newest first, for the whole paper or the file in front. */
  timeline: TimelineEntry[]
  timelineLoading: boolean
  timelineError: string | null
  timelineLimit: number
  timelineScope: 'paper' | 'file'
  /** The History section of the sidebar is open: its list is kept up to date. */
  historyOpen: boolean
  /** This whole-paper PDF is separate from the per-document HTML and PDF render jobs. */
  showPdfDiff: boolean
  pdfDiff: PdfComparison | null
  /** The Compare With dialog, while it is open: what the editor can be compared with. */
  picking: { targets: CompareTarget[]; loading: boolean } | null
  /** The whole paper is about to be put back as it was at a version: what would happen to each file. */
  restoring: { rev: string; label: string; plan: RestoreResult; busy: boolean } | null
  /** A passage's states, oldest first, while they are shown. */
  layers: { comment: string; layers: Layer[]; loading: boolean; error: string | null } | null
  setupOpen: boolean
  quickOpen: boolean
  layout: Layout
  notice: string | null
  /** Whether the notice reports a failure or just says what was done. */
  noticeTone: 'error' | 'info'
}

export interface ReplySync {
  phase: 'waiting' | 'updating' | 'failed'
  error?: string
  kind?: TroubleKind | null
}

export type ReplyShow = 'edit' | 'doc' | 'diff'

export interface ReplyThreads {
  list: ReplyThread[]
  loading: boolean
  error?: string
  /** When they were last read from Google. */
  at: number
}

export interface ReplyView {
  path?: string
  /** Goes up with every fetch, so the viewer reloads. */
  version: number
  loading: boolean
  error?: string
}

export interface CommentFilter {
  /** A round's prefix, or null for every round. */
  round: string | null
  /** Only comments not yet closed, or all of them. */
  status: 'open' | 'all'
  /** Only the issues assigned to this GitHub login; absent or null for every comment. */
  assignee?: string | null
}

export const DEFAULT_LAYOUT: Layout = {
  sidebarWidth: 220,
  dockWidth: 440,
  marginWidth: 280,
  chatWidth: 340,
  sidebarOpen: true,
  dockOpen: true,
  marginOpen: true,
  chatOpen: true,
  logOpen: false,
  dockTab: 'paper',
}

export const useStore = create<AppState>(() => ({
  phase: 'loading',
  platform: 'darwin',
  openError: null,
  info: null,
  dataFiles: null,
  appVersion: '',
  backend: { state: 'starting' },
  settings: null,
  previewPreload: '',
  texts: {},
  drafts: {},
  tabs: [],
  active: null,
  dirty: {},
  conflicts: {},
  renders: {},
  logs: {},
  previewDoc: null,
  previewFormat: 'html',
  syncScroll: true,
  savedAt: {},
  cursor: null,
  sendView: null, sendTo: null, importReviewer: null,
  templateOpen: false,
  importReviewOpen: false,
  rounds: [],
  comments: [],
  places: {},
  selectedComment: null,
  commentReveal: false,
  issuesMinimized: false,
  responseDrafts: {},
  commentFilter: { round: null, status: 'open' },
  commentDrafts: [],
  composer: null,
  submitting: null,
  postAsk: null,
  github: null,
  githubPeople: null,
  githubSignIn: { phase: 'idle', code: null, url: null, why: null },
  githubSignOut: { phase: 'idle', why: null, note: null },
  githubOpen: false,
  issueSync: { busy: false, at: null, why: null },
  issuePosting: [],
  google: null,
  googleBusy: false,
  replies: [],
  people: [],
  replyRound: null,
  replySync: {},
  replyViews: {},
  replyThreads: {},
  replyShow: 'edit',
  replyDiffing: {},
  replyDiffErrors: {},
  shareOpen: false,
  assist: null,
  agents: null,
  agentsDialogOpen: false,
  draftChats: [],
  chatView: 'paper',
  expandPair: false,
  chatSaveProblem: null,
  applyingDraft: null,
  reviewRuns: [],
  runsOpen: false,
  turnChecks: {},
  workflow: null,
  chat: EMPTY_CHAT,
  chatQueue: [],
  chatDraft: '',
  chatWithContext: true,
  chatComment: null,
  chatSettingsOpen: false,
  env: null,
  envChecking: false,
  envError: null,
  envList: null,
  envChoosing: null,
  envOpen: false,
  formats: [],
  pdfStyle: 'preprint',
  exporting: null,
  journals: null,
  newPaper: null,
  initOpen: false,
  taskLog: null,
  taskRunning: false,
  doctor: null,
  doctorChecking: false,
  checksOpen: false,
  refs: null,
  refsOld: false,
  refsError: null,
  zotero: null,
  zoteroChecking: false,
  citeUnknown: 0,
  cite: null,
  references: null,
  proposal: null,
  history: null,
  changeStates: {},
  editVisit: null,
  overlaps: [],
  compare: null,
  touched: {},
  applying: null,
  undoing: null,
  changesOpen: false,
  turns: [],
  remote: null,
  saving: null,
  pushing: null,
  getLatest: null,
  conflictView: null,
  merging: false,
  syncCheck: { busy: false, at: null, why: null },
  openFromGitHub: null,
  timeline: [],
  timelineLoading: false,
  timelineError: null,
  timelineLimit: 80,
  timelineScope: 'paper',
  historyOpen: false,
  showPdfDiff: false,
  pdfDiff: null,
  picking: null,
  restoring: null,
  layers: null,
  setupOpen: false,
  quickOpen: false,
  layout: DEFAULT_LAYOUT,
  notice: null,
  noticeTone: 'error',
}))

export const get = useStore.getState
export const set = useStore.setState

/** Only explicitly expanding a pair covers the editor. */
export function chatsCoverPaper(s: AppState): boolean {
  return s.layout.chatOpen && s.chatView === 'all' && s.expandPair
}

/** A larger grid borrows the preview's space without changing its saved visibility. */
export function multiChatGrid(s: AppState): boolean {
  return s.layout.chatOpen && s.chatView === 'all' && s.draftChats.length > 1
}

export function dockVisible(s: AppState): boolean {
  return s.layout.dockOpen && !multiChatGrid(s) && !chatsCoverPaper(s)
}

/** What the pane is showing, as a render job: the document, the format, and for a PDF the journal format it is set in. */
export function previewJob(state: Pick<AppState, 'previewDoc' | 'previewFormat' | 'pdfStyle'>, format: RenderFormat = state.previewFormat): RenderJob | null {
  if (!state.previewDoc) return null
  return format === 'pdf' ? { doc: state.previewDoc, format, style: state.pdfStyle } : { doc: state.previewDoc, format }
}

/** The document (manuscript or SI) that a file belongs to. */
export function documentOf(info: PaperInfo | null, path: string | null) {
  if (!info || !path) return undefined
  return info.documents.find((d) => d.files.some((f) => f.path === path))
}

/** Every file the sidebar lists, documents first. */
export function allFiles(info: PaperInfo | null): string[] {
  if (!info) return []
  return [...info.documents.flatMap((d) => d.files.map((f) => f.path)), ...info.others]
}

/** Where a comment is now: as last worked out from the editor's text, else as the ledger has it. */
export function placeOf(state: Pick<AppState, 'places'>, comment: ReviewComment): CommentPlace | null {
  return state.places[comment.id] ?? comment.where
}

export function passesFilter(comment: ReviewComment, filter: CommentFilter): boolean {
  if (filter.round && comment.round !== filter.round) return false
  if (filter.assignee && !comment.issue?.assignees.some((a) => a.toLowerCase() === filter.assignee!.toLowerCase())) return false
  // a change that has not reached GitHub stays in view: its card is where it is sent from
  return filter.status === 'all' || comment.open || !!comment.issue?.pending
}

/** What the right pane shows. A paper with no rounds of comments has nothing to reply to. */
export function dockTab(state: Pick<AppState, 'layout' | 'rounds'>): 'paper' | 'reply' {
  return state.layout.dockTab === 'reply' && !hasReplyRounds(state.rounds) ? 'paper' : state.layout.dockTab
}

/** Whether any round can be replied to. The round of GitHub issues is answered on GitHub, and has no reply document. */
export function hasReplyRounds(rounds: readonly { source: string | null }[]): boolean {
  return rounds.some((r) => r.source !== 'github')
}

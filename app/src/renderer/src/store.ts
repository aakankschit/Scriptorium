import { create } from 'zustand'
import type {
  BackendStatus,
  CommentPlace,
  GoogleStatus,
  Layout,
  PaperInfo,
  RenderFormat,
  RenderState,
  ReplyPerson,
  ReplyRound,
  ReviewComment,
  ReviewRound,
  Settings,
  TroubleKind,
} from '@shared/types'

export type Phase = 'loading' | 'welcome' | 'opening' | 'ready'

export interface Cursor {
  line: number
  column: number
}

export interface AppState {
  phase: Phase
  /** Why the last attempt to open a paper failed. */
  openError: string | null
  info: PaperInfo | null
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
  rounds: ReviewRound[]
  comments: ReviewComment[]
  /** Where each comment's sentence is now, following the editor's unsaved text. */
  places: Record<string, CommentPlace>
  selectedComment: string | null
  commentFilter: CommentFilter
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
  /** What the Reply pane shows of the round: the table in its Doc, or its diff PDF. */
  replyShow: 'table' | 'diff'
  /** Rounds whose diff is being built, with when the build began. */
  replyDiffing: Record<string, number>
  /** Why each round's last diff build failed. */
  replyDiffErrors: Record<string, string>
  shareOpen: boolean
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
}

export const DEFAULT_LAYOUT: Layout = {
  sidebarWidth: 240,
  dockWidth: 520,
  marginWidth: 290,
  sidebarOpen: true,
  dockOpen: true,
  marginOpen: true,
  logOpen: false,
  dockTab: 'paper',
}

export const useStore = create<AppState>(() => ({
  phase: 'loading',
  openError: null,
  info: null,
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
  rounds: [],
  comments: [],
  places: {},
  selectedComment: null,
  commentFilter: { round: null, status: 'open' },
  google: null,
  googleBusy: false,
  replies: [],
  people: [],
  replyRound: null,
  replySync: {},
  replyViews: {},
  replyShow: 'table',
  replyDiffing: {},
  replyDiffErrors: {},
  shareOpen: false,
  quickOpen: false,
  layout: DEFAULT_LAYOUT,
  notice: null,
  noticeTone: 'error',
}))

export const get = useStore.getState
export const set = useStore.setState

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
  return filter.status === 'all' || comment.open
}

/** What the right pane shows. A paper with no rounds of comments has nothing to reply to. */
export function dockTab(state: Pick<AppState, 'layout' | 'rounds'>): 'paper' | 'reply' {
  return state.rounds.length > 0 ? state.layout.dockTab : 'paper'
}

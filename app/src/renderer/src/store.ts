import { create } from 'zustand'
import type { BackendStatus, Layout, PaperInfo, RenderFormat, RenderState, Settings } from '@shared/types'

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
  quickOpen: boolean
  layout: Layout
  notice: string | null
}

export const DEFAULT_LAYOUT: Layout = {
  sidebarWidth: 240,
  dockWidth: 520,
  sidebarOpen: true,
  dockOpen: true,
  logOpen: false,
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
  quickOpen: false,
  layout: DEFAULT_LAYOUT,
  notice: null,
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

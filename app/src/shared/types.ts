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
  sidebarOpen: boolean
  dockOpen: boolean
  logOpen: boolean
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
  | 'toggle-log'
  | 'render-html'
  | 'render-pdf'
  | 'save-all-and-close'

export const renderKey = (job: RenderJob): string => `${job.doc}:${job.format}`

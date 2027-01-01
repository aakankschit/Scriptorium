/** What the app does: opening papers and files, saving, rendering. The
 * components call these; the state they change is in the store. */

import { renderKey, type FileChange, type Layout, type MenuAction, type PaperInfo, type RenderFormat } from '@shared/types'
import { listenToChat, loadAgents, newChat, showChat, toggleChat } from './chat'
import { restoreWorkspace } from './chatWorkspace'
import { editor } from './editor/controller'
import { refreshThumbs, resetFigures, runCellAtCursor } from './figures'
import { listenToExport, loadFormats, openExport } from './formats'
import { commentOnSelection, listenToGitHub, loadDrafts, openSubmit, resetIssues, syncIssues } from './issues'
import { openJournals } from './journals'
import { listenToNewPaper, openNewPaper } from './newPaper'
import { checkPaperSoon, environmentDescribed, loadEnvironment, lookOnReturn, openChecks, openPython } from './python'
import { buildDiff, resetReply, showReply, updateNow } from './reply'
import { listenToReferences, openCitePalette, openReferences, refreshFromZotero, reloadRefsSoon, resetReferences } from './references'
import { isLedgerFile, loadReviews, locateComments, reloadReviewsSoon, scheduleRelocate, toggleComments } from './reviews'
import { allFiles, chatsCoverPaper, DEFAULT_LAYOUT, dockVisible, documentOf, get, hasReplyRounds, multiChatGrid, previewJob, set } from './store'
import { unwrapped } from './lib/errors'

const api = window.api
let stopListening: (() => void)[] = []
let noticeTimer: ReturnType<typeof setTimeout> | undefined
let rememberTimer: ReturnType<typeof setTimeout> | undefined
let draftTimer: ReturnType<typeof setTimeout> | undefined

import { compareOpened, loadHistory, refreshHistorySoon, showChanges, toggleCompareWithLast } from './history'
import { openPicker, openPush, openSave, showHistory } from './versions'
import { checkIncoming, openGetLatest, resetSync, startSync } from './sync'
import { listenToCloneLog, openFromGitHub } from './openFromGitHub'

function message(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e)
  // Electron wraps errors from the main process in its own preamble
  return unwrapped(text)
}

/** Say something in the status bar for a few seconds: a failure, or (`info`) what was just done. */
export function notify(text: string, tone: 'error' | 'info' = 'error'): void {
  set({ notice: text, noticeTone: tone })
  clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => set({ notice: null }), 6000)
}

// ---------------------------------------------------------------------------
// Starting up
// ---------------------------------------------------------------------------

export async function boot(): Promise<void> {
  const initial = await api.initial()
  const platform = (initial as { platform?: NodeJS.Platform }).platform ?? 'darwin'
  set({
    platform,
    appVersion: initial.appVersion,
    settings: initial.settings,
    previewPreload: initial.previewPreload,
    layout: { ...DEFAULT_LAYOUT, ...initial.settings.layout },
  })
  document.documentElement.dataset.platform = platform
  stopListening.forEach((stop) => stop())
  stopListening = [
    api.onInfo((info) => void onInfo(info)),
    api.onDataFiles((repo, paths) => set({ dataFiles: { repo, paths } })),
    api.onChanges((changes) => void onChanges(changes)),
    api.onRenderState((state) => {
      set((s) => ({ renders: { ...s.renders, [renderKey(state)]: state } }))
      // a render runs the figure cells, which write the figure files again
      if (state.status === 'ok') refreshThumbs()
    }),
    api.onRenderLog((key, text, fresh) =>
      set((s) => ({ logs: { ...s.logs, [key]: ((fresh ? '' : (s.logs[key] ?? '')) + text).slice(-400_000) } })),
    ),
    api.onBackend((backend) => set({ backend })),
    api.onTaskLog((text, fresh) => set((s) => ({ taskLog: ((fresh ? '' : (s.taskLog ?? '')) + text).slice(-200_000) }))),
    api.onMenu((action) => void onMenu(action)),
    editor.onChange((path) => onEdit(path)),
    ...listenToChat(),
    onWindowFocus(lookOnReturn),
    // a commit made in a terminal changes what "since the last commit" means, and no file here says so
    onWindowFocus(() => get().phase === 'ready' && refreshHistorySoon(200)),
    listenToNewPaper(),
    listenToExport(),
    ...listenToReferences(),
    ...listenToGitHub(),
    watchCollaboration(),
    onWindowFocus(() => get().phase === 'ready' && void syncIssues('focus')),
    onWindowFocus(() => get().phase === 'ready' && void checkIncoming('focus')),
    listenToCloneLog(),
  ]
  if (initial.paper) await openPaper(initial.paper)
  else set({ phase: 'welcome' })
}

// ---------------------------------------------------------------------------
// Papers
// ---------------------------------------------------------------------------

/** A visible paper can receive issue activity without any Git commit or focus change. */
function watchCollaboration(): () => void {
  const tick = () => {
    const state = get()
    if (document.hidden || state.phase !== 'ready') return
    void syncIssues('poll')
    if (state.remote?.remote) void checkIncoming('focus')
  }
  const timer = window.setInterval(tick, 30_000)
  const online = () => {
    if (!document.hidden && get().phase === 'ready') void syncIssues('open')
  }
  window.addEventListener('online', online)
  document.addEventListener('visibilitychange', tick)
  return () => {
    clearInterval(timer)
    window.removeEventListener('online', online)
    document.removeEventListener('visibilitychange', tick)
  }
}

function onWindowFocus(fn: () => void): () => void {
  window.addEventListener('focus', fn)
  return () => window.removeEventListener('focus', fn)
}

export async function pickPaper(): Promise<void> {
  const folder = await api.pickPaper()
  if (!folder) return
  if (get().phase === 'ready') api.newWindow(folder)
  else await openPaper(folder)
}

async function loadTexts(paths: string[]): Promise<Record<string, string>> {
  const texts: Record<string, string> = {}
  await Promise.all(
    paths.map(async (path) => {
      try {
        texts[path] = (await api.read(path)).text
      } catch {
        // listed but unreadable: it shows in the sidebar and says so when opened
      }
    }),
  )
  return texts
}

/** Counts the papers asked for in this window. The main process gives the window to the last one asked
 * for and closes an earlier one that was still opening: its answer, or its failure, is not shown. */
let openSeq = 0

export async function openPaper(folder: string): Promise<void> {
  const seq = ++openSeq
  const reopening = get().phase === 'ready' && get().info?.repo === folder
  set({ phase: 'opening', openError: null, initOpen: false, templateOpen: false, importReviewOpen: false, sendView: null, sendTo: null, importReviewer: null })
  try {
    const opened = await api.openPaper(folder)
    if (seq !== openSeq) return
    const info = opened.info
    const texts = await loadTexts(allFiles(info))
    if (seq !== openSeq) return
    const previous = get()
    const conflicts = reopening ? { ...previous.conflicts } : {}
    // Setting up the open folder can change the settings file while an editor buffer still has it open.
    if (reopening) {
      for (const path of editor.paths()) {
        if (texts[path] === undefined || texts[path] === editor.savedText(path)) continue
        if (editor.isDirty(path)) conflicts[path] = true
        else editor.replaceFromDisk(path, texts[path])
      }
    } else editor.closeAll()
    resetFigures()
    const memory = get().settings?.papers[info.repo]
    const known = new Set(allFiles(info))
    const tabs = (memory?.open ?? []).filter((p) => known.has(p))
    const firstDoc = info.documents[0]?.path ?? null
    const wantedPreview = reopening ? previous.previewDoc : memory?.previewDoc
    const previewDoc = info.documents.find((d) => d.path === wantedPreview)?.path ?? firstDoc
    set({
      phase: 'ready',
      info,
      backend: opened.backend,
      renders: Object.fromEntries(opened.renders.map((r) => [renderKey(r), r])),
      logs: {},
      texts,
      drafts: reopening ? previous.drafts : {},
      tabs: reopening ? previous.tabs : [],
      active: reopening ? previous.active : null,
      dirty: reopening ? previous.dirty : {},
      conflicts,
      previewDoc,
      previewFormat: 'html',
      formats: [],
      pdfStyle: memory?.pdfStyle || 'preprint',
      exporting: null,
      // it marks the last paper's journal, and would write into this one's settings
      journals: null,
      savedAt: {},
      cursor: null,
      rounds: [],
      comments: [],
      places: {},
      selectedComment: null,
      editVisit: null,
      commentReveal: false,
      responseDrafts: reopening ? previous.responseDrafts : {},
      commentFilter: memory?.commentFilter ?? { round: null, status: 'open' },
    })
    resetIssues()
    resetReply()
    resetReferences()
    loadEnvironment(info)
    void loadFormats()
    restoreWorkspace(opened.workspace, opened.assist, opened.chatProblem)
    void loadAgents()
    reportDirty()
    void loadReviews()
    void loadDrafts()
    // never waited for: the paper opens at once, and a failure shows in the status bar
    const initialLayout = get().layout
    void syncIssues('open').then(() => {
      // On a first visit (including a clone), surface the list even if the
      // previous paper hid it. Never override a layout change during the read.
      const state = get()
      if (seq === openSeq && !memory && state.layout === initialLayout && !initialLayout.sidebarOpen &&
          state.rounds.some((r) => r.source === 'github')) setLayout({ sidebarOpen: true }, false)
    })
    resetSync()
    void startSync().catch(() => {}) // a look for coauthors' versions never stops a paper opening
    void loadHistory()
    if (!reopening) {
      for (const path of tabs) await openFile(path, undefined, false)
      const active = memory?.active && tabs.includes(memory.active) ? memory.active : (tabs[0] ?? firstDoc)
      if (active) await openFile(active)
    } else if (!previous.active && firstDoc) await openFile(firstDoc)
    if (previewDoc) requestRender('html')
  } catch (e) {
    if (seq === openSeq) set({ phase: 'welcome', openError: message(e) })
  }
}

async function onInfo(info: PaperInfo): Promise<void> {
  const state = get()
  const missing = allFiles(info).filter((p) => !(p in state.texts))
  const texts = await loadTexts(missing)
  set((s) => ({
    info,
    texts: { ...s.texts, ...texts },
    previewDoc: info.documents.some((d) => d.path === s.previewDoc) ? s.previewDoc : (info.documents[0]?.path ?? null),
  }))
  environmentDescribed(info)
  void loadFormats()
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

export async function openFile(path: string, line?: number, show = true): Promise<void> {
  if (!editor.has(path)) {
    let text = get().texts[path]
    if (text === undefined) {
      try {
        text = (await api.read(path)).text
        set((s) => ({ texts: { ...s.texts, [path]: text! } }))
      } catch (e) {
        notify(`Cannot open ${path}: ${message(e)}`)
        return
      }
    }
    editor.load(path, text)
    compareOpened(path)
  }
  set((s) => ({
    tabs: s.tabs.includes(path) ? s.tabs : [...s.tabs, path],
    active: show ? path : s.active,
    editVisit: show ? null : s.editVisit,
    commentReveal: s.commentReveal && (!show || s.active === path),
  }))
  if (show) {
    editor.show(path)
    if (line) editor.goto(line)
    else editor.focus()
  }
  remember()
}

export function closeFile(path: string): void {
  if (editor.isDirty(path) && !window.confirm(`Discard the unsaved changes to ${path}?`)) return
  editor.close(path)
  const { tabs, active } = get()
  const at = tabs.indexOf(path)
  const left = tabs.filter((p) => p !== path)
  const next = active === path ? (left[Math.min(at, left.length - 1)] ?? null) : active
  set((s) => {
    const { [path]: _d, ...dirty } = s.dirty
    const { [path]: _c, ...conflicts } = s.conflicts
    const { [path]: _t, ...drafts } = s.drafts
    return { tabs: left, active: next, editVisit: active === next ? s.editVisit : null, commentReveal: s.commentReveal && active === next, dirty, conflicts, drafts, cursor: next ? s.cursor : null }
  })
  if (next) editor.show(next)
  reportDirty()
  remember()
}

function onEdit(path: string): void {
  if (get().editVisit?.change.file === path) set({ editVisit: null })
  const dirty = editor.isDirty(path)
  if (get().dirty[path] !== dirty) {
    set((s) => ({ dirty: { ...s.dirty, [path]: dirty } }))
    reportDirty()
  }
  scheduleRelocate()
  clearTimeout(draftTimer)
  draftTimer = setTimeout(() => {
    const drafts: Record<string, string> = {}
    for (const p of editor.paths()) {
      if (editor.isDirty(p)) drafts[p] = editor.text(p) ?? ''
    }
    set({ drafts })
  }, 400)
}

function reportDirty(): void {
  api.setDirty(Object.values(get().dirty).filter(Boolean).length)
}

export async function save(path: string | null = get().active): Promise<boolean> {
  if (!path || !editor.has(path)) return false
  const text = editor.text(path) ?? ''
  try {
    await api.write(path, text)
  } catch (e) {
    notify(`Could not save ${path}: ${message(e)}`)
    return false
  }
  editor.markSaved(path)
  set((s) => {
    const { [path]: _c, ...conflicts } = s.conflicts
    const { [path]: _d, ...drafts } = s.drafts
    return { texts: { ...s.texts, [path]: text }, dirty: { ...s.dirty, [path]: false }, conflicts, drafts }
  })
  reportDirty()
  sourcesChanged([path])
  return true
}

export async function saveAll(): Promise<boolean> {
  let ok = true
  for (const path of editor.paths()) {
    if (editor.isDirty(path)) ok = (await save(path)) && ok
  }
  return ok
}

/** Files changed on disk, by this app or by anything else. */
async function onChanges(changes: FileChange[]): Promise<void> {
  const changed: string[] = []
  const git = changes.filter((c) => c.path.startsWith('.git/'))
  if (git.length) {
    refreshHistorySoon(100)
    if (git.some((c) => c.path === '.git/config')) void syncIssues('open')
    else void syncIssues('focus')
  }
  const reviewsDir = get().info?.reviews_dir
  if (reviewsDir && changes.some((c) => isLedgerFile(c.path, reviewsDir))) reloadReviewsSoon()
  // the paper's references: a .bib, or the settings that name the .bib files (whether or not they are open here)
  if (changes.some((c) => /\.bib$/i.test(c.path) || /(^|\/)_quarto\.ya?ml$/.test(c.path))) reloadRefsSoon()
  for (const change of changes) {
    const tracked = change.path in get().texts || editor.has(change.path)
    if (!tracked) continue
    if (!change.exists) {
      changed.push(change.path)
      set((s) => {
        const { [change.path]: _gone, ...texts } = s.texts
        return { texts }
      })
      continue
    }
    let text: string
    try {
      text = (await api.read(change.path)).text
    } catch {
      continue
    }
    if (get().texts[change.path] === text) continue // our own save, or a touch
    set((s) => ({ texts: { ...s.texts, [change.path]: text } }))
    changed.push(change.path)
    if (!editor.has(change.path)) continue
    if (editor.isDirty(change.path)) set((s) => ({ conflicts: { ...s.conflicts, [change.path]: true } }))
    else editor.replaceFromDisk(change.path, text)
  }
  if (changed.length) sourcesChanged(changed)
}

/** Take in files the backend has just written, without waiting for the watcher to say so (it says so
 * later, and finds nothing new then). */
export function filesChanged(changes: FileChange[]): Promise<void> {
  return onChanges(changes)
}

/** Take the version on disk of a file that changed there while it was being edited. */
export function reloadFromDisk(path: string): void {
  const text = get().texts[path]
  if (text === undefined) return
  editor.replaceFromDisk(path, text)
  set((s) => {
    const { [path]: _c, ...conflicts } = s.conflicts
    const { [path]: _d, ...drafts } = s.drafts
    return { conflicts, drafts, dirty: { ...s.dirty, [path]: false } }
  })
  reportDirty()
  scheduleRelocate(0)
}

export function keepMine(path: string): void {
  set((s) => {
    const { [path]: _c, ...conflicts } = s.conflicts
    return { conflicts }
  })
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

/** Saved sources changed: note it for each document they belong to, and refresh the preview. */
function sourcesChanged(paths: string[]): void {
  const { info, previewDoc } = get()
  const now = Date.now()
  const docs = new Set<string>()
  for (const path of paths) {
    for (const doc of info?.documents ?? []) {
      if (doc.files.some((f) => f.path === path)) docs.add(doc.path)
    }
    // the bibliography and the project settings go into every document
    if (/(\.bib|\.csl|_quarto\.ya?ml)$/.test(path)) info?.documents.forEach((d) => docs.add(d.path))
  }
  scheduleRelocate(0)
  refreshHistorySoon()
  checkPaperSoon() // what doctor says of the paper may have changed with it
  if (get().pdfDiff) set((s) => ({ pdfDiff: s.pdfDiff && { ...s.pdfDiff, stale: true } }))
  if (!docs.size) return
  set((s) => ({ savedAt: { ...s.savedAt, ...Object.fromEntries([...docs].map((d) => [d, now])) } }))
  if (previewDoc && docs.has(previewDoc)) requestRender('html')
}

export function requestRender(format: RenderFormat): void {
  const job = previewJob(get(), format)
  if (!job) return
  api.render(job).catch((e) => notify(message(e)))
}

export function setPreviewDoc(doc: string): void {
  set({ previewDoc: doc })
  const state = get().renders[renderKey({ doc, format: 'html' })]
  const behind = (get().savedAt[doc] ?? 0) > (state?.finishedAt ?? 0)
  if (!state || state.status === 'idle' || state.status === 'failed' || behind) requestRender('html')
  remember()
}

export function setPreviewFormat(format: RenderFormat | 'changes'): void {
  if (format === 'changes') set({ showPdfDiff: true })
  else set({ previewFormat: format, showPdfDiff: false })
}

// ---------------------------------------------------------------------------
// Layout and memory
// ---------------------------------------------------------------------------

/** Make room for the paper or reply without closing any conversation. */
export function showDock(tab?: Layout['dockTab']): void {
  const s = get()
  if (multiChatGrid(s)) set({ chatView: 'paper' })
  if (chatsCoverPaper(s)) set({ expandPair: false })
  if (!s.layout.dockOpen || (tab && tab !== s.layout.dockTab)) {
    setLayout({ dockOpen: true, dockTab: tab ?? s.layout.dockTab })
  }
}

export function toggleDock(): void {
  if (dockVisible(get())) setLayout({ dockOpen: false })
  else showDock()
}

export function setLayout(change: Partial<Layout>, persist = true): void {
  set((s) => ({ layout: { ...s.layout, ...change } }))
  if (persist) void api.updateSettings({ layout: get().layout })
}

/** Remember which files were open in this paper, for next time. */
function remember(): void {
  clearTimeout(rememberTimer)
  rememberTimer = setTimeout(rememberPaper, 500)
}

export function rememberPaper(): void {
  clearTimeout(rememberTimer)
  const { info, tabs, active, previewDoc, settings, commentFilter, pdfStyle } = get()
  if (!info || !settings) return
  const papers = { ...settings.papers, [info.repo]: { open: tabs, active, previewDoc, pdfStyle, commentFilter } }
  set({ settings: { ...settings, papers } })
  void api.updateSettings({ papers })
}

// ---------------------------------------------------------------------------
// The menu
// ---------------------------------------------------------------------------

async function onMenu(action: MenuAction): Promise<void> {
  const { layout, active, phase, info } = get()
  switch (action) {
    case 'setup':
      set({ setupOpen: true })
      break
    case 'open-paper':
      await pickPaper()
      break
    case 'new-paper':
      if (phase !== 'loading' && phase !== 'opening') await openNewPaper()
      break
    case 'new-paper-in-folder':
      if (phase === 'ready' && info?.repo) void openNewPaper({ parent: info.repo, inPlace: !!info.empty })
      else void openNewPaper()
      break
    case 'init-paper':
      if (phase === 'ready') set({ initOpen: true })
      else if (phase === 'welcome') notify('Open a folder first to set it up for Scriptorium.')
      break
    case 'save':
      await save()
      break
    case 'save-all':
      await saveAll()
      break
    case 'save-all-and-close':
      if (await saveAll()) api.closeWindow()
      break
    case 'close-tab':
      if (active) closeFile(active)
      else window.close()
      break
    case 'quick-open':
      if (phase === 'ready') set((s) => ({ quickOpen: !s.quickOpen }))
      break
    case 'toggle-sidebar':
      setLayout({ sidebarOpen: !layout.sidebarOpen })
      break
    case 'toggle-dock':
      toggleDock()
      break
    case 'toggle-margin':
      toggleComments()
      break
    case 'toggle-log':
      setLayout({ logOpen: !layout.logOpen })
      break
    case 'locate-comments':
      if (phase === 'ready') await locateComments()
      break
    case 'compare-last':
      if (phase === 'ready') toggleCompareWithLast()
      break
    case 'show-changes':
      if (phase === 'ready') showChanges(true)
      break
    case 'compare-with':
      if (phase === 'ready') void openPicker()
      break
    case 'save-version':
      if (phase === 'ready') void openSave()
      break
    case 'push-versions':
      if (phase === 'ready') void openPush()
      break
    case 'show-history':
      if (phase === 'ready') showHistory()
      break
    case 'send-version':
    case 'who-has-what':
      if (phase === 'ready') set({ sendView: action === 'send-version' ? 'send' : 'status', sendTo: null })
      break
    case 'update-template':
      if (phase === 'ready') set({ templateOpen: true })
      break
    case 'import-review':
      if (phase === 'ready') set({ importReviewOpen: true })
      break
    case 'show-reply':
      if (phase === 'ready' && hasReplyRounds(get().rounds)) showReply()
      break
    case 'update-reply':
      if (phase === 'ready') updateNow()
      break
    case 'show-chat':
      if (phase === 'ready') showChat()
      break
    case 'toggle-chat':
      if (phase === 'ready') toggleChat()
      break
    case 'new-chat':
      if (phase === 'ready') {
        showChat()
        await newChat()
      }
      break
    case 'build-diff':
      if (phase === 'ready') {
        showReply()
        await buildDiff()
      }
      break
    case 'render-html':
      await saveAll()
      setPreviewFormat('html')
      showDock('paper')
      requestRender('html')
      break
    case 'render-pdf':
      await renderPdf()
      break
    case 'run-cell':
      if (phase === 'ready') await runCellAtCursor()
      break
    case 'journal-formats':
      if (phase === 'ready' && !get().journals) openJournals()
      break
    case 'export-submission':
      if (phase === 'ready') await openExport()
      break
    case 'show-python':
      if (phase === 'ready') openPython()
      break
    case 'show-checks':
      if (phase === 'ready') openChecks()
      break
    case 'insert-citation':
      if (phase === 'ready') openCitePalette()
      break
    case 'show-references':
      if (phase === 'ready') openReferences()
      break
    case 'refresh-references':
      if (phase === 'ready') await refreshFromZotero()
      break
    case 'comment-selection':
      if (phase === 'ready') await commentOnSelection()
      break
    case 'submit-comments':
      if (phase === 'ready') await openSubmit()
      break
    case 'sync-issues':
      if (phase === 'ready') await syncIssues('asked')
      break
    case 'get-latest':
      if (phase === 'ready') await openGetLatest('menu')
      break
    case 'open-from-github':
      await openFromGitHub()
      break
  }
}

export async function renderPdf(): Promise<void> {
  await saveAll()
  setPreviewFormat('pdf')
  showDock('paper')
  requestRender('pdf')
}

/** The document the outline and the scroll sync work on: the active file's, else the previewed one. */
export function currentDocument() {
  const { info, active, previewDoc } = get()
  return documentOf(info, active) ?? info?.documents.find((d) => d.path === previewDoc)
}

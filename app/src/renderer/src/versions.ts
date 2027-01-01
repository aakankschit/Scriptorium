/** Versions of the paper: saving one (a commit on the author's branch, made only when asked),
 * naming one, pushing them, the paper's history as one list, comparing with any of it, and
 * putting the whole paper back as it was.
 *
 * Every restore is preceded by a checkpoint of the paper as it is, so a restore can itself be
 * taken back. Nothing here stages, stashes or rewrites history. */

import type { CompareTarget, Layer, RemoteStatus, RestoreResult, SavedVersion, TimelineEntry } from '@shared/types'
import { filesChanged, notify, openFile, saveAll, showDock } from './actions'
import { editor } from './editor/controller'
import { setChangeChipHandler } from './editor/extensions'
import { unwrapped } from './lib/errors'
import { shortcut } from './lib/platform'
import { compareWith, refreshHistory } from './history'
import { loadReviews } from './reviews'
import { draftSummary, findNear, when } from './lib/versionText'
import { mergeUnderWay } from './sync'
import { syncIssues } from './issues'
import { get, set } from './store'

const api = window.api
let timelineSeq = 0
let comparisonSeq = 0

function message(e: unknown): string {
  return unwrapped(e instanceof Error ? e.message : String(e))
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`
}

// ---------------------------------------------------------------------------
// Where the branch stands against its remote
// ---------------------------------------------------------------------------

export async function refreshRemote(fetch = false): Promise<RemoteStatus | null> {
  const got = await api.backendTry<RemoteStatus>('versions.remote', { fetch })
  if (!got.ok) return null
  set({ remote: got.result })
  return got.result
}

/** A paper was opened, or something changed its history: ask again, quietly. */
export function refreshVersions(): void {
  void refreshRemote().catch(() => {})
  if (get().historyOpen) void loadTimeline().catch(() => {})
}

export function resetVersions(): void {
  timelineSeq++
  comparisonSeq++
  set({ remote: null, saving: null, pushing: null, timeline: [], timelineLoading: false, timelineError: null, timelineLimit: 80, timelineScope: 'paper', picking: null, restoring: null, layers: null, pdfDiff: null, showPdfDiff: false })
}

// ---------------------------------------------------------------------------
// Saving a version
// ---------------------------------------------------------------------------

/** The comments with a change recorded since the last version, in the order they were made. */
function commentsSinceLastVersion(): string[] {
  const head = get().history?.head?.time
  const after = head ? Date.parse(head) : 0
  const found: { id: string; at: number }[] = []
  for (const [id, state] of Object.entries(get().changeStates)) {
    const at = Math.max(...state.records.map((r) => Date.parse(r.at) || 0))
    if (at > after) found.push({ id, at })
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.id)
}

/** Where the paper stands, asked for first when it is not known yet (a menu chosen as the paper opens). */
async function known(): Promise<void> {
  if (!get().history) await refreshHistory().catch(() => {})
}

export async function openSave(): Promise<void> {
  await known()
  const history = get().history
  if (!history?.ok) return notify(history?.why ?? 'This paper has no history: it is not a git repository.', 'info')
  // while getting the latest is not finished, a version cannot be saved: the window says why, and offers to finish it
  if (await mergeUnderWay('save')) return
  if (!(await saveAll())) return
  await refreshHistory()
  const changed = get().history?.changed ?? []
  if (!changed.length) return notify('Nothing has changed since the last version, so there is nothing to save.', 'info')
  set({
    saving: {
      message: draftSummary(
        changed.map((f) => f.path),
        commentsSinceLastVersion(),
      ),
      picked: Object.fromEntries(changed.map((f) => [f.path, true])),
      name: '',
      busy: false,
      error: null,
    },
  })
}

export function editSave(patch: Partial<{ message: string; name: string; picked: Record<string, boolean> }>): void {
  set((s) => (s.saving ? { saving: { ...s.saving, ...patch, error: null, errorKind: null } } : {}))
}

export function cancelSave(): void {
  set({ saving: null })
}

export async function confirmSave(): Promise<void> {
  const now = get().saving
  if (!now || now.busy) return
  const paths = Object.entries(now.picked)
    .filter(([, on]) => on)
    .map(([path]) => path)
  set({ saving: { ...now, busy: true, error: null } })
  // exactly the files the author saw ticked, even if another has changed since the dialog opened
  const done = await api.backendTry<SavedVersion>('versions.save', {
    message: now.message,
    paths,
    ...(now.name.trim() ? { name: now.name.trim() } : {}),
  })
  if (!done.ok) {
    set((s) => (s.saving ? { saving: { ...s.saving, busy: false, error: unwrapped(done.message), errorKind: done.data ?? null } } : {}))
    return
  }
  set({ saving: null })
  await refreshHistory()
  const remote = await refreshRemote()
  if (get().historyOpen) void loadTimeline()
  const v = done.result
  const named = v.tag ? `, named ${v.tag.replace(/^version\//, '')}` : ''
  const push = remote?.remote ? ' Push it when you are ready (History > Push Versions…).' : ''
  notify(`Saved version ${v.short}${named}: “${v.subject}”, ${count(v.files.length, 'file')}.${push}`, 'info')
}

/** Put a name on a version that is saved already: kept as the tag version/<name>. */
export async function nameVersion(rev: string, name: string): Promise<boolean> {
  const done = await api.backendTry<{ tag: string; sha: string }>('versions.name', { rev, name })
  if (!done.ok) {
    notify('Could not name the version: ' + unwrapped(done.message))
    return false
  }
  if (get().historyOpen) void loadTimeline()
  notify(`The version is named ${done.result.tag.replace(/^version\//, '')}.`, 'info')
  return true
}

// ---------------------------------------------------------------------------
// Pushing
// ---------------------------------------------------------------------------

export async function openPush(): Promise<void> {
  await known()
  if (!get().history?.ok) return notify(get().history?.why ?? 'This paper has no history: it is not a git repository.', 'info')
  if (await mergeUnderWay('push')) return
  set({ pushing: { busy: false, checking: true, error: null } })
  await refreshRemote()
  set((s) => (s.pushing ? { pushing: { ...s.pushing, checking: false } } : {}))
}

export function cancelPush(): void {
  set({ pushing: null })
}

/** Ask the remote what it has (a fetch: nothing of the paper changes). */
export async function checkRemote(): Promise<void> {
  if (!get().pushing) return
  set((s) => (s.pushing ? { pushing: { ...s.pushing, checking: true, error: null, errorKind: null } } : {}))
  const got = await refreshRemote(true)
  set((s) => (s.pushing ? { pushing: { ...s.pushing, checking: false, error: got?.fetch_error ?? null } } : {}))
}

export async function confirmPush(): Promise<void> {
  const now = get().pushing
  if (!now || now.busy) return
  const ahead = get().remote?.ahead ?? get().remote?.unpushed.length ?? 0
  set({ pushing: { ...now, busy: true, error: null } })
  const done = await api.backendTry<RemoteStatus>('versions.push')
  if (!done.ok) {
    set((s) => (s.pushing ? { pushing: { ...s.pushing, busy: false, error: unwrapped(done.message), errorKind: done.data ?? null } } : {}))
    // the remote has versions this computer lacks: ask again what it has, so that Get the Latest is offered
    if (done.data === 'behind') await checkRemote()
    return
  }
  set({ pushing: null, remote: done.result })
  void syncIssues('open')
  if (get().historyOpen) void loadTimeline()
  notify(`Pushed ${count(ahead, 'version')} to ${done.result.upstream ?? done.result.remote}.`, 'info')
}

// ---------------------------------------------------------------------------
// The paper's history as one list
// ---------------------------------------------------------------------------

export async function loadTimeline(limit = get().timelineLimit): Promise<void> {
  const mine = ++timelineSeq
  const { timelineScope, active } = get()
  const path = timelineScope === 'file' ? active : null
  // A Git refresh can arrive while "Load older activity" is in flight. Its
  // request must keep the newly requested page even before the first reply.
  set({ timelineLimit: limit, timelineLoading: true, timelineError: null })
  try {
    // One extra entry tells the sidebar whether another page exists.
    const got = await api.backendTry<TimelineEntry[]>('versions.timeline', { limit: limit + 1, ...(path ? { path } : {}) })
    if (mine !== timelineSeq) return
    if (!got.ok) throw new Error(got.message)
    set({ timeline: got.result, timelineLoading: false })
  } catch (error) {
    if (mine === timelineSeq) set({ timelineError: message(error), timelineLoading: false })
  }
}

export function setHistoryOpen(open: boolean): void {
  if (open === get().historyOpen) return
  set({ historyOpen: open, timeline: [], timelineLimit: 80 })
  if (open) void loadTimeline()
}

export function setTimelineScope(scope: 'paper' | 'file'): void {
  set({ timelineScope: scope, timeline: [], timelineLimit: 80 })
  void loadTimeline()
}

/** The menu's Show History: the sidebar and its History section open. */
export function showHistory(): void {
  set((s) => ({ layout: { ...s.layout, sidebarOpen: true } }))
  setHistoryOpen(true)
  requestAnimationFrame(() => document.querySelector('[aria-label="History"]')?.scrollIntoView({ block: 'nearest' }))
}

/** How an entry is named where a comparison or a restore speaks of it. */
export function entryLabel(e: TimelineEntry): string {
  if (e.kind === 'version') {
    const named = e.tags?.find((t) => t.startsWith('version/'))
    return named ? `the version “${named.slice('version/'.length)}”` : `the version of ${when(e.time)}`
  }
  if (e.kind === 'send') return `what was sent to ${(e.to ?? []).join(', ')} (${e.id ?? when(e.time)})`
  if (e.kind === 'turn') return `after the assistant’s turn of ${when(e.time)}`
  return `the checkpoint of ${when(e.time)}`
}

/** Compare the open files with an entry: a turn is shown against how the paper was before it. */
export async function compareEntry(e: TimelineEntry): Promise<void> {
  if (e.kind === 'turn' && e.before) await compareWith(e.before, `before the assistant’s turn of ${when(e.time)}`)
  else await compareWith(e.rev, entryLabel(e))
}

/** Put the text of `path` at an entry on the clipboard. */
export async function copyText(rev: string, path: string, label: string): Promise<void> {
  const got = await api.backendTry<{ text: string | null }>('history.text', { rev, path })
  if (!got.ok) return notify(`Could not read ${path} at ${label}: ${got.message}`)
  if (got.result.text === null) return notify(`${path} was not part of the paper at ${label}.`, 'info')
  await navigator.clipboard.writeText(got.result.text)
  notify(`The text of ${path} as it was at ${label} is on the clipboard.`, 'info')
}

/** Show latexdiff against the current saved manuscript and SI. The backend
 * renders in a shadow, independently of the normal PDF and HTML previews. */
export async function diffSince(rev: string, label: string, rebuild = false): Promise<void> {
  const { info, pdfDiff } = get()
  if (!info || !rev) return
  showDock('paper')
  set({ showPdfDiff: true, changesOpen: false })
  if (pdfDiff?.status === 'building') return
  const version = ++comparisonSeq
  const current = () => comparisonSeq === version && get().info?.repo === info.repo
  // Pin HEAD so a subsequent commit cannot change the baseline of a rebuild.
  const head = rev === 'HEAD' ? get().history?.head : null
  const base = { rev: head?.sha ?? rev, label: head ? `Saved version · ${head.short}` : label, version, stale: false }
  set({ pdfDiff: { ...base, status: 'building' } })
  try {
    if (Object.values(get().conflicts).some(Boolean)) throw new Error('Resolve the files that changed on disk before building the comparison.')
    if (!(await saveAll())) throw new Error('Some files could not be saved. Save them before trying again.')
    if (!current()) return
    // Changes saved while the render runs must still make its result stale.
    set({ pdfDiff: { ...base, status: 'building' } })
    const got = await api.versionDiff(base.rev, rebuild)
    if (!current()) return
    if (!got.ok) throw new Error(got.message)
    const pdf = got.result.pdf
    set({ pdfDiff: { ...base, stale: !!get().pdfDiff?.stale, status: pdf ? 'ready' : 'same', pdf: pdf ?? undefined } })
  } catch (e) {
    if (current()) set({ pdfDiff: { ...base, status: 'failed', error: message(e) } })
  }
}

// ---------------------------------------------------------------------------
// Compare with any version
// ---------------------------------------------------------------------------

export async function openPicker(): Promise<void> {
  await known()
  if (!get().history?.ok) return notify(get().history?.why ?? 'This paper has no history: it is not a git repository.', 'info')
  set({ picking: { targets: [], loading: true } })
  const picking = get().picking
  const targets = await comparisonTargets()
  if (get().picking === picking) set({ picking: { targets, loading: false } })
}

/** Both viewers use the same version labels. A turn starts at its before checkpoint. */
export async function comparisonTargets(includeTurns = false): Promise<CompareTarget[]> {
  const [targets, timeline] = await Promise.all([
    api.backendTry<CompareTarget[]>('versions.targets'),
    api.backendTry<TimelineEntry[]>('versions.timeline', { limit: 40 }),
  ])
  if (includeTurns && !targets.ok && !timeline.ok) throw new Error(targets.message)
  const list: CompareTarget[] = targets.ok ? [...targets.result] : []
  if (timeline.ok) {
    for (const e of timeline.result) {
      if (includeTurns && e.kind === 'turn' && e.before && !list.some((t) => t.rev === e.before)) {
        list.push({ rev: e.before, label: `Before ${when(e.time)} · ${e.title}`, kind: 'turn' })
      }
      if (e.kind !== 'version') continue
      if (list.some((t) => t.rev === e.rev || (t.rev === 'HEAD' && e.rev === get().history?.head?.sha))) continue
      list.push({ rev: e.rev, label: `${e.title} (${when(e.time)})`, kind: 'other' })
    }
  }
  return list
}

export function cancelPicker(): void {
  set({ picking: null })
}

export async function pickTarget(t: CompareTarget): Promise<void> {
  set({ picking: null })
  const label = t.kind === 'other' ? `the version “${t.label}”` : t.label
  await compareWith(t.rev, label)
}

// ---------------------------------------------------------------------------
// The whole paper put back as it was
// ---------------------------------------------------------------------------

export async function planRestorePaper(rev: string, label: string): Promise<void> {
  if (!(await saveAll())) return
  const plan = await api.backendTry<RestoreResult>('history.restore', { rev, dry_run: true })
  if (!plan.ok) return notify('Could not work out what a restore would do: ' + plan.message)
  set({ restoring: { rev, label, plan: plan.result, busy: false } })
}

export function cancelRestore(): void {
  set({ restoring: null })
}

export async function confirmRestorePaper(): Promise<void> {
  const now = get().restoring
  if (!now || now.busy) return
  set({ restoring: { ...now, busy: true } })
  const done = await api.backendTry<RestoreResult>('history.restore', { rev: now.rev })
  set({ restoring: null })
  if (!done.ok) return notify('The paper could not be restored: ' + done.message)
  const { restored, deleted } = done.result
  await filesChanged([...restored.map((path) => ({ path, exists: true })), ...deleted.map((path) => ({ path, exists: false }))])
  await loadReviews()
  await refreshHistory()
  if (get().historyOpen) void loadTimeline()
  const n = restored.length + deleted.length
  notify(
    n
      ? `The paper is as it was at ${now.label}: ${count(n, 'file')} put back. The paper as it was before is kept in a checkpoint (History lists it).`
      : `The paper was already as it was at ${now.label}.`,
    'info',
  )
}

// ---------------------------------------------------------------------------
// A passage, layer by layer
// ---------------------------------------------------------------------------

export async function showLayers(comment: string, record?: string): Promise<void> {
  set({ layers: { comment, layers: [], loading: true, error: null } })
  const unsaved = Object.fromEntries(Object.entries(get().drafts).filter(([path]) => get().dirty[path]))
  const got = await api.backendTry<Layer[]>('changes.layers', { comment, ...(record ? { record } : {}), buffers: unsaved })
  if (get().layers?.comment !== comment) return
  set({ layers: got.ok ? { comment, layers: got.result, loading: false, error: null } : { comment, layers: [], loading: false, error: unwrapped(got.message) } })
}

setChangeChipHandler((comment, record) => void showLayers(comment, record))

export function closeLayers(): void {
  set({ layers: null })
}

/** Take back the newest change in a passage: its words go back to what they replaced. The edit is made in
 * the editor (Undo takes it back), and saved with the file. */
export async function putBackLayer(newest: Layer): Promise<void> {
  const path = newest.file
  if (!editor.has(path)) await openFile(path, newest.line ?? undefined)
  const text = editor.text(path)
  if (text === undefined) return notify(`${path} is not open.`)
  const at = findNear(text, newest.new, newest.line)
  if (at < 0 || !newest.new) return notify('The words of that change are not in the text as they were, so they cannot be put back here. Copy the earlier text instead.', 'info')
  editor.replaceRange(path, at, at + newest.new.length, newest.old)
  set({ layers: null })
  notify(`Put back what ${newest.comment ?? 'the change'} replaced, in ${path}. Undo (${shortcut('undo', get().platform)}) takes it back; save to keep it.`, 'info')
}

export function copyLayer(layer: Layer): void {
  void navigator.clipboard.writeText(layer.text).then(() => notify('The passage is on the clipboard.', 'info'))
}

/** Something about a comment failed: the message, said once. */
export function failed(what: string, e: unknown): void {
  notify(`${what}: ${message(e)}`)
}

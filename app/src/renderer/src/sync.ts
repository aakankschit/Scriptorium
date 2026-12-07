/** Getting coauthors' versions: looking for them, Get the Latest, deciding what to keep where you and a coauthor
 * changed the same words, and what the app does while that is not finished.
 *
 * Nothing the person typed is lost on the way: open files are saved first (and getting the latest stops, saying so,
 * when one cannot be saved); a file changed here and by a coauthor is made a version of before anything is brought in
 * (the backend refuses otherwise); the backend takes a checkpoint of the paper before it changes anything; and a
 * merge that is not finished can be cancelled, which puts every file back exactly as it was. */

import type { ConflictFile, PullResult, SavedVersion, SyncStatus } from '@shared/types'
import { filesChanged, notify, saveAll } from './actions'
import { editor } from './editor/controller'
import { refreshHistory } from './history'
import {
  CANCELLED,
  checkDue,
  choiceText,
  explainFailure,
  finishedOutcome,
  joinPieces,
  lineEnding,
  passages,
  pullOutcome,
  startFile,
  type Choice,
  type ConflictItem,
  type Failure,
  type GetLatestState,
  type Outcome,
} from './lib/sync'
import { draftSummary } from './lib/versionText'
import { loadReviews } from './reviews'
import { syncIssues } from './issues'
import { get, set } from './store'
import { loadTimeline, refreshRemote } from './versions'

const api = window.api

/** The same paper is still open (an answer that comes after another paper was opened is dropped). */
function still(repo: string | undefined): boolean {
  return get().phase === 'ready' && get().info?.repo === repo
}

export function resetSync(): void {
  checking++
  set({ getLatest: null, conflictView: null, merging: false, syncCheck: { busy: false, at: null, why: null } })
}

// ---------------------------------------------------------------------------
// Looking for versions that coauthors have saved
// ---------------------------------------------------------------------------

let checking = 0

function take(status: SyncStatus): void {
  set({ remote: status, merging: status.state === 'merging' })
}

/** A paper was opened: is a merge left unfinished (it is said at once), and are coauthors' versions waiting? */
export async function startSync(): Promise<void> {
  const repo = get().info?.repo
  const quick = await api.backendTry<SyncStatus>('sync.status', { fetch: false })
  if (!still(repo)) return
  if (quick.ok && quick.result.ok !== false) {
    take(quick.result)
    if (quick.result.state === 'merging') return openUnfinished('open')
  }
  await checkIncoming('open')
}

/** Ask GitHub whether coauthors have versions waiting (a fetch: nothing in the paper changes). A failure is quiet:
 * being offline is normal, and the status bar item says why in its title. */
export async function checkIncoming(why: 'open' | 'focus' | 'asked'): Promise<void> {
  const repo = get().info?.repo
  if (get().phase !== 'ready' || !repo) return
  const now = Date.now()
  const before = get().syncCheck
  if (!checkDue(now, before.at, before.busy, why)) return
  // not while versions are being brought in, or decided
  if (get().getLatest?.phase === 'working' || get().conflictView) return
  if (why === 'focus' && get().history && !get().history?.ok) return
  const mine = ++checking
  set({ syncCheck: { busy: true, at: before.at, why: before.why } })
  const got = await api.backendTry<SyncStatus>('sync.status', { fetch: true })
  if (!still(repo) || mine !== checking) return
  if (!got.ok) {
    set({ syncCheck: { busy: false, at: now, why: explainFailure(got.message, got.data).sentence } })
    return
  }
  const status = got.result
  if (status.ok === false) {
    // not a repository, or no history yet: there is nothing to look for, and nothing to say
    set({ syncCheck: { busy: false, at: now, why: null } })
    return
  }
  take(status)
  set({ syncCheck: { busy: false, at: now, why: status.fetch_error ? explainFailure(status.fetch_error, status.kind).sentence : null } })
  if (status.state === 'merging' && why === 'open') openUnfinished('open')
}

export function resetCheck(): void {
  set({ syncCheck: { busy: false, at: null, why: null } })
}

// ---------------------------------------------------------------------------
// After versions arrive (or a merge is cancelled): what the window shows is read again
// ---------------------------------------------------------------------------

async function exists(path: string): Promise<boolean> {
  try {
    await api.read(path)
    return true
  } catch {
    return false
  }
}

/**
 * The files brought in, and every file the app has loaded or open, are read from disk again (a file with unsaved typing was
 * saved before; one typed in since is marked as changed on disk, not overwritten), then the history, the comments, the issues
 * and the preview follow. A file a coauthor deleted is told apart from one that is only unreadable by trying to read it.
 */
export async function reloadAfterChange(files: string[]): Promise<void> {
  const paths = new Set<string>([...files, ...Object.keys(get().texts), ...editor.paths()])
  const changes = await Promise.all([...paths].map(async (path) => ({ path, exists: await exists(path) })))
  await filesChanged(changes)
  await loadReviews()
  await refreshHistory()
  await refreshRemote()
  if (get().historyOpen) void loadTimeline()
  void syncIssues('open')
}

// ---------------------------------------------------------------------------
// Get the Latest
// ---------------------------------------------------------------------------

function change(part: Partial<GetLatestState>): void {
  set((s) => (s.getLatest ? { getLatest: { ...s.getLatest, ...part } } : {}))
}

function fail(failure: Failure, phase: GetLatestState['phase'] = 'failed'): void {
  change({ phase, failure, saving: false })
}

function showDone(outcome: Outcome, from: GetLatestState['from'] = get().getLatest?.from ?? 'menu'): void {
  set({ getLatest: { phase: 'done', from, status: get().getLatest?.status ?? null, needs: [], message: '', saving: false, outcome, failure: null } })
}

/** Where the paper stands is read as it opens: wait for that (a menu chosen at once), and ask again if it never came. */
async function historyKnown(): Promise<void> {
  for (let i = 0; i < 24 && !get().history; i++) await new Promise((resolve) => setTimeout(resolve, 250))
  if (!get().history) await refreshHistory().catch(() => {})
}

/** The menu's Get the Latest, the status bar's `↓ n`, or the button in Push Versions. */
export async function openGetLatest(from: GetLatestState['from'] = 'menu'): Promise<void> {
  if (get().phase !== 'ready' || get().getLatest) return
  if (get().conflictView) return
  await historyKnown()
  const history = get().history
  if (!history?.ok) return notify(history?.why ?? 'This paper has no history: it is not a git repository.', 'info')
  if (await mergeUnderWay('get')) return
  const repo = get().info?.repo
  set({ getLatest: { phase: 'looking', from, status: null, needs: [], message: '', saving: false, outcome: null, failure: null } })
  // what was typed is saved first: a file that cannot be saved stops everything, before anything is brought in
  if (!(await saveAll())) return fail(NOT_SAVED)
  const got = await api.backendTry<SyncStatus>('sync.status', { fetch: true })
  if (!still(repo) || !get().getLatest) return
  if (!got.ok) return fail(explainFailure(got.message, got.data))
  const status = got.result
  take(status)
  set((s) => ({ syncCheck: { ...s.syncCheck, at: Date.now(), why: status.fetch_error ? explainFailure(status.fetch_error, status.kind).sentence : null } }))
  if (status.state === 'merging') {
    set({ getLatest: null })
    return openUnfinished('get')
  }
  if (!status.ok) return fail(explainFailure(status.why ?? 'The paper’s versions could not be read.', status.kind))
  if (!status.remote) return fail(explainFailure('This paper has no remote.', 'no-remote'))
  if (status.fetch_error) return fail(explainFailure(status.fetch_error, status.kind ?? undefined))
  if (!status.upstream) {
    return fail({
      kind: 'other',
      sentence: 'Your versions are not on GitHub yet, so there is nothing to compare with. Push them once (History, Push Versions…), then you can get your coauthors’ versions.',
      details: null,
    })
  }
  if (!status.incoming.length && !(status.behind ?? 0)) return showDone(pullOutcome({ state: 'current' }), from)
  change({ phase: 'ready', status })
}

const NOT_SAVED: Failure = {
  kind: 'other',
  sentence: 'A file you are editing could not be saved, so nothing was brought in. The status bar says why: fix that, then get the latest again.',
  details: null,
}

export function closeGetLatest(): void {
  const now = get().getLatest
  if (!now || now.phase === 'working' || now.saving) return
  set({ getLatest: null })
  if (now.phase === 'done' || now.phase === 'failed') void refreshRemote()
}

export function changeMessage(text: string): void {
  change({ message: text, failure: null })
}

let lastStep: 'save' | 'pull' = 'pull'

/** Bring the versions in. A file changed here and by a coauthor (not yet a version) goes to `needs` first. */
export async function confirmGetLatest(): Promise<void> {
  const now = get().getLatest
  if (!now || now.phase === 'working') return
  const overlap = now.status?.overlap ?? []
  if (overlap.length) return askForVersion(overlap)
  await runPull()
}

function askForVersion(files: string[]): void {
  const text = draftSummary(files, [])
  change({ phase: 'needs', needs: files, message: text ? `${text}, before getting the latest` : 'My changes, before getting the latest', failure: null })
}

async function runPull(): Promise<void> {
  lastStep = 'pull'
  const repo = get().info?.repo
  change({ phase: 'working', failure: null })
  // typed since the window opened: saved again, right before, or nothing is brought in
  if (!(await saveAll())) return fail(NOT_SAVED, 'ready')
  const got = await api.backendTry<PullResult>('sync.pull')
  if (!still(repo) || !get().getLatest) return
  if (!got.ok) return fail(explainFailure(got.message, got.data), 'ready')
  const result = got.result
  if (result.state === 'needs_version') return askForVersion(result.files)
  if (result.state === 'conflicts') {
    set({ getLatest: null, merging: true })
    await showConflicts(result.files, null)
    return
  }
  if (result.state === 'merged') await reloadAfterChange(result.files)
  else await refreshRemote()
  if (!get().getLatest) return
  showDone(pullOutcome(result))
  void refreshHistory()
}

/** Make the version of the files that come first, then bring the latest in, once. */
export async function saveThenGet(): Promise<void> {
  const now = get().getLatest
  if (!now || now.phase !== 'needs' || now.saving || !now.message.trim()) return
  lastStep = 'save'
  change({ saving: true, failure: null })
  const done = await api.backendTry<SavedVersion>('versions.save', { message: now.message.trim(), paths: now.needs })
  if (!get().getLatest) return
  if (!done.ok) return fail(explainFailure(done.message, done.data), 'needs')
  await refreshHistory()
  change({ saving: false })
  await runPull()
}

/** The name and email were set (the person's click): back to where the failed step can be tried again. */
export function identitySet(): void {
  const now = get().getLatest
  if (!now) return
  change({ failure: null, phase: lastStep === 'save' ? 'needs' : now.status ? 'ready' : 'looking' })
}

// ---------------------------------------------------------------------------
// A merge that is not finished
// ---------------------------------------------------------------------------

function itemsOf(files: ConflictFile[]): ConflictItem[] {
  return files.map((file) => {
    const { pieces, picks } = startFile(file)
    return { file, pieces, picks, whole: file.merged ?? '', settled: false, error: null, busy: false }
  })
}

/** Ask what to do with a merge that is under way: continue it or cancel it. */
export function openUnfinished(waiting: 'open' | 'save' | 'push' | 'get'): void {
  const now = get().conflictView
  // already showing: what the person just tried is what it says is waiting
  if (now) return set({ conflictView: { ...now, waiting: waiting === 'open' ? now.waiting : waiting } })
  set({ merging: true, conflictView: { step: 'ask', waiting, items: [], loading: false, busy: null, confirmCancel: false, error: null } })
}

async function showConflicts(files: ConflictFile[], waiting: 'open' | 'save' | 'push' | 'get' | null): Promise<void> {
  // the files in the window were changed on disk by the merge (markers in them): read again, never left looking as they were
  void reloadAfterChange(files.map((f) => f.path))
  set({ merging: true, conflictView: { step: 'view', waiting, items: itemsOf(files), loading: false, busy: null, confirmCancel: false, error: null } })
}

/** Is a merge under way (asked of the backend: it may have been started in Terminal)? When it is, say so and wait. */
export async function mergeUnderWay(waiting: 'save' | 'push' | 'get'): Promise<boolean> {
  const got = await api.backendTry<SyncStatus>('sync.status', { fetch: false })
  if (got.ok && got.result.ok !== false) take(got.result)
  if (!get().merging) return false
  openUnfinished(waiting)
  return true
}

export async function continueMerge(): Promise<void> {
  const now = get().conflictView
  if (!now || now.loading) return
  set({ conflictView: { ...now, loading: true, error: null } })
  const got = await api.backendTry<ConflictFile[]>('sync.conflicts')
  const view = get().conflictView
  if (!view) return
  if (!got.ok) return set({ conflictView: { ...view, loading: false, error: explainFailure(got.message, got.data).sentence } })
  set({ conflictView: { ...view, step: 'view', loading: false, items: itemsOf(got.result), error: null } })
}

function changeItem(path: string, part: Partial<ConflictItem>): void {
  set((s) => (s.conflictView ? { conflictView: { ...s.conflictView, items: s.conflictView.items.map((i) => (i.file.path === path ? { ...i, ...part } : i)) } } : {}))
}

/** One passage: keep mine, keep theirs or keep both (the words that result can then be edited). */
export function choosePassage(path: string, k: number, choice: Choice): void {
  const item = get().conflictView?.items.find((i) => i.file.path === path)
  if (!item?.pieces) return
  const eol = lineEnding(item.file.merged ?? item.file.ours ?? '')
  const text = choiceText(passages(item.pieces)[k], choice, eol)
  changeItem(path, { picks: item.picks.map((p, i) => (i === k ? { choice, text, edited: false } : p)), error: null })
}

export function editPassage(path: string, k: number, text: string): void {
  const item = get().conflictView?.items.find((i) => i.file.path === path)
  if (!item) return
  changeItem(path, { picks: item.picks.map((p, i) => (i === k ? { ...p, text, edited: true } : p)), error: null })
}

export function editWhole(path: string, text: string): void {
  changeItem(path, { whole: text, error: null })
}

function settle(remaining: ConflictFile[], path: string): void {
  set((s) => {
    if (!s.conflictView) return {}
    const left = new Set(remaining.map((f) => f.path))
    return { conflictView: { ...s.conflictView, items: s.conflictView.items.map((i) => (!left.has(i.file.path) ? { ...i, settled: true, busy: false, error: i.file.path === path ? null : i.error } : i)) } }
  })
}

/** Accept what was chosen for a file with passages (or what was typed for one without): the backend takes it. */
export async function acceptFile(path: string): Promise<void> {
  const item = get().conflictView?.items.find((i) => i.file.path === path)
  if (!item || item.busy || item.settled) return
  const text = item.pieces ? joinPieces(item.pieces, item.picks, { ours: item.file.ours, theirs: item.file.theirs }) : item.whole
  if (text === null) return changeItem(path, { error: 'Choose what to keep in every passage first.' })
  changeItem(path, { busy: true, error: null })
  const got = await api.backendTry<ConflictFile[]>('sync.resolve', { path, text })
  if (!get().conflictView) return
  if (!got.ok) return changeItem(path, { busy: false, error: explainFailure(got.message, got.data).sentence })
  settle(got.result, path)
}

/** A whole file: mine or theirs (a file that is not text, one deleted on a side, or one that cannot be cut into passages). */
export async function keepWholeFile(path: string, side: 'ours' | 'theirs'): Promise<void> {
  const item = get().conflictView?.items.find((i) => i.file.path === path)
  if (!item || item.busy || item.settled) return
  changeItem(path, { busy: true, error: null })
  const got = await api.backendTry<ConflictFile[]>('sync.resolve', { path, side })
  if (!get().conflictView) return
  if (!got.ok) return changeItem(path, { busy: false, error: explainFailure(got.message, got.data).sentence })
  settle(got.result, path)
}

/** Every choice is made: the files are given to the backend one by one, then it makes the version. */
export async function finishMerge(): Promise<void> {
  const now = get().conflictView
  if (!now || now.busy || remaining(now.items).passages > 0) return
  const from = get().getLatest?.from
  set({ conflictView: { ...now, busy: 'finishing', error: null } })
  for (const item of now.items) {
    if (item.settled) continue
    await acceptFile(item.file.path)
    const here = get().conflictView?.items.find((i) => i.file.path === item.file.path)
    if (!here?.settled) {
      set((s) => (s.conflictView ? { conflictView: { ...s.conflictView, busy: null } } : {}))
      return
    }
  }
  const got = await api.backendTry<{ state: string; versions: number; files: string[] }>('sync.finish')
  const view = get().conflictView
  if (!view) return
  if (!got.ok) return set({ conflictView: { ...view, busy: null, error: explainFailure(got.message, got.data).sentence } })
  const result = got.result
  set({ conflictView: null, merging: false })
  await reloadAfterChange(result.files)
  showDone(finishedOutcome(result.versions, result.files.length), from ?? 'menu')
}

/** Leave the window without deciding: the merge stays unfinished (the status bar says so and reopens this), and what was chosen
 * but not yet accepted is forgotten, so that the files are read from disk again, with anything done to them by hand. */
export function closeUnfinished(): void {
  const now = get().conflictView
  if (!now || now.busy || now.loading) return
  set({ conflictView: null })
}

export function askCancelMerge(on: boolean): void {
  set((s) => (s.conflictView ? { conflictView: { ...s.conflictView, confirmCancel: on } } : {}))
}

/** Put the paper back as it was before the latest was got. */
export async function cancelMerge(): Promise<void> {
  const now = get().conflictView
  if (!now || now.busy) return
  set({ conflictView: { ...now, busy: 'cancelling', error: null } })
  const got = await api.backendTry<{ state: string }>('sync.abort')
  const view = get().conflictView
  if (!view) return
  if (!got.ok) return set({ conflictView: { ...view, busy: null, confirmCancel: false, error: explainFailure(got.message, got.data).sentence } })
  set({ conflictView: null, merging: false })
  await reloadAfterChange([...view.items.map((i) => i.file.path)])
  showDone(CANCELLED, get().getLatest?.from ?? 'menu')
}

/** How many choices are still to make across the files, and in how many files. */
export function remaining(items: ConflictItem[]): { files: number; passages: number } {
  let files = 0
  let left = 0
  for (const i of items) {
    if (i.settled) continue
    files++
    left += i.pieces ? i.picks.filter((p) => p.choice === null && !p.edited).length : 1
  }
  return { files, passages: left }
}


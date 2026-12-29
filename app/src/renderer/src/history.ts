/** The paper's history in the window: what has changed since the last commit, a file compared
 * with an earlier version of itself, a turn of the assistant's looked at and taken back, and
 * what was changed for each review comment (does it stand, what replaced it).
 *
 * Nothing here commits, stages or stashes. Checkpoints are the backend's, kept where the
 * author's own git state does not see them. */

import type {
  ChangeCandidate,
  ChangeLocation,
  ChangeStanding,
  LocatedChange,
  ChangeState,
  EditPreview,
  HistoryStatus,
  Overlap,
  RestoreResult,
  ReviewComment,
  Touched,
  TurnDone,
  UndoResult,
} from '@shared/types'
import { filesChanged, notify, openFile, saveAll } from './actions'
import { editor } from './editor/controller'
import { unwrapped } from './lib/errors'
import { turnUndone } from './lib/transcript'
import { loadReviews } from './reviews'
import { allFiles, chatsCoverPaper, get, set } from './store'
import { refreshVersions, resetVersions } from './versions'

const api = window.api
let timer: ReturnType<typeof setTimeout> | undefined
/** Counts the refreshes asked for: an answer that a later one has overtaken is not shown. */
let seq = 0

function message(e: unknown): string {
  return unwrapped(e instanceof Error ? e.message : String(e))
}

/** The text of files with edits that are not saved, for answers that should follow the editor. */
export function unsavedBuffers(): Record<string, string> {
  const { drafts, dirty } = get()
  return Object.fromEntries(Object.entries(drafts).filter(([path]) => dirty[path]))
}

/** The last version the change bars were drawn against. */
let barsHead: string | null | undefined

/** Draw the bars beside the lines of `path` that changed since the last version. */
async function loadBaseline(path: string): Promise<void> {
  const head = get().history?.ok ? (get().history?.head?.sha ?? null) : null
  if (!head) return editor.setBaseline(path, null)
  const got = await api.backendTry<{ text: string | null }>('history.text', { rev: head, path })
  if (got.ok && editor.has(path)) editor.setBaseline(path, got.result.text ?? '')
}

function loadBaselines(): void {
  barsHead = get().history?.ok ? (get().history?.head?.sha ?? null) : null
  for (const path of editor.paths()) void loadBaseline(path).catch(() => {})
}

export function resetHistory(): void {
  clearTimeout(timer)
  barsHead = undefined
  seq++
  set({ history: null, changeStates: {}, overlaps: [], compare: null, touched: {}, applying: null, undoing: null, changesOpen: false, turns: [] })
  resetVersions()
}

/** A paper was opened: from here on, what changes in it can be tied to a comment. */
export async function loadHistory(): Promise<void> {
  resetHistory()
  try {
    await api.backendTry('changes.begin')
    await refreshHistory()
  } catch {
    // history is an extra: a paper opens without it
  }
}

/** Ask again where the paper stands: against its last commit, and each comment's change against the text. */
export async function refreshHistory(): Promise<void> {
  const mine = ++seq
  const unsaved = unsavedBuffers()
  const [status, states, overlaps] = await Promise.all([
    api.backendTry<HistoryStatus>('history.status'),
    api.backendTry<Record<string, ChangeState>>('changes.states', { buffers: unsaved }),
    api.backendTry<Overlap[]>('changes.overlaps', { buffers: unsaved }),
  ])
  if (mine !== seq) return
  set((s) => ({
    history: status.ok ? status.result : s.history,
    changeStates: states.ok ? states.result : s.changeStates,
    overlaps: overlaps.ok ? overlaps.result : s.overlaps,
  }))
  if (status.ok && status.result.ok) refreshVersions()
  // a version saved here or in Terminal: the bars are drawn against it from now on
  const head = get().history?.ok ? (get().history?.head?.sha ?? null) : null
  if (status.ok && head !== barsHead) loadBaselines()
}

export function refreshHistorySoon(delay = 600): void {
  clearTimeout(timer)
  timer = setTimeout(() => void refreshHistory().catch(() => {}), delay)
}

// ---------------------------------------------------------------------------
// A file compared with an earlier version of itself
// ---------------------------------------------------------------------------

async function compareFile(path: string, rev: string): Promise<void> {
  if (!editor.has(path)) return
  const was = await api.backendTry<{ text: string | null }>('history.text', { rev, path })
  if (get().compare?.rev !== rev || !editor.has(path)) return
  // a file that was not there then is all new: compared with nothing
  if (was.ok) editor.compare(path, was.result.text ?? '')
}

/** Compare every open file, as it is typed in, with the paper at `rev` (a commit, a tag, a checkpoint). */
export async function compareWith(rev: string, label: string): Promise<void> {
  set({ compare: { rev, label } })
  await Promise.all(editor.paths().map((path) => compareFile(path, rev)))
}

/** A file was opened while a comparison is on: it is compared too. */
export function compareOpened(path: string): void {
  const now = get().compare
  if (now && !editor.comparing(path)) void compareFile(path, now.rev)
  if (barsHead !== undefined) void loadBaseline(path).catch(() => {})
}

export function endCompare(): void {
  set({ compare: null })
  for (const path of editor.paths()) editor.compare(path, null)
}

/** Show or stop showing what has changed since the last commit. */
export function toggleCompareWithLast(): void {
  if (get().compare) endCompare()
  else if (get().history?.head) void compareWith('HEAD', 'the last version')
  else notify(get().history?.why ?? 'This paper has no commit to compare with yet.', 'info')
}

/** The first of a turn's files that the paper lists: the one worth showing. */
function firstSource(turn: TurnDone): string | null {
  const known = new Set(allFiles(get().info))
  return turn.files.find((f) => f.state !== 'deleted' && known.has(f.path))?.path ?? null
}

/** Look at what a turn changed: the files compared with how they were before it. */
export async function reviewTurn(turn: TurnDone): Promise<void> {
  if (chatsCoverPaper(get())) {
    const source = get().draftChats.find((r) => r.chat.items.some((i) => i.kind === 'turn' && i.turn.turn === turn.turn))
    set({ chatView: source?.config.id ?? 'paper' })
  }
  const path = firstSource(turn)
  if (path) await openFile(path)
  await compareWith(turn.before, 'before this turn')
  if (!path) notify('None of the files this turn changed is one of the paper’s sources, so there is nothing to show in the editor.', 'info')
}

// ---------------------------------------------------------------------------
// Taking back
// ---------------------------------------------------------------------------

/** Read again, from disk, files the backend has just written or removed. */
async function reread(written: string[], removed: string[] = []): Promise<void> {
  await filesChanged([...written.map((path) => ({ path, exists: true })), ...removed.map((path) => ({ path, exists: false }))])
}

/** Ask what taking a turn back would do, file by file, and show it for the author to confirm. */
export async function planUndo(turn: TurnDone): Promise<void> {
  if (!(await saveAll())) return // what is typed is part of "now": a file edited since the turn is left alone
  const plan = await api.backendTry<UndoResult>('history.undo', { before: turn.before, after: turn.after, dry_run: true })
  if (!plan.ok) return notify('Could not work out what to take back: ' + plan.message)
  set({ undoing: { turn, plan: plan.result, busy: false } })
}

export function cancelUndo(): void {
  set({ undoing: null })
}

/** Take the turn back: each file it changed is put as it was, unless it was changed again since. */
export async function confirmUndo(): Promise<void> {
  const now = get().undoing
  if (!now || now.busy) return
  set({ undoing: { ...now, busy: true } })
  const { turn } = now
  const done = await api.backendTry<UndoResult>('history.undo', { before: turn.before, after: turn.after, turn: turn.turn })
  set({ undoing: null })
  if (!done.ok) return notify('The turn could not be taken back: ' + done.message)
  const { reverted, conflicts } = done.result
  const gone = turn.files.filter((f) => f.state === 'added' && reverted.includes(f.path)).map((f) => f.path)
  await reread(
    reverted.filter((path) => !gone.includes(path)),
    gone,
  )
  set((s) => ({
    chat: turnUndone(s.chat, turn.turn, reverted),
    draftChats: s.draftChats.map((row) => ({ ...row, chat: turnUndone(row.chat, turn.turn, reverted) })),
    turns: s.turns.filter((t) => t.turn !== turn.turn || conflicts.length > 0),
  }))
  if (get().compare?.rev === turn.before) endCompare()
  await loadReviews()
  await refreshHistory()
  if (conflicts.length) {
    notify(`${count(reverted.length, 'file')} put back. Left as ${conflicts.length === 1 ? 'it is' : 'they are'}, because changed since the turn: ${conflicts.join(', ')}.`, 'info')
  } else notify(`${count(reverted.length, 'file')} put back as before the turn.`, 'info')
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`
}

/** Put one file back as it was at `rev`. The paper as it is now is kept in a checkpoint first. */
export async function restoreFile(path: string, rev: string, label: string): Promise<void> {
  if (!(await saveAll())) return
  const done = await api.backendTry<RestoreResult>('history.restore', { rev, paths: [path] })
  if (!done.ok) return notify(`Could not restore ${path}: ${done.message}`)
  await reread(done.result.restored, done.result.deleted)
  await refreshHistory()
  const any = done.result.restored.length + done.result.deleted.length
  notify(any ? `${path} is as it was at ${label}.` : `${path} is already as it was at ${label}.`, 'info')
}

// ---------------------------------------------------------------------------
// What was changed for each comment
// ---------------------------------------------------------------------------

/** An edit is waiting for the author's say: find the comments whose changes it would rewrite. */
export async function checkTouched(askId: string, edits: EditPreview[], forComment: string | null): Promise<void> {
  const found: Touched[] = []
  for (const edit of edits) {
    if (edit.created) continue
    const hit = await api.backendTry<Touched[]>('changes.touching', { file: edit.path, before: edit.before, after: edit.after, comment: forComment })
    if (hit.ok) for (const t of hit.result) if (!found.some((f) => f.id === t.id)) found.push(t)
  }
  if (found.length) set((s) => ({ touched: { ...s.touched, [askId]: found } }))
  for (const t of found) warnedInTurn.add(t.id)
}

/** The comments an approval card has already warned about in the turn under way. */
const warnedInTurn = new Set<string>()

/** A turn has ended: the comments whose changes it rewrote, found from its checkpoints. In a mode where edits
 * are made without asking there was no card to warn on, so the turn's own card says it. A comment a card
 * already named in this turn is not named again. */
export async function checkTurnTouched(turn: TurnDone): Promise<void> {
  const warned = new Set(warnedInTurn)
  warnedInTurn.clear()
  const got = await api.backendTry<Touched[]>('changes.turn_touched', { before: turn.before, after: turn.after, comment: turn.comment })
  if (!got.ok) return
  const found = got.result.filter((t) => !warned.has(t.id))
  if (found.length) set((s) => ({ touched: { ...s.touched, ['turn' + turn.turn]: found } }))
}

/** Set a comment's status. Marking it applied first offers the changes not yet tied to a comment,
 * so that the ones made for this comment are recorded as its own. Returns false when it is waiting
 * for that choice (the status is set when the choice is made). */
export async function beforeApplied(comment: ReviewComment): Promise<boolean> {
  if (!get().history?.ok) return true
  if (!(await saveAll())) return true
  const found = await api.backendTry<ChangeCandidate[]>('changes.candidates', { comment: comment.id })
  if (!found.ok || !found.result.length) return true
  const near = found.result.some((c) => c.near)
  set({
    applying: {
      comment: comment.id,
      candidates: found.result,
      // the changes in the comment's own paragraph are ticked to begin with; with none there, none is
      picked: Object.fromEntries(found.result.map((c) => [c.key, near && c.near])),
      busy: false,
    },
  })
  return false
}

export function pickCandidate(key: string, on: boolean): void {
  set((s) => (s.applying ? { applying: { ...s.applying, picked: { ...s.applying.picked, [key]: on } } } : {}))
}

export function cancelApplied(): void {
  set({ applying: null })
}

/** Tie the ticked changes to the comment and mark it applied. With `rest` "dismiss", the changes left
 * unticked are not offered again. */
export async function confirmApplied(setStatus: (id: string) => Promise<void>, rest: 'keep' | 'dismiss' = 'keep'): Promise<void> {
  const now = get().applying
  if (!now || now.busy) return
  set({ applying: { ...now, busy: true } })
  const keys = now.candidates.filter((c) => now.picked[c.key]).map((c) => c.key)
  try {
    if (keys.length) await api.backendCall('changes.attribute', { comment: now.comment, keys })
    if (rest === 'dismiss') await api.backendCall('changes.dismiss')
    await setStatus(now.comment)
  } catch (e) {
    notify(`Could not record the changes for ${now.comment}: ${message(e)}`)
  }
  set({ applying: null })
  await loadReviews()
  await refreshHistory()
}

let visitRun = 0

/** Resolve against the current buffer, including typing since the last history refresh. */
export async function visitChange(comment: string, change: LocatedChange): Promise<void> {
  const initial = get()
  if (editor.proposing) return notify('Finish reviewing the proposed edit first.', 'info')
  const file = change.file
  if (!allFiles(initial.info).includes(file)) return notify('This file is no longer listed in the paper.', 'info')
  const raw = editor.text(file) ?? initial.texts[file]
  if (raw === undefined) return notify('This file is no longer available.', 'info')
  const text = raw.replace(/\r\n?/g, '\n')
  const run = ++visitRun
  const result = await api.backendTry<ChangeLocation & { state: ChangeStanding }>('changes.locate', {
    comment, record: change.id, file, text,
  })
  const state = get()
  if (run !== visitRun || initial.info?.repo !== state.info?.repo || initial.active !== state.active ||
      initial.selectedComment !== state.selectedComment || initial.editVisit !== state.editVisit || editor.proposing) return
  if (!result.ok) return notify(message(result.message))
  const location = result.result
  if (location.from === null || location.to === null || location.state === 'gone') {
    refreshHistorySoon(0)
    return notify('This edit could not be located in the current paper. Use Layers to read its history.', 'info')
  }
  if ((editor.text(file) ?? state.texts[file])?.replace(/\r\n?/g, '\n') !== text) {
    return notify('This passage changed. Select the edit again.', 'info')
  }
  if (state.active !== file) await openFile(file)
  if (editor.active !== file || editor.text(file) !== text || run !== visitRun) return
  set({ editVisit: { comment, change: { ...change, ...location } }, selectedComment: comment, commentReveal: false })
}

/** Drop one recorded change from a comment: it was not made for it. */
export async function forgetChange(comment: string, record: string): Promise<void> {
  const done = await api.backendTry('changes.forget', { comment, record })
  if (!done.ok) return notify(`Could not change ${comment}: ${done.message}`)
  await loadReviews()
  await refreshHistory()
}

/** The sentence that says a comment's change was revised again, and for which comment: for its response. */
export async function noteFor(comment: string): Promise<string> {
  const got = await api.backendTry<{ note: string }>('changes.note', { comment, buffers: unsavedBuffers() })
  return got.ok ? got.result.note : ''
}

/** What `history.turns` gives for one turn. */
interface TurnRow {
  turn: string
  before: string
  after: string | null
  time: string
  meta: { comment?: string | null; assistant?: string }
  files: TurnDone['files']
}

export function showChanges(open = true): void {
  set({ changesOpen: open })
  if (!open) return
  void refreshHistory()
  void api.backendTry<TurnRow[]>('history.turns', { limit: 12 }).then((got) => {
    if (!got.ok) return
    const turns = got.result
      .filter((t) => t.after && t.files.length)
      .map((t): TurnDone => ({ turn: t.turn, before: t.before, after: t.after!, files: t.files, comment: t.meta.comment ?? null, recorded: 0 }))
    set({ turns })
  })
}

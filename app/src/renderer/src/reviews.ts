/** Review comments: loading the ledger, following the sentences they are about
 * as the text changes, and recording what was done about each. */

import type { CommentPlace, ReviewComment, ReviewRound } from '@shared/types'
import { notify, openFile, saveAll } from './actions'
import { chooseToPost, sendAfterSet } from './issues'
import { editor } from './editor/controller'
import { commentsIn } from './lib/comments'
import { loadReply } from './reply'
import { get, passesFilter, placeOf, set, type CommentFilter } from './store'
import { unwrapped } from './lib/errors'

const api = window.api
let relocateTimer: ReturnType<typeof setTimeout> | undefined
let reloadTimer: ReturnType<typeof setTimeout> | undefined
let relocateRun = 0

import { beforeApplied, confirmApplied, refreshHistorySoon } from './history'

function message(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e)
  return unwrapped(text).replace(/^error: /, '')
}

// ---------------------------------------------------------------------------
// Loading and following
// ---------------------------------------------------------------------------

export async function loadReviews(importedRound?: string): Promise<void> {
  const repo = get().info?.repo
  try {
    const [rounds, comments] = await Promise.all([
      api.backendCall<ReviewRound[]>('ledger.rounds'),
      api.backendCall<ReviewComment[]>('ledger.comments'),
    ])
    if (get().phase !== 'ready' || get().info?.repo !== repo) return
    const imported = comments.filter((c) => c.round === importedRound)
    imported.forEach((c) => { if (c.crop) crops.delete(c.crop) })
    set((s) => ({
      rounds,
      comments,
      places: imported.length ? Object.fromEntries(Object.entries(s.places).filter(([id]) => !imported.some((c) => c.id === id))) : s.places,
      selectedComment: comments.some((c) => c.id === s.selectedComment) ? s.selectedComment : null,
      commentFilter: rounds.some((r) => r.prefix === s.commentFilter.round) ? s.commentFilter : { ...s.commentFilter, round: null },
    }))
    scheduleRelocate(0)
    void loadReply()
    refreshHistorySoon()
  } catch (e) {
    notify(`Could not read the review ledger: ${message(e)}`)
  }
}

/** The ledger changed on disk (the app's own save, or anything else): read it again, once things settle. */
export function reloadReviewsSoon(): void {
  clearTimeout(reloadTimer)
  reloadTimer = setTimeout(() => void loadReviews(), 250)
}

/** Work out again where each comment's sentence is, from the files and the unsaved edits. */
export function scheduleRelocate(delay = 700): void {
  clearTimeout(relocateTimer)
  relocateTimer = setTimeout(() => void relocate(), delay)
}

async function relocate(): Promise<void> {
  if (!get().comments.length) {
    set({ places: {} })
    return
  }
  const run = ++relocateRun
  const buffers: Record<string, string> = {}
  for (const path of editor.paths()) {
    if (editor.isDirty(path)) buffers[path] = editor.text(path) ?? ''
  }
  try {
    const places = await api.backendCall<Record<string, CommentPlace>>('ledger.relocate', { buffers })
    if (run === relocateRun) set({ places })
  } catch {
    // the places already shown stay; the status bar says if the backend is down
  }
}

// ---------------------------------------------------------------------------
// Acting on a comment
// ---------------------------------------------------------------------------

export function setCommentFilter(change: Partial<CommentFilter>): void {
  set((s) => ({ commentFilter: { ...s.commentFilter, ...change } }))
}

export function selectComment(id: string | null): void {
  if (get().selectedComment !== id) set({ selectedComment: id })
}

/** The cursor is on a line: if a comment is about it, that comment is the selected one. */
export function selectAtLine(path: string, line: number): void {
  const here = commentsIn(get(), path).find((p) => p.place.line === line)
  if (here) selectComment(here.comment.id)
}

/** Select a comment and bring its sentence into view, in whichever file it is. */
export async function revealComment(id: string): Promise<void> {
  const state = get()
  const comment = state.comments.find((c) => c.id === id)
  if (!comment) return
  // a comment the filter hides is shown by widening the filter, not left invisible
  if (!passesFilter(comment, state.commentFilter)) set({ commentFilter: { round: null, status: 'all' } })
  if (!state.layout.marginOpen) set((s) => ({ layout: { ...s.layout, marginOpen: true } }))
  set({ selectedComment: id })
  const place = placeOf(get(), comment)
  if (place && place.state !== 'gone') await openFile(place.file, place.line)
  else if (comment.anchor && comment.anchor.file in get().texts) await openFile(comment.anchor.file)
  else if (!get().active) await openFile(get().info?.documents[0]?.path ?? '') // its file is gone: any file lists it
}

/** Record a status or a response in the ledger. */
export async function updateComment(id: string, change: { status?: string; response?: string }): Promise<void> {
  const comment = get().comments.find((c) => c.id === id)
  // marking a comment applied first offers the changes that are not tied to a comment yet
  if (change.status === 'applied' && comment && comment.status !== 'applied' && !get().applying) {
    if (!(await beforeApplied(comment))) return
  }
  await writeComment(id, change)
}

/** The comment's status once the changes made for it are chosen. */
export function applyChosen(rest: 'keep' | 'dismiss' = 'keep'): Promise<void> {
  return confirmApplied((id) => writeComment(id, { status: 'applied' }), rest)
}

async function writeComment(id: string, change: { status?: string; response?: string }): Promise<void> {
  try {
    // a status that disagrees with an issue's open or closed may reach GitHub: that is asked about first, and
    // here, where every way of changing a status ends (marking applied goes through other steps first)
    const comment = get().comments.find((c) => c.id === id)
    const post = change.status !== undefined && comment ? await chooseToPost(comment, change.status) : undefined
    const updated = await api.backendCall<ReviewComment>('ledger.set', { id, ...change, ...(post === undefined ? {} : { post }) })
    set((s) => ({ comments: s.comments.map((c) => (c.id === id ? updated : c)) }))
    sendAfterSet(updated, post)
    set({ rounds: await api.backendCall<ReviewRound[]>('ledger.rounds') })
    refreshHistorySoon(0)
  } catch (e) {
    notify(`Could not update ${id}: ${message(e)}`)
  }
}

/** Write where every comment is now into the ledger (what `scriptorium locate --all` does). */
export async function locateComments(): Promise<void> {
  if (!(await saveAll())) return
  try {
    const moved = await api.backendCall<unknown[]>('ledger.locate', { all: true })
    notify(moved.length === 1 ? 'The ledger now has the new place of 1 comment.' : `The ledger now has the new places of ${moved.length} comments.`, 'info')
    await loadReviews()
  } catch (e) {
    notify(`Could not update the ledger: ${message(e)}`)
  }
}

// ---------------------------------------------------------------------------
// Page crops
// ---------------------------------------------------------------------------

const crops = new Map<string, Promise<string>>()

/** A comment's page crop as a data: URL, read once. */
export function cropUrl(path: string): Promise<string> {
  let url = crops.get(path)
  if (!url) {
    url = api.image(path)
    crops.set(path, url)
    url.catch(() => crops.delete(path))
  }
  return url
}

export { commentsIn, isLedgerFile, removedFrom, type PlacedComment } from './lib/comments'

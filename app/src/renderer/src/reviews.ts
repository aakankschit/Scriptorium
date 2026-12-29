/** Review comments: loading the ledger, following the sentences they are about
 * as the text changes, and recording what was done about each. */

import type { CommentPlace, ReviewComment, ReviewRound } from '@shared/types'
import { notify, openFile, rememberPaper, saveAll, setLayout } from './actions'
import { chooseToPost, sendAfterSet } from './issues'
import { editor } from './editor/controller'
import { commentsIn } from './lib/comments'
import { commentMode } from './lib/commentRail'
import { loadReply } from './reply'
import { chatsCoverPaper, get, passesFilter, placeOf, set, type AppState, type CommentFilter } from './store'
import { unwrapped } from './lib/errors'

const api = window.api
let relocateTimer: ReturnType<typeof setTimeout> | undefined
let reloadTimer: ReturnType<typeof setTimeout> | undefined
let relocateRun = 0
let reviewsRun = 0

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
  const run = ++reviewsRun
  try {
    const [rounds, comments] = await Promise.all([
      api.backendCall<ReviewRound[]>('ledger.rounds'),
      api.backendCall<ReviewComment[]>('ledger.comments'),
    ])
    if (run !== reviewsRun || get().phase !== 'ready' || get().info?.repo !== repo) return
    relocateRun++
    const imported = comments.filter((c) => c.round === importedRound)
    const anchors = new Map(comments.map((c) => [c.id, c.anchor]))
    imported.forEach((c) => { if (c.crop) crops.delete(c.crop) })
    set((s) => ({
      rounds,
      comments,
      // Preserve a relocated card during refresh, unless its anchor changed.
      places: Object.fromEntries(s.comments.flatMap((c) => {
        const next = anchors.get(c.id)
        return s.places[c.id] && c.round !== importedRound && next && next.file === c.anchor?.file &&
          next.line === c.anchor.line && next.text === c.anchor.text ? [[c.id, s.places[c.id]]] : []
      })),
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

export function commentDisplay(s: AppState, width: number) {
  // Keep issue cards and drafts beside the editor when they fit. On a
  // narrow screen, only a user action should open a drawer over the paper.
  if (s.editVisit && !s.composer) return commentMode(s.layout, width, false)
  const issues = s.commentDrafts.length > 0 || s.rounds.some((r) => r.source === 'github')
  if (issues && !s.issuesMinimized && commentMode(s.layout, width, true) === 'inline') return 'inline'
  return commentMode(s.layout, width, s.commentReveal)
}

export function minimizeComments(): void {
  set({ commentReveal: false, issuesMinimized: true })
  requestAnimationFrame(() => {
    if (document.activeElement === document.body) {
      const rail = document.querySelector('.comment-rail')
      const target = rail?.querySelector<HTMLButtonElement>('[aria-current="true"]') ?? rail?.querySelector('button')
      target?.focus({ preventScroll: true })
    }
  })
}

/** The title button and View shortcut control the markers, never a particular thread. */
export function toggleComments(): void {
  const s = get()
  if (!s.rounds.length && !s.composer && !s.commentDrafts.length) return
  const grid = chatsCoverPaper(s)
  set({ commentReveal: false, issuesMinimized: false, chatView: grid ? 'paper' : s.chatView })
  setLayout({ marginOpen: grid || !s.layout.marginOpen })
}

export function setCommentFilter(change: Partial<CommentFilter>): void {
  set((s) => ({ commentFilter: { ...s.commentFilter, ...change } }))
  rememberPaper()
}

/** Cursor movement highlights a marker without opening or changing a thread. */
export function selectAtLine(path: string, line: number): void {
  const state = get()
  if (state.commentReveal) return
  const here = commentsIn(state, path).find((p) => p.place.line === line)
  if (here && here.comment.id !== state.selectedComment) set({ selectedComment: here.comment.id })
}

/** Only a user activating a comment opens its panel. */
export function revealComment(id: string): Promise<void> {
  return navigateToComment(id, true)
}

/** Imports and assistant navigation point to the sentence with the panel minimized. */
export async function navigateToComment(id: string, expand = false): Promise<void> {
  const state = get()
  const comment = state.comments.find((c) => c.id === id)
  if (!comment) return
  // a comment the filter hides is shown by widening the filter, not left invisible
  if (!passesFilter(comment, state.commentFilter)) {
    const all = { ...state.commentFilter, status: 'all' as const }
    set({ commentFilter: passesFilter(comment, all) ? all : { round: null, status: 'all' } })
  }
  const place = placeOf(state, comment)
  if (place && place.state !== 'gone' && place.file in state.texts) {
    // Re-opening the active file would dismiss a pending assistant edit preview.
    if (place.file === state.active) editor.goto(place.line)
    else await openFile(place.file, place.line)
  } else if (comment.anchor && comment.anchor.file in state.texts) {
    if (comment.anchor.file !== state.active) await openFile(comment.anchor.file)
  } else if (!get().active) await openFile(get().info?.documents[0]?.path ?? '') // its file is gone: any file lists it
  if (get().info?.repo !== state.info?.repo) return
  // Cursor changes may pick the first of several comments on one line.
  set({ selectedComment: id, commentReveal: expand, editVisit: null })
  if (!get().layout.marginOpen) setLayout({ marginOpen: true })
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
  const repo = get().info?.repo
  try {
    // a status that disagrees with an issue's open or closed may reach GitHub: that is asked about first, and
    // here, where every way of changing a status ends (marking applied goes through other steps first)
    const comment = get().comments.find((c) => c.id === id)
    const post = change.status !== undefined && comment ? await chooseToPost(comment, change.status) : undefined
    if (get().info?.repo !== repo) return
    const updated = await api.backendCall<ReviewComment>('ledger.set', { id, ...change, ...(post === undefined ? {} : { post }) })
    if (get().info?.repo !== repo) return
    set((s) => {
      let responseDrafts = s.responseDrafts
      if (change.response !== undefined && responseDrafts[id]?.trim() === change.response) {
        responseDrafts = { ...responseDrafts }
        delete responseDrafts[id]
      }
      return { responseDrafts, comments: s.comments.map((c) => (c.id === id ? updated : c)) }
    })
    sendAfterSet(updated, post)
    const rounds = await api.backendCall<ReviewRound[]>('ledger.rounds')
    if (get().info?.repo !== repo) return
    set({ rounds })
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

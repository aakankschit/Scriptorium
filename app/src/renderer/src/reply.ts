/** The reply to a round of comments, kept in a Google Doc: making the Doc,
 * bringing it up to date as the answers change, showing it, sharing it, and
 * reading and answering the comments people make in it. */

import type { GoogleStatus, ReplyAccess, ReplyRound, ReplyState, ReplyThread, ShareRole, TroubleKind } from '@shared/types'
import { notify, saveAll, setLayout } from './actions'
import { plain } from './lib/replyStatus'
import { SyncQueue } from './lib/syncQueue'
import { dockTab, get, hasReplyRounds, set, type AppState, type ReplyShow, type ReplySync, type ReplyThreads, type ReplyView } from './store'

const api = window.api
/** How long after the last change to an answer the Doc is updated: a run of edits is one upload. */
const DELAY = 2500
/** How long after Google could not be reached it is tried again. */
const RETRY = 60_000

let loadRun = 0
/** Rounds whose next update makes the Doc, or goes ahead without checking that anything changed. */
const creating = new Set<string>()
const forced = new Set<string>()
const queue = new SyncQueue((prefix) => push(prefix), DELAY)

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

function roundOf(prefix: string): ReplyRound | undefined {
  return get().replies.find((r) => r.prefix === prefix)
}

function putRound(round: ReplyRound): void {
  set((s) => ({ replies: s.replies.map((r) => (r.prefix === round.prefix ? round : r)) }))
}

function setSync(prefix: string, sync: ReplySync | null): void {
  set((s) => {
    const { [prefix]: _old, ...rest } = s.replySync
    return { replySync: sync ? { ...rest, [prefix]: sync } : rest }
  })
}

function setView(prefix: string, change: Partial<ReplyView> | null): void {
  set((s) => {
    const { [prefix]: old, ...rest } = s.replyViews
    return { replyViews: change ? { ...rest, [prefix]: { ...(old ?? { version: 0, loading: false }), ...change } } : rest }
  })
}

function failed(prefix: string, message: string, kind: TroubleKind | null): void {
  setSync(prefix, { phase: 'failed', error: message, kind })
}

/** The Reply pane is on screen, showing this round. */
function showing(prefix: string): boolean {
  const s = get()
  return s.layout.dockOpen && dockTab(s) === 'reply' && s.replyRound === prefix
}

/** The round the pane shows: the one it showed, else the one the comments are filtered to, else one with work left. */
function pickRound(state: AppState, rounds: ReplyRound[]): string | null {
  const has = (prefix: string | null): boolean => !!prefix && rounds.some((r) => r.prefix === prefix)
  if (has(state.replyRound)) return state.replyRound
  if (has(state.commentFilter.round)) return state.commentFilter.round
  return (rounds.find((r) => r.open.length > 0) ?? rounds[rounds.length - 1])?.prefix ?? null
}

/** A new paper: nothing of the last one's replies carries over. */
export function resetReply(): void {
  loadRun++
  queue.clear()
  creating.clear()
  forced.clear()
  threadRuns.clear()
  set({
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
    googleBusy: false,
  })
}

// ---------------------------------------------------------------------------
// Keeping the Doc up to date
// ---------------------------------------------------------------------------

/** Read where each round's reply stands, and update the Docs that are behind. Called whenever the ledger was read. */
export async function loadReply(): Promise<void> {
  if (!hasReplyRounds(get().rounds)) {
    set({ replies: [], people: [], replyRound: null })
    return
  }
  const run = ++loadRun
  const [google, state] = await Promise.all([
    api.backendTry<GoogleStatus>('google.status'),
    api.backendTry<ReplyState>('reply.rounds'),
  ])
  if (run !== loadRun) return
  if (google.ok) set({ google: google.result })
  if (!state.ok) return
  // the round of GitHub issues has no reply document: the backend leaves it out, and so does this
  const issueRounds = new Set(get().rounds.filter((r) => r.source === 'github').map((r) => r.prefix))
  const replies = state.result.rounds.filter((r) => !issueRounds.has(r.prefix))
  set((s) => ({
    replies,
    people: state.result.people,
    replyRound: pickRound(s, replies),
  }))
  const { settings, google: signIn, replySync } = get()
  if (!settings?.replyAuto || signIn?.signed_in === false) return
  for (const round of replies) {
    const sync = replySync[round.prefix]
    // signing in again, or making a deleted Doc again, is for the person to do
    const stuck = sync?.phase === 'failed' && (sync.kind === 'sign-in' || sync.kind === 'gone')
    if (round.doc && round.stale && !stuck) schedule(round.prefix)
  }
}

function schedule(prefix: string): void {
  if (!get().replySync[prefix]) setSync(prefix, { phase: 'waiting' })
  queue.request(prefix)
}

/** One update of one round's Doc. It runs in the queue, so never twice at once for a round. */
async function push(prefix: string): Promise<void> {
  const create = creating.delete(prefix)
  const force = forced.delete(prefix) || create
  if (!force) {
    // asked for because the answers changed: an update that ran meanwhile may have taken them along
    const state = await api.backendTry<ReplyState>('reply.rounds')
    const round = state.ok ? state.result.rounds.find((r) => r.prefix === prefix) : undefined
    if (round && (!round.doc || !round.stale)) {
      putRound(round)
      if (get().replySync[prefix]?.phase === 'waiting') setSync(prefix, null)
      return
    }
  }
  setSync(prefix, { phase: 'updating' })
  const answer = await api.backendTry<ReplyRound>('reply.update', { round: prefix, create })
  if (!get().replies.some((r) => r.prefix === prefix)) return // another paper was opened meanwhile
  if (!answer.ok) {
    failed(prefix, answer.message, answer.kind)
    if (answer.kind === 'offline') queue.request(prefix, RETRY)
    if (create) notify('The Google Doc could not be made: ' + plain(answer.message).split('\n')[0])
    return
  }
  putRound(answer.result)
  setSync(prefix, null)
  if (create) {
    notify('The Google Doc is made. Only you can open it until you share it.', 'info')
    setThreads(prefix, null) // a new Doc has no comments of the old one's
  }
  // the copy of the Doc is fetched again where it is on show, and otherwise when it next is
  if (showing(prefix) && get().replyShow === 'doc') void refreshView(prefix)
  else setView(prefix, null)
  if (showing(prefix)) void loadThreads(prefix)
}

/** Make the round's Google Doc: the one step that puts something in Drive without an answer having changed. */
export function createDoc(prefix: string): void {
  creating.add(prefix)
  queue.now(prefix)
}

/** Update the round's Doc now, whether or not the app thinks it is behind. */
export function updateNow(prefix: string | null = get().replyRound): void {
  if (!prefix || !roundOf(prefix)?.doc) return
  forced.add(prefix)
  queue.now(prefix)
}

export function setReplyAuto(on: boolean): void {
  const settings = get().settings
  if (settings) set({ settings: { ...settings, replyAuto: on } })
  void api.updateSettings({ replyAuto: on })
  if (on) void loadReply()
  else {
    for (const round of get().replies) {
      queue.cancel(round.prefix)
      if (get().replySync[round.prefix]?.phase === 'waiting') setSync(round.prefix, null)
    }
  }
}

// ---------------------------------------------------------------------------
// The diff
// ---------------------------------------------------------------------------

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  const { [key]: _gone, ...rest } = record
  return rest
}

/** Build the round's diff PDF: what changed since the version the reviewer read, with every
 * comment's ID in the margin. It takes minutes the first time. Then the Doc, which links it
 * and cites its pages, is brought up to date. */
export async function buildDiff(prefix: string | null = get().replyRound, rebuild = false): Promise<void> {
  if (!prefix || !roundOf(prefix)?.base || get().replyDiffing[prefix]) return
  if (!(await saveAll())) return // the diff is of the files as they are saved
  set((s) => ({ replyDiffing: { ...s.replyDiffing, [prefix]: Date.now() }, replyDiffErrors: without(s.replyDiffErrors, prefix) }))
  const answer = await api.replyDiff(prefix, rebuild)
  if (!get().replies.some((r) => r.prefix === prefix)) return // another paper was opened meanwhile
  set((s) => ({ replyDiffing: without(s.replyDiffing, prefix) }))
  if (!answer.ok) {
    set((s) => ({ replyDiffErrors: { ...s.replyDiffErrors, [prefix]: plain(answer.message) } }))
    notify('The diff could not be built.')
    return
  }
  putRound(answer.result)
  notify('The diff is built.', 'info')
  if (answer.result.doc && get().settings?.replyAuto) updateNow(prefix)
}

export function setReplyShow(show: ReplyShow): void {
  set({ replyShow: show })
}

/** Bring a row of the table into view, where its response is written. */
export function showRow(id: string): void {
  set({ replyShow: 'edit' })
  requestAnimationFrame(() => document.querySelector(`.reply-edit [data-row="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'center' }))
}

// ---------------------------------------------------------------------------
// Showing the Doc
// ---------------------------------------------------------------------------

export function showReply(prefix?: string | null): void {
  if (prefix && roundOf(prefix)) set({ replyRound: prefix })
  setLayout({ dockOpen: true, dockTab: 'reply' })
}

export function setReplyRound(prefix: string): void {
  set({ replyRound: prefix, shareOpen: false })
}

/** Fetch the round's Doc from Google as it is now, for the pane to show. */
export async function refreshView(prefix: string): Promise<void> {
  if (!roundOf(prefix)?.doc || get().replyViews[prefix]?.loading) return
  setView(prefix, { loading: true })
  const answer = await api.replyView(prefix)
  if (!get().replies.some((r) => r.prefix === prefix)) return
  if (answer.ok) {
    setView(prefix, { path: answer.result.path, version: (get().replyViews[prefix]?.version ?? 0) + 1, loading: false, error: undefined })
  } else {
    setView(prefix, { loading: false, error: plain(answer.message) })
    // signing in again, or making the Doc again, is what the pane then offers
    if (answer.kind === 'sign-in' || answer.kind === 'gone') failed(prefix, answer.message, answer.kind)
  }
}

/** Fetch the round's Doc if the pane has no copy of it yet. */
export function ensureView(prefix: string): void {
  const view = get().replyViews[prefix]
  if (roundOf(prefix)?.doc && !view?.path && !view?.loading && !view?.error) void refreshView(prefix)
}

export function openDoc(prefix: string): void {
  const url = roundOf(prefix)?.doc?.url
  if (url) window.open(url) // the main process hands a web link to the browser
}

export async function copyLink(prefix: string): Promise<void> {
  const url = roundOf(prefix)?.doc?.url
  if (!url) return
  try {
    await navigator.clipboard.writeText(url)
    notify('The link to the Google Doc is on the clipboard.', 'info')
  } catch {
    notify(url, 'info')
  }
}

// ---------------------------------------------------------------------------
// The comments people make in the Doc
// ---------------------------------------------------------------------------

/** How long the comments read from Google are taken as current when the window is come back to. */
const THREADS_FRESH = 60_000
const threadRuns = new Map<string, number>()

function setThreads(prefix: string, change: Partial<ReplyThreads> | null): void {
  set((s) => {
    const { [prefix]: old, ...rest } = s.replyThreads
    return { replyThreads: change ? { ...rest, [prefix]: { ...(old ?? { list: [], loading: false, at: 0 }), ...change } } : rest }
  })
}

function putThread(prefix: string, thread: ReplyThread): void {
  const list = get().replyThreads[prefix]?.list ?? []
  setThreads(prefix, { list: list.some((t) => t.id === thread.id) ? list.map((t) => (t.id === thread.id ? thread : t)) : [...list, thread] })
}

/** Read the comments in the round's Doc from Google, as they are now. */
export async function loadThreads(prefix: string): Promise<void> {
  if (!roundOf(prefix)?.doc || get().google?.signed_in === false) return
  const run = (threadRuns.get(prefix) ?? 0) + 1
  threadRuns.set(prefix, run)
  setThreads(prefix, { loading: true })
  const answer = await api.backendTry<ReplyThread[]>('reply.threads', { round: prefix })
  if (threadRuns.get(prefix) !== run || !roundOf(prefix)) return // read again meanwhile, or another paper was opened
  if (answer.ok) setThreads(prefix, { list: answer.result, loading: false, error: undefined, at: Date.now() })
  else {
    setThreads(prefix, { loading: false, error: plain(answer.message), at: Date.now() })
    // signing in again, or making the Doc again, is what the pane then offers
    if (answer.kind === 'sign-in' || answer.kind === 'gone') failed(prefix, answer.message, answer.kind)
  }
}

/** Read the round's comments if they have not been read, or (with `stale`) not for a while. */
export function ensureThreads(prefix: string, stale = false): void {
  const have = get().replyThreads[prefix]
  if (have?.loading) return
  if (!have || (stale && Date.now() - have.at > THREADS_FRESH)) void loadThreads(prefix)
}

/** Fetch everything the pane shows of the round from Google again. */
export function refreshReply(prefix: string): void {
  if (get().replyShow === 'doc') void refreshView(prefix)
  else setView(prefix, null)
  void loadThreads(prefix)
}

/** Add a comment to the round's Doc, about one row (`on`) or about the whole reply.
 * Everyone the Doc is shared with can read it. Returns what went wrong, or null. */
export async function postComment(prefix: string, text: string, on: string | null): Promise<string | null> {
  const answer = await api.backendTry<ReplyThread>('reply.comment', { round: prefix, text, ...(on ? { on } : {}) })
  if (!answer.ok) {
    if (answer.kind === 'sign-in' || answer.kind === 'gone') failed(prefix, answer.message, answer.kind)
    return plain(answer.message)
  }
  putThread(prefix, answer.result)
  return null
}

/** Reply to a comment in the round's Doc, and resolve it or open it again. Returns what went wrong, or null. */
export async function answerThread(prefix: string, thread: string, text: string, action: 'resolve' | 'reopen' | null = null): Promise<string | null> {
  const params = { round: prefix, thread, ...(text.trim() ? { text: text.trim() } : {}), ...(action ? { action } : {}) }
  const answer = await api.backendTry<ReplyThread>('reply.answer', params)
  if (!answer.ok) {
    if (answer.kind === 'sign-in' || answer.kind === 'gone') failed(prefix, answer.message, answer.kind)
    return plain(answer.message)
  }
  putThread(prefix, answer.result)
  return null
}

// ---------------------------------------------------------------------------
// Sharing, and signing in
// ---------------------------------------------------------------------------

/** Give people access to the round's Doc. Returns what went wrong, or null. */
export async function shareDoc(
  prefix: string,
  emails: string[],
  role: ShareRole,
  message: string,
  tell: boolean,
): Promise<string | null> {
  const answer = await api.backendTry<ReplyRound>('reply.share', { round: prefix, emails, role, message, notify: tell })
  if (!answer.ok) {
    if (answer.kind === 'sign-in') failed(prefix, answer.message, answer.kind)
    void loadReply() // some may have been shared with before it failed
    return plain(answer.message)
  }
  putRound(answer.result)
  notify(emails.length === 1 ? `Shared with ${emails[0]}.` : `Shared with ${emails.length} people.`, 'info')
  return null
}

/** Who can open the round's Doc, as Google has it; null if Google could not be asked. */
export async function fetchAccess(prefix: string): Promise<ReplyAccess[] | null> {
  const answer = await api.backendTry<ReplyAccess[]>('reply.access', { round: prefix })
  return answer.ok ? answer.result : null
}

/** Sign in to Google in the browser. The first time, the OAuth client file is asked for. */
export async function signIn(onError?: (message: string) => void): Promise<void> {
  if (get().googleBusy) return
  const params: Record<string, unknown> = {}
  if (!get().google?.client) {
    const file = await api.pickGoogleClient()
    if (!file) return
    params.client = file
  }
  set({ googleBusy: true })
  const answer = await api.backendTry<GoogleStatus>('google.login', params)
  set({ googleBusy: false })
  if (!answer.ok) {
    const message = 'The Google sign-in did not finish: ' + plain(answer.message).split('\n')[0]
    if (onError) onError(message)
    else notify(message)
    return
  }
  // what failed for want of a sign-in can go ahead
  set((s) => ({
    google: answer.result,
    replySync: Object.fromEntries(Object.entries(s.replySync).filter(([, sync]) => sync.kind !== 'sign-in')),
    replyViews: Object.fromEntries(Object.entries(s.replyViews).filter(([, view]) => !view.error)),
    replyThreads: Object.fromEntries(Object.entries(s.replyThreads).filter(([, threads]) => !threads.error)),
  }))
  notify(`Signed in to Google${answer.result.account ? ' as ' + answer.result.account : ''}.`, 'info')
  await loadReply()
}

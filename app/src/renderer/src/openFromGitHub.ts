/** Open from GitHub: sign in if needed, choose one of the account's repositories and where to put it, copy it, then open
 * it as a paper. A repository that is not set up for Scriptorium opens the way any folder does. */

import { notify, openPaper } from './actions'
import { unwrapped } from './lib/errors'
import { filterRepos, type OpenFromGitHubState } from './lib/sync'
import { cancelSignIn, signInToGitHub } from './issues'
import { get, set } from './store'

const api = window.api

function state(): OpenFromGitHubState | null {
  return get().openFromGitHub
}

function change(part: Partial<OpenFromGitHubState>): void {
  const now = state()
  if (now) set({ openFromGitHub: { ...now, ...part } })
}

function message(e: unknown): string {
  return unwrapped(e instanceof Error ? e.message : String(e)).replace(/^(Error|RpcFailure): /, '').replace(/^error: /, '')
}

/** Counts the times the window was opened: an answer to an earlier opening is dropped. */
let openSeq = 0

/** The folder a new paper most likely goes in: beside the one opened last. */
function firstParent(): string {
  const last = get().settings?.recent?.[0]
  if (!last) return ''
  const cut = Math.max(last.lastIndexOf('/'), last.lastIndexOf('\\'))
  return cut > 0 ? last.slice(0, cut) : ''
}

export function listenToCloneLog(): () => void {
  return api.onGithubCloneLog((line) => {
    const now = state()
    if (now) change({ log: (now.log + line + '\n').slice(-100_000) })
  })
}

export async function openFromGitHub(): Promise<void> {
  if (state()) return
  const phase = get().phase
  if (phase === 'loading' || phase === 'opening') return
  const seq = ++openSeq
  set({ openFromGitHub: { phase: 'checking', account: null, repos: [], query: '', picked: null, parent: firstParent(), log: '', error: null } })
  let account = null
  try {
    account = await api.githubAccount()
  } catch (e) {
    if (seq === openSeq) change({ phase: 'failed', error: message(e) })
    return
  }
  if (seq !== openSeq || !state()) return
  change({ account })
  if (!account.installed) return change({ phase: 'failed', error: account.why ?? 'GitHub’s sign-in program is not installed with this copy of Scriptorium.' })
  if (!account.signed_in) return change({ phase: 'signin' })
  await loadRepos(seq)
}

async function loadRepos(seq = openSeq): Promise<void> {
  change({ phase: 'loading', error: null })
  try {
    const repos = await api.githubRepos()
    if (seq !== openSeq || !state()) return
    change({ phase: 'list', repos })
  } catch (e) {
    if (seq === openSeq) change({ phase: 'failed', error: message(e) })
  }
}

export function reloadRepos(): void {
  if (state()) void loadRepos()
}

/** Sign in from this window: the one-time code is shown (the sign-in pieces are the GitHub window's own). */
export async function signInHere(): Promise<void> {
  const seq = openSeq
  await signInToGitHub()
  if (seq !== openSeq || !state()) return
  const sign = get().githubSignIn
  if (sign.phase === 'failed') return
  let account = null
  try {
    account = await api.githubAccount()
  } catch (e) {
    return change({ phase: 'failed', error: message(e) })
  }
  if (!state()) return
  change({ account })
  if (account.signed_in) await loadRepos(seq)
  else change({ phase: 'signin' })
}

export function closeOpenFromGitHub(): void {
  const now = state()
  if (!now || now.phase === 'cloning') return
  const sign = get().githubSignIn.phase
  if (now.phase === 'signin' && (sign === 'waiting' || sign === 'starting')) void cancelSignIn()
  openSeq++
  set({ openFromGitHub: null })
}

export function setQuery(query: string): void {
  change({ query })
}

export function pickRepo(slug: string): void {
  change({ picked: slug, error: null })
}

export function visibleRepos(): ReturnType<typeof filterRepos> {
  const now = state()
  return now ? filterRepos(now.repos, now.query) : []
}

export async function chooseParent(): Promise<void> {
  const now = state()
  if (!now) return
  const folder = await api.pickCloneParent(now.parent)
  if (folder) change({ parent: folder, error: null })
}

/** Copy the repository into `parent/<name>`, showing what git says, then open it. */
export async function cloneAndOpen(): Promise<void> {
  const now = state()
  if (!now || now.phase === 'cloning' || !now.picked || !now.parent) return
  const seq = openSeq
  change({ phase: 'cloning', log: '', error: null })
  let folder: string
  try {
    folder = await api.githubClone(now.picked, now.parent)
  } catch (e) {
    // the sentence says what to do (a folder that has things in it, a name that is not a repository's); the list stays
    if (seq === openSeq && state()) change({ phase: 'list', error: message(e) })
    return
  }
  if (seq !== openSeq || !state()) return
  set({ openFromGitHub: null })
  openSeq++
  // a paper already open keeps its window: the new one opens in another, as Open Paper does
  if (get().phase === 'ready') api.newWindow(folder)
  else await openPaper(folder)
  notify(`Copied ${now.picked} to ${folder} and opened it.`, 'info')
}

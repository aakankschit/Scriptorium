/** Getting coauthors' versions: the decisions that need no window, so that they can be tested without one.
 * The words a person reads for every result of getting the latest, how a failure is explained, how a file in
 * conflict is cut into passages and put back together, how often GitHub is asked, and the repository search. */

import type { ConflictFile, GitHubRepoChoice, PullResult } from '@shared/types'

// ---------------------------------------------------------------------------
// The words
// ---------------------------------------------------------------------------

export function count(n: number, noun: string, plural = `${noun}s`): string {
  return `${n} ${n === 1 ? noun : plural}`
}

/** "a.qmd", "a.qmd and b.qmd", "a.qmd, b.qmd and 2 more": file names for a sentence. */
export function nameFiles(files: string[], shown = 3): string {
  const names = files.map((f) => f.slice(f.lastIndexOf('/') + 1))
  if (names.length <= 1) return names.join('')
  if (names.length <= shown) return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
  return `${names.slice(0, shown).join(', ')} and ${names.length - shown} more`
}

export interface Outcome {
  tone: 'ok' | 'info' | 'warn'
  text: string
}

/** What a person reads for each state `sync.pull` can end in. */
export function pullOutcome(result: PullResult): Outcome {
  switch (result.state) {
    case 'current':
      return { tone: 'ok', text: 'You already have the latest: your coauthors have no versions you are missing.' }
    case 'merged': {
      const n = result.versions
      const files = result.files.length ? `, which changed ${count(result.files.length, 'file')}` : ''
      return { tone: 'ok', text: `Brought in ${count(n, 'version')} from your coauthors${files}. The open files, the comments and the preview are up to date.` }
    }
    case 'needs_version': {
      const n = result.files.length
      return {
        tone: 'warn',
        text: `${count(n, 'file')} you changed ${n === 1 ? 'is' : 'are'} also changed by your coauthors (${nameFiles(result.files)}). Save a version of ${n === 1 ? 'it' : 'them'} first, so that nothing you wrote can be lost, then get the latest.`,
      }
    }
    case 'conflicts': {
      const n = result.files.length
      return { tone: 'warn', text: `You and a coauthor changed the same words in ${count(n, 'file')}. Choose what to keep in ${n === 1 ? 'it' : 'each'}: nothing is final until you finish.` }
    }
  }
}

/** What finishing says. */
export function finishedOutcome(versions: number, files: number): Outcome {
  return { tone: 'ok', text: `Done: ${count(versions, 'version')} from your coauthors ${versions === 1 ? 'is' : 'are'} in, and your choices are saved as a version${files ? ` (${count(files, 'file')} changed)` : ''}.` }
}

export const CANCELLED: Outcome = { tone: 'info', text: 'Cancelled. The paper is as it was before you got the latest.' }

export type FailureKind = 'identity' | 'offline' | 'signin' | 'noaccess' | 'noremote' | 'unfinished' | 'behind' | 'other'

export interface Failure {
  kind: FailureKind
  /** What happened and what to do, in a sentence or two. */
  sentence: string
  /** What the backend or git said, for the person who wants it; null when there is nothing more. */
  details: string | null
}

const GIT_SAID = /\n*\s*Git said:\s*\n?/

/** The kind the backend names (a JSON-RPC error's `data`, or `sync.status`'s `kind`), as a failure kind; null for none. */
export function kindOf(named: string | null | undefined): FailureKind | null {
  switch (named) {
    case 'identity': return 'identity'
    case 'offline': return 'offline'
    case 'signed-out': return 'signin'
    case 'no-access': return 'noaccess'
    case 'no-remote': return 'noremote'
    case 'unfinished': return 'unfinished'
    case 'behind': return 'behind'
    case 'other': return 'other'
    default: return null
  }
}

/** The text match, for a backend that names no kind. */
function guessKind(text: string): FailureKind {
  if (/Git does not know your name and email/i.test(text)) return 'identity'
  if (/has no remote|no remote\b/i.test(text)) return 'noremote'
  if (/Authentication failed|could not read (Username|Password)|terminal prompts disabled|Permission denied|Repository not found|returned error: (401|403)/i.test(text)) return 'signin'
  if (/did not answer|Could not reach|Could not resolve host|unable to access|Network is unreachable|timed out|Connection (refused|reset)|offline|SSL|early EOF/i.test(text)) return 'offline'
  return 'other'
}

const SENTENCES: Record<Exclude<FailureKind, 'other'>, string> = {
  identity: 'Git does not know your name and email yet, and saving or getting versions signs them with it.',
  noremote: 'This paper is not connected to a repository, so there are no coauthors’ versions to get. Open the paper from GitHub (File, Open from GitHub…) to share it with them.',
  signin: 'GitHub did not accept your sign-in for this paper. Sign in to GitHub (the item at the right of the status bar), check that you can open the repository there, then try again.',
  noaccess: 'GitHub says this account cannot open the paper’s repository. Check that you can open it on GitHub, or ask its owner to add you, then try again.',
  offline: 'Could not reach GitHub. Check your internet connection and try again: nothing in your paper has changed.',
  unfinished: 'Getting the latest is not finished: choose what to keep in the files in conflict first.',
  behind: 'Your coauthors have versions this computer does not have. Get the latest first, then push.',
}

/**
 * A failure of saving or getting versions, in words that say what to do. The backend's kind decides the sentence; only when
 * none arrives is the text read for one. The backend's own sentence goes under Details.
 */
export function explainFailure(raw: string, named?: string | null): Failure {
  const text = raw.replace(/^(Error|RpcFailure): /, '').replace(/^error: /, '').trim()
  const kind = kindOf(named) ?? guessKind(text)
  if (kind !== 'other') return { kind, sentence: SENTENCES[kind], details: text || null }
  const [lead, ...rest] = text.split(GIT_SAID)
  return { kind, sentence: (lead || text || 'Something went wrong.').trim(), details: rest.join('\n').trim() || null }
}

/** The email GitHub keeps private for a person, for versions saved on their computer: `ID+LOGIN@…`, or the older `LOGIN@…`
 * form only when the account's number is not known. */
export function noreplyEmail(login: string, id?: number | null): string {
  return id ? `${id}+${login}@users.noreply.github.com` : `${login}@users.noreply.github.com`
}

/** The name and email the account offers: its name (or login) and its public email, or the private address when it has none. */
export function identityFromAccount(account: { login: string; name?: string | null; id?: number | null; email?: string | null }): { name: string; email: string } {
  return { name: account.name || account.login, email: account.email || noreplyEmail(account.login, account.id) }
}

/** Who made a version, as the paper knows them: a coauthor whose GitHub login or email matches the author is shown by name. */
export function authorName(author: string | null | undefined, coauthors: { name: string; email: string | null; github: string | null }[]): string | null {
  if (!author) return null
  const key = author.trim().toLowerCase().replace(/^@/, '')
  const found = coauthors.find((c) => (c.github && c.github.toLowerCase() === key) || (c.email && c.email.toLowerCase() === key))
  return found?.name || author.trim()
}

// ---------------------------------------------------------------------------
// How often GitHub is asked
// ---------------------------------------------------------------------------

/** The window that is regained looks for new versions at most this often. */
export const CHECK_EVERY_MS = 5 * 60 * 1000

/** Whether to ask GitHub now whether coauthors have versions waiting. Opening the paper and asking always do (unless a
 * look is under way); coming back to the window only after five minutes. */
export function checkDue(now: number, last: number | null, busy: boolean, why: 'open' | 'focus' | 'asked'): boolean {
  if (busy) return false
  if (why !== 'focus') return true
  return last === null || now - last >= CHECK_EVERY_MS
}

// ---------------------------------------------------------------------------
// The repository list
// ---------------------------------------------------------------------------

/** The repositories whose name or description holds every word typed (case ignored), in the order given. */
export function filterRepos(repos: GitHubRepoChoice[], query: string): GitHubRepoChoice[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return repos
  return repos.filter((r) => {
    const hay = `${r.slug} ${r.description ?? ''}`.toLowerCase()
    return words.every((w) => hay.includes(w))
  })
}

/** The name of the folder a repository is copied into (main's `cloneName`): `owner/paper.git` gives `paper`. */
export function cloneFolderName(slug: string): string | null {
  const found = /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})$/.exec(slug.trim())
  return found && found[2] !== '.' && found[2] !== '..' ? found[2].replace(/\.git$/, '') || null : null
}

/** The whole folder a repository will be made in: the chosen folder, then the repository's name. */
export function cloneFolder(parent: string, slug: string, windows = false): string | null {
  const name = cloneFolderName(slug)
  if (!name || !parent) return null
  const sep = windows ? '\\' : '/'
  return parent.replace(/[\\/]+$/, '') + sep + name
}

// ---------------------------------------------------------------------------
// A file in conflict: passages
// ---------------------------------------------------------------------------

export type Piece = { kind: 'text'; text: string } | { kind: 'passage'; ours: string; theirs: string }

export type Choice = 'ours' | 'theirs' | 'both'

/** What a person has decided for one passage: nothing yet, or one of the choices, with the words that result
 * (which they may then edit by hand: `edited`). */
export interface Pick {
  choice: Choice | null
  text: string
  edited: boolean
}

const OPEN = /^<{7}(?: .*)?$/
const BASE = /^\|{7}(?: .*)?$/
const SEP = /^={7}$/
const CLOSE = /^>{7}(?: .*)?$/

function lines(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+/g) ?? []
}

function bare(line: string): string {
  return line.replace(/\r?\n$/, '')
}

/** The line ending a text uses: CRLF when its first line ends so. */
export function lineEnding(text: string): '\r\n' | '\n' {
  const at = text.indexOf('\n')
  return at > 0 && text[at - 1] === '\r' ? '\r\n' : '\n'
}

/**
 * A file with git's conflict markers, cut into the text between and the passages in conflict. Every line keeps its own
 * ending, so that putting the pieces back together changes nothing but the passages. A `|||||||` section (the text both
 * sides started from) is left out. Null when the markers are not whole: a passage that never closes, or one inside another.
 */
export function splitConflicts(text: string): Piece[] | null {
  const pieces: Piece[] = []
  let plain = ''
  let ours = ''
  let theirs = ''
  let at: 'text' | 'ours' | 'base' | 'theirs' = 'text'
  for (const line of lines(text)) {
    const b = bare(line)
    if (at === 'text') {
      if (OPEN.test(b)) {
        if (plain) pieces.push({ kind: 'text', text: plain })
        plain = ours = theirs = ''
        at = 'ours'
      } else plain += line
      continue
    }
    if (OPEN.test(b)) return null
    if (at === 'ours' && BASE.test(b)) at = 'base'
    else if ((at === 'ours' || at === 'base') && SEP.test(b)) at = 'theirs'
    else if (at === 'theirs' && CLOSE.test(b)) {
      pieces.push({ kind: 'passage', ours, theirs })
      ours = theirs = ''
      at = 'text'
    } else if (at === 'ours') ours += line
    else if (at === 'theirs') theirs += line
    // a base section's lines are dropped
  }
  if (at !== 'text') return null
  if (plain) pieces.push({ kind: 'text', text: plain })
  return pieces
}

export function passages(pieces: Piece[]): { ours: string; theirs: string }[] {
  return pieces.flatMap((p) => (p.kind === 'passage' ? [{ ours: p.ours, theirs: p.theirs }] : []))
}

/** Both sides' words, mine first: a line ending is put between them when mine lacks one. */
export function bothText(ours: string, theirs: string, eol: '\r\n' | '\n' = '\n'): string {
  if (!ours) return theirs
  if (!theirs) return ours
  return ours.endsWith('\n') ? ours + theirs : ours + eol + theirs
}

/** The words a choice gives for a passage. */
export function choiceText(passage: { ours: string; theirs: string }, choice: Choice, eol: '\r\n' | '\n' = '\n'): string {
  return choice === 'ours' ? passage.ours : choice === 'theirs' ? passage.theirs : bothText(passage.ours, passage.theirs, eol)
}

/** The first, empty, decision for every passage. */
export function emptyPicks(pieces: Piece[]): Pick[] {
  return passages(pieces).map(() => ({ choice: null, text: '', edited: false }))
}

/** How many passages still have no decision. */
export function undecided(picks: Pick[]): number {
  return picks.filter((p) => p.choice === null && !p.edited).length
}

/** Put the file back together with the words decided for each passage. Null while a passage has no decision. */
export function joinPieces(pieces: Piece[], picks: Pick[], sides?: { ours: string | null; theirs: string | null }): string | null {
  let out = ''
  let k = 0
  for (let i = 0; i < pieces.length; i++) {
    const piece = pieces[i]
    if (piece.kind === 'text') {
      out += piece.text
      continue
    }
    const pick = picks[k++]
    if (!pick || (pick.choice === null && !pick.edited)) return null
    let words = pick.text
    // git ends a side that lacks a final line ending with one, to put its marker on a line of its own: a passage that
    // ends the file and was chosen as it was takes that side's own ending back
    if (i === pieces.length - 1 && !pick.edited && sides) {
      const side = pick.choice === 'ours' ? sides.ours : pick.choice === 'theirs' || pick.choice === 'both' ? sides.theirs : null
      if (side !== null && !side.endsWith('\n')) words = words.replace(/\r?\n$/, '')
    }
    out += words
  }
  return out
}

/** The state a conflict file starts in: its passages, none decided; no pieces when the text cannot be cut up. */
export function startFile(file: ConflictFile): { pieces: Piece[] | null; picks: Pick[] } {
  if (file.kind !== 'text' || file.merged === null) return { pieces: null, picks: [] }
  const pieces = splitConflicts(file.merged)
  if (!pieces || !passages(pieces).length) return { pieces: null, picks: [] }
  return { pieces, picks: emptyPicks(pieces) }
}

/** Whether a text still holds conflict markers (the backend refuses such a file). */
export function hasMarkers(text: string): boolean {
  return /^(?:<{7}|>{7})(?: |$)/m.test(text)
}

// ---------------------------------------------------------------------------
// What the windows hold (the store keeps these)
// ---------------------------------------------------------------------------

/** Get the Latest: what is coming, and where getting it has got to. */
export interface GetLatestState {
  /** looking: asking GitHub what is coming. ready: the list is shown. needs: files to save a version of first.
   * working: bringing the versions in. done / failed: said, and waiting to be closed. */
  phase: 'looking' | 'ready' | 'needs' | 'working' | 'done' | 'failed'
  /** Where it was asked from, so that Push Versions can take the person back to pushing. */
  from: 'menu' | 'status' | 'push'
  status: import('@shared/types').SyncStatus | null
  /** The files whose changes must be a version before the latest can come in. */
  needs: string[]
  /** The words of the version that is saved first, and whether it is being saved. */
  message: string
  saving: boolean
  outcome: Outcome | null
  failure: Failure | null
}

/** One file of the merge that needs a decision. */
export interface ConflictItem {
  file: ConflictFile
  /** The passages, or null for a file that is chosen as a whole (not text, deleted on one side, or markers that cannot be read). */
  pieces: Piece[] | null
  picks: Pick[]
  /** The whole file's words when it is edited as one (a text file with no readable passages). */
  whole: string
  settled: boolean
  error: string | null
  busy: boolean
}

/** The window for a merge that is not finished. `ask`: the paper was opened (or saving was tried) in the middle of one. */
export interface ConflictViewState {
  step: 'ask' | 'view'
  /** What the person was doing when it came up: nothing (a paper opened) or something that has to wait. */
  waiting: 'open' | 'save' | 'push' | 'get' | null
  items: ConflictItem[]
  loading: boolean
  busy: 'finishing' | 'cancelling' | null
  confirmCancel: boolean
  error: string | null
}

/** Open from GitHub. */
export interface OpenFromGitHubState {
  phase: 'checking' | 'signin' | 'loading' | 'list' | 'cloning' | 'failed'
  account: import('@shared/types').GitHubAccount | null
  repos: GitHubRepoChoice[]
  query: string
  picked: string | null
  parent: string
  log: string
  error: string | null
}

/** Looking for coauthors' versions in the background. */
export interface SyncCheckState {
  busy: boolean
  at: number | null
  /** Why the last look failed, in a sentence; null when it worked. Offline is normal: the status bar item only says it in its title. */
  why: string | null
}

/** How a round's reply is described: one line for the Reply pane and the status bar. */

import type { GoogleStatus, ReplyRound, TroubleKind } from '@shared/types'

export type ReplyTone = 'idle' | 'ok' | 'busy' | 'failed'

export interface ReplyLine {
  tone: ReplyTone
  text: string
}

export interface SyncLike {
  phase: 'waiting' | 'updating' | 'failed'
  error?: string
  kind?: TroubleKind | null
}

/** A backend message as a sentence: without its "error:" label and its command-line advice. */
export function plain(message: string): string {
  return message
    .replace(/^Error invoking remote method '[^']+': (Error: |RpcFailure: )?/, '')
    .replace(/^error: /, '')
    .replace(/: scriptorium google login.*$/s, '')
    .replace(/\. Run `scriptorium google login[^`]*`.*$/s, '')
    .trim()
}

/** "2:05 PM" for a time today, "Nov 8, 2:05 PM" for another day. */
export function when(iso: string | null, now = new Date()): string {
  if (!iso) return ''
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return ''
  const time = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  if (at.toDateString() === now.toDateString()) return time
  return at.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ', ' + time
}

export function needsSignIn(google: GoogleStatus | null, sync: SyncLike | undefined): boolean {
  return (!!google && google.installed && !google.signed_in) || (sync?.phase === 'failed' && sync.kind === 'sign-in')
}

export function describeReply(
  round: ReplyRound,
  sync: SyncLike | undefined,
  google: GoogleStatus | null,
  auto: boolean,
  now = new Date(),
): ReplyLine {
  if (!round.doc) return { tone: 'idle', text: 'No Google Doc yet' }
  if (sync?.phase === 'updating') return { tone: 'busy', text: 'Updating the Google Doc…' }
  if (needsSignIn(google, sync)) return { tone: 'failed', text: 'Sign in to Google to update the Doc' }
  if (sync?.phase === 'failed') {
    if (sync.kind === 'gone') return { tone: 'failed', text: 'The Google Doc is no longer in your Drive' }
    if (sync.kind === 'offline') return { tone: 'failed', text: 'Could not reach Google. It will be tried again.' }
    return { tone: 'failed', text: 'The update failed: ' + plain(sync.error ?? 'no reason was given') }
  }
  if (sync?.phase === 'waiting') return { tone: 'busy', text: 'Answers changed. Updating shortly…' }
  if (round.stale) {
    return { tone: 'busy', text: auto ? 'Behind your answers. Updating shortly…' : 'Behind your answers' }
  }
  const at = when(round.published, now)
  return { tone: 'ok', text: at ? `Up to date · updated ${at}` : 'Up to date' }
}

export interface DiffLine {
  text: string
  /** The button that goes with it. */
  action: 'Build the diff' | 'Update the diff' | null
  /** Whether a reviewer sent the Doc now would be missing something. */
  warn: boolean
}

/** Where a round's diff PDF stands. */
export function describeDiff(round: ReplyRound, building: boolean, now = new Date()): DiffLine {
  if (building) return { text: 'Building the diff…', action: null, warn: false }
  const diff = round.diff
  if (!diff) {
    if (!round.base) {
      return { text: `No diff can be built: ${round.prefix} does not record which version the reviewer read.`, action: null, warn: false }
    }
    return { text: 'No diff yet. Without one the reviewer cannot see where each change was made.', action: 'Build the diff', warn: true }
  }
  const at = when(diff.built, now)
  if (diff.behind === 'text') {
    return { text: `The text has changed since the diff was built (${at}).`, action: 'Update the diff', warn: true }
  }
  if (diff.behind === 'status') {
    return {
      text: `Statuses have changed since the diff was built (${at}): the colours of its margin IDs are old.`,
      action: 'Update the diff',
      warn: true,
    }
  }
  const where = !round.doc ? '.' : diff.uploaded ? ', linked from the Doc.' : ', not in the Doc yet.'
  return {
    text: `Diff built ${at}${where}` + (diff.uncommitted ? ' It includes edits that are not committed.' : ''),
    action: null,
    warn: false,
  }
}

/** One line for all the rounds that have a Doc: the one most in need of attention. */
export function summarize(lines: { prefix: string; line: ReplyLine }[]): { prefix: string; line: ReplyLine } | null {
  const rank: Record<ReplyTone, number> = { failed: 0, busy: 1, ok: 2, idle: 3 }
  return [...lines].sort((a, b) => rank[a.line.tone] - rank[b.line.tone])[0] ?? null
}

const EMAIL = /^[^@\s<>,;:"'()]+@[^@\s<>,;:"'()]+\.[^@\s<>,;:"'().]+$/

export function isEmail(text: string): boolean {
  return EMAIL.test(text)
}

/** Typed or pasted text as addresses: the good ones, each once, and the words that are not addresses. */
export function parseEmails(text: string, have: string[] = []): { emails: string[]; rest: string[] } {
  const emails: string[] = []
  const rest: string[] = []
  const seen = new Set(have.map((e) => e.toLowerCase()))
  for (const raw of text.split(/[\s,;]+/)) {
    const word = raw.replace(/^<|>$/g, '')
    if (!word) continue
    if (!isEmail(word)) rest.push(raw)
    else if (!seen.has(word.toLowerCase())) {
      seen.add(word.toLowerCase())
      emails.push(word)
    }
  }
  return { emails, rest }
}

export const ROLE_NAMES: Record<string, string> = { commenter: 'can comment', reader: 'can view', writer: 'can edit', owner: 'owner' }

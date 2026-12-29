/** Comments as GitHub issues: the decisions that need no window, so that they can be tested without one. */

import type { CommentTemplate, CommentDraft, GitHubPeople, GitHubPerson, ReviewComment, SubmitPreview } from '@shared/types'
import { findNear } from './versionText'

/** The statuses that close a comment (`ledger.CLOSED` in the backend). An issue is closed when its comment is. */
export const CLOSED_STATUSES: readonly string[] = ['applied', 'answered', 'declined', 'duplicate', 'noted']

/** How often a window that is regained is allowed to read GitHub again. */
export const REFRESH_EVERY_MS = 10_000

// ---------------------------------------------------------------------------
// How a person reads an issue comment's ID
// ---------------------------------------------------------------------------

/** What a person sees for a comment's ID: an issue's comment `ISSUE.42` reads `#42`; every other ID as it is.
 * The stored ID does not change: this is only for what is drawn or said to the person. */
export function commentLabel(id: string): string {
  const issue = /^ISSUE\.(\d+)$/i.exec(id)
  return issue ? '#' + issue[1] : id
}

/** The ID for a message to an assistant that the person reads too: the label, and the stored ID the commands need. */
export function commentInMessage(id: string): string {
  const label = commentLabel(id)
  return label === id ? id : `GitHub issue ${label} (comment ${id})`
}

// ---------------------------------------------------------------------------
// A draft from a selection
// ---------------------------------------------------------------------------

export const commentTemplates = {
  free: { name: 'Freeform', main: 'Comment', detail: 'Additional details' },
  clarify: { name: 'Clarification', main: 'Question', detail: 'What needs explaining' },
  evidence: { name: 'Evidence or citation', main: 'Claim to support', detail: 'Suggested source or evidence' },
  revision: { name: 'Revision request', main: 'Requested change', detail: 'Why it matters' },
} satisfies Record<CommentTemplate, { name: string; main: string; detail: string }>

/** Only filled fields travel to GitHub. The editable form stays in the local draft. */
export function templateText(template: CommentTemplate, main: string, detail: string): string {
  const labels = commentTemplates[template]
  return [main.trim() && (template === 'free' ? main.trim() : labels.main + ' — ' + main.trim()),
    detail.trim() && labels.detail + ' — ' + detail.trim()].filter(Boolean).join('\n\n')
}

export interface SelectedPassage {
  /** 1-based. */
  line: number
  end_line: number
  /** The selected words, as they read. */
  quote: string
  /** The whole source line or lines the words are on, as they read. */
  context: string
}

/**
 * What a comment on the words `from`–`to` of `text` is about. The blanks at either end of the selection are
 * left out, so that a whole line selected (which ends at the start of the next one) is one line, not two.
 * Null when only blanks are selected.
 */
export function passageOf(text: string, from: number, to: number): SelectedPassage | null {
  let start = Math.max(0, Math.min(from, to))
  let end = Math.min(text.length, Math.max(from, to))
  while (start < end && /\s/.test(text[start])) start++
  while (end > start && /\s/.test(text[end - 1])) end--
  if (start >= end) return null
  const lineStart = start === 0 ? 0 : text.lastIndexOf('\n', start - 1) + 1
  const lastChar = end - 1
  const lineEnd = text.indexOf('\n', lastChar)
  const line = countLines(text, start)
  const end_line = countLines(text, lastChar)
  return { line, end_line, quote: text.slice(start, end), context: text.slice(lineStart, lineEnd < 0 ? text.length : lineEnd).replace(/\r$/, '') }
}

/** The line (1-based) an offset is on. */
export function countLines(text: string, offset: number): number {
  let n = 1
  for (let i = text.indexOf('\n'); i >= 0 && i < offset; i = text.indexOf('\n', i + 1)) n++
  return n
}

/** Is `path` one of the paper's source files (what can be commented on)? */
export function isSourceFile(path: string | null, sources: readonly string[]): boolean {
  return !!path && sources.includes(path)
}

/** Where a draft's sentence is in the file's text now. Drafts are not in the ledger, so the backend's relocation
 * does not know them: the quoted words are looked for near the line they were made on. */
export interface DraftPlace {
  line: number
  state: 'same' | 'moved' | 'gone'
}

export function placeDraft(draft: Pick<CommentDraft, 'line' | 'quote' | 'context'>, text: string | undefined): DraftPlace {
  if (text === undefined) return { line: draft.line, state: 'same' }
  const at = findNear(text, draft.quote, draft.line)
  if (at < 0) {
    const first = draft.context.split('\n')[0]
    const near = first.trim() ? findNear(text, first, draft.line) : -1
    if (near < 0) return { line: draft.line, state: 'gone' }
    const line = countLines(text, near)
    return { line, state: line === draft.line ? 'same' : 'moved' }
  }
  const line = countLines(text, at)
  return { line, state: line === draft.line ? 'same' : 'moved' }
}

// ---------------------------------------------------------------------------
// Submitting
// ---------------------------------------------------------------------------

/** Whether `Create n issues` can be pressed: something is ticked, the backend found no problem, and on a public
 * repository the person has said they know the quoted sentences will be public. */
export function canCreate(preview: SubmitPreview | null, ticked: number, acknowledged: boolean): boolean {
  if (!preview || ticked < 1 || preview.count < 1) return false
  if (preview.problems.length) return false
  return preview.private || acknowledged
}

export function issueCount(n: number): string {
  return n === 1 ? '1 issue' : `${n} issues`
}

export function draftCount(n: number): string {
  return n === 1 ? '1 draft' : `${n} drafts`
}

// ---------------------------------------------------------------------------
// A status change that reaches GitHub
// ---------------------------------------------------------------------------

/** Does this status disagree with the issue's open or closed? Only then does a change reach GitHub. */
export function disagrees(status: string, issueState: 'open' | 'closed'): boolean {
  const closes = CLOSED_STATUSES.includes(status)
  return issueState === 'open' ? closes : !closes
}

export type PostPlan = 'none' | 'ask' | 'post'

/**
 * What to do with a status change on an issue: nothing reaches GitHub when the status agrees with the issue;
 * otherwise it is posted at once when the person has said to do that for this paper, and asked about when not.
 */
export function postPlan(status: string, issueState: 'open' | 'closed', alwaysPost: boolean): PostPlan {
  if (!disagrees(status, issueState)) return 'none'
  return alwaysPost ? 'post' : 'ask'
}

/**
 * What a held comment is holding back: its `status` (the status disagrees with the issue's open or closed: that
 * change is not on GitHub) or its `response` (the status already agrees, so what GitHub lacks is the response).
 */
export function heldKind(comment: Pick<ReviewComment, 'status' | 'response' | 'issue'>): 'status' | 'response' {
  const issue = comment.issue
  if (!issue) return 'status'
  return !disagrees(comment.status, issue.state) && !!comment.response?.trim() ? 'response' : 'status'
}

/** The words on a held card: what is not on GitHub yet. */
export function heldWords(kind: 'status' | 'response'): { short: string; long: string } {
  return kind === 'response'
    ? { short: 'response not posted', long: 'Your response is not on GitHub yet.' }
    : { short: 'not posted', long: 'This change is not on GitHub yet.' }
}

/** What a status change on an issue would do on GitHub, in words. */
export function postWords(status: string, issueState: 'open' | 'closed', response: string | null | undefined): string[] {
  const out: string[] = []
  if (issueState === 'open' && CLOSED_STATUSES.includes(status)) {
    if (response?.trim()) out.push('your response, as a reply on the issue')
    out.push(status === 'declined' || status === 'duplicate' ? 'closing the issue as not planned' : 'closing the issue')
  } else if (issueState === 'closed') out.push('opening the issue again')
  return out
}

/** Whether a comment that `ledger.set` just returned has a change waiting to be sent, after the person said to post. */
export function needsPush(updated: Pick<ReviewComment, 'issue'>, post: boolean | undefined): boolean {
  return post === true && updated.issue?.pending === 'retry'
}

/**
 * Send a saved change to GitHub in the background: `push` is the slow call, `put` puts the comment it returns into the
 * store, `busy` is the ids under way. A second request for an id under way does nothing. A failure leaves the comment
 * as `ledger.set` returned it (retry, to be sent again) and is handed to `failed`.
 */
export async function pushInBackground(
  id: string,
  busy: Set<string>,
  push: (id: string) => Promise<ReviewComment>,
  put: (comment: ReviewComment) => void,
  failed: (error: unknown) => void,
  changed: () => void = () => {},
): Promise<boolean> {
  if (busy.has(id)) return false
  busy.add(id)
  changed()
  try {
    put(await push(id))
  } catch (e) {
    failed(e)
  } finally {
    busy.delete(id)
    changed()
  }
  return true
}

// ---------------------------------------------------------------------------
// Assistants and people who are not coauthors
// ---------------------------------------------------------------------------

/** May the app give this comment to an assistant (a button's prompt, or context it attaches by itself)? Anyone can
 * open an issue on a public repository, and the assistants can change the paper: what a person who is not a
 * coauthor wrote never goes to one through the app. */
export function assistantMayRead(comment: Pick<ReviewComment, 'issue'> | null | undefined): boolean {
  return !comment?.issue || comment.issue.trusted !== false
}

/** The comment in hand as context for the chat: its ID, unless the assistant may not read it. */
export function contextComment(id: string | null, comments: readonly Pick<ReviewComment, 'id' | 'issue'>[]): string | null {
  if (!id) return null
  const found = comments.find((c) => c.id === id)
  return assistantMayRead(found) ? id : null
}

export const NOT_FOR_ASSISTANTS = 'This issue is from someone who is not a coauthor, so it is not given to an assistant.'

// ---------------------------------------------------------------------------
// Signing out
// ---------------------------------------------------------------------------

/** Why signing out is not possible just now, or null when it is. */
export function signOutBlocked(signInPhase: string, submitPhase: string | null): string | null {
  if (signInPhase === 'starting' || signInPhase === 'waiting') return 'A sign-in is under way. Cancel it first.'
  if (submitPhase === 'busy') return 'Comments are being sent to GitHub. Wait until that is done.'
  return null
}

/** What to tell the person after signing out: nothing when nobody is signed in now; a sentence when GitHub
 * shows another account, which `gh` made the active one because it held more than one. */
export function signOutNote(was: string | null, now: { signed_in: boolean; login: string | null }): string | null {
  if (!now.signed_in || !now.login) return null
  if (was && was.toLowerCase() === now.login.toLowerCase()) return `Still signed in as @${now.login}.`
  return `Signed out${was ? ` @${was}` : ''}. GitHub had another account on this computer, so you are now signed in as @${now.login}.`
}

// ---------------------------------------------------------------------------
// Whose
// ---------------------------------------------------------------------------

/** The comments assigned to `me` on GitHub. Nothing with no login. */
export function assignedTo(comment: Pick<ReviewComment, 'issue'>, login: string | null | undefined): boolean {
  return !!login && !!comment.issue && comment.issue.assignees.some((a) => a.toLowerCase() === login.toLowerCase())
}

/** What to call a GitHub login: the coauthor's name when the login is linked to one, else the name GitHub gave, else the login. */
/** What to say when GitHub left people off an issue: `why` is the backend's clause ("your account cannot assign people in
 * this repository"), or null for the plain reason. */
export function notAssigned(logins: string[], why: string | null, nameOf: (login: string) => string): string {
  return `GitHub did not assign ${logins.map(nameOf).join(', ')}: ${why ?? 'they cannot be assigned in this repository'}.`
}

/** Said in the Submit dialog before the click, when the account cannot assign in the repository. */
export function noAssigningNote(slug: string): string {
  return `Your GitHub account cannot assign people in ${slug}, so these issues will be created without assignees, and nobody will be emailed. Ask the owner for write access, or assign them on GitHub afterwards.`
}

export function personName(login: string, people: GitHubPeople | null): string {
  const linked = people?.coauthors.find((c) => c.github && c.github.toLowerCase() === login.toLowerCase())
  if (linked) return linked.name
  const known = people?.assignable.find((p) => p.login.toLowerCase() === login.toLowerCase())
  return known?.name || login
}

/** The people who can be given an issue, as the pickers list them: the same order as GitHub's, with a name when there is one. */
export function pickable(people: GitHubPeople | null): (GitHubPerson & { label: string })[] {
  return (people?.assignable ?? []).map((p) => ({ ...p, label: personName(p.login, people) }))
}

/** Say a name and, when it is not the login, the login after it. */
export function personLabel(login: string, people: GitHubPeople | null): string {
  const name = personName(login, people)
  return name === login ? login : `${name} (${login})`
}

// ---------------------------------------------------------------------------
// Refreshing
// ---------------------------------------------------------------------------

/**
 * Whether to read the issues from GitHub now. A person asking for it always gets it (unless it is under way); the
 * paper opening gets it; a window coming back to the front gets it only when the last reading was more than
 * ten seconds ago.
 */
export function refreshDue(now: number, last: number | null, busy: boolean, why: 'open' | 'focus' | 'asked'): boolean {
  if (busy) return false
  if (why !== 'focus') return true
  return last === null || now - last >= REFRESH_EVERY_MS
}

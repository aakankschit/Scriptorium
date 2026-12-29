/** Comments as GitHub issues: making a comment from the selection, the drafts, sending them, reading the issues
 * back, and the sign-in to GitHub. The windows are in components/IssueParts.tsx and GitHubDialog.tsx. */

import type { CommentDraft, GitHubPeople, GitHubStatus, IssueSync, ReviewComment, SubmitPreview, SubmitResult } from '@shared/types'
import { notify, save } from './actions'
import { editor } from './editor/controller'
import { setCommentButtonHandler } from './editor/commentButton'
import { unwrapped } from './lib/errors'
import { templateText, canCreate, notAssigned, personName, signOutBlocked, signOutNote, commentLabel, isSourceFile, needsPush, passageOf, postPlan, pushInBackground, postWords, refreshDue } from './lib/issues'
import { loadReviews } from './reviews'
import { get, set, useStore, type Composer, type SubmitState } from './store'

const api = window.api

function message(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e)
  return unwrapped(text).replace(/^(Error|RpcFailure): /, '').replace(/^error: /, '')
}

/** The same paper is still open (an answer that comes after another paper was opened is dropped). */
function stillHere(repo: string | undefined): boolean {
  return get().phase === 'ready' && get().info?.repo === repo
}

// ---------------------------------------------------------------------------
// Drafts
// ---------------------------------------------------------------------------

export async function loadDrafts(): Promise<void> {
  const repo = get().info?.repo
  try {
    const drafts = await api.backendCall<CommentDraft[]>('issues.drafts')
    if (stillHere(repo)) set({ commentDrafts: drafts })
  } catch {
    // a backend without drafts: there are none to show
    if (stillHere(repo)) set({ commentDrafts: [] })
  }
}

/** The paper's source files: what a comment can be about. */
function sourcePaths(): string[] {
  return get().info?.documents.flatMap((d) => d.files.map((f) => f.path)) ?? []
}

const NOT_A_SOURCE = (path: string): string =>
  `${path} is not one of the paper’s source files, so a comment on it could not be found again. Select words in the manuscript or one of its sections.`

/** Comment on the words selected in the editor (the button beside them, the menu, the shortcut). */
export async function commentOnSelection(): Promise<void> {
  return startComment(editor.selectionRange())
}

export async function commentMenu(event: MouseEvent): Promise<void> {
  const { info, composer } = get()
  if (!info || composer || document.querySelector('.overlay')) return
  const range = editor.commentRangeAt(event.clientX, event.clientY)
  if (!range || !isSourceFile(range.path, sourcePaths())) return
  event.preventDefault()
  if (!(await api.commentMenu())) return
  if (!stillHere(info.repo) || get().composer || editor.proposing || editor.active !== range.path) return
  if (editor.text(range.path) !== range.text) {
    notify('The text changed while the menu was open. Select the passage again.', 'info')
    return
  }
  await startComment(range)
}

async function startComment(selection: ReturnType<typeof editor.selectionRange>): Promise<void> {
  const { info, phase } = get()
  if (phase !== 'ready' || !info || get().composer) return
  if (!selection) {
    notify('Select the words you want to comment on first.', 'info')
    return
  }
  if (!isSourceFile(selection.path, sourcePaths())) {
    notify(NOT_A_SOURCE(selection.path))
    return
  }
  const passage = passageOf(selection.text, selection.from, selection.to)
  if (!passage) {
    notify('Select the words you want to comment on first.', 'info')
    return
  }
  // what the backend reads is what is on screen: the file is saved first
  if (editor.isDirty(selection.path) && !(await save(selection.path))) return
  if (!stillHere(info.repo) || editor.active !== selection.path) return
  if (!get().layout.marginOpen) set((s) => ({ layout: { ...s.layout, marginOpen: true } }))
  set({
    issuesMinimized: false,
    editVisit: null,
    commentReveal: true,
    composer: { key: null, file: selection.path, ...passage, comment: '', template: 'free', detail: '', suggesting: false, replacement: passage.quote, assignees: [], busy: false, error: null },
  })
}

/** Open a draft to change what it says. */
export function editDraft(key: string): void {
  const draft = get().commentDrafts.find((d) => d.key === key)
  if (!draft) return
  set({
    issuesMinimized: false,
    editVisit: null,
    commentReveal: true,
    composer: {
      key,
      file: draft.file,
      line: draft.line,
      end_line: draft.end_line,
      quote: draft.quote,
      context: draft.context,
      comment: draft.form?.main ?? draft.comment,
      template: draft.form?.template ?? 'free',
      detail: draft.form?.detail ?? '',
      suggesting: !!draft.suggestion,
      replacement: draft.suggestion?.new ?? draft.quote,
      assignees: draft.assignees,
      busy: false,
      error: null,
    },
  })
}

export function changeComposer(change: Partial<Composer>): void {
  set((s) => (s.composer ? { composer: { ...s.composer, ...change } } : {}))
}

export function closeComposer(): void {
  set({ composer: null })
}

/** Keep what is written as a draft: it stays on this computer until it is sent. */
export async function saveComposer(): Promise<void> {
  const composer = get().composer
  if (!composer || composer.busy) return
  const comment = templateText(composer.template, composer.comment, composer.detail)
  const suggestion = composer.suggesting && composer.replacement !== composer.quote ? { old: composer.quote, new: composer.replacement } : null
  if (!comment && !suggestion) {
    changeComposer({ error: 'Write the comment first.' })
    return
  }
  changeComposer({ busy: true, error: null })
  const repo = get().info?.repo
  try {
    // the draft records which version of the file it was made on: that is what is on disk
    if (editor.isDirty(composer.file) && !(await save(composer.file))) {
      changeComposer({ busy: false, error: 'Save the file first: the draft has to be made from what is on disk.' })
      return
    }
    const before = get().commentDrafts.find((d) => d.key === composer.key)
    const draft = await api.backendCall<CommentDraft>('issues.draft_save', {
      draft: {
        ...(before ?? {}),
        ...(composer.key ? { key: composer.key } : {}),
        file: composer.file,
        line: composer.line,
        end_line: composer.end_line,
        quote: composer.quote,
        context: composer.context,
        comment,
        form: composer.template !== 'free' || composer.detail.trim()
          ? { template: composer.template, main: composer.comment, detail: composer.detail } : undefined,
        suggestion,
        assignees: composer.assignees,
      },
    })
    if (!stillHere(repo)) return
    set((s) => ({
      commentDrafts: s.commentDrafts.some((d) => d.key === draft.key) ? s.commentDrafts.map((d) => (d.key === draft.key ? draft : d)) : [...s.commentDrafts, draft],
      composer: null,
    }))
  } catch (e) {
    changeComposer({ busy: false, error: message(e) })
  }
}

export async function deleteDraft(key: string): Promise<void> {
  try {
    await api.backendCall('issues.draft_delete', { key })
    set((s) => ({ commentDrafts: s.commentDrafts.filter((d) => d.key !== key), composer: s.composer?.key === key ? null : s.composer }))
  } catch (e) {
    notify(`Could not delete the draft: ${message(e)}`)
  }
}

// ---------------------------------------------------------------------------
// Submitting
// ---------------------------------------------------------------------------

let previewRun = 0

export async function openSubmit(): Promise<void> {
  if (get().phase !== 'ready') return
  if (!get().commentDrafts.length) {
    notify('There are no drafts to submit. Select words and press Comment to make one.', 'info')
    return
  }
  set({
    submitting: {
      phase: 'review',
      picked: Object.fromEntries(get().commentDrafts.map((d) => [d.key, true])),
      preview: null,
      previewing: true,
      blocked: null,
      acknowledged: false,
      result: null,
      error: null,
    },
  })
  await loadGitHub()
  const github = get().github
  if (!get().submitting) return
  if (!github?.account.signed_in) {
    changeSubmit({
      previewing: false,
      blocked: github && !github.account.installed ? 'GitHub’s sign-in program is not installed with this copy of Scriptorium, so comments cannot be sent yet. Your drafts stay on this computer.' : 'Sign in to GitHub to send your comments as issues. Your drafts stay on this computer until you do.',
    })
    return
  }
  if (!github.repo) {
    changeSubmit({ previewing: false, blocked: github.repo_why ?? 'This paper is not on GitHub yet, so there is nowhere to send the comments. Your drafts stay on this computer.' })
    return
  }
  await previewSubmit()
}

export function changeSubmit(change: Partial<SubmitState>): void {
  set((s) => (s.submitting ? { submitting: { ...s.submitting, ...change } } : {}))
}

export function closeSubmit(): void {
  if (get().submitting?.phase === 'busy') return
  set({ submitting: null })
}

/** Ask the backend what sending the ticked drafts would do. Nothing is sent. */
export async function previewSubmit(): Promise<void> {
  const state = get().submitting
  if (!state || state.phase !== 'review') return
  const keys = get().commentDrafts.filter((d) => state.picked[d.key]).map((d) => d.key)
  const run = ++previewRun
  if (!keys.length) {
    changeSubmit({ preview: null, previewing: false, blocked: null })
    return
  }
  changeSubmit({ previewing: true, blocked: null, acknowledged: false })
  try {
    const preview = await api.backendCall<SubmitPreview>('issues.preview', { keys })
    if (run === previewRun) changeSubmit({ preview, previewing: false })
  } catch (e) {
    if (run === previewRun) changeSubmit({ preview: null, previewing: false, blocked: message(e) })
  }
}

export function pickDraft(key: string, picked: boolean): void {
  const state = get().submitting
  if (!state) return
  changeSubmit({ picked: { ...state.picked, [key]: picked } })
  void previewSubmit()
}

/** Give drafts these people (`logins` replaces whoever they had). */
export async function assignDrafts(keys: string[], logins: string[]): Promise<void> {
  try {
    const saved = await Promise.all(
      keys.map((key) => {
        const draft = get().commentDrafts.find((d) => d.key === key)
        return draft ? api.backendCall<CommentDraft>('issues.draft_save', { draft: { ...draft, assignees: logins } }) : Promise.resolve(null)
      }),
    )
    set((s) => ({ commentDrafts: s.commentDrafts.map((d) => saved.find((x) => x?.key === d.key) ?? d) }))
    void previewSubmit()
  } catch (e) {
    notify(`Could not change who the drafts go to: ${message(e)}`)
  }
}

/** The click on `Create n issues`: the only thing that sends anything to GitHub. */
export async function createIssues(): Promise<void> {
  const state = get().submitting
  if (!state || state.phase !== 'review' || !state.preview) return
  const keys = get().commentDrafts.filter((d) => state.picked[d.key]).map((d) => d.key)
  if (state.previewing || !canCreate(state.preview, keys.length, state.acknowledged)) return
  changeSubmit({ phase: 'busy', error: null })
  const repo = get().info?.repo
  try {
    const result = await api.backendCall<SubmitResult>('issues.submit', { keys, confirmation: state.preview.confirmation })
    if (!stillHere(repo)) return
    changeSubmit({ phase: 'done', result })
  } catch (e) {
    if (!stillHere(repo)) return
    changeSubmit({ phase: 'review', error: message(e), preview: null, acknowledged: false })
    await loadDrafts()
    await previewSubmit()
    return
  }
  // Load the posted cards before removing the last draft. Otherwise the
  // temporarily empty margin treats the composer as a dismissed thread.
  await loadReviews()
  if (!stillHere(repo)) return
  if (!get().selectedComment) set({ commentReveal: false })
  await loadDrafts()
}

// ---------------------------------------------------------------------------
// Reading the issues from GitHub
// ---------------------------------------------------------------------------

let syncGeneration = 0
let queued: 'asked' | 'open' | null = null

/** Reserve the whole refresh, including account discovery. Opening or an explicit
 * request during a read gets one follow-up. Background ticks never pile up. */
export async function syncIssues(why: 'open' | 'focus' | 'asked' | 'poll'): Promise<void> {
  const { info, phase, issueSync, github } = get()
  const repo = info?.repo
  if (phase !== 'ready' || !repo) return
  if (issueSync.busy) {
    if (why === 'asked' || (why === 'open' && !queued)) queued = why
    return
  }
  if (why === 'poll' && !github?.repo?.has_issues && !issueSync.why) return
  if (!refreshDue(Date.now(), issueSync.at, false, why === 'poll' ? 'focus' : why)) return
  const generation = syncGeneration
  const current = () => stillHere(repo) && generation === syncGeneration
  const background = why === 'poll' || why === 'focus'
  let error: string | null = null
  set({ issueSync: { ...issueSync, busy: true } })
  try {
    // A normal poll needs only the issue and comment endpoints. Recheck
    // identity on open, focus, manual refresh and recovery after an error.
    if (why !== 'poll' || issueSync.why) await loadGitHub()
    if (!current()) return
    const status = get().github
    if (!status?.account.signed_in || !status.repo) {
      if (status?.account.why && (status.account.signed_in || github?.account.signed_in)) error = status.account.why
      else if (status?.account.signed_in && status.repo_why && !status.repo_why.includes('not on GitHub')) error = status.repo_why
      if (why === 'asked' && !error) notify((status?.account.signed_in ? status.repo_why : null) ?? 'Sign in to GitHub to read the issues.', 'info')
      return
    }
    if (!status.repo.has_issues) {
      if (why === 'asked') notify('Issues are turned off for ' + status.repo.slug + '.', 'info')
      return
    }
    const result = await api.backendCall<IssueSync>('issues.sync')
    if (!current()) return
    error = result.why
    const changed = result.new.length + result.changed.length
    if (changed || result.pushed.length || !background) await loadReviews()
    if (current() && why === 'asked' && !error) {
      notify(changed ? 'Issues refreshed from GitHub: ' + changed + ' new or changed.' : 'Issues are up to date with GitHub.', 'info')
    }
  } catch (e) {
    error = message(e)
  } finally {
    if (current()) {
      set({ issueSync: { busy: false, at: Date.now(), why: error } })
      const next = queued
      queued = null
      if (next) void syncIssues(next)
    }
  }
}

// ---------------------------------------------------------------------------
// The issue on a card
// ---------------------------------------------------------------------------

function replaceComment(updated: ReviewComment): void {
  set((s) => ({ comments: s.comments.map((c) => (c.id === updated.id ? updated : c)) }))
}

export async function replyToIssue(id: string, text: string): Promise<boolean> {
  try {
    replaceComment(await api.backendCall<ReviewComment>('issues.reply', { id, text }))
    return true
  } catch (e) {
    notify(`Could not reply on GitHub: ${message(e)}`)
    return false
  }
}

export async function assignIssue(id: string, logins: string[]): Promise<void> {
  try {
    const answer = await api.backendCall<ReviewComment & { dropped?: string[]; dropped_why?: string | null }>('issues.assign', { id, logins })
    replaceComment(answer)
    // GitHub answers 200 and leaves out whoever it will not assign: say so
    if (answer.dropped?.length) notify(notAssigned(answer.dropped, answer.dropped_why ?? null, (l) => personName(l, get().githubPeople)))
  } catch (e) {
    notify(`Could not change who the issue is assigned to: ${message(e)}`)
  }
}

/** Send a change that was held, or that could not be sent, to GitHub now. */
const pushing = new Set<string>()

export async function postHeld(id: string): Promise<void> {
  await pushInBackground(
    id,
    pushing,
    (key) => api.backendCall<ReviewComment>('issues.push', { id: key }),
    replaceComment,
    (e) => notify(`Could not post to GitHub: ${message(e)}`),
    () => set({ issuePosting: [...pushing] }),
  )
}

/** After `ledger.set` with the person's yes: the change was saved as waiting to be sent, and is sent now, without
 * holding up the card. */
export function sendAfterSet(updated: ReviewComment, post: boolean | undefined): void {
  if (needsPush(updated, post)) void postHeld(updated.id)
}

/** Put a suggested change in the text (unsaved: the person looks, then saves). */
export function applySuggestion(comment: ReviewComment): void {
  const change = comment.suggestion
  const file = change?.file ?? comment.anchor?.file
  if (!change || !file || !comment.issue?.trusted) return
  const text = editor.text(file)
  if (text === undefined) {
    notify(`${file} is not open. Open it first.`)
    return
  }
  const line = get().places[comment.id]?.line ?? change.line ?? comment.anchor?.line ?? null
  const hits: number[] = []
  for (let i = text.indexOf(change.old); change.old && i >= 0; i = text.indexOf(change.old, i + 1)) hits.push(i)
  if (!hits.length) {
    notify('The words to replace are no longer in the paper, so the change was not made.')
    return
  }
  const lineOf = (offset: number): number => text.slice(0, offset).split('\n').length
  const at = line ? hits.reduce((best, h) => (Math.abs(lineOf(h) - line) < Math.abs(lineOf(best) - line) ? h : best), hits[0]) : hits[0]
  if (editor.replaceRange(file, at, at + change.old.length, change.new)) notify(`Made the change from ${commentLabel(comment.id)}. It is not saved yet.`, 'info')
}

// ---------------------------------------------------------------------------
// Whether a status change goes to GitHub
// ---------------------------------------------------------------------------

let asking: ((answer: boolean) => void) | null = null

/**
 * What to tell the backend about posting a status change on an issue: undefined when nothing would reach GitHub;
 * true to post; false to keep the change here, held. The first change in a paper that would post asks, once,
 * unless the person said to do it from now on.
 */
export async function chooseToPost(comment: ReviewComment, status: string): Promise<boolean | undefined> {
  const issue = comment.issue
  const repo = get().info?.repo
  if (!issue || !repo) return undefined
  const slug = get().github?.repo?.slug
  const always = !!slug && !!get().settings?.githubPost?.[repo + '#' + slug]
  const plan = postPlan(status, issue.state, always)
  if (plan === 'none') return undefined
  if (plan === 'post') return true
  asking?.(false)
  const answer = new Promise<boolean>((resolve) => {
    asking = resolve
  })
  set({ postAsk: { comment: comment.id, status, slug: get().github?.repo?.slug ?? null, words: postWords(status, issue.state, comment.response), always: false } })
  return answer
}

/** The answer to the confirm: post it, or keep it here. `always` is "Do this from now on for this paper". */
export function answerPost(post: boolean): void {
  const ask = get().postAsk
  const repo = get().info?.repo
  set({ postAsk: null })
  if (post && ask?.always && repo && ask.slug) {
    const githubPost = { ...(get().settings?.githubPost ?? {}), [repo + '#' + ask.slug]: true }
    set((s) => (s.settings ? { settings: { ...s.settings, githubPost } } : {}))
    void api.updateSettings({ githubPost })
  }
  const resolve = asking
  asking = null
  resolve?.(post)
}

export function changePostAsk(always: boolean): void {
  set((s) => (s.postAsk ? { postAsk: { ...s.postAsk, always } } : {}))
}

// ---------------------------------------------------------------------------
// GitHub: who is signed in, who is who
// ---------------------------------------------------------------------------

/** Read who is signed in and what the paper's repository is. Failures leave what was known. */
export async function loadGitHub(): Promise<void> {
  const repo = get().info?.repo
  if (!stillHere(repo)) return
  // github.status already includes the account. Avoid starting a second
  // Python process and repeating the same network request on every open.
  try {
    const status = await api.backendCall<GitHubStatus>('github.status')
    if (stillHere(repo)) set({ github: status })
  } catch (e) {
    if (stillHere(repo)) set((s) => (s.github ? { github: { ...s.github, repo: null, repo_why: message(e) } } : {}))
  }
}

/** Who can be given an issue, and which coauthor is which login. */
export async function loadPeople(): Promise<void> {
  const repo = get().info?.repo
  try {
    const people = await api.backendCall<GitHubPeople>('github.people')
    if (stillHere(repo)) set({ githubPeople: people })
  } catch {
    // signed out or not on GitHub: nobody to list
  }
}

export function openGitHub(): void {
  set({ githubOpen: true })
  void loadGitHub().then(() => get().github?.account.signed_in && void loadPeople())
}

export function closeGitHub(): void {
  set({ githubOpen: false })
}

/** Link a coauthor of the paper to a GitHub login (an empty login takes the link away). */
export async function linkCoauthor(initials: string, login: string): Promise<void> {
  try {
    await api.backendCall('github.link_coauthor', { initials, login })
    await loadPeople()
  } catch (e) {
    notify(`Could not link ${initials}: ${message(e)}`)
  }
}

export async function signInToGitHub(): Promise<void> {
  if (get().githubSignIn.phase === 'starting' || get().githubSignIn.phase === 'waiting') return
  set({ githubSignIn: { phase: 'starting', code: null, url: null, why: null } })
  try {
    const account = await api.githubLogin()
    if (account.signed_in) {
      set({ githubSignIn: { phase: 'idle', code: null, url: null, why: null } })
      await loadGitHub()
      void loadPeople()
      void syncIssues('asked')
    } else {
      set({ githubSignIn: { phase: 'failed', code: null, url: null, why: account.why ?? 'You are not signed in yet.' } })
    }
  } catch (e) {
    set({ githubSignIn: { phase: 'failed', code: null, url: null, why: message(e) } })
  }
}

/** Ask whether to sign out (a confirm in the GitHub window), unless a sign-in or a submit is under way. */
export function askSignOut(): void {
  const blocked = signOutBlocked(get().githubSignIn.phase, get().submitting?.phase ?? null)
  set({ githubSignOut: blocked ? { phase: 'failed', why: blocked, note: null } : { phase: 'asking', why: null, note: null } })
}

export function cancelSignOut(): void {
  set({ githubSignOut: { phase: 'idle', why: null, note: null } })
}

/** Sign out of GitHub for this computer, then read who is shown, the people and the issues again. */
export async function signOutOfGitHub(): Promise<void> {
  const blocked = signOutBlocked(get().githubSignIn.phase, get().submitting?.phase ?? null)
  if (blocked) return set({ githubSignOut: { phase: 'failed', why: blocked, note: null } })
  if (get().githubSignOut.phase === 'working') return
  const was = get().github?.account.login ?? null
  set({ githubSignOut: { phase: 'working', why: null, note: null } })
  try {
    const account = await api.githubLogout()
    set((s) => ({ githubPeople: null, github: s.github ? { ...s.github, account } : s.github }))
    await loadGitHub()
    const note = signOutNote(was, account)
    set({ githubSignOut: { phase: 'idle', why: null, note } })
    if (get().github?.account.signed_in) {
      void loadPeople()
      void syncIssues('asked')
    }
  } catch (e) {
    set({ githubSignOut: { phase: 'failed', why: message(e), note: null } })
  }
}

export async function cancelSignIn(): Promise<void> {
  try {
    await api.githubCancelLogin()
  } catch {
    // it was over already
  }
}

/** The one-time code arrives while the sign-in waits for the person at github.com. */
export function listenToGitHub(): (() => void)[] {
  setCommentButtonHandler(() => void commentOnSelection())
  // the button is hidden while a comment is being written, and while any dialog covers the window
  const update = (): void => editor.hideCommentButton(get().composer !== null || !!document.querySelector('.overlay'))
  const watch = new MutationObserver(update)
  watch.observe(document.body, { childList: true, subtree: true })
  const stop = useStore.subscribe((s, before) => s.composer !== before.composer && update())
  return [() => watch.disconnect(), stop, api.onGithubCode(({ code, url }) => set({ githubSignIn: { phase: 'waiting', code, url, why: null } }))]
}

/** Open a page of github.com in the browser (only those are opened). */
export function openOnGitHub(url: string): void {
  void api.openExternal(url).then((ok) => ok || notify('Only pages on github.com are opened from here.'))
}

/** Forget what the last paper had. */
export function resetIssues(): void {
  syncGeneration++
  previewRun++
  queued = null
  asking?.(false)
  asking = null
  set({
    commentDrafts: [],
    issuesMinimized: false,
    composer: null,
    submitting: null,
    postAsk: null,
    github: null,
    githubPeople: null,
    githubOpen: false,
    githubSignOut: { phase: 'idle', why: null, note: null },
    issueSync: { busy: false, at: null, why: null },
  })
}

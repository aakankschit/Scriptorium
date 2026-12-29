import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react'
import type { CommentDraft, CommentTemplate, ReviewComment } from '@shared/types'
import {
  answerPost,
  applySuggestion,
  assignDrafts,
  assignIssue,
  changeComposer,
  changePostAsk,
  changeSubmit,
  closeComposer,
  closeSubmit,
  createIssues,
  deleteDraft,
  editDraft,
  loadPeople,
  openGitHub,
  openOnGitHub,
  pickDraft,
  postHeld,
  replyToIssue,
  saveComposer,
} from '../issues'
import { commentTemplates, canCreate, commentLabel, heldKind, heldWords, draftCount, issueCount, noAssigningNote, notAssigned, pickable, personName, type DraftPlace } from '../lib/issues'
import { useStore } from '../store'
import { useDialogFocus } from './dialogFocus'
import { CloseIcon } from './icons'

/** Escape closes the dialog wherever the keyboard is. Only while it is open: these dialogs are always mounted, and a
 * handler that stops the key while they are closed would eat every Escape in the window. */
function useEscape(open: boolean, close: () => void): void {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      close()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, close])
}

/** The list of people is read when something that needs it shows. */
function usePeople(): void {
  const signedIn = useStore((s) => !!s.github?.account.signed_in && !!s.github.repo)
  const have = useStore((s) => s.githubPeople !== null)
  useEffect(() => {
    if (signedIn && !have) void loadPeople()
  }, [signedIn, have])
}

// ---------------------------------------------------------------------------
// Who
// ---------------------------------------------------------------------------

/** The people an issue goes to: their names, each removable, and a list to add from. */
export function AssigneePicker({ value, onChange, label }: { value: string[]; onChange: (logins: string[]) => void; label: string }) {
  usePeople()
  const people = useStore((s) => s.githubPeople)
  const signedIn = useStore((s) => !!s.github?.account.signed_in)
  const list = useMemo(() => pickable(people).filter((p) => !value.some((v) => v.toLowerCase() === p.login.toLowerCase())), [people, value])
  return (
    <div className="assignees">
      {value.map((login) => (
        <span key={login} className="assignee" title={login}>
          {personName(login, people)}
          <button aria-label={`Remove ${login}`} title={`Do not assign ${login}`} onClick={() => onChange(value.filter((v) => v !== login))}>
            ×
          </button>
        </span>
      ))}
      {people ? (
        list.length > 0 && (
          <select aria-label={label} value="" onChange={(e) => e.target.value && onChange([...value, e.target.value])}>
            <option value="">{value.length ? 'Add…' : 'Assign to…'}</option>
            {list.map((p) => (
              <option key={p.login} value={p.login}>
                {p.label === p.login ? p.login : `${p.label} (${p.login})`}
              </option>
            ))}
          </select>
        )
      ) : (
        !value.length && <span className="assignee-note">{signedIn ? 'Reading who can be assigned…' : 'Sign in to GitHub to pick who gets this.'}</span>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Making a comment
// ---------------------------------------------------------------------------

interface BoxProps {
  style?: CSSProperties
  measure?: (id: string, element: HTMLElement | null) => void
}

/** The comment being written, as a card at its line. */
export function ComposerCard({ style, measure }: BoxProps) {
  const composer = useStore((s) => s.composer)!
  const login = useStore((s) => s.github?.account.login)
  const form = commentTemplates[composer.template]
  const ref = useCallback((element: HTMLElement | null) => measure?.('composer', element), [measure])
  return (
    <article ref={ref} className="card selected draft composer" style={style} data-comment="composer" aria-label="New comment">
      <header className="card-head">
        <span className="card-status" data-status="draft">
          {composer.key ? 'Editing draft' : 'New comment'}
        </span>
        <span className="card-kind">{composer.line === composer.end_line ? `line ${composer.line}` : `lines ${composer.line}–${composer.end_line}`}</span>
        <span className="spacer" />
        <button className="card-close" aria-label="Cancel the comment" title="Cancel" onClick={closeComposer}>
          ×
        </button>
      </header>
      <blockquote className="card-quote">{composer.quote}</blockquote>
      <label className="comment-template">Template
        <select value={composer.template} onChange={(e) => changeComposer({ template: e.target.value as CommentTemplate })}>
          {Object.entries(commentTemplates).map(([key, entry]) => <option key={key} value={key}>{entry.name}</option>)}
        </select>
      </label>
      {composer.template !== 'free' && <label className="card-box-label" htmlFor="comment-main">{form.main}</label>}
      <textarea
        id="comment-main"
        className="card-response"
        aria-label={form.main}
        placeholder={composer.template === 'free' ? 'What do you want to say about this?' : form.main + '…'}
        autoFocus
        rows={Math.min(8, Math.max(3, Math.ceil(composer.comment.length / 34)))}
        value={composer.comment}
        onChange={(e) => changeComposer({ comment: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void saveComposer()
          if (e.key === 'Escape') closeComposer()
        }}
      />
      {(composer.template !== 'free' || composer.detail) && <>
        <label className="card-box-label" htmlFor="comment-detail">{form.detail}</label>
        <textarea id="comment-detail" className="card-response" rows={3} placeholder="Optional"
          value={composer.detail} onChange={(e) => changeComposer({ detail: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void saveComposer()
            if (e.key === 'Escape') closeComposer()
          }} />
      </>}
      <label className="card-check">
        <input
          type="checkbox"
          checked={composer.suggesting}
          onChange={(e) => changeComposer({ suggesting: e.target.checked, replacement: composer.replacement || composer.quote })}
        />
        Suggest a change
      </label>
      {composer.suggesting && (
        <textarea
          className="card-response"
          aria-label="Suggested text"
          rows={Math.min(8, Math.max(2, Math.ceil(composer.replacement.length / 34)))}
          value={composer.replacement}
          onChange={(e) => changeComposer({ replacement: e.target.value })}
        />
      )}
      <AssigneePicker value={composer.assignees} onChange={(assignees) => changeComposer({ assignees })} label="Assign the comment to" />
      {composer.error && (
        <p className="card-error" role="alert">
          {composer.error}
        </p>
      )}
      <div className="card-actions">
        <button className="chip-button primary" disabled={composer.busy} onClick={() => void saveComposer()}>
          {composer.busy ? 'Saving…' : 'Save draft'}
        </button>
        <button className="chip-button" onClick={closeComposer}>
          Cancel
        </button>
      </div>
      <footer className="card-foot">{login && <>Signed in as @{login}. </>}Drafts stay here until you submit them.</footer>
    </article>
  )
}

/** A comment made here that has not been sent to GitHub yet. */
export function DraftCard({ draft, place, style, measure }: BoxProps & { draft: CommentDraft; place: DraftPlace }) {
  const id = 'draft:' + draft.key
  const ref = useCallback((element: HTMLElement | null) => measure?.(id, element), [measure, id])
  const people = useStore((s) => s.githubPeople)
  return (
    <article ref={ref} className="card selected draft" style={style} data-comment={id} aria-label={`Draft comment on line ${place.line}`}>
      <header className="card-head">
        <span className="card-status" data-status="draft">
          Draft
        </span>
        <span className="card-kind">{place.state === 'gone' ? 'text not found' : `line ${place.line}`}</span>
        <span className="spacer" />
      </header>
      <blockquote className="card-quote">{draft.quote}</blockquote>
      {draft.comment && <p className="card-text">{draft.comment}</p>}
      {draft.suggestion && (
        <div className="card-change">
          <del>{draft.suggestion.old}</del>
          <ins>{draft.suggestion.new}</ins>
        </div>
      )}
      {draft.assignees.length > 0 && <p className="card-people">For {draft.assignees.map((l) => personName(l, people)).join(', ')}</p>}
      <div className="card-actions">
        <button className="chip-button" onClick={() => editDraft(draft.key)}>
          Edit
        </button>
        <button className="chip-button" onClick={() => void deleteDraft(draft.key)}>
          Delete
        </button>
      </div>
    </article>
  )
}

// ---------------------------------------------------------------------------
// The issue on a card
// ---------------------------------------------------------------------------

/** What the card's head says besides its number: who made the issue, whether it is open, whether a change waits. */
export function IssueHead({ comment, selected }: { comment: ReviewComment; selected: boolean }) {
  const issue = comment.issue!
  const people = useStore((s) => s.githubPeople)
  return (
    <>
      <span className="card-kind" data-state={issue.state} title={issue.state_reason ?? undefined}>
        {issue.state === 'open' ? 'Open' : 'Closed'}
      </span>
      <span className="card-author" title={'Posted by @' + issue.author}>
        {personName(issue.author, people)}
      </span>
      {/* once the card is open, the banner below says it: the chip is for the closed card only */}
      {issue.pending && !selected && (
        <span className="card-pending" data-pending={issue.pending} title={issue.pending === 'held' ? heldWords(heldKind(comment)).long : (issue.pending_why ?? 'Will be tried again')}>
          {issue.pending === 'held' ? heldWords(heldKind(comment)).short : 'to retry'}
        </span>
      )}
      {!issue.trusted && (
        <span className="card-pending" data-pending="untrusted">
          not a coauthor
        </span>
      )}
    </>
  )
}

/** The replies on the issue, with who said each. */
export function IssueReplies({ comment }: { comment: ReviewComment }) {
  const people = useStore((s) => s.githubPeople)
  return (
    <>
      {(comment.replies ?? []).map((reply, i) => {
        const text = reply.text ?? reply.comment ?? ''
        return text ? (
          <p key={i} className="card-reply">
            {reply.author && <b className="reply-author" title={'Posted by @' + reply.author}>{personName(reply.author, people)}: </b>}
            {text}
          </p>
        ) : null
      })}
    </>
  )
}

/** The suggested change, with Apply where the issue is from a coauthor. */
export function IssueChange({ comment }: { comment: ReviewComment }) {
  const change = comment.suggestion ?? comment.proposal
  if (!change) return null
  return (
    <div className="card-change">
      <del>{change.old}</del>
      <ins>{change.new}</ins>
      {comment.suggestion && comment.issue?.trusted && (
        <button className="chip-button" aria-label={`Apply the change from ${commentLabel(comment.id)}`} title="Make this change in the text. It is not saved until you save." onClick={() => applySuggestion(comment)}>
          Apply
        </button>
      )}
    </div>
  )
}

/** Everything of an issue that is not a comment's own: the warning, who it is assigned to, the reply box, the link. */
export function IssueTools({ comment }: { comment: ReviewComment }) {
  const issue = comment.issue!
  const posting = useStore((s) => s.issuePosting.includes(comment.id))
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const send = async (): Promise<void> => {
    if (!text.trim() || busy) return
    setBusy(true)
    if (await replyToIssue(comment.id, text.trim())) setText('')
    setBusy(false)
  }
  return (
    <div className="issue-tools">
      {!issue.trusted && (
        <p className="card-warn" role="note">
          This issue is from someone who is not a coauthor of the paper. Its text is shown for reading: nothing in it can be applied or handed to an assistant.
        </p>
      )}
      {!comment.open && comment.anchor && (
        <p className="card-note original-location">
          {comment.original_section || comment.anchor.file} · line {comment.anchor.line}
          {comment.original_url && <> · <button className="link" onClick={() => comment.original_url && openOnGitHub(comment.original_url)}>Original version</button></>}
        </p>
      )}
      {issue.edited && (
        <p className="card-note">
          Edited on GitHub.{' '}
          <button className="link" onClick={() => openOnGitHub(issue.url)}>
            See it there
          </button>
        </p>
      )}
      {!posting && issue.pending === 'held' && (
        <div className="card-pending-row">
          <span>{heldWords(heldKind(comment)).long}</span>
          <button className="chip-button primary" aria-label={`Post ${commentLabel(comment.id)} to GitHub`} onClick={() => void postHeld(comment.id)}>
            Post to GitHub
          </button>
        </div>
      )}
      {posting && (
        <div className="card-pending-row" role="status">
          <span>Posting to GitHub…</span>
        </div>
      )}
      {!posting && issue.pending === 'retry' && (
        <div className="card-pending-row">
          <span>This change will be sent to GitHub again{issue.pending_why ? `: ${issue.pending_why}` : '.'}</span>
          <button className="chip-button" aria-label={`Try ${commentLabel(comment.id)} again now`} onClick={() => void postHeld(comment.id)}>
            Try now
          </button>
        </div>
      )}
      <div className="card-people-row">
        <span className="field-label">Assigned to</span>
        <AssigneePicker value={issue.assignees} onChange={(logins) => void assignIssue(comment.id, logins)} label={`Assign ${commentLabel(comment.id)} to`} />
      </div>
      <label className="card-box-label" htmlFor={`reply-${comment.id}`}>
        Reply on GitHub now
      </label>
      <textarea
        id={`reply-${comment.id}`}
        className="card-response"
        placeholder="Write a reply…"
        aria-label={`Reply to #${issue.number}`}
        rows={Math.min(6, Math.max(2, Math.ceil(text.length / 34)))}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void send()
        }}
      />
      <div className="card-actions">
        <button className="chip-button" disabled={!text.trim() || busy} aria-label={`Send the reply to #${issue.number}`} onClick={() => void send()}>
          {busy ? 'Sending…' : 'Reply'}
        </button>
        <span className="spacer" />
        <button className="chip-button" aria-label={`Open ${commentLabel(comment.id)} on GitHub`} onClick={() => openOnGitHub(issue.url)}>
          Open on GitHub
        </button>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Submitting
// ---------------------------------------------------------------------------

function snippet(text: string, n = 70): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > n ? flat.slice(0, n - 1) + '…' : flat
}

function DraftRows() {
  const drafts = useStore((s) => s.commentDrafts)
  const picked = useStore((s) => s.submitting?.picked)
  const locked = useStore((s) => s.submitting?.phase !== 'review')
  return (
    <ul className="submit-drafts">
      {drafts.map((d) => (
        <li key={d.key}>
          <label className="submit-pick">
            <input type="checkbox" disabled={locked} checked={!!picked?.[d.key]} aria-label={`Include the comment on line ${d.line} of ${d.file}`} onChange={(e) => pickDraft(d.key, e.target.checked)} />
            <span className="submit-where">
              {d.file}:{d.line}
            </span>
          </label>
          <p className="submit-text">{d.form ? d.comment : snippet(d.comment || d.suggestion?.new || d.quote)}</p>
          <p className="submit-quote">“{snippet(d.quote, 90)}”</p>
          {d.context && d.context !== d.quote && <details className="submit-context">
            <summary>Full source lines shared with GitHub</summary>
            <div>{d.context}</div>
          </details>}
          <AssigneePicker value={d.assignees} onChange={(logins) => void assignDrafts([d.key], logins)} label={`Assign the comment on line ${d.line} to`} />
        </li>
      ))}
    </ul>
  )
}

function SubmitDone() {
  const result = useStore((s) => s.submitting?.result)!
  const drafts = useStore((s) => s.commentDrafts)
  const people = useStore((s) => s.githubPeople)
  const failed = result.failed ? drafts.find((d) => d.key === result.failed!.key) : null
  return (
    <>
      {result.created.length > 0 && (
        <>
          <p className="dialog-text" role="status">
            {result.failed ? `Created ${issueCount(result.created.length)} before it stopped:` : `Created ${issueCount(result.created.length)} on GitHub:`}
          </p>
          <ul className="submit-created">
            {result.created.map((c) => (
              <li key={c.key}>
                <button className="link" aria-label={`Open issue #${c.number} on GitHub`} onClick={() => openOnGitHub(c.url)}>
                  #{c.number}
                </button>
                {c.assignees.length > 0 && <span> · for {c.assignees.map((l) => personName(l, people)).join(', ')}</span>}
                {c.dropped.length > 0 && (
                  <span className="dialog-note" data-testid="not-assigned"> · {notAssigned(c.dropped, c.dropped_why, (l) => personName(l, people))}</span>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {result.failed && (
        <div className="dialog-warning" role="alert">
          <p>
            It stopped at {failed ? `the comment on line ${failed.line} of ${failed.file}` : 'one comment'}: {result.failed.why}
          </p>
          <p>
            {result.remaining.length > 0 ? `That one and the ${result.remaining.length} after it are still drafts.` : 'That one is still a draft.'} Submit again when it is sorted out: the ones that were created are not made twice.
          </p>
        </div>
      )}
    </>
  )
}

/** Send the drafts to GitHub as issues: the repository, who is told, and nothing sent before the button. */
export function SubmitDialog() {
  const state = useStore((s) => s.submitting)
  const drafts = useStore((s) => s.commentDrafts)
  const people = useStore((s) => s.githubPeople)
  const account = useStore((s) => s.github?.account)
  const box = useDialogFocus(state !== null)
  useEscape(state !== null, closeSubmit)
  usePeople()
  if (!state) return null
  const ticked = drafts.filter((d) => state.picked[d.key])
  const preview = state.preview
  const can = state.phase === 'review' && !state.previewing && canCreate(preview, ticked.length, state.acknowledged)
  const everyone = pickable(people)
  const name = (login: string): string => personName(login, people)
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && closeSubmit()}>
      <div className="dialog wide" role="dialog" aria-modal="true" aria-label="Submit comments as issues" tabIndex={-1} ref={box}>
        <header className="dialog-head">
          <span>Submit comments as issues</span>
          <span className="spacer" />
          <button className="icon-button" aria-label="Close" disabled={state.phase === 'busy'} onClick={closeSubmit}>
            <CloseIcon />
          </button>
        </header>
        <div className="dialog-body">
          {state.phase === 'done' && state.result ? (
            <SubmitDone />
          ) : (
            <>
              <p className="dialog-text">
                {draftCount(drafts.length)} on this computer. Each ticked one becomes an issue on GitHub, and the people it is assigned to get an email.
              </p>
              <DraftRows />
              {everyone.length > 0 && ticked.length > 0 && (
                <div className="field-row">
                  <label className="field-label" htmlFor="submit-all">
                    Assign all to
                  </label>
                  <select id="submit-all" aria-label="Assign all to" value="" disabled={state.phase !== 'review'} onChange={(e) => e.target.value && void assignDrafts(ticked.map((d) => d.key), [e.target.value])}>
                    <option value="">Choose…</option>
                    {everyone.map((p) => (
                      <option key={p.login} value={p.login}>
                        {p.label === p.login ? p.login : `${p.label} (${p.login})`}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {state.blocked && (
                <div className="dialog-warning" role="alert">
                  <p>{state.blocked}</p>
                  {account && !account.signed_in && (
                    <button className="button" onClick={openGitHub}>
                      Sign in to GitHub…
                    </button>
                  )}
                </div>
              )}
              {state.previewing && !state.blocked && <p className="dialog-text">Checking with GitHub…</p>}
              {preview && !state.blocked && (
                <div className="submit-summary" data-private={preview.private}>
                  <p className="dialog-text">
                    Posting as <b>@{preview.author}</b>. <b>{issueCount(preview.count)}</b> will be created in <b>{preview.slug}</b>, a {preview.private ? 'private' : 'public'} repository.
                  </p>
                  {!preview.can_push && (preview.people.length > 0 || preview.unassignable.length > 0) && (
                    <p className="dialog-warning" role="alert" data-testid="no-assigning">
                      {noAssigningNote(preview.slug)}
                    </p>
                  )}
                  {preview.can_push && preview.people.length > 0 && (
                    <p className="dialog-text">
                      GitHub will email {preview.people.map((p) => `${name(p.login)}${p.count > 1 ? ` (${p.count})` : ''}`).join(', ')}.
                    </p>
                  )}
                  {preview.can_push && preview.unassignable.length > 0 && (
                    <p className="dialog-note">
                      {preview.unassignable.map(name).join(', ')} cannot be assigned issues in this repository. Their comments are created without them.
                    </p>
                  )}
                  {preview.unlinked > 0 && (
                    <p className="dialog-note">
                      {preview.unlinked === 1 ? '1 will go' : `${preview.unlinked} will go`} without a link to the sentence: not yet in a pushed version. Push your versions first to get links.
                    </p>
                  )}
                  {!preview.private && (
                    <div className="dialog-warning">
                      <p>This repository is public. Your comments, suggested changes and full source lines containing the quoted sentences will be readable by anyone.</p>
                      <label className="card-check">
                        <input type="checkbox" checked={state.acknowledged} disabled={state.phase !== 'review'} onChange={(e) => changeSubmit({ acknowledged: e.target.checked })} />I understand the quoted sentences will be public
                      </label>
                    </div>
                  )}
                  {preview.problems.map((p) => (
                    <p key={p} className="dialog-error" role="alert">
                      {p}
                    </p>
                  ))}
                </div>
              )}
              {state.error && (
                <p className="dialog-error" role="alert">
                  {state.error}
                </p>
              )}
              {state.phase === 'busy' && <p className="dialog-text">Creating the issues on GitHub…</p>}
            </>
          )}
        </div>
        <footer className="dialog-foot">
          {state.phase === 'done' ? (
            <button className="button primary" onClick={closeSubmit}>
              Done
            </button>
          ) : (
            <>
              <button className="button" disabled={state.phase === 'busy'} onClick={closeSubmit}>
                Cancel
              </button>
              <button className="button primary" disabled={!can} onClick={() => void createIssues()}>
                {`Create ${issueCount(ticked.length)}`}
              </button>
            </>
          )}
        </footer>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// A status change that would post
// ---------------------------------------------------------------------------

/** The first change of a status that would reach GitHub: what will be posted, and where. */
export function PostAskDialog() {
  const ask = useStore((s) => s.postAsk)
  const box = useDialogFocus(ask !== null)
  const keep = useCallback(() => answerPost(false), [])
  useEscape(ask !== null, keep)
  if (!ask) return null
  const what = ask.words.length ? ask.words.join(' and ') : 'the change'
  return (
    <div className="overlay">
      <div className="dialog" role="dialog" aria-modal="true" aria-label="Post to GitHub" tabIndex={-1} ref={box}>
        <header className="dialog-head">
          <span>Post this to GitHub?</span>
        </header>
        <div className="dialog-body">
          <p className="dialog-text">
            Marking {commentLabel(ask.comment)} as {ask.status} will post to {ask.slug ? <b>{ask.slug}</b> : 'the paper’s repository'}: {what}.
          </p>
          <p className="dialog-text">If you keep it here, the change stays in your ledger and the card offers Post to GitHub for later.</p>
          <label className="card-check">
            <input type="checkbox" checked={ask.always} onChange={(e) => changePostAsk(e.target.checked)} />
            Do this from now on for this paper
          </label>
        </div>
        <footer className="dialog-foot">
          <button className="button" onClick={keep}>
            Keep it here
          </button>
          <button className="button primary" onClick={() => answerPost(true)}>
            Post to GitHub
          </button>
        </footer>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// The status bar
// ---------------------------------------------------------------------------

/** Who is signed in to GitHub: the item that opens the GitHub window. */
export function GitHubStatusItem() {
  const account = useStore((s) => s.github?.account)
  if (!account) return null
  const text = !account.installed ? 'GitHub unavailable' : account.signed_in ? `GitHub: @${account.login}` : 'Sign in to GitHub'
  return (
    <button className="status-item status-github" data-tone={account.signed_in ? 'ok' : 'warn'} title={account.why ?? 'Your GitHub account, the paper’s repository and the coauthors'} onClick={openGitHub}>
      {text}
    </button>
  )
}

/** Reading the issues: shown while it runs, and when GitHub could not be reached. */
export function IssueSyncItem() {
  const sync = useStore((s) => s.issueSync)
  if (sync.busy) return <span className="status-item">Reading issues from GitHub…</span>
  if (!sync.why) return null
  return (
    <button className="status-item status-issues" data-tone="warn" title={sync.why} onClick={openGitHub}>
      Issues: {sync.why}
    </button>
  )
}

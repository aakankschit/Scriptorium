import { ReplyExport } from './ReplyExport'
import { ReplyFlag } from './HistoryParts'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { COMMENT_STATUSES, SHARE_ROLES, type ReplyAccess, type ReplyRound, type ReplyRow, type ReplyThread, type ShareRole } from '@shared/types'
import { draftWithAssistant } from '../chat'
import { assistantMayRead } from '../lib/issues'
import { currentAssistant } from '../lib/assistants'
import { describeDiff, describeReply, needsSignIn, parseEmails, plain, ROLE_NAMES, when } from '../lib/replyStatus'
import { byWhom, openThreads, placeThreads, quotedWords, said } from '../lib/replyThreads'
import {
  answerThread,
  buildDiff,
  copyLink,
  createDoc,
  ensureThreads,
  ensureView,
  fetchAccess,
  loadThreads,
  openDoc,
  postComment,
  refreshReply,
  refreshView,
  setReplyAuto,
  setReplyRound,
  setReplyShow,
  shareDoc,
  showRow,
  signIn,
  updateNow,
} from '../reply'
import { revealComment, updateComment } from '../reviews'
import { set, useStore } from '../store'
import { Response } from './CommentMargin'
import { CloseIcon, RefreshIcon } from './icons'
import { Segmented, Viewer } from './PreviewPane'

/** Google's export is laid out for a printed page. In the pane it fills the width it
 * has: the columns size to their text, and the last one (file paths, which have no
 * place to break) is held narrow so the table does not run off the side. */
const DOC_CSS = `
  html { background: #fff !important; }
  body { max-width: none !important; margin: 0 !important; padding: 14px 14px 40px !important; zoom: 0.85; }
  table { width: 100% !important; margin-left: 0 !important; }
  td, th { width: auto !important; padding: 4px 6px !important; }
  td:last-child p, th:last-child p { width: 72px; overflow-wrap: anywhere; }
`

const ROLE_CHOICES: Record<ShareRole, string> = { commenter: 'Can comment', reader: 'Can view', writer: 'Can edit' }

function IdLinks({ ids, go = (id) => void revealComment(id) }: { ids: string[]; go?: (id: string) => void }) {
  return (
    <>
      {ids.map((id, i) => (
        <span key={id}>
          {i > 0 && ', '}
          <button className="link" title={`Go to ${id}`} onClick={() => go(id)}>
            {id}
          </button>
        </span>
      ))}
    </>
  )
}

/** How many comments in the Doc still wait for an answer, and on which rows. */
function ThreadsLine({ round }: { round: ReplyRound }) {
  const threads = useStore((s) => s.replyThreads[round.prefix])
  if (!threads) return null
  if (threads.error) {
    return (
      <div className="reply-line reply-threads warn">
        <span>The comments in the Doc could not be read from Google.</span>
        <button className="chip-button" onClick={() => void loadThreads(round.prefix)}>
          Try again
        </button>
      </div>
    )
  }
  if (threads.loading && !threads.list.length) return <div className="reply-line reply-threads">Reading the comments in the Doc…</div>
  const open = openThreads(threads.list, round.rows)
  if (!open.count) {
    return <div className="reply-line reply-threads">{threads.list.length ? 'Every comment in the Doc is resolved.' : 'Nobody has commented in the Doc.'}</div>
  }
  return (
    <div className="reply-line reply-threads open">
      <span>
        {open.count === 1 ? '1 open comment in the Doc: ' : `${open.count} open comments in the Doc: `}
        {open.rows.length > 0 && (
          <>
            on <IdLinks ids={open.rows} go={showRow} />
          </>
        )}
        {open.loose > 0 && (
          <>
            {open.rows.length > 0 && ', and '}
            <button className="link" onClick={() => showRow('')}>
              on the reply as a whole
            </button>
          </>
        )}
        .
      </span>
    </div>
  )
}

/** "0:42" since `since`, ticking. */
function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.round((now - since) / 1000))
  return (
    <span className="elapsed">
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
    </span>
  )
}

/** Where the round's diff PDF stands, with the button to build or update it. */
function DiffLine({ round }: { round: ReplyRound }) {
  const since = useStore((s) => s.replyDiffing[round.prefix])
  const line = describeDiff(round, !!since)
  return (
    <div className={'reply-line reply-diff' + (line.warn ? ' warn' : '')}>
      <span>
        {line.text}
        {since && (
          <>
            {' '}
            <Elapsed since={since} /> so far; the first build takes a few minutes.
          </>
        )}
      </span>
      {line.action && (
        <button className="chip-button" onClick={() => void buildDiff(round.prefix)}>
          {line.action}
        </button>
      )}
    </div>
  )
}

/** How far along the answers are, and who the Doc is shared with. */
function Facts({ round }: { round: ReplyRound }) {
  const sync = useStore((s) => s.replySync[round.prefix])
  const google = useStore((s) => s.google)
  const auto = useStore((s) => s.settings?.replyAuto ?? true)
  const line = describeReply(round, sync, google, auto)
  const answered = round.total - round.unanswered.length
  // an open comment that has an answer is still not finished
  const unfinished = round.open.filter((id) => !round.unanswered.includes(id))
  return (
    <div className="reply-facts">
      <div className="reply-line">
        <span className="reply-status" data-tone={line.tone} role="status">
          <span className="status-dot" />
          {line.text}
        </span>
        <span className="spacer" />
        {round.doc && (
          <label className="reply-auto" title="When a response or a status changes, the Doc's text is replaced a few seconds later.">
            <input type="checkbox" checked={auto} onChange={(e) => setReplyAuto(e.target.checked)} />
            Update automatically
          </label>
        )}
      </div>
      <div className="reply-line">
        <span>
          {answered} of {round.total} comments answered.
          {round.unanswered.length > 0 && (
            <>
              {' '}
              No response yet: <IdLinks ids={round.unanswered} />.
            </>
          )}
          {unfinished.length > 0 && (
            <>
              {' '}
              Answered but still open: <IdLinks ids={unfinished} />.
            </>
          )}
        </span>
      </div>
      <DiffLine round={round} />
      {round.doc && (
        <div className="reply-line reply-shared">
          {round.shared.length === 0
            ? 'Not shared with anyone yet: only you can open it.'
            : 'Shared with ' + round.shared.map((p) => `${p.email ?? p.who} (${ROLE_NAMES[p.role ?? ''] ?? p.role})`).join(', ') + '.'}
        </div>
      )}
      {round.doc && <ThreadsLine round={round} />}
    </div>
  )
}

/** What stands between the round and a Doc that is up to date, with the way past it. */
function Trouble({ round }: { round: ReplyRound }) {
  const sync = useStore((s) => s.replySync[round.prefix])
  const google = useStore((s) => s.google)
  const busy = useStore((s) => s.googleBusy)
  const auto = useStore((s) => s.settings?.replyAuto ?? true)
  const diffError = useStore((s) => s.replyDiffErrors[round.prefix])
  if (diffError) {
    return (
      <div className="banner warn reply-diff-error" role="alert">
        <span>
          The diff could not be built.
          <pre className="error-tail">{diffError.length > 1500 ? '…' + diffError.slice(-1500) : diffError}</pre>
        </span>
        <button onClick={() => void buildDiff(round.prefix)}>Try again</button>
      </div>
    )
  }
  if (!round.doc) return null
  if (needsSignIn(google, sync)) {
    return (
      <div className="banner warn" role="alert">
        <span>{busy ? 'Finish signing in in your browser…' : 'Your Google sign-in has expired or is missing. The Doc is not being updated.'}</span>
        {!busy && <button onClick={() => void signIn()}>Sign in to Google</button>}
      </div>
    )
  }
  if (sync?.phase === 'failed' && sync.kind === 'gone') {
    return (
      <div className="banner warn" role="alert">
        <span>This round’s Google Doc was deleted in Drive, or is in its bin.</span>
        <button onClick={() => createDoc(round.prefix)}>Make a new Doc</button>
      </div>
    )
  }
  if (sync?.phase === 'failed') {
    return (
      <div className="banner warn" role="alert">
        <span>{sync.kind === 'offline' ? 'Google could not be reached. The Doc is behind your answers.' : plain(sync.error ?? 'The update failed.')}</span>
        <button onClick={() => updateNow(round.prefix)}>Try again</button>
      </div>
    )
  }
  if (round.stale && !auto && !sync) {
    return (
      <div className="banner">
        <span>The Doc is behind your answers.</span>
        <button onClick={() => updateNow(round.prefix)}>Update now</button>
      </div>
    )
  }
  return null
}

/** The round has no Doc yet: what making one does, and the button. */
function Start({ round }: { round: ReplyRound }) {
  const google = useStore((s) => s.google)
  const busy = useStore((s) => s.googleBusy)
  const creating = useStore((s) => s.replySync[round.prefix]?.phase === 'updating')
  if (google && !google.installed) {
    return (
      <div className="empty reply-start">
        <p className="reply-start-title">Google’s libraries are not installed with the backend.</p>
        <button className="button" onClick={() => useStore.setState({ setupOpen: true })}>Choose a backend in Setup…</button>
      </div>
    )
  }
  if (google && !google.signed_in) {
    return (
      <div className="empty reply-start">
        <p className="reply-start-title">Sign in to Google to keep the reply in a Google Doc.</p>
        <p>
          Scriptorium can see and change only the files it makes in your Drive.
          {!google.client && ' The first sign-in asks for the OAuth client file from Google Cloud Console.'}
        </p>
        <button className="button primary" disabled={busy} onClick={() => void signIn()}>
          {busy ? 'Finish signing in in your browser…' : 'Sign in to Google'}
        </button>
      </div>
    )
  }
  return (
    <div className="empty reply-start">
      <p className="reply-start-title">No Google Doc for {round.prefix} yet.</p>
      <p>
        Making one puts the table of {round.reviewer || 'the reviewer'}’s comments and your responses in a Google Doc in your
        Drive. Only you can open it until you share it. After that, its text is replaced whenever a response or a status
        changes.
      </p>
      <button className="button primary" disabled={creating || !google} onClick={() => createDoc(round.prefix)}>
        {creating ? 'Making the Google Doc…' : 'Make the Google Doc'}
      </button>
    </div>
  )
}

/** The round's diff PDF, or what it takes to have one. */
function DiffView({ round }: { round: ReplyRound }) {
  const building = useStore((s) => !!s.replyDiffing[round.prefix])
  const diff = round.diff
  if (diff) {
    return <Viewer key={round.prefix + ':diff'} output={diff.path} version={Date.parse(diff.built ?? '') || 0} format="pdf" hidden={false} />
  }
  return (
    <div className="empty reply-start">
      <p className="reply-start-title">{building ? 'Building the diff…' : `No diff for ${round.prefix} yet.`}</p>
      {round.base ? (
        <>
          <p>
            The diff is a PDF of the paper as it is now against the version {round.reviewer || 'the reviewer'} read (commit{' '}
            {round.base}): added text blue, deleted text red, and each comment’s ID in the margin beside its passage. The table
            in the Doc links it and cites its pages.
          </p>
          <button className="button primary" disabled={building} onClick={() => void buildDiff(round.prefix)}>
            {building ? 'Building…' : 'Build the diff'}
          </button>
        </>
      ) : (
        <p>
          {round.prefix} does not record which version its reviewer read, so there is nothing to compare with. In a terminal,{' '}
          <code>scriptorium diff {round.prefix} --since COMMIT</code> builds one from a commit you name.
        </p>
      )}
    </div>
  )
}

/** The Doc as Google has it. */
function DocView({ round }: { round: ReplyRound }) {
  const view = useStore((s) => s.replyViews[round.prefix])
  const docId = round.doc?.id
  const hasPage = !!view?.path
  useEffect(() => {
    ensureView(round.prefix)
  }, [round.prefix, docId, hasPage])
  return (
    <>
      <Viewer key={round.prefix + ':' + docId} output={view?.path} version={view?.version ?? 0} format="html" hidden={false} css={DOC_CSS} />
      {!view?.path && (
        <div className="empty">
          {view?.error ? (
            <>
              <p>The Doc could not be fetched from Google.</p>
              <pre className="error-tail">{view.error}</pre>
              <button className="button" onClick={() => void refreshView(round.prefix)}>
                Try again
              </button>
            </>
          ) : (
            <p>Fetching the Doc from Google…</p>
          )}
        </div>
      )}
    </>
  )
}

/** A box to write to the Doc's readers in, with the button that posts it. Returns to being empty once posted. */
function useSaying(send: (text: string) => Promise<string | null>): {
  draft: string
  setDraft: (text: string) => void
  busy: boolean
  error: string | null
  say: () => Promise<boolean>
} {
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const say = async (): Promise<boolean> => {
    if (busy) return false
    setBusy(true)
    setError(null)
    const problem = await send(draft)
    setBusy(false)
    if (problem) setError(problem)
    else setDraft('')
    return !problem
  }
  return { draft, setDraft, busy, error, say }
}

/** One comment someone made in the Doc, with its replies, and the way to answer it there. */
function Thread({ prefix, thread }: { prefix: string; thread: ReplyThread }) {
  const [action, setAction] = useState<'resolve' | 'reopen' | null>(null)
  const pending = useRef<'resolve' | 'reopen' | null>(null)
  const { draft, setDraft, busy, error, say } = useSaying((text) => answerThread(prefix, thread.id, text, pending.current))
  const send = (what: 'resolve' | 'reopen' | null): void => {
    pending.current = what
    setAction(what)
    void say().then(() => setAction(null))
  }
  const words = quotedWords(thread)
  const whose = thread.mine ? 'your comment' : `${thread.author || 'someone'}’s comment`
  return (
    <div className={'thread' + (thread.resolved ? ' resolved' : '')} data-thread={thread.id}>
      <div className="thread-head">
        <span className="thread-who">{byWhom(thread)}</span>
        <span className="thread-when">{when(thread.created)}</span>
        <span className="card-kind">{thread.resolved ? 'resolved' : 'in the Doc'}</span>
      </div>
      {words && <blockquote className="card-quote">{words}</blockquote>}
      <p className="thread-text">{said(thread)}</p>
      {thread.replies.map((reply, i) =>
        reply.content ? (
          <p key={reply.id ?? i} className="thread-reply">
            <span className="thread-who">{byWhom(reply)}</span>
            {reply.action ? ` (${reply.action === 'resolve' ? 'resolving it' : 'opening it again'})` : ''}: {reply.content}
          </p>
        ) : (
          <p key={reply.id ?? i} className="thread-reply thread-act">
            {byWhom(reply)} {reply.action === 'resolve' ? 'resolved it' : 'opened it again'}.
          </p>
        ),
      )}
      {error && (
        <p className="dialog-error" role="alert">
          {error}
        </p>
      )}
      {thread.resolved ? (
        <div className="thread-buttons">
          <button className="chip-button" disabled={busy} onClick={() => send('reopen')}>
            {busy ? 'Opening it again…' : 'Reopen'}
          </button>
        </div>
      ) : (
        <>
          <textarea
            className="card-response thread-box"
            placeholder="Reply in the Doc…"
            aria-label={`Reply to ${whose}`}
            rows={draft.length > 70 ? 3 : 1}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && draft.trim()) send(null)
            }}
          />
          <div className="thread-buttons">
            <button className="chip-button primary" disabled={busy || !draft.trim()} title="Post the reply to the Google Doc" onClick={() => send(null)}>
              {busy && !action ? 'Posting…' : 'Reply'}
            </button>
            <button className="chip-button" disabled={busy} title="Close the comment in the Google Doc" onClick={() => send('resolve')}>
              {busy && action ? 'Resolving…' : draft.trim() ? 'Reply and resolve' : 'Resolve'}
            </button>
          </div>
        </>
      )}
    </div>
  )
}

/** The way to add a comment of your own to the Doc: about one row, or about the whole reply. */
function NewComment({ prefix, on }: { prefix: string; on: string | null }) {
  const [open, setOpen] = useState(false)
  const { draft, setDraft, busy, error, say } = useSaying((text) => postComment(prefix, text, on))
  const what = on ? `Comment on ${on} in the Doc` : 'Comment on the whole reply in the Doc'
  if (!open) {
    return (
      <button className="link thread-add" onClick={() => setOpen(true)}>
        {on ? 'Comment in the Doc' : 'Comment on the whole reply'}
      </button>
    )
  }
  const post = (): void => void say().then((done) => done && setOpen(false))
  return (
    <div className="thread thread-new">
      <textarea
        className="card-response thread-box"
        autoFocus
        placeholder={on ? `A comment about ${on}, for the Doc’s readers…` : 'A comment about the whole reply, for the Doc’s readers…'}
        aria-label={what}
        rows={2}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && draft.trim()) post()
          if (e.key === 'Escape') setOpen(false)
        }}
      />
      <p className="thread-hint">
        Everyone the Doc is shared with can read it. Google lists it with the Doc’s comments{on ? `, starting “${on}:”,` : ''} rather than beside the
        text.
      </p>
      {error && (
        <p className="dialog-error" role="alert">
          {error}
        </p>
      )}
      <div className="thread-buttons">
        <button className="chip-button primary" disabled={busy || !draft.trim()} onClick={post}>
          {busy ? 'Posting…' : 'Post to the Doc'}
        </button>
        <button className="chip-button" disabled={busy} onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </div>
  )
}

/** One row of the reply: the reviewer's comment, the response to write, and what has been said about it in the Doc. */
function Row({ round, row, threads }: { round: ReplyRound; row: ReplyRow; threads: ReplyThread[] }) {
  const comment = useStore((s) => s.comments.find((c) => c.id === row.id))
  const who = useStore((s) => currentAssistant(s.assist)?.name ?? 'Claude')
  if (!comment) return null
  const where = [row.page !== '-' ? `p. ${row.page}` : '', row.section].filter(Boolean).join(' · ')
  return (
    <article className="reply-row" data-row={row.id} aria-label={`Reply to ${row.id}`}>
      <header className="reply-row-head">
        <button className="card-id" title="Show this comment beside the text" onClick={() => void revealComment(row.id)}>
          {row.id}
        </button>
        {row.also.length > 0 && <span className="reply-also">also {row.also.join(', ')}</span>}
        <span className="reply-where" title={where}>
          {where}
        </span>
        <span className="spacer" />
        {assistantMayRead(comment) && (
          <button
            className="chip-button claude"
            title={`Ask ${who} to propose the response to this comment. Nothing is recorded until you agree.`}
            onClick={() => draftWithAssistant(row.id)}
          >
            Draft with {who}
          </button>
        )}
        <select aria-label={'Status of ' + row.id} value={comment.status} onChange={(e) => void updateComment(row.id, { status: e.target.value })}>
          {COMMENT_STATUSES.map((status) => (
            <option key={status} value={status}>
              {status}
            </option>
          ))}
        </select>
      </header>
      {comment.quote && <blockquote className="card-quote">{comment.quote}</blockquote>}
      <p className="reply-comment">{comment.comment?.trim() || '(highlight only)'}</p>
      <Response comment={comment} perLine={64} />
      <ReplyFlag comment={comment} />
      {threads.map((thread) => (
        <Thread key={thread.id} prefix={round.prefix} thread={thread} />
      ))}
      {round.doc && <NewComment prefix={round.prefix} on={row.id} />}
    </article>
  )
}

/** The reply, to write: every row's response, and the comments made in the Doc under the rows they are about. */
function EditView({ round }: { round: ReplyRound }) {
  const threads = useStore((s) => s.replyThreads[round.prefix])
  const auto = useStore((s) => s.settings?.replyAuto ?? true)
  const placed = useMemo(() => placeThreads(threads?.list ?? [], round.rows), [threads, round.rows])
  return (
    <div className="reply-edit">
      {!round.doc && <Start round={round} />}
      <p className="reply-note">
        {round.doc
          ? `Write the responses here. The Google Doc is rebuilt from them ${auto ? 'a few seconds after each change' : 'when you update it'}, so an edit made in Google Docs itself would be lost.`
          : 'The responses can be written before there is a Doc: making it puts them in.'}
      </p>
      {round.doc && (
        <section className="reply-row reply-whole" data-row="" aria-label="Comments on the whole reply">
          {placed.loose.map((thread) => (
            <Thread key={thread.id} prefix={round.prefix} thread={thread} />
          ))}
          <NewComment prefix={round.prefix} on={null} />
        </section>
      )}
      {round.rows.map((row) => (
        <Row key={row.id} round={round} row={row} threads={placed.byRow[row.id] ?? []} />
      ))}
    </div>
  )
}

function ShareDialog({ round }: { round: ReplyRound }) {
  const people = useStore((s) => s.people)
  const title = useStore((s) => s.info?.title ?? '')
  const [emails, setEmails] = useState<string[]>([])
  const [draft, setDraft] = useState('')
  const [role, setRole] = useState<ShareRole>('commenter')
  const [message, setMessage] = useState(`Here are my responses to your comments on “${title}”.`)
  const [tell, setTell] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [access, setAccess] = useState<ReplyAccess[] | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const diffLine = describeDiff(round, false)
  const close = (): void => set({ shareOpen: false })

  useEffect(() => {
    input.current?.focus()
    let live = true
    void fetchAccess(round.prefix).then((list) => live && setAccess(list))
    return () => {
      live = false
    }
  }, [round.prefix, round.shared.length])

  // the people the paper knows an address for, the round's reviewer first
  const suggestions = useMemo(
    () =>
      [...people]
        .sort((a, b) => Number(b.initials === round.initials) - Number(a.initials === round.initials))
        .filter((p) => !emails.some((e) => e.toLowerCase() === p.email.toLowerCase()))
        .filter((p) => !round.shared.some((s) => s.email?.toLowerCase() === p.email.toLowerCase())),
    [people, emails, round],
  )

  /** Turn what is typed into addresses; what is not an address stays in the box. */
  const take = (text: string): string[] => {
    const parsed = parseEmails(text, emails)
    const next = [...emails, ...parsed.emails]
    setEmails(next)
    setDraft(parsed.rest.join(' '))
    setError(parsed.rest.length ? `${parsed.rest.join(', ')} ${parsed.rest.length === 1 ? 'is not an email address' : 'are not email addresses'}.` : null)
    return parsed.rest.length ? [] : next
  }

  const onKey = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Enter' || e.key === ',' || e.key === ' ' || e.key === ';') {
      if (draft.trim()) {
        e.preventDefault()
        take(draft)
      } else if (e.key !== 'Enter') e.preventDefault()
    } else if (e.key === 'Backspace' && !draft && emails.length) {
      setEmails(emails.slice(0, -1))
    }
  }

  const share = async (): Promise<void> => {
    const list = draft.trim() ? take(draft) : emails
    if (!list.length) return
    setBusy(true)
    setError(null)
    const problem = await shareDoc(round.prefix, list, role, message, tell)
    setBusy(false)
    if (problem) setError(problem)
    else close()
  }

  const count = emails.length
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="dialog" role="dialog" aria-label="Share the Google Doc" onKeyDown={(e) => e.key === 'Escape' && close()}>
        <header className="dialog-head">
          <span>Share the reply to {round.reviewer || round.prefix}</span>
          <span className="spacer" />
          <button className="icon-button" aria-label="Close" onClick={close}>
            <CloseIcon />
          </button>
        </header>
        <div className="dialog-body">
          <label className="field-label" htmlFor="share-emails">
            Email addresses
          </label>
          <div className="chips" onClick={() => input.current?.focus()}>
            {emails.map((email) => (
              <span key={email} className="chip">
                {email}
                <button aria-label={`Remove ${email}`} onClick={() => setEmails(emails.filter((e) => e !== email))}>
                  <CloseIcon />
                </button>
              </span>
            ))}
            <input
              id="share-emails"
              ref={input}
              value={draft}
              placeholder={count ? '' : 'name@example.org'}
              spellCheck={false}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onKey}
              onBlur={() => draft.trim() && take(draft)}
              onPaste={(e) => {
                e.preventDefault()
                take(draft + ' ' + e.clipboardData.getData('text'))
              }}
            />
          </div>
          {suggestions.length > 0 && (
            <div className="suggestions">
              {suggestions.map((p) => (
                <button key={p.email} className="chip-button" title={p.email} onClick={() => setEmails([...emails, p.email])}>
                  + {p.name ?? p.initials}
                </button>
              ))}
            </div>
          )}

          <div className="field-row">
            <label className="field-label" htmlFor="share-role">
              They
            </label>
            <select id="share-role" value={role} onChange={(e) => setRole(e.target.value as ShareRole)}>
              {SHARE_ROLES.map((r) => (
                <option key={r} value={r}>
                  {ROLE_CHOICES[r].toLowerCase()}
                </option>
              ))}
            </select>
            <span className="spacer" />
            <label className="reply-auto">
              <input type="checkbox" checked={tell} onChange={(e) => setTell(e.target.checked)} />
              Google emails them the link
            </label>
          </div>

          {tell && (
            <>
              <label className="field-label" htmlFor="share-message">
                Message in the email
              </label>
              <textarea id="share-message" className="card-response" rows={3} value={message} onChange={(e) => setMessage(e.target.value)} />
            </>
          )}

          {error && (
            <p className="dialog-error" role="alert">
              {error}
            </p>
          )}
          {diffLine.warn && (
            <p className="dialog-warning">
              {diffLine.text} {diffLine.action ? `${diffLine.action} first, or they get the table without ${round.diff ? 'an up-to-date diff' : 'it'}.` : ''}
            </p>
          )}

          <div className="access">
            <div className="field-label">Who can open it now</div>
            {access === null ? (
              round.shared.length ? (
                round.shared.map((p) => (
                  <div key={p.who} className="access-row">
                    <span>{p.email ?? p.who}</span>
                    <span className="access-role">{ROLE_NAMES[p.role ?? ''] ?? p.role}</span>
                  </div>
                ))
              ) : (
                <div className="access-row dim">Only you.</div>
              )
            ) : (
              access.map((p, i) => (
                <div key={(p.email ?? p.name ?? '') + i} className="access-row">
                  <span>{p.email ?? p.name ?? (p.type === 'anyone' ? 'Anyone with the link' : p.type)}</span>
                  <span className="access-role">{p.role === 'owner' ? 'you (owner)' : (ROLE_NAMES[p.role ?? ''] ?? p.role)}</span>
                </div>
              ))
            )}
          </div>
        </div>
        <footer className="dialog-foot">
          <button className="button" onClick={close}>
            Cancel
          </button>
          <button className="button primary" disabled={busy || (!count && !draft.trim())} onClick={() => void share()}>
            {busy ? 'Sharing…' : count > 1 ? `Share with ${count} people` : 'Share'}
          </button>
        </footer>
      </div>
    </div>
  )
}

export function ReplyPane() {
  const rounds = useStore((s) => s.replies)
  const current = useStore((s) => s.replyRound)
  const shareOpen = useStore((s) => s.shareOpen)
  const show = useStore((s) => s.replyShow)
  const round = rounds.find((r) => r.prefix === current) ?? rounds[0]
  const loading = useStore((s) => (round ? !!s.replyViews[round.prefix]?.loading || !!s.replyThreads[round.prefix]?.loading : false))
  const prefix = round?.prefix
  const docId = round?.doc?.id
  // the comments in the Doc are read when the round comes on show, and again when the window is come back to
  useEffect(() => {
    if (!prefix || !docId) return
    ensureThreads(prefix)
    const back = (): void => ensureThreads(prefix, true)
    window.addEventListener('focus', back)
    return () => window.removeEventListener('focus', back)
  }, [prefix, docId])
  if (!round) {
    return (
      <section className="dock-page" aria-label="Reply">
        <div className="empty">
          <p>Reading the reviews…</p>
        </div>
      </section>
    )
  }
  return (
    <section className="dock-page reply" aria-label="Reply">
      <div className="dock-bar reply-bar">
        {rounds.length > 1 ? (
          <Segmented label="Round" value={round.prefix} options={rounds.map((r) => ({ value: r.prefix, label: r.prefix }))} onChange={setReplyRound} />
        ) : (
          <span className="reply-round">{round.prefix}</span>
        )}
        <span className="dock-status" title={round.reviewer}>
          {round.reviewer}
        </span>
        <Segmented
          label="Show"
          value={show}
          options={[
            { value: 'edit', label: 'Write' },
            { value: 'doc', label: 'Doc' },
            { value: 'diff', label: 'Diff' },
          ]}
          onChange={setReplyShow}
        />
        <ReplyExport round={round.prefix} key={round.prefix} />
        {round.doc && (
          <div className="reply-actions">
            <button className="chip-button" title="Open the Doc in your browser" onClick={() => openDoc(round.prefix)}>
              Open in Google Docs
            </button>
            <button className="chip-button" title="Copy the Doc’s link" onClick={() => void copyLink(round.prefix)}>
              Copy link
            </button>
            <button className="chip-button primary" onClick={() => set({ shareOpen: true })}>
              Share…
            </button>
            <button className="icon-button" title="Read the Doc and its comments from Google again" disabled={loading} onClick={() => refreshReply(round.prefix)}>
              <RefreshIcon />
            </button>
          </div>
        )}
      </div>
      <Facts round={round} />
      <Trouble round={round} />
      <div className="dock-body">
        {show === 'diff' ? (
          <DiffView round={round} />
        ) : show === 'edit' ? (
          <EditView round={round} />
        ) : round.doc ? (
          <DocView round={round} />
        ) : (
          <Start round={round} />
        )}
      </div>
      {shareOpen && round.doc && <ShareDialog round={round} />}
    </section>
  )
}

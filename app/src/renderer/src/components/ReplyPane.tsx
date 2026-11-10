import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { SHARE_ROLES, type ReplyAccess, type ReplyRound, type ShareRole } from '@shared/types'
import { describeDiff, describeReply, needsSignIn, parseEmails, plain, ROLE_NAMES } from '../lib/replyStatus'
import {
  buildDiff,
  copyLink,
  createDoc,
  ensureView,
  fetchAccess,
  openDoc,
  refreshView,
  setReplyAuto,
  setReplyRound,
  setReplyShow,
  shareDoc,
  signIn,
  updateNow,
} from '../reply'
import { revealComment } from '../reviews'
import { set, useStore } from '../store'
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

function IdLinks({ ids }: { ids: string[] }) {
  return (
    <>
      {ids.map((id, i) => (
        <span key={id}>
          {i > 0 && ', '}
          <button className="link" title={`Go to ${id}`} onClick={() => void revealComment(id)}>
            {id}
          </button>
        </span>
      ))}
    </>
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
        <p>In a terminal, install Scriptorium with its Google part, then open the paper again:</p>
        <pre className="error-tail">uv tool install --reinstall "/path/to/Scriptorium[google]"</pre>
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
  const loading = useStore((s) => (round ? !!s.replyViews[round.prefix]?.loading : false))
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
            { value: 'table', label: 'Table' },
            { value: 'diff', label: 'Diff' },
          ]}
          onChange={setReplyShow}
        />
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
            <button className="icon-button" title="Fetch the Doc from Google again" disabled={loading} onClick={() => void refreshView(round.prefix)}>
              <RefreshIcon />
            </button>
          </div>
        )}
      </div>
      <Facts round={round} />
      <Trouble round={round} />
      <div className="dock-body">
        {show === 'diff' ? <DiffView round={round} /> : round.doc ? <DocView round={round} /> : <Start round={round} />}
      </div>
      {shareOpen && round.doc && <ShareDialog round={round} />}
    </section>
  )
}

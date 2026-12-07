/** Getting coauthors' versions: the Get the Latest window, the window for what to keep where you and a coauthor changed
 * the same words, the status bar item, and the offer to set the name and email versions are saved with. */

import { useEffect, useMemo, useState } from 'react'
import type { GitHubPeople, VersionInfo } from '@shared/types'
import { hasMarkers, authorName, identityFromAccount, count, explainFailure, nameFiles, passages, pullOutcome, undecided, type ConflictItem, type Failure, type Piece } from '../lib/sync'
import { since, when } from '../lib/versionText'
import {
  acceptFile,
  askCancelMerge,
  closeUnfinished,
  cancelMerge,
  changeMessage,
  checkIncoming,
  choosePassage,
  closeGetLatest,
  confirmGetLatest,
  continueMerge,
  editPassage,
  editWhole,
  finishMerge,
  identitySet,
  keepWholeFile,
  openGetLatest,
  openUnfinished,
  remaining,
  saveThenGet,
} from '../sync'
import { useStore } from '../store'
import { useDialogFocus } from './dialogFocus'
import { Dialog } from './VersionParts'

const api = window.api

// ---------------------------------------------------------------------------
// Name and email
// ---------------------------------------------------------------------------

/**
 * Git signs every version with a name and an email. When they are missing, this offers to set them for this paper
 * from the person's GitHub account, showing exactly what will be set. Nothing is set until the button is pressed.
 */
export function IdentityOffer({ after }: { after: () => void }) {
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [login, setLogin] = useState<string | null>(null)
  const [publicEmail, setPublicEmail] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void (async () => {
      let account = null
      try {
        account = await api.githubAccount()
      } catch {
        return
      }
      if (!live || !account?.signed_in || !account.login) return
      setLogin(account.login)
      const offered = identityFromAccount({ login: account.login, name: account.name, id: account.id, email: account.email })
      setPublicEmail(!!account.email)
      setName((now) => now || offered.name)
      setEmail((now) => now || offered.email)
      // a coauthor the paper lists under this login has an email of their own
      const people = await api.backendTry<GitHubPeople>('github.people')
      if (!live || !people.ok) return
      const mine = people.result.coauthors.find((c) => c.github && c.github.toLowerCase() === account.login!.toLowerCase())
      if (mine?.email) {
        setEmail(mine.email)
        if (mine.name) setName(mine.name)
      }
    })()
    return () => {
      live = false
    }
  }, [])
  const ready = !!name.trim() && /^[^\s@<>]+@[^\s@<>]+$/.test(email.trim()) && !busy
  const set = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    const got = await api.backendTry<{ name: string; email: string }>('sync.identity', { name: name.trim(), email: email.trim() })
    setBusy(false)
    if (!got.ok) return setError(explainFailure(got.message, got.data).sentence)
    after()
  }
  return (
    <div className="identity-offer" role="group" aria-label="Set your name and email">
      <p className="dialog-text">Versions are saved with a name and an email. Set them for this paper only (nothing else on this computer changes):</p>
      <label className="field-label" htmlFor="identity-name">
        Name
      </label>
      <input id="identity-name" className="np-input" value={name} spellCheck={false} onChange={(e) => setName(e.target.value)} />
      <label className="field-label identity-gap" htmlFor="identity-email">
        Email
      </label>
      <input id="identity-email" className="np-input" value={email} spellCheck={false} onChange={(e) => setEmail(e.target.value)} />
      <p className="np-hint">
        {login
          ? `Filled in from your GitHub account, @${login}. ${publicEmail ? 'The address is the public one on your account' : 'You have no public email, so the address is the private one GitHub keeps for you'}: change it if you use another.`
          : 'Not signed in to GitHub, so nothing could be filled in. Type them, or sign in first (the item at the right of the status bar).'}
      </p>
      {ready && (
        <p className="identity-will" data-testid="identity-will">
          This paper’s versions will be saved as <b>{name.trim()}</b> &lt;{email.trim()}&gt;.
        </p>
      )}
      {error && (
        <p className="dialog-error" role="alert">
          {error}
        </p>
      )}
      <button className="button primary" disabled={!ready} onClick={() => void set()}>
        {busy ? 'Setting…' : 'Set Name and Email for This Paper'}
      </button>
    </div>
  )
}

/** A failure in a sentence, with what git said under Details. */
export function FailureNote({ failure, after }: { failure: Failure; after: () => void }) {
  return (
    <div className="sync-failure" role="alert">
      <p className="version-error">{failure.sentence}</p>
      {failure.details && failure.details !== failure.sentence && (
        <details className="sync-details">
          <summary>Details</summary>
          <pre>{failure.details}</pre>
        </details>
      )}
      {failure.kind === 'identity' && <IdentityOffer after={after} />}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Get the Latest
// ---------------------------------------------------------------------------

function authorOf(v: VersionInfo, coauthors: { name: string; email: string | null; github: string | null }[]): string | null {
  return authorName(v.author, coauthors)
}

const NO_COAUTHORS: { name: string; email: string | null; github: string | null }[] = []

export function GetLatestDialog() {
  const state = useStore((s) => s.getLatest)
  const saving = useStore((s) => !!s.saving)
  const stored = useStore((s) => s.githubPeople?.coauthors)
  const [loaded, setLoaded] = useState<typeof NO_COAUTHORS>(NO_COAUTHORS)
  const open = !!state
  useEffect(() => {
    if (!open || stored) return
    let live = true
    void api.backendTry<GitHubPeople>('github.people').then((got) => {
      if (live && got.ok) setLoaded(got.result.coauthors)
    })
    return () => {
      live = false
    }
  }, [open, stored])
  const coauthors = stored ?? loaded
  if (!state || saving) return null
  const { phase, status } = state
  const incoming = status?.incoming ?? []
  const behind = status?.behind ?? incoming.length
  const overlap = status?.overlap ?? []
  const busy = phase === 'working' || state.saving
  const files = status?.incoming_files ?? []
  return (
    <Dialog
      label="Get the latest"
      title="Get the Latest"
      close={closeGetLatest}
      wide
      foot={
        <>
          {phase === 'ready' && <span className="np-hint">Your open files are saved first. History keeps a checkpoint of the paper as it is now.</span>}
          <span className="spacer" />
          {(phase === 'ready' || phase === 'needs' || phase === 'looking' || phase === 'working') && (
            <button className="button" disabled={busy} onClick={closeGetLatest}>
              Cancel
            </button>
          )}
          {phase === 'ready' && (
            <button className="button primary" onClick={() => void confirmGetLatest()}>
              {overlap.length ? 'Save a Version, Then Get the Latest' : 'Get the Latest'}
            </button>
          )}
          {phase === 'needs' && (
            <button className="button primary" disabled={state.saving || !state.message.trim()} onClick={() => void saveThenGet()}>
              {state.saving ? 'Saving…' : 'Save Version and Get the Latest'}
            </button>
          )}
          {phase === 'failed' && (
            <>
              <button className="button" onClick={closeGetLatest}>
                Close
              </button>
              <button
                className="button primary"
                onClick={() => {
                  const from = state.from
                  closeGetLatest()
                  void openGetLatest(from)
                }}
              >
                Try Again
              </button>
            </>
          )}
          {phase === 'done' && (
            <button className="button primary" onClick={closeGetLatest}>
              Done
            </button>
          )}
        </>
      }
    >
      {phase === 'looking' && <p className="np-hint">Saving your open files, then asking GitHub what your coauthors have…</p>}
      {phase === 'working' && <p className="np-hint">Bringing your coauthors’ versions in…</p>}
      {(phase === 'ready' || phase === 'needs') && (
        <>
          <p>
            {phase === 'ready' ? (
              <>
                Your coauthors have <b>{count(behind, 'version')}</b> that you do not have yet.
              </>
            ) : (
              pullOutcome({ state: 'needs_version', files: state.needs }).text
            )}
          </p>
          {phase === 'ready' && incoming.length > 0 && (
            <section>
              <div className="field-label">Versions coming in</div>
              {incoming.map((v) => (
                <div key={v.sha} className="hist-file sync-version" title={`${v.subject}\n${v.short} · ${when(v.time)}`}>
                  <span className="sync-subject">{v.subject}</span>
                  <span className="diff-count">
                    {[authorOf(v, coauthors), since(v.time) || when(v.time)].filter(Boolean).join(' · ')}
                  </span>
                </div>
              ))}
              {behind > incoming.length && <div className="np-hint">and {behind - incoming.length} older ones</div>}
            </section>
          )}
          {phase === 'ready' && files.length > 0 && (
            <section>
              <div className="field-label">Files they changed ({files.length})</div>
              {files.map((f) => (
                <div key={f} className="hist-file">
                  <span>{f}</span>
                  {overlap.includes(f) && <span className="diff-count">you changed it too</span>}
                </div>
              ))}
            </section>
          )}
          {phase === 'ready' && overlap.length > 0 && (
            <p className="sync-note">
              You changed {overlap.length === 1 ? 'one of these files' : `${overlap.length} of these files`} since your last version ({nameFiles(overlap)}). Next you save a version of {overlap.length === 1 ? 'it' : 'them'}, so that nothing you wrote can be lost, and the latest comes in right after.
            </p>
          )}
          {phase === 'needs' && (
            <>
              <section>
                <div className="field-label">Files in this version</div>
                {state.needs.map((f) => (
                  <div key={f} className="hist-file">
                    {f}
                  </div>
                ))}
              </section>
              <section>
                <label className="field-label" htmlFor="sync-version-message">
                  What this version is
                </label>
                <textarea id="sync-version-message" className="np-input version-summary" rows={2} value={state.message} spellCheck onChange={(e) => changeMessage(e.target.value)} />
                <p className="np-hint">It is saved on this computer only, then your coauthors’ versions come in. Nothing is sent to GitHub.</p>
              </section>
            </>
          )}
        </>
      )}
      {phase === 'done' && state.outcome && (
        <p className="sync-outcome" data-tone={state.outcome.tone} role="status">
          {state.outcome.text}
        </p>
      )}
      {state.failure && <FailureNote failure={state.failure} after={identitySet} />}
    </Dialog>
  )
}

// ---------------------------------------------------------------------------
// The status bar
// ---------------------------------------------------------------------------

/** `↓ n` when coauthors have versions waiting; a plain warning while getting them is not finished. */
export function SyncStatusItem() {
  const ok = useStore((s) => !!s.history?.ok)
  const merging = useStore((s) => s.merging)
  const behind = useStore((s) => s.remote?.behind ?? 0)
  const why = useStore((s) => s.syncCheck.why)
  const getting = useStore((s) => s.getLatest !== null || s.conflictView !== null)
  if (!ok) return null
  if (merging) {
    return (
      <button className="status-item status-button" data-tone="warn" title="Getting your coauthors’ versions stopped halfway. Save a Version and Push Versions wait until you finish it or cancel it." onClick={() => openUnfinished('open')}>
        Getting the latest is not finished
      </button>
    )
  }
  if (behind > 0) {
    return (
      <button
        className="status-item status-button sync-incoming"
        data-status="busy"
        aria-label={`${count(behind, 'version')} from your coauthors waiting. Get the latest`}
        title={`${count(behind, 'version')} from your coauthors ${behind === 1 ? 'is' : 'are'} waiting. Click to get the latest.`}
        disabled={getting}
        onClick={() => void openGetLatest('status')}
      >
        ↓ {behind}
      </button>
    )
  }
  if (why) {
    return (
      <button
        className="status-item status-button sync-quiet"
        aria-label="Could not look for your coauthors’ versions"
        title={`Could not look for your coauthors’ versions just now. ${why} Click to look again.`}
        onClick={() => void checkIncoming('asked')}
      >
        ↓ ?
      </button>
    )
  }
  return null
}

// ---------------------------------------------------------------------------
// What to keep
// ---------------------------------------------------------------------------

function lastLines(text: string, n: number): string {
  const all = text.replace(/\r?\n$/, '').split(/\r?\n/)
  return all.slice(-n).join('\n')
}

function firstLines(text: string, n: number): string {
  return text.replace(/\r?\n$/, '').split(/\r?\n/).slice(0, n).join('\n')
}

function Words({ text }: { text: string }) {
  return <pre className="merge-words">{text === '' ? '(nothing)' : text.replace(/\r?\n$/, '')}</pre>
}

function FileCard({ item }: { item: ConflictItem }) {
  const { file, pieces, picks, settled, busy, error } = item
  const left = pieces ? undecided(picks) : 1
  const parts = pieces ? passages(pieces) : []
  // the text just before and after each passage, so that it can be found
  const around = (at: number): { before: string; after: string } => {
    const list: Piece[] = pieces ?? []
    let k = -1
    let index = -1
    for (let i = 0; i < list.length; i++) {
      if (list[i].kind === 'passage') k++
      if (k === at) {
        index = i
        break
      }
    }
    const before = list[index - 1]
    const after = list[index + 1]
    return { before: before?.kind === 'text' ? lastLines(before.text, 2) : '', after: after?.kind === 'text' ? firstLines(after.text, 2) : '' }
  }
  const state = settled ? 'decided' : pieces ? (left === 0 ? 'all chosen' : `${count(left, 'choice')} to make`) : 'choose one'
  return (
    <section className="merge-file" data-settled={settled || undefined} aria-label={`Changes to ${file.path}`}>
      <header className="merge-file-head">
        <span className="merge-file-name">{file.path}</span>
        <span className="merge-file-state" data-done={settled || (pieces && left === 0) || undefined}>
          {settled ? '✓ ' : ''}
          {state}
        </span>
      </header>
      {!settled && pieces && parts.map((p, k) => {
        const pick = picks[k]
        const near = around(k)
        return (
          <div key={k} className="merge-passage" role="group" aria-label={`Passage ${k + 1} of ${parts.length} in ${file.path}`}>
            {parts.length > 1 && (
              <div className="merge-passage-title">
                Passage {k + 1} of {parts.length}
              </div>
            )}
            {near.before && <pre className="merge-around">{near.before}</pre>}
            <div className="merge-sides">
              <div className="merge-side" data-side="mine">
                <div className="merge-side-title">Mine</div>
                <Words text={p.ours} />
              </div>
              <div className="merge-side" data-side="theirs">
                <div className="merge-side-title">Theirs</div>
                <Words text={p.theirs} />
              </div>
            </div>
            {near.after && <pre className="merge-around">{near.after}</pre>}
            <div className="merge-choose" role="group" aria-label="What to keep">
              {(['ours', 'theirs', 'both'] as const).map((c) => (
                <button key={c} className="chip-button" aria-pressed={pick.choice === c && !pick.edited} onClick={() => choosePassage(file.path, k, c)}>
                  {c === 'ours' ? 'Keep mine' : c === 'theirs' ? 'Keep theirs' : 'Keep both'}
                </button>
              ))}
            </div>
            {(pick.choice !== null || pick.edited) && (
              <>
                <label className="merge-result-label" htmlFor={`merge-${file.path}-${k}`}>
                  What the paper will say here (you can change it)
                </label>
                <textarea
                  id={`merge-${file.path}-${k}`}
                  className="np-input merge-result"
                  rows={Math.min(8, Math.max(2, pick.text.split('\n').length))}
                  value={pick.text}
                  spellCheck
                  onChange={(e) => editPassage(file.path, k, e.target.value)}
                />
              </>
            )}
          </div>
        )
      })}
      {!settled && !pieces && <WholeFile item={item} />}
      {error && (
        <p className="dialog-error" role="alert">
          {error}
        </p>
      )}
      {busy && <p className="np-hint">Working…</p>}
    </section>
  )
}

/** A file that is chosen as a whole: not text, deleted on one side, or text whose passages cannot be told apart. */
function WholeFile({ item }: { item: ConflictItem }) {
  const { file, busy } = item
  const iDeleted = file.kind === 'deleted' && file.ours === null
  const theyDeleted = file.kind === 'deleted' && file.theirs === null
  const what =
    file.kind === 'binary'
      ? 'This file is not text, so it cannot be mixed: keep your copy or theirs.'
      : iDeleted
        ? 'You deleted this file, and a coauthor changed it. Keep it deleted, or keep their file.'
        : theyDeleted
          ? 'A coauthor deleted this file, and you changed it. Keep your file, or keep it deleted.'
          : file.kind === 'text' && file.merged !== null && !hasMarkers(file.merged)
            ? 'The conflict markers are gone from this file: it looks as though you settled it by hand. It counts as decided only when you press Use This Text below, once you have checked it.'
            : 'The two copies could not be cut into passages. Keep one whole, or write the file yourself below.'
  return (
    <div className="merge-whole">
      <p className="dialog-text">{what}</p>
      <div className="merge-choose" role="group" aria-label="What to keep">
        <button className="chip-button" disabled={busy} onClick={() => void keepWholeFile(file.path, 'ours')}>
          {iDeleted ? 'Keep mine (deleted)' : 'Keep mine'}
        </button>
        <button className="chip-button" disabled={busy} onClick={() => void keepWholeFile(file.path, 'theirs')}>
          {theyDeleted ? 'Keep theirs (deleted)' : 'Keep theirs'}
        </button>
      </div>
      {file.kind === 'text' && file.merged !== null && (
        <>
          <label className="merge-result-label" htmlFor={`merge-whole-${file.path}`}>
            Or write the file yourself, with no <code>&lt;&lt;&lt;&lt;&lt;&lt;&lt;</code> or <code>&gt;&gt;&gt;&gt;&gt;&gt;&gt;</code> lines left
          </label>
          <textarea id={`merge-whole-${file.path}`} className="np-input merge-result" rows={8} value={item.whole} spellCheck={false} onChange={(e) => editWhole(file.path, e.target.value)} />
          <button className="chip-button" disabled={busy} onClick={() => void acceptFile(file.path)}>
            Use This Text
          </button>
        </>
      )}
    </div>
  )
}

function whatWaits(waiting: 'open' | 'save' | 'push' | 'get' | null): string {
  if (waiting === 'save') return 'Saving a version waits until this is finished.'
  if (waiting === 'push') return 'Pushing versions waits until this is finished.'
  if (waiting === 'get') return 'Getting the latest again waits until this is finished.'
  return 'Saving a version and pushing versions wait until it is finished.'
}

/** The window for a merge that is not finished: continue it or cancel it, then the files that need a decision. It does not
 * close on Escape or on a click outside: it is left by finishing, or by cancelling after a question. */
export function ConflictDialog() {
  const view = useStore((s) => s.conflictView)
  const box = useDialogFocus(!!view)
  const items = view?.items
  const left = useMemo(() => (items ? remaining(items) : { files: 0, passages: 0 }), [items])
  if (!view) return null
  const ask = view.step === 'ask'
  const cancelling = view.busy === 'cancelling'
  const blocked = !!view.busy || view.loading
  return (
    <div className="overlay merge-overlay">
      <div className="dialog wide merge-dialog" role="dialog" aria-modal="true" aria-label={ask ? 'Getting the latest is not finished' : 'Choose what to keep'} tabIndex={-1} ref={box}>
        <header className="dialog-head">
          <span>{ask ? 'Getting the latest is not finished' : 'Choose What to Keep'}</span>
        </header>
        <div className="dialog-body hist-body">
          {ask ? (
            <>
              <p>
                Getting your coauthors’ versions stopped halfway: some files need a decision from you, and the paper is part yours, part theirs until you make it.
              </p>
              <p className="sync-note">{whatWaits(view.waiting)}</p>
              <p className="np-hint">Continue to choose what to keep in each file. Or cancel, which puts every file back exactly as it was before you got the latest.</p>
            </>
          ) : (
            <>
              <p className="merge-count" role="status" data-done={left.passages === 0 || undefined}>
                {left.passages === 0
                  ? 'Everything is decided. Finish saves the result as a version.'
                  : `${count(left.passages, 'choice')} left to make in ${count(left.files, 'file')}.`}
              </p>
              <p className="np-hint">Mine is what you wrote, theirs is what a coauthor wrote. Nothing is final until you finish, and Cancel puts every file back.</p>
              {view.waiting && view.waiting !== 'open' && <p className="sync-note">{whatWaits(view.waiting)}</p>}
              {view.items.map((item) => (
                <FileCard key={item.file.path} item={item} />
              ))}
            </>
          )}
          {view.error && (
            <p className="dialog-error" role="alert">
              {view.error}
            </p>
          )}
        </div>
        <footer className="dialog-foot">
          {view.confirmCancel ? (
            <>
              <span className="merge-confirm" role="alert">
                Put the paper back as it was? Everything you chose here is thrown away.
              </span>
              <span className="spacer" />
              <button className="button" disabled={blocked} onClick={() => askCancelMerge(false)}>
                Keep Going
              </button>
              <button className="button danger" disabled={blocked} onClick={() => void cancelMerge()}>
                {cancelling ? 'Cancelling…' : 'Cancel Getting the Latest'}
              </button>
            </>
          ) : (
            <>
              <button className="button" disabled={blocked} onClick={() => askCancelMerge(true)}>
                Cancel Getting the Latest…
              </button>
              <button
                className="button"
                disabled={blocked}
                title="Look at the files first. The status bar keeps “Getting the latest is not finished” until you finish or cancel; what you chose here and did not accept is forgotten."
                onClick={() => closeUnfinished()}
              >
                Not Now
              </button>
              <span className="spacer" />
              {ask ? (
                <button className="button primary" disabled={blocked} onClick={() => void continueMerge()}>
                  {view.loading ? 'Looking…' : 'Continue'}
                </button>
              ) : (
                <button className="button primary" disabled={blocked || left.passages > 0} onClick={() => void finishMerge()}>
                  {view.busy === 'finishing' ? 'Finishing…' : 'Finish'}
                </button>
              )}
            </>
          )}
        </footer>
      </div>
    </div>
  )
}


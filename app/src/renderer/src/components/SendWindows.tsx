import { useEffect, useState } from 'react'
import type { GoogleStatus } from '@shared/types'
import { notify, saveAll } from '../actions'
import { refreshHistorySoon } from '../history'
import { unwrapped } from '../lib/errors'
import { lastVersion, sendOptions, type SendPerson as Person } from '../lib/sendVersion'
import { fileManagerLabel } from '../lib/platform'
import { signIn } from '../reply'
import { get, set, useStore } from '../store'
import { Dialog } from './VersionParts'

interface Preview {
  id: string
  commit: string
  changes: string[]
  pdf: string
  word: string[]
  documents: string[]
  token: string
  recipients: { initials: string; since: string | null; tag: string | null; email: string | null }[]
}
interface Receipt {
  folder: string
  record_commit: string | null
  render_changes: string[]
  entry: {
    id: string
    tag: string | null
    short: string
    dirty: boolean
    sha256: Record<string, string>
    gdocs?: Record<string, { docs: Record<string, { url: string }>; diff?: { url: string }; shared?: { email: string } }>
  }
}

const jobLabels = { preview: 'Preparing preview…', save: 'Saving version…', send: 'Preparing files…' }
type Job = keyof typeof jobLabels
const api = window.api
const problem = (e: unknown) => unwrapped(e instanceof Error ? e.message : String(e)).replace(/^error: /, '')
const close = () => set({ sendView: null, sendTo: null })
const peopleInPaper = async () => (await api.backendCall<{ people: Person[] }>('sends.status')).people

function Status({ sending, openSend }: { sending: boolean; openSend: (initials: string) => void }) {
  const [people, setPeople] = useState<Person[]>()
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    setError('')
    void peopleInPaper()
      .then((rows) => { if (active) setPeople(rows) })
      .catch((e) => { if (active) setError(problem(e)) })
    return () => { active = false }
  }, [sending])
  return (
    <Dialog
      wide
      label="Who Has What"
      title="Who Has What"
      close={close}
      foot={
        <button className="button" onClick={close}>
          Done
        </button>
      }
    >
      {error && (
        <div className="np-error" role="alert">
          {error}
        </div>
      )}
      {!people && !error && <p role="status">Reading send history…</p>}
      {people?.length === 0 && <p>No coauthors yet. Add one in Send a Version.</p>}
      {people?.map((p) => (
        <section key={p.initials} className="send-card">
          <strong>
            {p.name} · {p.initials}
          </strong>
          <span>{lastVersion(p)}</span>
          {p.last && (
            <span>
              {p.rounds.length ? p.rounds.map((r) => `${r.round} · ${r.comments} comments back`).join(', ') : 'Awaiting comments on this version'}
            </span>
          )}
          {p.earlier.length > 0 && (
            <details>
              <summary>Comments on earlier versions</summary>
              {p.earlier.map((v) => (
                <p key={v.id}>
                  {v.id} · {v.rounds.map((r) => r.round).join(', ')}
                </p>
              ))}
            </details>
          )}
          {p.unmatched.map((r) => (
            <span key={r.round}>
              {r.round} · {r.comments} comments, version unknown
            </span>
          ))}
          <div className="send-actions">
            <button className="button" disabled={sending} onClick={() => openSend(p.initials)}>
              Send them the latest…
            </button>
            <button className="button" onClick={() => set({ sendView: null, importReviewer: p, importReviewOpen: true })}>
              Import their comments…
            </button>
          </div>
        </section>
      ))}
    </Dialog>
  )
}

function NewCoauthor({ added }: { added: (person: Person) => void }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const repo = useStore((s) => s.info?.repo)
  return (
    <details>
      <summary>Add coauthor</summary>
      <form
        className="send-add"
        onSubmit={async (e) => {
          e.preventDefault()
          const data = new FormData(e.currentTarget)
          setBusy(true)
          setError('')
          try {
            if (!(await saveAll())) throw new Error('Save your settings before adding a coauthor.')
            if (get().info?.repo !== repo) return
            const p = await api.backendCall<Pick<Person, 'name' | 'initials' | 'email'>>('sends.add_coauthor', Object.fromEntries(data))
            added({ ...p, last: null, rounds: [], earlier: [], unmatched: [] })
          } catch (ex) {
            setError(problem(ex))
          } finally {
            setBusy(false)
          }
        }}
      >
        <label>
          Name
          <input className="np-input" name="name" required />
        </label>
        <label>
          Initials
          <input className="np-input" name="initials" required pattern="[A-Za-z]{1,4}" maxLength={4} />
        </label>
        <label>
          Email
          <input className="np-input" name="email" type="email" required />
        </label>
        <button className="button" disabled={busy}>
          Add to paper
        </button>
        {error && (
          <span className="np-error" role="alert">
            {error}
          </span>
        )}
      </form>
    </details>
  )
}

function SendReceipt({ receipt, onError }: { receipt: Receipt; onError: (message: string) => void }) {
  const platform = useStore((s) => s.platform)
  return (
    <>
      <strong>
        {receipt.entry.tag || receipt.entry.id} · {receipt.entry.short}
        {receipt.entry.dirty ? '+dirty' : ''}
      </strong>
      {!receipt.entry.dirty && !receipt.entry.tag && <span>Git could not tag this version. The send record keeps its commit.</span>}
      <span>
        {receipt.record_commit
          ? 'Send record committed at ' + receipt.record_commit.slice(0, 10)
          : 'Send record saved. Commit the reviews folder to keep it in history.'}
      </span>
      {receipt.render_changes.length > 0 && <span>Rendering changed {receipt.render_changes.join(', ')}. Save these files in a version.</span>}
      <strong>Files to send</strong>
      {Object.keys(receipt.entry.sha256)
        .filter((f) => /\.(pdf|docx)$/i.test(f))
        .map((f) => {
          const path = receipt.folder + (platform === 'win32' ? '\\' : '/') + f
          return (
            <div className="send-row" key={f}>
              <span>{f}</span>
              <button className="chip-button" onClick={() => void api.showInFinder(path).catch((e) => onError(problem(e)))}>
                {platform === 'darwin' ? 'Reveal in ' : 'Show in '}
                {fileManagerLabel(platform)}
              </button>
              <button className="chip-button" onClick={() => void api.openFile(path).catch((e) => onError(problem(e)))}>
                Open
              </button>
            </div>
          )
        })}
      {Object.entries(receipt.entry.gdocs ?? {}).map(([ini, r]) => (
        <section className="send-card" key={ini}>
          <strong>{ini} · Google Docs</strong>
          <span>{r.shared ? `Shared with ${r.shared.email}` : 'Private copies'}</span>
          {Object.entries({ ...r.docs, ...(r.diff ? { Diff: r.diff } : {}) }).map(([title, f]) => (
            <a key={title} href={f.url} target="_blank" rel="noreferrer">
              {title}
            </a>
          ))}
        </section>
      ))}
    </>
  )
}

function PreviewDetails({
  preview,
  note,
  google,
  busy,
  dirty,
  onSave,
  onDirty,
}: {
  preview: Preview
  note: string
  google: boolean
  busy: boolean
  dirty: boolean
  onSave: () => void
  onDirty: (value: boolean) => void
}) {
  return (
    <>
      <strong>
        {preview.id} · {preview.commit.slice(0, 10)}
      </strong>
      {note && <span>{note}</span>}
      <span>Local files are saved for you to deliver.</span>
      {preview.recipients.map((r) => (
        <section className="send-card" key={r.initials}>
          <strong>{r.initials} gets</strong>
          <span>
            {preview.pdf} ({preview.documents.join(' + ')})
          </span>
          {preview.word.map((f) => (
            <span key={f}>{f}</span>
          ))}
          {google && <span>Google Docs · {r.email ? 'Email links to ' + r.email : 'Private copies'}</span>}
          <span>{r.since ? 'Diff since ' + (r.tag || r.since) : 'No diff'}</span>
        </section>
      ))}
      {!!preview.changes.length && (
        <section className="send-card">
          <strong>Uncommitted edits</strong>
          <span>{preview.changes.join(', ')}</span>
          <button className="button" disabled={busy} onClick={onSave}>
            Save a version first
          </button>
          <label>
            <input type="checkbox" checked={dirty} disabled={busy} onChange={(e) => onDirty(e.target.checked)} /> Send with +dirty stamp
          </label>
          <span>The copy includes these edits. Its commit points to the last saved version and no tag is created.</span>
        </section>
      )}
    </>
  )
}

function Send({
  visible,
  initial,
  background,
}: {
  visible: boolean
  initial: string | null
  background: (phase: 'working' | 'finished' | null) => void
}) {
  const repo = useStore((s) => s.info?.repo)
  const [people, setPeople] = useState<Person[]>()
  const googleStatus = useStore((s) => s.google)
  const signingIn = useStore((s) => s.googleBusy)
  const signedIn = !!googleStatus?.signed_in
  const [recipients, select] = useState<string[]>(initial ? [initial] : [])
  const [withoutDiff, omit] = useState<string[]>([])
  const [word, setWord] = useState(false)
  const [google, setGoogle] = useState(false)
  const [share, setShare] = useState(false)
  const [note, setNote] = useState('')
  const [preview, setPreview] = useState<Preview>()
  const [dirty, allowDirty] = useState(false)
  const [receipt, setReceipt] = useState<Receipt>()
  const [job, setJob] = useState<Job | null>(null)
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    void peopleInPaper()
      .then(setPeople)
      .catch((e) => setError(problem(e)))
    void api
      .backendCall<GoogleStatus>('google.status')
      .then((g) => {
        if (get().info?.repo === repo) set({ google: g })
      })
      .catch((e) => setError(problem(e)))
    return api.onBackendProgress((m) => setProgress(m ?? ''))
  }, [repo])
  const params = sendOptions(recipients, withoutDiff, note, word, google, share)
  async function run(action: Job) {
    if (action === 'send') background('working')
    setJob(action)
    setError('')
    setProgress('')
    try {
      if (!(await saveAll())) throw new Error('Save the open files and try again.')
      if (get().info?.repo !== repo) return
      if (action === 'send' && preview) {
        const result = await api.backendCall<Receipt>('sends.run', { ...params, token: preview.token, allow_dirty: dirty })
        setReceipt(result)
        background('finished')
        if (get().info?.repo === repo) refreshHistorySoon()
        if (get().info?.repo === repo && get().sendView !== 'send') notify('Version recorded. Open Send a Version to see the files.', 'info')
      } else {
        if (action === 'save' && preview) {
          await api.backendCall('versions.save', {
            message: note.trim() || 'Save version for ' + recipients.join(', '),
            paths: preview.changes.map((path) => path.replace(/ \(not committed\)$/, '')),
          })
        }
        if (get().info?.repo !== repo) return
        setPreview(await api.backendCall<Preview>('sends.preview', params))
        allowDirty(false)
      }
    } catch (e) {
      setError(problem(e))
      if (action === 'send') {
        background('finished')
        setPreview(undefined)
        if (get().info?.repo === repo && get().sendView !== 'send') notify('Send failed. Open Send a Version for details.', 'error')
      }
    } finally {
      setJob(null)
    }
  }
  function dismiss() {
    if (job && job !== 'send') return
    if (!job) background(null)
    close()
  }
  if (!visible) return null
  const toggle = (list: string[], value: string) => (list.includes(value) ? list.filter((i) => i !== value) : [...list, value])
  return (
    <Dialog
      wide
      label="Send a Version"
      title={receipt ? 'Version recorded' : preview ? 'Preview version' : 'Send a Version'}
      close={dismiss}
      foot={
        <>
          <button className="button" disabled={!!job && job !== 'send'} onClick={dismiss}>
            {receipt ? 'Done' : job === 'send' ? 'Continue editing' : 'Cancel'}
          </button>
          <span className="spacer" />
          {preview && !receipt && (
            <button
              className="button"
              disabled={!!job}
              onClick={() => {
                setPreview(undefined)
                setError('')
              }}
            >
              Back
            </button>
          )}
          {!receipt && (
            <button
              className="button primary"
              disabled={!!job || !recipients.length || (!!preview?.changes.length && !dirty)}
              onClick={() => void run(preview ? 'send' : 'preview')}
            >
              {preview ? 'Send' : 'Preview'}
            </button>
          )}
        </>
      }
    >
      <div className="send-form">
        {error && (
          <p className="np-error" role="alert">
            {error}
          </p>
        )}
        {job && <p role="status">{progress || jobLabels[job]}</p>}
        {receipt ? (
          <SendReceipt receipt={receipt} onError={setError} />
        ) : preview ? (
          <PreviewDetails
            preview={preview}
            note={note}
            google={google}
            busy={!!job}
            dirty={dirty}
            onDirty={allowDirty}
            onSave={() => void run('save')}
          />
        ) : (
          <fieldset disabled={!!job} className="send-fields">
            <strong>Coauthors</strong>
            {!people && !error && <span role="status">Reading coauthors…</span>}
            {people?.map((p) => (
              <div key={p.initials} className="send-row">
                <label>
                  <input type="checkbox" checked={recipients.includes(p.initials)} onChange={() => select(toggle(recipients, p.initials))} /> {p.name}{' '}
                  ({p.initials})
                </label>
                <label>
                  <input
                    type="checkbox"
                    aria-label={'Diff for ' + p.initials}
                    disabled={!recipients.includes(p.initials)}
                    checked={!withoutDiff.includes(p.initials)}
                    onChange={() => omit(toggle(withoutDiff, p.initials))}
                  />{' '}
                  Diff
                </label>
              </div>
            ))}
            <NewCoauthor
              key={people?.length}
              added={(p) => {
                setPeople([...(people ?? []).filter((i) => i.initials !== p.initials), p])
                select([...new Set([...recipients, p.initials])])
              }}
            />
            <label className="np-field">
              Version note
              <input className="np-input" value={note} onChange={(e) => setNote(e.target.value)} />
            </label>
            <strong>Formats</strong>
            <div className="send-actions">
              <label>
                <input type="checkbox" disabled checked /> PDF
              </label>
              <label>
                <input type="checkbox" checked={word} onChange={(e) => setWord(e.target.checked)} /> Word
              </label>
              <label>
                <input
                  type="checkbox"
                  disabled={!signedIn}
                  checked={google}
                  onChange={(e) => {
                    setGoogle(e.target.checked)
                    setShare(false)
                  }}
                />{' '}
                Google Doc
              </label>
            </div>
            <label>
              <input type="checkbox" disabled={!signedIn || !google} checked={share} onChange={(e) => setShare(e.target.checked)} /> Share by email as
              commenter
            </label>
            {!signedIn && (
              <button className="button" disabled={!googleStatus || signingIn} onClick={() => void signIn().catch((e) => setError(problem(e)))}>
                {signingIn ? 'Signing in…' : 'Sign in for Google Docs…'}
              </button>
            )}
          </fieldset>
        )}
      </div>
    </Dialog>
  )
}

export function SendWindows() {
  const view = useStore((s) => s.sendView)
  const to = useStore((s) => s.sendTo)
  const repo = useStore((s) => s.info?.repo)
  const [kept, keep] = useState<{ repo: string; phase: 'working' | 'finished' }>()
  const [session, newSession] = useState(0)
  return (
    <>
      {(view === 'send' || (!!repo && kept?.repo === repo)) && (
        <Send
          key={repo + ':' + session}
          visible={view === 'send'}
          initial={to}
          background={(phase) => keep(phase && repo ? { repo, phase } : undefined)}
        />
      )}
      {view === 'status' && (
        <Status
          sending={kept?.repo === repo && kept?.phase === 'working'}
          openSend={(initials) => {
            keep(undefined)
            newSession((n) => n + 1)
            set({ sendView: 'send', sendTo: initials })
          }}
        />
      )}
    </>
  )
}

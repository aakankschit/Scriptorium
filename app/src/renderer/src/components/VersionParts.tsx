/** Versions in the window: Save a Version, Push, the History list in the sidebar, Compare With,
 * putting the whole paper back, and a passage's layers. */

import { commentLabel } from '../lib/issues'
import { useEffect, useState } from 'react'
import type { EditPreview, HistoryFile, Layer, TimelineEntry } from '@shared/types'
import { compareWith, refreshHistory, showChanges } from '../history'
import { shortcut, terminalName } from '../lib/platform'
import { revealComment } from '../reviews'
import { set, useStore } from '../store'
import {
  cancelPicker,
  cancelPush,
  cancelRestore,
  cancelSave,
  checkRemote,
  closeLayers,
  compareEntry,
  confirmPush,
  confirmRestorePaper,
  confirmSave,
  copyLayer,
  copyText,
  diffSince,
  editSave,
  entryLabel,
  nameVersion,
  openPicker,
  openPush,
  openSave,
  pickTarget,
  planRestorePaper,
  putBackLayer,
  loadTimeline,
  setTimelineScope,
} from '../versions'
import { since, slug, when } from '../lib/versionText'
import { explainFailure } from '../lib/sync'
import { openGetLatest } from '../sync'
import { IdentityOffer } from './SyncParts'
import { EditDiff } from './EditDiff'
import { useDialogFocus } from './dialogFocus'
import { BranchIcon, ChevronIcon, CloseIcon, RefreshIcon } from './icons'

/** One empty list, so that a selector gives the same answer when nothing has changed. */
const NO_FILES: HistoryFile[] = []

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`
}

function useEscape(open: boolean, close: () => void): void {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault()
        close()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, close])
}

export function Dialog({ label, title, close, wide, children, foot }: { label: string; title: string; close: () => void; wide?: boolean; children: React.ReactNode; foot: React.ReactNode }) {
  const box = useDialogFocus(true)
  useEscape(true, close)
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className={'dialog version-dialog' + (wide ? ' wide' : '')} role="dialog" aria-label={label} tabIndex={-1} ref={box}>
        <header className="dialog-head">
          <span>{title}</span>
          <span className="spacer" />
          <button className="icon-button" aria-label="Close" onClick={close}>
            <CloseIcon />
          </button>
        </header>
        <div className="dialog-body hist-body">{children}</div>
        <footer className="dialog-foot">{foot}</footer>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Save a version
// ---------------------------------------------------------------------------

export function SaveDialog() {
  const state = useStore((s) => s.saving)
  const changed = useStore((s) => s.history?.changed ?? NO_FILES)
  const branch = useStore((s) => s.history?.branch)
  if (!state) return null
  const picked = changed.filter((f) => state.picked[f.path]).length
  const ready = !!state.message.trim() && picked > 0 && !state.busy
  return (
    <Dialog
      label="Save a version"
      title="Save a Version"
      close={cancelSave}
      wide
      foot={
        <>
          <span className="np-hint">A commit on {branch ?? 'your branch'}, made on this computer. Nothing is pushed.</span>
          <span className="spacer" />
          <button className="button" onClick={cancelSave}>
            Cancel
          </button>
          <button className="button primary" disabled={!ready} onClick={() => void confirmSave()}>
            {state.busy ? 'Saving…' : 'Save Version'}
          </button>
        </>
      }
    >
      <section>
        <label className="field-label" htmlFor="version-summary">
          What this version is
        </label>
        <textarea
          id="version-summary"
          className="np-input version-summary"
          rows={3}
          value={state.message}
          spellCheck
          onChange={(e) => editSave({ message: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && ready) {
              e.preventDefault()
              void confirmSave()
            }
          }}
        />
        <p className="np-hint">The first line is the version’s title in History. A draft is filled in from the comments and files it holds; change it as you like.</p>
      </section>
      <section>
        <div className="field-label">
          Files in it ({picked} of {changed.length})
        </div>
        {changed.map((f) => (
          <label key={f.path} className="hist-file version-file">
            <input type="checkbox" checked={!!state.picked[f.path]} onChange={(e) => editSave({ picked: { ...state.picked, [f.path]: e.target.checked } })} />
            <span>{f.path}</span>
            <span className="diff-count">
              {f.state === 'added' ? 'new · ' : f.state === 'deleted' ? 'deleted · ' : ''}
              {f.binary ? 'not text' : `+${f.added ?? 0} −${f.deleted ?? 0}`}
            </span>
          </label>
        ))}
        <p className="np-hint">A file left unticked stays changed, for a later version.</p>
      </section>
      <section>
        <label className="field-label" htmlFor="version-name">
          Name (optional)
        </label>
        <input
          id="version-name"
          className="np-input"
          placeholder="submitted, revision 1, accepted…"
          value={state.name}
          spellCheck={false}
          onChange={(e) => editSave({ name: e.target.value })}
        />
        <p className="np-hint">A milestone to find again: kept as the tag version/{slug(state.name) || 'name'}, the way sends are kept as sent/….</p>
      </section>
      {state.error && (
        <p className="version-error" role="alert">
          {explainFailure(state.error, state.errorKind).kind === 'identity' ? explainFailure(state.error, state.errorKind).sentence : state.error}
        </p>
      )}
      {state.error && explainFailure(state.error, state.errorKind).kind === 'identity' && <IdentityOffer after={() => editSave({})} />}
    </Dialog>
  )
}

// ---------------------------------------------------------------------------
// Push
// ---------------------------------------------------------------------------

export function PushDialog() {
  const state = useStore((s) => s.pushing)
  const remote = useStore((s) => s.remote)
  const terminal = useStore((s) => terminalName(s.platform))
  // Get the Latest, opened from here, is shown instead; Push Versions is back as soon as it is closed
  const getting = useStore((s) => s.getLatest !== null || s.conflictView !== null)
  if (!state || getting) return null
  const close = cancelPush
  const ahead = remote ? (remote.ahead ?? remote.unpushed.length) : 0
  const noRemote = remote && !remote.remote
  const behind = remote?.behind ?? 0
  return (
    <Dialog
      label="Push versions"
      title="Push Versions"
      close={close}
      wide
      foot={
        <>
          {!noRemote && (
            <button className="button" disabled={state.checking || state.busy} title="Ask the remote what it has. Nothing in the paper changes." onClick={() => void checkRemote()}>
              {state.checking ? 'Checking…' : 'Check the Remote'}
            </button>
          )}
          <span className="spacer" />
          <button className="button" onClick={close}>
            Cancel
          </button>
          {!noRemote && (
            <button className="button primary" disabled={state.busy || state.checking || !remote || ahead === 0 || behind > 0} onClick={() => void confirmPush()}>
              {state.busy ? 'Pushing…' : ahead ? `Push ${count(ahead, 'Version')}` : 'Push'}
            </button>
          )}
        </>
      }
    >
      {!remote && <p className="np-hint">Looking at the remote…</p>}
      {noRemote && (
        <section>
          <p>This paper has no remote, so its versions are only on this computer.</p>
          <p className="np-hint">
            To keep a copy on GitHub: make a private repository there, then in {terminal}, in the paper’s folder, run <code>git remote add origin</code> followed by the repository’s address.
            Push from here after that.
          </p>
        </section>
      )}
      {remote && remote.remote && (
        <>
          <p>
            To <b>{remote.url ?? remote.remote}</b>
            {remote.branch ? (
              <>
                , branch <b>{remote.branch}</b>
              </>
            ) : null}
            {remote.upstream ? ` (${remote.upstream})` : ' (the first push of this branch)'}.
          </p>
          {ahead === 0 && <p>Every version is pushed.</p>}
          {remote.unpushed.length > 0 && (
            <section>
              <div className="field-label">Not pushed yet</div>
              {remote.unpushed.map((v) => (
                <div key={v.sha} className="hist-file">
                  <span>{v.subject}</span>
                  <span className="diff-count">
                    {v.short} · {when(v.time)}
                  </span>
                </div>
              ))}
            </section>
          )}
          {behind > 0 && (
            <div className="version-error" role="alert">
              <p>
                Your coauthors have {count(behind, 'version')} that this computer does not have. Get {behind === 1 ? 'it' : 'them'} first: they come in beside yours, and then you can push.
              </p>
              <button className="button primary" onClick={() => void openGetLatest('push')}>
                Get the Latest…
              </button>
            </div>
          )}
          {remote.fetched && behind === 0 && <p className="np-hint">Checked: the remote has nothing this computer lacks.</p>}
          <p className="np-hint">Named versions and sends go with the versions they mark. The app’s own checkpoints stay on this computer.</p>
        </>
      )}
      {state.error && (
        <p className="version-error" role="alert">
          {state.error}
        </p>
      )}
    </Dialog>
  )
}

// ---------------------------------------------------------------------------
// The status bar
// ---------------------------------------------------------------------------

/** Beside the count of changed files: how long since the last version, and what is not pushed. */
export function VersionStatusItems() {
  const remote = useStore((s) => s.remote)
  const ok = useStore((s) => s.history?.ok)
  const changed = useStore((s) => s.history?.changed.length ?? 0)
  const saveShortcut = useStore((s) => shortcut('saveVersion', s.platform))
  if (!ok || !remote) return null
  const last = remote.last_version
  const ahead = remote.ahead ?? (remote.remote ? remote.unpushed.length : 0)
  return (
    <>
      <button
        className="status-item status-button"
        title={`${last ? `The last version: “${last.subject}” (${last.short}), ${when(last.time)}.` : 'No version saved yet.'} Save a version (${saveShortcut}).`}
        onClick={() => void openSave()}
        disabled={!changed}
      >
        {last ? `Last version ${since(last.time)}` : 'No version yet'}
      </button>
      {ahead > 0 && (
        <button className="status-item status-button" data-status="busy" title="Versions saved on this computer that the remote does not have" onClick={() => void openPush()}>
          {count(ahead, 'version')} not pushed
        </button>
      )}
    </>
  )
}

// ---------------------------------------------------------------------------
// Compare With
// ---------------------------------------------------------------------------

const GROUPS: { kind: string; title: string }[] = [
  { kind: 'version', title: 'The last version' },
  { kind: 'turn', title: 'The assistant' },
  { kind: 'send', title: 'What each coauthor read' },
  { kind: 'named', title: 'Named versions' },
  { kind: 'other', title: 'Earlier versions' },
]

export function ComparePicker() {
  const state = useStore((s) => s.picking)
  if (!state) return null
  return (
    <Dialog
      label="Compare with"
      title="Compare With"
      close={cancelPicker}
      foot={
        <>
          <span className="spacer" />
          <button className="button" onClick={cancelPicker}>
            Cancel
          </button>
        </>
      }
    >
      <p className="np-hint">The open files are shown against the version you choose: what was there struck above what replaced it, each change with Put back.</p>
      {state.loading && <p className="np-hint">Looking…</p>}
      {!state.loading && !state.targets.length && <p>There is no other version to compare with yet.</p>}
      {GROUPS.map((g) => {
        const rows = state.targets.filter((t) => t.kind === g.kind)
        if (!rows.length) return null
        return (
          <section key={g.kind}>
            <div className="field-label">{g.title}</div>
            {rows.map((t) => (
              <button key={t.kind + t.rev} className="pick-row version-target" onClick={() => void pickTarget(t)}>
                {t.label}
              </button>
            ))}
          </section>
        )
      })}
    </Dialog>
  )
}

// ---------------------------------------------------------------------------
// Restore the paper
// ---------------------------------------------------------------------------

export function RestorePaperDialog() {
  const state = useStore((s) => s.restoring)
  if (!state) return null
  const { plan, busy, label } = state
  const n = plan.restored.length + plan.deleted.length
  return (
    <Dialog
      label="Restore the paper"
      title="Restore the Paper"
      close={cancelRestore}
      wide
      foot={
        <>
          <span className="np-hint">The paper as it is now is kept in a checkpoint first, so this can be taken back.</span>
          <span className="spacer" />
          <button className="button" onClick={cancelRestore}>
            Cancel
          </button>
          <button className="button primary" disabled={busy || n === 0} onClick={() => void confirmRestorePaper()}>
            {n ? `Restore ${count(n, 'File')}` : 'Restore'}
          </button>
        </>
      }
    >
      <p>
        Put the paper back as it was at <b>{label}</b>.
      </p>
      {plan.restored.length > 0 && (
        <section>
          <div className="field-label">Put back as they were</div>
          {plan.restored.map((p) => (
            <div key={p} className="hist-file">
              {p}
            </div>
          ))}
        </section>
      )}
      {plan.deleted.length > 0 && (
        <section>
          <div className="field-label">Removed: they were not there then</div>
          {plan.deleted.map((p) => (
            <div key={p} className="hist-file">
              {p}
            </div>
          ))}
        </section>
      )}
      {n === 0 && <p>The paper is already as it was then.</p>}
      {plan.protected.length > 0 && <p className="np-hint">The review ledger is not rolled back: responses and statuses stay as they are now.</p>}
    </Dialog>
  )
}

// ---------------------------------------------------------------------------
// The History section of the sidebar
// ---------------------------------------------------------------------------

function kindLabel(e: TimelineEntry): string {
  if (e.kind === 'version') return 'Version'
  if (e.kind === 'turn') return e.assistant ? e.assistant : 'Assistant'
  if (e.kind === 'send') return 'Sent'
  return 'Checkpoint'
}

/** This comparison has two fixed endpoints. Later edits to the draft do not appear here. */
function EntryDiff({ e, path, close }: { e: TimelineEntry; path: string; close: () => void }) {
  const [edit, setEdit] = useState<EditPreview | null>(null)
  const [error, setError] = useState('')
  const from = e.kind === 'turn' ? e.before : e.parent
  useEffect(() => {
    let cancelled = false
    const read = async (rev: string): Promise<string | null> => {
      const answer = await window.api.backendTry<{ text: string | null }>('history.text', { rev, path })
      if (!answer.ok) throw new Error(answer.message)
      const text = answer.result.text
      if (text && (text.length > 400_000 || text.includes('\0'))) throw new Error('This file is too large or contains binary data.')
      return text
    }
    Promise.all([from ? read(from) : null, read(e.rev)]).then(([before, after]) => {
      if (!cancelled) setEdit({ before: before ?? '', after: after ?? '', path, created: before === null })
    }).catch((err) => { if (!cancelled) setError(err.message) })
    return () => { cancelled = true }
  }, [from, e.rev, path])
  return (
    <Dialog label="Changes in this entry" title={e.kind === 'turn' ? 'Changes in this turn' : 'Changes in this version'} close={close} wide
      foot={<><span className="spacer" /><button className="button primary" onClick={close}>Done</button></>}>
      <strong>{e.title}</strong>
      <p className="np-hint">{e.kind === 'turn' ? 'Before and after this turn' : from ? `${from.slice(0, 7)} → ${e.short}` : 'First version'} · {when(e.time)}</p>
      {error ? <p className="version-error" role="alert">{error}</p> : edit ? <EditDiff edit={edit} /> : <p role="status">Loading changes…</p>}
    </Dialog>
  )
}

function EntryRow({ e, open, toggle }: { e: TimelineEntry; open: boolean; toggle: () => void }) {
  const active = useStore((s) => s.active)
  const diffing = useStore((s) => s.pdfDiff?.status === 'building' ? s.pdfDiff.rev : null)
  const [naming, setNaming] = useState<string | null>(null)
  const head = useStore((s) => e.kind === 'version' && s.history?.head?.sha === e.rev)
  const [view, setView] = useState<string | null>(null)
  const canDiff = e.kind === 'version' ? e.parent !== undefined : !!e.before
  const label = entryLabel(e)
  const tags = (e.tags ?? []).map((t) => t.replace(/^version\//, '').replace(/^sent\//, 'sent '))
  const fileThen = active && (e.kind !== 'turn' || e.files.includes(active)) ? active : null
  return (
    <div className="hist-entry" data-kind={e.kind} data-open={open || undefined}>
      <button className="hist-entry-row" onClick={toggle} aria-expanded={open} title={e.title}>
        <span className="hist-title">
          {e.kind === 'send' ? e.title : e.title || '(no title)'}
          {e.comment ? <span className="hist-for"> · for {e.comment}</span> : null}
        </span>
        <span className="hist-caption">
          {head ? <b className="hist-head" title="Current version">HEAD</b> : <span className="hist-kind">{kindLabel(e)}</span>}
          {e.short && <code>{e.short}</code>}
          <span title={when(e.time)}>{since(e.time)}</span>
        </span>
        <span className="hist-chevron"><ChevronIcon open={open} /></span>
      </button>
      {(tags.length > 0 || e.pushed === false) && (
        <div className="hist-tags">
          {tags.map((t) => (
            <span key={t} className="hist-tag">
              {t}
            </span>
          ))}
          {e.pushed === false && <span className="hist-tag quiet">not pushed</span>}
        </div>
      )}
      {open && (
        <div className="hist-entry-body">
          <div className="hist-meta">
            {when(e.time)}
            {e.author ? ` · ${e.author}` : ''}
            {e.pushed === true ? ' · pushed' : ''}
          </div>
          {e.files.length > 0 && (
            <div className="hist-files">
              {e.files.map((path) => canDiff && /\.(qmd|md|tex|txt|bib|ya?ml|toml|py|r|json|csv|css|lua|sty|cls|html)$/i.test(path)
                ? <button key={path} className="link" title="View changes in this entry" onClick={() => setView(path)}>{path}</button>
                : <div key={path}>{path}</div>)}
            </div>
          )}
          {view && <EntryDiff e={e} path={view} close={() => setView(null)} />}
          <div className="hist-actions">
            {e.kind !== 'restore' && (
              <button className="chip-button compare-draft" title={`Show the open files against ${e.kind === 'turn' ? 'how they were before this turn' : label}`} onClick={() => void compareEntry(e)}>
                {e.kind === 'turn' ? 'Compare draft to before turn' : 'Compare with draft'}
              </button>
            )}
            {e.kind === 'restore' && (
              <button className="chip-button" title={`Show the open files against ${label}`} onClick={() => void compareWith(e.rev, label)}>
                Compare
              </button>
            )}
            {e.kind !== 'restore' && (
              <button
                className="chip-button"
                disabled={!!diffing}
                title="Save open edits and preview the changes since this point in a marked-up PDF"
                onClick={() => void diffSince(e.kind === 'turn' && e.before ? e.before : e.rev, e.kind === 'turn' ? `before the assistant’s turn of ${when(e.time)}` : label)}
              >
                {diffing === (e.kind === 'turn' && e.before ? e.before : e.rev) ? 'Building the PDF…' : 'Changes as PDF'}
              </button>
            )}
            {fileThen && (
              <button className="chip-button" title={`Put ${fileThen} on the clipboard as it was at ${label}`} onClick={() => void copyText(e.rev, fileThen, label)}>
                Copy text
              </button>
            )}
            <button
              className="chip-button"
              title={`Put every file of the paper back as it was at ${label}. You are asked first, with the list.`}
              onClick={() => void planRestorePaper(e.kind === 'turn' && e.before ? e.before : e.rev, e.kind === 'turn' ? `before the assistant’s turn of ${when(e.time)}` : label)}
            >
              {e.kind === 'turn' ? 'Restore the paper to before it…' : 'Restore the paper…'}
            </button>
            {e.kind === 'version' &&
              (naming === null ? (
                <button className="chip-button" title="Name this version: submitted, revision 1…" onClick={() => setNaming('')}>
                  Name…
                </button>
              ) : (
                <form
                  className="hist-name"
                  onSubmit={(ev) => {
                    ev.preventDefault()
                    if (naming.trim()) void nameVersion(e.rev, naming.trim()).then((ok) => ok && setNaming(null))
                  }}
                >
                  <input className="np-input" autoFocus placeholder="submitted" value={naming} onChange={(ev) => setNaming(ev.target.value)} onKeyDown={(ev) => ev.key === 'Escape' && (ev.stopPropagation(), setNaming(null))} />
                  <button className="chip-button" type="submit" disabled={!naming.trim()}>
                    Name
                  </button>
                </form>
              ))}
          </div>
        </div>
      )}
    </div>
  )
}

export function HistorySection() {
  const history = useStore((s) => s.history)
  const remote = useStore((s) => s.remote)
  const timeline = useStore((s) => s.timeline)
  const loading = useStore((s) => s.timelineLoading)
  const error = useStore((s) => s.timelineError)
  const limit = useStore((s) => s.timelineLimit)
  const scope = useStore((s) => s.timelineScope)
  const active = useStore((s) => s.active)
  const platform = useStore((s) => s.platform)
  const [picked, setPicked] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState('')
  useEffect(() => {
    if (scope === 'file') setTimelineScope(active ? 'file' : 'paper')
  }, [active]) // eslint-disable-line react-hooks/exhaustive-deps
  const shown = timeline.slice(0, limit).filter((e) => (!kind || kind === e.kind) &&
    [e.title, e.rev, e.author, e.assistant, e.comment, ...e.files, ...(e.tags ?? [])].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  const changed = history?.changed.length ?? 0
  const ahead = remote?.ahead ?? remote?.unpushed.length ?? 0
  const sync = !remote?.ok ? null : !remote.remote ? 'Local only' : [
    ahead && `${ahead} ahead`, remote.behind && `${remote.behind} behind`,
  ].filter(Boolean).join(' · ') || (remote.upstream ? 'Up to date' : 'No upstream')
  return (
    <section className="history-section" aria-label="History">
      {!history?.ok ? <div className="side-empty">{history?.why ?? 'History is not available for this paper.'}</div> : (
        <>
          <div className="hist-controls">
            <div className="hist-branch">
              <BranchIcon /><strong title={history.branch ?? ''}>{history.branch ?? (history.head ? 'Detached HEAD' : 'No commits yet')}</strong>
              <button className="icon-button" aria-label="Refresh history" disabled={loading} onClick={() => void refreshHistory()}><RefreshIcon /></button>
            </div>
            <div className="hist-summary">
              <button className="link" onClick={() => showChanges(true)}>{changed ? count(changed, 'file') + ' changed' : 'No changes'}</button>
              {sync && <button className="hist-sync" title="Based on local Git data. Open push status to check the remote." onClick={() => void openPush()}>{sync}</button>}
            </div>
            <div className="hist-scope" role="group" aria-label="Show the history of">
              <button className="chip-button" aria-pressed={scope === 'paper'} onClick={() => setTimelineScope('paper')}>Paper</button>
              <button className="chip-button" aria-pressed={scope === 'file'} disabled={!active} onClick={() => setTimelineScope('file')} title={active ?? ''}>This file</button>
            </div>
            {scope === 'file' && <div className="hist-path" title={active ?? ''}>{active}</div>}
            <input type="search" className="np-input" aria-label="Search history" placeholder="Search history" value={query} onChange={(e) => setQuery(e.target.value)} />
            <select className="np-input" aria-label="History type" value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="">All activity</option>
              <option value="version">Saved versions</option>
              <option value="turn">Agent edits</option>
              <option value="send">Sent to coauthors</option>
              <option value="restore">Recovery checkpoints</option>
            </select>
          </div>
          <div className="side-body hist-list" aria-busy={loading}>
            {error && <div className="side-empty" role="alert">{error} <button className="link" onClick={() => void loadTimeline()}>Retry</button></div>}
            {!shown.length && !loading && !error && <div className="side-empty" role="status">
              {kind || query ? 'No matches in the loaded history.' : scope === 'file' ? 'No changes recorded for this file.' : 'No history yet.'}
            </div>}
            {shown.map((e) => {
              const key = e.kind + e.rev + e.time + (e.id ?? '')
              return <EntryRow key={key} e={e} open={picked === key} toggle={() => setPicked(picked === key ? null : key)} />
            })}
            {loading && <div className="side-empty" role="status">Loading history…</div>}
            {!loading && timeline.length > limit && <button className="link hist-more" onClick={() => void loadTimeline(limit + 80)}>Load older activity</button>}
          </div>
          <div className="hist-footer">
            <button className="chip-button" title={`Save a version (${shortcut('saveVersion', platform)})`} onClick={() => void openSave()}>Save…</button>
            <button className="chip-button" onClick={() => set({ sendView: 'send', sendTo: null })}>Send a Version…</button>
          </div>
        </>
      )}
    </section>
  )
}

/** In the editor's comparison banner: compare with something else. */
export function CompareOtherButton() {
  return (
    <button title="Compare with another version: what a coauthor read, a named version, any version" onClick={() => void openPicker()}>
      Compare with…
    </button>
  )
}

// ---------------------------------------------------------------------------
// A passage, layer by layer
// ---------------------------------------------------------------------------

function layerTitle(l: Layer, i: number, all: Layer[]): string {
  if (!l.comment) return 'Before any change'
  const newest = i === all.length - 1
  return newest && l.state === 'stands' ? `${commentLabel(l.comment)} · now` : commentLabel(l.comment)
}

export function LayersDialog() {
  const state = useStore((s) => s.layers)
  if (!state) return null
  const { layers } = state
  const newest = layers[layers.length - 1]
  const canPutBack = layers.length >= 2 && newest?.comment && newest.state === 'stands'
  return (
    <Dialog
      label="This passage, layer by layer"
      title="This Passage, Layer by Layer"
      close={closeLayers}
      wide
      foot={
        <>
          <span className="np-hint">Oldest first. Each comment’s change is kept with it, whoever made it.</span>
          <span className="spacer" />
          <button className="button primary" onClick={closeLayers}>
            Done
          </button>
        </>
      }
    >
      {state.loading && <p className="np-hint">Looking…</p>}
      {state.error && <p className="version-error">{state.error}</p>}
      {!state.loading && !state.error && layers.length === 0 && <p>No change is recorded for {commentLabel(state.comment)}.</p>}
      {layers.map((l, i) => (
        <div key={i} className="layer" data-now={(i === layers.length - 1 && l.state === 'stands') || undefined}>
          <div className="layer-head">
            {l.comment ? (
              <button className="card-id" onClick={() => (closeLayers(), void revealComment(l.comment!))}>
                {layerTitle(l, i, layers)}
              </button>
            ) : (
              <span className="layer-title">{layerTitle(l, i, layers)}</span>
            )}
            <span className="layer-meta">
              {l.at ? when(l.at) : ''}
              {l.by ? ` · ${l.by === 'hand' ? 'by hand' : l.by}` : ''}
              {l.comment && l.state && l.state !== 'stands' ? ' · no longer in the text as it was' : ''}
            </span>
            <span className="spacer" />
            {canPutBack && i === layers.length - 2 && (
              <button className="chip-button" title={`Replace ${commentLabel(newest!.comment!)}’s words with these, in the editor`} onClick={() => void putBackLayer(newest!)}>
                Put back
              </button>
            )}
            <button className="chip-button" title="Copy this passage" onClick={() => copyLayer(l)}>
              Copy
            </button>
          </div>
          <div className="layer-text">
            <LayerText layer={l} />
          </div>
        </div>
      ))}
    </Dialog>
  )
}

function LayerText({ layer }: { layer: Layer }) {
  // the context is cut at a fixed length: an ellipsis says so, unless it ends where a sentence does
  const lead = /^\s*[A-Z]/.test(layer.text) ? '' : '…'
  const tail = /[.!?]\s*$/.test(layer.text) ? '' : '…'
  const at = layer.text.indexOf(layer.new)
  if (!layer.new || at < 0) return <>{lead + layer.text + tail}</>
  return (
    <>
      {lead}
      {layer.text.slice(0, at)}
      <mark className={layer.comment ? 'layer-words' : 'layer-words old'}>{layer.new}</mark>
      {layer.text.slice(at + layer.new.length)}
      {tail}
    </>
  )
}

import { useEffect, useState } from 'react'
import type { JournalList, PaperInfo } from '@shared/types'
import { notify, openPaper } from '../actions'
import { unwrapped } from '../lib/errors'
import { homePath } from '../lib/newPaper'
import { get, set, useStore } from '../store'
import { useDialogFocus } from './dialogFocus'
import { CloseIcon } from './icons'

function Setup({ info }: { info: PaperInfo }) {
  const box = useDialogFocus(true)
  const platform = useStore((s) => s.platform)
  const [journals, setJournals] = useState<JournalList | null>(null)
  const [journalProblem, setJournalProblem] = useState<string | null>(null)
  const [journal, setJournal] = useState('')
  const [folders, setFolders] = useState('')
  const [force, setForce] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let disposed = false
    void window.api.backendCall<JournalList>('journal.list').then(
      (list) => { if (!disposed) setJournals(list) },
      (e) => { if (!disposed) setJournalProblem(unwrapped(e.message)) },
    )
    return () => { disposed = true }
  }, [])

  function close() {
    if (!busy) set({ initOpen: false })
  }

  async function submit() {
    if (busy || (info.has_config && !force)) return
    setBusy(true)
    setError(null)
    try {
      const data_dirs = folders.split(',').map((folder) => folder.trim()).filter(Boolean)
      await window.api.backendCall('paper.init', { journal, data_dirs, force })
      const current = get()
      if (current.phase !== 'ready' || current.info?.repo !== info.repo) return
      set({ initOpen: false })
      await openPaper(info.repo)
      if (get().phase === 'ready' && get().info?.repo === info.repo) notify('This folder is set up for Scriptorium.', 'info')
    } catch (e) {
      setError(unwrapped(e instanceof Error ? e.message : String(e)))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label="Set up this folder" tabIndex={-1} ref={box}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation()
            close()
          }
        }}
      >
        <header className="dialog-head">
          <span>Set Up This Folder</span>
          <span className="spacer" />
          <button className="icon-button" aria-label="Close" disabled={busy} onClick={close}><CloseIcon /></button>
        </header>
        <form id="init-paper-form" className="dialog-body" onSubmit={(e) => { e.preventDefault(); void submit() }}>
          <p className="np-hint">{homePath(info.repo, platform)}</p>
          <label className="field-label" htmlFor="init-journal">Journal</label>
          <select className="np-input" id="init-journal" value={journal} onChange={(e) => setJournal(e.target.value)} disabled={busy}>
            <option value="">Generic / none</option>
            {journals?.journals.map((row) => (
              <option key={row.key} value={row.origin === 'paper' ? journals.paper.journal ?? row.key : row.key} disabled={!!row.problem}>
                {row.name}
              </option>
            ))}
          </select>
          {journalProblem ? <p className="dialog-error" role="status">{journalProblem}</p> : !journals && <p className="np-hint" role="status">Loading journals…</p>}
          <label className="field-label" htmlFor="init-data-folders">Data folders</label>
          <input className="np-input" id="init-data-folders" value={folders} placeholder="data, outputs" onChange={(e) => setFolders(e.target.value)} disabled={busy} />
          <p className="np-hint">Separate folder paths with commas.</p>
          {info.has_config && (
            <label className="np-check">
              <input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} disabled={busy} />
              <span>Overwrite existing scriptorium.toml</span>
            </label>
          )}
          {error && <p className="dialog-error" role="alert">{error}</p>}
        </form>
        <footer className="dialog-foot">
          <button className="button" onClick={close} disabled={busy}>Cancel</button>
          <button className="button primary" type="submit" form="init-paper-form" disabled={busy || (info.has_config && !force)}>
            {busy ? 'Setting Up…' : 'Set Up'}
          </button>
        </footer>
      </div>
    </div>
  )
}

export function InitPaper() {
  const open = useStore((s) => s.initOpen)
  const info = useStore((s) => s.info)
  return open && info ? <Setup key={info.repo} info={info} /> : null
}

import { useState } from 'react'
import { createPortal } from 'react-dom'
import { saveAll } from '../actions'
import { unwrapped } from '../lib/errors'
import { useDialogFocus } from './dialogFocus'

interface Exported { files: string[]; problems: string[] }

export function ReplyExport({ round }: { round: string }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<Exported | null>(null)
  const [error, setError] = useState('')
  const box = useDialogFocus(open)
  function close() {
    setOpen(false)
    if (!busy) { setResult(null); setError('') }
  }
  async function run() {
    setOpen(true)
    if (busy || result || error) return
    setBusy(true)
    setError('')
    setResult(null)
    try {
      if (!await saveAll()) throw new Error('Save your edits before exporting.')
      setResult(await window.api.backendCall<Exported>('reply.export', { round }))
    } catch (e) {
      setError(unwrapped(e instanceof Error ? e.message : String(e)))
    } finally {
      setBusy(false)
    }
  }
  return <>
    <button className="chip-button" onClick={() => void run()}>Export reply…</button>
    {open && createPortal(<div className="overlay">
      <div className="dialog wide" tabIndex={-1} ref={box} role="dialog" aria-modal="true" aria-label="Export reply"
        onKeyDown={(e) => { if (e.key === 'Escape') close() }}>
        <header className="dialog-head">Export reply · {round}</header>
        <div className="dialog-body export-form">
          {busy && <p role="status">Writing response files…</p>}
          {error && <p className="np-error" role="alert">{error}</p>}
          {result?.problems.map((s) => <p className="np-error" key={s} role="alert">{s}</p>)}
          {result?.files.map((file) => <div className="np-row" key={file}>
            <span className="spacer" title={file}>{file.split(/[\\/]/).pop()}</span>
            <button className="button" onClick={() => void window.api.openFile(file)}>Open</button>
            <button className="button" onClick={() => void window.api.showInFinder(file)}>Reveal</button>
          </div>)}
        </div>
        <footer className="dialog-foot"><button className="button" onClick={close}>{busy ? 'Hide' : 'Done'}</button></footer>
      </div>
    </div>, document.body)}
  </>
}

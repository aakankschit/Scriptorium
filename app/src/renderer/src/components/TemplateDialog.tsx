import { useEffect, useRef, useState } from 'react'
import { notify, openFile, saveAll } from '../actions'
import { unsavedBuffers } from '../history'
import { unwrapped } from '../lib/errors'
import { get, set, useStore } from '../store'
import { useDialogFocus } from './dialogFocus'

interface Changes { files: string[]; conflicts: string[] }
interface Preview extends Changes { token: string }
interface Applied extends Changes { version: string }

export function TemplateDialog() {
  const open = useStore((s) => s.templateOpen)
  const repo = useStore((s) => s.info?.repo)
  const box = useDialogFocus(open)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [applied, setApplied] = useState<Applied | null>(null)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const active = useRef(false)
  function close() {
    set({ templateOpen: false })
    if (!active.current) { setApplied(null); setPreview(null); setError('') }
  }
  async function run(apply: boolean) {
    if (active.current) return
    active.current = true
    setStatus(apply ? 'Saving a version and merging changes…' : 'Checking template changes…')
    setError('')
    try {
      if (apply && Object.values(get().conflicts).some(Boolean)) {
        throw new Error('Resolve the editor’s external file changes, then preview the template update again.')
      }
      if (apply && !(await saveAll())) throw new Error('Save your edits and preview the update again.')
      if (get().info?.repo !== repo) return
      if (apply && preview) {
        const result = await window.api.backendCall<Applied>('template.apply', { token: preview.token })
        setApplied(result)
        if (get().info?.repo === repo) notify(result.conflicts.length ? 'Template updated. Review the conflicting files.' : 'Paper template updated.', 'info')
      } else {
        setPreview(await window.api.backendCall<Preview>('template.preview', { buffers: unsavedBuffers() }))
      }
    } catch (e) {
      setError(unwrapped(e instanceof Error ? e.message : String(e)))
      setPreview(null)
    } finally {
      setStatus('')
      active.current = false
    }
  }
  useEffect(() => {
    if (open && !active.current && !applied) void run(false)
  }, [open])
  if (!open) return null
  const result = applied ?? preview
  return <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) close() }}>
    <div className="dialog wide" role="dialog" aria-modal="true" aria-label="Update Paper Template" tabIndex={-1} ref={box}
      onKeyDown={(e) => { if (e.key === 'Escape') close() }}>
      <header className="dialog-head">Update Paper Template</header>
      <div className="dialog-body export-form">
        {status && <p role="status">{status}</p>}
        {error && <p className="np-error" role="alert">{error}</p>}
        {result && !status && <>
          <strong>{applied ? 'Template updated' : result.files.length ? 'Files that would change' : 'Template is up to date'}</strong>
          {applied ? <span className="np-hint">Version before update · {applied.version}</span>
            : !!result.files.length && <span className="np-hint">Your current edits will be saved as a version before applying.</span>}
          <ul className="export-list">{result.files.map((file) => <li key={file}>{file}</li>)}</ul>
          {!!result.conflicts.length && <>
            <strong>{applied ? 'Resolve conflicts in these files' : 'These files would need conflict resolution'}</strong>
            {result.conflicts.map((file) => applied
              ? <button key={file} className="link" onClick={() => { close(); void openFile(file) }}>{file}</button>
              : <span key={file}>{file}</span>)}
          </>}
        </>}
      </div>
      <footer className="dialog-foot">
        <button className="button" onClick={close}>{status ? 'Hide' : 'Close'}</button>
        {error.includes('_src_path') && <button className="button" onClick={() => { close(); void openFile('.copier-answers.yml') }}>Open template record</button>}
        {error && <button className="button" onClick={() => void run(false)}>Check again</button>}
        {!applied && !!preview?.files.length && <button className="button primary" disabled={!!status} onClick={() => void run(true)}>Apply update</button>}
      </footer>
    </div>
  </div>
}

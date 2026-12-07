import { useEffect, useRef, useState } from 'react'
import { notify, openFile, saveAll } from '../actions'
import { unsavedBuffers } from '../history'
import { unwrapped } from '../lib/errors'
import { get, set, useStore } from '../store'
import { useDialogFocus } from './dialogFocus'

interface Changes { files: string[]; conflicts: string[] }
interface Preview extends Changes { token: string }
interface Choice { versions: string[]; suggested: string | null; original: boolean }
interface Applied extends Changes { version: string }

/** A render writes into the paper too (the figures its code cells draw land in `figures/`), and the update refuses a
 * paper that changed after its preview. So the preview and the apply start when no render is under way, and a person
 * who closes the window meanwhile is not held: this ends with them too. */
function rendersIdle(): Promise<void> {
  const busy = (): boolean => Object.values(get().renders).some((r) => r.status === 'queued' || r.status === 'rendering')
  return new Promise((resolve) => {
    if (!busy()) return resolve()
    const stop = useStore.subscribe(() => {
      if (busy() && get().templateOpen) return
      stop()
      resolve()
    })
  })
}

export function TemplateDialog() {
  const open = useStore((s) => s.templateOpen)
  const repo = useStore((s) => s.info?.repo)
  const box = useDialogFocus(open)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [applied, setApplied] = useState<Applied | null>(null)
  const [choice, setChoice] = useState<Choice | null>(null)
  const [base, setBase] = useState('')
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const active = useRef(false)
  const waiting = useRef(false)
  function close() {
    if (active.current && !waiting.current) return
    setChoice(null)
    setBase('')
    set({ templateOpen: false })
    setApplied(null)
    setPreview(null)
    setError('')
  }
  /** Wait for the render under way, saying so. */
  async function idle(then: string) {
    waiting.current = true
    setStatus('Waiting for the preview to finish rendering…')
    await rendersIdle()
    waiting.current = false
    setStatus(then)
  }
  async function run(apply: boolean, original = false) {
    if (active.current) return
    active.current = true
    const working = apply ? 'Saving a version and merging changes…' : 'Checking template changes…'
    setStatus(working)
    setError('')
    try {
      await idle(working)
      if (!get().templateOpen) return
      if (apply && Object.values(get().conflicts).some(Boolean)) {
        throw new Error('Resolve the editor’s external file changes, then preview the template update again.')
      }
      if (apply && !(await saveAll())) throw new Error('Save your edits and preview the update again.')
      if (apply) {
        // saving may have started a render
        await idle(working)
        if (!get().templateOpen) return
      }
      if (get().info?.repo !== repo) return
      if (apply && preview) {
        const result = await window.api.backendCall<Applied>('template.apply', { token: preview.token })
        setApplied(result)
        if (get().info?.repo === repo) notify(result.conflicts.length ? 'Template updated. Review the conflicting files.' : 'Paper template updated.', 'info')
      } else {
        const result = await window.api.backendCall<Preview | Choice>('template.preview', {
          buffers: unsavedBuffers(), starting_version: original ? null : base || null, original,
        })
        if ('versions' in result) {
          setChoice(result)
          setBase(result.suggested ?? '')
        } else {
          if (original) setChoice(null)
          setPreview(result)
        }
      }
    } catch (e) {
      setError(unwrapped(e instanceof Error ? e.message : String(e)))
      setPreview(null)
    } finally {
      waiting.current = false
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
        {choice && !applied && !status && <div className="np-field">
          <strong>Update from the template this app ships</strong>
          <label>Starting version
            <select className="np-input" value={base} onChange={e => { setBase(e.target.value); setPreview(null) }}>
              <option disabled value="">Choose the version this paper started with</option>
              {choice.versions.map(v => <option key={v} value={v}>{v}</option>)}
            </select>
          </label>
          {choice.suggested && <span className="np-hint">This paper appears to have started with {choice.suggested}.</span>}
        </div>}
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
        <button className="button" disabled={!!status} onClick={close}>Close</button>
        {choice?.original && !result && <button className="button" disabled={!!status} onClick={() => void run(false, true)}>Preview original template</button>}
        {choice && !result && <button className="button primary" disabled={!base || !!status} onClick={() => void run(false)}>Preview update</button>}
        {error && !choice && <button className="button" onClick={() => void run(false)}>Check again</button>}
        {!applied && !!preview?.files.length && <button className="button primary" disabled={!!status} onClick={() => void run(true)}>Apply update</button>}
      </footer>
    </div>
  </div>
}

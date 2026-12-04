import { useEffect, useState } from 'react'
import type { SetupState, ToolKey } from '@shared/types'
import { useDialogFocus } from './dialogFocus'
import { set, useStore } from '../store'

export function Setup() {
  const [state, setState] = useState<SetupState>()
  const open = useStore(s => s.setupOpen)
  const [changed, setChanged] = useState(false)
  const [error, setError] = useState('')
  const paper = useStore(s => s.info)
  const box = useDialogFocus(open)
  useEffect(() => {
    let attention = ''
    const update = (next: SetupState) => {
      setState(next)
      const issues = next.error || next.rows.filter(row => row.source === 'missing').map(row => row.key).join(',')
      if (issues && issues !== attention) set({ setupOpen: true })
      attention = issues
    }
    const off = window.api.onSetup(update)
    void window.api.setup().then(update)
    return off
  }, [])
  async function choose(key: ToolKey, reset = false) {
    try {
      setError('')
      if (await window.api.chooseTool(key, reset)) setChanged(true)
    } catch (e) { setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : String(e)) }
  }
  if (!state) return null
  const preparing = state.progress !== null
  if (!open) return preparing ? <button className="setup-progress" onClick={() => set({ setupOpen: true })}>Preparing LaTeX · PDFs and diffs will wait <progress value={state.progress!} max={100} /></button> : null
  return <div className="overlay setup-overlay">
    <div className="dialog setup" role="dialog" aria-label="Setup" aria-modal="true" tabIndex={-1} ref={box} onKeyDown={e => { if (e.key === 'Escape') set({ setupOpen: false }) }}>
      <header className="dialog-head">Setup</header>
      <div className="dialog-body">
        {state.rows.map(row => <div className="setup-row" key={row.key}>
          <div className="setup-tool">
            <strong>{row.label}</strong>
            <span title={row.path} className={row.source === 'missing' ? 'np-error' : ''}>{row.source === 'bundled' ? 'Bundled' + (row.version ? ' v' + row.version.replace(/^v/, '') : '') : row.source === 'missing' ? 'Missing' : 'Your own at ' + row.path}</span>
            {row.key === 'texBin' && preparing && <label>Preparing LaTeX · {state.progress}% <progress value={state.progress!} max={100} /></label>}
          </div>
          {row.override && <button className="button" onClick={() => void choose(row.key, true)}>Use the bundled one</button>}
          <button className="button" onClick={() => void choose(row.key)}>Use my own…</button>
        </div>)}
        {state.error && <p role="alert">{state.error} <button className="button" onClick={() => void window.api.retryTex()}>Retry</button></p>}
        {error && <p role="alert">{error}</p>}
        {changed && paper && <p>Reopen this paper to use your selection.</p>}
      </div>
      <footer className="dialog-foot"><button className="button primary" onClick={() => set({ setupOpen: false })}>Done</button></footer>
    </div>
  </div>
}

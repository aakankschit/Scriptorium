import { useEffect, useRef } from 'react'
import { closeExport, exportAgain, pickExportFolder, runExport, setExportField, setExportJournal, showExported, type ExportState } from '../formats'
import { openJournals } from '../journals'
import { exportFolderProblem, journalChoices, layoutName, layoutNote, missingWords } from '../lib/formats'
import { homePath } from '../lib/newPaper'
import { fileManagerLabel } from '../lib/platform'
import { get, useStore } from '../store'
import { useDialogFocus } from './dialogFocus'
import { CloseIcon } from './icons'

function Form({ state }: { state: ExportState }) {
  const formats = useStore((s) => s.formats)
  const platform = useStore((s) => s.platform)
  const repo = useStore((s) => s.info?.repo ?? '')
  const choices = journalChoices(formats)
  const choice = choices.find((c) => c.journal === state.journal)
  const layout = choice?.layouts.find((f) => f.id === state.format)
  const problem = state.error ?? (state.folderTyped ? exportFolderProblem(state.folder, repo, platform) : null)
  return (
    <div className="dialog-body export-form">
      <p className="dialog-text">
        The files a journal is sent: the manuscript as one LaTeX file, its figures, the bibliography, the PDF those files give, and the Supporting Information as a
        PDF. The bundle is compiled on its own before it is kept, and is written outside the paper’s folder.
      </p>
      {/* not a <label> around both: a label names the first control inside it, which would be the button */}
      <div className="np-field">
        <span className="np-label">
          <label htmlFor="export-journal">Journal</label>
          <button type="button" className="link" onClick={openJournals}>
            Journals…
          </button>
        </span>
        <select id="export-journal" className="np-input" name="journal" value={state.journal} onChange={(e) => setExportJournal(e.target.value)}>
          {choices.map((c) => (
            <option key={c.journal} value={c.journal}>
              {c.name}
            </option>
          ))}
        </select>
      </div>
      <label className="np-field">
        <span className="np-label">Layout</span>
        <select className="np-input" name="layout" value={state.format} onChange={(e) => setExportField({ format: e.target.value })}>
          {choice?.layouts.map((f) => (
            <option key={f.id} value={f.id}>
              {layoutName(f)}
              {f.sends ? ' (what the journal is sent)' : ''}
            </option>
          ))}
        </select>
        {layout && <span className={layout.available ? 'np-hint' : 'np-error'}>{layout.available ? layoutNote({ ...layout, sends: false }) : missingWords(layout, platform)}</span>}
      </label>
      <label className="np-field">
        <span className="np-label">Write it in</span>
        <span className="np-row">
          <input className="np-input" name="folder" value={state.folder} spellCheck={false} onChange={(e) => setExportField({ folder: e.target.value })} />
          <button type="button" className="button" onClick={() => void pickExportFolder()}>
            Choose…
          </button>
        </span>
        {problem ? (
          <span className="np-error" role="alert">
            {problem}
          </span>
        ) : (
          <span className="np-hint">A new folder, or one that holds an earlier bundle, which is replaced.</span>
        )}
      </label>
      <label className="np-check">
        <input type="checkbox" name="zip" checked={state.zip} onChange={(e) => setExportField({ zip: e.target.checked })} />
        <span>Also a .zip to upload (the manifest says what it holds)</span>
      </label>
    </div>
  )
}

/** While the backend builds the bundle, and what came of it: the manifest and what is left to fix, or why nothing was written. */
function Outcome({ state }: { state: ExportState }) {
  const body = useRef<HTMLPreElement>(null)
  const platform = useStore((s) => s.platform)
  useEffect(() => {
    if (body.current) body.current.scrollTop = body.current.scrollHeight
  }, [state.log])
  const result = state.result
  if (state.phase === 'running') {
    return (
      <div className="dialog-body export-outcome">
        <p className="dialog-text">Building the bundle. The paper is rendered, then the bundle’s own files are compiled twice to prove they are enough: a few minutes.</p>
        <pre className="np-log" ref={body} aria-label="What the backend says it is doing">
          {state.log || 'Starting…'}
        </pre>
      </div>
    )
  }
  if (state.phase === 'failed' || !result) {
    return (
      <div className="dialog-body export-outcome">
        <div className="np-failure" role="alert">
          <p>No bundle was written.</p>
        </div>
        <pre className="np-log export-error" aria-label="Why the bundle was not written">
          {state.error}
        </pre>
      </div>
    )
  }
  const failed = result.checks.filter((c) => !c.ok)
  return (
    <div className="dialog-body export-outcome">
      <p className="dialog-text export-where">
        The bundle is in <b title={result.folder}>{homePath(result.folder, platform)}</b>
        {result.zip ? ', with the .zip to upload beside it' : ''}: {result.files.length} files.
      </p>
      {(result.problems.length > 0 || failed.length > 0) && (
        <div className="np-failure" role="alert">
          <p>{result.problems.length + failed.length === 1 ? 'One thing is left to fix before it is sent:' : 'These are left to fix before it is sent:'}</p>
          <ul className="export-list">
            {result.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
            {failed.map((c) => (
              <li key={c.what}>Not passed: {c.what}</li>
            ))}
          </ul>
        </div>
      )}
      {result.notes.length > 0 && (
        <ul className="export-list export-notes">
          {result.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
      <pre className="np-log export-manifest" aria-label="The bundle’s manifest">
        {state.manifest ?? result.files.join('\n')}
      </pre>
    </div>
  )
}

/** Export Submission: which journal and layout, where to write the bundle, and what came of it. */
export function ExportDialog() {
  const state = useStore((s) => s.exporting)
  const platform = useStore((s) => s.platform)
  const template = useStore((s) => s.formats.find((f) => f.id === s.exporting?.format)?.fetch_template)
  const running = state?.phase === 'running'
  const box = useDialogFocus(!!state)
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      // Escape with Journals open over this window closes Journals only. Which of the two hears the key
      // first is not fixed: Journals marks the key as used when it was first.
      if (e.key === 'Escape' && !running && !e.defaultPrevented && !get().journals) closeExport()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [running])
  if (!state) return null
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && closeExport()}>
      <div className="dialog wide export" role="dialog" aria-label="Export submission" tabIndex={-1} ref={box}>
        <header className="dialog-head">
          <span>Export Submission</span>
          <span className="spacer" />
          <button className="icon-button" aria-label="Close" disabled={running} onClick={closeExport}>
            <CloseIcon />
          </button>
        </header>
        {state.phase === 'form' ? <Form state={state} /> : <Outcome state={state} />}
        <footer className="dialog-foot">
          {state.phase === 'form' ? (
            <>
              <span className="spacer" />
              <button className="button" onClick={closeExport}>
                Cancel
              </button>
              <button className="button primary" disabled={!!template} onClick={() => void runExport()}>
                Export
              </button>
            </>
          ) : state.phase === 'running' ? (
            <>
              <span className="np-hint">This cannot be stopped half way; nothing is kept unless it compiles.</span>
              <span className="spacer" />
            </>
          ) : (
            <>
              <button className="button" onClick={exportAgain}>
                {state.phase === 'failed' ? 'Back to the Choices' : 'Export Another'}
              </button>
              <span className="spacer" />
              {state.phase === 'done' && (
                <button className="button" onClick={showExported}>
                  Show in {fileManagerLabel(platform)}
                </button>
              )}
              <button className="button primary" onClick={closeExport}>
                Done
              </button>
            </>
          )}
        </footer>
      </div>
    </div>
  )
}

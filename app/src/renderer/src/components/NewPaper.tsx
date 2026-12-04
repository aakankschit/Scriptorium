import { useEffect, useRef, type ReactNode } from 'react'
import type { NewPaperAnswers, NewPaperOffer } from '@shared/types'
import { extraRows, fieldErrors, folderBaseName, homePath, madeWords, treeRows, type FieldErrors, type TreeRow } from '../lib/newPaper'
import { isWindows, thisMachine } from '../lib/platform'
import { backToForm, closeNewPaper, createPaper, openMade, pickParent, retrySync, setAnswer, stopCreating, type NewPaperState } from '../newPaper'
import { useStore } from '../store'
import { useDialogFocus } from './dialogFocus'
import { CloseIcon } from './icons'

/** A labelled field, with what is wrong with it beside it once Create has been tried. */
function Field({ label, error, hint, children, wide }: { label: string; error?: string | null; hint?: string; children: ReactNode; wide?: boolean }) {
  return (
    <label className={'np-field' + (wide ? ' wide' : '')}>
      <span className="np-label">{label}</span>
      {children}
      {error ? (
        <span className="np-error" role="alert">
          {error}
        </span>
      ) : (
        hint && <span className="np-hint">{hint}</span>
      )}
    </label>
  )
}

function Text({ name, value, placeholder, autoFocus }: { name: keyof NewPaperAnswers; value: string; placeholder?: string; autoFocus?: boolean }) {
  return (
    <input
      className="np-input"
      name={name}
      value={value}
      placeholder={placeholder}
      autoFocus={autoFocus}
      spellCheck={false}
      autoComplete="off"
      onChange={(e) => setAnswer(name, e.target.value as never)}
    />
  )
}

/** The kinds of paper: the generic preprint, and one for each journal the backend knows, the
 * author's own among them. */
function Templates({ offer, chosen }: { offer: NewPaperOffer; chosen: string }) {
  return (
    <nav className="np-templates" role="radiogroup" aria-label="Template">
      <div className="np-heading">Template</div>
      {offer.templates.map((t) => {
        const shown = t.short_name ?? t.name
        // the full name only where it says more than the name above it
        const note = [t.full_name !== shown && t.full_name, t.publisher, t.origin === 'personal' && 'Added by you'].filter(Boolean)
        return (
          <button key={t.id} role="radio" aria-checked={t.id === chosen} className={'np-template' + (t.id === chosen ? ' on' : '')} onClick={() => setAnswer('journal', t.id)}>
            <span className="np-template-name">{shown}</span>
            {note.length > 0 && <span className="np-template-note">{note.join(' · ')}</span>}
          </button>
        )
      })}
      <p className="np-hint np-templates-note">The template sets the figure widths, the citation style and the layout a journal asks for. It can be changed later in scriptorium.toml.</p>
    </nav>
  )
}

function Row({ row }: { row: TreeRow }) {
  return (
    <div className={'np-tree-row' + (row.folder ? ' folder' : '') + (row.note ? ' extra' : '')} style={{ paddingLeft: 8 + row.depth * 14 }}>
      <span className="np-tree-name">
        {row.name}
        {row.folder ? '/' : ''}
      </span>
      {row.note && <span className="np-tree-note">{row.note}</span>}
    </div>
  )
}

/** The folder the answers would make, as the backend's template lays it out. */
function Tree({ state, offer, answers }: { state: NewPaperState; offer: NewPaperOffer; answers: NewPaperAnswers }) {
  const platform = useStore((s) => s.platform)
  const rows = state.tree ? treeRows(state.tree) : null
  const folder = answers.in_place ? folderBaseName(answers.parent, platform) || 'the folder' : answers.folder || 'the paper’s folder'
  return (
    <aside className="np-tree" aria-label="What will be made">
      <div className="np-heading">What will be made</div>
      <div className="np-tree-root">{folder}/</div>
      {state.treeError ? (
        <p className="np-error">{state.treeError}</p>
      ) : !rows ? (
        <p className="np-hint">Asking the template…</p>
      ) : (
        <div className="np-tree-rows">
          {rows.map((row, i) => (
            <Row key={i} row={{ ...row, depth: row.depth + 1 }} />
          ))}
          {extraRows(answers, offer).map((row) => (
            <Row key={row.name} row={{ ...row, depth: 1 }} />
          ))}
        </div>
      )}
    </aside>
  )
}

function Form({ state, offer, answers }: { state: NewPaperState; offer: NewPaperOffer; answers: NewPaperAnswers }) {
  const platform = useStore((s) => s.platform)
  const errors: FieldErrors = state.pressed ? fieldErrors(answers) : {}
  const parent = homePath(answers.parent, platform)
  const parentPrefix = isWindows(platform) ? parent.replaceAll('/', '\\').replace(/\\*$/, '\\') : parent.replace(/\/?$/, '/')
  const where = answers.folder ? `${parentPrefix}${answers.folder}` : ''
  return (
    <div className="np-form">
      <div className="np-heading">The paper</div>
      <Field label="Title" error={errors.title} wide>
        <Text name="title" value={answers.title} placeholder="A working title; it can be changed later" autoFocus />
      </Field>
      <Field label="Put it in" error={answers.in_place ? state.folderProblem : null} wide>
        <span className="np-row">
          <input className="np-input" name="parent" value={answers.parent} spellCheck={false} onChange={(e) => setAnswer('parent', e.target.value)} />
          <button type="button" className="button" onClick={() => void pickParent()}>
            Choose…
          </button>
        </span>
        {answers.in_place && <span className="np-hint">The paper’s files will go straight into {parent}</span>}
      </Field>
      <label className="np-check">
        <input type="checkbox" name="in_place" checked={!!answers.in_place} onChange={(e) => setAnswer('in_place', e.target.checked)} />
        <span>Put files straight into this folder</span>
      </label>
      {!answers.in_place && (
        <Field label="Folder name" error={errors.folder ?? state.folderProblem} hint={where ? `The paper will be ${where}` : 'Offered from the title'} wide>
          <Text name="folder" value={answers.folder} placeholder="my-paper" />
        </Field>
      )}
      <Field label="Journal’s name" hint="As you would write it. Optional.">
        <Text name="journal_name" value={answers.journal_name} placeholder={offer.templates.find((t) => t.id === answers.journal)?.full_name ?? ''} />
      </Field>
      <label className="np-check">
        <input type="checkbox" checked={answers.include_si} onChange={(e) => setAnswer('include_si', e.target.checked)} />
        <span>A Supporting Information document</span>
      </label>

      <div className="np-heading">Author</div>
      <Field label="Your name" hint={offer.identity.author_name ? 'From git’s settings' : undefined}>
        <Text name="author_name" value={answers.author_name} placeholder="As it should appear on the paper" />
      </Field>
      <Field label="Email" error={errors.author_email}>
        <Text name="author_email" value={answers.author_email} />
      </Field>
      <Field label="ORCID" error={errors.author_orcid}>
        <Text name="author_orcid" value={answers.author_orcid} placeholder="0000-0002-1825-0097" />
      </Field>
      <Field label="Affiliation">
        <Text name="affiliation" value={answers.affiliation} placeholder="Department, institution" />
      </Field>
      <Field label="Senior author" hint="If the corresponding author is someone else. Optional.">
        <Text name="pi_name" value={answers.pi_name} />
      </Field>
      {answers.pi_name.trim() && (
        <Field label="Their email" error={errors.pi_email}>
          <Text name="pi_email" value={answers.pi_email} />
        </Field>
      )}

      <div className="np-heading">Python, for the figure cells</div>
      <div role="radiogroup" aria-label="Python" className="np-python">
        <label className="np-choice">
          <input type="radio" name="python" checked={answers.python === 'uv'} onChange={() => setAnswer('python', 'uv')} />
          <span>
            <b>A new environment in the paper’s folder</b>, built by uv from the paper’s pyproject.toml
            {!offer.tools.uv && <span className="np-error"> (uv is not installed: it can be built once it is)</span>}
          </span>
        </label>
        {answers.python === 'uv' && (
          <div className="np-sub">
            <Field label="Python version" error={errors.python_version}>
              <Text name="python_version" value={answers.python_version} />
            </Field>
            <p className="np-hint">The desktop bundle includes Python 3.13. That version needs no interpreter download.</p>
            <label className="np-check">
              <input type="checkbox" checked={answers.build && offer.tools.uv} disabled={!offer.tools.uv} onChange={(e) => setAnswer('build', e.target.checked)} />
              <span>Build it now. uv downloads Jupyter, matplotlib and the rest, which can take a minute. Untick to do it later with uv sync.</span>
            </label>
          </div>
        )}
        <label className="np-choice">
          <input type="radio" name="python" checked={answers.python === 'conda'} disabled={!offer.conda.length} onChange={() => setAnswer('python', 'conda')} />
          <span>
            <b>A conda environment on {thisMachine(platform)}</b>
            {!offer.conda.length && ' (none was found)'}
          </span>
        </label>
        {answers.python === 'conda' && (
          <div className="np-sub">
            <Field label="Environment" error={errors.conda} hint="The paper’s settings will name it. What it lacks is shown once the paper is open.">
              <select className="np-input" name="conda" value={answers.conda} onChange={(e) => setAnswer('conda', e.target.value)}>
                {offer.conda.map((e) => (
                  <option key={e.python} value={e.setting}>
                    {e.label.replace(/^.* · conda /, '')} ({e.label.split(' · ')[0]})
                  </option>
                ))}
              </select>
            </Field>
          </div>
        )}
        <label className="np-choice">
          <input type="radio" name="python" checked={answers.python === 'later'} onChange={() => setAnswer('python', 'later')} />
          <span>
            <b>Decide later</b>. The paper is made without one; the status bar says what to do when you want to run a cell.
          </span>
        </label>
      </div>

      <div className="np-heading">Git</div>
      <label className="np-check">
        <input type="checkbox" checked={answers.use_lfs} onChange={(e) => setAnswer('use_lfs', e.target.checked)} />
        <span>
          Keep figure exports, binary tables and review PDFs in Git LFS
          {!offer.tools.git_lfs && <span className="np-hint"> (git-lfs is not installed yet; the rules are written, and apply once it is)</span>}
        </span>
      </label>
      {!offer.tools.git && <p className="np-error">git was not found, so the paper will not be under version control yet.</p>}
    </div>
  )
}

/** While `scriptorium new` runs, and after it has stopped without finishing: what it printed, and what was made. */
function Progress({ state, answers }: { state: NewPaperState; answers: NewPaperAnswers }) {
  const body = useRef<HTMLPreElement>(null)
  const platform = useStore((s) => s.platform)
  useEffect(() => {
    if (body.current) body.current.scrollTop = body.current.scrollHeight
  }, [state.log])
  const result = state.result
  const failed = state.phase === 'failed' && result
  const folder = answers.in_place ? folderBaseName(answers.parent, platform) || 'the folder' : answers.folder
  return (
    <div className="np-progress">
      <div className="np-heading">{failed ? (result.stopped ? 'Stopped' : result.problems?.length ? 'Paper created with unfinished steps' : 'The paper was not made') : `Making ${folder}…`}</div>
      {failed ? (
        <div className="np-failure" role="alert">
          {result.error && <p>{result.error}</p>}
          {result.problems?.map(p => <p key={p.step}><strong>{p.step}</strong> · {p.message} {p.step === 'uv-sync' && <button className="button" disabled={state.retrying} onClick={() => void retrySync()}>{state.retrying ? 'Retrying…' : 'Retry'}</button>}</p>)}
          {!result.problems?.length && !result.error && !result.stopped && <p>scriptorium new stopped with an error{result.code === null ? '' : ` (exit ${result.code})`}. What it printed is below.</p>}
          {madeWords(result.made, answers).map((sentence) => (
            <p key={sentence}>{sentence}</p>
          ))}
          {!result.problems?.length && result.made.folder && <p className="np-hint">What was made is in {homePath(result.path, platform)}. To try again with the same name, move that folder away first.</p>}
        </div>
      ) : (
        <p className="np-hint">
          {answers.python === 'uv' && answers.build
            ? 'Writing the files, then building the Python environment (uv downloads the packages: about a minute), then the first commit.'
            : 'Writing the files, then the first commit.'}
        </p>
      )}
      <pre className="np-log" ref={body} aria-label="What scriptorium new printed">
        {state.log || 'Starting…'}
      </pre>
    </div>
  )
}

/** The New Paper window: the templates on the left, the fields in the middle, what will be made on the right. */
export function NewPaper() {
  const state = useStore((s) => s.newPaper)
  const creating = state?.phase === 'creating'
  // from the moment it opens, before the backend has answered and the Title field is drawn (that field then takes it)
  const box = useDialogFocus(!!state)
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !creating) closeNewPaper()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [creating])
  if (!state) return null
  const { offer, answers } = state
  const wrong = answers && state.pressed ? Object.keys(fieldErrors(answers)).length > 0 || !!state.folderProblem : false
  return (
    <div className="overlay np-overlay" onMouseDown={(e) => e.target === e.currentTarget && closeNewPaper()}>
      <div className="dialog np" role="dialog" aria-label="New paper" tabIndex={-1} ref={box}>
        <header className="dialog-head">
          <span>New Paper</span>
          <span className="spacer" />
          <button className="icon-button" aria-label="Close" disabled={creating || state.retrying} onClick={closeNewPaper}>
            <CloseIcon />
          </button>
        </header>
        {state.error ? (
          <div className="dialog-body">
            <p className="dialog-error" role="alert">
              {state.error}
            </p>
          </div>
        ) : !offer || !answers ? (
          <div className="dialog-body">
            <p className="dialog-text">Asking the backend what a new paper can be…</p>
          </div>
        ) : (
          <div className="np-body">
            <Templates offer={offer} chosen={answers.journal} />
            {state.phase === 'form' ? <Form state={state} offer={offer} answers={answers} /> : <Progress state={state} answers={answers} />}
            <Tree state={state} offer={offer} answers={answers} />
          </div>
        )}
        <footer className="dialog-foot">
          {state.phase === 'form' && wrong && <span className="np-error np-foot-note">Something above needs changing first.</span>}
          <span className="spacer" />
          {state.phase === 'creating' ? (
            <button className="button" onClick={stopCreating}>
              Stop
            </button>
          ) : state.phase === 'failed' ? (
            <>
              {state.result?.made.paper && answers && (
                <button className="button" disabled={state.retrying} onClick={() => void openMade(state.result!, answers)}>
                  Open What Was Made
                </button>
              )}
              <button className="button" disabled={state.retrying} onClick={closeNewPaper}>
                Close
              </button>
              <button className="button primary" disabled={state.retrying} onClick={backToForm}>
                Back to the Fields
              </button>
            </>
          ) : (
            <>
              <button className="button" disabled={state.retrying} onClick={closeNewPaper}>
                Cancel
              </button>
              <button className="button primary" disabled={!offer || !answers} onClick={() => void createPaper()}>
                Create
              </button>
            </>
          )}
        </footer>
      </div>
    </div>
  )
}

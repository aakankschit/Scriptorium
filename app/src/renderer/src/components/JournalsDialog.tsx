import { useEffect, useRef, useState } from 'react'
import type { JournalRow, SpringerReferenceStyle } from '@shared/types'
import { addJournal, askToFetch, askToFetchTemplate, fetchTemplate, cancelFetch, closeJournals, keepSizes, importDefinitions, removeJournal, toggleAdding, useJournal, type JournalsState } from '../journals'
import { extensionKind, listed, originWords, searchAcs, sizeRows, sizesQuestion, standing } from '../lib/journals'
import { homePath } from '../lib/newPaper'
import { thisMachine, thisMachinePossessive } from '../lib/platform'
import { get, useStore } from '../store'
import { useDialogFocus } from './dialogFocus'
import { CloseIcon } from './icons'

/** One journal: what it is, where it comes from, whether it can be typeset here, and what can be done with it. */
function Journal({ journal, busy }: { journal: JournalRow; busy: string | null }) {
  const [removing, setRemoving] = useState(false)
  const platform = useStore((s) => s.platform)
  const stands = standing(journal, platform)
  const template = journal.fetch_template
  const name = journal.short_name ?? journal.name
  return (
    <div className={'journal-row' + (journal.own ? ' own' : '')} data-key={journal.key}>
      <div className="journal-what">
        <div className="journal-name">
          {name}
          {journal.own && <span className="pick-state ready">this paper’s journal</span>}
        </div>
        <div className="journal-note">
          {journal.name !== name ? `${journal.name} · ` : ''}
          {journal.publisher ? `${journal.publisher} · ` : ''}
          {originWords(journal)}
        </div>
        {journal.layouts.length > 0 && <div className="journal-layouts">
          {journal.layouts.map((layout) => <span key={layout}>{layout}{journal.sends === layout ? ' · export' : ''}</span>)}
        </div>}
        <div className={'journal-note' + (stands.ok ? '' : ' wrong')}>{stands.ok ? `Typeset here: ${stands.words}` : stands.words}</div>
      </div>
      <div className="journal-buttons">
        {removing ? (
          <>
            <button className="chip-button primary" disabled={busy !== null} onClick={() => void removeJournal(journal.key)}>
              Remove it
            </button>
            <button className="chip-button" onClick={() => setRemoving(false)}>
              Keep
            </button>
          </>
        ) : (
          <>
            {template && (
              <button className="chip-button" disabled={busy !== null} onClick={() => askToFetchTemplate(template)}>
                {busy === 'template' ? 'Downloading…' : 'Download template…'}
              </button>
            )}
            {!journal.own && !template && (
              <button className="chip-button" disabled={busy !== null || !stands.ok} title="Make this the paper’s journal: one line of scriptorium.toml" onClick={() => void useJournal(journal.key, name)}>
                {busy === journal.key ? 'Working…' : 'Use for this paper'}
              </button>
            )}
            {journal.removable && (
              <button className="chip-button" disabled={busy !== null} title="Take it out of your own journals. Papers that name it keep their settings." onClick={() => setRemoving(true)}>
                Remove…
              </button>
            )}
          </>
        )}
      </div>
    </div>
  )
}

/** A question the window puts to the author is brought into view when it appears: the list above or
 * below it may be longer than the window. */
function useAsked(asked: boolean) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (asked) box.current?.scrollIntoView({ block: 'nearest' })
  }, [asked])
  return box
}

/** The paper's journal has just been changed, and its figure sizes are not the journal's (its own differ, or
 * it has none and draws at the figure helpers' defaults): show where, and let the author choose. */
function Sizes({ state }: { state: JournalsState }) {
  const sizes = state.sizes
  const box = useAsked(!!sizes)
  if (!sizes) return null
  const unset = sizesQuestion(sizes.use) === 'unset'
  return (
    <div className="journal-sizes" role="group" aria-label="Figure sizes" ref={box}>
      <p>
        <b>{sizes.name}</b> is now this paper’s journal.{' '}
        {unset
          ? 'The paper sets no figure sizes of its own, so its figures are drawn at the figure helpers’ defaults, not at this journal’s:'
          : 'The paper’s figures are still drawn at the paper’s own sizes, which are not this journal’s:'}
      </p>
      <table>
        <thead>
          <tr>
            <th />
            <th>This paper</th>
            <th>{sizes.name}</th>
          </tr>
        </thead>
        <tbody>
          {sizeRows(sizes.use).map((row) => (
            <tr key={row.name}>
              <td>{row.name}</td>
              <td>{row.paper}</td>
              <td>{row.journal}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="np-hint">
        {unset ? 'Following the journal writes these sizes into scriptorium.toml.' : 'Following the journal rewrites those sizes in scriptorium.toml.'} Every figure is then drawn again at the new sizes at the next render.
      </p>
      <div className="env-run-buttons">
        <button className="chip-button primary" disabled={state.busy !== null} onClick={() => void useJournal(sizes.key, sizes.name, true)}>
          Make the figures follow the journal
        </button>
        <button className="chip-button" onClick={keepSizes}>
          {unset ? 'Leave the figures as they are' : 'Keep the paper’s sizes'}
        </button>
      </div>
    </div>
  )
}

const WAYS = [
  { id: 'file', label: 'A definition file', title: 'Import TOML' },
  { id: 'quarto', label: 'A Quarto journal format', title: 'Quarto extension' },
  { id: 'acs', label: 'An ACS journal', title: 'ACS' },
  { id: 'rsc', label: 'An RSC journal', title: 'RSC' },
  { id: 'springer', label: 'A Springer Nature journal', title: 'Springer Nature' },
] as const

function FileWay({ busy }: { busy: boolean }) {
  const [batch, setBatch] = useState<string[]>([])
  const [chosen, setChosen] = useState<string[]>([])
  const pick = async (): Promise<void> => {
    const paths = await window.api.pickJournal('file')
    if (!paths.length || get().journals?.adding !== 'file') return
    if (paths.length === 1) return void addJournal({ file: paths[0] })
    setBatch(paths)
    setChosen(paths)
  }
  return (
    <>
      <p className="np-hint">Choose one or more .toml definitions. Scriptorium checks each file before keeping it in your journal library. Your paper’s journal stays the same.</p>
      <button className="button" disabled={busy} onClick={() => void pick()}>Choose a .toml file…</button>
      {batch.length > 0 && <>
        <div role="group" aria-label="Selected definitions" className="definition-list">
          {batch.map((file) => (
            <label key={file} title={file}>
              <input type="checkbox" checked={chosen.includes(file)} disabled={busy} onChange={(e) => setChosen(e.target.checked ? [...chosen, file] : chosen.filter((f) => f !== file))} />
              {file.split(/[\\/]/).pop()}
            </label>
          ))}
        </div>
        <button className="button primary" disabled={busy || !chosen.length} onClick={() => void importDefinitions(chosen)}>
          Import selected ({chosen.length})
        </button>
      </>}
    </>
  )
}

/** An ACS journal, found by its name among those the installed achemso class knows. What is typed lives
 * and dies with the panel: opened again, it starts empty. */
function AcsWay({ state, busy }: { state: JournalsState; busy: boolean }) {
  const [search, setSearch] = useState('')
  const platform = useStore((s) => s.platform)
  if (!state.acs) return <p className="np-hint">Asking {thisMachinePossessive(platform)} achemso class which journals it knows…</p>
  if (state.acs.problem) return <p className="np-error">{state.acs.problem}</p>
  return (
    <>
      <input className="np-input" name="acs-search" autoFocus value={search} placeholder={`Find one of ${state.acs.journals.length} journals by its name: “org lett”, “chem mater”…`} spellCheck={false} onChange={(e) => setSearch(e.target.value)} />
      <div className="journal-acs" role="listbox" aria-label="ACS journals">
        {searchAcs(state.acs.journals, search).map((j) => (
          <button key={j.code} role="option" aria-selected={false} className="journal-acs-row" disabled={busy || !!j.key} onClick={() => void addJournal({ acs: j.code })}>
            <span>{j.name}</span>
            <span className="np-hint">{j.key ? 'already here' : 'Add'}</span>
          </button>
        ))}
      </div>
      <p className="np-hint">Set with ACS’s own achemso class, in the journal, submission and template layouts.</p>
    </>
  )
}

function RscWay({ busy }: { busy: boolean }) {
  const [name, setName] = useState('')
  const add = (): void => {
    if (name.trim()) void addJournal({ rsc: name.trim() })
  }
  return (
    <>
      <span className="np-row">
        <input className="np-input" name="rsc-name" autoFocus value={name} placeholder="The journal’s name, as it is written: Chemical Science" spellCheck={false} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
        <button className="button" disabled={busy || !name.trim()} onClick={add}>
          Add
        </button>
      </span>
      <p className="np-hint">Royal Society of Chemistry journals share one layout: the name is what changes on the page.</p>
    </>
  )
}

const referenceStyles: Record<SpringerReferenceStyle, string> = {
  'sn-basic': 'Basic Springer / chemistry',
  'sn-mathphys-num': 'Mathematics and physics, numbered',
  'sn-mathphys-ay': 'Mathematics and physics, author and year',
  'sn-vancouver-num': 'Vancouver numbered',
  'sn-vancouver-ay': 'Vancouver, author and year',
  'sn-nature': 'Nature',
  'sn-chicago': 'Chicago',
  'sn-apa': 'American Psychological Association',
  'sn-aps': 'American Physical Society',
}

function SpringerWay({ busy }: { busy: boolean }) {
  const [name, setName] = useState('')
  const [style, setStyle] = useState<SpringerReferenceStyle>('sn-basic')
  return (
    <form className="journal-way" onSubmit={(e) => {
      e.preventDefault()
      if (!busy && name.trim()) void addJournal({ springer: name.trim(), reference_style: style })
    }}>
      <input className="np-input" aria-label="Journal name" autoFocus value={name} placeholder="The journal’s name, as it is written" onChange={(e) => setName(e.target.value)} />
      <label className="np-field">Reference style
        <select className="np-input" value={style} onChange={(e) => setStyle(e.target.value as SpringerReferenceStyle)}>
          {Object.entries(referenceStyles).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <button className="button" disabled={busy || !name.trim()}>Add</button>
    </form>
  )
}

/** A Quarto journal format: a local folder is added as it is; one named as org/name would be
 * downloaded, so the author is asked first and nothing is sent to the backend until they agree. */
function QuartoWay({ state, busy }: { state: JournalsState; busy: boolean }) {
  const [extension, setExtension] = useState('')
  const [to, setTo] = useState('')
  const platform = useStore((s) => s.platform)
  const kind = extensionKind(extension, platform)
  const ask = useAsked(!!state.fetchAsk)
  const add = (): void => {
    if (kind === 'github') askToFetch(extension, to.trim() || undefined)
    else if (kind === 'folder') void addJournal({ extension: extension.trim(), ...(to.trim() ? { to: to.trim() } : {}) })
  }
  return (
    <>
      <span className="np-row">
        <input className="np-input" name="extension" autoFocus value={extension} placeholder={`A folder on ${thisMachine(platform)}, or org/name on GitHub`} spellCheck={false} aria-label="Quarto folder or GitHub repository" onChange={(e) => { cancelFetch(); setExtension(e.target.value) }} />
        <button
          className="button"
          disabled={busy}
          onClick={() =>
            void window.api.pickJournal('folder').then(([folder]) => {
              if (folder) { cancelFetch(); setExtension(folder) }
            })
          }
        >
          Choose…
        </button>
      </span>
      <span className="np-row">
        <input className="np-input" name="extension-to" value={to} placeholder="Its PDF format’s name, only if it has several: elsevier-pdf" spellCheck={false} aria-label="PDF format name" onChange={(e) => { cancelFetch(); setTo(e.target.value) }} />
        <button className="button" disabled={busy || !kind} onClick={add}>
          Add
        </button>
      </span>
      <p className="np-hint"><b>Only add extensions you trust.</b> Local and downloaded extensions can run code when you render. GitHub downloads require confirmation.</p>
      {extension.trim() && !kind && <p className="np-error">Choose a local folder or enter a GitHub repository as org/name.</p>}
      {state.fetchAsk && (
        <div className="journal-sizes" role="group" aria-label="Download the format" ref={ask}>
          <p>
            This downloads the Quarto extension <b>{state.fetchAsk.extension}</b> from GitHub (github.com/{state.fetchAsk.extension.split('@')[0]}), with <code>quarto add</code>, into your own journals. Nothing has
            been downloaded yet.
          </p>
          <div className="env-run-buttons">
            <button className="chip-button primary" disabled={busy} onClick={() => void addJournal({ ...state.fetchAsk!, fetch: true })}>
              Download and add it
            </button>
            <button className="chip-button" onClick={cancelFetch}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </>
  )
}

/** The ways of adding a journal. Each is a panel of its own, there only while it is open. */
function Adding({ state }: { state: JournalsState }) {
  const busy = state.busy !== null
  return (
    <div className="journal-add">
      <div className="segmented" role="tablist" aria-label="Add a journal">
        {WAYS.map((way) => (
          <button key={way.id} role="tab" disabled={busy} aria-label={`${way.title} · ${way.label}`} title={way.label} aria-selected={state.adding === way.id} className={state.adding === way.id ? 'on' : ''} onClick={() => toggleAdding(way.id)}>
            {way.title}
          </button>
        ))}
      </div>
      {state.adding && (
        <div className="journal-way">
          {state.adding === 'acs' && <AcsWay state={state} busy={busy} />}
          {state.adding === 'rsc' && <RscWay busy={busy} />}
          {state.adding === 'springer' && <SpringerWay busy={busy} />}
          {state.adding === 'file' && <FileWay busy={busy} />}
          {state.adding === 'quarto' && <QuartoWay state={state} busy={busy} />}
        </div>
      )}
    </div>
  )
}

/** Journals: list, add, remove, and choose the paper's journal. */
export function JournalsDialog() {
  const state = useStore((s) => s.journals)
  const platform = useStore((s) => s.platform)
  const [query, setQuery] = useState('')
  const notesBox = useRef<HTMLUListElement>(null)
  useEffect(() => {
    if (!state || state.adding) setQuery('')
    if (state?.notes.length && !state.error) notesBox.current?.scrollIntoView({ block: 'nearest' })
  }, [state?.adding, state?.notes])
  const templateBox = useAsked(!!state?.templateAsk)
  const errorBox = useAsked(!!state?.error)
  const box = useDialogFocus(!!state)
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || !get().journals) return
      // the key is used up: the Export window this one may have been opened from stays open
      e.preventDefault()
      closeJournals()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
  if (!state) return null
  const journals = listed(state.list?.journals ?? []).filter((j) =>
    [j.name, j.short_name, j.key, j.publisher, j.kind, ...j.layouts].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  return (
    <div className="overlay journals-overlay" onMouseDown={(e) => e.target === e.currentTarget && closeJournals()}>
      <div className="dialog wide journals" role="dialog" aria-label="Journals" tabIndex={-1} ref={box}>
        <header className="dialog-head">
          <span>Journal formats</span>
          <span className="spacer" />
          <button className="icon-button" aria-label="Close" disabled={state.busy === 'batch'} onClick={closeJournals}>
            <CloseIcon />
          </button>
        </header>
        <div className="dialog-body">
          <h4 className="dialog-section">Import or add a journal</h4>
          <Adding state={state} />
          {state.busy === 'add' && <p role="status" className="np-hint">Adding journal and checking its formats…</p>}
          {state.error && (
            <div className="dialog-error journal-error" ref={errorBox} role="alert">
              {state.error}
            </div>
          )}
          {state.notes.length > 0 && (
            <ul ref={notesBox} className="export-list journal-notes" role="status">
              {state.notes.map((note, i) => (
                <li key={i}>{note}</li>
              ))}
            </ul>
          )}
          {state.templateAsk && (
            <div className="journal-sizes" role="group" aria-label="Download the template" ref={templateBox}>
              <p>Download Springer Nature’s LaTeX template from Springer Nature’s website? Scriptorium keeps it in your Scriptorium settings folder. It installs nothing into LaTeX and puts nothing into your paper.</p>
              <div className="env-run-buttons">
                <button className="chip-button primary" onClick={() => void fetchTemplate()}>Download it</button>
                <button className="chip-button" onClick={cancelFetch}>Cancel</button>
              </div>
            </div>
          )}
          <Sizes state={state} />
          <div className="journal-library">
            <h4 className="dialog-section">Library {state.list && `(${journals.length})`}</h4>
            <input className="np-input" type="search" aria-label="Search journals" placeholder="Find a journal, publisher or layout" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
          {!state.list ? (
            !state.error && <p className="dialog-text" role="status">Loading journals…</p>
          ) : (
            <>
              {state.list.paper.problem && <p className="np-error">{state.list.paper.problem}</p>}
              <div className="journal-list">
                {!journals.length && <p className="dialog-text">No matching journals. <button className="link" onClick={() => setQuery('')}>Clear search</button></p>}
                {journals.map((journal) => (
                  <Journal key={journal.key} journal={journal} busy={state.busy} />
                ))}
              </div>
              <p className="np-hint journal-folder">Your own journals are kept in {homePath(state.list.folder, platform)}. Making a journal the paper’s also decides the sizes its figures should be drawn at.</p>
            </>
          )}
        </div>
        <footer className="dialog-foot">
          <span className="spacer" />
          <button className="button primary" disabled={state.busy === 'batch'} onClick={closeJournals}>
            Done
          </button>
        </footer>
      </div>
    </div>
  )
}

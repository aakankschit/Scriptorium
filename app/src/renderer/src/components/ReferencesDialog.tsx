import { useEffect } from 'react'
import { collectionTree, exporterWords, libraryName, referenceCount, refreshSentence, zoteroWords } from '../lib/citations'
import { closeReferences, linkZotero, openReferences, refreshFromZotero, tryZoteroAgain } from '../references'
import { useStore } from '../store'
import { useDialogFocus } from './dialogFocus'
import { CloseIcon } from './icons'

/** Escape closes the dialog wherever the keyboard is. */
function useEscape(close: () => void): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      close()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [close])
}

/** How many of the paper's references there are, and (in the warning tone) how many keys of the file
 * showing are not among them. Nothing shows for a paper without a bibliography. */
export function ReferencesStatusItem() {
  const refs = useStore((s) => s.refs)
  const unknown = useStore((s) => s.citeUnknown)
  if (!refs || !refs.files.length) return null
  const title = unknown
    ? `${unknown} ${unknown === 1 ? 'key' : 'keys'} in this file ${unknown === 1 ? 'is' : 'are'} not in the paper’s references. Click for the references and Zotero.`
    : 'The paper’s references, and Zotero. Click to see them.'
  return (
    <button className="status-item status-refs" data-tone={unknown ? 'warn' : 'ok'} title={title} onClick={openReferences}>
      {referenceCount(refs.entries.length)}
      {unknown > 0 && <span className="status-refs-unknown"> · {unknown} not found</span>}
    </button>
  )
}

function Files() {
  const refs = useStore((s) => s.refs)
  const error = useStore((s) => s.refsError)
  if (!refs) return <p className="dialog-text">{error ?? 'Reading the paper’s references…'}</p>
  const counts = new Map<string, number>()
  for (const e of refs.entries) counts.set(e.file, (counts.get(e.file) ?? 0) + 1)
  return (
    <>
      {refs.files.length > 0 && (
        <ul className="refs-files">
          {refs.files.map((file) => (
            <li key={file}>
              <code>{file}</code> <span className="refs-count">{referenceCount(counts.get(file) ?? 0)}</span>
              {file === refs.target && refs.files.length > 1 && <span className="refs-count"> · references from Zotero are added here</span>}
            </li>
          ))}
        </ul>
      )}
      {refs.problems.map((p) => (
        <p key={p} className="dialog-warning">
          {p}
        </p>
      ))}
      {refs.duplicates.length > 0 && (
        <p className="dialog-warning">
          {refs.duplicates.length === 1 ? 'This key is' : 'These keys are'} in the references more than once (capitals aside), and only one entry of each is
          used: {refs.duplicates.join(', ')}.
        </p>
      )}
    </>
  )
}

function Zotero() {
  const zotero = useStore((s) => s.zotero)
  const checking = useStore((s) => s.zoteroChecking)
  const refsOld = useStore((s) => s.refsOld)
  const dialog = useStore((s) => s.references)!
  const words = zoteroWords(zotero, refsOld)
  if (words || !zotero) {
    return (
      <div className="refs-zotero" data-state={refsOld ? 'backend-old' : (zotero?.state ?? 'checking')}>
        <p className="dialog-text">{words ?? (checking ? 'Looking for Zotero…' : 'Zotero has not been asked yet.')}</p>
        {!refsOld && (
          <button className="button" disabled={checking} onClick={() => void tryZoteroAgain()}>
            {checking ? 'Looking…' : 'Try again'}
          </button>
        )}
      </div>
    )
  }
  const link = zotero.link
  const busy = dialog.busy !== null
  const tree = dialog.collectionsOf === link.library && dialog.collections ? collectionTree(dialog.collections) : null
  return (
    <div className="refs-zotero" data-state="ok">
      <p className="dialog-text">
        Zotero {zotero.version} is open
        {zotero.better_bibtex ? `, with Better BibTeX ${zotero.better_bibtex}` : ', without Better BibTeX'}.
      </p>
      <div className="field-row">
        <label className="field-label" htmlFor="refs-library">
          Library
        </label>
        <select
          id="refs-library"
          value={link.library ?? ''}
          disabled={busy}
          onChange={(e) => void linkZotero(e.target.value || null, null)}
        >
          {!link.library && <option value="">Not linked</option>}
          {link.library && !zotero.libraries.some((l) => l.id === link.library) && <option value={link.library}>{link.library} (not on this computer)</option>}
          {zotero.libraries.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
        {link.library && (
          <button className="chip-button" disabled={busy} onClick={() => void linkZotero(null, null)}>
            Unlink
          </button>
        )}
      </div>
      {link.library && (
        <div className="field-row">
          <label className="field-label" htmlFor="refs-collection">
            Collection
          </label>
          <select
            id="refs-collection"
            value={link.collection ?? ''}
            disabled={busy || !tree}
            onChange={(e) => void linkZotero(link.library, e.target.value || null)}
          >
            <option value="">No collection</option>
            {!tree && link.collection && <option value={link.collection}>{link.collection}</option>}
            {tree?.map(({ collection, depth }) => (
              <option key={collection.key} value={collection.key}>
                {' '.repeat(depth)}
                {collection.name} ({collection.items})
              </option>
            ))}
          </select>
        </div>
      )}
      <p className="pick-about refs-about">
        {link.library
          ? `Citation keys are looked for in ${libraryName(zotero, link.library)} first.${link.collection ? ' Refresh also adds the items of the collection the paper lacks.' : ''}`
          : 'Linking a library is optional: without one, every library is searched.'}{' '}
        {zotero.exporter
          ? `The paper’s entries ${link.exporter ? 'are' : 'will be'} written with ${exporterWords(zotero.exporter)}.`
          : ''}
      </p>
    </div>
  )
}

function Refreshed() {
  const result = useStore((s) => s.references?.refreshed)
  if (!result) return null
  return (
    <div className="refs-refreshed" role="status">
      <p className="dialog-text refs-sentence">
        {result.file}: {refreshSentence(result)}.
      </p>
      {result.unknown.length > 0 && (
        <p className="dialog-text">
          Zotero does not have {result.unknown.length === 1 ? 'this key' : 'these keys'}, left as {result.unknown.length === 1 ? 'it is' : 'they are'}:{' '}
          {result.unknown.join(', ')}.
        </p>
      )}
      {result.conflicts.length > 0 && (
        <ul className="check-list">
          {result.conflicts.map((c) => (
            <li key={c.key} className="check fix">
              {c.key}: {c.why}
            </li>
          ))}
        </ul>
      )}
      {result.failed.length > 0 && (
        <ul className="check-list">
          {result.failed.map((f, i) => (
            <li key={i} className="check fix">
              {f.key ?? `${f.library}/${f.item}`}: {f.why}
            </li>
          ))}
        </ul>
      )}
      {result.skipped && <p className="dialog-warning">{result.skipped}</p>}
    </div>
  )
}

/** The paper's references: its .bib files and what is wrong with them, the Zotero library (and
 * collection) it is linked to, and Refresh from Zotero. */
export function ReferencesDialog() {
  const dialog = useStore((s) => s.references)!
  const zotero = useStore((s) => s.zotero)
  const refsOld = useStore((s) => s.refsOld)
  const hasTarget = useStore((s) => !!s.refs?.target)
  const box = useDialogFocus(true)
  useEscape(closeReferences)
  const canRefresh = !refsOld && zotero?.state === 'ok' && hasTarget && dialog.busy === null
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && closeReferences()}>
      <div className="dialog wide" role="dialog" aria-label="References and Zotero" tabIndex={-1} ref={box}>
        <header className="dialog-head">
          <span>References and Zotero</span>
          <span className="spacer" />
          <button className="icon-button" aria-label="Close" onClick={closeReferences}>
            <CloseIcon />
          </button>
        </header>
        <div className="dialog-body">
          <h4 className="dialog-section">The paper’s references</h4>
          {refsOld ? <p className="dialog-text">{zoteroWords(null, true)}</p> : <Files />}
          <h4 className="dialog-section">Zotero</h4>
          <Zotero />
          {dialog.error && (
            <p className="dialog-error" role="alert">
              {dialog.error}
            </p>
          )}
          <Refreshed />
          <p className="pick-about refs-quiet">
            If Better BibTeX already exports to this paper’s .bib file by itself, turn that export off in Zotero: two programs writing one file overwrite
            each other.
          </p>
        </div>
        <footer className="dialog-foot">
          <button className="button" disabled={!canRefresh} title="Bring the paper’s entries up to date with Zotero. Nothing is deleted." onClick={() => void refreshFromZotero()}>
            {dialog.busy === 'refresh' ? 'Refreshing…' : 'Refresh from Zotero'}
          </button>
          <span className="spacer" />
          <button className="button primary" onClick={closeReferences}>
            Done
          </button>
        </footer>
      </div>
    </div>
  )
}

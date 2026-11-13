import { useEffect, useMemo, useRef, useState } from 'react'
import { inPaperAlready, matchReferences, shortCredit, zoteroWords } from '../lib/citations'
import { closeCitePalette, insertRows, rowId, searchZotero, setCiteQuery, togglePicked, tryZoteroAgain, type CiteRow } from '../references'
import { useStore } from '../store'
import { CloseIcon } from './icons'

const PAPER_LIMIT = 8
const ZOTERO_DELAY = 250

function Row({ row, on, picked, onPick }: { row: CiteRow; on: boolean; picked: boolean; onPick: () => void }) {
  const ref = useRef<HTMLLIElement>(null)
  useEffect(() => {
    if (on) ref.current?.scrollIntoView({ block: 'nearest' })
  }, [on])
  const credit = row.kind === 'paper' ? shortCredit(row.entry.authors, row.entry.year) : shortCredit(row.item.creators, row.item.year)
  const title = row.kind === 'paper' ? row.entry.title : row.item.title
  const container = row.kind === 'paper' ? row.entry.container : row.item.container
  const key = row.kind === 'paper' ? row.entry.key : row.item.key
  const group = row.kind === 'zotero' && row.item.library !== 'user' ? row.item.library_name : null
  return (
    <li
      ref={ref}
      role="option"
      aria-selected={on}
      className={'cite-row' + (on ? ' picked' : '') + (picked ? ' chosen' : '')}
      data-kind={row.kind}
      data-key={key ?? ''}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onPick}
    >
      <span className="cite-row-head">
        <span className="cite-credit">{credit || 'No author or year'}</span>
        {group && <span className="cite-library">{group}</span>}
        {picked && <span className="cite-picked-mark">picked</span>}
        <span className="cite-key">{key ?? 'no citation key'}</span>
      </span>
      {title && <span className="cite-title">{title}</span>}
      {container && <span className="cite-container">{container}</span>}
    </li>
  )
}

/** The citation palette: the paper's own references at once, and Zotero's after a pause in typing. Enter
 * puts the highlighted row in (or every picked one, as one citation); Tab picks a row. */
export function CitePalette() {
  const cite = useStore((s) => s.cite)!
  const refs = useStore((s) => s.refs)
  const refsOld = useStore((s) => s.refsOld)
  const refsError = useStore((s) => s.refsError)
  const zotero = useStore((s) => s.zotero)
  const checking = useStore((s) => s.zoteroChecking)
  const [at, setAt] = useState(0)
  const query = cite.query

  // Zotero is asked once typing has paused; an answer to an older query is dropped
  const status = zotero?.state ?? null
  useEffect(() => {
    const timer = setTimeout(() => void searchZotero(query), query.trim() ? ZOTERO_DELAY : 0)
    return () => clearTimeout(timer)
  }, [query, status, refsOld])

  const entries = useMemo(() => refs?.entries ?? [], [refs])
  const paperRows = useMemo<CiteRow[]>(() => matchReferences(entries, query, PAPER_LIMIT).map((entry) => ({ kind: 'paper', entry })), [entries, query])
  const zoteroRows = useMemo<CiteRow[]>(() => {
    if (!query.trim() || cite.zoteroFor !== query) return []
    return cite.zoteroRows.filter((item) => !inPaperAlready(entries, item)).map((item) => ({ kind: 'zotero', item }))
  }, [cite.zoteroRows, cite.zoteroFor, query, entries])
  const rows = useMemo(() => [...paperRows, ...zoteroRows], [paperRows, zoteroRows])
  const current = Math.min(at, Math.max(rows.length - 1, 0))
  const pickedIds = new Set(cite.picked.map(rowId))

  /** Enter: every picked row, or the highlighted one. */
  const insert = (row: CiteRow | undefined): void => {
    if (cite.busy) return
    if (cite.picked.length) void insertRows(cite.picked)
    else if (row) void insertRows([row])
  }
  /** A click: that row, whatever is picked. */
  const insertClicked = (row: CiteRow): void => {
    if (!cite.busy) void insertRows([row])
  }

  const foot = zoteroWords(zotero, refsOld)
  const offline = refsOld || (zotero !== null && zotero.state !== 'ok')
  const zoteroNote = !query.trim()
    ? null
    : offline
      ? null
      : cite.searching || cite.zoteroFor !== query
        ? 'Searching Zotero…'
        : !zoteroRows.length
          ? cite.zoteroRows.length
            ? 'What Zotero has for this is already in the paper.'
            : 'Zotero has nothing for this.'
          : null

  let index = 0
  return (
    <div className="overlay" onMouseDown={() => !cite.busy && closeCitePalette()}>
      <div className="palette cite-palette" role="dialog" aria-label="Insert citation" onMouseDown={(e) => e.stopPropagation()}>
        <input
          autoFocus
          placeholder={refsOld ? 'Search the paper’s references…' : 'Search the paper’s references and Zotero…'}
          value={query}
          aria-busy={cite.busy}
          onChange={(e) => {
            setCiteQuery(e.target.value)
            setAt(0)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault()
              if (!cite.busy) closeCitePalette()
            } else if (e.key === 'Enter') {
              e.preventDefault()
              insert(rows[current])
            } else if (e.key === 'Tab') {
              e.preventDefault()
              if (rows[current]) togglePicked(rows[current])
            } else if (e.key === 'ArrowDown') {
              e.preventDefault()
              setAt(Math.min(current + 1, rows.length - 1))
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              setAt(Math.max(current - 1, 0))
            }
          }}
        />
        {cite.picked.length > 0 && (
          <div className="cite-chips" aria-label="Picked">
            {cite.picked.map((row) => {
              const key = row.kind === 'paper' ? row.entry.key : (row.item.key ?? row.item.title)
              return (
                <span key={rowId(row)} className="chip cite-chip">
                  {key}
                  <button aria-label={`Put back ${key}`} disabled={cite.busy} onClick={() => togglePicked(row)}>
                    <CloseIcon />
                  </button>
                </span>
              )
            })}
            <span className="cite-chips-note">Enter puts these in as one citation.</span>
          </div>
        )}
        <ul role="listbox" aria-label="References">
          <li className="cite-group" role="presentation">
            In this paper
          </li>
          {paperRows.map((row) => {
            const i = index++
            return <Row key={rowId(row)} row={row} on={i === current} picked={pickedIds.has(rowId(row))} onPick={() => insertClicked(row)} />
          })}
          {!paperRows.length && (
            <li className="none" role="presentation">
              {!refs ? (refsOld ? 'The paper’s references cannot be read.' : (refsError ?? 'Reading the paper’s references…')) : !refs.files.length ? 'This paper names no bibliography.' : query.trim() ? 'No reference of the paper matches.' : 'The paper has no references yet.'}
            </li>
          )}
          {query.trim() && !offline && (
            <li className="cite-group" role="presentation">
              In Zotero
            </li>
          )}
          {zoteroRows.map((row) => {
            const i = index++
            return <Row key={rowId(row)} row={row} on={i === current} picked={pickedIds.has(rowId(row))} onPick={() => insertClicked(row)} />
          })}
          {zoteroNote && (
            <li className="none" role="presentation">
              {zoteroNote}
            </li>
          )}
        </ul>
        {cite.busy && (
          <div className="cite-foot" role="status">
            Adding to the paper’s references…
          </div>
        )}
        {cite.errors.length > 0 && (
          <div className="cite-foot cite-errors" role="alert">
            {cite.errors.map((error) => (
              <p key={error}>{error}</p>
            ))}
          </div>
        )}
        {cite.note && <div className="cite-foot">{cite.note}</div>}
        {foot && (
          <div className="cite-foot cite-zotero" data-state={refsOld ? 'backend-old' : (zotero?.state ?? '')}>
            <span>{foot}</span>
            {!refsOld && (
              <button className="link" disabled={checking} onClick={() => void tryZoteroAgain()}>
                {checking ? 'Looking…' : 'Try again'}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

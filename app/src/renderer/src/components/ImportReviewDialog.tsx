import { useEffect, useMemo, useState, type ClipboardEvent, type DragEvent } from 'react'
import type { GoogleStatus, ReviewInspect, ReviewIntakeResult, SentDocs } from '@shared/types'
import { notify, saveAll, setLayout } from '../actions'
import {
  editReviewFields, inspectionSummary, inspectionVersion, intakeNotice, nextReviewRound, reviewFields, reviewInspectPayload,
  reviewIntakePayload, reviewPathText, reviewTarget, splitReviewPaths, type ReviewFields,
} from '../intake'
import { unwrapped } from '../lib/errors'
import { signIn } from '../reply'
import { loadReviews, navigateToComment } from '../reviews'
import { get, set, useStore } from '../store'
import { useDialogFocus } from './dialogFocus'
import { CloseIcon } from './icons'

const api = window.api

function message(error: unknown): string {
  return unwrapped(error instanceof Error ? error.message : String(error)).replace(/^error: /, '')
}

function Form({ open, importing, setImporting }: { open: boolean; importing: boolean; setImporting: (v: boolean) => void }) {
  const rounds = useStore((s) => s.rounds)
  const repo = useStore((s) => s.info?.repo)
  const reviewsDir = useStore((s) => s.info?.reviews_dir ?? 'reviews')
  const [sourcePath, setSourcePath] = useState('')
  const [checked, setChecked] = useState<{ input: string; result?: ReviewInspect; error?: string } | null>(null)
  const [edits, setEdits] = useState<Partial<ReviewFields>>(() => {
    const person = get().importReviewer
    return person ? { coauthor: person.initials, initials: person.initials, reviewer: person.name } : {}
  })
  const preset = useStore(s => s.importReviewer)
  const [dragging, setDragging] = useState(false)
  const [force, setForce] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const box = useDialogFocus(open)
  const [sourceKind, setSourceKind] = useState('file')
  const [sent, setSent] = useState<SentDocs[] | null>(null)
  const [person, setPerson] = useState('')
  const [version, setVersion] = useState('')
  const google = useStore((s) => s.google)
  const googleBusy = useStore((s) => s.googleBusy)
  const people = new Map(sent?.map((entry) => [entry.initials, entry.name]))
  if (preset && !people.has(preset.initials)) people.set(preset.initials, preset.name)
  const options = sent?.filter((entry) => entry.initials === person)
  const selected = options?.find((entry) => entry.send === version) ?? options?.[0]
  const docs = sourceKind === 'docs'
  useEffect(() => {
    if (!docs) return
    let active = true
    Promise.all([api.backendCall<SentDocs[]>('review.gdocs'), api.backendCall<GoogleStatus>('google.status')])
      .then(([entries, status]) => {
        if (!active) return
        setSent(entries)
        setPerson(preset?.initials ?? entries[0]?.initials ?? '')
        set({ google: status })
      }).catch((e) => { if (active) setError(message(e)) })
    return () => { active = false }
  }, [docs])
  const paths = useMemo(() => splitReviewPaths(sourcePath), [sourcePath])

  const current = checked?.input === sourcePath ? checked : null
  const inspection = current?.result
  const fields = inspection && reviewFields(inspection, edits)
  const target = inspection && fields && reviewTarget(inspection, fields, rounds)
  const canImport = docs ? selected && google?.signed_in : !!inspection?.annotations && target?.valid && (!target.exists || force)

  useEffect(() => {
    if (!paths.length) return
    let active = true
    const timer = setTimeout(async () => {
      try {
        const result = await api.backendCall<ReviewInspect>('review.inspect', reviewInspectPayload(paths))
        if (active) setChecked({ input: sourcePath, result })
      } catch (e) {
        if (active) setChecked({ input: sourcePath, error: message(e) })
      }
    }, 180)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [paths, sourcePath])

  function close(): void {
    set({ importReviewOpen: false, importReviewer: null })
  }

  function setSource(value: string): void {
    setError(null)
    setForce(false)
    if (value !== sourcePath) setChecked(null)
    setSourcePath(value)
  }

  async function choose(): Promise<void> {
    try {
      const files = await api.pickReviewFiles()
      if (files?.length) setSource(reviewPathText(files))
    } catch (e) {
      setError(message(e))
    }
  }

  function receiveFiles(files: FileList): boolean {
    const paths = Array.from(files, (file) => api.filePath(file)).filter(Boolean)
    if (!paths.length) return false
    setSource(reviewPathText(paths))
    return true
  }

  function drop(e: DragEvent): void {
    e.preventDefault()
    setDragging(false)
    if (importing) return
    if (!receiveFiles(e.dataTransfer.files)) {
      const text = e.dataTransfer.getData('text/plain')
      if (text.trim()) setSource(reviewPathText(splitReviewPaths(text)))
      else setError('Choose a PDF or Word file from your computer.')
    }
  }

  function paste(e: ClipboardEvent<HTMLInputElement>): void {
    if (receiveFiles(e.clipboardData.files)) {
      e.preventDefault()
      return
    }
    const text = e.clipboardData.getData('text/plain')
    if (/[\r\n]/.test(text)) {
      e.preventDefault()
      setSource(reviewPathText(splitReviewPaths(text)))
    }
  }

  function edit(key: keyof ReviewFields, value: string): void {
    if (!inspection) return
    setForce(false)
    setError(null)
    setEdits((before) => editReviewFields(inspection, before, key, value))
  }

  async function run(): Promise<void> {
    if (importing || !canImport) return
    setImporting(true)
    setError(null)
    const samePaper = () => get().phase === 'ready' && get().info?.repo === repo
    try {
      if (!(await saveAll())) {
        setError('Save your edits before importing the review.')
        return
      }
      if (!samePaper()) return
      let result: ReviewIntakeResult
      if (docs && selected) {
        const answer = await api.backendTry<ReviewIntakeResult>('review.intake_gdocs', { initials: person, send: selected.send })
        if (!answer.ok) {
          if (answer.kind === 'sign-in' && google) {
            set({ google: { ...google, signed_in: false } })
            throw new Error('Sign in to Google again, then import this version.')
          }
          if (answer.kind === 'offline') throw new Error('Could not reach Google. Check your connection, then import again.')
          throw new Error(answer.message)
        }
        result = answer.result
      } else if (inspection && fields && target) {
        result = await api.backendCall<ReviewIntakeResult>('review.intake', reviewIntakePayload(inspection, fields, target.round, force))
      } else return
      if (!samePaper()) return
      set({ importReviewOpen: false, importReviewer: null })
      await loadReviews(result.prefix)
      if (!samePaper()) return
      setLayout({ marginOpen: true })
      set({ commentFilter: { round: result.prefix, status: 'all' } })
      const first = get().comments.find((c) => c.round === result.prefix)
      if (first) await navigateToComment(first.id)
      notify(intakeNotice(result), 'info')
    } catch (e) {
      if (samePaper()) { setError(message(e)); notify(message(e)) }
    } finally {
      setImporting(false)
    }
  }

  if (!open) return null
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="dialog wide import-review" role="dialog" aria-modal="true" aria-label="Import review" tabIndex={-1} ref={box}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation()
            close()
          }
        }}>
        <header className="dialog-head">
          <span>Import Review</span>
          <span className="spacer" />
          <button className="icon-button" aria-label="Close" onClick={close}><CloseIcon /></button>
        </header>
        <form onSubmit={(e) => { e.preventDefault(); void run() }}>
          <fieldset className="dialog-body import-review-form" disabled={importing}>
            <label className="np-field"><span className="np-label">Source</span>
              <select aria-label="Source" className="np-input" value={sourceKind} onChange={(e) => { setSourceKind(e.target.value); setError(null) }}>
                <option value="file">PDF or Word</option><option value="docs">Google Docs</option>
              </select>
            </label>
            {docs ? <>
              {sent === null && !error && <p role="status">Reading send records…</p>}
              {sent?.length === 0 && <p className="np-hint">No Google Docs have been sent from this paper.</p>}
              {!!sent?.length && <>
                <label className="np-field"><span className="np-label">Coauthor</span>
                  <select aria-label="Coauthor" className="np-input" value={person} onChange={(e) => { setPerson(e.target.value); setVersion('') }}>
                    {Array.from(people, ([initials, name]) => <option key={initials} value={initials}>{name} ({initials})</option>)}
                  </select>
                </label>
              </>}
              {!!sent?.length && !selected && <p className="np-hint">No Google Docs have been sent to this coauthor.</p>}
              {selected && <>
                <label className="np-field"><span className="np-label">Sent version</span>
                  <select aria-label="Sent version" className="np-input" value={selected.send} onChange={(e) => setVersion(e.target.value)}>
                    {options?.map((r) => <option key={r.send}>{r.send}</option>)}
                  </select>
                </label>
                <ul>{selected.documents.map((doc) => <li key={doc}>{doc}</li>)}</ul>
                {google && !google.signed_in && (google.installed
                  ? <button type="button" className="button" disabled={googleBusy} onClick={() => { setError(null); void signIn(setError) }}>{googleBusy ? 'Signing in…' : 'Sign in to Google…'}</button>
                  : <p className="np-error">Choose a backend with Google support in Setup.</p>)}
              </>}
              {selected && <p className="np-hint">Import as {person}{nextReviewRound(person, rounds)}.</p>}
              {error && <p className="np-error" role="alert">{error}</p>}
            </> : <>
              {preset && !inspection && <strong>Comments from {preset.name} ({preset.initials})</strong>}
              <div className={'review-dropzone' + (dragging ? ' dragging' : '')} onDrop={drop}
                onDragOver={(e) => { e.preventDefault(); if (!importing) setDragging(true) }}
                onDragLeave={(e) => {
                  if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setDragging(false)
                }}>
                <button type="button" className="button" onClick={() => void choose()}>Choose PDF or Word file…</button>
                <label className="np-field">
                  <span className="np-label">Drop files here or paste their paths</span>
                  <input className="np-input" name="sourcePath" value={sourcePath} spellCheck={false} onChange={(e) => setSource(e.target.value)} onPaste={paste} />
                </label>
              </div>
              <p className="np-hint">The original file is left untouched. Scriptorium copies it into {reviewsDir}/.</p>
              {paths.length > 0 && !current && <p className="np-hint" role="status">Checking review files…</p>}
              {(current?.error || error) && <p className="np-error" role="alert">{error ?? current?.error}</p>}
              {inspection && fields && target && (
                <>
                  <div className="review-summary" role="status">
                    <strong>{inspectionSummary(inspection)}</strong>
                    <span>{inspectionVersion(inspection)}</span>
                    {inspection.authors.length > 0 && <span>Annotation authors: {inspection.authors.join(', ')}</span>}
                    {inspection.annotations === 0 && <span className="np-error">No {inspection.source === 'pdf' ? 'annotations' : 'comments or tracked changes'} found.</span>}
                  </div>
                  <label className="np-field">
                    <span className="np-label">Coauthor</span>
                    <select className="np-input" name="coauthor" value={fields.coauthor} onChange={(e) => edit('coauthor', e.target.value)}>
                      <option value="">Someone else</option>
                      {inspection.coauthors.map((person) => <option key={person.initials} value={person.initials}>{person.name} ({person.initials})</option>)}
                    </select>
                  </label>
                  <div className="review-fields">
                    <label className="np-field">
                      <span className="np-label">Reviewer</span>
                      <input className="np-input" name="reviewer" value={fields.reviewer} onChange={(e) => edit('reviewer', e.target.value)} required />
                    </label>
                    <label className="np-field">
                      <span className="np-label">Initials</span>
                      <input className="np-input" name="initials" value={fields.initials} onChange={(e) => edit('initials', e.target.value)} required />
                    </label>
                    <label className="np-field">
                      <span className="np-label">Round</span>
                      <input className="np-input" name="round" type="number" min="1" value={edits.round ?? String(target.defaultRound)} placeholder={String(target.defaultRound)} onChange={(e) => edit('round', e.target.value)} />
                    </label>
                  </div>
                  {target.valid && <p className="review-target" aria-live="polite"><strong>{target.prefix}</strong> · {reviewsDir}/{target.folder}</p>}
                  {target.exists && (
                    <label className="np-field">
                      <span className="np-check">
                        <input type="checkbox" name="force" checked={force} onChange={(e) => setForce(e.target.checked)} />
                        Rebuild existing round
                      </span>
                      <span className="np-hint">This replaces the comments, statuses, and responses in the existing round.</span>
                    </label>
                  )}
                </>
              )}
            </>}
          </fieldset>
          <footer className="dialog-foot">
            <span className="spacer" />
            <button type="button" className="button" onClick={close}>{importing ? 'Hide' : 'Cancel'}</button>
            <button type="submit" className="button primary" disabled={!canImport || importing}>{importing ? 'Importing…' : 'Import'}</button>
          </footer>
        </form>
      </div>
    </div>
  )
}

export function ImportReviewDialog() {
  const open = useStore((s) => s.importReviewOpen)
  const [importing, setImporting] = useState(false)
  return open || importing ? <Form open={open} importing={importing} setImporting={setImporting} /> : null
}

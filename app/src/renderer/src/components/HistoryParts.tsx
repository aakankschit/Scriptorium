/** The pieces of the window that show the paper's history: what a turn changed, what was
 * changed for a comment and whether it stands, the passages comments share, and the dialogs
 * that ask before anything is taken back or tied to a comment. */

import { assistantMayRead, commentLabel } from '../lib/issues'
import { useEffect, useLayoutEffect, useState } from 'react'
import type { HistoryFile, LocatedChange, ReviewComment, TurnDone } from '@shared/types'
import { openFile } from '../actions'
import {
  cancelApplied,
  cancelUndo,
  compareWith,
  confirmUndo,
  endCompare,
  forgetChange,
  noteFor,
  pickCandidate,
  planUndo,
  restoreFile,
  reviewTurn,
  showChanges,
  visitChange,
} from '../history'
import { askToFixChecks, draftWithAssistant } from '../chat'
import { currentAssistant } from '../lib/assistants'
import { checkBadges } from '../lib/workflow'
import { applyChosen, revealComment, updateComment } from '../reviews'
import { allFiles, get, set, useStore } from '../store'
import { editor } from '../editor/controller'
import { useDialogFocus } from './dialogFocus'
import { CompareOtherButton } from './VersionParts'
import { diffSince, openSave, showLayers } from '../versions'
import { CloseIcon } from './icons'

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`
}

function useEscape(open: boolean, close: () => void): void {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault()
        close()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, close])
}

/** Words taken out and words put in. */
export function Change({ old, now }: { old: string; now: string }) {
  return (
    <span className="change">
      {old && <del>{old}</del>}
      {old && now ? ' ' : ''}
      {now && <ins>{now}</ins>}
    </span>
  )
}

function FileLine({ file }: { file: HistoryFile }) {
  const known = useStore((s) => allFiles(s.info).includes(file.path))
  const what = file.state === 'added' ? 'new' : file.state === 'deleted' ? 'deleted' : null
  return (
    <div className="hist-file">
      {known && file.state !== 'deleted' ? (
        <button className="link" onClick={() => void openFile(file.path)}>
          {file.path}
        </button>
      ) : (
        <span>{file.path}</span>
      )}
      <span className="diff-count">
        {what ? what + ' · ' : ''}
        {file.binary ? 'not text' : `+${file.added ?? 0} −${file.deleted ?? 0}`}
      </span>
    </div>
  )
}

// ---------------------------------------------------------------------------
// In the chat
// ---------------------------------------------------------------------------

function TurnChecks({ turnId }: { turnId: string }) {
  const report = useStore((s) => s.turnChecks[turnId])
  const [expanded, setExpanded] = useState(false)
  if (!report) return null
  const badges = checkBadges(report)
  return (
    <div className="turn-checks" role="region" aria-label="Writing checks">
      <div className="turn-checks-head">
        <span className="turn-checks-label">Checks:</span>
        {badges.map((b) => (
          <span key={b.check} className={'check-pill ' + (b.ok ? 'ok' : 'warn')}>
            {b.ok ? `✓ ${b.label}` : `${b.count} ${b.label}`}
          </span>
        ))}
        <span className="spacer" />
        {!report.ok && (
          <>
            <button className="link" onClick={() => setExpanded(!expanded)}>
              {expanded ? 'Hide' : 'Details'}
            </button>
            <button className="chip-button" onClick={() => askToFixChecks(report)}>
              Ask agent to fix
            </button>
          </>
        )}
      </div>
      {expanded && !report.ok && (
        <ul className="turn-checks-list">
          {report.findings.map((f, i) => (
            <li key={`${f.file}:${f.line}:${f.check}:${i}`}>
              <button className="link" onClick={() => void openFile(f.file, f.line)}>
                {f.file}:{f.line}
              </button>{' '}
              <span>{f.message}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function PdfDiffButton({ rev, label }: { rev: string; label: string }) {
  const busy = useStore((s) => s.pdfDiff?.status === 'building')
  return (
    <button className="chip-button" disabled={busy} title="Save open edits and preview changes in the rendered paper"
      onClick={() => void diffSince(rev, label)}>PDF diff</button>
  )
}

/** Under a turn of the assistant's that changed files: which, and the ways to look at it or take it back. */
export function TurnCard({ turn, undone }: { turn: TurnDone; undone: string[] | null }) {
  const comparing = useStore((s) => s.compare?.rev === turn.before)
  const all = undone !== null && turn.files.every((f) => undone.includes(f.path))
  return (
    <div className="turn-card" role="group" aria-label="What this turn changed">
      <div className="turn-head">
        <span>Changed {count(turn.files.length, 'file')}</span>
        {turn.comment && turn.recorded > 0 && (
          <button className="link" title="Recorded as the change made for this comment" onClick={() => void revealComment(turn.comment!)}>
            for {commentLabel(turn.comment)}
          </button>
        )}
        <span className="spacer" />
        {!all && (
          <>
            <button
              className="chip-button"
              title="Show each file compared with how it was before this turn"
              onClick={() => (comparing ? endCompare() : void reviewTurn(turn))}
            >
              {comparing ? 'Stop comparing' : 'Review'}
            </button>
            <PdfDiffButton rev={turn.before} label={`Before the edit to ${turn.files[0]?.path ?? 'the paper'}`} />
            <button className="chip-button" title="Put the files back as they were before this turn" onClick={() => void planUndo(turn)}>
              Undo
            </button>
          </>
        )}
      </div>
      {turn.files.map((file) => (
        <FileLine key={file.path} file={file} />
      ))}
      <TurnChecks turnId={turn.turn} />
      <TouchedWarning askId={'turn' + turn.turn} done />
      {undone !== null && undone.length > 0 && <div className="turn-undone">Taken back: {undone.join(', ')}</div>}
      {!!turn.skipped?.length && (
        <div className="turn-undone" title="Files over 50 MB that are not in Git LFS are left out of checkpoints">
          Too large to be recorded, so not undoable: {turn.skipped.join(', ')}
        </div>
      )}
    </div>
  )
}

/** On an edit that is waiting: the comments whose changes it would rewrite. It informs; the choice is the author's. */
export function TouchedWarning({ askId, done = false }: { askId: string; done?: boolean }) {
  const touched = useStore((s) => s.touched[askId])
  if (!touched?.length) return null
  return (
    <div className="touched" role="note">
      {touched.map((t) => (
        <div key={t.id} className="touched-row">
          <div>
            {done ? 'This turn rewrote text that was changed for' : 'This rewrites text that was changed for'}{' '}
            <button className="card-id" onClick={() => void revealComment(t.id)}>
              {commentLabel(t.id)}
            </button>
            : <Change old={t.old} now={t.new} />
          </div>
          {t.response && <div className="touched-response">Your response there: “{t.response}”</div>}
          <div className="touched-actions">
            <button className="link" title={`Open ${commentLabel(t.id)} again, to look at its response once this edit is in`} onClick={() => void updateComment(t.id, { status: 'open' })}>
              reopen {commentLabel(t.id)}
            </button>
          </div>
        </div>
      ))}
    </div>
  )
}

/** Before a turn is taken back: what happens to each file. */
export function UndoDialog() {
  const state = useStore((s) => s.undoing)
  const box = useDialogFocus(!!state)
  useEscape(!!state, cancelUndo)
  if (!state) return null
  const { plan, busy } = state
  const nothing = plan.reverted.length === 0
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && cancelUndo()}>
      <div className="dialog" role="dialog" aria-label="Undo this turn" tabIndex={-1} ref={box}>
        <header className="dialog-head">
          <span>Undo This Turn</span>
          <span className="spacer" />
          <button className="icon-button" aria-label="Close" onClick={cancelUndo}>
            <CloseIcon />
          </button>
        </header>
        <div className="dialog-body hist-body">
          {plan.reverted.length > 0 && (
            <section>
              <div className="field-label">Put back as before the turn</div>
              {plan.reverted.map((path) => (
                <div key={path} className="hist-file">
                  {path}
                </div>
              ))}
              <p className="np-hint">Everything that changed in these files while the turn ran goes back, your own saves in that time included.</p>
            </section>
          )}
          {plan.conflicts.length > 0 && (
            <section>
              <div className="field-label">Left as they are: changed again since the turn</div>
              {plan.conflicts.map((path) => (
                <div key={path} className="hist-file">
                  {path}
                </div>
              ))}
              <p className="np-hint">Use Review to see what the turn changed in them, and put back the parts you want.</p>
            </section>
          )}
          {plan.already.length > 0 && <p className="np-hint">Already as before: {plan.already.join(', ')}.</p>}
          {plan.protected.length > 0 && (
            <p className="np-hint">
              The review ledger is not rolled back: responses and statuses written during the turn stay. Changes the turn recorded for a comment are dropped.
            </p>
          )}
          {nothing && plan.conflicts.length === 0 && <p>There is nothing to take back: the files are already as they were before the turn.</p>}
        </div>
        <footer className="dialog-foot">
          <span className="np-hint">The paper as it is now is kept in a checkpoint first.</span>
          <span className="spacer" />
          <button className="button" onClick={cancelUndo}>
            Cancel
          </button>
          <button className="button primary" disabled={busy || nothing} onClick={() => void confirmUndo()}>
            {plan.reverted.length ? `Put Back ${count(plan.reverted.length, 'File')}` : 'Undo'}
          </button>
        </footer>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// On a comment
// ---------------------------------------------------------------------------

function standing(state: string, by: string | null): { label: string; tone: 'ok' | 'warn' } {
  if (state === 'stands') return { label: 'Stands', tone: 'ok' }
  if (state === 'gone') return { label: by ? `Replaced for ${by}` : 'No longer in the text', tone: 'warn' }
  return { label: by ? `Edited later for ${by}` : 'Edited later', tone: 'warn' }
}

function editAddress(r: LocatedChange): string {
  if (!r.line) return r.file
  const last = r.end_line && r.end_line > r.line ? '–' + r.end_line : ''
  return r.file + ':' + r.line + last
}

function canVisit(r: LocatedChange, files: string[]): boolean {
  return r.state !== 'gone' && r.state !== 'revised' && r.line !== null && files.includes(r.file)
}

/** Stay with the review thread while inspecting changes in other sections. */
export function EditNavigator() {
  const visit = useStore((s) => s.editVisit)
  const records = useStore((s) => visit && s.changeStates[visit.comment]?.records)
  const info = useStore((s) => s.info)
  const change = visit?.change
  const entry = records?.find((r) => r.id === change?.id)
  useLayoutEffect(() => {
    if (!visit || !change) return
    if (!entry || change.from === null || change.to === null) {
      set({ editVisit: null })
      return
    }
    editor.inspect(change.file, { from: change.from, to: change.to })
    return () => editor.inspect(change.file, null)
  }, [visit, change, entry?.id])
  if (!visit || !change || !records || !entry) return null
  const files = allFiles(info)
  const available = records.filter((r) => canVisit(r, files))
  const index = available.indexOf(entry)
  const label = commentLabel(visit.comment)
  const step = (by: number) => void visitChange(visit.comment, available[index + by])
  return (
    <section className="edit-navigator" aria-label={'Edits for ' + label}>
      <div className="edit-navigation">
        <button className="link" onClick={() => void revealComment(visit.comment)}>Back to {label}</button>
        <span className="spacer" />
        {index >= 0 && available.length > 1 && <>
          <button className="chip-button" aria-label="Previous edit" disabled={!index} onClick={() => step(-1)}>Previous</button>
          <span aria-live="polite">{index + 1} of {available.length}</span>
          <button className="chip-button" aria-label="Next edit" disabled={index + 1 >= available.length} onClick={() => step(1)}>Next</button>
        </>}
        <button className="icon-button" aria-label="Close edit navigation" onClick={() => set({ editVisit: null })}><CloseIcon /></button>
      </div>
      <div className="edit-address">{editAddress(change)}
        {change.state === 'edited' ? ' · Edited later, showing the nearby line' : !change.new ? ' · Deletion' : ''}
      </div>
      <div className="edit-comparison"><Change old={change.old} now={change.new} /></div>
    </section>
  )
}

/** A comment's own change: what was taken out and put in for it, and whether that still stands. */
export function CommentChanges({ comment }: { comment: ReviewComment }) {
  const state = useStore((s) => s.changeStates[comment.id])
  const info = useStore((s) => s.info)
  if (!state) return null
  const files = allFiles(info)
  const shown = state.records.filter((r) => r.state !== 'revised')
  if (!shown.length) return null
  return (
    <div className="card-changes" aria-label={`What was changed for ${commentLabel(comment.id)}`}>
      <strong className="edit-count">Edits for {commentLabel(comment.id)} · {shown.length}</strong>
      {shown.map((r) => {
        const s = standing(r.state, r.replaced_by)
        return (
          <div key={r.id} className="card-changed">
            <div className="card-changed-head">
              <span className="standing" data-tone={s.tone}>
                {s.label}
              </span>
              {r.replaced_by && (
                <button className="link" title={`Show ${r.replaced_by}`} onClick={() => void revealComment(r.replaced_by!)}>
                  show {r.replaced_by}
                </button>
              )}
              {r.state !== 'stands' && comment.status !== 'open' && (
                <button className="link" title="Its change no longer stands as made: open the comment again, to decide what to do" onClick={() => void updateComment(comment.id, { status: 'open' })}>
                  reopen
                </button>
              )}
            </div>
            {canVisit(r, files) ? (
              <button className="link edit-jump" title="Show this edit in the manuscript"
                onClick={() => void visitChange(comment.id, r)}>{editAddress(r)}</button>
            ) : <div className="edit-unavailable">{r.file} · Location unavailable</div>}
            <Change old={r.old} now={r.new} />
            <div className="card-changed-foot">
              {r.by === 'hand' ? 'by hand' : 'by ' + r.by}
              {' · '}
              <button className="link" title="This passage as it read before each change made to it, whichever comment it was for" onClick={() => void showLayers(comment.id, r.id)}>
                layers
              </button>
              {' · '}
              <button
                className="link quiet"
                title="This change was not made for this comment: take it off the card. The text is not touched."
                onClick={() => void forgetChange(comment.id, r.id)}
              >
                not for this comment
              </button>
            </div>
          </div>
        )
      })}
    </div>
  )
}

/** In the collapsed card and the lists: a mark that the comment's change no longer stands as made. */
export function StandingBadge({ id }: { id: string }) {
  const state = useStore((s) => s.changeStates[id])
  if (!state || state.state === 'stands') return null
  const s = standing(state.state, state.by[0] ?? null)
  return (
    <span className="standing" data-tone={s.tone} title="The change made for this comment has been changed again since">
      {s.label}
    </span>
  )
}

/** In the Reply tab, on a row whose change no longer stands: the response may describe text that is
 * not there. A sentence saying so can be added to the response, which is what the Google Doc is built from. */
export function ReplyFlag({ comment }: { comment: ReviewComment }) {
  const state = useStore((s) => s.changeStates[comment.id])
  const [busy, setBusy] = useState(false)
  if (!state || state.state === 'stands') return null
  const s = standing(state.state, state.by[0] ?? null)
  const add = async (): Promise<void> => {
    setBusy(true)
    const note = await noteFor(comment.id)
    const now = get().comments.find((c) => c.id === comment.id)?.response ?? ''
    if (note && !now.includes(note)) await updateComment(comment.id, { response: (now.trim() + ' ' + note).trim() })
    setBusy(false)
  }
  return (
    <div className="reply-flag" role="note">
      <span className="standing" data-tone={s.tone}>
        {s.label}
      </span>
      <span>The change this response describes has been revised since. Check that the response still holds.</span>
      {state.by.map((id) => (
        <button key={id} className="link" onClick={() => void revealComment(id)}>
          show {id}
        </button>
      ))}
      <button className="link" title="This passage as it read before each change made to it" onClick={() => void showLayers(comment.id)}>
        show layers
      </button>
      {assistantMayRead(comment) && (
        <button className="chip-button" title="Ask the assistant for a response that fits the text as it is now" onClick={() => draftWithAssistant(comment.id)}>
          Draft a new response
        </button>
      )}
      {!/revised again later/.test(comment.response ?? '') && (
        <button className="chip-button" disabled={busy} title="Add a sentence saying the passage was revised again, and for which comment. You can edit it." onClick={() => void add()}>
          Add a note to the response
        </button>
      )}
    </div>
  )
}

/** Marking a comment applied: which of the changes not yet tied to a comment were made for it. */
export function AppliedDialog() {
  const state = useStore((s) => s.applying)
  const box = useDialogFocus(!!state)
  useEscape(!!state, cancelApplied)
  if (!state) return null
  const picked = state.candidates.filter((c) => state.picked[c.key]).length
  const left = state.candidates.length - picked
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && cancelApplied()}>
      <div className="dialog wide" role="dialog" aria-label={`What was changed for ${commentLabel(state.comment)}`} tabIndex={-1} ref={box}>
        <header className="dialog-head">
          <span>What did you change for {commentLabel(state.comment)}?</span>
          <span className="spacer" />
          <button className="icon-button" aria-label="Close" onClick={cancelApplied}>
            <CloseIcon />
          </button>
        </header>
        <div className="dialog-body hist-body">
          <p className="np-hint">
            These changes are not tied to a comment yet. Tick the ones made for {commentLabel(state.comment)}: they are kept with it, so that a later change to the same words shows as
            replacing them.
          </p>
          {state.candidates.map((c) => (
            <label key={c.key} className="candidate">
              <input type="checkbox" checked={!!state.picked[c.key]} onChange={(e) => pickCandidate(c.key, e.target.checked)} />
              <span className="candidate-body">
                <Change old={c.old} now={c.new} />
                <span className="candidate-where">
                  {c.file}:{c.line}
                  {c.near ? ' · in this comment’s paragraph' : ''}
                  {c.touches.length ? ` · over the change made for ${c.touches.map(commentLabel).join(', ')}` : ''}
                </span>
              </span>
            </label>
          ))}
        </div>
        <footer className="dialog-foot">
          <button className="button" disabled={state.busy} title="Mark the comment applied, and do not offer the unticked changes again" onClick={() => void applyChosen('dismiss')}>
            Applied, and Forget the Rest
          </button>
          <span className="spacer" />
          <button className="button" onClick={cancelApplied}>
            Cancel
          </button>
          <button className="button primary" disabled={state.busy} onClick={() => void applyChosen()}>
            {picked ? `Applied, with ${count(picked, 'Change')}` : 'Applied, with None'}
          </button>
        </footer>
        {left > 0 && picked > 0 && <div className="dialog-note">The {count(left, 'change')} left unticked will be offered with the next comment.</div>}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Overlaps: the passages more than one comment has to do with
// ---------------------------------------------------------------------------

export function Overlaps() {
  const overlaps = useStore((s) => s.overlaps)
  const round = useStore((s) => s.commentFilter.round)
  const comments = useStore((s) => s.comments)
  const shown = round ? overlaps.filter((o) => o.comments.some((id) => comments.find((c) => c.id === id)?.round === round)) : overlaps
  if (!shown.length) return null
  return (
    <div className="overlaps" aria-label="Overlaps">
      <div className="overlaps-head">Overlaps</div>
      {shown.map((o, i) => (
        <button
          key={i}
          className="overlap-row"
          data-kind={o.kind}
          title={
            (o.kind === 'replaced'
              ? `The change made for ${o.replaced} was changed again for ${o.by}`
              : o.kind === 'together'
                ? 'The changes made for these comments both stand in one paragraph'
                : 'Triage linked these comments as conflicting') + (o.text ? `: “${o.text}”` : '')
          }
          onClick={() => void revealComment(o.kind === 'replaced' && o.replaced ? o.replaced : o.comments[0])}
        >
          <span className="overlap-ids">{o.kind === 'replaced' ? `${o.replaced} → ${o.by}` : o.comments.join(', ')}</span>
          <span className="overlap-what">
            {o.kind === 'replaced' ? 'replaced' : o.kind === 'together' ? 'both stand' : 'conflict (triage)'}
          </span>
        </button>
      ))}
    </div>
  )
}

// ---------------------------------------------------------------------------
// In the editor and the status bar
// ---------------------------------------------------------------------------

/** Over the editor while its files are compared with another version. */
export function CompareBanner({ path }: { path: string }) {
  const compare = useStore((s) => s.compare)
  const [sure, setSure] = useState(false)
  useEffect(() => setSure(false), [path, compare?.rev])
  if (!compare) return null
  return (
    <div className="banner compare" role="status">
      <span title="What was there is shown struck above what replaced it. Put back returns one change.">
        Compared with <b>{compare.label}</b>
      </span>
      {sure ? (
        <>
          <button onClick={() => (setSure(false), void restoreFile(path, compare.rev, compare.label))}>Yes, restore the whole file</button>
          <button onClick={() => setSure(false)}>No</button>
        </>
      ) : (
        <button title={`Put this whole file back as it was at ${compare.label}. The paper as it is now is kept in a checkpoint first.`} onClick={() => setSure(true)}>
          Restore this file…
        </button>
      )}
      <PdfDiffButton rev={compare.rev} label={compare.label} />
      <CompareOtherButton />
      <button onClick={endCompare}>Stop comparing</button>
    </div>
  )
}

/** In the status bar: how many files have changed since the last version. */
export function HistoryStatusItem() {
  const history = useStore((s) => s.history)
  if (!history) return null
  if (!history.ok) {
    return (
      <span className="status-item" title={history.why ?? ''}>
        History off
      </span>
    )
  }
  const n = history.changed.length
  return (
    <button className="status-item status-button" data-item="changes" title="What has changed since the last version" onClick={() => showChanges(true)}>
      {n ? `${count(n, 'file')} changed` : 'No changes'}
    </button>
  )
}

/** The files that differ from the last commit, each to open, compare or restore. */
export function ChangesDialog() {
  const open = useStore((s) => s.changesOpen)
  const history = useStore((s) => s.history)
  const comparing = useStore((s) => s.compare?.rev === 'HEAD')
  const who = useStore((s) => currentAssistant(s.assist)?.name ?? 'the assistant')
  const turns = useStore((s) => s.turns)
  const box = useDialogFocus(open)
  const close = (): void => showChanges(false)
  useEscape(open, close)
  if (!open || !history) return null
  const head = history.head
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="dialog wide" role="dialog" aria-label="Changes" tabIndex={-1} ref={box}>
        <header className="dialog-head">
          <span>Changes</span>
          <span className="spacer" />
          <button className="icon-button" aria-label="Close" onClick={close}>
            <CloseIcon />
          </button>
        </header>
        <div className="dialog-body hist-body">
          <p className="np-hint">
            {head
              ? `Since the last version${history.branch ? ' on ' + history.branch : ''}: “${head.subject}” (${head.short}, ${head.time.slice(0, 10)}).`
              : 'This paper has no version yet: every file counts as new.'}
          </p>
          {history.changed.length === 0 && <p>Nothing has changed.</p>}
          {history.changed.map((file) => (
            <FileLine key={file.path} file={file} />
          ))}
          <div className="field-label">The assistant’s latest turns</div>
          {turns.length === 0 && <p className="np-hint">No turn has changed a file yet.</p>}
          {turns.map((turn) => (
            <div key={turn.turn} className="turn-row">
              <span className="turn-row-what">
                {count(turn.files.length, 'file')}
                {turn.comment ? ` · for ${turn.comment}` : ''} · {turn.files.map((f) => f.path).join(', ')}
              </span>
              <button className="chip-button" onClick={() => (close(), void reviewTurn(turn))}>
                Review
              </button>
              <button className="chip-button" onClick={() => (close(), void planUndo(turn))}>
                Undo
              </button>
            </div>
          ))}
          <p className="np-hint">
            The paper is recorded before and after each of {who}’s turns, without touching your branch, staged files or stash, so a turn can be taken back after its
            chat is gone.
          </p>
        </div>
        <footer className="dialog-foot">
          <span className="spacer" />
          {head && (
            <button
              className="button"
              onClick={() => {
                if (comparing) endCompare()
                else void compareWith('HEAD', 'the last version')
                close()
              }}
            >
              {comparing ? 'Stop Comparing' : 'Compare with the Last Version'}
            </button>
          )}
          {history.changed.length > 0 && (
            <button className="button" onClick={() => (close(), void openSave())}>
              Save a Version…
            </button>
          )}
          <button className="button primary" onClick={close}>
            Done
          </button>
        </footer>
      </div>
    </div>
  )
}

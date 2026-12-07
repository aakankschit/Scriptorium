import { CommentChanges, StandingBadge } from './HistoryParts'
import { askAssistant, fixWithAssistant } from '../chat'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { COMMENT_STATUSES, type CommentPlace, type ReviewComment } from '@shared/types'
import { editor } from '../editor/controller'
import { openSubmit } from '../issues'
import { assistantMayRead, commentLabel, draftCount, personName, placeDraft } from '../lib/issues'
import { ComposerCard, DraftCard, IssueChange, IssueHead, IssueReplies, IssueTools } from './IssueParts'
import type { ChangeMark } from '../editor/extensions'
import { findNear } from '../lib/versionText'
import { currentAssistant } from '../lib/assistants'
import { layoutCards } from '../lib/marginLayout'
import { commentsIn, cropUrl, removedFrom, revealComment, selectComment, setCommentFilter, updateComment } from '../reviews'
import { useStore } from '../store'
import { ChevronIcon } from './icons'

const GAP = 8
const GUESS = 58 // a collapsed card's height, until it is measured

function Crop({ path, onZoom }: { path: string; onZoom: (url: string) => void }) {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    cropUrl(path).then(
      (u) => live && setUrl(u),
      () => live && setUrl(null),
    )
    return () => {
      live = false
    }
  }, [path])
  if (!url) return null
  return (
    <button className="card-crop" title="The page as the reviewer marked it. Click to enlarge." onClick={() => onZoom(url)}>
      <img src={url} alt="The reviewer's mark on the page" />
    </button>
  )
}

/** The response to a comment, to write: saved on leaving the box. `perLine` is roughly how many letters a line of the box holds. */
export function Response({ comment, perLine = 34 }: { comment: ReviewComment; perLine?: number }) {
  const saved = comment.response ?? ''
  const people = useStore((s) => s.githubPeople)
  const [draft, setDraft] = useState(saved)
  const [editing, setEditing] = useState(false)
  useEffect(() => {
    if (!editing) setDraft(saved)
  }, [saved, editing])
  const commit = (): void => {
    setEditing(false)
    if (draft.trim() !== saved.trim()) void updateComment(comment.id, { response: draft.trim() })
  }
  return (
    <>
    {comment.issue && (
      <label className="card-box-label" htmlFor={`response-${comment.id}`}>
        Your response goes on the issue when you close it. After that, changes are not on GitHub until you post them.
      </label>
    )}
    <textarea
      id={`response-${comment.id}`}
      className="card-response"
      placeholder={comment.issue ? `Your response to ${personName(comment.issue.author, people)}…` : 'Your response to the reviewer…'}
      aria-label={'Response to ' + commentLabel(comment.id)}
      value={draft}
      rows={Math.min(8, Math.max(2, Math.ceil(draft.length / perLine)))}
      onFocus={() => setEditing(true)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) e.currentTarget.blur()
        if (e.key === 'Escape') {
          setDraft(saved)
          setEditing(false)
          e.currentTarget.blur()
        }
      }}
    />
    </>
  )
}

function Links({ comment }: { comment: ReviewComment }) {
  const ids = useStore((s) => s.comments).map((c) => c.id)
  const links = comment.links ?? {}
  const items: { label: string; ref: string }[] = [
    ...(links.duplicate_of ? [{ label: 'Duplicate of', ref: links.duplicate_of }] : []),
    ...(links.repeat_of ? [{ label: 'Repeat of', ref: links.repeat_of }] : []),
    ...(links.related ?? []).map((ref) => ({ label: 'Related', ref })),
    ...(links.conflicts ?? []).map((ref) => ({ label: 'Conflicts with', ref })),
  ]
  if (!items.length) return null
  return (
    <div className="card-links">
      {items.map(({ label, ref }) => (
        <span key={label + ref}>
          {label}{' '}
          {ids.includes(ref) ? (
            <button className="link" onClick={() => void revealComment(ref)}>
              {commentLabel(ref)}
            </button>
          ) : (
            commentLabel(ref)
          )}
        </span>
      ))}
    </div>
  )
}

function Actions({ comment }: { comment: ReviewComment }) {
  const who = useStore((s) => currentAssistant(s.assist)?.name ?? 'Claude')
  const set = (status: string) => () => void updateComment(comment.id, { status })
  return (
    <div className="card-actions">
      {comment.status === 'open' || comment.status === 'partial' || comment.status === 'deferred' ? (
        <>
          <button className="chip-button primary" onClick={set('applied')}>
            Applied
          </button>
          {comment.status !== 'deferred' && (
            <button className="chip-button" onClick={set('deferred')}>
              Defer
            </button>
          )}
          <button className="chip-button" onClick={set('declined')}>
            Decline
          </button>
        </>
      ) : (
        <button className="chip-button" onClick={set('open')}>
          Reopen
        </button>
      )}
      {assistantMayRead(comment) && (
        <button className="chip-button claude" title={`Start a message to ${who} about this comment`} onClick={() => askAssistant(comment.id)}>
          Ask {who}
        </button>
      )}
      {comment.open && assistantMayRead(comment) && (
        <button className="chip-button claude" title={`Hand this comment to ${who} to resolve. Its edits wait for you to accept them.`} onClick={() => fixWithAssistant(comment.id)}>
          Fix with {who}
        </button>
      )}
      <span className="spacer" />
      <select aria-label={'Status of ' + commentLabel(comment.id)} value={comment.status} onChange={(e) => void updateComment(comment.id, { status: e.target.value })}>
        {COMMENT_STATUSES.map((status) => (
          <option key={status} value={status}>
            {status}
          </option>
        ))}
      </select>
    </div>
  )
}

interface CardProps {
  comment: ReviewComment
  place: CommentPlace | null
  selected: boolean
  style?: CSSProperties
  measure?: (id: string, element: HTMLElement | null) => void
  onZoom: (url: string) => void
}

function Card({ comment, place, selected, style, measure, onZoom }: CardProps) {
  const ref = useCallback((element: HTMLElement | null) => measure?.(comment.id, element), [measure, comment.id])
  const text = comment.comment?.trim() || '(highlight only)'
  const change = comment.suggestion ?? comment.proposal
  const replies = (comment.replies ?? []).map((r) => r.text ?? r.comment ?? '').filter(Boolean)
  return (
    <article
      ref={ref}
      className={'card' + (selected ? ' selected' : '') + (comment.open ? '' : ' closed')}
      style={style}
      data-comment={comment.id}
      aria-expanded={selected}
      onClick={() => !selected && void revealComment(comment.id)}
    >
      <header className="card-head">
        <span className="card-id">{commentLabel(comment.id)}</span>
        {/* an issue's own chip says open or closed: the status is added only where it says more */}
        {(!comment.issue || comment.status !== 'open') && (
          <span className="card-status" data-status={comment.status}>
            {comment.status}
          </span>
        )}
        {comment.issue && <IssueHead comment={comment} selected={selected} />}
        {comment.kind && <span className="card-kind">{comment.kind}</span>}
        {place?.state === 'gone' && <span className="card-kind">text removed</span>}
        <StandingBadge id={comment.id} />
        <span className="spacer" />
        {selected && (
          <button className="card-close" aria-label="Collapse" title="Collapse" onClick={() => selectComment(null)}>
            ×
          </button>
        )}
      </header>
      {!selected ? (
        <p className="card-snippet">{text}</p>
      ) : (
        <>
          {comment.crop && <Crop path={comment.crop} onZoom={onZoom} />}
          {comment.quote && <blockquote className="card-quote">{comment.quote}</blockquote>}
          <p className="card-text">{text}</p>
          {comment.issue ? (
            <IssueReplies comment={comment} />
          ) : (
            replies.map((reply, i) => (
              <p key={i} className="card-reply">
                {reply}
              </p>
            ))
          )}
          {comment.issue
            ? change && <IssueChange comment={comment} />
            : change && (
                <div className="card-change">
                  <del>{change.old}</del>
                  <ins>{change.new}</ins>
                </div>
              )}
          <Links comment={comment} />
          {comment.issue && <IssueTools comment={comment} />}
          <CommentChanges comment={comment} />
          <Response comment={comment} />
          <Actions comment={comment} />
          <footer className="card-foot">
            {comment.issue ? `GitHub issue · ${comment.issue.author}` : comment.reviewer}
            {comment.page ? ` · p. ${comment.page}` : ''}
            {place && place.state !== 'gone' ? ` · line ${place.line}` : ''}
          </footer>
        </>
      )}
    </article>
  )
}

function FilterBar({ here }: { here: number }) {
  const rounds = useStore((s) => s.rounds)
  const filter = useStore((s) => s.commentFilter)
  const me = useStore((s) => s.github?.account.login ?? null)
  const hasIssues = useStore((s) => s.comments.some((c) => c.issue))
  const mine = !!filter.assignee
  return (
    <div className="margin-bar">
      <div className="segmented" role="radiogroup" aria-label="Which comments">
        {(['open', 'all'] as const).map((status) => (
          <button key={status} role="radio" aria-checked={filter.status === status} className={filter.status === status ? 'on' : ''} onClick={() => setCommentFilter({ status })}>
            {status === 'open' ? 'Open' : 'All'}
          </button>
        ))}
      </div>
      {rounds.length > 1 && (
        <select aria-label="Round" value={filter.round ?? ''} onChange={(e) => setCommentFilter({ round: e.target.value || null })}>
          <option value="">All rounds</option>
          {rounds.map((r) => (
            <option key={r.prefix} value={r.prefix}>
              {r.source === 'github' ? 'GitHub issues' : `${r.prefix} · ${r.reviewer}`}
            </option>
          ))}
        </select>
      )}
      {hasIssues && me && (
        <button
          className={'chip-button' + (mine ? ' on' : '')}
          aria-pressed={mine}
          title={mine ? 'Showing only the issues assigned to you. Click to show everything.' : 'Show only the issues assigned to you'}
          onClick={() => setCommentFilter({ assignee: mine ? null : me })}
        >
          Assigned to me
        </button>
      )}
      <span className="spacer" />
      <span className="margin-count">{here}</span>
    </div>
  )
}

/** The comments on the file in the editor, each beside the line it is about. */
export function CommentMargin() {
  const active = useStore((s) => s.active)
  const comments = useStore((s) => s.comments)
  const places = useStore((s) => s.places)
  const filter = useStore((s) => s.commentFilter)
  const selected = useStore((s) => s.selectedComment)
  const here = useMemo(() => commentsIn({ comments, places, commentFilter: filter }, active), [comments, places, filter, active])
  const texts = useStore((s) => s.texts)
  const unsaved = useStore((s) => s.drafts)
  const commentDrafts = useStore((s) => s.commentDrafts)
  const composer = useStore((s) => s.composer)
  const removed = useMemo(() => removedFrom({ comments, places, commentFilter: filter, texts }, active), [comments, places, filter, texts, active])

  const host = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const elements = useRef(new Map<string, HTMLElement>())
  const [lineTops, setLineTops] = useState<number[]>([])
  const [heights, setHeights] = useState<Record<string, number>>({})
  const [removedToggled, setRemovedOpen] = useState(false)
  // a removed comment that is selected (from the sidebar, say) has to be on show
  const removedOpen = removedToggled || removed.some((c) => c.id === selected)
  const [zoom, setZoom] = useState<string | null>(null)

  // drafts are not in the ledger: they follow their words through the text as it is now, saved or not
  const fileText = active ? (unsaved[active] ?? texts[active]) : undefined
  const draftsHere = useMemo(
    () =>
      commentDrafts
        .filter((d) => d.file === active)
        .map((draft) => ({ draft, place: placeDraft(draft, fileText) }))
        .filter(({ draft }) => composer?.key !== draft.key)
        .sort((a, b) => a.place.line - b.place.line),
    [commentDrafts, active, fileText, composer?.key],
  )
  const composing = composer && composer.file === active ? composer : null
  // everything with a card, in the order the layout takes them: comments, then drafts, then the one being written
  const boxes = useMemo(
    () => [
      ...here.map((p) => ({ id: p.comment.id, line: p.place.line })),
      ...draftsHere.map((d) => ({ id: 'draft:' + d.draft.key, line: d.place.line })),
      ...(composing ? [{ id: 'composer', line: composing.line }] : []),
    ],
    [here, draftsHere, composing?.line, composing?.key], // eslint-disable-line react-hooks/exhaustive-deps
  )

  // the lines' places in the document, whenever the editor lays them out again
  const lines = useMemo(() => boxes.map((b) => b.line), [boxes])
  useEffect(() => {
    const measure = (): void => {
      const tops = editor.lineTops(lines) ?? []
      setLineTops((old) => (old.length === tops.length && old.every((t, i) => t === tops[i]) ? old : tops))
    }
    measure()
    return editor.onLayout(measure)
  }, [lines])

  // the cards move with the editor's text as it scrolls
  const follower = useRef<() => void>(() => {})
  const draftBar = commentDrafts.length > 0
  // the bar of drafts above the cards comes and goes: the cards' starting place moves with it
  useLayoutEffect(() => follower.current(), [draftBar])
  useEffect(() => {
    const follow = (): void => {
      const top = editor.documentTop()
      if (top === null || !host.current || !inner.current) return
      inner.current.style.transform = `translateY(${top - host.current.getBoundingClientRect().top}px)`
    }
    follower.current = follow
    follow()
    const stops = [editor.onScroll(follow), editor.onLayout(follow)]
    window.addEventListener('resize', follow)
    return () => {
      stops.forEach((stop) => stop())
      window.removeEventListener('resize', follow)
    }
  }, [])

  // each card's height, as it is drawn (a selected card is taller; a crop arrives late)
  const observer = useRef<ResizeObserver | null>(null)
  const measure = useCallback((id: string, element: HTMLElement | null) => {
    observer.current ??= new ResizeObserver((entries) => {
      setHeights((old) => {
        const next = { ...old }
        let changed = false
        for (const entry of entries) {
          const cid = (entry.target as HTMLElement).dataset.comment
          const height = Math.round(entry.borderBoxSize[0]?.blockSize ?? entry.contentRect.height)
          if (cid && next[cid] !== height) {
            next[cid] = height
            changed = true
          }
        }
        return changed ? next : old
      })
    })
    const old = elements.current.get(id)
    if (old && old !== element) observer.current.unobserve(old)
    if (element) {
      elements.current.set(id, element)
      observer.current.observe(element)
    } else {
      elements.current.delete(id)
    }
  }, [])
  useEffect(() => () => observer.current?.disconnect(), [])

  // the editor marks the same lines
  useLayoutEffect(() => {
    editor.setCommentMarks([
      ...here.map((p) => ({ line: p.place.line, selected: p.comment.id === selected })),
      ...draftsHere.map((d) => ({ line: d.place.line, selected: false })),
      ...(composing ? [{ line: composing.line, selected: true }] : []),
    ])
  }, [here, draftsHere, composing, selected, active])
  useEffect(() => () => editor.setCommentMarks([]), [])

  // and the words changed for a comment that still stand, each with the comment's ID
  const changeStates = useStore((s) => s.changeStates)
  useEffect(() => {
    if (!active) return
    const text = editor.text(active)
    if (text === undefined) return
    const marks: ChangeMark[] = []
    for (const [comment, entry] of Object.entries(changeStates)) {
      for (const r of entry.records) {
        if (r.file !== active || r.state !== 'stands' || !r.new.trim()) continue
        const at = findNear(text, r.new, r.line)
        if (at >= 0) marks.push({ from: at, to: at + r.new.length, comment, record: r.id })
      }
    }
    editor.setChangeMarks(active, marks)
  }, [active, changeStates])
  useEffect(() => () => void (editor.active && editor.setChangeMarks(editor.active, [])), [])

  const tops = useMemo(
    () =>
      layoutCards(
        boxes.map((b, i) => ({ id: b.id, top: lineTops[i] ?? 0, height: heights[b.id] ?? GUESS })),
        GAP,
        composing ? 'composer' : selected,
      ),
    [boxes, lineTops, heights, selected, composing],
  )

  return (
    <aside className="margin" aria-label="Review comments">
      <FilterBar here={here.length + removed.length} />
      {commentDrafts.length > 0 && (
        <div className="margin-drafts">
          <span>{draftCount(commentDrafts.length)}</span>
          <button className="link" onClick={() => void openSubmit()}>
            Submit as issues…
          </button>
        </div>
      )}
      <div className="margin-host" ref={host} onWheel={(e) => editor.scrollBy(e.deltaY)}>
        <div className="margin-inner" ref={inner}>
          {here.map((p) => (
            <Card
              key={p.comment.id}
              comment={p.comment}
              place={p.place}
              selected={p.comment.id === selected}
              style={{ top: tops[p.comment.id] ?? 0 }}
              measure={measure}
              onZoom={setZoom}
            />
          ))}
          {draftsHere.map((d) => (
            <DraftCard key={d.draft.key} draft={d.draft} place={d.place} style={{ top: tops['draft:' + d.draft.key] ?? 0 }} measure={measure} />
          ))}
          {composing && <ComposerCard style={{ top: tops['composer'] ?? 0 }} measure={measure} />}
        </div>
        {active && !here.length && !removed.length && !draftsHere.length && !composing && (
          <div className="margin-empty">{filter.status === 'open' ? 'No open comments on this file.' : 'No comments on this file.'}</div>
        )}
      </div>
      {removed.length > 0 && (
        <section className="margin-removed">
          <button className="side-heading" aria-expanded={removedOpen} onClick={() => setRemovedOpen(!removedToggled)}>
            <ChevronIcon open={removedOpen} />
            Removed text ({removed.length})
          </button>
          {removedOpen && (
            <div className="margin-removed-list">
              <p className="margin-note">The sentences these comments were about are no longer in the paper.</p>
              {removed.map((comment) => (
                <Card key={comment.id} comment={comment} place={places[comment.id] ?? comment.where} selected={comment.id === selected} onZoom={setZoom} />
              ))}
            </div>
          )}
        </section>
      )}
      {zoom && (
        <div className="overlay lightbox" onClick={() => setZoom(null)}>
          <img src={zoom} alt="The reviewer's mark on the page, enlarged" />
        </div>
      )}
    </aside>
  )
}

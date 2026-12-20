import { CommentChanges, StandingBadge } from './HistoryParts'
import { askAssistant, fixWithAssistant } from '../chat'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { COMMENT_STATUSES, type CommentPlace, type ReviewComment } from '@shared/types'
import { editor } from '../editor/controller'
import type { ChangeMark } from '../editor/extensions'
import { findNear } from '../lib/versionText'
import { currentAssistant } from '../lib/assistants'
import { groupMarkers } from '../lib/commentRail'
import { layoutCards } from '../lib/marginLayout'
import { commentsIn, cropUrl, minimizeComments, removedFrom, revealComment, setCommentFilter, updateComment } from '../reviews'
import { get, set, useStore } from '../store'
import { ChevronIcon, CommentIcon, FilterIcon, FoldCommentsIcon } from './icons'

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
  // A responsive layout change can unmount the box without firing blur.
  // Both this card and the Reply editor use the same per-paper draft.
  const draft = useStore((s) => s.responseDrafts[comment.id] ?? saved)
  const change = (value?: string): void => {
    const responseDrafts = { ...get().responseDrafts }
    if (value === undefined) delete responseDrafts[comment.id]
    else responseDrafts[comment.id] = value
    set({ responseDrafts })
  }
  const commit = (): void => {
    const value = get().responseDrafts[comment.id]
    if (value === undefined) return
    if (value.trim() === saved.trim()) change()
    else void updateComment(comment.id, { response: value.trim() })
  }
  return (
    <textarea
      className="card-response"
      placeholder="Your response to the reviewer…"
      aria-label={'Response to ' + comment.id}
      value={draft}
      rows={Math.min(8, Math.max(2, Math.ceil(draft.length / perLine)))}
      onChange={(e) => change(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) e.currentTarget.blur()
        if (e.key === 'Escape') {
          change()
          e.currentTarget.blur()
        }
      }}
    />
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
              {ref}
            </button>
          ) : (
            ref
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
      <button className="chip-button claude" title={`Start a message to ${who} about this comment`} onClick={() => askAssistant(comment.id)}>
        Ask {who}
      </button>
      {comment.open && (
        <button className="chip-button claude" title={`Hand this comment to ${who} to resolve. Its edits wait for you to accept them.`} onClick={() => fixWithAssistant(comment.id)}>
          Fix with {who}
        </button>
      )}
      <span className="spacer" />
      <select aria-label={'Status of ' + comment.id} value={comment.status} onChange={(e) => void updateComment(comment.id, { status: e.target.value })}>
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
        <span className="card-id">{comment.id}</span>
        <span className="card-status" data-status={comment.status}>
          {comment.status}
        </span>
        {comment.kind && <span className="card-kind">{comment.kind}</span>}
        {place?.state === 'gone' && <span className="card-kind">text removed</span>}
        <StandingBadge id={comment.id} />
        <span className="spacer" />
        {selected && (
          <button className="card-close" aria-label="Close comment" title="Close comment" onClick={() => set({ selectedComment: null })}>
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
          {replies.map((reply, i) => (
            <p key={i} className="card-reply">
              {reply}
            </p>
          ))}
          {change && (
            <div className="card-change">
              <del>{change.old}</del>
              <ins>{change.new}</ins>
            </div>
          )}
          <Links comment={comment} />
          <CommentChanges comment={comment} />
          <Response comment={comment} />
          <Actions comment={comment} />
          <footer className="card-foot">
            {comment.reviewer}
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
  return (
    <div className="margin-bar">
      <div className="margin-heading">
        <strong>Comments</strong>
        <span className="margin-count" title="Matching comments on this file">{here}</span>
        <span className="spacer" />
        <div className="segmented" role="radiogroup" aria-label="Which comments">
          {(['open', 'all'] as const).map((status) => (
            <button key={status} role="radio" aria-checked={filter.status === status} className={filter.status === status ? 'on' : ''} onClick={() => setCommentFilter({ status })}>
              {status === 'open' ? 'Open' : 'All'}
            </button>
          ))}
        </div>
        <button className="icon-button" aria-label="Minimize comments" title="Minimize comments" onClick={minimizeComments}>
          <FoldCommentsIcon />
        </button>
      </div>
      {rounds.length > 1 && (
        <select aria-label="Round" value={filter.round ?? ''} onChange={(e) => setCommentFilter({ round: e.target.value || null })}>
          <option value="">All rounds</option>
          {rounds.map((r) => (
            <option key={r.prefix} value={r.prefix}>
              {r.prefix} · {r.reviewer}
            </option>
          ))}
        </select>
      )}
    </div>
  )
}

/** The comments on the file in the editor, each beside the line it is about. */
export function CommentMargin({ mode }: { mode: 'rail' | 'inline' | 'drawer' }) {
  const rail = mode === 'rail'
  const drawer = mode === 'drawer'
  const panel = useRef<HTMLElement>(null)
  const layout = useStore((s) => s.layout)
  // Place the temporary panel over the adjacent panes, keeping its right
  // edge on screen even if both preview and chat have been put away.
  useLayoutEffect(() => {
    if (!drawer || !panel.current) return
    const el = panel.current
    const slot = el.parentElement!
    const nextPane = slot.parentElement?.querySelector('.preview-slot')
    const fit = () => {
      const left = slot.getBoundingClientRect().left
      const remaining = window.innerWidth - left
      const previewWidth = nextPane ? nextPane.getBoundingClientRect().right - left : 0
      // Cover one complete pane when possible. Avoid leaving a narrow strip
      // of partially covered controls along the edge of a small window.
      const preferred = Math.max(270, Math.min(layout.marginWidth, 340))
      const available = previewWidth >= 250 ? previewWidth : remaining
      const width = available >= 250 && available <= 460 ? available : preferred
      el.style.width = width + 'px'
      el.style.left = Math.min(0, remaining - width) + 'px'
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(slot.previousElementSibling!)
    if (nextPane) observer.observe(nextPane)
    window.addEventListener('resize', fit)
    return () => {
      window.removeEventListener('resize', fit)
      observer.disconnect()
      el.style.removeProperty('left')
      el.style.removeProperty('width')
    }
  }, [drawer, layout])
  const active = useStore((s) => s.active)
  const comments = useStore((s) => s.comments)
  const places = useStore((s) => s.places)
  const filter = useStore((s) => s.commentFilter)
  const selected = useStore((s) => s.selectedComment)
  const here = useMemo(() => commentsIn({ comments, places, commentFilter: filter }, active), [comments, places, filter, active])
  const texts = useStore((s) => s.texts)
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

  // the lines' places in the document, whenever the editor lays them out again
  const lines = useMemo(() => here.map((p) => p.place.line), [here])
  useLayoutEffect(() => {
    const measure = (): void => {
      const tops = editor.lineTops(lines) ?? []
      setLineTops((old) => (old.length === tops.length && old.every((t, i) => t === tops[i]) ? old : tops))
    }
    measure()
    return editor.onLayout(measure)
  }, [lines])

  // The cards and markers use the same document coordinates.
  useLayoutEffect(() => {
    const follow = (): void => {
      const top = editor.documentTop()
      if (top === null || !host.current || !inner.current) return
      const y = top - host.current.getBoundingClientRect().top
      inner.current.style.transform = `translateY(${y}px)`
      inner.current.style.setProperty('--document-y', y + 'px')
    }
    follow()
    const observed = new ResizeObserver(follow)
    if (host.current) observed.observe(host.current)
    const stops = [editor.onScroll(follow), editor.onLayout(follow)]
    window.addEventListener('resize', follow)
    return () => {
      observed.disconnect()
      stops.forEach((stop) => stop())
      window.removeEventListener('resize', follow)
    }
  }, [mode])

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
    editor.setCommentMarks(here.map((p) => ({ line: p.place.line, selected: p.comment.id === selected })))
  }, [here, selected, active])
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
        here.map((p, i) => ({ id: p.comment.id, top: lineTops[i] ?? 0, height: heights[p.comment.id] ?? GUESS })),
        GAP,
        selected,
      ),
    [here, lineTops, heights, selected],
  )

  const bubbles = useMemo(() => rail
    ? groupMarkers(here.map((p, i) => ({ id: p.comment.id, top: lineTops[i] ?? 0 })), selected)
    : [], [rail, here, lineTops, selected])
  const summaries = useMemo(() => new Map(here.map(({ comment }) => [comment.id, comment.comment?.trim() || 'Highlight'])), [here])
  // Closing the card, filtering it out or removing it from the ledger ends
  // the request to read it. A later filter change must not reopen it.
  useLayoutEffect(() => {
    if (rail) setZoom(null)
    else if (!here.some((p) => p.comment.id === selected) && !removed.some((c) => c.id === selected)) minimizeComments()
  }, [rail, here, removed, selected])

  const count = here.length + removed.length
  const openOnly = filter.status === 'open'
  const filterLabel = openOnly ? 'Show all comments' : 'Show only open comments'
  return (
    <aside ref={panel} className={rail ? 'comment-rail' : 'margin' + (drawer ? ' margin-drawer' : '')} aria-label="Review comments"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement) return
        if (zoom) setZoom(null)
        else if (!rail) minimizeComments()
      }}>
      {rail ? (
        <button className="comment-rail-filter" aria-label={filterLabel} title={`${filterLabel} · ${count} on this file`}
          data-filtered={openOnly} onClick={() => setCommentFilter({ status: openOnly ? 'all' : 'open' })}>
          <FilterIcon />
        </button>
      ) : <FilterBar here={count} />}
      <div className="margin-host" ref={host} onWheel={(e) => {
        const card = (e.target as HTMLElement).closest('.card.selected')
        if (card && (e.deltaY < 0 ? card.scrollTop > 0 : card.scrollTop + card.clientHeight < card.scrollHeight - 1)) return
        editor.scrollBy(e.deltaY)
      }}>
        <div className="margin-inner" ref={inner}>
          {rail ? bubbles.map(({ ids, top }) => (
            <button key={ids[0]} className="comment-bubble" style={{ top }}
              aria-label={ids.length === 1 ? 'Open comment ' + ids[0] : 'Open comments ' + ids.join(', ')}
              aria-current={ids[0] === selected ? 'true' : undefined}
              title={ids.map((id) => id + ' · ' + summaries.get(id)).join('\n')}
              onClick={() => void revealComment(ids[0])}>
              {ids.length > 1 ? ids.length : <CommentIcon />}
            </button>
          )) : here.map((p) => (
            <Card
              key={p.comment.id}
              comment={p.comment}
              place={p.place}
              selected={p.comment.id === selected}
              style={{ top: tops[p.comment.id] ?? 0, '--card-y': (tops[p.comment.id] ?? 0) + 'px' } as CSSProperties}
              measure={measure}
              onZoom={setZoom}
            />
          ))}
        </div>
      </div>
      {rail && removed.length > 0 && (
        <button className="removed-bubble" title={`Removed text (${removed.length})`} aria-label="Open removed comments"
          onClick={() => void revealComment(removed.find((c) => c.id === selected)?.id ?? removed[0].id)}>
          <span>{removed.length}</span>
        </button>
      )}
      {!rail && removed.length > 0 && (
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
      {!rail && zoom && (
        <div className="overlay lightbox" onClick={() => setZoom(null)}>
          <img src={zoom} alt="The reviewer's mark on the page, enlarged" />
        </div>
      )}
    </aside>
  )
}

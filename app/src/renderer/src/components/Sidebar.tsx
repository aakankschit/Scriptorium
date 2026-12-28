import { Overlaps } from './HistoryParts'
import { commentLabel } from '../lib/issues'
import { setHistoryOpen } from '../versions'
import { HistorySection } from './VersionParts'
import { useMemo, useState, type ReactNode } from 'react'
import { currentDocument, openFile } from '../actions'
import { revealComment, setCommentFilter } from '../reviews'
import { headings } from '../lib/outline'
import { passesFilter, placeOf, set, useStore } from '../store'
import { ChevronIcon } from './icons'

function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

function Section({ title, children, grow }: { title: string; children: ReactNode; grow?: boolean }) {
  const [open, setOpen] = useState(true)
  return (
    <section className={'side-section' + (grow && open ? ' grow' : '')}>
      <button className="side-heading" onClick={() => setOpen(!open)} aria-expanded={open}>
        <ChevronIcon open={open} />
        {title}
      </button>
      {open && <div className="side-body">{children}</div>}
    </section>
  )
}

function FileRow({ path, depth, label }: { path: string; depth: number; label?: string }) {
  const active = useStore((s) => s.active === path)
  const dirty = useStore((s) => !!s.dirty[path])
  // how many comments (that the filter shows) are about this file
  const comments = useStore((s) => {
    let n = 0
    for (const c of s.comments) {
      const place = placeOf(s, c)
      if (passesFilter(c, s.commentFilter) && place?.state !== 'gone' && place?.file === path) n++
    }
    return n
  })
  return (
    <button
      className={'file-row' + (active ? ' active' : '')}
      style={{ paddingLeft: 14 + depth * 14 }}
      title={path}
      onClick={() => void openFile(path)}
    >
      <span className="file-name">{label ?? baseName(path)}</span>
      {comments > 0 && (
        <span className="badge" title={comments === 1 ? '1 comment' : `${comments} comments`}>
          {comments}
        </span>
      )}
      {dirty && <span className="dot" aria-label="unsaved changes" />}
    </button>
  )
}

function Files() {
  const info = useStore((s) => s.info)
  if (!info) return null
  return (
    <>
      {info.documents.map((doc) => (
        <div key={doc.path} className="file-group">
          <div className="file-group-title">{doc.title}</div>
          {doc.files.map((f) => (
            <FileRow key={f.path} path={f.path} depth={f.depth} />
          ))}
        </div>
      ))}
      {info.others.length > 0 && (
        <div className="file-group">
          <div className="file-group-title">Other files</div>
          {info.others.map((path) => (
            <FileRow key={path} path={path} depth={0} label={path} />
          ))}
        </div>
      )}
    </>
  )
}

function Outline() {
  const info = useStore((s) => s.info)
  const active = useStore((s) => s.active)
  const previewDoc = useStore((s) => s.previewDoc)
  const texts = useStore((s) => s.texts)
  const drafts = useStore((s) => s.drafts)
  const cursorLine = useStore((s) => s.cursor?.line ?? 0)
  // `info`, `active` and `previewDoc` decide which document this is
  const doc = useMemo(() => currentDocument(), [info, active, previewDoc]) // eslint-disable-line react-hooks/exhaustive-deps
  const items = useMemo(
    () =>
      (doc?.files ?? []).flatMap((f) =>
        headings(drafts[f.path] ?? texts[f.path] ?? '').map((h) => ({ ...h, path: f.path })),
      ),
    [doc, texts, drafts],
  )
  if (!items.length) return <div className="side-empty">No headings yet.</div>
  const minLevel = Math.min(...items.map((h) => h.level))
  // the heading the cursor is under
  let here = -1
  items.forEach((h, i) => {
    if (h.path === active && h.line <= cursorLine) here = i
  })
  return (
    <>
      {items.map((h, i) => (
        <button
          key={h.path + ':' + h.line}
          className={'outline-row' + (i === here ? ' active' : '') + (h.level === minLevel ? ' top' : '')}
          style={{ paddingLeft: 14 + (h.level - minLevel) * 12 }}
          title={h.title}
          onClick={() => void openFile(h.path, h.line)}
        >
          {h.title}
        </button>
      ))}
    </>
  )
}

function Reviews() {
  const rounds = useStore((s) => s.rounds)
  const comments = useStore((s) => s.comments)
  const places = useStore((s) => s.places)
  const filter = useStore((s) => s.commentFilter)
  const selected = useStore((s) => s.selectedComment)
  const info = useStore((s) => s.info)
  const listed = useMemo(() => {
    // in the order of the document: by file, then by line
    const order = new Map((info ? info.documents.flatMap((d) => d.files.map((f) => f.path)) : []).map((p, i) => [p, i]))
    return comments
      .filter((c) => passesFilter(c, filter))
      .map((comment) => ({ comment, place: places[comment.id] ?? comment.where }))
      .sort(
        (a, b) =>
          (order.get(a.place?.file ?? '') ?? 999) - (order.get(b.place?.file ?? '') ?? 999) ||
          (a.place?.line ?? 0) - (b.place?.line ?? 0) ||
          a.comment.seq - b.comment.seq,
      )
  }, [comments, places, filter, info])
  return (
    <>
      {rounds.map((round) => (
        <button
          key={round.prefix}
          className={'round-row' + (filter.round === round.prefix ? ' active' : '')}
          title={round.source === 'github' ? 'The comments made as issues on GitHub. Click to show only these.' : `${round.reviewer}, round ${round.round ?? '?'}${round.received ? ', received ' + round.received : ''}. Click to show only this round.`}
          aria-pressed={filter.round === round.prefix}
          onClick={() => setCommentFilter({ round: filter.round === round.prefix ? null : round.prefix })}
        >
          {round.source !== 'github' && <span className="round-prefix">{round.prefix}</span>}
          <span className="file-name">{round.source === 'github' ? 'GitHub issues' : round.reviewer}</span>
          <span className={'badge' + (round.open ? '' : ' quiet')}>
            {round.open} open
          </span>
        </button>
      ))}
      <Overlaps />
      {listed.map(({ comment, place }) => (
        <button
          key={comment.id}
          className={'comment-row' + (comment.id === selected ? ' active' : '')}
          title={comment.comment ?? ''}
          onClick={() => void revealComment(comment.id)}
        >
          <span className="comment-row-id">{commentLabel(comment.id)}</span>
          <span className="file-name">{comment.comment?.trim() || '(highlight only)'}</span>
          {(!place || place.state === 'gone') && <span className="badge quiet">{place ? 'removed' : 'not placed'}</span>}
        </button>
      ))}
      {!listed.length && <div className="side-empty">{filter.status === 'open' ? 'No open comments.' : 'No comments.'}</div>}
    </>
  )
}

export function Sidebar() {
  const history = useStore((s) => s.historyOpen)
  const hasRounds = useStore((s) => s.rounds.length > 0)
  return (
    <nav className="sidebar" aria-label="Paper">
      <div className="sidebar-views" role="group" aria-label="Sidebar view">
        <button className={history ? '' : 'on'} aria-pressed={!history} onClick={() => setHistoryOpen(false)}>Paper</button>
        <button className={history ? 'on' : ''} aria-pressed={history} onClick={() => setHistoryOpen(true)}>Git history</button>
      </div>
      {history && <HistorySection />}
      <div className="sidebar-sections" hidden={history}>
        <Section title="Files">
          <Files />
        </Section>
        {hasRounds && (
          <Section title="Reviews">
            <Reviews />
            <div className="review-import-row">
              <button className="button" onClick={() => set({ importReviewOpen: true })}>Import…</button>
            </div>
          </Section>
        )}
        <Section title="Outline" grow>
          <Outline />
        </Section>
      </div>
    </nav>
  )
}

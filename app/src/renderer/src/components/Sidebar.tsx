import { Overlaps } from './HistoryParts'
import { commentLabel } from '../lib/issues'
import { setHistoryOpen } from '../versions'
import { HistorySection } from './VersionParts'
import { useMemo, useState, type ReactNode } from 'react'
import { currentDocument, notify, openFile } from '../actions'
import { revealComment, setCommentFilter } from '../reviews'
import { headings } from '../lib/outline'
import { passesFilter, placeOf, set, useStore } from '../store'
import { CheckIcon, ChevronIcon, CopyIcon, RefreshIcon } from './icons'
import { syncIssues } from '../issues'
import type { CommentPlace, ReviewComment } from '@shared/types'

function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

function Section({ title, children, grow, action }: { title: string; children: ReactNode; grow?: boolean; action?: ReactNode }) {
  const [open, setOpen] = useState(true)
  return (
    <section className={'side-section' + (grow && open ? ' grow' : '')}>
      <div className="side-heading-row">
        <button className="side-heading" onClick={() => setOpen(!open)} aria-expanded={open}>
          <ChevronIcon open={open} />
          {title}
        </button>
        {action}
      </div>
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

async function copyDataPath(path: string) {
  try {
    await window.api.copy(path)
    notify(`Copied ${path}`, 'info')
  } catch {
    notify(`Could not copy the path to ${path}.`)
  }
}

/** Build just the visible branches. Large collections start folded. */
function DataFolder({ paths, prefix = '', depth = 0 }: { paths: string[]; prefix?: string; depth?: number }) {
  const [open, setOpen] = useState(paths.length <= 50)
  const { folders, files } = useMemo(() => {
    const folders = new Map<string, string[]>()
    const files: string[] = []
    if (!open) return { folders, files }
    for (const path of paths) {
      const slash = path.indexOf('/', prefix.length)
      if (slash === -1) files.push(path)
      else {
        const dir = path.slice(0, slash + 1)
        if (!folders.has(dir)) folders.set(dir, [])
        folders.get(dir)!.push(path)
      }
    }
    return { folders, files }
  }, [paths, prefix, open])
  const paddingLeft = 10 + Math.min(depth, 6) * 12
  return (
    <div className="data-folder">
      <button
        className={'file-row data-toggle' + (prefix ? '' : ' file-group-title')}
        style={{ paddingLeft }}
        title={prefix || 'Click a file to copy its path relative to the paper folder'}
        aria-expanded={open}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setOpen(!open)}
      >
        <ChevronIcon open={open} />
        <span className="file-name">{prefix ? baseName(prefix.slice(0, -1)) : 'Data files'}</span>
        <span className="badge quiet">{paths.length}</span>
      </button>
      {Array.from(folders, ([dir, children]) => (
        <DataFolder key={dir} paths={children} prefix={dir} depth={depth + 1} />
      ))}
      {files.map((path) => (
        <button
          key={path}
          className="file-row data-file"
          style={{ paddingLeft: paddingLeft + 16 }}
          aria-label={`Copy path for ${path}`}
          title={`Copy relative path · ${path}`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => void copyDataPath(path)}
        >
          <span className="file-name">{baseName(path)}</span>
          <CopyIcon />
        </button>
      ))}
    </div>
  )
}

function Files() {
  const info = useStore((s) => s.info)
  const data = useStore((s) => s.dataFiles)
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
      {data?.repo === info.repo && data.paths.length > 0 && <DataFolder key={info.repo} paths={data.paths} />}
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

type ReviewRow = { comment: ReviewComment; place: CommentPlace | null }

function CommentRow({ item: { comment, place }, selected }: { item: ReviewRow; selected: string | null }) {
  const removed = !place || place.state === 'gone'
  const location = comment.anchor ? comment.anchor.file + ' · line ' + comment.anchor.line : ''
  return (
    <button
      className={'comment-row' + (comment.id === selected ? ' active' : '')}
      title={[comment.comment, location].filter(Boolean).join('\n')}
      onClick={() => void revealComment(comment.id)}
    >
      <span className="comment-row-id">{commentLabel(comment.id)}</span>
      <span className="file-name">{comment.comment?.trim() || '(highlight only)'}</span>
      {removed && <span className="badge quiet">{place ? 'removed' : 'not placed'}</span>}
    </button>
  )
}

function Resolved({ rows, selected, expanded }: { rows: ReviewRow[]; selected: string | null; expanded: boolean }) {
  const [open, setOpen] = useState(expanded)
  const groups = new Map<string, ReviewRow[]>()
  for (const row of rows) {
    const { comment } = row
    const section = comment.original_section || (comment.anchor ? baseName(comment.anchor.file) : comment.reviewer)
    const key = section || 'Unplaced'
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(row)
  }
  return (
    <div className="resolved-reviews">
      <button className="resolved-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronIcon open={open} /><CheckIcon /> Resolved <span className="badge quiet">{rows.length}</span>
      </button>
      {open && [...groups].map(([section, items]) => (
        <div key={section} role="group" aria-label={section}>
          <div className="resolved-section" title={section}>{section}</div>
          {items.map((item) => <CommentRow key={item.comment.id} item={item} selected={selected} />)}
        </div>
      ))}
    </div>
  )
}

function RefreshIssues() {
  const sync = useStore((s) => s.issueSync)
  return (
    <button className="icon-button refresh-issues" aria-label="Refresh GitHub issues" disabled={sync.busy}
      title={sync.why ?? 'Refresh GitHub issues'} onClick={() => void syncIssues('asked')}>
      <RefreshIcon />
    </button>
  )
}

function Reviews() {
  const rounds = useStore((s) => s.rounds)
  const comments = useStore((s) => s.comments)
  const places = useStore((s) => s.places)
  const filter = useStore((s) => s.commentFilter)
  const selected = useStore((s) => s.selectedComment)
  const info = useStore((s) => s.info)
  const sync = useStore((s) => s.issueSync)
  const hasGitHub = useStore((s) => !!s.github?.repo?.has_issues)
  const { listed, resolved } = useMemo(() => {
    // in the order of the document: by file, then by line
    const order = new Map((info ? info.documents.flatMap((d) => d.files.map((f) => f.path)) : []).map((p, i) => [p, i]))
    const all = { ...filter, status: 'all' as const }
    const rows = comments
      .filter((c) => passesFilter(c, all))
      .map((comment) => ({ comment, place: places[comment.id] ?? comment.where }))
      .sort(
        (a, b) =>
          (order.get(a.place?.file ?? '') ?? 999) - (order.get(b.place?.file ?? '') ?? 999) ||
          (a.place?.line ?? 0) - (b.place?.line ?? 0) ||
          a.comment.seq - b.comment.seq,
      )
    const listed: ReviewRow[] = []
    const resolved: ReviewRow[] = []
    for (const row of rows) {
      if (row.comment.open || row.comment.issue?.pending) listed.push(row)
      else resolved.push(row)
    }
    return { listed, resolved }
  }, [comments, places, filter, info])
  return (
    <>
      {hasGitHub && !rounds.some((round) => round.source === 'github') && (
        <div className="side-empty">
          <span role="status">{sync.busy ? 'Checking GitHub…' : sync.why ? 'Refresh failed' : 'GitHub issues'}</span>
        </div>
      )}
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
      {listed.map((item) => <CommentRow key={item.comment.id} item={item} selected={selected} />)}
      {!listed.length && !sync.busy && <div className="side-empty">No open comments.</div>}
      {resolved.length > 0 && (
        <Resolved key={filter.status} rows={resolved} selected={selected} expanded={filter.status === 'all'} />
      )}
    </>
  )
}

export function Sidebar() {
  const history = useStore((s) => s.historyOpen)
  const hasGitHub = useStore((s) => !!s.github?.repo?.has_issues || s.rounds.some((r) => r.source === 'github'))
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
        {(hasRounds || hasGitHub) && (
          <Section title="Reviews" action={hasGitHub && <RefreshIssues />}>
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

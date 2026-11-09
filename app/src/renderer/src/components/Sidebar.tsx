import { useMemo, useState, type ReactNode } from 'react'
import { currentDocument, openFile } from '../actions'
import { headings } from '../lib/outline'
import { useStore } from '../store'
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
  return (
    <button
      className={'file-row' + (active ? ' active' : '')}
      style={{ paddingLeft: 14 + depth * 14 }}
      title={path}
      onClick={() => void openFile(path)}
    >
      <span className="file-name">{label ?? baseName(path)}</span>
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

export function Sidebar() {
  return (
    <nav className="sidebar" aria-label="Paper">
      <Section title="Files">
        <Files />
      </Section>
      <Section title="Outline" grow>
        <Outline />
      </Section>
    </nav>
  )
}

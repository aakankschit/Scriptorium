import { useEffect, useRef } from 'react'
import { renderKey, type RenderFormat } from '@shared/types'
import { setLayout } from '../actions'
import { useStore } from '../store'
import { CloseIcon } from './icons'

function RenderStatus() {
  const doc = useStore((s) => s.previewDoc)
  const format = useStore((s) => s.previewFormat)
  const state = useStore((s) => (doc ? s.renders[renderKey({ doc, format })] : undefined))
  const logOpen = useStore((s) => s.layout.logOpen)
  const what = format === 'html' ? 'Preview' : 'PDF'
  const status = state?.status ?? 'idle'
  const text =
    status === 'rendering'
      ? `Rendering ${what.toLowerCase()}…`
      : status === 'queued'
        ? `${what} waiting to render`
        : status === 'ok'
          ? `${what} rendered in ${state?.seconds} s`
          : status === 'failed'
            ? `${what} render failed. Show the log`
            : `${what} not rendered`
  return (
    <button
      className="status-item status-render"
      data-status={status}
      title="Show or hide the render log"
      onClick={() => setLayout({ logOpen: !logOpen })}
    >
      <span className="status-dot" />
      {text}
    </button>
  )
}

function BackendStatusItem() {
  const backend = useStore((s) => s.backend)
  const text = backend.state === 'ready' ? 'Backend ready' : backend.state === 'starting' ? 'Backend starting…' : 'Backend stopped'
  return (
    <span className="status-item" data-status={backend.state === 'down' ? 'failed' : 'idle'} title={backend.error ?? `scriptorium ${backend.version ?? ''}`}>
      {text}
    </span>
  )
}

export function StatusBar() {
  const cursor = useStore((s) => s.cursor)
  const active = useStore((s) => s.active)
  const notice = useStore((s) => s.notice)
  return (
    <footer className="statusbar">
      <RenderStatus />
      {notice && (
        <span className="status-item status-notice" role="status">
          {notice}
        </span>
      )}
      <span className="spacer" />
      <BackendStatusItem />
      {active && cursor && (
        <span className="status-item">
          Ln {cursor.line}, Col {cursor.column}
        </span>
      )}
    </footer>
  )
}

export function LogDrawer() {
  const doc = useStore((s) => s.previewDoc)
  const format = useStore((s) => s.previewFormat)
  const key = doc ? renderKey({ doc, format }) : ''
  const log = useStore((s) => s.logs[key] ?? '')
  const failure = useStore((s) => (s.renders[key]?.status === 'failed' ? s.renders[key].error : undefined))
  const height = 260
  const body = useRef<HTMLPreElement>(null)
  useEffect(() => {
    if (body.current) body.current.scrollTop = body.current.scrollHeight
  }, [log])
  const name = (f: RenderFormat): string => (f === 'html' ? 'preview' : 'PDF')
  return (
    <section className="log" style={{ height }} aria-label="Render log">
      <header className="log-bar">
        <span>
          Render log: {doc} ({name(format)})
        </span>
        <span className="spacer" />
        <button className="icon-button" aria-label="Close the log" onClick={() => setLayout({ logOpen: false })}>
          <CloseIcon />
        </button>
      </header>
      {failure && (
        <pre className="log-error" role="alert">
          {failure}
        </pre>
      )}
      <pre className="log-body" ref={body}>
        {log || 'Nothing has been rendered yet.'}
      </pre>
    </section>
  )
}

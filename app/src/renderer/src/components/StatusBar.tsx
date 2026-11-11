import { useEffect, useRef } from 'react'
import { renderKey, type RenderFormat } from '@shared/types'
import { setLayout } from '../actions'
import { showChat } from '../chat'
import { currentAssistant } from '../lib/assistants'
import { money } from '../lib/transcript'
import { describeReply, summarize } from '../lib/replyStatus'
import { showReply } from '../reply'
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

/** Where the rounds' Google Docs stand: the one most in need of attention. */
function ReplyStatusItem() {
  const replies = useStore((s) => s.replies)
  const sync = useStore((s) => s.replySync)
  const google = useStore((s) => s.google)
  const auto = useStore((s) => s.settings?.replyAuto ?? true)
  const worst = summarize(
    replies.filter((r) => r.doc).map((r) => ({ prefix: r.prefix, line: describeReply(r, sync[r.prefix], google, auto) })),
  )
  if (!worst) return null
  return (
    <button
      className="status-item status-reply"
      data-tone={worst.line.tone}
      title="Show the reply and its Google Doc"
      onClick={() => showReply(worst.prefix)}
    >
      <span className="status-dot" />
      {worst.prefix} Doc: {worst.line.text.replace(/^Up to date · updated/, 'updated')}
    </button>
  )
}

/** The assistant at a glance: at work, waiting for the author, or (where a chat has a price) what it has cost. */
function ChatStatusItem() {
  const phase = useStore((s) => s.chat.phase)
  const cost = useStore((s) => s.chat.costUsd)
  const asking = useStore((s) => s.chat.items.some((item) => item.kind === 'ask' && item.state === 'waiting'))
  const started = useStore((s) => s.chat.items.length > 0)
  const who = useStore((s) => currentAssistant(s.assist)?.name ?? 'Claude')
  const priced = useStore((s) => s.assist?.current === 'claude' && s.assist.claudeAuth === 'key')
  if (!started) return null
  const text = asking ? `${who} is waiting for your say` : phase === 'running' || phase === 'starting' ? `${who} is at work…` : priced ? `${who} · ${money(cost)}` : who
  return (
    <button className="status-item status-claude" data-tone={asking ? 'asking' : phase === 'running' ? 'busy' : 'idle'} title={`Show the chat with ${who}`} onClick={showChat}>
      <span className="status-dot" />
      {text}
    </button>
  )
}

export function StatusBar() {
  const cursor = useStore((s) => s.cursor)
  const active = useStore((s) => s.active)
  const notice = useStore((s) => s.notice)
  const tone = useStore((s) => s.noticeTone)
  return (
    <footer className="statusbar">
      <RenderStatus />
      {notice && (
        <span className="status-item status-notice" data-tone={tone} role={tone === 'error' ? 'alert' : 'status'}>
          {notice}
        </span>
      )}
      <span className="spacer" />
      <ChatStatusItem />
      <ReplyStatusItem />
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

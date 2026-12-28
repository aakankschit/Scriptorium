import { AppliedDialog, ChangesDialog, HistoryStatusItem, UndoDialog } from './HistoryParts'
import { ConflictDialog, GetLatestDialog, SyncStatusItem } from './SyncParts'
import { ComparePicker, LayersDialog, PushDialog, RestorePaperDialog, SaveDialog, VersionStatusItems } from './VersionParts'
import { useEffect, useRef, useState } from 'react'
import { renderKey, type RenderFormat } from '@shared/types'
import { openJournals } from '../journals'
import { missingWords } from '../lib/formats'
import { setLayout } from '../actions'
import { live, showRuns } from '../reviewRuns'
import { showChat } from '../chat'
import { focusChat } from '../draftChats'
import { currentAssistant } from '../lib/assistants'
import { backendVersionMismatch } from '../lib/backend'
import { money } from '../lib/transcript'
import { describeReply, summarize } from '../lib/replyStatus'
import { showReply } from '../reply'
import { previewJob, set, useStore } from '../store'
import { useDialogFocus } from './dialogFocus'
import { ExportDialog } from './ExportDialog'
import { GitHubDialog } from './GitHubDialog'
import { GitHubStatusItem, IssueSyncItem, PostAskDialog, SubmitDialog } from './IssueParts'
import { JournalsDialog } from './JournalsDialog'
import { CloseIcon } from './icons'
import { ChecksDialog, DoctorStatusItem, EnvStatusItem, PythonDialog } from './PythonPanel'
import { ReferencesDialog, ReferencesStatusItem } from './ReferencesDialog'

function JournalTemplateStatus() {
  const missing = useStore((s) => s.formats.find((f) => f.own && f.fetch_template))
  const platform = useStore((s) => s.platform)
  if (!missing) return null
  return <button className="status-item" data-tone="warn" title={missingWords(missing, platform)} onClick={openJournals}>Journal template needed</button>
}

function RenderStatus() {
  const format = useStore((s) => s.previewFormat)
  const state = useStore((s) => {
    const job = previewJob(s)
    return job ? s.renders[renderKey(job)] : undefined
  })
  const logOpen = useStore((s) => s.layout.logOpen)
  const comparison = useStore((s) => s.showPdfDiff && s.layout.dockTab === 'paper' ? s.pdfDiff?.status ?? 'idle' : null)
  if (comparison) {
    const titles = { idle: 'PDF changes', building: 'Building PDF diff…', ready: 'PDF diff ready', same: 'No text changes', failed: 'PDF diff failed' }
    return <span className="status-item status-render" data-status={comparison === 'building' ? 'rendering' : comparison}>
      <span className="status-dot" />{titles[comparison]}
    </span>
  }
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

interface BackendVersions {
  appVersion: string
  backendVersion: string
}

function BackendStatusItem({ showVersions }: { showVersions: (versions: BackendVersions) => void }) {
  const backend = useStore((s) => s.backend)
  const appVersion = useStore((s) => s.appVersion)
  const backendVersion = backend.version
  if (backend.state === 'ready' && backendVersion && backendVersionMismatch(appVersion, backendVersion)) {
    return (
      <button className="status-item status-backend" data-tone="warn" onClick={() => showVersions({ appVersion, backendVersion })}>
        <span className="status-dot" />
        Backend version mismatch
      </button>
    )
  }
  const text = backend.state === 'ready' ? 'Backend ready' : backend.state === 'starting' ? 'Backend starting…' : 'Backend stopped'
  return (
    <span className="status-item" data-status={backend.state === 'down' ? 'failed' : 'idle'} title={backend.error ?? `scriptorium ${backend.version ?? ''}`}>
      {text}
    </span>
  )
}

function BackendVersionDialog({ appVersion, backendVersion, close }: BackendVersions & { close: () => void }) {
  const box = useDialogFocus(true)
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label="Backend version mismatch" ref={box} tabIndex={-1} onKeyDown={(e) => e.key === 'Escape' && close()}>
        <header className="dialog-head">
          <span>Backend version mismatch</span>
          <span className="spacer" />
          <button className="icon-button" aria-label="Close" onClick={close}><CloseIcon /></button>
        </header>
        <div className="dialog-body">
          <p className="dialog-text">Scriptorium app {appVersion} is running with backend {backendVersion}.</p>
          <button className="button" onClick={() => { close(); set({ setupOpen: true }) }}>Open Setup…</button>
        </div>
      </div>
    </div>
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
  const running = useStore((s) => s.reviewRuns.filter(live).length)
  const unread = useStore((s) => s.reviewRuns.filter((r) => r.unread).length)
  const pending = useStore((s) => s.draftChats.filter((r) => r.chat.items.some((i) => i.kind === 'ask' && i.state === 'waiting')).length)
  const working = useStore((s) => s.draftChats.filter((r) => r.busy).length)
  const replies = useStore((s) => s.draftChats.filter((r) => r.unread).length)
  if (!asking && (pending || working || replies)) return (
    <button className="status-item status-claude" data-tone={pending || replies ? 'asking' : 'busy'} onClick={() => focusChat('all')}>
      <span className="status-dot" />
      {pending ? `${pending} ${pending === 1 ? 'chat needs' : 'chats need'} input` :
        replies ? `${replies} unread ${replies === 1 ? 'chat' : 'chats'}` :
          `${working} ${working === 1 ? 'chat' : 'chats'} working`}
    </button>
  )
  if (!asking && (running || unread)) return (
    <button className="status-item status-claude" data-tone={running ? 'busy' : 'asking'} onClick={showRuns}>
      <span className="status-dot" />{running ? `${running} reviewing` : `${unread} unread ${unread === 1 ? 'review' : 'reviews'}`}
    </button>
  )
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
  const [progress, setProgress] = useState<string | null>(null)
  const repo = useStore(s => s.info?.repo)
  useEffect(() => {
    setProgress(null)
    return window.api.onBackendProgress(setProgress)
  }, [repo])
  const cursor = useStore((s) => s.cursor)
  const active = useStore((s) => s.active)
  const notice = useStore((s) => s.notice)
  const tone = useStore((s) => s.noticeTone)
  const envOpen = useStore((s) => s.envOpen)
  const checksOpen = useStore((s) => s.checksOpen)
  const referencesOpen = useStore((s) => s.references !== null)
  const [versions, setVersions] = useState<BackendVersions | null>(null)
  return (
    <>
      <footer className="statusbar">
        <RenderStatus />
        {progress && <span className="status-item status-notice" role="status">{progress}</span>}
        <JournalTemplateStatus />
        {notice && (
          <div className="status-notice feedback" data-tone={tone}>
            <span role={tone === 'error' ? 'alert' : 'status'}>{notice}</span>
            <button className="icon-button" aria-label="Dismiss notification" onClick={() => set({ notice: null })}><CloseIcon /></button>
          </div>
        )}
        <span className="spacer" />
        <HistoryStatusItem />
        <VersionStatusItems />
        <SyncStatusItem />
        <ChatStatusItem />
        <IssueSyncItem />
        <GitHubStatusItem />
        <ReplyStatusItem />
        <ReferencesStatusItem />
        <DoctorStatusItem />
        <EnvStatusItem />
        <BackendStatusItem showVersions={setVersions} />
        {active && cursor && (
          <span className="status-item">
            Ln {cursor.line}, Col {cursor.column}
          </span>
        )}
      </footer>
      {/* the dialogs these items open: they cover the window, wherever they are drawn from */}
      <ExportDialog />
      <JournalsDialog />
      {envOpen && <PythonDialog />}
      {checksOpen && <ChecksDialog />}
      {referencesOpen && <ReferencesDialog />}
      <ChangesDialog />
      <UndoDialog />
      <AppliedDialog />
      <SaveDialog />
      <PushDialog />
      <ComparePicker />
      <RestorePaperDialog />
      <LayersDialog />
      <SubmitDialog />
      <PostAskDialog />
      <GitHubDialog />
      <GetLatestDialog />
      <ConflictDialog />
      {versions && <BackendVersionDialog {...versions} close={() => setVersions(null)} />}
    </>
  )
}

export function LogDrawer() {
  const doc = useStore((s) => s.previewDoc)
  const format = useStore((s) => s.previewFormat)
  const key = useStore((s) => {
    const job = previewJob(s)
    return job ? renderKey(job) : ''
  })
  const log = useStore((s) => s.logs[key] ?? '')
  const failure = useStore((s) => (s.renders[key]?.status === 'failed' ? s.renders[key].error : undefined))
  const height = 260
  const body = useRef<HTMLPreElement>(null)
  useEffect(() => {
    if (body.current) body.current.scrollTop = body.current.scrollHeight
  }, [log])
  const name = (f: RenderFormat): string => (f === 'html' ? 'preview' : 'PDF')
  // a command run for the author (the fix for the paper's Python) prints here too, until it is put away
  const task = useStore((s) => s.taskLog)
  const taskRunning = useStore((s) => s.taskRunning)
  const taskBody = useRef<HTMLPreElement>(null)
  useEffect(() => {
    if (taskBody.current) taskBody.current.scrollTop = taskBody.current.scrollHeight
  }, [task])
  if (task !== null) {
    return (
      <section className="log" style={{ height }} aria-label="Command output">
        <header className="log-bar">
          <span>{taskRunning ? 'Running the command…' : 'The command’s output'}</span>
          <span className="spacer" />
          <button className="link" disabled={taskRunning} title="Put this away and show the render log" onClick={() => set({ taskLog: null })}>
            Show the render log
          </button>
          <button className="icon-button" aria-label="Close the log" onClick={() => setLayout({ logOpen: false })}>
            <CloseIcon />
          </button>
        </header>
        <pre className="log-body" ref={taskBody}>
          {task || 'Starting…'}
        </pre>
      </section>
    )
  }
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

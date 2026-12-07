import { TemplateDialog } from './components/TemplateDialog'
import { Setup } from "./components/Setup"
import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react'
import { boot, openPaper, pickPaper, setLayout } from './actions'
import logo from './assets/icon.png'
import { toggleChat } from './chat'
import { AssistantPane } from './components/ChatPane'
import { CitePalette } from './components/CitePalette'
import { CommentMargin } from './components/CommentMargin'
import { Dock } from './components/Dock'
import { EditorPane } from './components/EditorPane'
import { InitPaper } from './components/InitPaper'
import { AssistantIcon, CommentIcon, DockIcon, SidebarIcon } from './components/icons'
import { SendWindows } from './components/SendWindows'
import { ImportReviewDialog } from './components/ImportReviewDialog'
import { currentAssistant } from './lib/assistants'
import { folderBaseName } from './lib/newPaper'
import { isWindows, shortcut } from './lib/platform'
import { NewPaper } from './components/NewPaper'
import { QuickOpen } from './components/QuickOpen'
import { Sidebar } from './components/Sidebar'
import { LogDrawer, StatusBar } from './components/StatusBar'
import { openNewPaper } from './newPaper'
import { openFromGitHub } from './openFromGitHub'
import { OpenFromGitHub } from './components/OpenFromGitHub'
import { hasReplyRounds, useStore } from './store'

const SIDEBAR = { min: 160, max: 420 }
const DOCK = { min: 300, max: 1100 }
const MARGIN = { min: 220, max: 480 }
const CHAT = { min: 280, max: 760 }
type Side = 'sidebar' | 'margin' | 'dock' | 'chat'
const LIMITS = { sidebar: SIDEBAR, margin: MARGIN, dock: DOCK, chat: CHAT }
const WIDTH = { sidebar: 'sidebarWidth', margin: 'marginWidth', dock: 'dockWidth', chat: 'chatWidth' } as const
const NONE: string[] = []

/** A bar between two panes; dragging it resizes the one beside it. */
function Splitter({ side }: { side: Side }) {
  const start = useRef<{ x: number; width: number } | null>(null)
  const onDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    // from the width the pane is drawn at: in a crowded window that is less than the width it was given
    const pane = side === 'sidebar' ? e.currentTarget.previousElementSibling : e.currentTarget.nextElementSibling
    start.current = { x: e.clientX, width: (pane as HTMLElement | null)?.offsetWidth || useStore.getState().layout[WIDTH[side]] }
    e.currentTarget.setPointerCapture(e.pointerId)
    document.body.classList.add('resizing')
  }
  const width = (e: ReactPointerEvent<HTMLDivElement>): number => {
    const from = start.current!
    const moved = e.clientX - from.x
    const limits = LIMITS[side]
    // the sidebar grows to the right; the panes right of the editor grow to the left
    const next = side === 'sidebar' ? from.width + moved : from.width - moved
    return Math.round(Math.max(limits.min, Math.min(limits.max, next)))
  }
  const onMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (!start.current) return
    setLayout({ [WIDTH[side]]: width(e) }, false)
  }
  const onUp = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (!start.current) return
    setLayout({ [WIDTH[side]]: width(e) })
    start.current = null
    document.body.classList.remove('resizing')
  }
  return (
    <div
      className="splitter"
      role="separator"
      aria-orientation="vertical"
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
    />
  )
}

function TitleBar() {
  const info = useStore((s) => s.info)
  const platform = useStore((s) => s.platform)
  const layout = useStore((s) => s.layout)
  const hasRounds = useStore((s) => hasReplyRounds(s.rounds))
  const hasMargin = useStore((s) => s.rounds.length > 0 || s.commentDrafts.length > 0 || s.composer !== null)
  const who = useStore((s) => currentAssistant(s.assist)?.name ?? 'Claude')
  // with its pane put away, the button says when the assistant waits for a say
  const asking = useStore((s) => s.chat.items.some((item) => item.kind === 'ask' && item.state === 'waiting'))
  return (
    <header className="titlebar">
      <div className="titlebar-lights" />
      {info && (
        <button
          className={'icon-button' + (layout.sidebarOpen ? ' on' : '')}
          title={`Show or hide the sidebar (${shortcut('sidebar', platform)})`}
          aria-pressed={layout.sidebarOpen}
          onClick={() => setLayout({ sidebarOpen: !layout.sidebarOpen })}
        >
          <SidebarIcon />
        </button>
      )}
      <div className="titlebar-title" title={info?.repo}>
        {info ? info.name : 'Scriptorium'}
      </div>
      {info && hasMargin && (
        <button
          className={'icon-button' + (layout.marginOpen ? ' on' : '')}
          title={`Show or hide the review comments (${shortcut('comments', platform)})`}
          aria-pressed={layout.marginOpen}
          onClick={() => setLayout({ marginOpen: !layout.marginOpen })}
        >
          <CommentIcon />
        </button>
      )}
      {info && (
        <button
          className={'icon-button' + (layout.dockOpen ? ' on' : '')}
          title={`Show or hide the preview${hasRounds ? ' and the reply' : ''} (${shortcut('preview', platform)})`}
          aria-pressed={layout.dockOpen}
          onClick={() => setLayout({ dockOpen: !layout.dockOpen })}
        >
          <DockIcon />
        </button>
      )}
      {info && (
        <button
          className={'icon-button assistant-toggle' + (layout.chatOpen ? ' on' : '') + (asking && !layout.chatOpen ? ' asking' : '')}
          title={asking && !layout.chatOpen ? `${who} is waiting for your say. Show the assistant (${shortcut('assistant', platform)})` : `Show or hide the assistant (${shortcut('assistant', platform)})`}
          aria-label="Show or hide the assistant"
          aria-pressed={layout.chatOpen}
          onClick={toggleChat}
        >
          <AssistantIcon />
        </button>
      )}
    </header>
  )
}

function Welcome() {
  const phase = useStore((s) => s.phase)
  const platform = useStore((s) => s.platform)
  const error = useStore((s) => s.openError)
  const notice = useStore((s) => s.notice)
  const recent = useStore((s) => s.settings?.recent ?? NONE)
  if (phase === 'loading' || phase === 'opening') {
    return <div className="welcome">{phase === 'opening' && <p className="welcome-note">Opening the paper…</p>}</div>
  }
  return (
    <div className="welcome">
      <img className="welcome-logo" src={logo} alt="" width={112} height={112} />
      <h1>Scriptorium</h1>
      <p className="welcome-note">Write, run and review a Quarto manuscript in one window.</p>
      {error && (
        <p className="welcome-error" role="alert">
          {error}
        </p>
      )}
      {notice && <p className="welcome-note" role="status">{notice}</p>}
      <div className="welcome-buttons">
        <button className="button primary" onClick={() => void pickPaper()}>
          Open Paper…
        </button>
        <button className="button" onClick={() => void openNewPaper()}>
          New Paper…
        </button>
        <button className="button" onClick={() => void openFromGitHub()}>
          Open from GitHub…
        </button>
      </div>
      {recent.length > 0 && (
        <div className="recent">
          <div className="recent-title">Recent</div>
          {recent.map((folder) => (
            <button key={folder} className="recent-row" title={folder} onClick={() => void openPaper(folder)}>
              <span>{isWindows(platform) ? folderBaseName(folder, platform) : folder.slice(folder.lastIndexOf('/') + 1)}</span>
              <span className="recent-path">{folder.replace(/^\/Users\/[^/]+/, '~')}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export function App() {
  const phase = useStore((s) => s.phase)
  const layout = useStore((s) => s.layout)
  const quickOpen = useStore((s) => s.quickOpen)
  const citing = useStore((s) => s.cite !== null)
  // a comment being written, or drafts waiting to be sent, have the margin even in a paper with no rounds
  const hasMargin = useStore((s) => s.rounds.length > 0 || s.commentDrafts.length > 0 || s.composer !== null)

  useEffect(() => {
    void boot()
  }, [])

  return (
    <div className="app">
      <TitleBar />
      {phase !== 'ready' ? (
        <Welcome />
      ) : (
        <>
          <main className="workspace">
            {layout.sidebarOpen && (
              <>
                <div className="pane" style={{ width: layout.sidebarWidth }}>
                  <Sidebar />
                </div>
                <Splitter side="sidebar" />
              </>
            )}
            <div className="pane center">
              <EditorPane />
              {layout.logOpen && <LogDrawer />}
            </div>
            {hasMargin && layout.marginOpen && (
              <>
                <Splitter side="margin" />
                <div className="pane" style={{ width: layout.marginWidth }}>
                  <CommentMargin />
                </div>
              </>
            )}
            {layout.dockOpen && (
              <>
                <Splitter side="dock" />
                <div className="pane" style={{ width: layout.dockWidth }}>
                  <Dock />
                </div>
              </>
            )}
            {/* the assistant's pane stays loaded while put away: what it is in the middle of goes on */}
            {layout.chatOpen && <Splitter side="chat" />}
            <div className="pane" style={{ width: layout.chatWidth, display: layout.chatOpen ? undefined : 'none' }}>
              <AssistantPane />
            </div>
          </main>
          <StatusBar />
          {quickOpen && <QuickOpen />}
          {citing && <CitePalette />}
          <SendWindows />
          <ImportReviewDialog />
          <TemplateDialog />
        </>
      )}
      <NewPaper />
      <InitPaper />
      <OpenFromGitHub />
      <Setup />
    </div>
  )
}

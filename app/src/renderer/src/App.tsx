import { TemplateDialog } from './components/TemplateDialog'
import { Setup } from "./components/Setup"
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { boot, openPaper, pickPaper, setLayout, toggleDock } from './actions'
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
import { chatsCoverPaper, dockVisible, hasReplyRounds, multiChatGrid, set, useStore } from './store'
import { commentDisplay, toggleComments } from './reviews'
import { reservedWidth, type commentMode } from './lib/commentRail'

const SIDEBAR = { min: 160, max: 420 }
const DOCK = { min: 300, max: 1100 }
const MARGIN = { min: 240, max: 480 }
const CHAT = { min: 280, max: 760 }
type Side = 'sidebar' | 'margin' | 'dock' | 'chat' | 'grid'
const LIMITS = { sidebar: SIDEBAR, margin: MARGIN, dock: DOCK, chat: CHAT, grid: { min: 480, max: 1300 } }
const WIDTH = { sidebar: 'sidebarWidth', margin: 'marginWidth', dock: 'dockWidth', chat: 'chatWidth', grid: 'chatGridWidth' } as const
const NONE: string[] = []

/** A bar between two panes; dragging it resizes the one beside it. */
function Splitter({ side }: { side: Side }) {
  const start = useRef<{ x: number; width: number } | null>(null)
  const onDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    // from the width the pane is drawn at: in a crowded window that is less than the width it was given
    const pane = side === 'sidebar' ? e.currentTarget.previousElementSibling : e.currentTarget.nextElementSibling
    start.current = { x: e.clientX, width: (pane as HTMLElement | null)?.offsetWidth || useStore.getState().layout[WIDTH[side]] || LIMITS[side].min }
    e.currentTarget.setPointerCapture(e.pointerId)
    document.body.classList.add('resizing')
  }
  const width = (e: ReactPointerEvent<HTMLDivElement>): number => {
    const from = start.current!
    const moved = e.clientX - from.x
    const limits = LIMITS[side]
    // the sidebar grows to the right; the panes right of the editor grow to the left
    const next = side === 'sidebar' ? from.width + moved : from.width - moved
    // A drag must not collapse its own splitter while the pointer is captured.
    const max = side === 'margin' ? Math.min(limits.max, window.innerWidth - reservedWidth(useStore.getState().layout)) : limits.max
    return Math.round(Math.max(limits.min, Math.min(max, next)))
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

function TitleBar({ mode }: { mode: ReturnType<typeof commentMode> }) {
  const openCount = useStore((s) => s.rounds.reduce((n, r) => n + r.open, 0))
  const covered = useStore(chatsCoverPaper)
  const previewVisible = useStore(dockVisible)
  const markersVisible = !covered && mode !== 'hidden'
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
          className={'comments-toggle' + (markersVisible ? ' on' : '')}
          title={`${markersVisible ? 'Hide' : 'Show'} review comments (${shortcut('comments', platform)}) · ${openCount} open in this paper`}
          aria-label={`${markersVisible ? 'Hide' : 'Show'} review comments, ${openCount} open in this paper`}
          aria-pressed={markersVisible}
          onClick={toggleComments}
        >
          <CommentIcon /> Comments <span>{openCount}</span>
        </button>
      )}
      {info && (
        <button
          className={'icon-button' + (previewVisible ? ' on' : '')}
          title={`Show or hide the preview${hasRounds ? ' and the reply' : ''} (${shortcut('preview', platform)})`}
          aria-pressed={previewVisible}
          onClick={toggleDock}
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
  const grid = useStore(multiChatGrid)
  const quickOpen = useStore((s) => s.quickOpen)
  const citing = useStore((s) => s.cite !== null)
  // a comment being written, or drafts waiting to be sent, have the margin even in a paper with no rounds
  const hasMargin = useStore((s) => s.rounds.length > 0 || s.commentDrafts.length > 0 || s.composer !== null)

  const [width, setWidth] = useState(window.innerWidth)
  const mode = useStore((s) => commentDisplay(s, width))
  const tight = width < reservedWidth(layout) + layout.marginWidth
  useLayoutEffect(() => {
    const resize = () => setWidth(window.innerWidth)
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])
  // Crossing the width threshold puts the thread away until the next click.
  useLayoutEffect(() => { set({ commentReveal: false }) }, [tight])

  useEffect(() => {
    void boot()
  }, [])

  return (
    <div className="app">
      <TitleBar mode={mode} />
      {phase !== 'ready' ? (
        <Welcome />
      ) : (
        <>
          <main className="workspace" data-comments={hasMargin ? mode : 'hidden'}>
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
            {hasMargin && mode === 'inline' && <Splitter side="margin" />}
            {hasMargin && mode !== 'hidden' && (
              <div className="comment-slot" style={{ width: mode === 'inline' ? layout.marginWidth : 32 }}>
                <CommentMargin mode={mode} />
              </div>
            )}
            {layout.dockOpen && (
              <>
                {!grid && <Splitter side="dock" />}
                <div className="pane preview-slot" style={{ width: layout.dockWidth, display: grid ? 'none' : undefined }}>
                  <Dock />
                </div>
              </>
            )}
            {/* the assistant's pane stays loaded while put away: what it is in the middle of goes on */}
            {layout.chatOpen && <Splitter side={grid ? 'grid' : 'chat'} />}
            <div className="pane chat-slot" style={{
              width: grid ? layout.chatGridWidth ?? Math.max(620, layout.chatWidth + layout.dockWidth) : layout.chatWidth,
              display: layout.chatOpen ? undefined : 'none',
            }}>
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

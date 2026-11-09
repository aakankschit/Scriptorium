import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react'
import { boot, openPaper, pickPaper, setLayout } from './actions'
import logo from './assets/icon.png'
import { EditorPane } from './components/EditorPane'
import { DockIcon, SidebarIcon } from './components/icons'
import { PreviewPane } from './components/PreviewPane'
import { QuickOpen } from './components/QuickOpen'
import { Sidebar } from './components/Sidebar'
import { LogDrawer, StatusBar } from './components/StatusBar'
import { useStore } from './store'

const SIDEBAR = { min: 160, max: 420 }
const DOCK = { min: 300, max: 1100 }
const NONE: string[] = []

/** A bar between two panes; dragging it resizes the one beside it. */
function Splitter({ side }: { side: 'sidebar' | 'dock' }) {
  const start = useRef<{ x: number; width: number } | null>(null)
  const onDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const layout = useStore.getState().layout
    start.current = { x: e.clientX, width: side === 'sidebar' ? layout.sidebarWidth : layout.dockWidth }
    e.currentTarget.setPointerCapture(e.pointerId)
    document.body.classList.add('resizing')
  }
  const width = (e: ReactPointerEvent<HTMLDivElement>): number => {
    const from = start.current!
    const moved = e.clientX - from.x
    const limits = side === 'sidebar' ? SIDEBAR : DOCK
    const next = side === 'sidebar' ? from.width + moved : from.width - moved
    return Math.round(Math.max(limits.min, Math.min(limits.max, next)))
  }
  const onMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (!start.current) return
    setLayout(side === 'sidebar' ? { sidebarWidth: width(e) } : { dockWidth: width(e) }, false)
  }
  const onUp = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (!start.current) return
    setLayout(side === 'sidebar' ? { sidebarWidth: width(e) } : { dockWidth: width(e) })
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
  const layout = useStore((s) => s.layout)
  return (
    <header className="titlebar">
      <div className="titlebar-lights" />
      {info && (
        <button
          className={'icon-button' + (layout.sidebarOpen ? ' on' : '')}
          title="Show or hide the sidebar (⌃⌘S)"
          aria-pressed={layout.sidebarOpen}
          onClick={() => setLayout({ sidebarOpen: !layout.sidebarOpen })}
        >
          <SidebarIcon />
        </button>
      )}
      <div className="titlebar-title" title={info?.repo}>
        {info ? info.name : 'Scriptorium'}
      </div>
      {info && (
        <button
          className={'icon-button' + (layout.dockOpen ? ' on' : '')}
          title="Show or hide the preview (⌥⌘P)"
          aria-pressed={layout.dockOpen}
          onClick={() => setLayout({ dockOpen: !layout.dockOpen })}
        >
          <DockIcon />
        </button>
      )}
    </header>
  )
}

function Welcome() {
  const phase = useStore((s) => s.phase)
  const error = useStore((s) => s.openError)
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
      <button className="button primary" onClick={() => void pickPaper()}>
        Open Paper…
      </button>
      {recent.length > 0 && (
        <div className="recent">
          <div className="recent-title">Recent</div>
          {recent.map((folder) => (
            <button key={folder} className="recent-row" title={folder} onClick={() => void openPaper(folder)}>
              <span>{folder.slice(folder.lastIndexOf('/') + 1)}</span>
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
            {layout.dockOpen && (
              <>
                <Splitter side="dock" />
                <div className="pane" style={{ width: layout.dockWidth }}>
                  <PreviewPane />
                </div>
              </>
            )}
          </main>
          <StatusBar />
          {quickOpen && <QuickOpen />}
        </>
      )}
    </div>
  )
}

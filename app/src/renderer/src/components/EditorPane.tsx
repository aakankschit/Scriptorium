import { useEffect, useRef } from 'react'
import { frontMatterEnd, sourceChunks } from '@shared/textmatch'
import { closeFile, keepMine, openFile, reloadFromDisk } from '../actions'
import { editor } from '../editor/controller'
import { selectAtLine } from '../reviews'
import { dockTab, documentOf, get, set, useStore } from '../store'
import { preview } from './PreviewPane'
import { CloseIcon } from './icons'

function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

function Tabs() {
  const tabs = useStore((s) => s.tabs)
  const active = useStore((s) => s.active)
  const dirty = useStore((s) => s.dirty)
  // two open files with one name show their folders too
  const names = tabs.map(baseName)
  return (
    <div className="tabs" role="tablist">
      {tabs.map((path, i) => (
        <div
          key={path}
          role="tab"
          aria-selected={path === active}
          className={'tab' + (path === active ? ' active' : '')}
          title={path}
          onClick={() => void openFile(path)}
          onAuxClick={(e) => e.button === 1 && closeFile(path)}
        >
          <span className="tab-name">{names.indexOf(names[i]) !== names.lastIndexOf(names[i]) ? path : names[i]}</span>
          <button
            className={'tab-close' + (dirty[path] ? ' dirty' : '')}
            aria-label={'Close ' + names[i]}
            onClick={(e) => {
              e.stopPropagation()
              closeFile(path)
            }}
          >
            <span className="dot" />
            <CloseIcon />
          </button>
        </div>
      ))}
    </div>
  )
}

function Conflict({ path }: { path: string }) {
  return (
    <div className="banner warn" role="alert">
      <span>This file changed on disk while you were editing it.</span>
      <button onClick={() => reloadFromDisk(path)}>Load the version on disk</button>
      <button onClick={() => keepMine(path)}>Keep my edits</button>
    </div>
  )
}

/** Tell the preview which sentence the cursor is on, once it has rested there. */
function syncPreview(): void {
  const { syncScroll, previewFormat, previewDoc, info, layout } = get()
  const at = editor.cursor()
  if (!at || !syncScroll || previewFormat !== 'html' || !layout.dockOpen || dockTab(get()) !== 'paper') return
  if (documentOf(info, at.path)?.path !== previewDoc) return
  const text = editor.text(at.path) ?? ''
  const inFrontMatter = at.line <= frontMatterEnd(text.split('\n', at.line + 200))
  const chunks = sourceChunks(at.lineText, inFrontMatter)
  if (chunks.length) preview.syncTo(chunks)
}

export function EditorPane() {
  const host = useRef<HTMLDivElement>(null)
  const active = useStore((s) => s.active)
  const conflict = useStore((s) => (s.active ? !!s.conflicts[s.active] : false))

  useEffect(() => {
    if (!host.current) return
    editor.attach(host.current)
    let timer: ReturnType<typeof setTimeout> | undefined
    let last = ''
    const stop = editor.onCursor((info) => {
      set({ cursor: { line: info.line, column: info.column } })
      // arriving on a line a comment is about selects that comment
      const here = info.path + ':' + info.line
      if (here !== last) selectAtLine(info.path, info.line)
      last = here
      clearTimeout(timer)
      timer = setTimeout(syncPreview, 350)
    })
    return () => {
      stop()
      clearTimeout(timer)
      editor.detach()
    }
  }, [])

  return (
    <div className="editor-pane">
      <Tabs />
      {active && conflict && <Conflict path={active} />}
      <div className="editor-host" ref={host} style={{ display: active ? undefined : 'none' }} />
      {!active && <div className="empty">Choose a file in the sidebar, or press ⌘P.</div>}
    </div>
  )
}

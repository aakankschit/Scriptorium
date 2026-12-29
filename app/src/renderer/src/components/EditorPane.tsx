import { CompareBanner, EditNavigator } from './HistoryParts'
import { useEffect, useRef } from 'react'
import { frontMatterEnd, sourceChunks } from '@shared/textmatch'
import { closeFile, keepMine, openFile, reloadFromDisk } from '../actions'
import { answerAsk, hideProposal } from '../chat'
import { editor } from '../editor/controller'
import { currentAssistant } from '../lib/assistants'
import { shortcut } from '../lib/platform'
import { openNewPaper } from '../newPaper'
import { selectAtLine } from '../reviews'
import { commentMenu } from '../issues'
import { dockTab, dockVisible, documentOf, get, set, useStore } from '../store'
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

/** Over the editor while it shows an edit the assistant has asked to make: what this is, and the author's say. */
function Proposal({ askId, path }: { askId: string; path: string }) {
  const who = useStore((s) => currentAssistant(s.assist)?.name ?? 'Claude')
  return (
    <div className="banner proposal" role="status">
      <span title="Added text is marked green; removed text is shown in red where it stood.">
        {who}’s edit to {baseName(path)}, <b>not made yet</b>
      </span>
      <button onClick={() => answerAsk(askId, { allow: 'once' }, 'Accepted')}>Accept</button>
      <button onClick={() => answerAsk(askId, { deny: '' }, 'Rejected')}>Reject</button>
      <button title="Go back to the file as it is. The edit still waits in the chat." onClick={hideProposal}>
        Back to the file
      </button>
    </div>
  )
}

/** Tell the preview which sentence the cursor is on, once it has rested there. */
function syncPreview(): void {
  const { syncScroll, previewFormat, previewDoc, info } = get()
  const at = editor.cursor()
  if (!at || !syncScroll || get().showPdfDiff || previewFormat !== 'html' || !dockVisible(get()) || dockTab(get()) !== 'paper') return
  if (documentOf(info, at.path)?.path !== previewDoc) return
  const text = editor.text(at.path) ?? ''
  const inFrontMatter = at.line <= frontMatterEnd(text.split('\n', at.line + 200))
  const chunks = sourceChunks(at.lineText, inFrontMatter)
  if (chunks.length) preview.syncTo(chunks)
}

export function EditorPane() {
  const host = useRef<HTMLDivElement>(null)
  const platform = useStore((s) => s.platform)
  const active = useStore((s) => s.active)
  const info = useStore((s) => s.info)
  const conflict = useStore((s) => (s.active ? !!s.conflicts[s.active] : false))
  const proposal = useStore((s) => s.proposal)

  useEffect(() => {
    if (!host.current) return
    editor.attach(host.current)
    let timer: ReturnType<typeof setTimeout> | undefined
    let last = ''
    const stop = editor.onCursor((info) => {
      set({ cursor: { line: info.line, column: info.column } })
      // Highlight the marker under the cursor while comments are minimized.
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
      {proposal && proposal.path === active && <Proposal askId={proposal.askId} path={proposal.path} />}
      {active && !(proposal && proposal.path === active) && <CompareBanner path={active} />}
      {!proposal && <EditNavigator />}
      <div className="editor-host" ref={host} style={{ display: active ? undefined : 'none' }}
        onContextMenu={(event) => {
          const target = event.target as HTMLElement
          if (target.closest('.cm-content') && !target.closest('button, input, textarea, [contenteditable="false"]')) {
            void commentMenu(event.nativeEvent)
          }
        }} />
      {!active && (
        <div className="empty">
          {info && !info.documents.length && !info.has_config ? (
            info.empty ? (
              <>
                <p>This folder has no paper yet.</p>
                <button className="button primary" onClick={() => void openNewPaper({ parent: info.repo, inPlace: true })}>
                  New Paper in This Folder…
                </button>
              </>
            ) : (
              <>
                <p>This folder is not set up for Scriptorium yet.</p>
                <button className="button primary" onClick={() => set({ initOpen: true })}>Set Up This Folder…</button>
              </>
            )
          ) : (
            `Choose a file in the sidebar, or press ${shortcut('quickOpen', platform)}.`
          )}
        </div>
      )}
    </div>
  )
}

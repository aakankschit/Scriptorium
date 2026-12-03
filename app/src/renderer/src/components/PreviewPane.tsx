import type { WebviewTag } from 'electron'
import { useEffect, useRef, useState } from 'react'
import { findSourceLine } from '@shared/textmatch'
import { PREPRINT, renderKey, type RenderFormat, type RenderState } from '@shared/types'
import { openFile, renderPdf, requestRender, setLayout, setPreviewDoc, setPreviewFormat } from '../actions'
import { editor } from '../editor/controller'
import { choosePdfStyle } from '../formats'
import { openJournals } from '../journals'
import { formatName, layoutName, layoutNote, menuGroups, missingWords } from '../lib/formats'
import { absoluteFileUrl } from '../lib/paths'
import { shortcut } from '../lib/platform'
import { get, previewJob, set, useStore } from '../store'
import { ChevronIcon, LinkIcon, RefreshIcon } from './icons'

/** How the editor reaches the preview that is showing. */
export const preview = {
  syncTo: (_chunks: string[]): void => {},
}

function fileUrl(path: string, version: number, format: RenderFormat, platform: NodeJS.Platform): string {
  const url = absoluteFileUrl(path, platform) + '?v=' + version
  // the PDF viewer: no thumbnail strip, pages fitted to the pane's width
  return format === 'pdf' ? url + '#navpanes=0&view=FitH' : url
}

/** A double-click in the preview: go to the source line it came from. */
function jumpToSource(block: string, at: number): void {
  const { info, previewDoc, texts } = get()
  const doc = info?.documents.find((d) => d.path === previewDoc)
  if (!doc) return
  const files = doc.files.map((f) => ({ path: f.path, text: editor.text(f.path) ?? texts[f.path] ?? '' }))
  const found = findSourceLine(files, block, at)
  if (found) void openFile(found.path, found.line)
}

/** One page or PDF on disk in a <webview>, reloaded when its version goes up.
 * With `follow`, it is the paper's preview: the editor's cursor moves it, and a
 * double-click in it moves the editor. `css` restyles a page that is not ours. */
export function Viewer(props: {
  output: string | undefined
  version: number
  format: RenderFormat
  hidden: boolean
  follow?: boolean
  css?: string
}) {
  const { output, version, format, hidden, follow = false } = props
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<WebviewTag | null>(null)
  const scroll = useRef(0)
  const css = useRef(props.css)
  css.current = props.css
  const preload = useStore((s) => s.previewPreload)
  const platform = useStore((s) => s.platform)

  useEffect(() => {
    if (!host.current || !output || !preload) return
    const url = fileUrl(output, version, format, platform)
    if (view.current) {
      view.current.src = url
      return
    }
    const webview = document.createElement('webview') as WebviewTag
    webview.setAttribute('preload', preload)
    webview.setAttribute('src', url)
    webview.addEventListener('dom-ready', () => {
      if (css.current) void webview.insertCSS(css.current)
      if (format === 'html' && scroll.current > 0) webview.send('scroll:restore', scroll.current)
    })
    webview.addEventListener('ipc-message', (event) => {
      if (event.channel === 'preview:scroll') scroll.current = event.args[0] as number
      if (follow && event.channel === 'sync:from') {
        const { block, at } = event.args[0] as { block: string; at: number }
        jumpToSource(block, at)
      }
    })
    host.current.appendChild(webview)
    view.current = webview
  }, [output, version, preload, format, follow, platform])

  // a different document is a different page: start again from the top
  useEffect(() => {
    scroll.current = 0
  }, [output])

  useEffect(() => {
    if (!follow || format !== 'html' || hidden) return
    preview.syncTo = (chunks) => view.current?.send('sync:to', chunks)
    return () => {
      preview.syncTo = () => {}
    }
  }, [follow, format, hidden])

  useEffect(
    () => () => {
      view.current?.remove()
      view.current = null
    },
    [],
  )

  return <div className="viewer" ref={host} style={{ display: hidden || !output ? 'none' : undefined }} />
}

function describe(state: RenderState | undefined): string {
  if (!state || state.status === 'idle') return ''
  if (state.status === 'queued') return 'Waiting…'
  if (state.status === 'rendering') return 'Rendering…'
  const when = state.finishedAt
    ? new Date(state.finishedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : ''
  if (state.status === 'failed') return 'Failed ' + when
  return `${state.seconds} s · ${when}`
}

export function Segmented<T extends string>(props: {
  label: string
  value: T
  options: { value: T; label: string }[]
  onChange: (value: T) => void
}) {
  return (
    <div className="segmented" role="radiogroup" aria-label={props.label}>
      {props.options.map((o) => (
        <button
          key={o.value}
          role="radio"
          aria-checked={o.value === props.value}
          className={o.value === props.value ? 'on' : ''}
          onClick={() => props.onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

function showLog(): void {
  setLayout({ logOpen: true })
}

/** Which format the PDF is set in, and the menu to set it in another: the paper's own, or a journal
 * in one of its layouts. The list says what each unavailable format needs. */
function FormatMenu() {
  const formats = useStore((s) => s.formats)
  const platform = useStore((s) => s.platform)
  const style = useStore((s) => s.pdfStyle)
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent): void => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('mousedown', away)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('mousedown', away)
      window.removeEventListener('keydown', key)
    }
  }, [open])
  if (formats.length < 2) return null
  const current = formats.find((f) => f.id === style)
  return (
    <div className="format-menu" ref={box}>
      <button className="format-button" aria-haspopup="menu" aria-expanded={open} title={`The PDF is set in ${formatName(current)}. Click to set it as a journal sets it.`} onClick={() => setOpen(!open)}>
        <span className="format-current">{!current || current.id === PREPRINT ? 'Own format' : `${current.label} · ${current.layout} layout`}</span>
        <ChevronIcon open={open} />
      </button>
      {open && (
        <div className="format-list" role="menu" aria-label="PDF format">
          {menuGroups(formats).map((group) => (
            <div key={group.key} className="format-group" role="group" aria-label={group.title}>
              <div className="format-group-title">
                {group.title}
                {group.own && <span className="pick-state ready">this paper’s journal</span>}
              </div>
              {group.formats.map((f) => (
                <button
                  key={f.id}
                  role="menuitemradio"
                  aria-checked={f.id === style}
                  className={'format-item' + (f.id === style ? ' on' : '')}
                  disabled={!f.available}
                  onClick={() => {
                    setOpen(false)
                    void choosePdfStyle(f.id)
                  }}
                >
                  <span className="format-item-title">{layoutName(f)}</span>
                  <span className="format-item-note">{f.available ? layoutNote(f) : missingWords(f, platform)}</span>
                </button>
              ))}
            </div>
          ))}
          <div className="format-group">
            <button
              role="menuitem"
              className="format-item"
              onClick={() => {
                setOpen(false)
                openJournals()
              }}
            >
              <span className="format-item-title">Journals…</span>
              <span className="format-item-note">Add a journal, or choose this paper’s</span>
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

export function PreviewPane() {
  const info = useStore((s) => s.info)
  const platform = useStore((s) => s.platform)
  const doc = useStore((s) => s.previewDoc)
  const format = useStore((s) => s.previewFormat)
  const syncScroll = useStore((s) => s.syncScroll)
  const html = useStore((s) => (doc ? s.renders[renderKey({ doc, format: 'html' })] : undefined))
  const pdfStyle = useStore((s) => s.pdfStyle)
  const pdf = useStore((s) => {
    const job = previewJob(s, 'pdf')
    return job ? s.renders[renderKey(job)] : undefined
  })
  const savedAt = useStore((s) => (doc ? (s.savedAt[doc] ?? 0) : 0))
  const state = format === 'html' ? html : pdf
  const busy = state?.status === 'rendering' || state?.status === 'queued'
  const pdfBehind =
    format === 'pdf' && !!pdf?.output && !busy && (savedAt > (pdf.finishedAt ?? 0) || (html?.finishedAt ?? 0) > (pdf.finishedAt ?? 0) + 1000)

  if (!info || !doc) return <section className="dock-page" />
  return (
    <section className="dock-page" aria-label="Preview">
      <div className="dock-bar">
        {info.documents.length > 1 && (
          <Segmented
            label="Document"
            value={doc}
            options={info.documents.map((d) => ({ value: d.path, label: d.title === 'Supporting Information' ? 'SI' : d.title }))}
            onChange={setPreviewDoc}
          />
        )}
        <Segmented
          label="Format"
          value={format}
          options={[
            { value: 'html', label: 'Preview' },
            { value: 'pdf', label: 'PDF' },
          ]}
          onChange={setPreviewFormat}
        />
        {format === 'pdf' && <FormatMenu />}
        <span className="dock-status" data-status={state?.status ?? 'idle'}>
          {describe(state)}
        </span>
        <span className="spacer" />
        {format === 'html' && (
          <button
            className={'icon-button' + (syncScroll ? ' on' : '')}
            title={syncScroll ? 'The preview follows the cursor. Click to stop.' : 'Make the preview follow the cursor'}
            aria-pressed={syncScroll}
            onClick={() => set({ syncScroll: !syncScroll })}
          >
            <LinkIcon />
          </button>
        )}
        <button
          className="icon-button"
          title={format === 'html' ? `Render the preview again (${shortcut('renderHtml', platform)})` : `Render the PDF (${shortcut('renderPdf', platform)})`}
          disabled={busy}
          onClick={() => (format === 'html' ? requestRender('html') : void renderPdf())}
        >
          <RefreshIcon />
        </button>
      </div>

      {state?.status === 'ok' && !!state.notes?.length && (
        <details key={state.output} className="render-notes">
          <summary>Render notes ({state.notes.length})</summary>
          <ul>{state.notes.map((note, i) => <li key={i}>{note}</li>)}</ul>
        </details>
      )}
      {state?.status === 'failed' && state.output && (
        <div className="banner warn" role="alert">
          <span>The last render failed. This is the one before it.</span>
          <button onClick={showLog}>Show the log</button>
        </div>
      )}
      {pdfBehind && (
        <div className="banner">
          <span>The text has changed since this PDF was rendered.</span>
          <button onClick={() => void renderPdf()}>Render PDF</button>
        </div>
      )}

      <div className="dock-body">
        <Viewer key={'html:' + doc} output={html?.output} version={html?.outputVersion ?? 0} format="html" hidden={format !== 'html'} follow />
        <Viewer key={'pdf:' + doc + ':' + pdfStyle} output={pdf?.output} version={pdf?.outputVersion ?? 0} format="pdf" hidden={format !== 'pdf'} />
        {!state?.output && (
          <div className="empty">
            {state?.status === 'failed' ? (
              <>
                <p className="empty-title">The render failed.</p>
                <pre className="error-tail">{state.error}</pre>
                <button className="button" onClick={showLog}>
                  Show the whole log
                </button>
              </>
            ) : busy ? (
              <p>Rendering {format === 'html' ? 'the preview' : 'the PDF'}…</p>
            ) : format === 'pdf' ? (
              <>
                <p>No PDF yet.</p>
                <button className="button primary" onClick={() => void renderPdf()}>
                  Render PDF
                </button>
              </>
            ) : (
              <p>No preview yet.</p>
            )}
          </div>
        )}
      </div>
    </section>
  )
}

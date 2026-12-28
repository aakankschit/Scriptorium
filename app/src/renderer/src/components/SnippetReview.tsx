import { useState } from 'react'
import { editor } from '../editor/controller'
import { snippetChange } from '../lib/qmdCells'
import { useStore } from '../store'
import { EditDiff } from './EditDiff'

/** Only offered on a completed reply in the paper chat. Preview first, then
 * require the exact same buffer and range on acceptance. No file IO or execution. */
export function SnippetReview({ snippet }: { snippet: { lang: string; text: string } }) {
  const [preview, setPreview] = useState<{ file: string; before: string; from: number; to: number } | null>(null)
  const [applied, setApplied] = useState(false)
  const active = useStore((s) => s.active)
  const cursor = useStore((s) => s.cursor)
  const blocked = useStore((s) => s.proposal || s.applyingDraft || (s.active && s.conflicts[s.active]))
  if (applied) return <div className="chat-note">Applied in the editor. Save or undo it there.</div>
  if (!active || !cursor || blocked || !/\.qmd$/i.test(active) || editor.active !== active) return null
  const before = editor.text(active)
  if (!before) return null
  const selection = editor.selection()
  const change = snippetChange(before, cursor.line, selection, snippet)
  if (!change) return null
  const { from, to, insert, after, startLine, label } = change
  const target = selection ? 'selection' : 'block'
  if (!preview || preview.file !== active || preview.before !== before || preview.from !== from || preview.to !== to) {
    return <button className="chip-button" onClick={() => setPreview({ file: active, before, from, to })}>
      Review {target} replacement · {label ?? 'L' + startLine}
    </button>
  }
  return (
    <div className="ask" role="group" aria-label="Review code replacement">
      <EditDiff edit={{ path: active, before, after, created: false }} />
      <div className="ask-row">
        <button className="chip-button primary" onClick={() => {
          if (editor.active === active && editor.text(active) === before && !editor.proposing && editor.replaceRange(active, from, to, insert)) {
            setApplied(true)
            editor.focus()
          } else setPreview(null)
        }}>Replace {target}</button>
        <button className="chip-button" onClick={() => setPreview(null)}>Cancel</button>
      </div>
    </div>
  )
}

import { useMemo } from 'react'
import type { EditPreview } from '@shared/types'
import { diffCount, diffLines, type DiffLine } from '../lib/diff'

function Line({ line }: { line: DiffLine }) {
  return (
    <div className={'diff-line ' + line.kind}>
      <span className="diff-no">{line.no}</span>
      <span className="diff-mark">{line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ''}</span>
      <span className="diff-text">
        {line.pieces ? line.pieces.map((piece, i) => (piece.changed ? <mark key={i}>{piece.text}</mark> : <span key={i}>{piece.text}</span>)) : line.text || ' '}
      </span>
    </div>
  )
}

/** What an edit changes, as the lines taken out and put in. `open` shows it, or its file, in the editor. */
export function EditDiff({ edit, open, hint }: { edit: EditPreview; open?: () => void; hint?: string }) {
  const hunks = useMemo(() => diffLines(edit.before, edit.after), [edit])
  const count = diffCount(hunks)
  return (
    <div className="diff">
      <div className="diff-head">
        {open ? <button className="link" title={hint} onClick={open}>{edit.path}</button> : <strong>{edit.path}</strong>}
        <span className="diff-count">
          {edit.created ? 'new file · ' : ''}+{count.added} −{count.removed}
        </span>
      </div>
      {hunks.length === 0 && <div className="diff-none">No change to the text.</div>}
      {hunks.map((hunk, i) => (
        <div key={i} className="diff-hunk">
          {hunk.lines.map((line, n) => (
            <Line key={n} line={line} />
          ))}
        </div>
      ))}
    </div>
  )
}

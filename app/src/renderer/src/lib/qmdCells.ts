import { qmdCodeEditAllowed, scanQmdCells, type QmdCellSpan } from '@shared/qmdCells'

export interface ActiveCodeCell {
  startLine: number // 1-based inclusive opening fence line
  endLine: number // 1-based inclusive closing fence line
  lang: string
  label: string | null
  isSetup: boolean
  /** Line-numbered block (`L12: ...`), including opening/closing fences and `#|` options. */
  numbered: string
}

function numberedExcerpt(lines: string[], cell: QmdCellSpan, cursor: number, limit: number): string {
  const rows = lines.slice(cell.start - 1, cell.end).map((s, i) => `L${cell.start + i}: ${s}`)
  const text = rows.join('\n')
  if (text.length <= limit) return text
  // Keep the original leading excerpt unless it would cut off the cursor line.
  const at = cursor >= cell.start && cursor <= cell.end ? cursor - cell.start : 0
  if (at === 0 || rows.slice(0, at + 1).join('\n').length <= limit) return text.slice(0, limit) + '\n…'
  let first = at
  let length = rows[at].length
  while (first > 0 && length + 1 + rows[first - 1].length <= limit / 2) {
    first--
    length += 1 + rows[first].length
  }
  return '…\n' + rows.slice(first).join('\n').slice(0, limit)
}

/** Find the executable cell at the cursor and include its setup separately, without any prose. */
export function extractActiveQmdCell(
  text: string,
  line: number,
  maxCellChars = 6000,
  maxSetupChars = 1500,
): { cell: ActiveCodeCell; setupCell: ActiveCodeCell | null } | null {
  if (!text || !Number.isInteger(line) || line < 1) return null
  const { cell, setupCell } = qmdContext(text, line, maxCellChars, maxSetupChars)
  return cell ? { cell, setupCell } : null
}

/** The picker and the prompt must agree even for duplicate labels and unsaved edits. */
export function qmdContext(text: string, line: number, maxCellChars = 6000, maxSetupChars = 1500) {
  const lines = text.split(/\r?\n/)
  const { cells, active } = scanQmdCells(lines, line)
  if (!active) return { cells, cell: null, setupCell: null }

  const setup = cells.find((c) => c.isSetup && c !== active)
  const excerpt = (c: QmdCellSpan, limit: number): ActiveCodeCell => ({
    startLine: c.start,
    endLine: c.end,
    lang: c.lang,
    label: c.label,
    isSetup: c.isSetup,
    numbered: numberedExcerpt(lines, c, line, limit),
  })
  return { cells, cell: excerpt(active, maxCellChars), setupCell: setup ? excerpt(setup, maxSetupChars) : null }
}

/** An explicit, local fallback when a model answers with code instead of using
 * its edit tool. Work on the live CodeMirror buffer (LF), never a saved excerpt. */
export function snippetChange(
  text: string,
  line: number,
  selection: { from: number; to: number } | null,
  snippet: { lang: string; text: string },
) {
  const lines = text.split('\n')
  const { active } = scanQmdCells(lines, line)
  if (!active || active.lang !== snippet.lang.toLowerCase()) return null
  // The opening fence and the cell's own Quarto options stay in the paper.
  let start = active.start
  while (start < active.end - 1 && /^\s*#\|/.test(lines[start])) start++
  const begin = lines.slice(0, start).join('\n').length + 1
  const end = lines.slice(0, active.end - 1).join('\n').length + 1
  const { from, to } = selection ?? { from: begin, to: end }
  if (from < begin || to > end || from > to) return null
  const code = snippet.text.replace(/^(?:[ \t]*#\|[^\n]*\n)*/, '')
  if (!code.trim() || /^\s*#\|/m.test(code)) return null
  const insert = code + (!selection || text[to - 1] === '\n' ? '\n' : '')
  const after = text.slice(0, from) + insert + text.slice(to)
  if (text === after || !qmdCodeEditAllowed(text, after)) return null
  return { from, to, insert, after, startLine: active.start, label: active.label }
}

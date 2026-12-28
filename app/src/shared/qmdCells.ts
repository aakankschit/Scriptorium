/** Executable Quarto cells, shared by the editor context, read scopes and edit checks. */
export interface QmdCellSpan {
  start: number // 1-based inclusive opening fence line
  end: number // 1-based inclusive closing fence line
  lang: string
  label: string | null
  isSetup: boolean
}

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)\r?$/
const ENGINE = /^\s*\{\s*(python|r|julia)(?:[\s,][^}]*)?\}\s*$/i
const DIV_OPEN = /^ {0,3}:{3,}\s*\{([^}]*)\}\s*$/
const DIV_CLOSE = /^ {0,3}:{3,}\s*$/
const LABEL = /^\s*#\|\s*label\s*:\s*(.*?)\s*$/

function cellLabel(lines: string[], start: number, close: number): string | null {
  for (let i = start; i < close; i++) {
    const match = LABEL.exec(lines[i])
    if (match) return match[1].replace(/^(['"])(.*)\1$/, '$2') || null
    if (!/^\s*(?:#\||$)/.test(lines[i])) break
  }
  return null
}

/** Skip *all* fences as units so a literal example inside a longer Markdown fence
 * cannot become an edit target. A caption points to a cell only in an unambiguous div. */
export function scanQmdCells(lines: string[], cursor?: number) {
  const cells: QmdCellSpan[] = []
  const divs: { start: number; label: string | null; first: number }[] = []
  let active: QmdCellSpan | null = null
  for (let i = 0; i < lines.length; i++) {
    const opening = FENCE.exec(lines[i])
    if (opening) {
      const [, fence, info] = opening
      const start = i + 1
      for (i = start; i < lines.length; i++) {
        const closing = FENCE.exec(lines[i])
        if (closing && closing[1].startsWith(fence) && !closing[2].trim()) break
      }
      if (i === lines.length) break
      const lang = ENGINE.exec(info)?.[1].toLowerCase()
      if (!lang) continue

      const label = cellLabel(lines, start, i) ?? divs.findLast((d) => d.label)?.label ?? null
      const isSetup = label ? label.startsWith('setup') : lines.slice(start, i).some((s) => s.includes('from figlib import'))
      const cell = { start, end: i + 1, lang, label: label ?? (isSetup ? 'setup' : null), isSetup }
      cells.push(cell)
      if (cursor && cursor >= start && cursor <= cell.end) active = cell
      continue
    }
    const div = DIV_OPEN.exec(lines[i])
    if (div) {
      const label = /#((?:fig|tbl)-[\w-]+)/.exec(div[1])?.[1] ?? null
      divs.push({ start: i + 1, label, first: cells.length })
    } else if (DIV_CLOSE.test(lines[i])) {
      const enclosing = divs.pop()
      if (enclosing?.label && cursor && cursor >= enclosing.start && cursor <= i + 1 && cells.length === enclosing.first + 1) {
        active = cells[enclosing.first]
      }
    }
  }
  return { cells, active }
}

export function parseQmdCodeCells(text: string): QmdCellSpan[] {
  return scanQmdCells(text.split('\n')).cells
}

/** Compare each fixed part independently. Splitting on LF preserves CRs, and each
 * pair of consecutive parts is separated by exactly one editable cell body. */
function outsideCells(text: string): string[] {
  const lines = text.split('\n')
  const parts: string[] = []
  let from = 0
  for (const cell of scanQmdCells(lines).cells) {
    parts.push(lines.slice(from, cell.start).join('\n'))
    from = cell.end - 1
  }
  parts.push(lines.slice(from).join('\n'))
  return parts
}

export function qmdCodeEditAllowed(before: string, after: string): boolean {
  if (before === after) return true
  const original = outsideCells(before)
  const proposed = outsideCells(after)
  return original.length === proposed.length && original.every((part, i) => part === proposed[i])
}

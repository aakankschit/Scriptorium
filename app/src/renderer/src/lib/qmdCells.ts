/** Extract the active executable code cell (and setup cell) from a `.qmd` buffer at the cursor line.
 *
 * Used to attach ONLY the relevant code block to `<scriptorium-context>` so coding agents
 * can inspect and edit a Quarto code block without wasting tokens reading manuscript prose.
 */

export interface ActiveCodeCell {
  startLine: number // 1-based inclusive opening fence line
  endLine: number // 1-based inclusive closing fence line
  lang: string
  label: string | null
  isSetup: boolean
  /** Line-numbered block (`L12: ...`), including opening/closing fences and `#|` options. */
  numbered: string
}

interface ParsedCell extends ActiveCodeCell {
  divStart: number | null
  divEnd: number | null
}

const FENCE_OPEN = /^(`{3,})\s*\{(python|r|julia)[^}]*\}\s*$/
const DIV_OPEN = /^(:{3,})\s*\{([^}]*)\}\s*$/
const DIV_CLOSE = /^(:{3,})\s*$/
const OPTION = /^#\|\s*([\w-]+)\s*:\s*(.*?)\s*$/

function clipNumbered(text: string, limit: number): string {
  return text.length <= limit ? text : text.slice(0, limit) + '\n…'
}

/** Find the executable code block containing `line` (or inside the enclosing `::: {#fig-...}` div),
 * together with the file's setup cell when distinct. Returns null if the cursor is in prose. */
export function extractActiveQmdCell(
  text: string,
  line: number,
  maxCellChars = 6000,
  maxSetupChars = 1500,
): { cell: ActiveCodeCell; setupCell: ActiveCodeCell | null } | null {
  if (!text || line < 1) return null
  const lines = text.split(/\r?\n/)
  const cells: ParsedCell[] = []
  const divStack: { start: number; id: string | null; cellIndices: number[] }[] = []

  let i = 0
  while (i < lines.length) {
    const cur = lines[i]
    const fm = FENCE_OPEN.exec(cur)
    if (fm) {
      const fence = fm[1]
      const lang = fm[2]
      const closeRe = new RegExp(`^${fence}\\s*$`)
      let j = i + 1
      while (j < lines.length && !closeRe.test(lines[j])) j++
      const endIdx = Math.min(j, lines.length - 1)
      const opts: Record<string, string> = {}
      const codeLines: string[] = []
      for (let k = i + 1; k < Math.min(j, lines.length); k++) {
        const om = OPTION.exec(lines[k])
        if (om && codeLines.length === 0) opts[om[1]] = om[2].replace(/^['"]|['"]$/g, '')
        else codeLines.push(lines[k])
      }
      const enclosing = [...divStack].reverse().find((d) => d.id) ?? null
      const source = codeLines.join('\n')
      const isSetup = source.includes('from figlib import') || (opts.label ?? '').startsWith('setup')
      const label = isSetup ? 'setup' : (opts.label ?? enclosing?.id ?? null)
      const startLine = i + 1
      const endLine = endIdx + 1
      const numbered = lines
        .slice(i, endIdx + 1)
        .map((ln, idx) => `L${startLine + idx}: ${ln}`)
        .join('\n')
      const idx = cells.length
      cells.push({
        startLine,
        endLine,
        lang,
        label,
        isSetup,
        numbered,
        divStart: enclosing ? enclosing.start : null,
        divEnd: null,
      })
      if (enclosing) enclosing.cellIndices.push(idx)
      i = j + 1
      continue
    }
    const dm = DIV_OPEN.exec(cur)
    if (dm) {
      const idm = /#((?:fig|tbl)-[\w-]+)/.exec(dm[2])
      divStack.push({ start: i + 1, id: idm ? idm[1] : null, cellIndices: [] })
    } else if (DIV_CLOSE.test(cur) && divStack.length) {
      const popped = divStack.pop()!
      for (const idx of popped.cellIndices) cells[idx].divEnd = i + 1
    }
    i++
  }

  const direct = cells.find((c) => line >= c.startLine && line <= c.endLine)
  const inDiv = direct ?? cells.find((c) => c.divStart !== null && line >= c.divStart && line <= (c.divEnd ?? c.endLine))
  if (!inDiv) return null

  const setup = cells.find((c) => c.isSetup && c !== inDiv) ?? null
  const toPublic = (c: ParsedCell, limit: number): ActiveCodeCell => ({
    startLine: c.startLine,
    endLine: c.endLine,
    lang: c.lang,
    label: c.label,
    isSetup: c.isSetup,
    numbered: clipNumbered(c.numbered, limit),
  })
  return {
    cell: toPublic(inDiv, maxCellChars),
    setupCell: setup ? toPublic(setup, maxSetupChars) : null,
  }
}

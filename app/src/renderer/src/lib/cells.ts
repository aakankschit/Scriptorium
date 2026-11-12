/** The code cells and figure lines of a .qmd, read from the editor's text as it is typed.
 * The cells are found by the rules the backend uses (scriptorium/cells.py), so the cell
 * a Run button names is the one `fig.run` runs once the file is saved. */

const FENCE_OPEN = /^(`{3,})\s*\{(python|r|julia)[^}]*\}\s*$/
const DIV_OPEN = /^(:{3,})\s*\{([^}]*)\}\s*$/
const DIV_CLOSE = /^(:{3,})\s*$/
const OPTION = /^#\|\s*([\w-]+)\s*:\s*(.*?)\s*$/
const DIV_ID = /#((?:fig|tbl)-[\w-]+)/
/** A line that is a picture: `![caption](figures/x.png){#fig-x}`, alone on its line. The caption may
 * hold brackets one deep: a citation (`[@smith2020]`) or an interval (`$[0,1]$`). */
const IMAGE = /^\s*!\[(?:[^[\]]|\[[^\]]*\])*\]\(\s*(?:<([^>]+)>|([^)\s]+))(?:\s+"[^"]*")?\s*\)(\{[^}]*\})?/

export interface CodeCell {
  /** The line of the opening fence (1-based), and of the closing one. */
  start: number
  end: number
  lang: string
  /** Its own `#| label`, else the id of the figure block around it. */
  label: string | null
  /** The id of the figure block around it, if any: the backend finds a cell by its own label or by this. */
  div: string | null
  /** The cell that loads the figure helpers: it runs before every figure cell, and is not run alone. */
  setup: boolean
  /** The code, without its `#|` option lines. */
  source: string
  /** The closing fence is there. A cell still being typed runs to the end of the file, and is not offered to run. */
  closed: boolean
}

export interface FigureLine {
  /** 1-based. */
  line: number
  /** The picture's path as written. */
  path: string
  /** Its `{#fig-…}` id, if the line gives one. */
  id: string | null
}

export function parseCells(text: string): CodeCell[] {
  const lines = text.split('\n')
  const cells: CodeCell[] = []
  const divs: (string | null)[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i].replace(/\r$/, '')
    const fence = FENCE_OPEN.exec(line)
    if (fence) {
      const close = new RegExp('^' + fence[1] + '\\s*$')
      let j = i + 1
      while (j < lines.length && !close.test(lines[j].replace(/\r$/, ''))) j++
      const options: Record<string, string> = {}
      const code: string[] = []
      for (const raw of lines.slice(i + 1, j)) {
        const body = raw.replace(/\r$/, '')
        const option = OPTION.exec(body)
        if (option && !code.length) options[option[1]] = option[2].replace(/^['"]|['"]$/g, '')
        else code.push(body)
      }
      const source = code.join('\n')
      const div = [...divs].reverse().find((d) => d) ?? null
      cells.push({
        start: i + 1,
        end: Math.min(j + 1, lines.length),
        lang: fence[2],
        label: options.label || div,
        div,
        setup: source.includes('from figlib import') || (options.label ?? '').startsWith('setup'),
        source,
        closed: j < lines.length,
      })
      i = j + 1
      continue
    }
    const open = DIV_OPEN.exec(line)
    if (open) divs.push(DIV_ID.exec(open[2])?.[1] ?? null)
    else if (DIV_CLOSE.test(line) && divs.length) divs.pop()
    i++
  }
  return cells
}

/** A cell that can be run by itself: Python, labelled, finished, and not the setup cell. */
export function runnable(cell: CodeCell): cell is CodeCell & { label: string } {
  return cell.lang === 'python' && !!cell.label && !cell.setup && cell.closed
}

/** A cell offered to run: runnable, and the one `fig.run` runs for its label. The backend runs the first
 * cell in the file whose own label, or the id of the figure block around it, is the label asked for, so a
 * later cell under the same label (a figure block split into a data cell and a plotting cell) cannot be
 * run by itself. */
export function offered(cells: CodeCell[], cell: CodeCell): cell is CodeCell & { label: string } {
  return runnable(cell) && cells.find((c) => c.label === cell.label || c.div === cell.label) === cell
}

/** The cell offered to run that the line is in, if any. */
export function cellAt(cells: CodeCell[], line: number): (CodeCell & { label: string }) | null {
  const cell = cells.find((c) => line >= c.start && line <= c.end)
  return cell && offered(cells, cell) ? cell : null
}

/** The lines that are pictures kept in the paper's folder: not inside code or the front matter, not on the web. */
export function figureLines(text: string): FigureLine[] {
  const lines = text.split('\n')
  const found: FigureLine[] = []
  let fence: string | null = null
  let i = 0
  if (/^---\s*$/.test(lines[0] ?? '')) {
    i = 1
    while (i < lines.length && !/^(---|\.\.\.)\s*$/.test(lines[i])) i++
    i++
  }
  for (; i < lines.length; i++) {
    const line = lines[i]
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) {
      if (mark && mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark) fence = null
      continue
    }
    if (mark) {
      fence = mark
      continue
    }
    const image = IMAGE.exec(line)
    const path = image?.[1] ?? image?.[2] // a path with spaces is written in <angle brackets>
    if (!image || !path || /^[a-z][a-z0-9+.-]*:/i.test(path)) continue
    found.push({ line: i + 1, path, id: /#([\w-]+)/.exec(image[3] ?? '')?.[1] ?? null })
  }
  return found
}

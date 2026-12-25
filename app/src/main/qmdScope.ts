/** Token-saving `.qmd` code-block scope guardrails for coding agents.
 *
 * When an agent declares `qmd_code_only: true`, it works on standalone code
 * files (`code/figlib.py`, `code/pipeline/*.py`, `pyproject.toml`) and ONLY
 * the executable code blocks inside `.qmd` files—never reading whole `.qmd`
 * manuscripts full of prose.
 */

import fs from 'node:fs'
import path from 'node:path'
import { paperPath } from './assistant'

export interface QmdCellSpan {
  start: number // 1-based inclusive opening fence line
  end: number // 1-based inclusive closing fence line
  lang: string
  label: string | null
  isSetup: boolean
}

const FENCE_OPEN = /^(`{3,})\s*\{(python|r|julia)[^}]*\}\s*$/
const DIV_OPEN = /^(:{3,})\s*\{([^}]*)\}\s*$/
const DIV_CLOSE = /^(:{3,})\s*$/
const OPTION = /^#\|\s*([\w-]+)\s*:\s*(.*?)\s*$/

/** Parse executable `{python}` / `{r}` / `{julia}` cells in a `.qmd` file (1-based line ranges). */
export function parseQmdCodeCells(text: string): QmdCellSpan[] {
  const lines = text.split(/\r?\n/)
  const out: QmdCellSpan[] = []
  const divs: { len: number; id: string | null }[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    const fm = FENCE_OPEN.exec(line)
    if (fm) {
      const fence = fm[1]
      const lang = fm[2]
      const closeRe = new RegExp(`^${fence}\\s*$`)
      let j = i + 1
      while (j < lines.length && !closeRe.test(lines[j])) j++
      const opts: Record<string, string> = {}
      const code: string[] = []
      for (let k = i + 1; k < Math.min(j, lines.length); k++) {
        const om = OPTION.exec(lines[k])
        if (om && code.length === 0) opts[om[1]] = om[2].replace(/^['"]|['"]$/g, '')
        else code.push(lines[k])
      }
      const div = [...divs].reverse().find((d) => d.id)?.id ?? null
      const source = code.join('\n')
      const isSetup = source.includes('from figlib import') || (opts.label ?? '').startsWith('setup')
      const label = isSetup ? 'setup' : (opts.label ?? div ?? null)
      out.push({ start: i + 1, end: Math.min(j + 1, lines.length), lang, label, isSetup })
      i = j + 1
      continue
    }
    const dm = DIV_OPEN.exec(line)
    if (dm) {
      const idm = /#((?:fig|tbl)-[\w-]+)/.exec(dm[2])
      divs.push({ len: dm[1].length, id: idm ? idm[1] : null })
    } else if (DIV_CLOSE.test(line) && divs.length) {
      divs.pop()
    }
    i++
  }
  return out
}

function posInt(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v.trim()) : NaN
  return Number.isInteger(n) && n > 0 ? n : null
}

export interface ReadRangeInput {
  offset?: unknown
  limit?: unknown
  startLine?: unknown
  endLine?: unknown
}

/** Check whether reading `filePath` (with optional line range) is allowed under `qmd_code_only`. */
export function qmdReadCheck(
  cwd: string,
  filePath: string,
  range: ReadRangeInput = {},
): { allowed: true } | { allowed: false; reason: string } {
  if (!filePath || !/\.qmd$/i.test(filePath.trim())) return { allowed: true }
  const full = path.resolve(cwd, filePath)
  let text: string
  try {
    text = fs.readFileSync(full, 'utf8')
  } catch {
    return { allowed: true }
  }
  const rel = paperPath(cwd, full)
  const cells = parseQmdCodeCells(text)
  if (cells.length === 0) {
    return {
      allowed: false,
      reason: `${rel} has no executable code blocks. This coding agent only reads code blocks in .qmd files to save tokens; switch to General Assistant or Scientific Drafter for prose work.`,
    }
  }

  let reqStart: number | null = null
  let reqEnd: number | null = null
  const sLine = posInt(range.startLine)
  const eLine = posInt(range.endLine)
  const offset = posInt(range.offset)
  const limit = posInt(range.limit)
  if (sLine !== null && eLine !== null && eLine >= sLine) {
    reqStart = sLine
    reqEnd = eLine
  } else if (offset !== null && limit !== null) {
    reqStart = offset
    reqEnd = offset + limit - 1
  }

  // Allow line-bounded reads that stay strictly inside one executable code cell
  // (plus up to 2 lines of margin for an enclosing `::: {#fig-...}` wrapper).
  if (reqStart !== null && reqEnd !== null) {
    const inside = cells.some((c) => reqStart! >= Math.max(1, c.start - 2) && reqEnd! <= c.end + 2)
    if (inside) return { allowed: true }
  }

  const shown = cells
    .slice(0, 20)
    .map((c) => `- ${c.label ?? '(unlabelled)'} [${c.lang}]: lines ${c.start}-${c.end}`)
    .join('\n')
  const more = cells.length > 20 ? `\n- …and ${cells.length - 20} more cell(s)` : ''
  return {
    allowed: false,
    reason:
      `Blocked full-file read of ${rel}: this coding agent only reads code blocks in .qmd files to save tokens.\n` +
      `Run \`scriptorium fig show ${rel} [LABEL]\` to inspect only the code blocks, or pass explicit line bounds (offset/limit or start_line/end_line) strictly inside one of these cells:\n` +
      `${shown}${more}`,
  }
}

const DUMP_CMD = /^(?:cat|head|tail|nl|less|more|type|get-content|gc)\b/i

/** Block shell commands that dump whole `.qmd` files (e.g. `cat sections/_results.qmd`) when `qmd_code_only` is active. */
export function qmdBashDumpBlocked(command: string): string | null {
  let line = command.trim()
  const wrapped = /^(?:\/(?:usr\/)?bin\/)?(?:ba|z)?sh -l?c (['"])([\s\S]*)\1$/.exec(line)
  if (wrapped) line = wrapped[2].trim()
  for (const part of line.split(/&&|\|\||[;|]/)) {
    const seg = part.trim()
    if (!seg || !DUMP_CMD.test(seg)) continue
    const qmdMatch = /(?:^|\s)['"]?([^\s'"]+\.qmd)['"]?(?=\s|$)/i.exec(seg)
    if (qmdMatch) {
      const target = qmdMatch[1]
      return `Blocked dumping full .qmd file (${target}): this coding agent only reads code blocks in .qmd files to save tokens. Run \`scriptorium fig show ${target} [LABEL]\` instead.`
    }
  }
  return null
}

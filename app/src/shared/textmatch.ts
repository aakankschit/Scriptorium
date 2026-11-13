/** Matching a line of .qmd source to the text Quarto renders from it, and back.
 *
 * The papers are written one sentence per line, so a line's plain words appear
 * in the rendered page as they are, apart from what markup turns into something
 * else: a citation becomes a number, a cross-reference "Figure 2", maths is
 * typeset. A line is therefore cut into chunks at those places, and the chunks
 * are looked for in the page.
 */

const SPACE = /\s/
const DASHES = '‐‑‒–—−-'
const FOLD: Record<string, string> = {
  '‘': "'",
  '’': "'",
  '‚': "'",
  '“': '"',
  '”': '"',
  '„': '"',
  '…': '...',
  ' ': ' ',
  ' ': ' ',
  '­': '',
}

export interface Normalized {
  text: string
  /** For each character of `text`, the index in the original string it came from. */
  map: number[]
}

/**
 * Lower-case, with typographic quotes, dashes and ellipses folded to what is
 * typed for them, and runs of white space (or of dashes) folded to one.
 */
export function normalizeWithMap(s: string): Normalized {
  let text = ''
  const map: number[] = []
  for (let i = 0; i < s.length; i++) {
    let c = s[i]
    if (c in FOLD) c = FOLD[c]
    else if (DASHES.includes(c)) c = '-'
    else if (SPACE.test(c)) c = ' '
    for (const out of c.toLowerCase()) {
      const last = text[text.length - 1]
      if ((out === ' ' || out === '-') && last === out) continue
      if (out === ' ' && text === '') continue
      text += out
      map.push(i)
    }
  }
  return { text, map }
}

export function normalize(s: string): string {
  return normalizeWithMap(s).text.trimEnd()
}

const BREAK = '\u0000'
const MIN_CHUNK = 10

const NOT_PROSE = /^\s*(```|~~~|:::|#\||\{\{<|<!--.*-->\s*$|\$\$|\\(begin|end)\{|[-=|:+ ]+$)/

/**
 * The plain-text chunks of one source line, normalised, that the rendered page
 * should contain. Empty for lines that are not prose (fences, includes, options).
 */
export function sourceChunks(line: string, frontMatter = false): string[] {
  if (!line.trim() || NOT_PROSE.test(line)) return []
  let s = line
  if (frontMatter) {
    s = s.replace(/^\s*(- )?[\w-]+:\s*/, '').replace(/^["'|>]+|["']+\s*$/g, '')
  } else if (/^\s*#{1,6}\s/.test(s)) {
    s = s.replace(/^\s*#{1,6}\s+/, '') // a heading: its number, if typed, is part of the text
  } else {
    s = s
      .replace(/^\s*(>\s*)+/, '') // block quote
      .replace(/^\s*([-*+]|\d+[.)])\s+/, '') // list item
  }
  s = s
    .replace(/<!--.*?-->/g, BREAK)
    .replace(/\{\{<.*?>\}\}/g, BREAK)
    .replace(/\$\$.*?\$\$/g, BREAK)
    .replace(/(?<![\\\w])\$[^$\s](?:[^$]*[^$\s])?\$(?!\d)/g, BREAK) // inline maths
    .replace(/`\{[^}]*\}[^`]*`/g, BREAK) // inline code that is run
    .replace(/!\[[^\]]*\]\([^)]*\)(\{[^}]*\})?/g, BREAK) // images
    .replace(/\^\[[^\]]*\]/g, BREAK) // inline footnotes
    .replace(/\[\^[^\]]+\]/g, BREAK) // footnote marks
    .replace(/\[[^\]]*@[^\]]*\]/g, BREAK) // bracketed citations
    .replace(/\[([^\]]+)\]\([^)]*\)(\{[^}]*\})?/g, '$1') // links
    .replace(/\[([^\]]+)\]\{[^}]*\}/g, '$1') // spans
    .replace(/-?@\{[^{}]*\}/g, BREAK) // citations of a key in braces, as bare ones
    .replace(/-?@[\w][\w:.#$%&+?<>~/-]*/g, BREAK) // bare citations and cross-references
    .replace(/\{[^}]*\}/g, BREAK) // attributes
    .replace(/<[^>]+>/g, BREAK) // html
    .replace(/\\[a-zA-Z]+(\[[^\]]*\])?/g, BREAK) // TeX commands
    .replace(/\\([^\w\s])/g, '$1') // escapes
    .replace(/\\ /g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\|/g, BREAK) // table cells
    .replace(/`/g, '')
    .replace(/\*+/g, '')
    .replace(/(^|[^\w])_+(?=\S)/g, '$1')
    .replace(/(?<=\S)_+(?=[^\w]|$)/g, '')
    .replace(/[~^]/g, BREAK) // sub- and superscripts set the text apart
  const chunks = s
    .split(BREAK)
    .map((chunk) => normalize(chunk).trim())
    .filter(Boolean)
  const long = chunks.filter((chunk) => chunk.length >= MIN_CHUNK)
  if (long.length) return long
  // a short line (a heading, say) is looked for whole; scraps between citations are not
  const longest = chunks.reduce((a, b) => (b.length > a.length ? b : a), '')
  return chunks.length === 1 && (longest.match(/[a-z0-9]/g)?.length ?? 0) >= 3 ? [longest] : []
}

const SHORT = 25

/**
 * A short line on its own (a heading such as "Methods") is found only as a whole
 * block, or at the end of one after its number. Anywhere else it is just a word
 * the page happens to use.
 */
function wholeBlockOnly(chunks: string[]): boolean {
  return chunks.length === 1 && chunks[0].length < SHORT
}

function isWholeBlock(block: string, chunk: string): boolean {
  return block === chunk || (block.endsWith(' ' + chunk) && block.length - chunk.length <= 8)
}

export interface BlockMatch {
  /** Index of the block. */
  index: number
  /** The longest chunk found in it, and where. */
  chunk: string
  at: number
  score: number
}

/** The block (normalised text) holding the most of `chunks`, or null if none holds enough. */
export function bestBlock(blocks: string[], chunks: string[]): BlockMatch | null {
  if (!chunks.length) return null
  const total = chunks.reduce((n, c) => n + c.length, 0)
  const whole = wholeBlockOnly(chunks)
  let best: BlockMatch | null = null
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index]
    if (whole) {
      if (isWholeBlock(block, chunks[0])) return { index, chunk: chunks[0], at: block.length - chunks[0].length, score: total }
      continue
    }
    let score = 0
    let longest = ''
    let at = -1
    for (const chunk of chunks) {
      const found = block.indexOf(chunk)
      if (found < 0) continue
      score += chunk.length
      if (chunk.length > longest.length) {
        longest = chunk
        at = found
      }
    }
    if (score > 0 && (!best || score > best.score)) best = { index, chunk: longest, at, score }
  }
  // a few shared words are not a match: most of the line has to be there
  return best && best.score >= Math.min(total * 0.5, 40) ? best : null
}

export interface SourceText {
  path: string
  text: string
}

export interface SourceLine {
  path: string
  /** 1-based. */
  line: number
}

/** The 0-based index of the line after a file's front matter, or 0 when it has none. */
export function frontMatterEnd(lines: string[]): number {
  if (lines[0]?.trim() !== '---') return 0
  for (let i = 1; i < lines.length; i++) {
    if (/^(---|\.\.\.)\s*$/.test(lines[i])) return i + 1
  }
  return 0
}

/**
 * The source line a place in the rendered page came from. `block` is the
 * normalised text of the block that was clicked and `at` the click's position
 * in it. The line whose words lie nearest the click wins.
 */
export function findSourceLine(files: SourceText[], block: string, at: number): SourceLine | null {
  let best: { where: SourceLine; distance: number; length: number } | null = null
  for (const file of files) {
    const lines = file.text.split('\n')
    const bodyStart = frontMatterEnd(lines)
    let fenced = false
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      if (/^\s*(```|~~~)/.test(line)) {
        fenced = !fenced
        continue
      }
      if (fenced) continue
      const chunks = sourceChunks(line, i < bodyStart)
      if (wholeBlockOnly(chunks) && !isWholeBlock(block, chunks[0])) continue
      for (const chunk of chunks) {
        for (let found = block.indexOf(chunk); found >= 0; found = block.indexOf(chunk, found + 1)) {
          const end = found + chunk.length
          const distance = at < found ? found - at : at > end ? at - end : 0
          if (!best || distance < best.distance || (distance === best.distance && chunk.length > best.length)) {
            best = { where: { path: file.path, line: i + 1 }, distance, length: chunk.length }
          }
        }
      }
    }
  }
  return best?.where ?? null
}

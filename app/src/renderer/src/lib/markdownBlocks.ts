/** The blocks of a Markdown text as Claude writes it: paragraphs, headings, lists,
 * code, quotes, tables. The marks inside a line are left for the renderer. */

export type Block =
  | { kind: 'code'; text: string; lang: string; incomplete?: boolean }
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'list'; ordered: boolean; items: string[] }
  | { kind: 'quote'; text: string }
  | { kind: 'table'; head: string[]; rows: string[][] }
  | { kind: 'rule' }
  | { kind: 'para'; text: string }

const cells = (line: string): string[] =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, '|'))

/** The blocks of a text: paragraphs, headings, lists, code, quotes, tables. */
export function blocks(text: string): Block[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const out: Block[] = []
  let i = 0
  const isItem = (line: string): RegExpExecArray | null => /^\s{0,3}([-*+]|\d{1,3}[.)])\s+(.*)$/.exec(line)
  while (i < lines.length) {
    const line = lines[i]
    const fence = /^\s{0,3}(`{3,}|~{3,})\s*\{?([\w+-]*)/.exec(line)
    if (fence) {
      const body: string[] = []
      i++
      while (i < lines.length && !new RegExp('^\\s{0,3}' + fence[1][0] + '{' + fence[1].length + ',}\\s*$').test(lines[i])) body.push(lines[i++])
      i++ // the closing fence; a reply still streaming has none yet
      out.push({ kind: 'code', text: body.join('\n'), lang: fence[2], ...(i > lines.length && fence[2] && { incomplete: true }) })
    } else if (!line.trim()) {
      i++
    } else if (/^\s{0,3}#{1,6}\s/.test(line)) {
      const m = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line)!
      out.push({ kind: 'heading', level: m[1].length, text: m[2] })
      i++
    } else if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
      out.push({ kind: 'rule' })
      i++
    } else if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1] ?? '')) {
      const head = cells(line)
      const rows: string[][] = []
      i += 2
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]))
      out.push({ kind: 'table', head, rows })
    } else if (/^\s{0,3}>/.test(line)) {
      const body: string[] = []
      while (i < lines.length && /^\s{0,3}>/.test(lines[i])) body.push(lines[i++].replace(/^\s{0,3}>\s?/, ''))
      out.push({ kind: 'quote', text: body.join('\n') })
    } else if (isItem(line)) {
      const ordered = /^\s{0,3}\d/.test(line)
      const items: string[] = []
      while (i < lines.length) {
        const item = isItem(lines[i])
        if (item) items.push(item[2])
        else if (lines[i].trim() && /^\s{2,}/.test(lines[i]) && items.length) items[items.length - 1] += ' ' + lines[i].trim() // a wrapped item
        else break
        i++
      }
      out.push({ kind: 'list', ordered, items })
    } else {
      const body: string[] = []
      while (i < lines.length && lines[i].trim() && !/^\s{0,3}(#{1,6}\s|`{3,}|~{3,}|>)/.test(lines[i]) && !isItem(lines[i])) body.push(lines[i++])
      out.push({ kind: 'para', text: body.join('\n') })
    }
  }
  return out
}

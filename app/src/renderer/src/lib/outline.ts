/** The headings of .qmd source, for the outline. */

export interface Heading {
  level: number
  title: string
  /** 1-based. */
  line: number
}

/** A heading's text as a reader sees it: no attributes, no emphasis marks. */
export function headingTitle(raw: string): string {
  return raw
    .replace(/\s*\{[^}]*\}\s*$/, '')
    .replace(/\s+#+\s*$/, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*`]/g, '')
    .trim()
}

/** ATX headings outside code fences and the front matter. */
export function headings(text: string): Heading[] {
  const out: Heading[] = []
  const lines = text.split('\n')
  let fence: string | null = null
  let i = 0
  if (lines[0]?.trim() === '---') {
    i = 1
    while (i < lines.length && !/^(---|\.\.\.)\s*$/.test(lines[i])) i++
    i++
  }
  for (; i < lines.length; i++) {
    const line = lines[i]
    const mark = /^\s{0,3}(`{3,}|~{3,})/.exec(line)
    if (mark) {
      if (!fence) fence = mark[1][0]
      else if (mark[1][0] === fence) fence = null
      continue
    }
    if (fence) continue
    const m = /^(#{1,6})\s+(.+?)\s*$/.exec(line)
    if (m) out.push({ level: m[1].length, title: headingTitle(m[2]), line: i + 1 })
  }
  return out
}

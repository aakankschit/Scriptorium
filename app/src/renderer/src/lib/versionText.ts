/** Words and small sums for the paper's versions, kept apart from the window so they can be tested. */

/** "just now", "3 hours ago", "yesterday", "12 days ago", "3 months ago": how long since an ISO time. */
export function since(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return ''
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return ''
  const days = Math.floor((now - t) / 86_400_000)
  if (days <= 0) {
    const hours = Math.floor((now - t) / 3_600_000)
    if (hours <= 0) return 'just now'
    return hours === 1 ? 'an hour ago' : `${hours} hours ago`
  }
  if (days === 1) return 'yesterday'
  if (days < 45) return `${days} days ago`
  const months = Math.round(days / 30)
  if (months < 18) return `${months} months ago`
  return `${Math.round(days / 365)} years ago`
}

/** A day and time as the window shows them: "12 Nov, 14:05" (with the year when it is not this one). */
export function when(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const sameYear = d.getFullYear() === new Date().getFullYear()
  const day = d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) })
  const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  return `${day}, ${time}`
}

/** A first line for the version: the comments whose changes it holds, else the files it changes. */
export function draftSummary(files: string[], comments: string[]): string {
  if (comments.length) {
    const shown = comments.slice(0, 4).join(', ')
    return `Revise for ${shown}${comments.length > 4 ? ` and ${comments.length - 4} more` : ''}`
  }
  const names = files.map((f) => f.slice(f.lastIndexOf('/') + 1))
  if (!names.length) return ''
  if (names.length <= 3) return `Edit ${names.join(', ')}`
  return `Edit ${names.slice(0, 2).join(', ')} and ${names.length - 2} more files`
}

/** Find `wanted` in `text` near `line` (1-based): the offset of its first character, or -1. */
export function findNear(text: string, wanted: string, line: number | null): number {
  if (!wanted) return -1
  const hits: number[] = []
  for (let i = text.indexOf(wanted); i >= 0; i = text.indexOf(wanted, i + 1)) hits.push(i)
  if (!hits.length) return -1
  if (hits.length === 1 || !line) return hits[0]
  const lineAt = (offset: number): number => text.slice(0, offset).split('\n').length
  return hits.reduce((best, h) => (Math.abs(lineAt(h) - line) < Math.abs(lineAt(best) - line) ? h : best), hits[0])
}

/** The tag a version's name becomes (version/<slug>), as the backend makes it. */
export function slug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
}

/** Does `query` appear in `text` as a subsequence? Lower is a tighter match; -1 is none. */
export function fuzzyScore(query: string, text: string): number {
  const q = query.toLowerCase()
  const t = text.toLowerCase()
  let at = -1
  let first = -1
  for (const ch of q) {
    at = t.indexOf(ch, at + 1)
    if (at < 0) return -1
    if (first < 0) first = at
  }
  return at - first + (t.includes(q) ? 0 : 100)
}

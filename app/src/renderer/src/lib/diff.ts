/** What an edit changes, line by line, with the changed words of a rewritten line picked out. */

export interface Piece {
  text: string
  changed: boolean
}

export interface DiffLine {
  kind: 'same' | 'del' | 'add'
  text: string
  /** The line's number in the file before (for `same` and `del`) or after (`add`). */
  no: number
  /** For a rewritten line: its words, the changed ones marked. */
  pieces?: Piece[]
}

export interface Hunk {
  lines: DiffLine[]
}

/** For each a[i], the index in b it is matched with (-1 for none): a longest common subsequence. */
function match<T>(a: T[], b: T[]): number[] {
  const n = a.length
  const m = b.length
  const out = new Array<number>(n).fill(-1)
  if (!n || !m) return out
  if (n * m > 4_000_000) return out // too much to compare closely: all of it counts as rewritten
  const table: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1])
    }
  }
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (a[i] === b[j]) out[i++] = j++
    else if (table[i + 1][j] >= table[i][j + 1]) i++
    else j++
  }
  return out
}

/** The words of two versions of a line, with those that differ marked. */
export function diffWords(before: string, after: string): [Piece[], Piece[]] {
  const a = before.split(/(\s+)/).filter(Boolean)
  const b = after.split(/(\s+)/).filter(Boolean)
  const pairs = match(a, b)
  const kept = new Set(pairs.filter((j) => j >= 0))
  const join = (words: string[], same: (i: number) => boolean): Piece[] => {
    const out: Piece[] = []
    words.forEach((text, i) => {
      const changed = !same(i) && /\S/.test(text)
      const last = out[out.length - 1]
      if (last && last.changed === changed) last.text += text
      else out.push({ text, changed })
    })
    return out
  }
  return [join(a, (i) => pairs[i] >= 0), join(b, (j) => kept.has(j))]
}

/** The lines that differ between two texts, each run of them with `context` unchanged lines around it. */
export function diffLines(before: string, after: string, context = 2): Hunk[] {
  const a = before.split('\n')
  const b = after.split('\n')
  // what they share at the start and the end needs no comparing
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const midA = a.slice(head, a.length - tail)
  const midB = b.slice(head, b.length - tail)
  const pairs = match(midA, midB)

  const all: DiffLine[] = []
  for (let i = 0; i < head; i++) all.push({ kind: 'same', text: a[i], no: i + 1 })
  let j = 0
  midA.forEach((text, i) => {
    if (pairs[i] < 0) {
      all.push({ kind: 'del', text, no: head + i + 1 })
      return
    }
    for (; j < pairs[i]; j++) all.push({ kind: 'add', text: midB[j], no: head + j + 1 })
    all.push({ kind: 'same', text, no: head + i + 1 })
    j++
  })
  for (; j < midB.length; j++) all.push({ kind: 'add', text: midB[j], no: head + j + 1 })
  for (let i = a.length - tail; i < a.length; i++) all.push({ kind: 'same', text: a[i], no: i + 1 })

  // a run of removed lines followed by as many added ones: each pair is a line rewritten
  for (let i = 0; i < all.length; ) {
    if (all[i].kind !== 'del') {
      i++
      continue
    }
    let dels = i
    while (dels < all.length && all[dels].kind === 'del') dels++
    let adds = dels
    while (adds < all.length && all[adds].kind === 'add') adds++
    if (dels - i === adds - dels) {
      for (let k = 0; k < dels - i; k++) {
        const [was, is] = diffWords(all[i + k].text, all[dels + k].text)
        all[i + k].pieces = was
        all[dels + k].pieces = is
      }
    }
    i = adds
  }

  const hunks: Hunk[] = []
  let current: DiffLine[] | null = null
  let quiet = 0
  all.forEach((line, i) => {
    if (line.kind !== 'same') {
      if (!current) {
        current = all.slice(Math.max(0, i - context), i)
        hunks.push({ lines: current })
      }
      current.push(line)
      quiet = 0
    } else if (current) {
      if (quiet < context) current.push(line)
      quiet++
      // far enough from the last change that the next one starts a hunk of its own
      if (quiet > context * 2) current = null
    }
  })
  // unchanged lines kept as the lead-in of a change that never came
  for (const hunk of hunks) {
    let end = hunk.lines.length
    let trailing = 0
    while (end > 0 && hunk.lines[end - 1].kind === 'same') {
      end--
      trailing++
    }
    if (trailing > context) hunk.lines.length = end + context
  }
  return hunks
}

/** How many lines an edit adds and removes. */
export function diffCount(hunks: Hunk[]): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.kind === 'add') added++
      else if (line.kind === 'del') removed++
    }
  }
  return { added, removed }
}

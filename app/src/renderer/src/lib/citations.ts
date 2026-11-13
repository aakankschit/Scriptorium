/** Citations as Pandoc reads them in a Quarto source: which keys can be written bare, where the
 * citations of a text are, the one being typed, how a citation is put into the text, and how the
 * paper's references are matched to what is typed. Text only: nothing here reads a file or asks
 * the backend. */

import type { BackendAnswer, RefEntry, RefIndex, RefsRefreshed, ZoteroCollection, ZoteroItem, ZoteroStatus } from '@shared/types'

/** The backend's R1 (refs.BARE_KEY), character for character: a letter, digit or `_`, then any of
 * those, or one of `: . # $ % & - + ? < > ~ /` that is itself followed by a letter, digit or `_`. */
const BARE_KEY = /^[A-Za-z0-9_](?:[A-Za-z0-9_]|[:.#$%&\-+?<>~/](?=[A-Za-z0-9_]))*$/
/** The same grammar, to find a bare key at the start of a piece of text. */
const BARE_AT = /^[A-Za-z0-9_](?:[A-Za-z0-9_]|[:.#$%&\-+?<>~/](?=[A-Za-z0-9_]))*/
/** A character that, standing before `@`, makes it part of a word (an e-mail address), not a citation. */
const WORD_BEFORE = /[A-Za-z0-9_.]/

/** Pandoc reads `@key` as the whole of `key` (R1). */
export function fitsBare(key: string): boolean {
  return BARE_KEY.test(key)
}

/** How the text cites `key` (R2): `@key`, or `@{key}` when the key does not fit bare. A key with a
 * brace in it cannot be cited at all. */
export function citeText(key: string): string {
  if (!key) throw new Error('An empty key cannot be cited.')
  if (key.includes('{') || key.includes('}')) throw new Error(`The key ${key} has a brace in it, which no citation can name.`)
  return fitsBare(key) ? '@' + key : '@{' + key + '}'
}

/** Quarto's cross-reference prefixes: `@fig-x` is a figure, not a citation. */
export const CROSS_REF_PREFIXES = ['fig', 'tbl', 'lst', 'tip', 'nte', 'wrn', 'imp', 'cau', 'thm', 'lem', 'cor', 'prp', 'cnj', 'def', 'exm', 'exr', 'sol', 'rem', 'alg', 'eq', 'sec']
const CROSS_REF = new RegExp(`^(?:${CROSS_REF_PREFIXES.join('|')})-`)

export function isCrossRef(key: string): boolean {
  return CROSS_REF.test(key)
}

export interface CitationToken {
  /** Where the `@` is. */
  from: number
  /** Just after the key (after the `}` of `@{key}`). */
  to: number
  key: string
  braced: boolean
}

/** Every citation in `text`: `@{key}` (any characters but braces, on one line) and bare `@key` by R1's
 * grammar, so a period that ends a sentence is not part of the key. An `@` after a letter, digit, `_`
 * or `.` is part of an e-mail address. A leading `-` (suppress-author) is not part of the token. */
export function citationsIn(text: string): CitationToken[] {
  const found: CitationToken[] = []
  for (let at = text.indexOf('@'); at >= 0; at = text.indexOf('@', at + 1)) {
    if (at > 0 && WORD_BEFORE.test(text[at - 1])) continue
    if (text[at + 1] === '{') {
      const close = text.indexOf('}', at + 2)
      if (close < 0) continue
      const key = text.slice(at + 2, close)
      if (!key || /[{\n]/.test(key)) continue
      found.push({ from: at, to: close + 1, key, braced: true })
      at = close
      continue
    }
    const key = BARE_AT.exec(text.slice(at + 1, at + 1 + 400))?.[0]
    if (!key) continue
    found.push({ from: at, to: at + 1 + key.length, key, braced: false })
    at += key.length
  }
  return found
}

export interface PartialCitation {
  /** Where the `@` is. */
  from: number
  /** The position asked about: the end of what has been typed. */
  to: number
  /** The key as typed so far, without the `@` or an opening `{`. */
  typed: string
}

/** The citation being typed that ends at `pos`: `@`, `@smi`, `@{smi`, and also `@smith:` or
 * `@smith:2021:J.Chem.` (the punctuation may yet be followed by more of the key). Null when there is
 * none, when it is a cross-reference (`@fig-`), or when the `@` belongs to an e-mail address. */
export function partialAt(text: string, pos: number): PartialCitation | null {
  const start = Math.max(0, pos - 400)
  const before = text.slice(start, pos)
  const m = /@(\{[^{}\n]*|[A-Za-z0-9_][A-Za-z0-9_:.#$%&\-+?<>~/]*)?$/.exec(before)
  if (!m) return null
  const from = start + m.index
  if (from > 0 && WORD_BEFORE.test(text[from - 1])) return null
  const part = m[1] ?? ''
  const typed = part.startsWith('{') ? part.slice(1) : part
  if (isCrossRef(typed)) return null
  return { from, to: pos, typed }
}

/** Where a completion of `partial` ends: past the `}` that the editor closes `@{` with, if it is there. */
export function partialEnd(text: string, partial: PartialCitation): number {
  return text[partial.from + 1] === '{' && text[partial.to] === '}' ? partial.to + 1 : partial.to
}

/** Whether the end of `before` (a line up to an `@`) is inside a code span or inline maths still being
 * typed: an odd number of backticks, or a `$` that opens maths and is not closed. The syntax tree knows
 * a span only once it is closed; this is for the list that opens while typing. */
export function insideOpenSpan(before: string): boolean {
  if ((before.match(/`/g)?.length ?? 0) % 2 === 1) return true
  let open = false
  for (let i = 0; i < before.length; i++) {
    if (before[i] === '\\') i++
    else if (before[i] === '$') {
      if (before[i + 1] === '$') i++
      if (open) open = false
      else if (i + 1 < before.length && !/\s/.test(before[i + 1])) open = true
    }
  }
  return open
}

export interface TextChange {
  from: number
  to: number
  insert: string
}

/** The bracket group `[ ... ]` that `pos` is in, on its line, when it holds a citation. */
function citationGroupAt(text: string, pos: number): { open: number; close: number } | null {
  const lineStart = text.lastIndexOf('\n', pos - 1) + 1
  let lineEnd = text.indexOf('\n', pos)
  if (lineEnd < 0) lineEnd = text.length
  let open = -1
  for (let i = pos - 1; i >= lineStart; i--) {
    if (text[i] === ']') return null
    if (text[i] === '[') {
      open = i
      break
    }
  }
  if (open < 0) return null
  let close = -1
  for (let i = pos; i < lineEnd; i++) {
    if (text[i] === '[') return null
    if (text[i] === ']') {
      close = i
      break
    }
  }
  if (close < 0) return null
  const inside = text.slice(open + 1, close)
  return citationsIn(inside).some((c) => !isCrossRef(c.key)) ? { open, close } : null
}

/** How citing `keys` at `pos` changes the text, each key written with `citeText`:
 * - with `replace` (a citation being typed, or a token to replace), that range becomes `@k1; @k2`;
 * - inside a bracket group that already holds a citation, `; @k1; @k2` goes before its `]`;
 * - otherwise `[@k1; @k2]` goes at `pos`, after a space when the character before is not white
 *   space, `(` or `[`, and `pos` is not at the start of a line.
 * Every key is checked before anything is made: one that cannot be cited throws. */
export function insertCitation(text: string, pos: number, keys: string[], replace?: { from: number; to: number }): TextChange {
  if (!keys.length) throw new Error('No key to cite.')
  const cites = keys.map(citeText)
  const list = cites.join('; ')
  if (replace) return { from: replace.from, to: replace.to, insert: list }
  const group = citationGroupAt(text, pos)
  if (group) return { from: group.close, to: group.close, insert: '; ' + list }
  const before = pos > 0 ? text[pos - 1] : '\n'
  const space = !/\s|\(|\[/.test(before)
  return { from: pos, to: pos, insert: (space ? ' ' : '') + '[' + list + ']' }
}

/** The paper's entries that match every word of `query` (ignoring case) in the key, the authors, the
 * year or the title: those whose key starts with the first word first, then those whose key has it,
 * then the rest; ties by key. An empty query gives the first `limit` by key. */
export function matchReferences(entries: readonly RefEntry[], query: string, limit: number): RefEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const byKey = (a: RefEntry, b: RefEntry): number => {
    const x = a.key.toLowerCase()
    const y = b.key.toLowerCase()
    return x < y ? -1 : x > y ? 1 : a.key < b.key ? -1 : a.key > b.key ? 1 : 0
  }
  if (!words.length) return [...entries].sort(byKey).slice(0, limit)
  const scored: { entry: RefEntry; rank: number }[] = []
  for (const entry of entries) {
    const key = entry.key.toLowerCase()
    const fields = [key, entry.authors.toLowerCase(), entry.year.toLowerCase(), entry.title.toLowerCase()]
    if (!words.every((w) => fields.some((f) => f.includes(w)))) continue
    const rank = key.startsWith(words[0]) ? 0 : key.includes(words[0]) ? 1 : 2
    scored.push({ entry, rank })
  }
  scored.sort((a, b) => a.rank - b.rank || byKey(a.entry, b.entry))
  return scored.slice(0, limit).map((s) => s.entry)
}

/** The paper's keys, to look a cited key up in: as spelled, and by its lower case. */
export interface KeyIndex {
  exact: Map<string, RefEntry>
  folded: Map<string, RefEntry>
}

const indexes = new WeakMap<RefIndex, KeyIndex>()

export function keyIndex(entries: readonly RefEntry[]): KeyIndex {
  const exact = new Map<string, RefEntry>()
  const folded = new Map<string, RefEntry>()
  for (const entry of entries) {
    if (!exact.has(entry.key)) exact.set(entry.key, entry)
    const low = entry.key.toLowerCase()
    if (!folded.has(low)) folded.set(low, entry)
  }
  return { exact, folded }
}

export interface Known {
  /** `known`: the index has the key spelled exactly so. `case`: only in another case, which Pandoc
   * does not find. `unknown`: not at all. */
  as: 'known' | 'case' | 'unknown'
  /** The entry: for `case`, the one whose spelling the file has. */
  entry: RefEntry | null
}

/** Whether the paper's references (`refs.list`'s index, or its keys) have `key`. Pandoc matches keys
 * with regard to case, BibTeX and the backend without: a key known only in another case is not found
 * when the paper renders. */
export function knownAs(refs: RefIndex | KeyIndex, key: string): Known {
  let index: KeyIndex
  if ('entries' in refs) {
    index = indexes.get(refs) ?? keyIndex(refs.entries)
    indexes.set(refs, index)
  } else index = refs
  const exact = index.exact.get(key)
  if (exact) return { as: 'known', entry: exact }
  const folded = index.folded.get(key.toLowerCase())
  if (folded) return { as: 'case', entry: folded }
  return { as: 'unknown', entry: null }
}

/** `Smith et al. 2021`, `Smith`, `2021`, or "". */
export function shortCredit(authors: string, year: string): string {
  return [authors, year].filter(Boolean).join(' ')
}

/** A title as it is compared: lower case, every run of what is not a letter or digit one space. */
function foldTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/[{}\\]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

/** Whether a Zotero row is a reference the paper already has: the same key (in any case) and the same
 * work, by DOI when both have one, else by title. When it cannot be told, it is taken as the same.
 * A row under the paper's key that is another work is not: adding it is a conflict, said as one. */
export function inPaperAlready(entries: readonly RefEntry[], row: ZoteroItem): boolean {
  if (!row.key) return false
  const low = row.key.toLowerCase()
  return entries.some((entry) => {
    if (entry.key.toLowerCase() !== low) return false
    if (entry.doi && row.doi) return entry.doi.toLowerCase() === row.doi.toLowerCase()
    const a = foldTitle(entry.title)
    const b = foldTitle(row.title)
    return !a || !b || a === b
  })
}

// ---------------------------------------------------------------------------
// Where the backend and Zotero stand, in words
// ---------------------------------------------------------------------------

/** JSON-RPC's code for a method the backend does not have: it is older than the app. */
export const METHOD_NOT_FOUND = -32601

/** The backend's sentence without its `error: `. */
export function backendWords(message: string): string {
  return message.replace(/^error: /, '')
}

/** What the window holds of the paper's references after asking `refs.list`. */
export type RefsLoad = { refs: RefIndex; refsOld: false; refsError: null } | { refs: null; refsOld: boolean; refsError: string | null }

/** An answer of `refs.list` as the window keeps it: the index; or none, because the backend is too old
 * to have the method (said nowhere but in the palette and the dialog); or none, with why. */
export function refsFrom(answer: BackendAnswer<RefIndex>): RefsLoad {
  if (answer.ok) return { refs: answer.result, refsOld: false, refsError: null }
  if (answer.code === METHOD_NOT_FOUND) return { refs: null, refsOld: true, refsError: null }
  return { refs: null, refsOld: false, refsError: backendWords(answer.message) }
}

export const BACKEND_TOO_OLD =
  'The scriptorium command this app runs is too old to read references or Zotero. Update it, then open the paper again.'

/** What to say of Zotero when it is not simply working; null when it is (or has not answered yet). */
export function zoteroWords(status: ZoteroStatus | null, backendOld: boolean): string | null {
  if (backendOld) return BACKEND_TOO_OLD
  if (!status || status.state === 'ok') return null
  if (status.state === 'closed') return 'Zotero is not open. The paper’s own references are still here.'
  return backendWords(status.message ?? 'Zotero could not be read.')
}

/** The library's name as Zotero gives it. */
export function libraryName(status: ZoteroStatus | null, id: string | null): string {
  if (!id) return ''
  return status?.libraries.find((l) => l.id === id)?.name ?? (id === 'user' ? 'My Library' : id)
}

/** The exporter, in words. */
export function exporterWords(exporter: string | null): string {
  if (exporter === 'better-bibtex') return 'Better BibTeX'
  if (exporter === 'zotero') return 'Zotero’s own BibTeX export'
  return exporter ?? ''
}

/** A library's collections in the order a list shows them: each under its parent, with how deep it is. */
export function collectionTree(collections: readonly ZoteroCollection[]): { collection: ZoteroCollection; depth: number }[] {
  const keys = new Set(collections.map((c) => c.key))
  const children = new Map<string | null, ZoteroCollection[]>()
  for (const c of collections) {
    const parent = c.parent && keys.has(c.parent) ? c.parent : null
    children.set(parent, [...(children.get(parent) ?? []), c])
  }
  const out: { collection: ZoteroCollection; depth: number }[] = []
  const seen = new Set<string>()
  const walk = (parent: string | null, depth: number): void => {
    const list = [...(children.get(parent) ?? [])].sort((a, b) => a.name.localeCompare(b.name))
    for (const c of list) {
      if (seen.has(c.key)) continue
      seen.add(c.key)
      out.push({ collection: c, depth })
      walk(c.key, depth + 1)
    }
  }
  walk(null, 0)
  return out
}

/** What a refresh did, in a sentence: `3 updated, 2 added, 28 unchanged`. */
export function refreshSentence(result: RefsRefreshed): string {
  return `${result.updated.length} updated, ${result.added.length} added, ${result.unchanged} unchanged`
}

/** `33 references`, `1 reference`. */
export function referenceCount(n: number): string {
  return `${n} ${n === 1 ? 'reference' : 'references'}`
}

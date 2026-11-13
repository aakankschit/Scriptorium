/** The paper's references in the window: the index the editor marks and completes from, the citation
 * palette (the paper's references and Zotero's, put into the text as one citation), and the References
 * dialog (the .bib files, the link to a Zotero library and collection, and Refresh from Zotero).
 *
 * Everything about Zotero and the .bib files is the backend's doing: the window never asks Zotero
 * anything itself, and never writes a .bib or the paper's settings. */

import type { BackendAnswer, RefEntry, RefIndex, RefsAdded, RefsRefreshed, ZoteroCollection, ZoteroItem, ZoteroLink, ZoteroStatus } from '@shared/types'
import { filesChanged, notify, save } from './actions'
import { editor } from './editor/controller'
import { backendWords, keyIndex, METHOD_NOT_FOUND, refsFrom, type KeyIndex } from './lib/citations'
import { get, set } from './store'

const api = window.api

/** A row of the palette: one of the paper's references, or an item in Zotero. */
export type CiteRow = { kind: 'paper'; entry: RefEntry } | { kind: 'zotero'; item: ZoteroItem }

export function rowId(row: CiteRow): string {
  return row.kind === 'paper' ? `paper:${row.entry.key}` : `zotero:${row.item.library}/${row.item.item}`
}

export interface CiteState {
  /** The file the citation goes into. */
  path: string
  query: string
  /** What is chosen replaces this part of the file (a citation being typed, or a key to replace), as
   * long as the file still has `text` there; otherwise it goes in where the cursor is. */
  replace: { from: number; to: number; text: string } | null
  /** Zotero's rows for `zoteroFor`; empty until it has answered. */
  zoteroRows: ZoteroItem[]
  zoteroFor: string
  searching: boolean
  /** Rows picked with Tab, in the order picked. */
  picked: CiteRow[]
  /** References are being added and written. */
  busy: boolean
  /** Why the last insertion did not wholly happen, in the backend's words. */
  errors: string[]
  /** What the backend had to add, such as the exporter it fell back to. */
  note: string | null
}

export interface ReferencesState {
  /** The linked library's collections; null until asked, or with no library linked. */
  collections: ZoteroCollection[] | null
  /** The library `collections` are of. */
  collectionsOf: string | null
  /** What is under way: `link`, `refresh`. */
  busy: string | null
  error: string | null
  refreshed: RefsRefreshed | null
}

let refsSeq = 0
let zoteroSeq = 0
let searchSeq = 0
let collectionsSeq = 0
/** Counts the papers opened: an answer about the last one is dropped. */
let paperSeq = 0
let reloadTimer: ReturnType<typeof setTimeout> | undefined
let countTimer: ReturnType<typeof setTimeout> | undefined
let countedPath: string | null = null

/** The paper's keys, worked out once for each index. */
let keysFor: RefIndex | null = null
let keys: KeyIndex | null = null
function currentKeys(): KeyIndex | null {
  const refs = get().refs
  // a paper with no .bib has nothing to go by: nothing is marked
  if (!refs || !refs.files.length) return null
  if (keysFor !== refs) {
    keysFor = refs
    keys = keyIndex(refs.entries)
  }
  return keys
}

editor.setCitationSource({
  entries: () => (currentKeys() ? get().refs!.entries : null),
  keys: currentKeys,
  onSearch: (query, range) => openCitePalette(query, range),
})

// ---------------------------------------------------------------------------
// The index
// ---------------------------------------------------------------------------

/** A paper was opened: forget the last one's references and Zotero, and read this one's .bib files.
 * Zotero is not asked: opening a paper does not wait for it. */
export function resetReferences(): void {
  paperSeq++
  clearTimeout(reloadTimer)
  set({ refs: null, refsOld: false, refsError: null, zotero: null, zoteroChecking: false, citeUnknown: 0, cite: null, references: null })
  editor.refreshCitations()
  void loadRefs()
}

/** Read the paper's references again (`refs.list`, which reads only files). */
export async function loadRefs(): Promise<void> {
  const seq = ++refsSeq
  const paper = paperSeq
  const answer = await api.backendTry<RefIndex>('refs.list')
  if (seq !== refsSeq || paper !== paperSeq) return
  set(refsFrom(answer))
  editor.refreshCitations()
  countSoon(0)
}

/** A .bib file (or the settings that name them) changed on disk. */
export function reloadRefsSoon(delay = 150): void {
  clearTimeout(reloadTimer)
  reloadTimer = setTimeout(() => void loadRefs(), delay)
}

/** Count the active file's citations that are not found, once typing has paused. */
function countSoon(delay = 300): void {
  clearTimeout(countTimer)
  countTimer = setTimeout(() => {
    const active = get().active
    countedPath = active
    const n = (active && editor.unknownCitations(active)) || 0
    if (get().citeUnknown !== n) set({ citeUnknown: n })
  }, delay)
}

/** What keeps the count of keys not found in step with the text and the file shown. */
export function listenToReferences(): (() => void)[] {
  return [
    editor.onChange((path) => {
      if (path === get().active) countSoon()
    }),
    editor.onCursor((cursor) => {
      if (cursor.path !== countedPath) countSoon(0)
    }),
  ]
}

// ---------------------------------------------------------------------------
// Zotero
// ---------------------------------------------------------------------------

/** What a failed call says of the backend and of Zotero: a backend without the method is too old; a
 * call Zotero could not answer says where Zotero stands. */
function heardOf(answer: BackendAnswer<unknown>): void {
  if (answer.ok) return
  if (answer.code === METHOD_NOT_FOUND) set({ refsOld: true })
  else if (answer.zotero) {
    const now = get().zotero
    if (now) set({ zotero: { ...now, state: answer.zotero, message: answer.message } })
  }
}

/** Ask where Zotero stands (`zotero.status`, which never fails for Zotero's sake). */
export async function checkZotero(): Promise<void> {
  const seq = ++zoteroSeq
  const paper = paperSeq
  set({ zoteroChecking: true })
  const answer = await api.backendTry<ZoteroStatus>('zotero.status')
  if (seq !== zoteroSeq || paper !== paperSeq) return
  if (answer.ok) set({ zotero: answer.result, zoteroChecking: false })
  else {
    set({ zoteroChecking: false })
    heardOf(answer)
    if (answer.code !== METHOD_NOT_FOUND) set({ zotero: null })
  }
  const dialog = get().references
  const library = get().zotero?.link.library
  if (dialog && library && get().zotero?.state === 'ok' && dialog.collectionsOf !== library) void loadCollections(library)
}

/** Ask again, after Zotero was opened or its setting switched on; the palette searches again. */
export async function tryZoteroAgain(): Promise<void> {
  await checkZotero()
  const cite = get().cite
  if (cite) void searchZotero(cite.query)
}

function zoteroWorks(): boolean {
  const z = get().zotero
  return !get().refsOld && (!z || z.state === 'ok')
}

// ---------------------------------------------------------------------------
// The citation palette
// ---------------------------------------------------------------------------

function citeChange(part: Partial<CiteState>): void {
  const now = get().cite
  if (now) set({ cite: { ...now, ...part } })
}

/** Open the palette on `query`. With `range`, what is chosen replaces that part of the file. It opens
 * only over a Markdown or Quarto file that can be typed in. */
export function openCitePalette(query = '', range?: { from: number; to: number }): void {
  const { phase, active } = get()
  if (phase !== 'ready') return
  if (!editor.canCite(active)) {
    notify(
      editor.proposing
        ? 'A proposed edit is showing. Accept or reject it first, then cite.'
        : 'Citations go in a Markdown or Quarto file. Open one and put the cursor where the citation goes.',
      'info',
    )
    return
  }
  const text = range ? editor.slice(range.from, range.to) : null
  set({
    cite: {
      path: active!,
      query,
      replace: range && text !== null ? { ...range, text } : null,
      zoteroRows: [],
      zoteroFor: '',
      searching: false,
      picked: [],
      busy: false,
      errors: [],
      note: null,
    },
  })
  if (!get().refs && !get().refsOld) void loadRefs()
  void checkZotero()
}

export function closeCitePalette(): void {
  set({ cite: null })
  editor.focus()
}

export function setCiteQuery(query: string): void {
  citeChange({ query })
}

/** Search Zotero for `query`; an answer to an older query is dropped. An empty query asks nothing. */
export async function searchZotero(query: string): Promise<void> {
  const seq = ++searchSeq
  if (!query.trim() || !zoteroWorks()) {
    citeChange({ zoteroRows: [], zoteroFor: query, searching: false })
    return
  }
  citeChange({ searching: true })
  const answer = await api.backendTry<ZoteroItem[]>('zotero.search', { q: query, limit: 25 })
  if (seq !== searchSeq || !get().cite) return
  if (answer.ok) citeChange({ zoteroRows: answer.result, zoteroFor: query, searching: false })
  else {
    heardOf(answer)
    citeChange({ zoteroRows: [], zoteroFor: query, searching: false })
    if (!answer.zotero && answer.code !== METHOD_NOT_FOUND) citeChange({ errors: [backendWords(answer.message)] })
  }
}

/** Tab on a row: pick it, or put it back if it is picked. */
export function togglePicked(row: CiteRow): void {
  const cite = get().cite
  if (!cite || cite.busy) return
  const id = rowId(row)
  const picked = cite.picked.some((r) => rowId(r) === id) ? cite.picked.filter((r) => rowId(r) !== id) : [...cite.picked, row]
  citeChange({ picked })
}

/** Save the file references are written to, if it is open with unsaved edits: the backend writes the
 * file on disk, and the edits would otherwise be in the way. False when it could not be saved. */
async function saveTarget(target: string | null | undefined): Promise<boolean> {
  if (!target || !editor.has(target) || !editor.isDirty(target)) return true
  return save(target)
}

/** The backend wrote the .bib: take it into the window now (the editor's buffer, the preview) rather
 * than when the watcher says so, and read the references again so the new key is not marked. */
async function afterWrite(file: string | null | undefined): Promise<void> {
  if (file) await filesChanged([{ path: file, exists: true }])
  await loadRefs()
}

/** Put `rows` into the text as one citation, in that order. Zotero's items the paper lacks are added
 * to its .bib first (`refs.add`); the keys written are the ones it gives back, never a row's. Those it
 * could not add are left out and said why, and the palette stays open; it closes when all went in. */
export async function insertRows(rows: CiteRow[]): Promise<void> {
  const cite = get().cite
  if (!cite || cite.busy || !rows.length) return
  const paper = paperSeq
  citeChange({ busy: true, errors: [], note: null })
  const keys = new Map<string, string>()
  const errors: string[] = []
  let note: string | null = null
  for (const row of rows) if (row.kind === 'paper') keys.set(rowId(row), row.entry.key)
  const wanted = rows.filter((r): r is Extract<CiteRow, { kind: 'zotero' }> => r.kind === 'zotero')
  if (wanted.length) {
    if (!get().refs) await loadRefs() // to know which file to save first
    const target = get().refs?.target
    if (!(await saveTarget(target))) {
      citeChange({ busy: false, errors: [`${target} has unsaved edits and could not be saved, so nothing was added to it.`] })
      return
    }
    const answer = await api.backendTry<RefsAdded>('refs.add', { items: wanted.map((r) => ({ library: r.item.library, item: r.item.item })) })
    if (paper !== paperSeq || !get().cite) return
    if (!answer.ok) {
      heardOf(answer)
      citeChange({ busy: false, errors: [backendWords(answer.message)] })
      return
    }
    const result = answer.result
    note = result.note
    wanted.forEach((row, i) => {
      const key = result.keys[i]
      if (key) keys.set(rowId(row), key)
    })
    for (const c of result.conflicts) errors.push(`${c.key}: ${backendWords(c.why)}`)
    for (const f of result.failed) errors.push(backendWords(f.why))
    if (result.added.length || result.present.length) await afterWrite(result.file)
    if (paper !== paperSeq || !get().cite) return
  }
  const done = rows.filter((r) => keys.has(rowId(r)))
  const now = get().cite!
  const replace = now.replace && editor.slice(now.replace.from, now.replace.to) === now.replace.text ? now.replace : undefined
  let written = false
  if (done.length) {
    try {
      written = editor.cite(now.path, done.map((r) => keys.get(rowId(r))!), replace)
      if (!written) errors.push(`${now.path} is no longer showing, so the citation was not written.`)
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e))
    }
  }
  if (!errors.length) {
    closeCitePalette()
    if (note) notify(note, 'info')
    return
  }
  // what went in is spent: a second Enter does not write it again
  const doneIds = new Set(written ? done.map(rowId) : [])
  citeChange({
    busy: false,
    errors,
    note,
    replace: written ? null : now.replace,
    picked: now.picked.filter((r) => !doneIds.has(rowId(r))),
  })
}

// ---------------------------------------------------------------------------
// The References dialog
// ---------------------------------------------------------------------------

function dialogChange(part: Partial<ReferencesState>): void {
  const now = get().references
  if (now) set({ references: { ...now, ...part } })
}

export function openReferences(): void {
  if (get().phase !== 'ready') return
  if (!get().references) set({ references: { collections: null, collectionsOf: null, busy: null, error: null, refreshed: null } })
  void loadRefs()
  void checkZotero()
}

export function closeReferences(): void {
  set({ references: null })
}

async function loadCollections(library: string): Promise<void> {
  const seq = ++collectionsSeq
  dialogChange({ collections: null, collectionsOf: library })
  const answer = await api.backendTry<ZoteroCollection[]>('zotero.collections', { library })
  if (seq !== collectionsSeq) return
  if (answer.ok) dialogChange({ collections: answer.result })
  else {
    heardOf(answer)
    dialogChange({ collections: [], error: backendWords(answer.message) })
  }
}

/** Link the paper to a library and a collection (`zotero.link`; null library unlinks), at once. */
export async function linkZotero(library: string | null, collection: string | null): Promise<void> {
  const dialog = get().references
  if (!dialog || dialog.busy) return
  dialogChange({ busy: 'link', error: null })
  const answer = await api.backendTry<ZoteroLink>('zotero.link', { library, collection })
  if (!get().references) return
  if (!answer.ok) {
    heardOf(answer)
    dialogChange({ busy: null, error: backendWords(answer.message) })
    return
  }
  const link = answer.result
  const z = get().zotero
  if (z) set({ zotero: { ...z, link, exporter: link.exporter ?? z.exporter } })
  const refs = get().refs
  if (refs) set({ refs: { ...refs, link } })
  dialogChange({ busy: null })
  if (link.library && link.library !== get().references?.collectionsOf) void loadCollections(link.library)
  if (!link.library) dialogChange({ collections: null, collectionsOf: null })
  void loadRefs()
}

/** Bring the paper's entries up to date with Zotero (`refs.refresh`), in the References dialog, which
 * says what happened. The file is saved first if it has unsaved edits. */
export async function refreshFromZotero(): Promise<void> {
  if (get().phase !== 'ready') return
  openReferences()
  // a backend too old to refresh: the dialog says so, and nothing is asked
  if (get().references?.busy || get().refsOld) return
  dialogChange({ busy: 'refresh', error: null, refreshed: null })
  if (!get().refs) await loadRefs() // to know which file to save first
  const target = get().refs?.target
  if (!(await saveTarget(target))) {
    dialogChange({ busy: null, error: `${target} has unsaved edits and could not be saved, so it was not refreshed.` })
    return
  }
  const answer = await api.backendTry<RefsRefreshed>('refs.refresh')
  if (!get().references) return
  if (!answer.ok) {
    heardOf(answer)
    dialogChange({ busy: null, error: backendWords(answer.message) })
    return
  }
  dialogChange({ busy: null, refreshed: answer.result })
  await afterWrite(answer.result.file)
  void checkZotero() // the exporter may have been written into the settings
}

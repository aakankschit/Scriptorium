/** The Journals window: every journal the backend knows, adding one in five ways, removing
 * one of the author's own, and making one the paper's. */

import type { AcsList, FetchedTemplate, JournalAdded, JournalList, JournalSource, JournalUse } from '@shared/types'
import { loadFormats } from './formats'
import { sizesQuestion, writtenWords } from './lib/journals'
import { get, set } from './store'

const api = window.api

export interface JournalsState {
  list: JournalList | null
  /** Why the last thing asked for did not happen. */
  error: string | null
  /** What is under way, to grey the buttons: a journal's key, or "add". */
  busy: string | null
  /** Which way of adding is open. */
  adding: 'acs' | 'rsc' | 'springer' | 'file' | 'quarto' | null
  /** achemso's journals, once asked for. */
  acs: AcsList | null
  /** What the last addition or change had to say. */
  notes: string[]
  /** The publisher template the author is being asked to download. */
  templateAsk: string | null
  /** A Quarto extension the author is being asked to download. */
  fetchAsk: { extension: string; to?: string } | null
  /** A journal just made the paper's whose figure sizes differ from the paper's: waiting for the author's choice. */
  sizes: { key: string; name: string; use: JournalUse } | null
}

function state(): JournalsState | null {
  return get().journals
}

function change(part: Partial<JournalsState>): void {
  const now = state()
  if (now) set({ journals: { ...now, ...part } })
}

async function reload(): Promise<void> {
  const answer = await api.backendTry<JournalList>('journal.list')
  if (!state()) return
  if (answer.ok) change({ list: answer.result })
  else change({ error: answer.message })
}

export function openJournals(): void {
  if (state()) return
  set({ journals: { list: null, error: null, busy: null, adding: null, acs: null, notes: [], fetchAsk: null, templateAsk: null, sizes: null } })
  void reload()
}

export function closeJournals(): void {
  if (state()?.busy !== 'batch') set({ journals: null })
}

/** Open one of the ways of adding a journal (or close it). The ACS way asks achemso for its journals. */
export function showAdding(way: JournalsState['adding']): void {
  change({ adding: way, notes: [], error: null, fetchAsk: null, templateAsk: null })
  if (way === 'acs' && !state()?.acs) {
    void api.backendTry<AcsList>('journal.acs').then((answer) => {
      if (answer.ok) change({ acs: answer.result })
      else change({ error: answer.message })
    })
  }
}

/** A press on one of the ways: open it, or close it if it is the one open. Decided from the
 * window's state as it is at the press, not as it was when the button was last drawn. */
export function toggleAdding(way: NonNullable<JournalsState['adding']>): void {
  showAdding(state()?.adding === way ? null : way)
}

/** Add a journal to the author's own folder. The lists that name journals are read again, the format
 * lists even if the window was closed meanwhile: the journal was added all the same. */
export async function addJournal(source: JournalSource): Promise<boolean> {
  if (state()?.busy) return false
  change({ busy: 'add', error: null, notes: [], fetchAsk: null, templateAsk: null })
  const answer = await api.backendTry<JournalAdded>('journal.add', source as Record<string, unknown>)
  if (!answer.ok) {
    change({ busy: null, error: answer.message })
    return false
  }
  const { journal, notes } = answer.result
  change({ busy: null, adding: null, acs: null, notes: [`${journal.short_name ?? journal.name} was added.`, ...notes] })
  await Promise.all([reload(), loadFormats()])
  return true
}

/** A Quarto journal format named as `org/name`: nothing is downloaded until the author has said so. */
export function askToFetch(extension: string, to?: string): void {
  change({ templateAsk: null, fetchAsk: { extension: extension.trim(), ...(to ? { to } : {}) }, error: null })
}

export function askToFetchTemplate(name: string): void {
  change({ templateAsk: name, fetchAsk: null, error: null, notes: [] })
}

export async function fetchTemplate(): Promise<void> {
  const now = state()
  if (!now?.templateAsk || now.busy) return
  change({ templateAsk: null, busy: 'template', error: null })
  const answer = await api.backendTry<FetchedTemplate>('journal.template.fetch', { name: now.templateAsk })
  if (!answer.ok) {
    change({ busy: null, error: answer.message })
    return
  }
  await Promise.all([reload(), loadFormats()])
  change({ busy: null })
}

export function cancelFetch(): void {
  change({ fetchAsk: null, templateAsk: null })
}

/** Keep the backend's validation and duplicate checks per file. One bad file does
 * not roll back successful imports or prevent later selections being checked. */
export async function importDefinitions(files: string[]): Promise<void> {
  if (!state() || state()?.busy || !files.length) return
  const repo = get().info?.repo
  const notes: string[] = []
  const errors: string[] = []
  change({ busy: 'batch', error: null, notes: [] })
  for (const [index, file] of files.entries()) {
    if (get().info?.repo !== repo || state()?.busy !== 'batch') return
    const name = file.split(/[\\/]/).pop() || file
    change({ notes: [`Importing ${index + 1} of ${files.length} · ${name}`] })
    try {
      const answer = await api.backendTry<JournalAdded>('journal.add', { file })
      if (!answer.ok) {
        const why = answer.message.replace(/^error:\s*/i, '')
        errors.push(why.startsWith(name) ? why : `${name} — ${why}`)
      } else {
        const { journal, notes: details } = answer.result
        notes.push(`${name} — added ${journal.short_name ?? journal.name}.`, ...details)
      }
    } catch (error) {
      errors.push(`${name} — ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  if (get().info?.repo !== repo || state()?.busy !== 'batch') return
  change({ notes: [`Imported ${files.length - errors.length} of ${files.length} formats.`, ...notes], error: errors.join('\n') || null, acs: null, adding: null })
  try {
    await Promise.all([reload(), loadFormats()])
  } finally {
    change({ busy: null })
  }
}

/** Remove one of the author's own journals. As with adding, the format lists follow whether or not the window is still open. */
export async function removeJournal(key: string): Promise<void> {
  if (state()?.busy) return
  change({ busy: key, error: null, notes: [] })
  const answer = await api.backendTry<{ key: string; notes: string[] }>('journal.remove', { key })
  if (!answer.ok) change({ busy: null, error: answer.message })
  else {
    change({ busy: null, notes: [`${key} was removed.`, ...(answer.result.notes ?? [])] })
    await Promise.all([reload(), loadFormats()])
  }
}

/** Make a journal the paper's own: one line of its settings. If the paper's figure sizes are not
 * the journal's, they are left as they are and the author is shown the differences to choose. */
export async function useJournal(key: string, name: string, figureSizes = false): Promise<void> {
  if (state()?.busy) return
  change({ busy: key, error: null, notes: [] })
  const answer = await api.backendTry<JournalUse>('journal.use', { journal: key, ...(figureSizes ? { figure_sizes: true } : {}) })
  if (!state()) return
  if (!answer.ok) {
    change({ busy: null, error: answer.message })
    return
  }
  const use = answer.result
  // sizes to choose about: the paper's own differ from the journal's, or it has none and draws at defaults
  const ask = !figureSizes && sizesQuestion(use) !== null
  const written = writtenWords(use)
  change({
    busy: null,
    sizes: ask ? { key, name, use } : null,
    // The panel that asks says the journal was changed and shows the sizes: the backend's notes on them
    // (written for the command line, flags and all) are not said beside it. What was written is said in the window's words.
    notes: ask
      ? []
      : figureSizes && written
        ? [`The paper’s figure sizes are now ${name}’s. Its figures are drawn again at those sizes at the next render.`, `Written into scriptorium.toml: ${written}.`]
        : [...(figureSizes ? [] : [`${name} is now this paper’s journal.`]), ...(use.notes ?? [])],
  })
  // the paper's settings changed: its formats, and which is its own, follow
  await api.refreshPaper().catch(() => {})
  await Promise.all([reload(), loadFormats()])
}

export function keepSizes(): void {
  change({ sizes: null })
}

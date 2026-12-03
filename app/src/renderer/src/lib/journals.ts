/** The Journals window's own reasoning: where a journal comes from in words, finding an ACS
 * journal by what is typed, and telling a folder from a name on GitHub. */

import type { AcsJournal, JournalRow, JournalUse } from '@shared/types'
import { missingWords } from './formats'
import { isWindowsAbsolutePath } from './paths'
import { isWindows, thisMachine } from './platform'

/** Where a journal comes from, in a few words. */
export function originWords(journal: Pick<JournalRow, 'origin'>): string {
  return journal.origin === 'shipped' ? 'Comes with Scriptorium' : journal.origin === 'personal' ? 'Added by you' : 'A file of this paper'
}

/** Whether it can be typeset here, and if not, why. */
export function standing(journal: JournalRow, platform: NodeJS.Platform = 'darwin'): { ok: boolean; words: string } {
  if (journal.problem) return { ok: false, words: journal.problem }
  if (journal.fetch_template) return { ok: false, words: 'It is typeset with Springer Nature’s LaTeX template, which is not on this computer.' }
  if (!journal.available) return { ok: false, words: missingWords({ available: false, missing: journal.missing }, platform) || `It cannot be typeset on ${thisMachine(platform)}.` }
  return { ok: true, words: journal.typeset ?? '' }
}

/** The journals as the window lists them: the paper's own first, then the author's, then those that
 * ship, each by name. */
export function listed(journals: JournalRow[]): JournalRow[] {
  const rank = (j: JournalRow): number => (j.own ? 0 : j.origin === 'paper' ? 1 : j.origin === 'personal' ? 2 : 3)
  return [...journals].sort((a, b) => rank(a) - rank(b) || (a.short_name ?? a.name).localeCompare(b.short_name ?? b.name))
}

/** The ACS journals whose name has every word typed, in achemso's order. Abbreviations are how
 * the names are written ("J. Chem. Theory Comput."), so a word matches the start of any word. */
export function searchAcs(journals: AcsJournal[], typed: string): AcsJournal[] {
  const words = typed.toLowerCase().split(/[\s.]+/).filter(Boolean)
  if (!words.length) return journals
  return journals.filter((j) => {
    const parts = j.name.toLowerCase().split(/[\s.&,-]+/).filter(Boolean)
    return words.every((word) => parts.some((part) => part.startsWith(word)) || j.code.toLowerCase() === word)
  })
}

/** What was typed for a Quarto journal format: a local folder, or `org/name` on GitHub,
 * which would be downloaded and so is asked about first. */
export function extensionKind(typed: string, platform: NodeJS.Platform = 'darwin'): 'folder' | 'github' | null {
  const text = typed.trim()
  if (!text) return null
  if (/^(\/|~|\.)/.test(text)) return 'folder'
  if (isWindows(platform) && isWindowsAbsolutePath(text)) return 'folder'
  return /^[\w.-]+\/[\w.-]+(@[\w.-]+)?$/.test(text) ? 'github' : null
}

const SIZE_NAMES: Record<string, string> = {
  single_column_cm: 'A one-column figure',
  double_column_cm: 'A two-column figure',
  max_height_cm: 'The tallest a figure may be',
  dpi: 'Resolution',
  font_size_pt: 'Text in figures',
  submission_format: 'The format figures are sent in',
}
const UNITS: Record<string, string> = { single_column_cm: ' cm', double_column_cm: ' cm', max_height_cm: ' cm', dpi: ' dpi', font_size_pt: ' pt' }

/** A figure setting in words: its name and a value with its unit. */
export function sizeWords(key: string, value: unknown): { name: string; value: string } {
  return { name: SIZE_NAMES[key] ?? key.replace(/_/g, ' '), value: `${String(value)}${UNITS[key] ?? ''}` }
}

/** What there is to ask about the figure sizes once a journal is the paper's: 'differ' when the paper keeps
 * sizes of its own that are not the journal's; 'unset' when it has none, so that its figures are drawn at
 * the figure helpers' defaults; null when the paper's sizes are the journal's, or the journal has none. */
export function sizesQuestion(use: JournalUse): 'differ' | 'unset' | null {
  const some = (o: object | undefined): boolean => !!o && Object.keys(o).length > 0
  if (some(use.figure?.kept)) return 'differ'
  return !some(use.figure?.paper) && some(use.figure?.journal) ? 'unset' : null
}

/** The figure sizes to choose about, as rows to show: each with the paper's value and the journal's. */
export function sizeRows(use: JournalUse): { name: string; paper: string; journal: string }[] {
  const question = sizesQuestion(use)
  if (question === 'differ') return Object.entries(use.figure.kept).map(([key, pair]) => ({ name: sizeWords(key, '').name, paper: sizeWords(key, pair.paper).value, journal: sizeWords(key, pair.journal).value }))
  if (question === 'unset') return Object.entries(use.figure.journal ?? {}).map(([key, value]) => ({ name: sizeWords(key, '').name, paper: 'not set', journal: sizeWords(key, value).value }))
  return []
}

/** The sizes that were written into the paper's settings, in words: "A one-column figure 8.3 cm, Resolution 600 dpi". */
export function writtenWords(use: JournalUse): string {
  return Object.entries(use.figure?.written ?? {})
    .map(([key, change]) => {
      const words = sizeWords(key, change.to)
      return `${words.name} ${words.value}`
    })
    .join(', ')
}

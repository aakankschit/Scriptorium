/** The formats a paper can be typeset in, as the PDF's menu and the export window show them.
 * Everything is worked out from what the backend's `format.list` returns: no journal or layout
 * is named here. */

import { PREPRINT, type PaperFormat } from '@shared/types'
import { isWindowsAbsolutePath, withForwardSlashes } from './paths'
import { isWindows, thisMachinePossessive } from './platform'

/** The menu's order: the paper's own journal first, then its own preprint format, then the journals
 * of the publisher it names, then the rest; within a journal, the layout that looks like the printed
 * page before the one that is sent, and any other after. */
export function menuOrder(formats: PaperFormat[]): PaperFormat[] {
  const group = (f: PaperFormat): number => (f.own ? 0 : f.id === PREPRINT ? 1 : f.family ? 2 : 3)
  const layout = (f: PaperFormat): number => (f.layout === 'journal' ? 0 : f.sends ? 1 : 2)
  return formats
    .map((format, at) => ({ format, at }))
    .sort((a, b) => group(a.format) - group(b.format) || (a.format.journal === b.format.journal ? layout(a.format) - layout(b.format) || a.at - b.at : a.at - b.at))
    .map((entry) => entry.format)
}

/** A layout as the menus name it: "Journal layout", "Submission layout", "Template layout". */
export function layoutName(format: PaperFormat): string {
  if (!format.layout) return 'The paper’s own format'
  return format.layout.charAt(0).toUpperCase() + format.layout.slice(1) + ' layout'
}

/** What the backend says of a layout, without the layout's name in front: "two columns, single spaced". */
export function layoutNote(format: PaperFormat): string {
  const said = format.detail.replace(new RegExp(`^${format.layout ?? ''} layout:\\s*`, 'i'), '')
  return format.sends ? `${said}. This is what the journal is sent.` : said
}

/** A format in a few words, for the pane's bar and the log: "J. Chem. Theory Comput., journal layout". */
export function formatName(format: PaperFormat | undefined): string {
  if (!format || format.id === PREPRINT) return 'the paper’s own format'
  return format.layout ? `${format.label}, ${format.layout} layout` : format.label
}

export interface FormatGroup {
  /** A journal's key, or `preprint`. */
  key: string
  title: string
  /** The journal the paper's settings name. */
  own: boolean
  formats: PaperFormat[]
}

/** The menu, by journal: the paper's own journal first, then the paper's own format, then the rest. */
export function menuGroups(formats: PaperFormat[]): FormatGroup[] {
  const groups: FormatGroup[] = []
  for (const format of menuOrder(formats)) {
    const key = format.journal ?? PREPRINT
    let group = groups.find((g) => g.key === key)
    if (!group) groups.push((group = { key, title: format.journal ? format.label : 'This paper', own: format.own, formats: [] }))
    group.formats.push(format)
  }
  return groups
}

/** What a format lacks, as one sentence: the backend gives file names, or a sentence of its own. */
export function missingWords(format: Pick<PaperFormat, 'available' | 'missing' | 'problem' | 'fetch_template'>, platform: NodeJS.Platform = 'darwin'): string {
  if (format.problem) return format.problem
  if (format.available || !format.missing.length) return ''
  if (format.fetch_template) return `Missing: ${format.missing.join(', ')}. Download Springer Nature’s LaTeX template in Journals…`
  const files = format.missing.every((m) => /^[\w.-]+\.\w+$/.test(m))
  const machine = thisMachinePossessive(platform).replace(/^this /, 'This ')
  return files ? `${machine} LaTeX lacks ${format.missing.join(', ')}.` : format.missing.join(' ')
}

export interface JournalChoice {
  journal: string
  name: string
  short: string
  layouts: PaperFormat[]
}

/** The journals a submission can be built for, each with its layouts, the paper's own first. */
export function journalChoices(formats: PaperFormat[]): JournalChoice[] {
  const out: JournalChoice[] = []
  for (const format of menuOrder(formats)) {
    if (!format.journal) continue
    let choice = out.find((c) => c.journal === format.journal)
    if (!choice) out.push((choice = { journal: format.journal, name: format.journal_name ?? format.label, short: format.short_name ?? format.label, layouts: [] }))
    choice.layouts.push(format)
  }
  return out
}

/** The layout a journal is sent in, as the backend marks it; else its last. */
export function sentLayout(choice: JournalChoice | undefined): PaperFormat | undefined {
  return choice?.layouts.find((f) => f.sends) ?? choice?.layouts.find((f) => f.layout === 'submission') ?? choice?.layouts[choice.layouts.length - 1]
}

/** A folder to offer for a bundle: beside the paper's own, named for the paper and the journal. */
export function proposedFolder(repo: string, journal: string, platform: NodeJS.Platform = 'darwin'): string {
  const at = isWindows(platform) ? Math.max(repo.lastIndexOf('/'), repo.lastIndexOf('\\')) : repo.lastIndexOf('/')
  return `${repo.slice(0, at)}${repo[at] ?? '/'}${repo.slice(at + 1)}-${journal}-submission`
}

/** What is wrong with the folder a bundle is to be written in, before the backend is asked. */
export function exportFolderProblem(folder: string, repo: string, platform: NodeJS.Platform = 'darwin'): string | null {
  const windows = isWindows(platform)
  const typed = folder.trim()
  const clean = windows ? withForwardSlashes(typed).replace(/\/+$/, '').toLowerCase() : typed.replace(/\/+$/, '')
  if (!clean) return 'Choose a folder to write the submission in.'
  if (windows ? !isWindowsAbsolutePath(typed) : !clean.startsWith('/')) return 'Give the whole path of the folder.'
  const root = windows ? withForwardSlashes(repo).replace(/\/+$/, '').toLowerCase() : repo
  if (clean === root || clean.startsWith(root + '/')) return 'That is inside the paper’s own folder. A submission is not part of the paper: choose a folder outside it.'
  return null
}

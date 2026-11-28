/** The New Paper window's own reasoning: the folder's name offered from the title, what is
 * wrong with a field before the backend is asked, and the list of files as a tree. */

import type { NewPaperAnswers, NewPaperMade, NewPaperOffer, NewPaperResult } from '@shared/types'
import { withForwardSlashes } from './paths'
import { isWindows } from './platform'

/** A folder name from a title, as `scriptorium new` would make the paper's short name from it. */
export function folderName(title: string): string {
  return title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '')
}

/** A path with ~ for the home folder, as it is shown. */
export function homePath(path: string, platform: NodeJS.Platform = 'darwin'): string {
  if (isWindows(platform)) return path.replace(/^[a-z]:[/\\]Users[/\\][^/\\]+/i, '~')
  return path.replace(/^\/(Users|home)\/[^/]+/, '~')
}

export function folderBaseName(path: string, platform: NodeJS.Platform = 'darwin'): string {
  const normalized = isWindows(platform) ? withForwardSlashes(path) : path
  return normalized.replace(/\/+$/, '').split('/').pop() ?? ''
}

function text(value: unknown, fallback = ''): string {
  // the template's own placeholders ("TODO lead author") are for the file, not for a field
  return typeof value === 'string' && !value.startsWith('TODO') ? value : fallback
}

/** The fields as the window first shows them: the template's defaults, the author from git. */
export function firstAnswers(offer: NewPaperOffer, inPlace = false): NewPaperAnswers {
  const d = offer.defaults
  return {
    journal: text(d.journal) || offer.templates[0]?.id || 'generic',
    title: '',
    parent: offer.parent,
    folder: '',
    in_place: inPlace,
    journal_name: '',
    author_name: offer.identity.author_name ?? text(d.author_name),
    author_email: offer.identity.author_email ?? text(d.author_email),
    author_orcid: text(d.author_orcid),
    affiliation: text(d.affiliation),
    pi_name: '',
    pi_email: '',
    include_si: d.include_si !== false,
    use_lfs: d.use_lfs !== false && offer.tools.git_lfs,
    python: offer.tools.uv ? 'uv' : offer.conda.length ? 'conda' : 'later',
    python_version: text(d.python_version, '3.13'),
    conda: offer.conda[0]?.setting ?? '',
    build: true,
  }
}

export type FieldErrors = Partial<Record<keyof NewPaperAnswers, string>>

/** What is wrong with the fields as they stand, each said beside its field. The folder itself
 * (does it exist, is it empty) is the main process's to look at. */
export function fieldErrors(a: NewPaperAnswers): FieldErrors {
  const errors: FieldErrors = {}
  if (!a.title.trim()) errors.title = 'Give the paper a working title. It can be changed later.'
  if (!a.in_place) {
    if (!a.folder.trim()) errors.folder = 'Give the paper’s folder a name.'
    else if (/[/\\:]/.test(a.folder)) errors.folder = 'A folder’s name cannot have / or : in it.'
  }
  if (a.author_orcid.trim() && !/^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/.test(a.author_orcid.trim())) errors.author_orcid = 'An ORCID looks like 0000-0002-1825-0097.'
  if (a.author_email.trim() && !/^\S+@\S+\.\S+$/.test(a.author_email.trim())) errors.author_email = 'This does not look like an email address.'
  if (a.pi_name.trim() && a.pi_email.trim() && !/^\S+@\S+\.\S+$/.test(a.pi_email.trim())) errors.pi_email = 'This does not look like an email address.'
  if (a.python === 'uv' && !/^3\.\d+$/.test(a.python_version.trim())) errors.python_version = 'Give a version like 3.13.'
  if (a.python === 'conda' && !a.conda) errors.conda = 'Choose one of the conda environments.'
  return errors
}

/** The answers the layout depends on, as one string: the tree is asked for again when it changes. */
export function layoutKey(a: NewPaperAnswers, keys: string[]): string {
  return keys.map((key) => `${key}=${String((a as unknown as Record<string, unknown>)[key])}`).join('&')
}

export interface TreeRow {
  name: string
  depth: number
  folder: boolean
  /** A word on what it is, for the rows the window adds itself. */
  note?: string
}

/** A sorted list of file paths as the rows of a tree: each folder once, before what is in it,
 * folders ahead of files. */
export function treeRows(files: string[]): TreeRow[] {
  interface Node {
    folders: Map<string, Node>
    files: string[]
  }
  const root: Node = { folders: new Map(), files: [] }
  for (const file of files) {
    const parts = file.split('/')
    let node = root
    for (const part of parts.slice(0, -1)) {
      if (!node.folders.has(part)) node.folders.set(part, { folders: new Map(), files: [] })
      node = node.folders.get(part)!
    }
    node.files.push(parts[parts.length - 1])
  }
  const rows: TreeRow[] = []
  const walk = (node: Node, depth: number): void => {
    for (const name of [...node.folders.keys()].sort()) {
      rows.push({ name, depth, folder: true })
      walk(node.folders.get(name)!, depth + 1)
    }
    for (const name of [...node.files].sort()) rows.push({ name, depth, folder: false })
  }
  walk(root, 0)
  return rows
}

/** What making the paper adds to the template's files, which no template lists. */
export function extraRows(a: NewPaperAnswers, offer: NewPaperOffer): TreeRow[] {
  const rows: TreeRow[] = []
  if (offer.tools.git) rows.push({ name: '.git', depth: 0, folder: true, note: 'the first commit' })
  if (a.python === 'uv' && a.build && offer.tools.uv) rows.push({ name: '.venv', depth: 0, folder: true, note: 'the Python environment, built by uv' })
  return rows
}

/** What was and was not made, in sentences, after `scriptorium new` stopped without finishing. */
export function madeWords(made: NewPaperMade, a: NewPaperAnswers): string[] {
  if (!made.folder) return ['Nothing was made: the folder is not there, or is empty.']
  const words = [made.paper ? 'The paper’s files were written.' : 'The folder was made, but the paper’s files are not all there.']
  if (a.python === 'uv' && a.build) words.push(made.environment ? 'Its Python environment was built.' : 'Its Python environment was not built.')
  words.push(made.commit ? 'The first commit was made.' : 'Nothing was committed.')
  return words
}

/** What to tell the author once the new paper is open, when a later step did not go through. */
export function afterNote(result: NewPaperResult, a: NewPaperAnswers): string | null {
  if (a.python === 'uv' && a.build && !result.made.environment) {
    return 'The paper was made, but its Python environment was not built. The Python item in the status bar says how to build it.'
  }
  if (!result.made.commit) return 'The paper was made, but nothing was committed: see the log of what was done.'
  return null
}

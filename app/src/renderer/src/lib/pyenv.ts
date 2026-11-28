/** The paper's Python in words: what the status bar and the Python environment dialog say of it. */

import type { DoctorItem, DoctorReport, EnvGroup, EnvList, PythonEnv } from '@shared/types'
import { homePath } from './newPaper'
import { withForwardSlashes } from './paths'
import { isMac, isWindows, thisMachine } from './platform'

/** A sentence from the backend with its apostrophes as the window's own text has them (the
 * backend writes plain ones, for the terminal). Quotation marks around a name are left alone. */
export function typeset(text: string): string {
  return text.replace(/(?<=\p{L})'(?=\p{L})/gu, '’')
}

/** How the status bar shows the environment: fine, something is wrong, or not looked at yet. */
export type EnvTone = 'ok' | 'warn' | 'idle'

export function envTone(env: PythonEnv | null): EnvTone {
  if (!env) return 'idle'
  if (!env.python || !env.exists || env.ok === false) return 'warn'
  return env.ok ? 'ok' : 'idle'
}

/** What the status bar's item says when pointed at. */
export function envTitle(env: PythonEnv | null): string {
  if (!env) return 'The Python that runs this paper’s code cells'
  const lines = [env.python ?? 'No Python was found.']
  if (env.problem) lines.push(typeset(env.problem))
  else if (env.ok && env.cells) lines.push('It has what this paper’s Python cells need.')
  else if (env.ok) lines.push('This paper has no Python cells yet, so nothing is needed of it.')
  lines.push('Click to see or change the Python environment.')
  return lines.join('\n')
}

/** What kind of thing the interpreter belongs to, to finish "This is …". */
export function kindWords(env: Pick<PythonEnv, 'kind' | 'name' | 'project' | 'in_paper'>, platform: NodeJS.Platform = 'darwin'): string {
  switch (env.kind) {
    case 'uv':
      return env.project ? 'this paper’s own environment, which uv builds from its pyproject.toml' : env.in_paper ? 'an environment in this paper’s folder, made by uv' : 'a virtual environment made by uv'
    case 'venv':
      return env.in_paper ? 'a virtual environment in this paper’s folder' : 'a virtual environment (venv)'
    case 'conda':
      return `the conda environment ${env.name}`
    case 'system':
      if (env.name === 'Homebrew') return `Homebrew’s Python, which is shared by everything on ${thisMachine(platform)} and is not an environment`
      if (env.name === 'macOS') return 'the Python that comes with macOS, which is not an environment'
      return isMac(platform) ? 'a Python that belongs to no environment' : `a Python installed on ${thisMachine(platform)} outside a virtual or conda environment`
    default:
      return 'a Python that is not there'
  }
}

/** Whether the paper names this Python or Scriptorium found it, in a sentence. */
export function sourceWords(env: Pick<PythonEnv, 'source' | 'setting' | 'why'>): string {
  if (env.source === 'setting') return `Set for this paper: python = "${env.setting ?? ''}" in scriptorium.toml.`
  return `Chosen automatically (${typeset(env.why)}). The paper’s settings name no Python.`
}

/** What has been found out about what the paper needs, in a sentence. */
export function needsWords(env: PythonEnv): string {
  if (!env.python) return ''
  if (!env.cells) return 'This paper has no Python cells yet, so nothing is needed of its Python.'
  if (!env.exists) return ''
  if (!env.checked) return 'Checking what it has…'
  if (env.ok) {
    const all = [...env.needs.render, ...env.needs.figures].map((n) => n.package)
    return `It has what this paper needs: ${all.join(', ')}.`
  }
  return ''
}

/** The groups that have something to show: environments, or a word on why conda's could not be asked for. */
export function shownGroups(list: EnvList | null): EnvGroup[] {
  return (list?.groups ?? []).filter((g) => g.envs.length > 0 || g.note)
}

/** A path as the dialog shows it: from the paper's folder when inside it, with ~ for the home folder. */
export function shortPath(path: string, repo: string, platform: NodeJS.Platform = 'darwin'): string {
  if (isWindows(platform)) {
    const root = withForwardSlashes(repo).replace(/\/+$/, '')
    if (root && withForwardSlashes(path).toLowerCase().startsWith(`${root.toLowerCase()}/`)) return path.slice(root.length + 1)
  } else if (path.startsWith(repo + '/')) return path.slice(repo.length + 1)
  return homePath(path, platform)
}

// ---------------------------------------------------------------------------
// Doctor's findings
// ---------------------------------------------------------------------------

/** A finding that asks for something to be done now. What doctor says about figure cells waits
 * until the paper has a Python cell: a paper of prose is not nagged to set up for figures. */
export function counts(item: DoctorItem, report: DoctorReport): boolean {
  return item.level === 'fix' && (item.group !== 'figures' || report.cells)
}

export function fixCount(report: DoctorReport | null): number {
  return report ? report.items.filter((item) => counts(item, report)).length : 0
}

export interface DoctorSection {
  id: DoctorItem['group']
  title: string
  /** Advice for later: nothing in it is counted. */
  later: boolean
  fixes: DoctorItem[]
  notes: DoctorItem[]
  /** How many checks found nothing wrong. */
  passed: number
}

const TITLES: Record<DoctorItem['group'], string> = { paper: 'The paper', figures: 'Figure cells', repo: 'The repository' }

/** The findings as the dialog lists them: by what they are about, what needs doing first. */
export function doctorSections(report: DoctorReport | null): DoctorSection[] {
  if (!report) return []
  return (['paper', 'figures', 'repo'] as const)
    .map((id) => {
      const items = report.items.filter((item) => item.group === id)
      return {
        id,
        title: TITLES[id],
        later: id === 'figures' && !report.cells,
        fixes: items.filter((item) => item.level === 'fix'),
        notes: items.filter((item) => item.level === 'note'),
        passed: items.filter((item) => item.level === 'ok').length,
      }
    })
    .filter((section) => section.fixes.length + section.notes.length + section.passed > 0)
}

/** A finding's text in pieces, so that what is in `backticks` (a command, a setting) can be set apart. */
export function codeParts(text: string): { text: string; code: boolean }[] {
  return text
    .split(/(`[^`]+`)/)
    .filter(Boolean)
    .map((part) => (part.startsWith('`') && part.endsWith('`') && part.length > 2 ? { text: part.slice(1, -1), code: true } : { text: part, code: false }))
}

/** How long a cell took, as the block under it says. */
export function ranIn(seconds: number): string {
  return seconds < 10 ? `${seconds.toFixed(1)} s` : `${Math.round(seconds)} s`
}

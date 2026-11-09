/** Watching the paper's folder for files changed outside the app. */

import { existsSync, watch, type FSWatcher } from 'node:fs'
import path from 'node:path'
import type { FileChange } from '@shared/types'

const WATCHED = /\.(qmd|md|bib|ya?ml|toml|csl|json|tex|py)$/i
const IGNORED_TOP = new Set(['.git', '.quarto', '.scriptorium', '.manuscript-kit', '_output', '_site', '_book', '_freeze', 'node_modules', '.venv'])

/** Is a change to this path (from the paper's folder) worth telling the window about? */
export function isWatched(rel: string): boolean {
  const parts = rel.split('/')
  if (IGNORED_TOP.has(parts[0])) return false
  const name = parts[parts.length - 1]
  if (name.startsWith('.#') || name.endsWith('~') || name.endsWith('.swp')) return false
  return WATCHED.test(name)
}

export class PaperWatcher {
  private watcher: FSWatcher | null = null
  private pending = new Set<string>()
  private timer: NodeJS.Timeout | null = null

  constructor(
    private readonly repo: string,
    private readonly onChanges: (changes: FileChange[]) => void,
    private readonly delay = 150,
  ) {}

  start(): void {
    if (this.watcher) return
    try {
      this.watcher = watch(this.repo, { recursive: true }, (_event, filename) => {
        if (!filename) return
        const rel = filename.split(path.sep).join('/')
        if (!isWatched(rel)) return
        this.pending.add(rel)
        this.timer ??= setTimeout(() => this.flush(), this.delay)
      })
      this.watcher.on('error', () => this.stop())
    } catch {
      this.watcher = null // the folder went away; the app carries on without watching
    }
  }

  stop(): void {
    this.watcher?.close()
    this.watcher = null
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.pending.clear()
  }

  private flush(): void {
    this.timer = null
    const changes = [...this.pending].map((rel) => ({ path: rel, exists: existsSync(path.join(this.repo, rel)) }))
    this.pending.clear()
    if (changes.length) this.onChanges(changes)
  }
}

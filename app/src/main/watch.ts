/** Watching the paper's folder for files changed outside the app.
 *
 * Two ways, because the first cannot be relied on alone. macOS's file events (a recursive
 * fs.watch) report within milliseconds, but they can stall for the whole machine: a stuck
 * fseventsd reports nothing and raises no error. So the folder is also looked through every
 * couple of seconds, comparing each watched file's time and size with what was last told.
 * Either way only names a file; one gate (flush) decides whether it changed, so a change that
 * both ways notice is told once. */

import { watch, type Dirent } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { FileChange } from '@shared/types'

// Record commits, checkouts, fetches and remote changes without walking Git
// objects or responding to the index locks taken by status checks.
const GIT_SIGNALS = new Set(['.git/HEAD', '.git/logs/HEAD', '.git/config', '.git/packed-refs', '.git/FETCH_HEAD'])
const WATCHED = /\.(qmd|md|bib|ya?ml|toml|csl|json|tex|py)$/i
const IGNORED_TOP = new Set(['.git', '.quarto', '.scriptorium', '.manuscript-kit', '_output', '_site', '_book', '_freeze', 'node_modules', '.venv'])
/** Folders the look through the paper never enters, at any depth: large, and not the paper's text. */
const NOT_ENTERED = new Set(['.git', 'node_modules', '.venv', '__pycache__', '.ipynb_checkpoints'])

/** Is a change to this path (from the paper's folder) worth telling the window about? */
export function isWatched(rel: string): boolean {
  if (GIT_SIGNALS.has(rel)) return true
  const parts = rel.split('/')
  if (IGNORED_TOP.has(parts[0]) || parts.some((part) => NOT_ENTERED.has(part))) return false
  const name = parts[parts.length - 1]
  if (name.startsWith('.#') || name.endsWith('~') || name.endsWith('.swp')) return false
  return WATCHED.test(name)
}

/** What a file looked like when last seen: it differs whenever the file has been written. */
type Stamp = string

/** Is this the error of a file or folder that is not there? Any other error says nothing about it. */
function isGone(e: unknown): boolean {
  const code = (e as NodeJS.ErrnoException | null)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/** A file's stamp, or null when it is not there. An error that does not say so is thrown, so
 * that a file that could not be looked at is never told as removed. */
async function stampOf(full: string): Promise<Stamp | null> {
  try {
    const st = await fs.stat(full)
    return st.isFile() ? `${st.mtimeMs}:${st.size}` : null
  } catch (e) {
    if (isGone(e)) return null
    throw e
  }
}

/** Is this the error of a folder the app is not allowed to read? */
function isDenied(e: unknown): boolean {
  const code = (e as NodeJS.ErrnoException | null)?.code
  return code === 'EACCES' || code === 'EPERM'
}

/** Every watched file under the paper's folder, with its stamp. Throws when part of the folder
 * could not be read, since a partial list would make the unread files look removed. A folder the
 * app is not allowed to read is the exception: it is left out like a tool folder, every time, so
 * that it cannot keep the first look from ever being done. So is a Python environment, whatever
 * its name (a venv holds pyvenv.cfg, a conda environment conda-meta/): its folders, relative to
 * the paper's, are added to `envs`. */
export async function scan(repo: string, envs = new Set<string>(), files?: string[]): Promise<Map<string, Stamp>> {
  const seen = new Map<string, Stamp>()
  const walk = async (dir: string, rel: string): Promise<void> => {
    let entries: Dirent[]
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch (e) {
      if (isGone(e)) return // removed while looking
      if (rel && isDenied(e)) return
      throw e
    }
    if (rel && entries.some((entry) => entry.name === 'pyvenv.cfg' || entry.name === 'conda-meta')) {
      envs.add(rel)
      return
    }
    for (const entry of entries) {
      const child = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (NOT_ENTERED.has(entry.name) || (!rel && IGNORED_TOP.has(entry.name))) continue
        await walk(path.join(dir, entry.name), child)
        continue
      }
      // Collect names for the sidebar without extra stats or following symlinks.
      if (entry.isFile()) files?.push(child)
      if (isWatched(child)) {
        const stamp = await stampOf(path.join(dir, entry.name))
        if (stamp) seen.set(child, stamp)
      }
    }
  }
  await walk(repo, '')
  await Promise.all([...GIT_SIGNALS].map(async (rel) => {
    const stamp = await stampOf(path.join(repo, rel))
    if (stamp) seen.set(rel, stamp)
  }))
  return seen
}

/** The files that differ between what was last told and a new look: changed, new, or gone. */
export function differing(told: Map<string, Stamp>, now: Map<string, Stamp>): string[] {
  const names: string[] = []
  for (const [rel, stamp] of now) if (told.get(rel) !== stamp) names.push(rel)
  for (const rel of told.keys()) if (!now.has(rel)) names.push(rel)
  return names
}

/** A source of file events for a folder: `report` is called with each path that may have changed. */
export type Listen = (repo: string, report: (rel: string) => void, failed: () => void) => { close(): void } | null

const fileEvents: Listen = (repo, report, failed) => {
  try {
    const watcher = watch(repo, { recursive: true }, (_event, filename) => {
      if (filename) report(filename.split(path.sep).join('/'))
    })
    watcher.on('error', failed)
    return watcher
  } catch {
    return null // the folder went away; the look through the folder carries on alone
  }
}

export interface WatchOptions {
  /** How long changes are gathered before they are told, in ms. */
  delay?: number
  /** How often the folder is looked through, in ms. */
  every?: number
  /** Where file events come from (the system's, unless a test says otherwise). */
  listen?: Listen
  /** Regular files from a complete sweep, including those whose contents we don't watch. */
  onScan?: (files: string[]) => void
}

export class PaperWatcher {
  private events: { close(): void } | null = null
  private running = false
  private pending = new Set<string>()
  private timer: NodeJS.Timeout | null = null
  private sweepTimer: NodeJS.Timeout | null = null
  /** Each watched file as last told to the window; null until the first look is done. */
  private told: Map<string, Stamp> | null = null
  /** Changes told before the first look was done, to lay over it. */
  private early = new Map<string, Stamp | null>()
  /** The Python environments the last look found (see `scan`): an install into one is not told either. */
  private envs = new Set<string>()
  private readonly delay: number
  private readonly every: number
  private readonly listen: Listen
  private readonly onScan?: WatchOptions['onScan']

  constructor(
    private readonly repo: string,
    private readonly onChanges: (changes: FileChange[]) => void,
    options: WatchOptions = {},
  ) {
    this.delay = options.delay ?? 150
    this.every = options.every ?? 2000
    this.listen = options.listen ?? fileEvents
    this.onScan = options.onScan
  }

  start(): void {
    if (this.running) return
    this.running = true
    this.events = this.listen(
      this.repo,
      (rel) => this.name(rel),
      () => this.closeEvents(), // file events failed: the look through the folder carries on alone
    )
    void this.sweep()
  }

  stop(): void {
    this.running = false
    this.closeEvents()
    if (this.timer) clearTimeout(this.timer)
    if (this.sweepTimer) clearTimeout(this.sweepTimer)
    this.timer = null
    this.sweepTimer = null
    this.pending.clear()
    this.told = null
    this.early.clear()
    this.envs.clear()
  }

  /** Has the folder been looked through once, so that every later change is compared with it? */
  ready(): boolean {
    return this.told !== null
  }

  private closeEvents(): void {
    this.events?.close()
    this.events = null
  }

  /** A file that may have changed: whether it did is decided when the gathered names are told. */
  private name(rel: string): void {
    if (!this.running || !isWatched(rel) || this.inEnv(rel)) return
    this.pending.add(rel)
    this.timer ??= setTimeout(() => void this.flush(), this.delay)
  }

  private inEnv(rel: string): boolean {
    for (const env of this.envs) if (rel.startsWith(env + '/')) return true
    return false
  }

  /** Look through the folder and name every file that differs from what was last told. */
  private async sweep(): Promise<void> {
    const started = Date.now()
    let now: Map<string, Stamp> | null = null
    const envs = new Set<string>()
    const files: string[] | undefined = this.onScan ? [] : undefined
    try {
      now = await scan(this.repo, envs, files)
    } catch {
      // part of the folder could not be read this time: nothing is concluded, and the next look tries again
    }
    if (!this.running) return
    if (now && files) this.onScan?.(files)
    if (now) this.envs = envs
    if (now && this.told) {
      // what was told from inside an environment before a look found it is forgotten, not told as gone
      for (const rel of this.told.keys()) if (this.inEnv(rel)) this.told.delete(rel)
      for (const rel of differing(this.told, now)) this.name(rel)
    } else if (now) {
      this.told = now
      for (const [rel, stamp] of this.early) {
        if (this.inEnv(rel)) continue
        if (stamp === null) this.told.delete(rel)
        else this.told.set(rel, stamp)
      }
      this.early.clear()
    }
    // a large folder is looked through less often, so that looking never takes more than a twentieth of the time
    const wait = Math.max(this.every, (Date.now() - started) * 20)
    this.sweepTimer = setTimeout(() => void this.sweep(), wait)
    this.sweepTimer.unref()
  }

  private async flush(): Promise<void> {
    this.timer = null
    const names = [...this.pending]
    this.pending.clear()
    const looks = await Promise.allSettled(names.map((rel) => stampOf(path.join(this.repo, rel))))
    if (!this.running) return
    const changes: FileChange[] = []
    names.forEach((rel, i) => {
      const look = looks[i]
      if (look.status === 'rejected') return // could not be looked at: the next look through the folder names it again
      const stamp = look.value
      if (this.told) {
        if ((this.told.get(rel) ?? null) === stamp) return // told already, or named without having changed
        if (stamp === null) this.told.delete(rel)
        else this.told.set(rel, stamp)
      } else {
        // before the first look is done there is nothing to compare with but what was told since the start
        if (this.early.has(rel) && this.early.get(rel) === stamp) return
        this.early.set(rel, stamp)
      }
      changes.push({ path: rel, exists: stamp !== null })
    })
    if (changes.length) this.onChanges(changes)
  }
}

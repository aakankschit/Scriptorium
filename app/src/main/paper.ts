/** One open paper: its backend, its renders and its file watcher. */

import { promises as fs } from 'node:fs'
import path from 'node:path'
import {
  renderKey,
  type BackendStatus,
  type FileChange,
  type FileContent,
  type PaperInfo,
  type RenderJob,
  type RenderState,
} from '@shared/types'
import { Backend } from './backend'
import { quartoRunner } from './quarto'
import { RenderQueue } from './renderQueue'
import { syncShadow } from './shadow'
import { PaperWatcher } from './watch'

const LOG_LIMIT = 400_000
/** A change to one of these can change which files the paper is made of. */
const STRUCTURAL = /(\.qmd|_quarto\.ya?ml|scriptorium\.toml|manuscript-kit\.toml)$/

export interface PaperEvents {
  info: (info: PaperInfo) => void
  changes: (changes: FileChange[]) => void
  renderState: (state: RenderState) => void
  renderLog: (key: string, text: string, fresh: boolean) => void
  backend: (status: BackendStatus) => void
}

/** `rel` inside `root`, absolute; an error if it would land outside. */
export function resolveInside(root: string, rel: string): string {
  const full = path.resolve(root, rel)
  if (full !== root && !full.startsWith(root + path.sep)) {
    throw new Error(`${rel} is outside the paper's folder`)
  }
  return full
}

export class PaperSession {
  readonly repo: string
  private readonly queue: RenderQueue
  private readonly watcher: PaperWatcher
  private readonly logs = new Map<string, string>()
  private refreshing: Promise<void> | null = null
  private disposed = false

  private constructor(
    public info: PaperInfo,
    readonly backend: Backend,
    env: NodeJS.ProcessEnv,
    /** The folder Quarto renders in; see shadow.ts. */
    readonly shadow: string,
    private readonly events: PaperEvents,
  ) {
    this.repo = info.repo
    this.queue = new RenderQueue(
      quartoRunner({
        shadow: this.shadow,
        env,
        python: info.python,
        prepare: () => this.prepareShadow(),
      }),
      {
        state: (state) => this.events.renderState(state),
        log: (job, text, fresh) => {
          const key = renderKey(job)
          const log = fresh ? text : (this.logs.get(key) ?? '') + text
          this.logs.set(key, log.slice(-LOG_LIMIT))
          this.events.renderLog(key, text, fresh)
        },
      },
    )
    this.watcher = new PaperWatcher(this.repo, (changes) => {
      this.events.changes(changes)
      if (changes.some((c) => STRUCTURAL.test(c.path))) void this.refreshInfo()
    })
    this.watcher.start()
    backend.on('status', (status) => this.events.backend(status))
  }

  static async open(
    folder: string,
    backendCommand: string,
    env: NodeJS.ProcessEnv,
    shadowFor: (repo: string) => string,
    events: PaperEvents,
  ): Promise<PaperSession> {
    const backend = new Backend(backendCommand, folder, env)
    backend.start()
    try {
      const info = await backend.call<PaperInfo>('paper.open')
      return new PaperSession(info, backend, env, shadowFor(info.repo), events)
    } catch (e) {
      backend.stop()
      throw e
    }
  }

  async read(rel: string): Promise<FileContent> {
    const full = resolveInside(this.repo, rel)
    const [text, st] = await Promise.all([fs.readFile(full, 'utf8'), fs.stat(full)])
    return { text, mtimeMs: st.mtimeMs }
  }

  async write(rel: string, text: string): Promise<FileContent> {
    const full = resolveInside(this.repo, rel)
    await fs.writeFile(full, text, 'utf8')
    const st = await fs.stat(full)
    if (STRUCTURAL.test(rel)) void this.refreshInfo()
    return { text, mtimeMs: st.mtimeMs }
  }

  render(job: RenderJob): void {
    if (!this.info.documents.some((d) => d.path === job.doc)) {
      throw new Error(`${job.doc} is not one of the paper's documents`)
    }
    this.queue.request(job)
  }

  renderStates(): RenderState[] {
    return this.queue.all()
  }

  renderLog(key: string): string {
    return this.logs.get(key) ?? ''
  }

  /** Ask the backend what the paper is made of again; tell the window if it changed. */
  refreshInfo(): Promise<void> {
    this.refreshing ??= (async () => {
      try {
        const next = await this.backend.call<PaperInfo>('paper.open')
        if (!this.disposed && JSON.stringify(next) !== JSON.stringify(this.info)) {
          this.info = next
          this.events.info(next)
        }
      } catch {
        // the backend's status says what went wrong; the last known layout stays
      } finally {
        this.refreshing = null
      }
    })()
    return this.refreshing
  }

  dispose(): void {
    this.disposed = true
    this.watcher.stop()
    this.queue.dispose()
    this.backend.stop()
  }

  private async prepareShadow(): Promise<void> {
    await syncShadow(
      this.repo,
      this.shadow,
      this.info.documents.map((d) => d.path),
    )
  }
}

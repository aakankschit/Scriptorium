/** Renders, one at a time. Asking for a render that is already running makes it
 * run once more when it ends, so the output always catches up with the last save. */

import { renderKey, type RenderJob, type RenderState } from '@shared/types'

export interface RunResult {
  notes?: string[]
  code: number | null
  /** Absolute path of what the render wrote, when it worked. */
  output?: string
}

export type Runner = (job: RenderJob, onLog: (text: string) => void, signal: AbortSignal) => Promise<RunResult>

export interface QueueEvents {
  state: (state: RenderState) => void
  log: (job: RenderJob, text: string, fresh: boolean) => void
}

const LOG_KEPT = 40_000

/**
 * The part of a failed render's log that says what went wrong: from the first
 * line that mentions an error, without the stack trace under it. The end of the
 * log when no line does.
 */
export function errorExcerpt(log: string, lines = 14): string {
  const all = log.split('\n').filter((line) => !/^\s+at\s/.test(line))
  const first = all.findIndex((line) => /\berror\b/i.test(line))
  const picked = first >= 0 ? all.slice(first, first + lines) : all.slice(-lines)
  return picked.join('\n').trim()
}

export class RenderQueue {
  private states = new Map<string, RenderState>()
  private waiting: RenderJob[] = []
  private running: RenderJob | null = null
  private again = new Set<string>()
  private abort: AbortController | null = null
  private disposed = false

  constructor(
    private readonly run: Runner,
    private readonly events: QueueEvents,
    private readonly now: () => number = Date.now,
  ) {}

  state(job: RenderJob): RenderState {
    return this.states.get(renderKey(job)) ?? { ...job, status: 'idle', outputVersion: 0 }
  }

  all(): RenderState[] {
    return [...this.states.values()]
  }

  request(job: RenderJob): void {
    if (this.disposed) return
    const key = renderKey(job)
    if (this.running && renderKey(this.running) === key) {
      this.again.add(key)
      return
    }
    if (this.waiting.some((w) => renderKey(w) === key)) return
    // the HTML preview goes ahead of a waiting PDF
    const at = job.format === 'html' ? this.waiting.findIndex((w) => w.format !== 'html') : -1
    if (at >= 0) this.waiting.splice(at, 0, job)
    else this.waiting.push(job)
    this.update(job, { status: 'queued' })
    void this.pump()
  }

  dispose(): void {
    this.disposed = true
    this.waiting = []
    this.abort?.abort()
  }

  private update(job: RenderJob, change: Partial<RenderState>): RenderState {
    const next = { ...this.state(job), ...change }
    this.states.set(renderKey(job), next)
    this.events.state(next)
    return next
  }

  private async pump(): Promise<void> {
    if (this.running || this.disposed) return
    const job = this.waiting.shift()
    if (!job) return
    this.running = job
    const key = renderKey(job)
    this.abort = new AbortController()
    this.update(job, { status: 'rendering', error: undefined })
    const started = this.now()
    let tail = ''
    let fresh = true
    const onLog = (text: string): void => {
      tail = (tail + text).slice(-LOG_KEPT)
      this.events.log(job, text, fresh)
      fresh = false
    }
    let result: RunResult
    try {
      result = await this.run(job, onLog, this.abort.signal)
    } catch (e) {
      onLog(`\n${e instanceof Error ? e.message : String(e)}\n`)
      result = { code: null }
    }
    this.running = null
    this.abort = null
    if (this.disposed) return
    const seconds = Math.round((this.now() - started) / 100) / 10
    const before = this.state(job)
    if (result.code === 0 && result.output) {
      this.update(job, {
        status: 'ok',
        seconds,
        exitCode: 0,
        finishedAt: this.now(),
        output: result.output,
        notes: result.notes,
        outputVersion: before.outputVersion + 1,
        error: undefined,
      })
    } else {
      this.update(job, {
        status: 'failed',
        seconds,
        exitCode: result.code,
        finishedAt: this.now(),
        error: errorExcerpt(tail) || 'The render failed without saying why.',
      })
    }
    if (this.again.delete(key)) this.request(job)
    void this.pump()
  }
}

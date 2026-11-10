/** Runs a job for a key some time after it is asked for, once however often it
 * was asked meanwhile, and never twice at once for the same key. The reply's
 * Google Doc is brought up to date through one: a burst of answers is one upload. */

export interface Timers {
  set: (fn: () => void, ms: number) => unknown
  clear: (handle: unknown) => void
}

const REAL: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

export type QueuePhase = 'idle' | 'waiting' | 'running'

export class SyncQueue {
  private waiting = new Map<string, unknown>()
  private running = new Set<string>()
  /** Keys asked for again while their job was running, with the delay asked for. */
  private again = new Map<string, number>()

  constructor(
    /** The job. It reports its own failures; one that throws is taken as finished. */
    private readonly run: (key: string) => Promise<void>,
    private readonly delay: number,
    private readonly onPhase: (key: string, phase: QueuePhase) => void = () => {},
    private readonly timers: Timers = REAL,
  ) {}

  phase(key: string): QueuePhase {
    return this.running.has(key) ? 'running' : this.waiting.has(key) ? 'waiting' : 'idle'
  }

  /** Run the job for `key` after the delay, starting the wait again if it was already waiting. */
  request(key: string, delay = this.delay): void {
    if (this.running.has(key)) {
      this.again.set(key, delay)
      return
    }
    this.timers.clear(this.waiting.get(key))
    this.waiting.set(
      key,
      this.timers.set(() => void this.start(key), delay),
    )
    this.onPhase(key, 'waiting')
  }

  /** Run the job for `key` now; if it is running already, once more as soon as it ends. */
  now(key: string): void {
    this.request(key, 0)
  }

  /** Forget a wait (a job already running finishes). */
  cancel(key: string): void {
    this.timers.clear(this.waiting.get(key))
    this.again.delete(key)
    if (this.waiting.delete(key)) this.onPhase(key, this.phase(key))
  }

  clear(): void {
    for (const key of [...this.waiting.keys()]) this.cancel(key)
    this.again.clear()
  }

  private async start(key: string): Promise<void> {
    this.waiting.delete(key)
    this.running.add(key)
    this.onPhase(key, 'running')
    try {
      await this.run(key)
    } catch {
      // a job says for itself what went wrong; the queue only has to carry on
    } finally {
      this.running.delete(key)
      const delay = this.again.get(key)
      this.again.delete(key)
      if (delay === undefined) this.onPhase(key, 'idle')
      else this.request(key, delay)
    }
  }
}

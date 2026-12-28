import { REVIEW_LIMIT, type ChatEvent } from '@shared/types'
import type { ChatSession } from './assistant'

type Emit = (event: ChatEvent) => void

interface Run {
  publish: Emit
  session?: ChatSession
}

const DENIAL = { deny: 'Background agents cannot request changes or ask for input.' }

/** One-shot reviews have their own sessions and never own the editing chat's checkpoints. */
export class AgentRuns {
  private windows = new Map<number, Map<string, Run>>()

  async start(windowId: number, id: string, prompt: string, create: (emit: Emit) => Promise<ChatSession>, publish: Emit): Promise<void> {
    if (!id.trim()) throw new Error('A run ID is required.')
    if (!prompt.trim()) throw new Error('A prompt is required.')
    const runs = this.windows.get(windowId) ?? new Map<string, Run>()
    if (runs.has(id)) throw new Error('An agent with this run ID is already active.')
    if (runs.size >= REVIEW_LIMIT) throw new Error(`Up to ${REVIEW_LIMIT} background agents can run at once. Wait for one to finish or stop it first.`)

    // Reserve before creating the session. Identity matters if a stopped ID is reused.
    const run: Run = { publish }
    runs.set(id, run)
    this.windows.set(windowId, runs)
    const live = (): boolean => this.windows.get(windowId)?.get(id) === run
    const pending: string[] = []
    const emit: Emit = (event) => {
      if (!live() || event.type === 'turn') return
      if (event.type === 'ask') {
        if (run.session) run.session.answer(event.id, DENIAL)
        else pending.push(event.id)
      } else if (event.type === 'result' || (event.type === 'phase' && event.phase === 'off')) {
        this.finish(windowId, id, event)
      } else publish(event)
    }

    try {
      const session = await create(emit)
      if (!live()) return session.close()
      run.session = session
      for (const ask of pending) {
        if (!live()) return
        session.answer(ask, DENIAL)
      }
      if (live()) await session.send(prompt)
    } catch (error) {
      emit({ type: 'phase', phase: 'off', error: error instanceof Error ? error.message : String(error) })
    }
  }

  private finish(windowId: number, id: string, event: ChatEvent): void {
    const runs = this.windows.get(windowId)
    const run = runs?.get(id)
    if (!runs || !run) return
    // Both publishing and closing can synchronously trigger more events.
    runs.delete(id)
    if (!runs.size) this.windows.delete(windowId)
    try {
      run.publish(event)
    } finally {
      run.session?.close()
    }
  }

  stop(windowId: number, id: string): void {
    this.finish(windowId, id, { type: 'result', ok: false, stopped: true, seconds: 0, costUsd: 0 })
  }

  clear(windowId: number): void {
    const runs = this.windows.get(windowId)
    if (!runs) return
    this.windows.delete(windowId)
    for (const run of runs.values()) run.session?.close()
  }
}

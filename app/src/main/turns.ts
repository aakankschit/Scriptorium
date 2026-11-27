/** A checkpoint of the paper before and after each of the assistant's turns, so that a turn
 * can be looked at and taken back whichever assistant made it and however it changed the files
 * (an edit it asked about, or a command it ran).
 *
 * The checkpoints are the backend's (`history.*`): commits kept under the paper's own `.git`
 * that the author's branch, index and stash never notice. A checkpoint that cannot be taken
 * never holds a message up: the turn then simply cannot be undone. */

import { randomUUID } from 'node:crypto'
import type { ChatAbout, ChatEvent, HistoryFile, TurnDone } from '@shared/types'

/** The part of the backend this needs. */
export interface Caller {
  call<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>
}

interface Open {
  turn: string
  before: string
  comment: string | null
  by: string
  skipped: string[]
}

/** A checkpoint is quick (hundredths of a second once the paper has been seen); this is for a
 * paper with very large new files, where the message should go rather than wait. */
const PATIENCE = 20_000

function soon<T>(work: Promise<T>, ms = PATIENCE): Promise<T | null> {
  return Promise.race([work.catch(() => null), new Promise<null>((resolve) => setTimeout(() => resolve(null), ms))])
}

export class Turns {
  /** The turn under way in each window. */
  private open = new Map<number, Open>()
  /** The last piece of work started for each window: the next waits for it, so a turn's
   * "after" is taken before the next turn's "before". */
  private last = new Map<number, Promise<void>>()

  private queue(id: number, work: () => Promise<void>): Promise<void> {
    const next = (this.last.get(id) ?? Promise.resolve()).then(work, work)
    this.last.set(id, next)
    return next
  }

  /** A message is about to go to the assistant: record the paper as it is. */
  begin(id: number, backend: Caller, by: string, about: ChatAbout | undefined): Promise<void> {
    return this.queue(id, async () => {
      this.open.delete(id)
      const turn = randomUUID()
      const comment = about?.comment ?? null
      const made = await soon(
        backend.call<{ id: string; skipped?: string[] }>('history.checkpoint', {
          kind: 'turn-before',
          label: (about?.prompt ?? '').replace(/\s+/g, ' ').slice(0, 72),
          meta: { turn, assistant: by, comment },
        }),
      )
      if (made) this.open.set(id, { turn, before: made.id, comment, by, skipped: made.skipped ?? [] })
    })
  }

  /** The turn has ended, however it ended: record the paper again, and say what the turn changed. */
  end(id: number, backend: Caller, emit: (event: ChatEvent) => void): Promise<void> {
    return this.queue(id, async () => {
      const was = this.open.get(id)
      if (!was) return
      this.open.delete(id)
      const made = await soon(
        backend.call<{ id: string }>('history.checkpoint', {
          kind: 'turn-after',
          meta: { turn: was.turn, assistant: was.by, comment: was.comment },
        }),
      )
      if (!made) return
      const files = await soon(backend.call<HistoryFile[]>('history.changed', { a: was.before, b: made.id }))
      if (!files?.length) return
      let recorded = 0
      if (was.comment) {
        const kept = await soon(
          backend.call<{ added: number }>('changes.record_turn', {
            comment: was.comment,
            before: was.before,
            after: made.id,
            by: was.by,
            turn: was.turn,
          }),
        )
        recorded = kept?.added ?? 0
      }
      const done: TurnDone = { turn: was.turn, before: was.before, after: made.id, files, comment: was.comment, recorded, skipped: was.skipped }
      emit({ type: 'turn', turn: done })
    })
  }

  forget(id: number): void {
    this.open.delete(id)
    this.last.delete(id)
  }
}

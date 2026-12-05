import { describe, expect, it } from 'vitest'
import type { ChatEvent } from '../src/shared/types'
import { Turns } from '../src/main/turns'

type Call = { method: string; params: Record<string, unknown> }

/** A backend that answers checkpoints with ids in order, and says `files` changed. */
function backend(files: unknown[] = [{ path: 'a.qmd', state: 'modified', added: 1, deleted: 1, binary: false }], fail: string[] = []) {
  const calls: Call[] = []
  let n = 0
  return {
    calls,
    call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
      calls.push({ method, params })
      if (fail.includes(method)) return Promise.reject(new Error('no'))
      if (method === 'history.checkpoint') return Promise.resolve({ id: 'c' + ++n } as T)
      if (method === 'history.changed') return Promise.resolve(files as T)
      if (method === 'changes.record_turn') return Promise.resolve({ added: 2 } as T)
      return Promise.resolve(null as T)
    },
  }
}

describe('Turns', () => {
  it('records the paper before and after a turn and says what the turn changed', async () => {
    const b = backend()
    const turns = new Turns()
    const said: ChatEvent[] = []
    await turns.begin(1, b, 'claude', { comment: null, prompt: 'Tighten   the methods\nparagraph' })
    await turns.end(1, b, (e) => said.push(e))
    expect(b.calls.map((c) => c.method)).toEqual(['history.checkpoint', 'history.checkpoint', 'history.changed'])
    const [before, after] = b.calls
    expect(before.params).toMatchObject({ kind: 'turn-before', label: 'Tighten the methods paragraph' })
    expect(after.params).toMatchObject({ kind: 'turn-after' })
    expect((before.params.meta as { turn: string }).turn).toBe((after.params.meta as { turn: string }).turn)
    expect(said).toHaveLength(1)
    expect(said[0]).toMatchObject({ type: 'turn', turn: { before: 'c1', after: 'c2', comment: null, recorded: 0 } })
  })

  it('records the changes for the comment a turn was started from, and only then', async () => {
    const b = backend()
    const turns = new Turns()
    const said: ChatEvent[] = []
    await turns.begin(1, b, 'gemini', { comment: 'JS3.08', prompt: 'fix' })
    await turns.end(1, b, (e) => said.push(e))
    const kept = b.calls.find((c) => c.method === 'changes.record_turn')
    expect(kept?.params).toMatchObject({ comment: 'JS3.08', before: 'c1', after: 'c2', by: 'gemini' })
    expect(said[0]).toMatchObject({ type: 'turn', turn: { comment: 'JS3.08', recorded: 2 } })
  })

  it('says nothing when the turn changed no file, and ends a turn once', async () => {
    const b = backend([])
    const turns = new Turns()
    const said: ChatEvent[] = []
    await turns.begin(1, b, 'claude', { comment: 'JS3.08', prompt: 'explain' })
    await turns.end(1, b, (e) => said.push(e))
    await turns.end(1, b, (e) => said.push(e)) // the result, and then the process going away
    expect(said).toEqual([])
    expect(b.calls.filter((c) => c.method === 'history.checkpoint')).toHaveLength(2)
    expect(b.calls.some((c) => c.method === 'changes.record_turn')).toBe(false)
  })

  it('never holds a message up: a checkpoint that fails leaves a turn that cannot be undone', async () => {
    const b = backend(undefined, ['history.checkpoint'])
    const turns = new Turns()
    const said: ChatEvent[] = []
    await expect(turns.begin(1, b, 'claude', undefined)).resolves.toBeUndefined()
    await expect(turns.end(1, b, (e) => said.push(e))).resolves.toBeUndefined()
    expect(said).toEqual([])
    expect(b.calls.map((c) => c.method)).toEqual(['history.checkpoint'])
  })

  it('keeps each window to its own turn, and takes one turn’s "after" before the next one’s "before"', async () => {
    const b = backend()
    const turns = new Turns()
    const said: ChatEvent[] = []
    await turns.begin(1, b, 'claude', { comment: null, prompt: 'one' })
    const ended = turns.end(1, b, (e) => said.push(e))
    const begun = turns.begin(1, b, 'claude', { comment: null, prompt: 'two' })
    await Promise.all([ended, begun])
    expect(b.calls.map((c) => (c.params.kind as string) ?? c.method)).toEqual(['turn-before', 'turn-after', 'history.changed', 'turn-before'])
    await turns.end(2, b, (e) => said.push(e))
    expect(said).toHaveLength(1)
  })
})

import { describe, expect, it, vi } from 'vitest'
import type { ChatEvent } from '@shared/types'
import type { ChatSession } from '../src/main/assistant'
import { AgentRuns } from '../src/main/agentRuns'

const result: ChatEvent = { type: 'result', ok: true, seconds: 2, costUsd: 0.03 }
const off: ChatEvent = { type: 'phase', phase: 'off', error: 'disconnected' }
const stopped: ChatEvent = { type: 'result', ok: false, seconds: 0, costUsd: 0, stopped: true }
const delta: ChatEvent = { type: 'delta', text: 'First finding' }

function peer() {
  let emit: (event: ChatEvent) => void
  const session = {
    phase: 'off', sessionId: null, start: vi.fn(), send: vi.fn<ChatSession['send']>().mockResolvedValue(undefined),
    interrupt: vi.fn(), setModel: vi.fn(), setEffort: vi.fn(), modeChanged: vi.fn(), answer: vi.fn(), past: vi.fn(),
    // A real session can send an event from inside close().
    close: vi.fn(() => emit(off)),
  } satisfies ChatSession
  let release!: () => void
  const ready = new Promise<void>((resolve) => { release = resolve })
  const create = vi.fn(async (publish: (event: ChatEvent) => void) => {
    emit = publish
    await ready
    return session
  })
  const publish = vi.fn<(event: ChatEvent) => void>()
  return { session, create, publish, release, emit: (event: ChatEvent) => emit(event) }
}

describe('one-shot agent runs', () => {
  it('reserves slots while creating, validates input, and counts each window independently', async () => {
    const runs = new AgentRuns()
    const pending = Array.from({ length: 4 }, () => peer())
    const starts = pending.map((p, i) => runs.start(1, String(i), 'Review', p.create, p.publish))
    const other = peer()
    other.release()
    for (const [windowId, id, prompt] of [[1, '4', 'Review'], [2, '  ', 'Review'], [2, '0', ' \n ']] as const) {
      await expect(runs.start(windowId, id, prompt, other.create, other.publish)).rejects.toThrow(/\S/)
    }
    expect(other.create).not.toHaveBeenCalled()
    await runs.start(2, '0', 'Review', other.create, other.publish)
    runs.stop(1, '0')
    expect(pending[0].publish.mock.calls).toEqual([[stopped]])
    pending.forEach((p) => p.release())
    await Promise.all(starts)
    expect(pending[0].session.send).not.toHaveBeenCalled()
    expect(pending[0].session.close).toHaveBeenCalledTimes(1)
    expect(other.session.close).not.toHaveBeenCalled()
    expect(other.publish).not.toHaveBeenCalled()
    runs.clear(1)
    runs.clear(2)
  })

  it('routes events by run, denies questions and tools locally and discards editing checkpoints', async () => {
    const runs = new AgentRuns()
    const a = peer(), b = peer()
    a.release()
    b.release()
    await runs.start(1, 'a', 'Review methods', a.create, a.publish)
    await runs.start(1, 'b', 'Review results', b.create, b.publish)
    expect(a.create).toHaveBeenCalledTimes(1)
    expect(a.session.send.mock.calls).toEqual([['Review methods']])
    expect(b.session.send.mock.calls).toEqual([['Review results']])
    a.emit(delta)
    b.emit({ type: 'ask', id: 'edit', ask: { kind: 'tool', tool: 'Write', toolId: 't', title: null, input: {}, canAlways: true, edits: [] } })
    b.emit({ type: 'ask', id: 'q', ask: { kind: 'question', toolId: 'u', questions: [] } })
    b.emit({ type: 'turn', turn: { turn: 't', before: 'a', after: 'b', files: [], recorded: 0, comment: null } })
    expect(b.session.answer.mock.calls).toEqual([['edit', { deny: expect.any(String) }], ['q', { deny: expect.any(String) }]])
    expect(a.session.answer).not.toHaveBeenCalled()
    expect(b.publish).not.toHaveBeenCalled()
    runs.stop(1, 'b')
    runs.stop(1, 'b')
    runs.stop(1, 'unknown')
    b.emit(result)
    expect(b.publish.mock.calls).toEqual([[stopped]])
    expect(b.session.close).toHaveBeenCalledTimes(1)
    expect(a.session.close).not.toHaveBeenCalled()
    a.emit(result)
    expect(a.publish.mock.calls).toEqual([[delta], [result]])
  })

  it.each([result, off])('retires on $type before close reentry and ignores old events after reuse', async (terminal) => {
    const runs = new AgentRuns()
    const first = peer(), second = peer()
    const start = runs.start(1, 'a', 'Review', first.create, first.publish)
    second.release()
    await expect(runs.start(1, 'a', 'Review', second.create, second.publish)).rejects.toThrow(/\S/)
    expect(second.create).not.toHaveBeenCalled()
    first.release()
    await start
    first.emit(terminal)
    await runs.start(1, 'a', 'Review', second.create, second.publish)
    first.emit(delta)
    first.emit(result)
    second.emit(delta)
    expect(first.publish.mock.calls).toEqual([[terminal]])
    expect(first.session.close).toHaveBeenCalledTimes(1)
    expect(second.publish.mock.calls).toEqual([[delta]])
    expect(second.session.close).not.toHaveBeenCalled()
    runs.clear(1)
  })

  it('clears active and pending runs silently without touching replacements or other windows', async () => {
    const runs = new AgentRuns()
    const active = peer(), pending = peer(), other = peer(), replacement = peer()
    active.release()
    other.release()
    replacement.release()
    await runs.start(1, 'a', 'Review', active.create, active.publish)
    await runs.start(2, 'a', 'Review', other.create, other.publish)
    const start = runs.start(1, 'b', 'Review', pending.create, pending.publish)
    runs.clear(1)
    await runs.start(1, 'b', 'Review', replacement.create, replacement.publish)
    pending.release()
    await start
    expect(pending.session.send).not.toHaveBeenCalled()
    for (const old of [pending, active]) {
      old.emit(result)
      expect(old.session.close).toHaveBeenCalledTimes(1)
      expect(old.publish).not.toHaveBeenCalled()
    }
    for (const current of [other, replacement]) {
      current.emit(delta)
      expect(current.publish.mock.calls).toEqual([[delta]])
      expect(current.session.close).not.toHaveBeenCalled()
    }
    runs.clear(1)
    runs.clear(2)
  })

  it.each(['create', 'send'])('reports a rejected %s exactly once and frees the id', async (stage) => {
    const runs = new AgentRuns()
    const p = peer()
    p.release()
    const error = new Error('Cannot connect')
    if (stage === 'create') p.create.mockRejectedValueOnce(error)
    else p.session.send.mockRejectedValueOnce(error)
    await runs.start(1, 'a', 'Review', p.create, p.publish)
    expect(p.publish.mock.calls).toEqual([[{ type: 'phase', phase: 'off', error: error.message }]])
    expect(p.session.close).toHaveBeenCalledTimes(stage === 'send' ? 1 : 0)
    const again = peer()
    again.release()
    await runs.start(1, 'a', 'Retry', again.create, again.publish)
    expect(again.session.send.mock.calls).toEqual([['Retry']])
    runs.clear(1)
  })
})

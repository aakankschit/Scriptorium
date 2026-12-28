import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ChatEvent, DraftChatConfig, PaperInfo } from '@shared/types'
import type { ChatSession } from '../src/main/assistant'
import { ParallelChats, type DraftContext } from '../src/main/parallelChats'

const result: ChatEvent = { type: 'result', ok: true, seconds: 1, costUsd: 0 }
const delta: ChatEvent = { type: 'delta', text: 'late output' }
let board: ParallelChats
let info: Pick<PaperInfo, 'repo' | 'documents' | 'others'>

function config(id: string): DraftChatConfig {
  return { id, repo: info.repo, provider: 'gemini', mode: 'auto', agent: 'general', model: null, effort: null }
}

function client(id: string) {
  let context!: DraftContext
  const session = {
    phase: 'off', sessionId: null, start: vi.fn(), send: vi.fn<ChatSession['send']>().mockResolvedValue(undefined),
    interrupt: vi.fn(), setModel: vi.fn(), setEffort: vi.fn(), modeChanged: vi.fn(), answer: vi.fn(), past: vi.fn(),
    close: vi.fn(() => context.emit({ type: 'phase', phase: 'off' })),
  } satisfies ChatSession
  const publish = vi.fn<(event: ChatEvent) => void>()
  const create = vi.fn(async (draft: DraftContext): Promise<ChatSession> => {
    context = draft
    return session
  })
  const send = (message = 'read', patch: Partial<DraftChatConfig> = {}) =>
    board.send(info, { ...config(id), ...patch }, message, create, publish)
  return { session, publish, create, send, get context() { return context } }
}

beforeEach(() => {
  const repo = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-parallel-'))
  writeFileSync(path.join(repo, 'main.qmd'), 'original')
  info = { repo, documents: [{ title: 'Paper', path: 'main.qmd', files: [{ path: 'main.qmd', depth: 0, include_line: null }] }], others: [] }
  board = new ParallelChats()
})
afterEach(async () => {
  await board.clear()
  rmSync(info.repo, { recursive: true, force: true })
})

describe('parallel chat ownership', () => {
  it('routes colliding request ids and follow-ups to the right persistent session', async () => {
    const a = client('a'), b = client('b'), c = client('c')
    await Promise.all([a.send(), b.send(), c.send()])
    expect(new Set([a.context.cwd, b.context.cwd, c.context.cwd, info.repo]).size).toBe(4)
    await expect(client('extra').send()).rejects.toThrow(/Close a chat/)
    await expect(a.send()).rejects.toThrow(/finish/)
    board.answer('b', '1', { allow: 'once' })
    board.answer('a', '1', { deny: 'wait' })
    expect(a.session.answer).toHaveBeenCalledExactlyOnceWith('1', { deny: 'wait' })
    expect(b.session.answer).toHaveBeenCalledExactlyOnceWith('1', { allow: 'once' })
    expect(c.session.answer).not.toHaveBeenCalled()
    await board.stop('b')
    expect(b.session.interrupt).toHaveBeenCalledOnce()
    expect(a.session.interrupt).not.toHaveBeenCalled()
    a.context.emit(result)
    await expect(a.send('other', { agent: 'critic' })).rejects.toThrow(/agent/)
    await expect(a.send('other', { provider: 'claude' })).rejects.toThrow(/assistant/)
    await expect(a.send('other', { repo: info.repo + '2' })).rejects.toThrow(/original paper/)
    await a.send('continue', { mode: 'ask' })
    expect(a.create).toHaveBeenCalledOnce()
    expect(a.session.send).toHaveBeenLastCalledWith('continue')
    expect(a.context.config.mode).toBe('ask')
    expect(c.context.config.mode).toBe('auto')
    expect(b.publish).not.toHaveBeenCalled()
  })

  it('drops late output on close and releases the slot without reusing the draft', async () => {
    const old = client('slot')
    await old.send()
    await board.close('slot')
    expect(existsSync(old.context.cwd)).toBe(false)
    const next = client('slot')
    await next.send()
    old.context.emit(delta)
    expect(old.publish).not.toHaveBeenCalled()
    expect(next.publish).not.toHaveBeenCalled()
    expect(old.context.cwd).not.toBe(next.context.cwd)
    await board.clear()
    expect(board.size).toBe(0)
    expect(next.session.close).toHaveBeenCalledOnce()
    expect(existsSync(next.context.cwd)).toBe(false)
  })

  it.each(['resolve', 'reject'])('ignores a cancelled factory that settles late (%s)', async (outcome) => {
    const waiting = client('a'), next = client('a')
    let finish!: () => void
    const gate = new Promise<void>((resolve) => { finish = resolve })
    const slow = board.send(info, config('a'), 'cancel', async (ctx) => {
      const session = await waiting.create(ctx)
      await gate
      if (outcome === 'reject') throw new Error('stale')
      return session
    }, waiting.publish)
    await vi.waitFor(() => expect(waiting.create).toHaveBeenCalledOnce())
    await board.stop('a')
    expect(waiting.publish).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ stopped: true }))
    await next.send('next')
    finish()
    await slow
    waiting.context.emit(delta)
    expect(waiting.session.send).not.toHaveBeenCalled()
    if (outcome === 'resolve') expect(waiting.session.close).toHaveBeenCalledOnce()
    expect(waiting.publish).toHaveBeenCalledOnce()
    await expect(next.send()).rejects.toThrow(/finish/)
    next.context.emit(result)
    await next.send()
  })

  it('blocks new turns during Apply, rechecks identity after checkpointing and leaves the original intact on close', async () => {
    const a = client('a')
    await a.send()
    writeFileSync(path.join(a.context.cwd, 'main.qmd'), 'proposal')
    expect(await board.changes('a')).toEqual([])
    a.context.emit(result)
    const [file] = await board.changes('a')
    expect(file).toMatchObject({ before: 'original', after: 'proposal' })
    await expect(board.apply('a', file, async (provider, write) => {
      expect(provider).toBe('gemini')
      await expect(a.send()).rejects.toThrow(/finish/)
      await expect(board.apply('a', file, async () => {})).rejects.toThrow(/finish/)
      await board.close('a')
      write()
    })).rejects.toThrow(/closed/)
    expect(readFileSync(path.join(info.repo, 'main.qmd'), 'utf8')).toBe('original')
  })
})

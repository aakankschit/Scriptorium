import { randomUUID } from 'node:crypto'
import { lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ChatArchive, recentConversation } from '../src/main/chatArchive'
import { recoverChat } from '../src/renderer/src/lib/chatRecovery'
import { addUser, answered, applyEvent, EMPTY_CHAT } from '../src/renderer/src/lib/transcript'
import type { ChatState, ChatWorkspace, SavedDraft } from '../src/shared/chatWorkspace'

let profile: string
let archive: ChatArchive
let workspace: ChatWorkspace
const repo = '/papers/β'
function slot(number: number): SavedDraft {
  return {
    number, config: { id: randomUUID(), repo, provider: 'gemini', agent: 'critic', model: null, effort: null, mode: 'auto' },
    started: false, context: false, input: '待つ ' + number, unread: false, chat: EMPTY_CHAT,
  }
}

describe('paper chat archive', () => {
  beforeEach(() => {
    profile = mkdtempSync(join(tmpdir(), 'chat-archive-'))
    archive = new ChatArchive(profile, repo)
    workspace = {
      version: 1, repo, paper: { provider: 'claude', agent: 'general', model: null, effort: null, mode: 'ask' },
      chat: addUser(EMPTY_CHAT, 'Main paper', null, false), input: 'prompt', context: false, view: 'all',
      drafts: [slot(2), slot(3), slot(4)],
    }
  })
  afterEach(() => rmSync(profile, { recursive: true, force: true }))

  it('keeps four independent chats in a private profile folder, including empty slots', () => {
    expect(archive.load()).toBeNull()
    archive.save(workspace)
    const reopened = new ChatArchive(profile, repo)
    expect(reopened.load()).toEqual(workspace)
    expect(new ChatArchive(profile, repo + '2').load()).toBeNull()
    expect(reopened.draftPath(workspace.drafts[1].config.id)).toBe(archive.draftPath(workspace.drafts[1].config.id))
    expect(readdirSync(archive.dir)).toEqual(['conversations.json'])
    if (process.platform !== 'win32') {
      for (const entry of [archive.dir, archive.file]) expect(lstatSync(entry).mode & 0o077).toBe(0)
    }
  })

  it.each<[string, (w: ChatWorkspace) => void]>([
    ['a different paper', (w) => { w.repo = '/somewhere' }],
    ['a foreign copy', (w) => { w.drafts[1].config.repo = '/somewhere' }],
    ['an unknown view', (w) => { w.view = randomUUID() }],
    ['an invalid path', (w) => { w.drafts[2].config.id = '../escape' }],
    ['a duplicate chat', (w) => { w.drafts[2].config.id = w.drafts[0].config.id }],
    ['a duplicate number', (w) => { w.drafts[2].number = 2 }],
    ['too many chats', (w) => { w.drafts.push(slot(5)) }],
    ['missing transcript data', (w) => { Reflect.deleteProperty(w.chat, 'items') }],
  ])('rejects %s before overwriting a good snapshot and when reading it back', (_, corrupt) => {
    archive.save(workspace)
    const bad = structuredClone(workspace)
    corrupt(bad)
    expect(() => archive.save(bad)).toThrow()
    expect(archive.load()).toEqual(workspace)
    writeFileSync(archive.file, JSON.stringify(bad))
    expect(() => new ChatArchive(profile, repo).load()).toThrow()
  })

  it('never reads a linked archive or accepts a path as a chat ID', () => {
    expect(() => archive.draftPath('../other')).toThrow()
    const target = join(profile, 'other')
    writeFileSync(target, JSON.stringify(workspace))
    symlinkSync(target, archive.file)
    expect(() => archive.load()).toThrow()
    archive.save({ ...workspace, input: 'new' })
    expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual(workspace)
  })
})

function permission(chat: ChatState): ChatState {
  const tool = applyEvent(chat, {
    type: 'assistant', id: 'agent', blocks: [{ kind: 'tool', id: 'call1', name: 'Edit', input: {} }],
  })
  return applyEvent(tool, {
    type: 'ask', id: '1',
    ask: { kind: 'tool', tool: 'Edit', toolId: 'call1', input: {}, title: null, canAlways: true, edits: [] },
  })
}

describe('restoring a stopped conversation', () => {
  it('settles unfinished work once and puts queued text ahead of unsent text in order', () => {
    let chat = applyEvent(EMPTY_CHAT, { type: 'phase', phase: 'running' })
    chat = applyEvent(permission(chat), { type: 'delta', text: 'partial reply' })
    chat = addUser(addUser(chat, 'first', null, true), 'second', null, true)
    const restored = recoverChat(chat, 'last')
    expect(restored.input).toBe('first\n\nsecond\n\nlast')
    expect(restored.chat.phase).toBe('off')
    expect(restored.chat.items).toMatchObject([
      { kind: 'tool', state: 'failed' }, { kind: 'ask', state: 'withdrawn' },
      { kind: 'assistant', streaming: false, text: 'partial reply' }, { kind: 'note' },
    ])
    expect(recoverChat(restored.chat, restored.input)).toEqual(restored)
  })

  it('keeps every prior decision tied to its own tool after repeated provider ID reuse', () => {
    let chat = recoverChat(permission(EMPTY_CHAT), '').chat
    chat = recoverChat(answered(permission(chat), 'ask1', 'denied', null), '').chat
    chat = answered(permission(chat), 'ask1', 'allowed', null)
    const asks = chat.items.filter((i) => i.kind === 'ask')
    const tools = chat.items.filter((i) => i.kind === 'tool')
    expect(asks.map((a) => a.state)).toEqual(['withdrawn', 'denied', 'allowed'])
    expect(new Set(asks.map((a) => a.id)).size).toBe(3)
    expect(new Set(tools.map((a) => a.id)).size).toBe(3)
    expect(asks.map((a) => a.ask.toolId)).toEqual(tools.map((t) => t.id))
  })

  it('sends only the last 40 completed messages to a provider without native resume', () => {
    let chat = EMPTY_CHAT
    for (let i = 1; i <= 40; i++) chat = addUser(chat, String(i), null, false)
    chat = applyEvent(chat, { type: 'assistant', id: 'a', blocks: [{ kind: 'text', text: 'answer' }] })
    chat = applyEvent(permission(chat), { type: 'delta', text: 'unfinished' })
    chat = addUser(chat, 'pending', null, true)
    const recent = recentConversation(chat)
    expect(recent).toHaveLength(40)
    expect(recent[0]).toEqual({ role: 'user', text: '2' })
    expect(recent.at(-1)).toEqual({ role: 'assistant', text: 'answer' })
    expect(recentConversation(addUser(chat, 'x'.repeat(40_000), null, false)))
      .toEqual([{ role: 'user', text: 'x'.repeat(32_000) }])
  })
})

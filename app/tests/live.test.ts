/** Real conversations with the assistants signed in on this computer. They are skipped
 * unless asked for by name, because each one uses a little of the author's own plan:
 *
 *   SCRIPTORIUM_LIVE=chatgpt npx vitest run tests/live.test.ts
 *
 * (claude, claude-modes, chatgpt, gemini, local; several with commas.) The paper is a made-up
 * one in a temporary folder, and the only words sent are the ones in this file. */

import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AcpSession } from '../src/main/acp'
import type { ChatSession, ChatSetup, Found } from '../src/main/assistant'
import { ClaudeSession } from '../src/main/claude'
import { CodexSession } from '../src/main/codex'
import { resolveEnv } from '../src/main/env'
import { lookAtOllama } from '../src/main/ollama'
import type { ChatAnswer, ChatAsk, ChatEvent, ChatMode } from '../src/shared/types'

const asked = (process.env.SCRIPTORIUM_LIVE ?? '').split(',').map((s) => s.trim())
/** What happened, for whoever runs this: to the file SCRIPTORIUM_LIVE_LOG names, or the console. */
const note = (...words: unknown[]): void => {
  const line = words.map((w) => (typeof w === 'string' ? w : JSON.stringify(w))).join(' ')
  if (process.env.SCRIPTORIUM_LIVE_LOG) appendFileSync(process.env.SCRIPTORIUM_LIVE_LOG, line + '\n')
  else console.log(line)
}
const SENTENCE = 'The method recovers most of the known binders.'

interface Run {
  events: ChatEvent[]
  found: Found
  /** Wait for the turn under way to end; answers what is asked on the way with `say`. */
  turn: (say?: (ask: ChatAsk) => ChatAnswer) => Promise<{ text: string; asks: ChatAsk[]; ok: boolean; error?: string }>
  setup: ChatSetup
  /** How much the assistant does unasked in this check; "ask" when it is not set. */
  mode?: ChatMode
}

function harness(cwd: string, env: NodeJS.ProcessEnv): Run & { attach: (chat: ChatSession) => void } {
  const events: ChatEvent[] = []
  const run = { events, found: {} as Found } as Run & { attach: (chat: ChatSession) => void }
  let chat: ChatSession | null = null
  let say: (ask: ChatAsk) => ChatAnswer = () => ({ allow: 'once' })
  let asks: ChatAsk[] = []
  let done: ((value: { text: string; asks: ChatAsk[]; ok: boolean; error?: string }) => void) | null = null
  let from = 0
  run.attach = (c) => (chat = c)
  run.setup = {
    cwd,
    env,
    model: null,
    effort: null,
    // every say is put to this check, as before there were modes, unless a check sets another
    mode: () => run.mode ?? 'ask',
    emit: (event) => {
      events.push(event)
      if (event.type === 'ask') {
        asks.push(event.ask)
        setTimeout(() => chat?.answer(event.id, say(event.ask)), 20)
      }
      const failed = event.type === 'phase' && event.phase === 'off' && event.error
      if (event.type === 'result' || failed) {
        const mine = events.slice(from)
        // an answer comes whole at its end, or (from an assistant that only streams) as the pieces it came in
        const whole = mine.flatMap((e) => (e.type === 'assistant' ? e.blocks.flatMap((b) => (b.kind === 'text' ? [b.text] : [])) : [])).join('\n')
        const text = whole || mine.map((e) => (e.type === 'delta' ? e.text : '')).join('')
        from = events.length
        done?.({ text, asks, ok: event.type === 'result' && event.ok, error: event.type === 'result' ? event.error : (event as { error?: string }).error })
        asks = []
      }
    },
    callWindow: async () => 'ok',
    onSession: () => {},
    onFound: (news) => Object.assign(run.found, news),
  }
  run.turn = (how) => {
    if (how) say = how
    return new Promise((resolve) => (done = resolve))
  }
  return run
}

let dir: string
let env: NodeJS.ProcessEnv

beforeEach(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-live-'))
  mkdirSync(path.join(dir, 'sections'))
  writeFileSync(path.join(dir, 'sections', '_results.qmd'), `## Results\n\n${SENTENCE}\nIt is fast.\n`)
  writeFileSync(path.join(dir, 'paper.qmd'), '---\ntitle: A made-up paper\n---\n\n{{< include sections/_results.qmd >}}\n')
  execFileSync('git', ['init', '-q'], { cwd: dir })
  execFileSync('git', ['add', '-A'], { cwd: dir })
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: dir })
  env = await resolveEnv()
})

afterEach(() => rmSync(dir, { recursive: true, force: true }))

const file = (): string => readFileSync(path.join(dir, 'sections', '_results.qmd'), 'utf8')

/** The same short exchange with any assistant: a word back, then an edit that waits to be accepted, then one that is rejected. */
async function exchange(run: Run, chat: ChatSession, edits = true): Promise<void> {
  void chat.send('Reply with the single word: ready')
  const hello = await run.turn()
  note('  said:', JSON.stringify(hello.text.slice(0, 200)), '| runs on:', run.found.account, '| models:', (run.found.models ?? []).map((m) => m.name).join(', '))
  expect(hello.error).toBeUndefined()
  expect(hello.text.toLowerCase()).toContain('ready')
  if (!edits) return

  void chat.send('In sections/_results.qmd, change the word "most" to "nearly all". Make only that edit, with your file-editing tool, and do not run any commands.')
  const edit = await run.turn(() => ({ allow: 'once' }))
  const tool = edit.asks.find((a) => a.kind === 'tool')
  note('  asked:', edit.asks.map((a) => (a.kind === 'tool' ? `${a.tool} ${JSON.stringify(a.input).slice(0, 120)} edits=${a.edits.length}` : 'question')).join(' | '))
  expect(edit.error).toBeUndefined()
  expect(tool?.kind === 'tool' && tool.edits[0]?.before).toContain('recovers most of')
  expect(tool?.kind === 'tool' && tool.edits[0]?.after).toContain('recovers nearly all of')
  expect(file()).toContain('recovers nearly all of')

  void chat.send('Now change "fast" to "slow" in the same file, with your file-editing tool.')
  const refused = await run.turn(() => ({ deny: '' }))
  note('  refused:', refused.asks.map((x) => (x.kind === 'tool' ? x.tool : 'question')).join(', '), '| then said:', JSON.stringify(refused.text.slice(0, 160)))
  note('  tools used:', run.events.flatMap((e) => (e.type === 'assistant' ? e.blocks.flatMap((b) => (b.kind === 'tool' ? [b.name] : [])) : [])).join(', '))
  expect(refused.asks.length).toBeGreaterThan(0)
  expect(file()).toContain('It is fast.')
}

describe.skipIf(!asked.includes('chatgpt'))('ChatGPT, through Codex', () => {
  it('answers, and its edits wait for a say', async () => {
    const run = harness(dir, env)
    const chat = new CodexSession({ ...run.setup, command: 'codex', ephemeral: true })
    run.attach(chat)
    try {
      await exchange(run, chat)
    } finally {
      chat.close()
    }
  }, 240_000)
})

describe.skipIf(!asked.includes('claude'))('Claude, on the plan Claude Code is signed in to', () => {
  it('answers, and its edits wait for a say', async () => {
    const run = harness(dir, env)
    const sdk = await import('@anthropic-ai/claude-agent-sdk')
    const chat = new ClaudeSession({ ...run.setup, sdk, apiKey: null })
    run.attach(chat)
    try {
      await exchange(run, chat)
    } finally {
      chat.close()
    }
  }, 240_000)
})

/** What the turn's tool calls were, and which of them were put to the author. */
const told = (run: Run, from: number, asks: ChatAsk[]): string => {
  const calls = run.events.slice(from).flatMap((e) => (e.type === 'assistant' ? e.blocks.flatMap((b) => (b.kind === 'tool' ? [`${b.name} ${JSON.stringify(b.input).slice(0, 110)}${b.edits?.length ? ' [shown as a diff]' : ''}`] : [])) : []))
  const notes = run.events.slice(from).flatMap((e) => (e.type === 'note' ? [e.text] : []))
  return `calls: ${calls.join(' | ') || 'none'} || asked about: ${asks.map((a) => (a.kind === 'tool' ? `${a.tool} ${JSON.stringify(a.input).slice(0, 110)}` : 'question')).join(' | ') || 'nothing'}${notes.length ? ' || notes: ' + notes.join(' | ') : ''}`
}

// SCRIPTORIUM_LIVE=claude-modes: the three modes with the real Claude Code, on the plan it is signed in to.
// It settles what a stand-in cannot: that Claude Code takes up each mode when asked, mid-chat too, and which
// commands that only read it still puts to the app in "ask".
describe.skipIf(!asked.includes('claude-modes'))('Claude, in each mode', () => {
  it('makes an edit unasked in Auto and in Accept edits, and asks first in Ask', async () => {
    const run = harness(dir, env)
    run.mode = 'auto'
    const sdk = await import('@anthropic-ai/claude-agent-sdk')
    const chat = new ClaudeSession({ ...run.setup, effort: 'low', sdk, apiKey: null })
    run.attach(chat)
    try {
      let from = 0
      void chat.send('In sections/_results.qmd, change the word "most" to "nearly all". Make only that edit, with your file-editing tool, and do not run any commands.')
      const auto = await run.turn()
      note('  models (auto offered):', (run.found.models ?? []).map((m) => `${m.value}=${m.auto}`).join(', '))
      note('  Auto, an edit:', told(run, from, auto.asks), auto.error ? '| error: ' + auto.error : '')
      expect(auto.error).toBeUndefined()
      expect(file()).toContain('recovers nearly all of')
      expect(auto.asks).toHaveLength(0)

      // "ask", taken up in the middle of the chat: which reads are put to the app, and that an edit waits
      run.mode = 'ask'
      from = run.events.length
      void chat.send("Run exactly this one shell command with your Bash tool, and nothing else: sed -n '1,3p' sections/_results.qmd")
      const plain = await run.turn(() => ({ allow: 'once' }))
      note('  Ask, a plain read:', told(run, from, plain.asks))
      from = run.events.length
      void chat.send("Run exactly this one shell command with your Bash tool, and nothing else: git diff --stat; sed -n '1,3p' sections/_results.qmd | head -2")
      const compound = await run.turn(() => ({ allow: 'once' }))
      note('  Ask, a compound read:', told(run, from, compound.asks))
      from = run.events.length
      void chat.send('Now change "fast" to "slow" in the same file, with your file-editing tool.')
      const waited = await run.turn(() => ({ deny: '' }))
      note('  Ask, an edit:', told(run, from, waited.asks))
      expect(waited.asks.some((a) => a.kind === 'tool' && (a.tool === 'Edit' || a.tool === 'Write'))).toBe(true)
      expect(file()).toContain('It is fast.')

      run.mode = 'edits'
      from = run.events.length
      void chat.send('Change "fast" to "quick" in the same file, with your file-editing tool. I do want this edit.')
      const edits = await run.turn(() => ({ allow: 'once' }))
      note('  Accept edits, an edit:', told(run, from, edits.asks))
      expect(file()).toContain('It is quick.')
      expect(edits.asks.filter((a) => a.kind === 'tool' && (a.tool === 'Edit' || a.tool === 'Write'))).toHaveLength(0)
    } finally {
      chat.close()
    }
  }, 600_000)

  it('says what happens when Auto is asked of a model that does not offer it', async () => {
    const look = harness(dir, env)
    const sdk = await import('@anthropic-ai/claude-agent-sdk')
    const first = new ClaudeSession({ ...look.setup, sdk, apiKey: null })
    look.attach(first)
    first.start()
    for (let i = 0; i < 100 && !look.found.models; i++) await new Promise((resolve) => setTimeout(resolve, 200))
    first.close()
    const without = (look.found.models ?? []).find((m) => m.auto === false)
    note('  a model without Auto:', without ? without.value : 'none listed, so there is nothing to try')
    if (!without) return
    const run = harness(dir, env)
    run.mode = 'auto' // as if the window had not known better
    const chat = new ClaudeSession({ ...run.setup, model: without.value, effort: 'low', sdk, apiKey: null })
    run.attach(chat)
    try {
      void chat.send('In sections/_results.qmd, change the word "most" to "nearly all". Make only that edit, with your file-editing tool, and do not run any commands.')
      const turn = await run.turn(() => ({ deny: '' }))
      note(`  Auto asked of ${without.value}:`, told(run, 0, turn.asks), turn.error ? '| error: ' + turn.error : '')
    } finally {
      chat.close()
    }
  }, 300_000)
})

describe.skipIf(!asked.includes('gemini'))('Gemini, through Antigravity', () => {
  it('answers, and its edits wait for a say', async () => {
    const run = harness(dir, env)
    const chat = new AcpSession({ ...run.setup, command: process.env.SCRIPTORIUM_ACP || 'agy acp', engine: 'Antigravity' })
    run.attach(chat)
    try {
      await exchange(run, chat)
    } finally {
      chat.close()
    }
  }, 240_000)
})

describe.skipIf(!asked.includes('local'))('A model on this Mac, through Codex and Ollama', () => {
  it('answers', async () => {
    const local = await lookAtOllama('http://127.0.0.1:11434')
    const model = process.env.SCRIPTORIUM_LIVE_MODEL || local.models?.[0]?.value
    expect(model, 'Ollama has a model').toBeTruthy()
    const run = harness(dir, env)
    const chat = new CodexSession({ ...run.setup, model: model!, command: 'codex', provider: 'ollama', ephemeral: true })
    run.attach(chat)
    try {
      await exchange(run, chat, !!process.env.SCRIPTORIUM_LIVE_EDITS)
    } finally {
      chat.close()
    }
  }, 600_000)
})

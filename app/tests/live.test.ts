/** Real conversations with the assistants signed in on this computer. They are skipped
 * unless asked for by name, because each one uses a little of the author's own plan:
 *
 *   SCRIPTORIUM_LIVE=chatgpt npx vitest run tests/live.test.ts
 *
 * (claude, chatgpt, gemini, local; several with commas.) The paper is a made-up one in a
 * temporary folder, and the only words sent are the ones in this file. */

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
import type { ChatAnswer, ChatAsk, ChatEvent } from '../src/shared/types'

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

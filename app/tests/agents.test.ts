/** Phase 2 tests: Scriptorium custom writing agents wired into Claude, Codex (ChatGPT & Ollama),
 * and ACP (Gemini), including compiled prompt delivery, access guardrails, and per-agent chat history. */

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Options, Query } from '@anthropic-ai/claude-agent-sdk'
import { AcpSession } from '../src/main/acp'
import { composePrompt, effectiveMode, READ_ONLY_DENIAL, readOnlyCommand, withoutContext, wrapAgentPrelude } from '../src/main/assistant'
import { ClaudeSession, type Sdk } from '../src/main/claude'
import { CodexSession } from '../src/main/codex'
import { DEFAULT_AGENT, lastChatFor, SettingsStore, withLastChat } from '../src/main/settings'
import { agentAccessLabel, buildAgentMarkdown, buildRuleMarkdown, currentAgent, draftFromAgent, draftFromRule, originLabel, slugifyKey } from '../src/renderer/src/lib/agents'
import { fixMessage } from '../src/renderer/src/lib/assistants'
import { checkBadges, fixChecksPrompt, stagePrompt, startWorkflowRun } from '../src/renderer/src/lib/workflow'
import type { AgentList, ChatEvent, CheckReport } from '../src/shared/types'

const quote = (p: string): string => `"${p}"`
const FAKE_CODEX = `${quote(process.execPath)} ${quote(path.resolve(__dirname, '../e2e/fake-codex.mjs'))}`
const FAKE_ACP = `${quote(process.execPath)} ${quote(path.resolve(__dirname, '../e2e/fake-acp.mjs'))}`

const temps: string[] = []
function tempPaper(): { paper: string; log: string } {
  const root = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-agent-test-'))
  temps.push(root)
  const paper = path.join(root, 'paper')
  const log = path.join(root, 'log')
  mkdirSync(path.join(paper, 'sections'), { recursive: true })
  mkdirSync(log, { recursive: true })
  writeFileSync(path.join(paper, 'sections', '_results.qmd'), 'Method A recovers 80% of binders.\n')
  return { paper, log }
}

afterEach(async () => {
  while (temps.length) {
    // On Windows a child fake-agent process briefly holds its cwd open while exiting after stdin closes.
    await rm(temps.pop()!, { recursive: true, force: true, maxRetries: 60, retryDelay: 50 })
  }
})

describe('shared agent prompt, access ceiling, and read-only commands', () => {
  it('clamps effective mode to ask for read-only and propose-only agents', () => {
    expect(effectiveMode('auto', 'edit')).toBe('auto')
    expect(effectiveMode('edits', 'edit')).toBe('edits')
    expect(effectiveMode('auto', 'propose-only')).toBe('ask')
    expect(effectiveMode('edits', 'propose-only')).toBe('ask')
    expect(effectiveMode('auto', 'read-only')).toBe('ask')
    expect(effectiveMode('edits', 'read-only')).toBe('ask')
  })

  it('composes base prompt, read-only guardrail, and agent instructions cleanly', () => {
    const critic = composePrompt(false, { access: 'read-only', instructions: '## Active Scriptorium Agent: Manuscript Critic\nCheck claims.' })
    expect(critic).toContain('You are working inside Scriptorium')
    expect(critic).toContain('read-only: do not edit files')
    expect(critic).toContain('Active Scriptorium Agent: Manuscript Critic')

    const general = composePrompt(true, { access: 'edit', instructions: '' })
    expect(general).not.toContain('read-only: do not edit files')
  })

  it('strips ACP agent preludes and context blocks when displaying past user turns', () => {
    const wrapped = wrapAgentPrelude('Base rules\nMore rules', 'Tighten paragraph 2.\n\n<scriptorium-context>\nfile: sections/_intro.qmd\n</scriptorium-context>')
    expect(withoutContext(wrapped)).toBe('Tighten paragraph 2.')
  })

  it('whitelists read-only agent and check CLI commands while blocking mutations', () => {
    expect(readOnlyCommand('scriptorium agent list --json')).toBe(true)
    expect(readOnlyCommand('scriptorium agent show drafter')).toBe(true)
    expect(readOnlyCommand('scriptorium agent validate')).toBe(true)
    expect(readOnlyCommand('scriptorium check sections/_results.qmd --json')).toBe(true)
    expect(readOnlyCommand('scriptorium check sections\\_results.qmd --json')).toBe(true)
    expect(readOnlyCommand('scriptorium agent new my-agent')).toBe(false)
    expect(readOnlyCommand('scriptorium agent remove my-agent')).toBe(false)
  })

  it('uses model-agnostic review instructions when a writing agent is active', () => {
    expect(fixMessage('claude', 'JD2.42')).toBe('Use the scriptorium:review-walk skill for JD2.42.')
    expect(fixMessage('claude', 'JD2.42', 'general')).toBe('Use the scriptorium:review-walk skill for JD2.42.')
    const reviewer = fixMessage('claude', 'JD2.42', 'reviewer')
    expect(reviewer).toContain('scriptorium ledger show JD2.42')
    expect(reviewer).not.toContain('skill')
  })
})

describe('per-agent resumable chat history in settings', () => {
  it('keeps independent threads per (paper, assistant, agent) while reading legacy general chats', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-agent-settings-'))
    temps.push(dir)
    const file = path.join(dir, 'settings.json')
    writeFileSync(file, JSON.stringify({ chats: { '/paper': { claude: { sessionId: 'legacy-1', at: '2026-01-01T00:00:00Z' } } } }))
    const store = new SettingsStore(file)
    expect(store.get().agent).toBe(DEFAULT_AGENT)
    expect(lastChatFor(store.get(), '/paper', 'claude', 'general')?.sessionId).toBe('legacy-1')
    expect(lastChatFor(store.get(), '/paper', 'claude', 'critic')).toBeNull()

    store.update(withLastChat(store.get(), '/paper', 'claude', 'critic', { sessionId: 'critic-1', at: '2026-01-02T00:00:00Z' }))
    store.update(withLastChat(store.get(), '/paper', 'claude', 'drafter', { sessionId: 'drafter-1', at: '2026-01-03T00:00:00Z' }))

    const reloaded = new SettingsStore(file).get()
    expect(lastChatFor(reloaded, '/paper', 'claude', 'general')?.sessionId).toBe('legacy-1')
    expect(lastChatFor(reloaded, '/paper', 'claude', 'critic')?.sessionId).toBe('critic-1')
    expect(lastChatFor(reloaded, '/paper', 'claude', 'drafter')?.sessionId).toBe('drafter-1')

    // Windows drive-letter & backslash repo paths work identically
    const winRepo = 'C:\\Users\\Ada\\My Paper'
    store.update(withLastChat(store.get(), winRepo, 'chatgpt', 'drafter', { sessionId: 'win-1', at: '2026-01-04T00:00:00Z' }))
    expect(lastChatFor(new SettingsStore(file).get(), winRepo, 'chatgpt', 'drafter')?.sessionId).toBe('win-1')
  })
})

describe('ClaudeSession agent enforcement', () => {
  function fakeSdk(): { sdk: Sdk; captured: () => Options | null } {
    let seen: Options | null = null
    const sdk: Sdk = {
      query: ({ options }) => {
        seen = options ?? null
        const q = {
          initializationResult: async () => ({ account: { subscriptionType: 'Max' }, models: [] }),
          setPermissionMode: async () => {},
          setModel: async () => {},
          applyFlagSettings: async () => {},
          interrupt: async () => {},
          close: () => {},
          [Symbol.asyncIterator]: async function* () {
            await new Promise(() => {})
          },
        }
        return q as unknown as Query
      },
      createSdkMcpServer: (() => ({})) as unknown as Sdk['createSdkMcpServer'],
      tool: (() => ({})) as unknown as Sdk['tool'],
      getSessionMessages: (async () => []) as unknown as Sdk['getSessionMessages'],
    }
    return { sdk, captured: () => seen }
  }

  it('enforces read-only disallowedTools, default permissionMode, and denies mutating tools without prompting', async () => {
    const { paper } = tempPaper()
    const { sdk, captured } = fakeSdk()
    const events: ChatEvent[] = []
    const session = new ClaudeSession({
      cwd: paper,
      env: process.env,
      model: null,
      effort: null,
      mode: () => 'auto',
      agent: { key: 'critic', name: 'Manuscript Critic', access: 'read-only', instructions: '## Active Scriptorium Agent: Manuscript Critic\nAudit only.' },
      emit: (e) => events.push(e),
      callWindow: async () => ({}),
      onSession: () => {},
      onFound: () => {},
      sdk,
      apiKey: null,
    })
    session.start()
    const opts = captured()!
    expect(opts.permissionMode).toBe('default')
    expect(opts.disallowedTools).toEqual(['Edit', 'Write', 'NotebookEdit'])
    expect((opts.systemPrompt as { append: string }).append).toContain('Active Scriptorium Agent: Manuscript Critic')

    const ac = new AbortController()
    const editRes = await opts.canUseTool!('Edit', { file_path: 'sections/_results.qmd', old_string: 'a', new_string: 'b' }, { signal: ac.signal, toolUseID: 't1', requestId: 'r1' })
    expect(editRes).toEqual({ behavior: 'deny', message: READ_ONLY_DENIAL })
    const bashRes = await opts.canUseTool!('Bash', { command: 'rm sections/_results.qmd' }, { signal: ac.signal, toolUseID: 't2', requestId: 'r2' })
    expect(bashRes).toEqual({ behavior: 'deny', message: READ_ONLY_DENIAL })
    const read = { command: 'cat sections/_results.qmd | wc -l' }
    const allowed = await opts.canUseTool!('Bash', read, { signal: ac.signal, toolUseID: 't3', requestId: 'r3' })
    expect(allowed).toEqual({ behavior: 'allow', updatedInput: read })
    expect(events.some((e) => e.type === 'ask')).toBe(false)
    session.close()
  })

  it('clamps propose-only agents to default permissionMode even when the user chose auto', () => {
    const { paper } = tempPaper()
    const { sdk, captured } = fakeSdk()
    const session = new ClaudeSession({
      cwd: paper,
      env: process.env,
      model: null,
      effort: null,
      mode: () => 'auto',
      agent: { key: 'drafter', name: 'Scientific Drafter', access: 'propose-only', instructions: 'Follow scientific writing rules.' },
      emit: () => {},
      callWindow: async () => ({}),
      onSession: () => {},
      onFound: () => {},
      sdk,
      apiKey: null,
    })
    session.start()
    expect(captured()!.permissionMode).toBe('default')
    expect(captured()!.disallowedTools).toBeUndefined()
    session.close()
  })
})

describe('CodexSession (ChatGPT & Ollama) agent enforcement', () => {
  async function waitTurn(events: ChatEvent[], send: Promise<void>): Promise<void> {
    await send
    for (let i = 0; i < 200; i++) {
      if (events.some((e) => e.type === 'result')) return
      await new Promise((r) => setTimeout(r, 15))
    }
    throw new Error('Codex turn timed out')
  }

  it('runs read-only agents in a read-only sandbox, injects developerInstructions, and auto-declines edits without asking', async () => {
    const { paper, log } = tempPaper()
    const events: ChatEvent[] = []
    const session = new CodexSession({
      cwd: paper,
      env: { ...process.env, SCRIPTORIUM_FAKE_AGENT_LOG: log },
      model: null,
      effort: null,
      mode: () => 'auto',
      agent: { key: 'critic', name: 'Manuscript Critic', access: 'read-only', instructions: '## Active Scriptorium Agent: Manuscript Critic\nNever edit.' },
      emit: (e) => events.push(e),
      callWindow: async () => ({}),
      onSession: () => {},
      onFound: () => {},
      command: FAKE_CODEX,
    })
    try {
      await waitTurn(events, session.send('edit sections/_results.qmd: 80% => 95%'))
      const started = JSON.parse(readFileSync(path.join(log, 'codex-started.json'), 'utf8'))
      expect(started.sandbox).toBe('read-only')
      expect(started.approvalPolicy).toBe('untrusted')
      expect(started.developerInstructions).toContain('Active Scriptorium Agent: Manuscript Critic')
      events.length = 0
      await waitTurn(events, session.send('run cat sections/_results.qmd | wc -l'))
      expect(events.some((e) => e.type === 'delta' && e.text.includes('It ran.'))).toBe(true)
      expect(events.some((e) => e.type === 'ask')).toBe(false)
      expect(readFileSync(path.join(paper, 'sections', '_results.qmd'), 'utf8')).toContain('80%')
    } finally {
      session.close()
    }
  })

  it('forces propose-only agents to ask for diff approval even when the user mode is edits', async () => {
    const { paper, log } = tempPaper()
    const events: ChatEvent[] = []
    let session!: CodexSession
    session = new CodexSession({
      cwd: paper,
      env: { ...process.env, SCRIPTORIUM_FAKE_AGENT_LOG: log },
      model: null,
      effort: null,
      mode: () => 'edits',
      agent: { key: 'drafter', name: 'Scientific Drafter', access: 'propose-only', instructions: 'Keep one sentence per line.' },
      emit: (e) => {
        events.push(e)
        if (e.type === 'ask') queueMicrotask(() => session.answer(e.id, { deny: 'Hold on.' }))
      },
      callWindow: async () => ({}),
      onSession: () => {},
      onFound: () => {},
      command: FAKE_CODEX,
    })
    try {
      await waitTurn(events, session.send('edit sections/_results.qmd: 80% => 95%'))
      expect(events.some((e) => e.type === 'ask')).toBe(true)
      expect(readFileSync(path.join(paper, 'sections', '_results.qmd'), 'utf8')).toContain('80%')
    } finally {
      session.close()
    }
  })
})

describe('AcpSession (Gemini / Antigravity) agent enforcement', () => {
  it('injects agent instructions in prelude and auto-rejects edits under read-only without prompting', async () => {
    const { paper, log } = tempPaper()
    const events: ChatEvent[] = []
    const session = new AcpSession({
      cwd: paper,
      env: { ...process.env, SCRIPTORIUM_FAKE_AGENT_LOG: log },
      model: null,
      effort: null,
      mode: () => 'edits',
      agent: { key: 'critic', name: 'Manuscript Critic', access: 'read-only', instructions: '## Active Scriptorium Agent: Manuscript Critic\nAudit only.' },
      emit: (e) => events.push(e),
      callWindow: async () => ({}),
      onSession: () => {},
      onFound: () => {},
      command: FAKE_ACP,
      engine: 'Antigravity',
    })
    try {
      await session.send('edit sections/_results.qmd: 80% => 95%')
      const firstPrompt = JSON.parse(readFileSync(path.join(log, 'acp-prompt.json'), 'utf8')).text
      expect(firstPrompt).toContain('<scriptorium-agent>')
      expect(firstPrompt).toContain('Active Scriptorium Agent: Manuscript Critic')
      expect(events.some((e) => e.type === 'ask')).toBe(false)
      expect(readFileSync(path.join(paper, 'sections', '_results.qmd'), 'utf8')).toContain('80%')
    } finally {
      session.close()
    }
  })

  it('requires author approval for paper edits under propose-only even when user mode is edits', async () => {
    const { paper, log } = tempPaper()
    const events: ChatEvent[] = []
    let session!: AcpSession
    session = new AcpSession({
      cwd: paper,
      env: { ...process.env, SCRIPTORIUM_FAKE_AGENT_LOG: log },
      model: null,
      effort: null,
      mode: () => 'edits',
      agent: { key: 'drafter', name: 'Scientific Drafter', access: 'propose-only', instructions: 'Use Plaxco topic sentences.' },
      emit: (e) => {
        events.push(e)
        if (e.type === 'ask') queueMicrotask(() => session.answer(e.id, { allow: 'once' }))
      },
      callWindow: async () => ({}),
      onSession: () => {},
      onFound: () => {},
      command: FAKE_ACP,
      engine: 'Antigravity',
    })
    try {
      await session.send('edit sections/_results.qmd: 80% => 95%')
      expect(events.some((e) => e.type === 'ask')).toBe(true)
      expect(readFileSync(path.join(paper, 'sections', '_results.qmd'), 'utf8')).toContain('95%')
    } finally {
      session.close()
    }
  })
})

describe('renderer agent helpers and Markdown serialization', () => {
  it('slugifies agent names into valid keys and formats labels', () => {
    expect(slugifyKey('Methods Drafter')).toBe('methods-drafter')
    expect(slugifyKey('  ACS / JCTC Style!  ')).toBe('acs-jctc-style')
    expect(agentAccessLabel('read-only')).toBe('Read-only')
    expect(agentAccessLabel('propose-only')).toBe('Propose only')
    expect(originLabel('paper')).toBe('This paper')
    expect(originLabel('personal')).toBe('Personal')
    expect(originLabel('shipped')).toBe('Built-in')
  })

  it('builds valid YAML-frontmatter Markdown for custom agents and rulesets', () => {
    const md = buildAgentMarkdown({
      ...draftFromAgent(null),
      name: 'Methods Drafter',
      description: 'Drafts methods sections with force-field details.',
      body: 'Always list software versions.',
    })
    expect(md).toMatch(/^---\n/)
    expect(md).toContain('name: Methods Drafter')
    expect(md).toContain('access: propose-only')
    expect(md).toContain('scientific-writing')
    expect(md).toContain('Always list software versions.')

    const ruleMd = buildRuleMarkdown({
      ...draftFromRule(null),
      name: 'Lab Style',
      description: 'Our lab rules.',
      banned_phrases: 'delve\ntapestry\n\n',
      body: '## Units\nUse kcal/mol.',
    })
    expect(ruleMd).toContain('name: Lab Style')
    expect(ruleMd).toContain('- delve')
    expect(ruleMd).toContain('- tapestry')
    expect(ruleMd).toContain('Use kcal/mol.')
  })

  it('resolves the active agent cleanly with fallback to general', () => {
    const list: AgentList = {
      agents: [
        { key: 'general', name: 'General Assistant', description: '', extends: null, rules: [], use_paper_style_guide: false, access: 'edit', context: [], checks: [], recommended_effort: null, workflow: null, body: '', origin: 'shipped', source: '', problem: null },
        { key: 'critic', name: 'Manuscript Critic', description: '', extends: null, rules: ['scientific-writing'], use_paper_style_guide: true, access: 'read-only', context: [], checks: [], recommended_effort: null, workflow: null, body: '', origin: 'shipped', source: '', problem: null },
      ],
      rules: [],
      folders: { paper: '', personal: '', shipped: '' },
      rules_folders: { paper: '', personal: '', shipped: '' },
      paper_agent: null,
      style_guide: null,
    }
    expect(currentAgent(list, 'critic')?.name).toBe('Manuscript Critic')
    expect(currentAgent(list, 'missing')?.key).toBe('general')
    expect(currentAgent(null, 'critic')).toBeNull()
  })
})

describe('deterministic check helpers and multi-step workflow prompts', () => {
  const report: CheckReport = {
    files: ['sections/_results.qmd'],
    checks: ['citations', 'one_sentence_per_line', 'ai_tells'],
    ok: false,
    counts: { citations: 1, one_sentence_per_line: 0, ai_tells: 1 },
    findings: [
      { check: 'citations', file: 'sections/_results.qmd', line: 5, message: 'Unknown citation key `@fake2099`', snippet: 'text [@fake2099].' },
      { check: 'ai_tells', file: 'sections/_results.qmd', line: 7, message: 'AI-tell / discouraged phrasing: “delve”', snippet: 'We delve into it.' },
    ],
  }

  it('summarizes check badges and builds a targeted fix prompt', () => {
    expect(checkBadges(report)).toEqual([
      { check: 'citations', label: 'citations', count: 1, ok: false },
      { check: 'one_sentence_per_line', label: '1-sentence/line', count: 0, ok: true },
      { check: 'ai_tells', label: 'AI tells', count: 1, ok: false },
    ])
    const prompt = fixChecksPrompt(report)
    expect(prompt).toContain('sections/_results.qmd:5 [citations]')
    expect(prompt).toContain('sections/_results.qmd:7 [ai_tells]')
  })

  it('builds stage prompts carrying goal, prior stage summary, and deterministic check findings', () => {
    const stages = [
      { id: 'plan', title: 'Plan', agent: 'critic', prompt: 'Outline paragraphs.', gate: 'approve' as const },
      { id: 'verify', title: 'Verify', agent: 'critic', checks: ['citations', 'ai_tells'], prompt: 'Audit the draft.' },
    ]
    const run = startWorkflowRun('section-workflow', 'Section Pipeline', stages, 'Draft Results')
    expect(stagePrompt(run)).toContain('Stage 1/2: Plan')
    expect(stagePrompt(run)).toContain("Author's goal: Draft Results")

    const stage2 = { ...run, index: 1, stageSummaries: { plan: 'Paragraph 1: Binding gain.' }, checkReport: report }
    const p2 = stagePrompt(stage2)
    expect(p2).toContain('Stage 2/2: Verify')
    expect(p2).toContain('Paragraph 1: Binding gain.')
    expect(p2).toContain('Deterministic check findings (2 issue(s))')
    expect(p2).toContain('@fake2099')
  })
})

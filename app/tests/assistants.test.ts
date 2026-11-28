import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { version } from '../package.json'
import { acpModels, acpTool, helpMentionsAcp, parseModelList } from '../src/main/acp'
import { applyUnifiedDiff, appPrompt, readOnlyCommand, withoutContext } from '../src/main/assistant'
import { claudeEnv, runsOn } from '../src/main/claude'
import { changePreview, codexModels, codexRunsOn, pastOf } from '../src/main/codex'
import { describeLocal } from '../src/main/ollama'
import { DEFAULT_SETTINGS, layoutNow, SettingsStore } from '../src/main/settings'
import { currentAssistant, currentEffort, currentRow, draftMessage, effortName, effortNote, fixMessage, modelRows, pickerLabel, setupGuide, standing, usable } from '../src/renderer/src/lib/assistants'
import { JsonRpcClient } from '../src/shared/jsonrpc'
import type { AssistantInfo, ChatModel, ChatStatus } from '../src/shared/types'

const levels = ['low', 'medium', 'high', 'xhigh', 'max'].map((value) => ({ value, description: '' }))
const claudeModels: ChatModel[] = [
  { value: 'default', name: 'Default (recommended)', description: 'Opus 5.5 · Best for everyday, complex tasks', resolved: 'claude-opus-5-5', efforts: levels, defaultEffort: null },
  { value: 'opus', name: 'Opus', description: 'Opus 5.5 · Best for everyday, complex tasks', resolved: 'claude-opus-5-5', efforts: levels, defaultEffort: null },
  { value: 'fable', name: 'Fable', description: 'Fable 5.2 · Most capable for your hardest and longest-running tasks', resolved: 'claude-fable-5-2', efforts: levels, defaultEffort: null },
  { value: 'haiku', name: 'Haiku', description: 'Haiku 5.5 · Fastest for quick answers', resolved: 'claude-haiku-5-5', efforts: levels.slice(0, 3), defaultEffort: null },
]
const gptModels: ChatModel[] = [
  { value: 'gpt-6.1-sol', name: 'GPT-6.1-Sol', description: 'Latest workhorse model.', resolved: null, efforts: [{ value: 'low', description: 'Fast responses with lighter reasoning' }, { value: 'high', description: 'Greater reasoning depth' }], defaultEffort: 'low' },
  { value: 'gpt-6-luna', name: 'GPT-6-Luna', description: 'Fast and affordable.', resolved: null, efforts: [{ value: 'low', description: '' }], defaultEffort: 'low' },
]
const NAMES = { claude: 'Claude', chatgpt: 'ChatGPT', gemini: 'Gemini', local: 'On this Mac' }
const ENGINES = { claude: 'Claude Code', chatgpt: 'Codex', gemini: 'Antigravity', local: 'Ollama' }
const info = (id: AssistantInfo['id'], more: Partial<AssistantInfo> = {}): AssistantInfo => ({
  id,
  name: NAMES[id],
  engine: ENGINES[id],
  state: 'ready',
  account: null,
  help: null,
  models: [],
  model: null,
  effort: null,
  mode: null,
  last: null,
  ...more,
})
const status = (more: Partial<ChatStatus> = {}): ChatStatus => ({
  current: 'claude',
  claudeAuth: 'plan',
  key: { present: false, hint: null },
  assistants: [
    info('claude', { account: 'your Claude Max plan', models: claudeModels }),
    info('chatgpt', { account: 'your ChatGPT Plus plan', models: gptModels }),
    info('gemini', { state: 'missing', help: 'Run "agy update".' }),
    info('local', { state: 'unknown' }),
  ],
  ...more,
})

describe('choosing the assistant, the model and the effort', () => {
  it('lists each model once, the assistant’s own default first and named for what it is', () => {
    const rows = modelRows(claudeModels)
    expect(rows.map((r) => [r.value, r.title])).toEqual([
      [null, 'Opus 5.5'],
      ['fable', 'Fable 5.2'],
      ['haiku', 'Haiku 5.5'],
    ])
    expect(rows[0].note).toBe('Recommended. Best for everyday, complex tasks')
    // an assistant with no "default" entry: the first model is the default, under its own name
    expect(modelRows(gptModels).map((r) => [r.value, r.title, r.note])).toEqual([
      ['gpt-6.1-sol', 'GPT-6.1-Sol', 'Latest workhorse model.'],
      ['gpt-6-luna', 'GPT-6-Luna', 'Fast and affordable.'],
    ])
    // Claude Code words its list in more than one way: the default may be described by the model's name alone
    const other: ChatModel[] = [
      { value: 'default', name: 'Default (recommended)', description: 'Fable 5.2', resolved: 'claude-fable-5-2', efforts: levels, defaultEffort: null },
      { value: 'opus', name: 'Opus 5.5', description: 'For complex work and everyday tasks', resolved: 'claude-opus-5-5', efforts: levels, defaultEffort: null },
      { value: 'fable', name: 'Fable 5.2', description: 'Most capable for your hardest tasks', resolved: 'claude-fable-5-2', efforts: levels, defaultEffort: null },
    ]
    expect(modelRows(other).map((r) => [r.value, r.title, r.note])).toEqual([
      [null, 'Fable 5.2', 'Recommended. Most capable for your hardest tasks'],
      ['opus', 'Opus 5.5', 'For complex work and everyday tasks'],
    ])
    expect(modelRows([{ ...other[0], description: 'Whatever Claude Code would use.', resolved: null }])[0]).toMatchObject({ title: 'Default (recommended)', note: 'Recommended. Whatever Claude Code would use.' })
    // a dot in another maker's description is only a dot
    expect(modelRows([{ value: 'llama3.2:latest', name: 'llama3.2', description: '3.2B parameters · 2.0 GB', resolved: null, efforts: [], defaultEffort: null }])[0]).toMatchObject({ title: 'llama3.2', note: '3.2B parameters · 2.0 GB' })
    expect(modelRows([])).toEqual([])
  })

  it('knows which model is in force: the one chosen, by either of its names, or the default', () => {
    const rows = modelRows(claudeModels)
    expect(currentRow(rows, null)?.title).toBe('Opus 5.5')
    expect(currentRow(rows, 'fable', claudeModels)?.title).toBe('Fable 5.2')
    expect(currentRow(rows, 'claude-haiku-5-5', claudeModels)?.title).toBe('Haiku 5.5')
    expect(currentRow(rows, 'opus', claudeModels)?.value).toBeNull() // the default under its other name
    expect(currentRow(rows, 'a-model-that-is-gone', claudeModels)?.title).toBe('Opus 5.5')
    expect(currentRow([], 'fable')).toBeNull()
  })

  it('keeps an effort only where the model offers it, and falls back to the model’s own', () => {
    const [opus, , haiku] = modelRows(claudeModels)
    expect(currentEffort(opus, 'xhigh')).toBe('xhigh')
    expect(currentEffort(haiku, 'xhigh')).toBeNull() // not offered: the model's own, which is not known
    expect(currentEffort(opus, null)).toBeNull()
    const [sol] = modelRows(gptModels)
    expect(currentEffort(sol, null)).toBe('low') // its usual setting, as Codex says it
    expect(currentEffort(sol, 'high')).toBe('high')
    expect(currentEffort(null, 'high')).toBeNull()
    expect(currentEffort({ value: 'm', title: 'M', note: '', efforts: [], defaultEffort: null }, 'high')).toBeNull()
  })

  it('says on its button who is being talked to, on what, thinking how hard', () => {
    expect(pickerLabel(status())).toEqual({ who: 'Claude', model: 'Opus 5.5', effort: null })
    const set = status()
    set.assistants[0] = { ...set.assistants[0], model: 'fable', effort: 'xhigh' }
    expect(pickerLabel(set)).toEqual({ who: 'Claude', model: 'Fable 5.2', effort: 'Extra high' })
    expect(pickerLabel(status({ current: 'chatgpt' }))).toEqual({ who: 'ChatGPT', model: 'GPT-6.1-Sol', effort: 'Low' })
    expect(pickerLabel(status({ current: 'local' }))).toEqual({ who: 'On this Mac', model: null, effort: null })
    expect(pickerLabel(null)).toEqual({ who: 'Assistant', model: null, effort: null })
    expect(effortName('xhigh')).toBe('Extra high')
    expect(effortName('turbo')).toBe('Turbo')
    expect(effortNote({ value: 'low', description: 'Fast responses' })).toMatch(/small, clear edits/)
    expect(effortNote({ value: 'turbo', description: 'As the maker says' })).toBe('As the maker says')
  })

  it('says where each assistant stands, and whether it can be talked to', () => {
    const s = status()
    const [claude, chatgpt, gemini, local] = s.assistants
    expect(standing(s, claude)).toBe('Runs on your Claude Max plan, through Claude Code.')
    expect(standing(s, chatgpt)).toBe('Runs on your ChatGPT Plus plan, through Codex.')
    expect(standing(s, gemini)).toBe('Run "agy update".')
    // in a row of the picker, the first sentence is enough
    expect(standing(s, { ...gemini, help: 'Codex is not installed on this Mac. Install it (brew install codex), then choose Check again.' }, true)).toBe('Codex is not installed on this Mac.')
    expect(standing(s, claude, true)).toBe('Runs on your Claude Max plan, through Claude Code.')
    expect(standing(s, local)).toMatch(/Through Ollama/)
    expect([usable(s, claude), usable(s, chatgpt), usable(s, gemini), usable(s, local)]).toEqual([true, true, false, true])
    // Claude on a key: it is the key that decides, whatever Claude Code is signed in to
    const byKey = status({ claudeAuth: 'key' })
    expect(usable(byKey, claude)).toBe(false)
    expect(standing(byKey, claude)).toMatch(/Needs your Anthropic API key/)
    const withKey = status({ claudeAuth: 'key', key: { present: true, hint: 'AbCd' } })
    expect(usable(withKey, claude)).toBe(true)
    expect(standing(withKey, claude)).toMatch(/ending AbCd/)
    expect(currentAssistant(status({ current: 'chatgpt' }))?.name).toBe('ChatGPT')
    expect(currentAssistant(null)).toBeNull()
  })

  it('hands a comment to Claude’s skill, and tells the others the steps', () => {
    expect(fixMessage('claude', 'DM2.42')).toBe('Use the scriptorium:review-walk skill for DM2.42.')
    const steps = fixMessage('chatgpt', 'DM2.42')
    expect(steps).toMatch(/scriptorium ledger show DM2\.42/)
    expect(steps).toMatch(/scriptorium ledger set DM2\.42 --status applied --response/)
    expect(steps).not.toMatch(/skill/)
  })

  it('asks for a response to be proposed first, and recorded only on a yes', () => {
    const asked = draftMessage('DM2.42')
    expect(asked).toMatch(/^Draft my response to review comment DM2\.42:/)
    expect(asked).toMatch(/Show me the wording first/)
    expect(asked).toMatch(/record it \(scriptorium ledger set DM2\.42 --response "\.\.\."\) only when I agree\.$/)
    expect(asked).not.toMatch(/\n/) // one short paragraph: it shows in the chat as the author's message
  })
})

describe('the window’s layout, as saved', () => {
  it('gives the assistant its own pane, open, in a layout saved before it had one', () => {
    const before = { sidebarWidth: 250, dockWidth: 600, marginWidth: 300, sidebarOpen: false, dockOpen: true, marginOpen: true, logOpen: false }
    // whoever had the chat showing as the right pane's tab (under either of its old names) has it showing still
    for (const tab of ['chat', 'claude']) {
      expect(layoutNow({ ...before, dockTab: tab })).toEqual({ ...before, chatWidth: DEFAULT_SETTINGS.layout.chatWidth, chatOpen: true, dockTab: 'paper' })
    }
    expect(layoutNow({ ...before, dockTab: 'reply' })).toMatchObject({ dockTab: 'reply', dockWidth: 600, chatOpen: true })
    expect(layoutNow(undefined)).toEqual(DEFAULT_SETTINGS.layout)
  })

  it('keeps the assistant put away where it was put away', () => {
    expect(layoutNow({ chatOpen: false, chatWidth: 420, dockTab: 'paper' })).toMatchObject({ chatOpen: false, chatWidth: 420, dockTab: 'paper' })
  })
})

describe('what every assistant is started with', () => {
  it('gives Claude one way in: the key, or the sign-in Claude Code keeps', () => {
    const mine = { PATH: '/usr/bin', CLAUDE_CODE_OAUTH_TOKEN: 'a plan token', ANTHROPIC_AUTH_TOKEN: 'a bearer', ANTHROPIC_BASE_URL: 'http://elsewhere', ANTHROPIC_API_KEY: 'a stray key', CLAUDE_CODE_USE_VERTEX: '1', CLAUDECODE: '1' }
    const onPlan = claudeEnv(mine, null)
    expect(onPlan.CLAUDE_AGENT_SDK_CLIENT_APP).toBe(`scriptorium/${version}`)
    // no key, gateway or cloud provider is left to speak for the chat; the plan's own token, if the author set one, stays
    expect(Object.keys(onPlan).filter((name) => /API_KEY|^ANTHROPIC_AUTH_TOKEN$|BASE_URL|USE_VERTEX|^CLAUDECODE$/.test(name))).toEqual([])
    expect(onPlan.CLAUDE_CODE_OAUTH_TOKEN).toBe('a plan token')
    const onKey = claudeEnv(mine, 'sk-ant-the-key')
    expect(onKey.ANTHROPIC_API_KEY).toBe('sk-ant-the-key')
    expect(Object.keys(onKey).filter((name) => /OAUTH|AUTH_TOKEN|BASE_URL|USE_VERTEX/.test(name))).toEqual([])
  })

  it('puts what Claude Code is signed in to in the author’s words', () => {
    expect(runsOn({ subscriptionType: 'Claude Max', apiProvider: 'firstParty' })).toBe('your Claude Max plan')
    expect(runsOn({ subscriptionType: 'Pro plan' })).toBe('your Pro plan')
    expect(runsOn({ apiKeySource: '/login managed key' })).toMatch(/Console account, billed/)
    expect(runsOn({ apiKeySource: 'apiKeyHelper' })).toMatch(/API key set up in Claude Code/)
    expect(runsOn({ apiProvider: 'bedrock' })).toMatch(/^bedrock/)
    expect(runsOn({ apiKeySource: 'none' })).toBeNull()
    expect(runsOn(undefined)).toBeNull()
  })

  it('tells an assistant about the app’s tools only when it has them', () => {
    expect(appPrompt(true)).toMatch(/open_location/)
    expect(appPrompt(false)).not.toMatch(/open_location/)
    expect(appPrompt(false)).toMatch(/scriptorium ledger show/)
    // every assistant is told what else the author has in the window, and where each kind of text is changed
    expect(appPrompt(false)).toMatch(/never edit the Google Doc/)
    expect(appPrompt(false)).toMatch(/\{python\} cells/)
    expect(appPrompt(false)).toMatch(/scriptorium fig run FILE LABEL/)
    // every assistant is told how to take changes back, and which git commands never to use for it
    for (const tools of [true, false]) {
      expect(appPrompt(tools)).toMatch(/scriptorium history undo/)
      expect(appPrompt(tools)).toMatch(/Never use git checkout, git restore, git reset, git stash or git clean/)
      expect(appPrompt(tools)).toMatch(/scriptorium history save, name or push only when the author asks you to/)
      expect(appPrompt(tools)).toMatch(/scriptorium history diff REV/)
    }
  })

  it('lets through, unasked, only commands that plainly read', () => {
    for (const ok of ['git status', 'git diff --stat HEAD~1', 'git log -5 --oneline', 'scriptorium ledger show DM2.42', "/bin/zsh -lc 'scriptorium ledger list --round DM2'", 'bash -lc "git status"']) {
      expect(readOnlyCommand(ok), ok).toBe(true)
    }
    for (const no of ['git commit -m x', 'git status; rm -rf .', 'git diff > out.txt', 'git diff --output=out.txt', 'scriptorium ledger set DM2.42 --status applied', 'git log && curl example.com', 'git status $(whoami)', "zsh -lc 'git status | tee x'", 'cat paper.qmd', '']) {
      expect(readOnlyCommand(no), no).toBe(false)
    }
    // looking at the figure cells and at the paper's Python is free; running a cell or choosing a Python is asked about
    for (const ok of ['scriptorium fig list sections/_results.qmd', 'scriptorium env', 'scriptorium env list', 'scriptorium env --json', "zsh -lc 'scriptorium env list --json'"]) {
      expect(readOnlyCommand(ok), ok).toBe(true)
    }
    // looking at the paper's history is free; taking changes back writes files, and is asked about
    for (const ok of ['scriptorium history status', 'scriptorium history turns --json', 'scriptorium history changed HEAD', 'scriptorium history show HEAD sections/_results.qmd', 'scriptorium history versions', 'scriptorium history versions sections/_results.qmd --json', 'scriptorium history diff sent/2026-11-05 -- sections/_results.qmd', 'scriptorium history comment WJ3.08', 'scriptorium history remote', 'scriptorium history remote --json']) {
      expect(readOnlyCommand(ok), ok).toBe(true)
    }
    // versions are the author's: saving, naming, pushing and asking the remote are asked about
    for (const no of ['scriptorium history undo', 'scriptorium history undo --dry-run', 'scriptorium history restore HEAD -- a.qmd', 'scriptorium history checkpoint', 'scriptorium history save -m x', 'scriptorium history name HEAD submitted', 'scriptorium history push', 'scriptorium history remote --fetch']) {
      expect(readOnlyCommand(no), no).toBe(false)
    }
    for (const no of ['scriptorium fig run sections/_results.qmd fig-demo', 'scriptorium env use conda:TACTICS', 'scriptorium env use ""', 'scriptorium env; rm x', 'scriptorium fig']) {
      expect(readOnlyCommand(no), no).toBe(false)
    }
  })

  it('takes the window’s context block off a message', () => {
    expect(withoutContext('Tighten this.\n\n<scriptorium-context>\nfile: a.qmd\nline: 3\n</scriptorium-context>')).toBe('Tighten this.')
    expect(withoutContext('  Just words. ')).toBe('Just words.')
  })
})

describe('assistant setup guides', () => {
  it('uses the official sites and the commands from the install guide', () => {
    expect(setupGuide('claude')).toMatchObject({ url: 'https://claude.com/product/claude-code', siteLabel: 'Claude Code', install: 'curl -fsSL https://claude.ai/install.sh | bash', login: 'claude' })
    expect(setupGuide('chatgpt')).toMatchObject({ url: 'https://developers.openai.com/codex/cli', siteLabel: 'Codex CLI', install: 'brew install --cask codex', login: 'codex login' })
    expect(setupGuide('gemini')).toMatchObject({ url: 'https://antigravity.google/product/antigravity-cli', siteLabel: 'Antigravity CLI', install: 'curl -fsSL https://antigravity.google/cli/install.sh | bash', login: 'agy' })
    expect(setupGuide('gemini').note).toContain('~/.local/bin')
    expect(setupGuide('local')).toMatchObject({ url: 'https://ollama.com/download/mac', siteLabel: 'Ollama for macOS', install: 'brew install ollama' })
    expect(setupGuide('local').login).toBeUndefined()
    expect(setupGuide('local').note).toContain('Codex CLI')
  })

  it('uses the same guides on macOS as when no platform is given', () => {
    for (const id of ['claude', 'chatgpt', 'gemini', 'local'] as const) {
      expect(setupGuide(id, 'darwin')).toEqual(setupGuide(id))
    }
  })

  it('uses Windows installation and sign-in instructions', () => {
    expect(setupGuide('claude', 'win32')).toEqual({
      url: 'https://claude.com/product/claude-code',
      siteLabel: 'Claude Code',
      install: 'irm https://claude.ai/install.ps1 | iex',
      login: 'claude',
      note: 'Requires Git for Windows (Git Bash) from git-scm.com/downloads/win.',
    })
    expect(setupGuide('chatgpt', 'win32')).toEqual({
      url: 'https://developers.openai.com/codex/cli',
      siteLabel: 'Codex CLI',
      install: 'npm install -g @openai/codex',
      login: 'codex login',
    })
    expect(setupGuide('gemini', 'win32')).toEqual({
      url: 'https://antigravity.google/product/antigravity-cli',
      siteLabel: 'Antigravity CLI',
      login: 'agy',
      note: 'Install Antigravity CLI from antigravity.google, make sure agy is on your PATH, and run agy once to sign in.',
    })
    expect(setupGuide('local', 'win32')).toEqual({
      url: 'https://ollama.com/download/windows',
      siteLabel: 'Ollama for Windows',
      install: 'winget install Ollama.Ollama',
      note: 'Local models also need Codex CLI.',
    })
  })

  it('uses Linux installation instructions for Codex and Ollama', () => {
    expect(setupGuide('chatgpt', 'linux').install).toBe('npm install -g @openai/codex')
    expect(setupGuide('local', 'linux')).toMatchObject({ url: 'https://ollama.com/download/linux', install: 'curl -fsSL https://ollama.com/install.sh | sh' })
  })

  it('uses the platform in status messages when the assistant offers no help', () => {
    const missing = info('chatgpt', { state: 'missing' })
    const unknown = info('local', { state: 'unknown' })
    expect(standing(missing)).toBe('Codex is not set up on this Mac.')
    expect(standing(missing, 'win32')).toBe('Codex is not set up on this PC.')
    expect(standing(unknown, 'win32')).toBe('Through Ollama, with the sign-in it has on this PC.')
    expect(standing(status(), missing, true, 'win32')).toBe('Codex is not set up on this PC.')
  })
})

describe('a patch, as the file it would leave', () => {
  const before = 'One.\nTwo.\nThree.\nFour.\nFive.\n'

  it('applies hunks that say where they are', () => {
    expect(applyUnifiedDiff(before, '@@ -2,2 +2,2 @@\n Two.\n-Three.\n+THREE.\n')).toBe('One.\nTwo.\nTHREE.\nFour.\nFive.\n')
    const whole = 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,1 +1,2 @@\n One.\n+One and a half.\n@@ -5,1 +6,1 @@\n-Five.\n+5.\n'
    expect(applyUnifiedDiff(before, whole)).toBe('One.\nOne and a half.\nTwo.\nThree.\nFour.\n5.\n')
  })

  it('finds the place of a hunk that does not say', () => {
    expect(applyUnifiedDiff(before, '@@\n-Four.\n+4.\n')).toBe('One.\nTwo.\nThree.\n4.\nFive.\n')
  })

  it('makes a new file from a diff against nothing, and honours a missing last newline', () => {
    expect(applyUnifiedDiff('', '@@ -0,0 +1,2 @@\n+New.\n+File.\n')).toBe('New.\nFile.\n')
    expect(applyUnifiedDiff('A\nB', '@@ -1,2 +1,2 @@\n A\n-B\n\\ No newline at end of file\n+C\n\\ No newline at end of file\n')).toBe('A\nC')
  })

  it('gives nothing rather than a wrong picture when the patch does not fit the file', () => {
    expect(applyUnifiedDiff(before, '@@ -2,1 +2,1 @@\n-Not there.\n+x\n')).toBeNull()
    expect(applyUnifiedDiff(before, '@@\n-Not there.\n+x\n')).toBeNull()
    expect(applyUnifiedDiff(before, 'no hunks here')).toBeNull()
  })
})

describe('ChatGPT, through Codex', () => {
  it('says what Codex is signed in with', () => {
    expect(codexRunsOn({ account: { type: 'chatgpt', planType: 'plus' }, requiresOpenaiAuth: true })).toBe('your ChatGPT Plus plan')
    expect(codexRunsOn({ account: { type: 'chatgpt', planType: 'sci_plus' }, requiresOpenaiAuth: true })).toBe('your ChatGPT account')
    expect(codexRunsOn({ account: { type: 'apiKey' }, requiresOpenaiAuth: true })).toMatch(/OpenAI API key set up in Codex/)
    expect(codexRunsOn({ account: null, requiresOpenaiAuth: true })).toBeNull()
  })

  it('lists Codex’s models with their own effort levels, the default first and hidden ones left out', () => {
    const efforts = [{ reasoningEffort: 'low', description: 'Fast' }, { reasoningEffort: 'high', description: 'Deep' }]
    const models = codexModels([
      { id: 'b', model: 'gpt-b', displayName: 'B', description: 'Second.', hidden: false, isDefault: false, defaultReasoningEffort: 'high', supportedReasoningEfforts: efforts },
      { id: 'h', model: 'gpt-h', displayName: 'H', description: 'Hidden.', hidden: true, isDefault: false, defaultReasoningEffort: 'low', supportedReasoningEfforts: efforts },
      { id: 'a', model: 'gpt-a', displayName: 'A', description: 'The default.', hidden: false, isDefault: true, defaultReasoningEffort: 'low', supportedReasoningEfforts: efforts },
    ])
    expect(models.map((m) => [m.value, m.name, m.defaultEffort])).toEqual([['gpt-a', 'A', 'low'], ['gpt-b', 'B', 'high']])
    expect(models[0].efforts).toEqual([{ value: 'low', description: 'Fast' }, { value: 'high', description: 'Deep' }])
  })

  it('shows a patch’s files as they are and as they would be', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-patch-'))
    mkdirSync(path.join(dir, 'sections'))
    const file = path.join(dir, 'sections', '_results.qmd')
    writeFileSync(file, 'It recovers most binders.\nIt is fast.\n')
    expect(await changePreview(dir, { path: file, kind: { type: 'update' }, diff: '@@ -1,1 +1,1 @@\n-It recovers most binders.\n+It recovers nearly all binders.\n' })).toEqual({
      path: 'sections/_results.qmd',
      before: 'It recovers most binders.\nIt is fast.\n',
      after: 'It recovers nearly all binders.\nIt is fast.\n',
      created: false,
    })
    expect(await changePreview(dir, { path: 'notes.md', kind: { type: 'add' }, diff: 'A note.\n' })).toEqual({ path: 'notes.md', before: '', after: 'A note.\n', created: true })
    expect((await changePreview(dir, { path: 'notes.md', kind: { type: 'add' }, diff: '@@ -0,0 +1,1 @@\n+A note.\n' }))?.after).toBe('A note.\n')
    expect((await changePreview(dir, { path: file, kind: { type: 'delete' }, diff: '' }))?.after).toBe('')
    // a patch that does not fit what is on disk is not drawn as if it did
    expect(await changePreview(dir, { path: file, kind: { type: 'update' }, diff: '@@ -1,1 +1,1 @@\n-Something else.\n+x\n' })).toBeNull()
    rmSync(dir, { recursive: true, force: true })
  })

  it('reads back what was said in an earlier chat, without tool traffic or the context block', () => {
    expect(
      pastOf([
        { items: [{ type: 'userMessage', id: 'u', content: [{ type: 'text', text: 'Tighten this.\n\n<scriptorium-context>\nfile: a.qmd\n</scriptorium-context>' }] }, { type: 'reasoning', id: 'r' }, { type: 'commandExecution', id: 'c', command: 'ls' }, { type: 'agentMessage', id: 'a', text: 'Done.' }] },
        { items: [{ type: 'agentMessage', id: 'e', text: '  ' }] },
      ]),
    ).toEqual([{ role: 'user', text: 'Tighten this.' }, { role: 'assistant', text: 'Done.' }])
  })
})

describe('an assistant that speaks ACP', () => {
  it('finds the models and thinking levels among a session’s options', () => {
    const { models, model, effort } = acpModels([
      { id: 'mode', category: 'mode', currentValue: 'default', options: [{ value: 'default', name: 'Default' }] },
      { id: 'model', category: 'model', currentValue: 'g-flash', options: [{ value: 'g-flash', name: 'Gemini Flash', description: 'Fast.' }, { group: 'Others', options: [{ value: 'g-pro', name: 'Gemini Pro' }] }] },
      { id: 'think', category: 'thought_level', currentValue: 'medium', options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }] },
    ])
    expect(models.map((m) => [m.value, m.name, m.description, m.defaultEffort])).toEqual([['g-flash', 'Gemini Flash', 'Fast.', 'medium'], ['g-pro', 'Gemini Pro', '', 'medium']])
    expect(models[0].efforts.map((e) => e.value)).toEqual(['low', 'medium'])
    expect([model?.id, effort?.id]).toEqual(['model', 'think'])
    expect(acpModels(undefined).models).toEqual([])
  })

  it('shows its tool calls as the chat’s own kinds of tool', () => {
    expect(acpTool({ toolCallId: '1', kind: 'execute', title: 'Run git status', rawInput: { command: 'git status' } })).toEqual({ name: 'Bash', input: { command: 'git status' } })
    expect(acpTool({ toolCallId: '2', kind: 'edit', title: 'Edit', content: [{ type: 'diff', path: '/p/a.qmd', oldText: 'a', newText: 'b' }] })).toEqual({ name: 'Edit', input: { file_path: '/p/a.qmd' } })
    expect(acpTool({ toolCallId: '3', kind: 'read', locations: [{ path: '/p/a.qmd' }] })).toEqual({ name: 'Read', input: { file_path: '/p/a.qmd' } })
    expect(acpTool({ toolCallId: '4', kind: 'other', title: 'Look something up', rawInput: { q: 'x' } })).toEqual({ name: 'Look something up', input: { q: 'x' } })
  })

  it('writes nothing to a program whose help names no ACP mode', () => {
    expect(helpMentionsAcp('Available subcommands:\n  acp             Run as an ACP server over stdio\n  models          List available models')).toBe(true)
    expect(helpMentionsAcp('Starts the agent in ACP mode\n      --acp   Starts the agent in ACP mode')).toBe(false) // a flag is another program's way: not what is run here
    expect(helpMentionsAcp('Available subcommands:\n  agent    List available agents\n  models   List available models')).toBe(false)
    expect(helpMentionsAcp('')).toBe(false)
  })

  it('reads a list of models printed one to a line', () => {
    expect(parseModelList('Fetching available models...\ngemini-flash-high\tGemini Flash (High)\nclaude-sonnet\tClaude Sonnet (Thinking)\n\n')).toEqual([
      { value: 'gemini-flash-high', name: 'Gemini Flash (High)', description: '', resolved: null, efforts: [], defaultEffort: null },
      { value: 'claude-sonnet', name: 'Claude Sonnet (Thinking)', description: '', resolved: null, efforts: [], defaultEffort: null },
    ])
  })
})

describe('the models on this Mac', () => {
  it('says how big a model is, and when it cannot use tools', () => {
    expect(describeLocal({ name: 'qwen3.5', size: 19_000_000_000, details: { parameter_size: '32B' } }, ['completion', 'tools'])).toBe('32B parameters · 19.0 GB')
    expect(describeLocal({ name: 'tiny', size: 2_000_000_000 }, ['completion'])).toBe('2.0 GB · cannot use tools, so it can only talk')
    expect(describeLocal({ name: 'x' }, null)).toBe('')
    expect(describeLocal({ name: 'llama3.2', size: 2_000_000_000, details: { parameter_size: '3.2B' } }, ['completion', 'tools'])).toBe('3.2B parameters · 2.0 GB · probably too small to work on a paper')
  })
})

describe('being asked, as well as asking, over JSON-RPC', () => {
  it('answers what the other side asks, and refuses what it cannot', async () => {
    const sent: Record<string, unknown>[] = []
    const rpc = new JsonRpcClient(
      (line) => sent.push(JSON.parse(line)),
      () => {},
      async (method, params) => {
        if (method === 'may/run') return { decision: (params as { command: string }).command === 'ls' ? 'accept' : 'decline' }
        throw new Error('That is not something I answer.')
      },
    )
    rpc.feed('{"id":"a1","method":"may/run","params":{"command":"ls"}}\n{"id":7,"method":"other","params":{}}\n')
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(sent).toEqual([
      { jsonrpc: '2.0', id: 'a1', result: { decision: 'accept' } },
      { jsonrpc: '2.0', id: 7, error: { code: -32603, message: 'That is not something I answer.' } },
    ])
    rpc.notify('initialized')
    rpc.notify('session/cancel', { sessionId: 's' })
    expect(sent.slice(2)).toEqual([{ jsonrpc: '2.0', method: 'initialized' }, { jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: 's' } }])
    // with no way to answer, a request is refused rather than left hanging
    const deaf: Record<string, unknown>[] = []
    new JsonRpcClient((line) => deaf.push(JSON.parse(line))).feed('{"id":1,"method":"may/run"}\n')
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(deaf[0]).toMatchObject({ id: 1, error: { code: -32601 } })
  })
})

describe('settings saved before there were several assistants', () => {
  it('are read as Claude, with the chat that was a tab now a pane, open', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-settings-'))
    const file = path.join(dir, 'settings.json')
    writeFileSync(file, JSON.stringify({ layout: { dockTab: 'claude', dockWidth: 600 }, claudeModel: 'claude-opus-5-5', claudeSessions: {}, recent: ['/p'] }))
    const settings = new SettingsStore(file).get()
    expect(settings.layout.dockTab).toBe('paper')
    expect(settings.layout.chatOpen).toBe(true)
    expect(settings.layout.dockWidth).toBe(600)
    expect(settings.assistant).toBe('claude')
    expect(settings.choices.chatgpt).toEqual({ model: null, effort: null, mode: null })
    expect(settings.claudeAuth).toBeNull()
    expect(settings.chats).toEqual({})
    writeFileSync(file, JSON.stringify({ assistant: 'someone-else', choices: { claude: { model: 'fable', effort: 'high' } } }))
    const next = new SettingsStore(file).get()
    expect(next.assistant).toBe('claude')
    expect(next.choices.claude).toEqual({ model: 'fable', effort: 'high' })
    expect(next.choices.local).toEqual({ model: null, effort: null, mode: null })
    rmSync(dir, { recursive: true, force: true })
  })
})

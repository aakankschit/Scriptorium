/** How much an assistant does without asking: what each mode means for each of them,
 * and the checks the app makes itself before it says yes on the author's behalf. */

import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { appPrompt, paperFile } from '../src/main/assistant'
import { callEdit, claudeMode } from '../src/main/claude'
import { codexPolicy, patchEdit } from '../src/main/codex'
import { SettingsStore } from '../src/main/settings'
import { modesOf } from '../src/renderer/src/lib/assistants'
import { appliedEdits, applyEvent, EMPTY_CHAT, type ChatItem, type ChatState } from '../src/renderer/src/lib/transcript'
import { DEFAULT_MODE, modeChoices, modeInForce, modelInForce } from '../src/shared/modes'
import type { AssistantInfo, ChatEvent, ChatModel } from '../src/shared/types'

const model = (value: string, more: Partial<ChatModel> = {}): ChatModel => ({ value, name: value, description: '', resolved: null, efforts: [], defaultEffort: null, ...more })
const opus = model('opus', { resolved: 'claude-opus-5-5', auto: true })
const sonnet = model('sonnet', { resolved: 'claude-sonnet-5-5', auto: false })
const standIn = model('default', { resolved: 'claude-opus-5-5', auto: true })

describe('the mode an assistant is in', () => {
  it('is the author’s choice, and otherwise that assistant’s usual', () => {
    expect(DEFAULT_MODE).toEqual({ claude: 'auto', chatgpt: 'edits', gemini: 'auto', local: 'edits' })
    expect(modeInForce('claude', null, opus)).toBe('auto')
    expect(modeInForce('claude', undefined, null)).toBe('auto') // a settings file from before there were modes
    expect(modeInForce('chatgpt', null, null)).toBe('edits')
    expect(modeInForce('claude', 'ask', opus)).toBe('ask')
    expect(modeInForce('chatgpt', 'auto', null)).toBe('auto')
    // anything else in the file is not a mode
    expect(modeInForce('claude', 'yolo' as never, opus)).toBe('auto')
  })

  it('is never one the assistant cannot do: Auto becomes Accept edits, and says why it is not offered', () => {
    expect(modeInForce('claude', 'auto', sonnet)).toBe('edits')
    expect(modeInForce('claude', null, sonnet)).toBe('edits')
    expect(modeInForce('gemini', 'auto', null)).toBe('auto')
    const claude = modeChoices('claude', sonnet)
    expect(claude.map((c) => [c.value, !!c.off])).toEqual([['ask', false], ['edits', false], ['auto', true]])
    expect(claude[2].note).toMatch(/does not offer its own check with this model/)
    expect(modeChoices('gemini', null)[2].off).toBeNull()
    expect(modeChoices('gemini', null)[2].note).toContain('Edits and other commands still ask.')
    // a model that does not say, or none known yet, is not ruled out: Claude Code is asked, and says if it will not
    expect(modeChoices('claude', model('opus'))[2].off).toBeNull()
    expect(modeChoices('claude', null)[2].off).toBeNull()
    expect(modeChoices('chatgpt', null).every((c) => c.off === null)).toBe(true)
  })

  it('says what Auto means in each program’s own terms', () => {
    expect(modeChoices('claude', opus)[2].note).toMatch(/Claude Code checks each action itself/)
    for (const id of ['chatgpt', 'local'] as const) {
      const note = modeChoices(id, null)[2].note
      expect(note).toMatch(/inside the paper’s folder without asking, deleting files included/)
      expect(note).toMatch(/asks before reaching outside the folder or onto the network/)
    }
  })

  it('goes by the model in force: the one chosen by either of its names, else the assistant’s default', () => {
    const models = [standIn, opus, sonnet]
    expect(modelInForce(models, null)).toBe(standIn)
    expect(modelInForce(models, 'sonnet')).toBe(sonnet)
    expect(modelInForce(models, 'claude-sonnet-5-5')).toBe(sonnet)
    expect(modelInForce(models, 'gone')).toBe(standIn)
    expect(modelInForce([], null)).toBeNull()
    const a = { id: 'claude', models, model: 'sonnet', mode: 'auto' } as AssistantInfo
    expect(modesOf(a)?.mode).toBe('edits')
    expect(modesOf({ ...a, model: null })?.mode).toBe('auto')
    expect(modesOf(null)).toBeNull()
  })

  it('is told to each program in its own words', () => {
    expect([claudeMode('ask'), claudeMode('edits'), claudeMode('auto')]).toEqual(['default', 'acceptEdits', 'auto'])
    expect([codexPolicy('ask'), codexPolicy('edits'), codexPolicy('auto')]).toEqual(['untrusted', 'untrusted', 'on-request'])
  })

  it('is not something an assistant is told is always "ask"', () => {
    expect(appPrompt(true)).toMatch(/The author chooses whether an edit to a file waits for them as a diff to accept or reject, or is made at once/)
    expect(appPrompt(true)).not.toMatch(/Every edit to a file is shown/)
  })

  it('is kept with the model and the effort, and is the usual one in a file saved before there were modes', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-settings-'))
    const file = path.join(dir, 'settings.json')
    writeFileSync(file, JSON.stringify({ choices: { claude: { model: 'opus', effort: 'high' } } }))
    const store = new SettingsStore(file)
    expect(store.get().choices.claude.mode).toBeUndefined()
    expect(modeInForce('claude', store.get().choices.claude.mode, opus)).toBe('auto')
    expect(store.get().choices.gemini).toEqual({ model: null, effort: null, mode: null })
    store.update({ choices: { ...store.get().choices, claude: { ...store.get().choices.claude, mode: 'ask' } } })
    expect(new SettingsStore(file).get().choices.claude).toEqual({ model: 'opus', effort: 'high', mode: 'ask' })
    rmSync(dir, { recursive: true, force: true })
  })
})

describe('the files an edit may be made to without asking', () => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'scriptorium-paper-')))
  const paper = path.join(dir, 'paper')
  mkdirSync(path.join(paper, 'sections'), { recursive: true })
  mkdirSync(path.join(paper, 'reviews', 'JD2'), { recursive: true })
  mkdirSync(path.join(dir, 'elsewhere'))
  writeFileSync(path.join(paper, 'sections', '_results.qmd'), 'A sentence.\n')
  writeFileSync(path.join(dir, 'elsewhere', 'notes.md'), 'x\n')
  symlinkSync(path.join(dir, 'elsewhere'), path.join(paper, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')

  it('are the paper’s own: inside its folder, by a path from it or a whole one', () => {
    for (const ok of ['sections/_results.qmd', path.join(paper, 'sections', '_results.qmd'), 'manuscript.qmd', 'figures/new/fig-x.py', 'reviews/JD2/response.md']) {
      expect(paperFile(paper, ok), ok).toBe(true)
    }
  })

  it('are never outside it, by any spelling, nor through a link that leads out', () => {
    for (const no of ['', '.', '../elsewhere/notes.md', path.join(dir, 'elsewhere', 'notes.md'), 'sections/../../elsewhere/notes.md', '/etc/hosts', 'linked/notes.md', path.join(paper, 'linked', 'new.md')]) {
      expect(paperFile(paper, no), no).toBe(false)
    }
  })

  it('are never git’s, the app’s or an environment’s own files, nor the review ledger', () => {
    for (const no of ['.git/config', '.gitignore', '.scriptorium/preview/fig-x.png', '.venv/bin/python', '.claude/settings.json', 'sections/.hidden.qmd', 'reviews/JD2/comments.json', 'reviews/sends.json']) {
      expect(paperFile(paper, no), no).toBe(false)
    }
  })
})

describe('an edit that was made without asking, as the chat shows it', () => {
  it('is Claude’s Edit call in its own words: the passage as it was and as it is', () => {
    const edit = callEdit('/p', 'Edit', { file_path: '/p/sections/_results.qmd', old_string: 'The gain is small.', new_string: 'The gain is 2.8%.' })
    expect(edit).toEqual({ path: 'sections/_results.qmd', before: 'The gain is small.', after: 'The gain is 2.8%.', created: false })
    // a Write says only what the file becomes; other tools change no file
    expect(callEdit('/p', 'Write', { file_path: '/p/a.md', content: 'x' })).toBeNull()
    expect(callEdit('/p', 'Bash', { command: 'ls' })).toBeNull()
    expect(callEdit('/p', 'Edit', { file_path: '/p/a.md' })).toBeNull()
  })

  it('is a Codex patch as its hunks say it, with a gap marked between them', () => {
    const diff = '--- a/x.qmd\n+++ b/x.qmd\n@@ -3,3 +3,3 @@\n before\n-old line\n+new line\n after\n@@ -20,2 +20,3 @@\n kept\n+added\n\\ No newline at end of file\n'
    expect(patchEdit('/p', { path: '/p/x.qmd', kind: { type: 'update' }, diff })).toEqual({
      path: 'x.qmd',
      before: 'before\nold line\nafter\n⋯\nkept',
      after: 'before\nnew line\nafter\n⋯\nkept\nadded',
      created: false,
    })
    expect(patchEdit('/p', { path: '/p/new.md', kind: { type: 'add' }, diff: 'All of it.\n' })).toEqual({ path: 'new.md', before: '', after: 'All of it.\n', created: true })
    expect(patchEdit('/p', { path: '/p/gone.md', kind: { type: 'delete' }, diff: '' })).toBeNull()
    expect(patchEdit('/p', { path: '/p/x.qmd', kind: { type: 'update' }, diff: 'not a patch' })).toBeNull()
  })

  const run = (events: ChatEvent[], from: ChatState = EMPTY_CHAT): ChatState => events.reduce(applyEvent, from)
  const edits = [{ path: 'sections/_results.qmd', before: 'old', after: 'new', created: false }]
  const call: ChatEvent = { type: 'assistant', id: 'm1', blocks: [{ kind: 'tool', id: 't1', name: 'Edit', input: { file_path: 'sections/_results.qmd' }, edits }] }
  const tool = (state: ChatState): Extract<ChatItem, { kind: 'tool' }> => state.items.find((item) => item.kind === 'tool') as Extract<ChatItem, { kind: 'tool' }>

  it('shows under its line once it is done, when nothing was asked about it', () => {
    const running = run([call])
    expect(appliedEdits(running, tool(running))).toEqual([])
    const done = run([{ type: 'tool-result', toolId: 't1', ok: true, text: 'The file has been updated.' }], running)
    expect(appliedEdits(done, tool(done))).toEqual(edits)
    const failed = run([{ type: 'tool-result', toolId: 't1', ok: false, text: 'No such text.' }], running)
    expect(appliedEdits(failed, tool(failed))).toEqual([])
  })

  it('does not show twice what a card already showed and the author accepted', () => {
    const asked = run([
      call,
      { type: 'ask', id: '1', ask: { kind: 'tool', tool: 'Edit', toolId: 't1', title: null, input: {}, canAlways: false, edits } },
      { type: 'tool-result', toolId: 't1', ok: true, text: 'The file has been updated.' },
    ])
    expect(appliedEdits(asked, tool(asked))).toEqual([])
    // and "none" is the same list each time, so that watching for it causes no redraw
    expect(appliedEdits(asked, tool(asked))).toBe(appliedEdits(asked, tool(asked)))
  })

  it('takes a note from the assistant’s program as a line of the chat', () => {
    const state = run([{ type: 'note', text: 'Claude Code did not take up “Auto” here.' }])
    expect(state.items).toEqual([{ kind: 'note', id: 'i1', tone: 'info', text: 'Claude Code did not take up “Auto” here.' }])
  })
})

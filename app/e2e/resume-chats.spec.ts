import { expect, test } from '@playwright/test'
import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { ChatWorkspace } from '@shared/chatWorkspace'
import { launch, makePaper, quit, shot, type Running } from './helpers'

const options = { claude: { plan: 'Claude Max' }, acp: true, codex: true }
let running: Running
let paper: string
const tile = (n: number) => running.page.getByRole('region', { name: n === 1 ? 'Paper chat' : 'Chat ' + n, exact: true })
const box = (n: number) => tile(n).locator('.chat-box textarea')
const ask = (n: number) => tile(n).locator('.chat-items .ask')
const reply = (n: number) => tile(n).locator('.said.claude').last()
const ready = (n: number) => expect(tile(n).locator('.tile-state')).toHaveText('Ready')
const add = () => running.page.getByRole('button', { name: 'New chat', exact: true }).click()
const send = async (n: number, text: string) => {
  await box(n).fill(text)
  await box(n).press('Enter')
}
const select = (n: number, id: string) => tile(n).getByLabel('Assistant', { exact: true }).selectOption(id)

function saved() {
  const root = path.join(running.userData, 'chat-workspaces')
  const dir = path.join(root, readdirSync(root)[0])
  const data: ChatWorkspace = JSON.parse(readFileSync(path.join(dir, 'conversations.json'), 'utf8'))
  return { dir, data }
}

async function reopen(folder: string | null = null) {
  const data = running.userData
  await quit(running)
  running = await launch(folder, data, options)
  await expect(running.page.locator('.chat-tile').first()).toBeAttached({ timeout: 30_000 })
}

test.beforeEach(async () => {
  paper = makePaper()
  running = await launch(paper, undefined, options)
  await expect(box(1)).toBeVisible({ timeout: 30_000 })
})
test.afterEach(async () => { if (running) await quit(running) })

test('all four conversations return on relaunch and continue in the original provider sessions or with isolated Gemini context', async () => {
  await add()
  await select(2, 'gemini')
  await tile(2).getByLabel('Approval mode').selectOption('auto')
  await tile(2).getByLabel('Include editor context').uncheck()
  await add()
  await select(3, 'chatgpt')
  await add()
  await tile(4).getByLabel('Writing agent').selectOption('critic')
  for (const n of [1, 2, 3, 4]) await send(n, 'Separate subject ' + n)
  for (const n of [1, 2, 3, 4]) {
    await expect(reply(n)).toContainText('Separate subject ' + n)
    await ready(n)
    await box(n).fill('Continue subject ' + n)
  }
  const ids = await running.page.locator('.chat-tile').evaluateAll((els) => els.map((el) => el.getAttribute('data-chat-id')))
  const original = saved().data
  for (const c of [original.chat, ...original.drafts.map((d) => d.chat)]) {
    expect(c.sessionId).toBeTruthy()
    expect(c.items.some((i) => i.kind === 'assistant')).toBe(true)
  }
  expect(new Set([original.chat.sessionId, ...original.drafts.map((r) => r.chat.sessionId)]).size).toBe(4)
  await reopen()
  await expect(running.page.locator('.chat-tile')).toHaveCount(4)
  expect(await running.page.locator('.chat-tile').evaluateAll((els) => els.map((el) => el.getAttribute('data-chat-id')))).toEqual(ids)
  for (const n of [1, 2, 3, 4]) {
    await expect(box(n)).toHaveValue('Continue subject ' + n)
    await expect(reply(n)).toContainText('Separate subject ' + n)
    await expect(tile(n).locator('.said.user')).toHaveCount(1)
    await ready(n)
  }
  await expect(tile(2).getByLabel('Approval mode')).toHaveValue('auto')
  await expect(tile(2).getByLabel('Include editor context')).not.toBeChecked()
  await expect(tile(4).getByLabel('Writing agent')).toHaveValue('critic')
  await shot(running, 'restored-chats')
  for (const n of [1, 2, 3, 4]) await box(n).press('Enter')
  for (const n of [1, 2, 3, 4]) {
    await expect(reply(n)).toContainText('Continue subject ' + n)
    await ready(n)
    await expect(tile(n).locator('.said.user')).toHaveCount(2)
  }
  const resumed = saved().data
  expect(resumed.chat.sessionId).toBe(original.chat.sessionId)
  for (const i of [1, 2]) expect(resumed.drafts[i].chat.sessionId).toBe(original.drafts[i].chat.sessionId)
  const prompt = JSON.parse(readFileSync(path.join(running.agents, 'acp-prompt.json'), 'utf8')).text
  expect(prompt).toContain('Separate subject 2')
  expect(prompt).not.toMatch(/Separate subject [134]/)
  expect(prompt.match(/Continue subject 2/g)).toHaveLength(1)
  await tile(4).getByLabel('Focus Chat 4').click()
  await reopen()
  await expect(tile(4)).toBeVisible()
  await expect(box(1)).toBeHidden()
  await running.page.getByText('All chats (4)').click()
  for (const n of [1, 2, 3, 4]) await expect(tile(n).locator('.said.user')).toHaveCount(2)
})

test('private proposals survive offline edits, an applied change stays resolved, and a deleted chat stays deleted', async () => {
  const file = path.join(paper, 'sections', '_results.qmd')
  const initial = readFileSync(file, 'utf8')
  for (const n of [2, 3, 4]) {
    await add()
    const source = n === 4 ? 'sections/_results.qmd: every library' : 'manuscript.qmd: Adaptive selection'
    await send(n, 'edit ' + source + ' => proposal number ' + n)
    await ask(n).getByRole('button', { name: 'Accept', exact: true }).click()
    await expect(tile(n)).toContainText('Review 1 draft change')
  }
  const { dir, data } = saved()
  const deleted = path.join(dir, data.drafts[1].config.id)
  expect(existsSync(deleted)).toBe(true)
  await quit(running)
  writeFileSync(file, initial + '\nOutside change while closed.\n')
  running = await launch(null, running.userData, options)
  const review = (n: number) => tile(n).getByText('Review 1 draft change', { exact: true })
  const apply = (n: number) => tile(n).getByRole('button', { name: 'Apply to paper' })
  for (const n of [2, 3, 4]) {
    await review(n).click()
    await expect(tile(n).locator('.draft-file')).toContainText('proposal number ' + n)
  }
  await expect(apply(4)).toBeDisabled()
  await expect(tile(4)).toContainText('merge manually')
  await apply(2).click()
  await expect(tile(2).locator('.turn-card')).toContainText('Changed 1 file')
  await expect(apply(3)).toBeDisabled()
  await tile(3).getByLabel('Close Chat 3').click()
  await tile(3).getByRole('button', { name: 'Close chat', exact: true }).click()
  await expect.poll(() => existsSync(deleted)).toBe(false)
  await reopen()
  await expect(running.page.locator('.chat-tile')).toHaveCount(3)
  await expect(tile(3)).toHaveCount(0)
  await expect(tile(2).locator('.turn-card')).toContainText('Changed 1 file')
  await expect(review(2)).toHaveCount(0)
  await review(4).click()
  await expect(apply(4)).toBeDisabled()
  expect(readFileSync(file, 'utf8')).toBe(initial + '\nOutside change while closed.\n')
  expect(readFileSync(path.join(paper, 'manuscript.qmd'), 'utf8')).toContain('proposal number 2')
  await add()
  await expect(tile(3).locator('.said')).toHaveCount(0)
  expect(await tile(3).getAttribute('data-chat-id')).not.toBe(data.drafts[1].config.id)
})

test('interrupted approvals expire, queued messages become drafts, and the next tool request gets a fresh decision', async () => {
  await add()
  for (const n of [1, 2]) {
    await send(n, 'edit sections/_results.qmd: every library => expired request ' + n)
    await expect(ask(n)).toContainText('expired request ' + n)
  }
  await send(1, 'Queued but never sent')
  await box(2).fill('Unsent private note')
  await reopen()
  await expect(box(1)).toHaveValue('Queued but never sent')
  await expect(box(2)).toHaveValue('Unsent private note')
  for (const n of [1, 2]) {
    await expect(tile(n)).toContainText('interrupted')
    await expect(ask(n)).toHaveCount(0)
    await expect(tile(n).locator('.asked.withdrawn')).toHaveCount(1)
    await expect(tile(n).locator('.said.user')).toHaveCount(1)
  }
  await send(2, 'edit sections/_results.qmd: every library => new private request')
  await expect(ask(2)).toContainText('new private request')
  await ask(2).getByRole('button', { name: 'Accept', exact: true }).click()
  await expect(tile(2)).toContainText('Review 1 draft change')
  await expect(tile(2).locator('.asked.withdrawn')).toHaveCount(1)
  expect(readFileSync(path.join(paper, 'sections/_results.qmd'), 'utf8')).toContain('every library')
})

test('an unsent chat never borrows a different paper’s history, including when returning after a provider switch', async () => {
  await add()
  await box(2).fill('Only in paper A')
  await send(1, 'Memory of paper A')
  await ready(1)
  const other = makePaper()
  await reopen(other)
  await expect(running.page.locator('.chat-tile')).toHaveCount(1)
  await expect(tile(1).locator('.said')).toHaveCount(0)
  await running.page.evaluate(() => window.api.chatChoose('gemini'))
  await expect(running.page.locator('.assistant-name')).toHaveText('Gemini')
  await send(1, 'Memory of paper B')
  await expect(reply(1)).toContainText('Memory of paper B')
  await reopen(paper)
  await expect(box(2)).toHaveValue('Only in paper A')
  await expect(tile(1)).toContainText('Memory of paper A')
  await expect(running.page.locator('.picker-who').first()).toHaveText('Claude')
  await expect(running.page.locator('.assistant')).not.toContainText('Memory of paper B')
  await send(2, 'First actual message')
  await expect(reply(2)).toContainText('First actual message')
  await reopen(other)
  await expect(running.page.locator('.assistant-name')).toHaveText('Gemini')
  await expect(tile(1)).toContainText('Memory of paper B')
})

test('a normal quit keeps all four slots and native Gemini resume does not repeat the conversation', async () => {
  await add()
  await select(2, 'gemini')
  await send(2, 'Remember the negative control')
  await expect(reply(2)).toContainText('negative control')
  await ready(2)
  await add()
  await add()
  await box(1).fill('Resume without sharing the editor')
  await tile(1).getByLabel('Send without this context').click()
  await box(4).fill('Last keystroke before closing')
  const { userData, agents } = running
  const { data, dir } = saved()
  const gemini = data.drafts[0]
  await expect(box(1)).toHaveValue('Resume without sharing the editor')
  await expect.poll(() => saved().data.input).toBe('Resume without sharing the editor')
  await running.app.close()
  writeFileSync(path.join(agents, 'acp-load'), 'enabled')
  running = await launch(null, userData, options)
  await expect(running.page.locator('.chat-tile')).toHaveCount(4, { timeout: 30_000 })
  await expect(box(4)).toHaveValue('Last keystroke before closing')
  await expect(box(1)).toHaveValue('Resume without sharing the editor')
  await expect(tile(1).getByLabel('Send without this context')).toHaveCount(0)
  expect(saved().data.context).toBe(false)
  await expect(tile(3).locator('.said')).toHaveCount(0)
  const log = path.join(agents, 'acp-loaded.json')
  expect(existsSync(log)).toBe(false)
  await send(2, 'What was it?')
  await expect(reply(2)).toContainText('What was it?')
  await ready(2)
  expect(JSON.parse(readFileSync(log, 'utf8'))).toEqual({
    cwd: realpathSync(path.join(dir, gemini.config.id, 'work')), sessionId: gemini.chat.sessionId,
  })
  expect(JSON.parse(readFileSync(path.join(agents, 'acp-prompt.json'), 'utf8')).text).not.toContain('negative control')
  await expect(tile(2)).not.toContainText('Replayed message')
  await expect(tile(2).locator('.said.claude')).toHaveCount(2)
  expect(saved().data.drafts[0].chat.sessionId).toBe(gemini.chat.sessionId)
})

test('an unreadable archive is reported and is never overwritten with a blank workspace', async () => {
  await add()
  await box(2).fill('Original')
  const { dir } = saved()
  const file = path.join(dir, 'conversations.json')
  await quit(running)
  writeFileSync(file, '{"version": 1, "broken"')
  running = await launch(null, running.userData, options)
  await expect(running.page.getByText(/Could not restore chats/)).toBeVisible({ timeout: 30_000 })
  await box(1).fill('New text')
  await running.app.close()
  expect(readFileSync(file, 'utf8')).toBe('{"version": 1, "broken"')
})

test('reconnecting after a missing sign-in preserves both Claude sessions and unsent messages', async () => {
  await add()
  for (const n of [1, 2]) {
    await send(n, 'Original ' + n)
    await expect(reply(n)).toContainText('Original ' + n)
    await ready(n)
    await box(n).fill('After sign-in ' + n)
  }
  const first = saved().data
  await running.page.getByLabel('Sign-in and keys', { exact: true }).click()
  await running.page.getByRole('radio', { name: /An Anthropic API key/ }).click()
  await running.page.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(tile(1).getByText('Claude needs your Anthropic API key.')).toBeVisible()
  await reopen()
  await expect(reply(1)).toContainText('Original 1')
  await expect(reply(2)).toContainText('Original 2')
  await tile(1).getByRole('button', { name: 'Use my Claude plan instead' }).click()
  for (const n of [1, 2]) {
    await expect(box(n)).toHaveValue('After sign-in ' + n)
    await box(n).press('Enter')
    await expect(reply(n)).toContainText('After sign-in ' + n)
    await ready(n)
    await expect(tile(n).locator('.said.user')).toHaveCount(2)
  }
  const latest = saved().data
  expect(latest.chat.sessionId).toBe(first.chat.sessionId)
  expect(latest.drafts[0].chat.sessionId).toBe(first.drafts[0].chat.sessionId)
})

test('quitting while all four chats stream keeps partial answers and reconnects each session only on its own follow-up', async () => {
  for (let i = 0; i < 3; i++) await add()
  const chats = [1, 2, 3, 4]
  for (const n of chats) await send(n, 'slow')
  for (const n of chats) await expect(reply(n)).toContainText('word3')
  const sessions = () => {
    const { data } = saved()
    return [data.chat.sessionId, ...data.drafts.map((r) => r.chat.sessionId)]
  }
  const ids = sessions()
  expect(new Set(ids).size).toBe(4)
  const profile = running.userData
  await running.app.close()
  running = await launch(null, profile, options)
  await expect(running.page.locator('.chat-tile')).toHaveCount(4, { timeout: 30_000 })
  for (const n of chats) {
    await expect(reply(n)).toContainText('word3')
    await expect(tile(n)).toContainText('interrupted')
    await expect(tile(n).getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0)
    await ready(n)
  }
  for (const n of [4, 2, 1, 3]) await send(n, 'Independent restart ' + n)
  for (const n of chats) {
    await expect(reply(n)).toContainText('Independent restart ' + n)
    await expect(tile(n).locator('.said.claude')).toHaveCount(2)
    await ready(n)
  }
  expect(sessions()).toEqual(ids)
})

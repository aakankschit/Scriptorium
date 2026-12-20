import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test, type Locator } from '@playwright/test'
import { launch, makePaper, menu, quit, shot, type Running } from './helpers'

test.describe('Parallel conversations', () => {
  let running: Running
  let paper: string
  const file = () => path.join(paper, 'sections/_results.qmd')
  const read = () => readFileSync(file(), 'utf8')
  const tile = (n: number) => running.page.getByRole('region', { name: n === 1 ? 'Paper chat' : 'Chat ' + n, exact: true })
  const composer = (n: number) => tile(n).locator('.chat-box textarea')
  const send = async (n: number, message: string) => {
    await composer(n).fill(message)
    await composer(n).press('Enter')
  }
  const add = () => running.page.getByRole('button', { name: 'New chat', exact: true }).click()
  const response = (n: number) => tile(n).locator('.said.claude').last()
  const approval = (n: number) => tile(n).locator('.chat-items .ask')
  const accept = (n: number) => approval(n).getByRole('button', { name: 'Accept', exact: true }).click()
  const changes = async (n: number): Promise<Locator> => {
    const review = tile(n).getByText('Review 1 draft change', { exact: true })
    await expect(review).toBeVisible()
    await review.click()
    return tile(n).getByRole('button', { name: 'Apply to paper' })
  }

  test.beforeEach(async () => {
    paper = makePaper()
    running = await launch(paper, undefined, { claude: { plan: 'Claude Max' }, acp: true, codex: true })
    await expect(composer(1)).toBeVisible({ timeout: 30_000 })
  })
  test.afterEach(async () => { if (running) await quit(running) })

  test('New Chat opens four visible conversations and preserves drafts, agents and follow-ups across focus changes', async () => {
    await send(1, 'Check the evidence behind the abstract')
    await expect(response(1)).toContainText('You said:')
    await composer(1).fill('Unsent notes for the abstract')
    await add()
    await tile(2).getByLabel('Assistant', { exact: true }).selectOption('gemini')
    await tile(2).getByLabel('Approval mode').selectOption('auto')
    await tile(2).getByLabel('Writing agent').selectOption('critic')
    await send(2, 'Review the statistical language')
    await expect(response(2)).toContainText('statistical language')
    await composer(2).fill('Check confidence intervals next')
    await menu(running.app, 'new-chat')
    await tile(3).getByLabel('Assistant', { exact: true }).selectOption('chatgpt')
    await send(3, 'Check the figure captions')
    await expect(response(3)).toContainText('figure captions')
    await add()
    await send(4, 'Suggest a shorter title')
    await expect(response(4)).toContainText('shorter title')
    await expect(running.page.getByRole('button', { name: 'New chat', exact: true })).toBeDisabled()
    await menu(running.app, 'new-chat')
    await expect(running.page.locator('.chat-tile')).toHaveCount(4)
    await expect(running.page.locator('.feedback')).toContainText('All four')
    await running.page.getByLabel('Dismiss notification').click()
    for (let n = 1; n <= 4; n++) {
      await expect(composer(n)).toBeInViewport()
      await expect(tile(n).locator('.said.user')).toHaveCount(1)
    }
    await expect(tile(2)).not.toContainText('shorter title')
    await expect(composer(1)).toHaveValue('Unsent notes for the abstract')
    await expect(composer(2)).toHaveValue('Check confidence intervals next')
    await shot(running, 'four-chats')
    await tile(2).getByLabel('Focus Chat 2').click()
    await expect(composer(1)).toBeHidden()
    await composer(2).press('Enter')
    await expect(response(2)).toContainText('confidence intervals')
    await expect(tile(2).locator('.said.user')).toHaveCount(2)
    await running.page.getByText('All chats (4)').click()
    await expect(composer(1)).toHaveValue('Unsent notes for the abstract')
    await expect(tile(1).locator('.said.user')).toHaveCount(1)
    await expect(tile(2).getByLabel('Writing agent')).toHaveValue('critic')
    await expect(tile(4).getByLabel('Assistant', { exact: true })).toHaveValue('claude')
    await tile(3).getByLabel('Close Chat 3').click()
    await tile(3).getByRole('button', { name: 'Close chat', exact: true }).click()
    await add()
    await expect(tile(3).locator('.said')).toHaveCount(0)
    await expect(response(4)).toContainText('shorter title')
    await expect(response(1)).toContainText('abstract')
  })

  test('four simultaneous pending approvals cannot cross and stale private changes cannot overwrite the winner', async () => {
    const before = read()
    await send(1, 'edit sections/_results.qmd: every library => the original paper')
    await expect(approval(1)).toContainText('original paper')
    for (const n of [2, 3, 4]) {
      await add()
      await send(n, 'edit sections/_results.qmd: every library => draft number ' + n)
      await expect(approval(n)).toContainText('draft number ' + n)
    }
    for (const n of [1, 2, 3, 4]) {
      await expect(approval(n).getByRole('button', { name: 'Accept', exact: true })).toBeInViewport()
    }
    await shot(running, 'four-approvals')
    await accept(3)
    const third = await changes(3)
    await expect(third).toBeDisabled()
    await accept(2)
    const second = await changes(2)
    await expect(approval(1)).toBeVisible()
    await expect(approval(4)).toBeVisible()
    expect(read()).toBe(before)
    await tile(4).getByRole('button', { name: 'Stop', exact: true }).click()
    await expect(tile(4)).toContainText('Stopped.')
    await expect(approval(1)).toBeVisible()
    await approval(1).getByText('Reject…').click()
    await approval(1).getByText('Reject', { exact: true }).click()
    await expect(third).toBeEnabled()
    await third.click()
    await expect.poll(read).toBe(before.replace('every library', 'draft number 3'))
    await expect(second).toBeDisabled()
    await expect(tile(2)).toContainText('merge manually')
    await expect(tile(3).getByText('Review 1 draft change')).toHaveCount(0)
    await expect(tile(2)).toContainText('draft number 2')
    expect(read()).not.toContain('draft number 2')
    const applied = tile(3).locator('.turn-card')
    await applied.getByRole('button', { name: 'Undo' }).click()
    await running.page.getByRole('dialog', { name: 'Undo this turn' }).getByRole('button', { name: 'Put Back 1 File' }).click()
    await expect.poll(read).toBe(before)
    await expect(applied.locator('.turn-undone')).toContainText('sections/_results.qmd')
    await expect(tile(2)).toContainText('draft number 2')
  })

  test('Gemini Auto is per chat and pending requests stay reachable from the paper', async () => {
    for (const n of [2, 3]) {
      await add()
      await tile(n).getByLabel('Assistant', { exact: true }).selectOption('gemini')
      await tile(n).getByLabel('Approval mode').selectOption(n === 2 ? 'auto' : 'ask')
      await send(n, 'run cat manuscript.qmd')
    }
    await expect(response(2)).toContainText('It ran.')
    await expect(approval(2)).toHaveCount(0)
    await expect(approval(3)).toContainText('Allow once')
    await running.page.getByRole('button', { name: 'Back to paper' }).click()
    await running.page.getByRole('button', { name: '1 chat needs input' }).click()
    await approval(3).getByRole('button', { name: 'Allow once' }).click()
    await expect(response(3)).toContainText('It ran.')
    await send(2, 'edit sections/_results.qmd: every library => proposed in Auto')
    await expect(approval(2)).toContainText('proposed in Auto')
    await expect(approval(3)).toHaveCount(0)
    expect(read()).toContain('every library')
  })

  test('an intervening disk edit is caught at Apply and the private proposal is kept', async () => {
    await add()
    await send(2, 'edit sections/_results.qmd: every library => draft words')
    await accept(2)
    const apply = await changes(2)
    const external = read() + '\nNew text written outside Scriptorium.\n'
    writeFileSync(file(), external)
    await apply.click()
    await expect(tile(2)).toContainText('merge manually')
    await expect(apply).toBeDisabled()
    await expect(tile(2).getByTitle('Copy the proposed file')).toBeVisible()
    expect(read()).toBe(external)
  })

  test('stopping a streaming chat leaves its neighbours running and keeps the selected chat usable', async () => {
    await send(1, 'slow')
    await expect(response(1)).toContainText('word3')
    for (const n of [2, 3, 4]) {
      await add()
      await send(n, 'slow')
      await expect(response(n)).toContainText('word3')
    }
    await tile(3).getByText('Stop', { exact: true }).click()
    await expect(tile(3)).toContainText('Stopped.')
    for (const n of [1, 2, 4]) {
      await expect(tile(n).getByText('Stop', { exact: true })).toBeVisible()
      await expect(tile(n)).not.toContainText('Stopped.')
    }
    await send(3, 'Follow up on the methods')
    await expect(response(3)).toContainText('Follow up on the methods')
    await expect(tile(4)).not.toContainText('Follow up')
  })
})

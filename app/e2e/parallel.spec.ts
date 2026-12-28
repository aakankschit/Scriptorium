import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test, type Locator } from '@playwright/test'
import { inPreview, launch, makePaper, menu, quit, shot, type Running } from './helpers'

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

test('two chats leave the rendered manuscript and a proposed section edit visible together', async () => {
  const paper = makePaper({ reviews: true })
  const running = await launch(paper, undefined, { claude: { plan: 'Claude Max' }, mode: 'ask' })
  try {
    const { page, app } = running
    const file = path.join(paper, 'sections/_results.qmd')
    const before = readFileSync(file, 'utf8')
    const main = page.locator('[data-chat-id="paper"]')
    const draft = page.locator('.private-chat .chat-box textarea')
    const preview = page.locator('.preview-slot webview').first()
    const previewToggle = page.locator('[title^="Show or hide the preview"]')
    await expect(page.locator('.status-render')).toContainText('Preview rendered', { timeout: 60_000 })
    const visiblePaper = async () => {
      // An element can still be in the viewport underneath a full-window overlay.
      await expect(previewToggle).toHaveAttribute('aria-pressed', 'true')
      for (const selector of ['.preview-slot', '.editor-pane']) {
        const area = page.locator(selector)
        await expect(area).toBeInViewport()
        expect(await area.evaluate((el) => {
          const rect = el.getBoundingClientRect()
          return el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
        }), selector + ' should be reachable').toBe(true)
      }
      await expect(preview).toBeInViewport()
    }
    await visiblePaper()
    await page.getByRole('button', { name: 'New chat', exact: true }).click()
    await expect(draft).toBeFocused()
    await visiblePaper()
    await draft.fill('Check the discussion next')
    await page.getByRole('button', { name: 'Expand both chats' }).click()
    await expect(previewToggle).toHaveAttribute('aria-pressed', 'false')
    await previewToggle.click()
    await visiblePaper()
    await page.getByRole('button', { name: 'Focus Chat 2' }).click()
    await expect(main).toBeHidden()
    await page.getByText('All chats (2)').click()
    await expect(draft).toHaveValue('Check the discussion next')
    await visiblePaper()
    await page.locator('.file-row', { hasText: '_results.qmd' }).click()
    await main.locator('.chat-box textarea').fill('edit sections/_results.qmd: every library => all six libraries')
    await main.locator('.chat-box textarea').press('Enter')
    await expect(page.locator('.banner.proposal')).toContainText('_results.qmd')
    await expect(page.locator('.cm-deletedChunk')).toContainText('every library')
    await expect(main.locator('.diff-line.add mark')).toHaveText(['all', 'six', 'libraries'])
    if (process.env.SCRIPTORIUM_SHOTS) {
      await inPreview(page, `document.querySelector('#sec-results')?.scrollIntoView()`)
      await page.waitForTimeout(250)
      await shot(running, 'two-chats-prose')
    }
    await visiblePaper()
    expect(readFileSync(file, 'utf8')).toBe(before)
    await page.locator('.banner.proposal').getByText('Back to the file').click()
    await main.locator('.diff-head .link').click()
    await expect(draft).toBeVisible()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(880, 560))
    await visiblePaper()
    await expect(page.locator('.banner.proposal').getByText('Reject')).toBeInViewport({ ratio: 1 })
    await shot(running, 'two-chats-small')
    await page.locator('.banner.proposal').getByText('Reject').click()
    await expect(page.locator('.banner.proposal')).toHaveCount(0)
    expect(readFileSync(file, 'utf8')).toBe(before)
    await page.getByRole('button', { name: 'Expand both chats' }).click()
    await page.getByRole('button', { name: 'Dock both chats' }).click()
    await visiblePaper()
    await expect(draft).toHaveValue('Check the discussion next')
    for (const box of await page.locator('.chat-box textarea').all()) {
      await expect(box).toBeInViewport({ ratio: 1 })
    }
    await menu(app, 'toggle-dock')
    await expect(preview).toHaveCount(0)
    await menu(app, 'toggle-dock')
    await visiblePaper()
  } finally {
    await quit(running)
  }
})

test('three and four chats use the preview space and keep the editor reachable', async () => {
  const running = await launch(makePaper(), undefined, { claude: { plan: 'Claude Max' } })
  try {
    const { page, app } = running
    const preview = page.locator('.preview-slot')
    const toggle = page.locator('[title^="Show or hide the preview"]')
    const boxes = page.locator('.chat-tile .chat-box textarea')
    const add = () => page.getByRole('button', { name: 'New chat', exact: true }).click()
    const visibleEditor = async () => {
      await page.locator('.cm-content').click({ position: { x: 5, y: 5 } })
      await expect(page.locator('.cm-content')).toBeFocused()
    }
    await expect(preview).toBeVisible()
    await add()
    await expect(preview).toBeVisible()
    await boxes.nth(1).fill('Keep the second draft')
    await add()
    await expect(preview).toBeHidden()
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await expect(page.locator('.chat-tile:visible')).toHaveCount(3)
    await visibleEditor()
    await boxes.nth(2).fill('Keep the third draft')
    await add()
    await expect(preview).toBeHidden()
    await expect(page.locator('.chat-tile:visible')).toHaveCount(4)
    await visibleEditor()
    await boxes.nth(3).fill('Keep the fourth draft')
    await page.getByRole('button', { name: 'Show preview', exact: true }).click()
    await expect(preview).toBeVisible()
    await expect(page.locator('.chat-tile:visible')).toHaveCount(1)
    await page.getByText('All chats (4)').click()
    await expect(preview).toBeHidden()
    for (const [n, word] of ['second', 'third', 'fourth'].entries()) {
      await expect(boxes.nth(n + 1)).toHaveValue('Keep the ' + word + ' draft')
    }
    await menu(app, 'toggle-dock')
    await expect(preview).toBeVisible()
    await page.getByText('All chats (4)').click()
    for (const n of [4, 3]) {
      await page.getByLabel('Close Chat ' + n).click()
      await page.getByRole('button', { name: 'Close chat', exact: true }).click()
      await expect(boxes).toHaveCount(n - 1)
    }
    await expect(preview).toBeVisible()
    await expect(boxes.nth(1)).toHaveValue('Keep the second draft')
    await toggle.click()
    await add()
    await page.getByLabel('Focus Chat 3').click()
    await expect(preview).toBeHidden()
    await toggle.click()
    await expect(preview).toBeVisible()
  } finally {
    await quit(running)
  }
})

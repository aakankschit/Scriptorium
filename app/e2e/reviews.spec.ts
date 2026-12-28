import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { gitStatus, launch, ledgerEntry, makePaper, menu, quit, shot, type Running } from './helpers'

test.describe('review comments beside the text', () => {
  let paper: string
  let running: Running
  let page: Page
  const card = (id: string): Locator => page.locator(`.margin .card[data-comment="${id}"]`)
  const bubble = (id: string) => page.getByRole('button', { name: 'Open comment ' + id, exact: true })
  const row = (id: string): Locator => page.locator('.comment-row', { hasText: id })
  const top = async (locator: Locator): Promise<number> => (await locator.boundingBox())!.y
  /** How far a card is from being level with the line the editor marks as selected. */
  const offLine = async (locator: Locator): Promise<number> => Math.abs((await top(locator)) - (await top(page.locator('.cm-comment-selected'))))

  test.beforeEach(async () => {
    paper = makePaper({ reviews: true })
    running = await launch(paper)
    page = running.page
    await expect(page.locator('.round-row')).toContainText('3 open', { timeout: 60_000 })
  })

  test.afterEach(async () => {
    await quit(running)
  })

  test('lists the round and its open comments, and counts them on each file', async () => {
    await expect(page.locator('.round-row')).toHaveText('JS1John Smith3 open')
    await expect(page.locator('.comment-row .comment-row-id')).toHaveText(['JS1.01', 'JS1.02', 'JS1.03'])
    await expect(page.locator('.file-row', { hasText: '_introduction.qmd' }).locator('.badge')).toHaveText('2')
    await expect(page.locator('.file-row', { hasText: '_results.qmd' }).locator('.badge')).toHaveText('1')
    // The manuscript itself has no comments.
    await expect(page.locator('.margin')).toHaveCount(0)
    await expect(page.locator('.comment-rail')).toBeVisible()
    await expect(page.locator('.comment-bubble')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Expand comments' })).toHaveCount(0)
    expect(gitStatus(paper)).toBe('')
  })

  test('a comment opens beside its sentence, with the reviewer’s mark and what links to it', async () => {
    await row('JS1.01').click()
    await expect(page.locator('.tab.active')).toContainText('_introduction.qmd')
    await expect(page.locator('.statusbar')).toContainText('Ln 4,')
    const first = card('JS1.01')
    await expect(first).toHaveClass(/selected/)
    await expect(first.locator('.card-text')).toHaveText('Comment number 1 from the reviewer.')
    await expect(first.locator('.card-quote')).toHaveText('Thompson sampling search')
    await expect(first.locator('.card-crop img')).toBeVisible()
    await expect(first.locator('.card-foot')).toHaveText('John Smith · p. 1 · line 4')
    // level with the line it is about, which the editor marks
    const line = page.locator('.cm-comment-selected')
    await expect(line).toContainText('Thompson sampling searches over reagents')
    await expect.poll(() => offLine(first)).toBeLessThan(6)
    // the second comment is far down the file: its card is not in view until the text is
    await expect(card('JS1.02')).not.toBeInViewport()
    await shot(running, '10-comment')

    // the crop enlarges, and a linked comment is one click away
    await first.locator('.card-crop').click()
    await expect(page.locator('.lightbox img')).toBeVisible()
    await page.locator('.lightbox').click()
    await first.locator('.card-links .link', { hasText: 'JS1.03' }).click()
    await expect(page.locator('.tab.active')).toContainText('_results.qmd')
    await expect(card('JS1.03')).toHaveClass(/selected/)
  })

  test('moving the cursor highlights a marker, and only activating it opens the thread', async () => {
    await page.locator('.file-row', { hasText: '_results.qmd' }).click()
    const marker = bubble('JS1.03')
    await expect(marker).toBeInViewport()
    await expect(page.locator('.margin')).toHaveCount(0)
    await page.locator('.cm-comment-line').click()
    await expect(marker).toHaveAttribute('aria-current', 'true')
    await expect(page.locator('.margin')).toHaveCount(0)
    await marker.click()
    await expect(card('JS1.03')).toHaveClass(/selected/)
    await card('JS1.03').getByRole('button', { name: 'Close comment' }).click()
    await expect(marker).toBeInViewport()
    await expect(marker).not.toHaveAttribute('aria-current', 'true')
    await expect(page.locator('.margin')).toHaveCount(0)
  })

  test('cards follow their sentences while the text is edited, before it is saved', async () => {
    await row('JS1.01').click()
    const first = card('JS1.01')
    await expect(first.locator('.card-foot')).toContainText('line 4')
    await expect.poll(() => offLine(first)).toBeLessThan(6)
    const before = await top(first)
    // three new lines above the sentence
    await page.locator('.cm-content').click()
    await page.keyboard.press('Meta+ArrowUp')
    await page.keyboard.type('A new first line.\n\nAnd a second.\n')
    await expect(first.locator('.card-foot')).toContainText('line 7', { timeout: 10_000 })
    await expect.poll(() => top(first)).toBeGreaterThan(before + 40)
    await expect.poll(() => offLine(first)).toBeLessThan(6)
    // nothing was saved, and the ledger was not touched
    expect(gitStatus(paper)).toBe('')

    // rewrite the sentence itself: the card stays; cut it: the comment moves to Removed text
    await page.locator('.cm-comment-selected').click()
    await page.keyboard.press('Meta+ArrowRight')
    await page.keyboard.type(' It learns each reagent’s value.')
    await expect(first.locator('.card-foot')).toContainText('line 7')
    await page.keyboard.press('Meta+Shift+K') // delete the line
    await expect(page.locator('.margin-removed')).toContainText('Removed text (1)', { timeout: 10_000 })
    await expect(page.locator('.margin-removed .card[data-comment="JS1.01"]')).toBeVisible()
    await expect(page.locator('.margin-inner .card[data-comment="JS1.01"]')).toHaveCount(0)
    expect(gitStatus(paper)).toBe('')
  })

  test('a status and a response are recorded in the ledger', async () => {
    await row('JS1.03').click()
    const third = card('JS1.03')
    await third.locator('.card-response').fill('Reworded, and the figure now shows it.')
    await third.locator('.card-text').click() // leaving the box saves it
    await expect.poll(() => ledgerEntry(paper, 'JS1.03').response).toBe('Reworded, and the figure now shows it.')
    expect(ledgerEntry(paper, 'JS1.03').status).toBe('open')

    await third.locator('.chip-button', { hasText: 'Applied' }).click()
    await expect.poll(() => ledgerEntry(paper, 'JS1.03').status).toBe('applied')
    await expect(page.locator('.round-row')).toContainText('2 open')
    // closed, so the Open list no longer has it
    await expect(card('JS1.03')).toHaveCount(0)
    await expect(row('JS1.03')).toHaveCount(0)
    const view = readFileSync(path.join(paper, 'reviews/2026-10-02_smith/comments.md'), 'utf8')
    expect(view).toContain('| JS1.03 |')
    expect(view).toContain('Reworded, and the figure now shows it.')

    // All shows it again, and it can be reopened
    await page.getByRole('button', { name: 'Show all comments', exact: true }).click()
    await expect(bubble('JS1.03')).toBeInViewport()
    await expect(page.locator('.margin')).toHaveCount(0)
    await bubble('JS1.03').click()
    await expect(card('JS1.03').locator('.card-status')).toHaveText('applied')
    await card('JS1.03').locator('.chip-button', { hasText: 'Reopen' }).click()
    await expect.poll(() => ledgerEntry(paper, 'JS1.03').status).toBe('open')
    await expect(page.locator('.round-row')).toContainText('3 open')
    await card('JS1.03').locator('select').selectOption('deferred')
    await expect.poll(() => ledgerEntry(paper, 'JS1.03').status).toBe('deferred')
    await shot(running, '11-status')
  })

  test('comments on text that is gone are listed apart, not beside the wrong line', async () => {
    await page.locator('.file-row', { hasText: '_introduction.qmd' }).click()
    await bubble('JS1.01').click()
    await expect(page.locator('.margin-removed')).toHaveCount(0)
    await page.locator('.margin-bar .segmented button', { hasText: 'All' }).click()
    await expect(page.locator('.margin-removed')).toContainText('Removed text (1)')
    await expect(page.locator('.margin-inner .card')).toHaveCount(2)
    await expect(row('JS1.04').locator('.badge')).toHaveText('removed')
    await row('JS1.04').click()
    const gone = page.locator('.margin-removed .card[data-comment="JS1.04"]')
    await expect(gone).toHaveClass(/selected/)
    await expect(gone.locator('.card-response')).toHaveValue('Cut, as suggested.')
    await shot(running, '12-removed')
  })

  test('a change to the ledger made outside the app shows up', async () => {
    await page.locator('.file-row', { hasText: '_results.qmd' }).click()
    await bubble('JS1.03').click()
    await expect(card('JS1.03')).toBeVisible()
    execFileSync('scriptorium', ['ledger', 'set', 'JS1.03', '--status', 'declined', '--response', 'Out of scope.'], { cwd: paper })
    await expect(page.locator('.round-row')).toContainText('2 open')
    await expect(card('JS1.03')).toHaveCount(0)
  })

  test('recording where comments are now writes their places into the ledger', async () => {
    await page.locator('.file-row', { hasText: '_introduction.qmd' }).click()
    await page.locator('.cm-content').click()
    await page.keyboard.press('Meta+ArrowUp')
    await page.keyboard.type('A new first line.\n')
    await menu(running.app, 'locate-comments')
    await expect.poll(() => (ledgerEntry(paper, 'JS1.01').current as { line: number }).line).toBe(5)
    expect((ledgerEntry(paper, 'JS1.04').current as { state: string }).state).toBe('gone')
    await expect(page.locator('.status-notice')).toContainText('new places of')
    // the edit was saved first: the ledger describes the files as they are
    expect(readFileSync(path.join(paper, 'sections/_introduction.qmd'), 'utf8')).toMatch(/^A new first line\./)
  })

  test('the comments column can be hidden, and the marks go with it', async () => {
    await row('JS1.01').click()
    await expect(page.locator('.cm-comment-line')).toHaveCount(1)
    await menu(running.app, 'toggle-margin')
    await expect(page.locator('.margin')).toHaveCount(0)
    await expect(page.locator('.cm-comment-line')).toHaveCount(0)
    await menu(running.app, 'toggle-margin')
    await expect(bubble('JS1.01')).toBeInViewport()
    await expect(page.locator('.margin')).toHaveCount(0)
    await bubble('JS1.01').click()
    await expect(card('JS1.01')).toHaveClass(/selected/)
  })
})

test('a paper with no reviews has no comments column', async () => {
  const running = await launch(makePaper())
  await expect(running.page.locator('.status-render')).toContainText('Preview rendered', { timeout: 60_000 })
  await expect(running.page.locator('.margin, .comment-rail, .comments-toggle')).toHaveCount(0)
  await expect(running.page.locator('.side-heading', { hasText: 'Reviews' })).toHaveCount(0)
  // and nothing to reply to: the pane beside the editor has only the paper, with the assistant in a pane of its own
  await expect(running.page.locator('.dock-tabs button')).toHaveText(['Paper'])
  await expect(running.page.locator('.assistant-head .assistant-name')).toHaveText('Claude')
  await quit(running)
})

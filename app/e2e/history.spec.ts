import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { gitStatus, googleDocs, launch, ledgerEntry, makePaper, menu, quit, shot, type LaunchOptions, type Running } from './helpers'

/** Shaped like an Anthropic API key, and nobody's. */
const KEY = 'sk-ant-test-' + 'k'.repeat(40) + 'wxyz'

const git = (repo: string, ...args: string[]): string => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()

test.describe('History: what a turn changed, and what was changed for each comment', () => {
  let paper: string
  let running: Running
  let page: Page
  const box = (): Locator => page.locator('.chat-box textarea')
  const ask = (): Locator => page.locator('.chat-items .ask')
  const card = (id: string): Locator => page.locator(`.margin .card[data-comment="${id}"]`)
  const results = (): string => readFileSync(path.join(paper, 'sections/_results.qmd'), 'utf8')

  async function open(): Promise<void> {
    paper = makePaper({ reviews: true })
    running = await launch(paper, undefined, { claude: true })
    page = running.page
    await expect(page.locator('.round-row')).toContainText('3 open', { timeout: 60_000 })
    await page.getByRole('button', { name: 'Add the API key' }).click()
    await page.locator('#claude-key').fill(KEY)
    await page.getByRole('button', { name: 'Save the key' }).click()
    await expect(box()).toBeVisible()
  }

  async function send(text: string): Promise<void> {
    await box().fill(text)
    await box().press('Enter')
  }

  /** Have the stand-in assistant make an edit for a comment, started from the comment's card. */
  async function editFor(id: string, edit: string): Promise<void> {
    await page.locator('.comment-row', { hasText: id }).click()
    await card(id).getByRole('button', { name: 'Ask Claude' }).click()
    await expect(page.locator('.chat-context')).toContainText(id)
    await send(edit)
    await expect(ask()).toContainText('Claude wants to make this edit')
  }

  test.afterEach(async () => {
    if (running) await quit(running)
  })

  test('a turn’s changes are listed under it, compared with before it, and taken back', async () => {
    await open()
    const head = git(paper, 'rev-parse', 'HEAD')
    await expect(page.locator('.statusbar [data-item="changes"]', { hasText: 'No changes' })).toBeVisible()
    await page.locator('.file-row', { hasText: '_results.qmd' }).click()
    await send('edit sections/_results.qmd: every library => all six libraries')
    await ask().getByRole('button', { name: 'Accept' }).click()

    const turn = page.locator('.turn-card')
    await expect(turn).toContainText('Changed 1 file')
    await expect(turn.locator('.hist-file')).toContainText('sections/_results.qmd')
    await expect(turn.locator('.hist-file')).toContainText('+1 −1')
    expect(results()).toContain('all six libraries')
    await expect(page.locator('.statusbar [data-item="changes"]')).toHaveText('1 file changed')

    // Review: the file as it is, compared with how it was before the turn; one change can be put back
    await turn.getByRole('button', { name: 'Review' }).click()
    const banner = page.locator('.banner.compare')
    await expect(banner).toContainText('Compared with before this turn')
    await expect(page.locator('.cm-deletedChunk')).toContainText('every library')
    await expect(page.locator('.cm-put-back')).toHaveCount(1)
    await expect(page.locator('.cm-content')).toHaveAttribute('contenteditable', 'true')
    await shot(running, '70-history-review')
    await banner.getByRole('button', { name: 'Stop comparing' }).click()
    await expect(page.locator('.cm-deletedChunk')).toHaveCount(0)

    // Undo: says what will happen to each file, then puts it back
    await turn.getByRole('button', { name: 'Undo' }).click()
    const dialog = page.getByRole('dialog', { name: 'Undo this turn' })
    await expect(dialog).toContainText('Put back as before the turn')
    await expect(dialog.locator('.hist-file')).toHaveText(['sections/_results.qmd'])
    expect(results()).toContain('all six libraries') // nothing yet
    await dialog.getByRole('button', { name: 'Put Back 1 File' }).click()
    await expect(turn.locator('.turn-undone')).toContainText('sections/_results.qmd')
    expect(results()).toContain('every library')
    await expect(page.locator('.cm-content')).toContainText('The advantage held on every library in the panel.')
    await expect(page.locator('.statusbar [data-item="changes"]')).toHaveText('No changes')
    await expect(turn.getByRole('button', { name: 'Undo' })).toHaveCount(0)

    // the author's own git state never noticed any of it
    expect(gitStatus(paper)).toBe('')
    expect(git(paper, 'rev-parse', 'HEAD')).toBe(head)
    expect(git(paper, 'stash', 'list')).toBe('')
    expect(git(paper, 'for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/tags')).toBe('refs/heads/main')
    expect(git(paper, 'for-each-ref', '--format=%(refname)', 'refs/scriptorium').split('\n').length).toBeGreaterThanOrEqual(3)
  })

  test('one change of a turn can be put back from the comparison, and the rest kept', async () => {
    await open()
    await page.locator('.file-row', { hasText: '_results.qmd' }).click()
    await send('edit sections/_results.qmd: every library => all six libraries')
    await ask().getByRole('button', { name: 'Accept' }).click()
    await page.locator('.turn-card').getByRole('button', { name: 'Review' }).click()
    const back = page.locator('.cm-put-back')
    await expect(back).toHaveText('Put back')
    const dark = await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)
    await expect(back).toHaveCSS('color', dark ? 'rgb(232, 232, 236)' : 'rgb(29, 29, 31)')
    await back.click()
    await expect(page.locator('.cm-deletedChunk')).toHaveCount(0)
    await expect(page.locator('.cm-content')).toContainText('The advantage held on every library in the panel.')
    expect(results()).toContain('all six libraries') // an edit like any other: on disk once it is saved
    await menu(running.app, 'save')
    await expect.poll(results).toContain('every library')
    await expect(page.locator('.statusbar [data-item="changes"]')).toHaveText('No changes')
  })

  test('a change made for one comment and then replaced for another is shown on both, in the reply, and before it happens', async () => {
    await open()
    await page.locator('.file-row', { hasText: '_results.qmd' }).click()

    // an edit started from JS1.03's card is recorded as the change made for JS1.03
    await editFor('JS1.03', 'edit sections/_results.qmd: every library => all six libraries')
    await expect(ask().locator('.touched')).toHaveCount(0)
    await ask().getByRole('button', { name: 'Accept' }).click()
    await expect(page.locator('.turn-card').last()).toContainText('for JS1.03')
    const changed = card('JS1.03').locator('.card-changed')
    await expect(changed.locator('.standing')).toHaveText('Stands')
    await expect(changed.locator('del')).toHaveText('every library')
    await expect(changed.locator('ins')).toHaveText('all six libraries')
    expect((ledgerEntry(paper, 'JS1.03').changes as { by: string }[])[0].by).toBe('claude')

    // an edit for another comment that would rewrite those words says so before it is made
    await editFor('JS1.01', 'edit sections/_results.qmd: all six libraries => each of the libraries')
    const warning = ask().locator('.touched')
    await expect(warning).toContainText('This rewrites text that was changed for JS1.03')
    await expect(warning.locator('ins')).toHaveText('all six libraries')
    await shot(running, '71-history-touched')
    await ask().getByRole('button', { name: 'Accept' }).click() // it informs; the choice is the author's
    await expect(page.locator('.turn-card').last()).toContainText('for JS1.01')
    await expect(page.locator('.turn-card').last().locator('.touched')).toHaveCount(0) // said once, on the card that asked

    // now JS1.03's change is seen as replaced, and the passage is listed among the overlaps
    await page.locator('.comment-row', { hasText: 'JS1.03' }).click()
    await expect(card('JS1.03').locator('.card-changed .standing')).toHaveText('Edited later for JS1.01')
    await expect(card('JS1.03').locator('.card-head .standing')).toHaveText('Edited later for JS1.01')
    const overlap = page.locator('.overlaps .overlap-row')
    await expect(overlap).toHaveCount(1)
    await expect(overlap).toContainText('JS1.03 → JS1.01')
    await shot(running, '72-history-replaced')

    // the reply's row is flagged, and a sentence naming the other comment can be added to the response
    await page.locator('.dock-tabs button', { hasText: 'Reply' }).click()
    const row = page.locator('.reply-row[data-row="JS1.03"]')
    await expect(row.locator('.reply-flag')).toContainText('Edited later for JS1.01')
    await row.getByRole('button', { name: 'Add a note to the response' }).click()
    await expect(row.locator('textarea.card-response')).toHaveValue('This passage was revised again later, in response to comment JS1.01.')
    expect(ledgerEntry(paper, 'JS1.03').response).toBe('This passage was revised again later, in response to comment JS1.01.')
    await shot(running, '73-history-reply-flag')
  })

  test('in Accept edits, a turn that rewrote another comment’s change says so on its card', async () => {
    paper = makePaper({ reviews: true })
    running = await launch(paper, undefined, { claude: { plan: 'Claude Max' }, mode: 'edits' })
    page = running.page
    await expect(page.locator('.round-row')).toContainText('3 open', { timeout: 60_000 })
    await page.locator('.file-row', { hasText: '_results.qmd' }).click()
    const madeFor = async (id: string, edit: string): Promise<void> => {
      await page.locator('.comment-row', { hasText: id }).click()
      await card(id).getByRole('button', { name: 'Ask Claude' }).click()
      await send(edit)
      await expect(page.locator('.turn-card').last()).toContainText(`for ${id}`)
    }
    await madeFor('JS1.03', 'edit sections/_results.qmd: every library => all six libraries')
    await expect(ask()).toHaveCount(0) // made at once: no card to warn on
    await expect(page.locator('.turn-card .touched')).toHaveCount(0)
    await madeFor('JS1.01', 'edit sections/_results.qmd: all six libraries => each of the libraries')
    await expect(ask()).toHaveCount(0)
    const warning = page.locator('.turn-card').last().locator('.touched')
    await expect(warning).toContainText('This turn rewrote text that was changed for JS1.03')
    await expect(warning.locator('ins')).toHaveText('all six libraries')
    await shot(running, '80-history-turn-touched')
    // and its Undo puts the other comment's words back
    await page.locator('.turn-card').last().getByRole('button', { name: 'Undo' }).click()
    await page.getByRole('dialog', { name: 'Undo this turn' }).getByRole('button', { name: 'Put Back 1 File' }).click()
    await expect.poll(results).toContain('all six libraries')
  })

  test('marking a comment applied offers the changes made by hand, to tie to it', async () => {
    await open()
    await page.locator('.file-row', { hasText: '_results.qmd' }).click()
    // nothing changed: Applied is Applied, as before
    await page.locator('.comment-row', { hasText: 'JS1.01' }).click()
    await card('JS1.01').getByRole('button', { name: 'Applied', exact: true }).click()
    // (the card leaves the column with it: only open comments are listed)
    await expect.poll(() => ledgerEntry(paper, 'JS1.01').status).toBe('applied')

    // a sentence is added by hand and saved
    await page.locator('.file-row', { hasText: '_results.qmd' }).click()
    await page.locator('.cm-content').click()
    await page.keyboard.press('Meta+ArrowDown')
    await page.keyboard.type('\nHand-made sentence about the panel.\n')
    await menu(running.app, 'save')
    await expect.poll(results).toContain('Hand-made sentence')
    // the section, and the ledger's two files now that JS1.01 is applied
    await expect(page.locator('.statusbar [data-item="changes"]')).toHaveText('3 files changed')

    await page.locator('.comment-row', { hasText: 'JS1.03' }).click()
    await card('JS1.03').getByRole('button', { name: 'Applied', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'What was changed for JS1.03' })
    await expect(dialog.locator('.candidate')).toHaveCount(1)
    await expect(dialog.locator('.candidate ins')).toContainText('Hand-made sentence about the panel.')
    await expect(card('JS1.03').locator('.card-status')).toHaveText('open') // not until the choice is made
    await dialog.locator('.candidate input').check()
    await shot(running, '74-history-applied')
    await dialog.getByRole('button', { name: 'Applied, with 1 Change' }).click()
    await expect(dialog).toBeHidden()
    await expect.poll(() => ledgerEntry(paper, 'JS1.03').status).toBe('applied')
    const entry = ledgerEntry(paper, 'JS1.03') as { status: string; changes: { by: string; new: string }[] }
    expect(entry.status).toBe('applied')
    expect(entry.changes.map((c) => [c.by, c.new])).toEqual([['hand', 'Hand-made sentence about the panel.']])
  })

  // The checkpoints are the app's, not an assistant's own: the same holds whoever made the turn.
  for (const [name, options] of [
    ['ChatGPT', { codex: true }],
    ['Gemini', { acp: true }],
  ] as [string, LaunchOptions][]) {
    test(`a turn of ${name}’s is listed and taken back in the same way`, async () => {
      paper = makePaper({ reviews: true })
      running = await launch(paper, undefined, { claude: { plan: 'Claude Max' }, ...options })
      page = running.page
      await expect(page.locator('.round-row')).toContainText('3 open', { timeout: 60_000 })
      await page.locator('.picker-button').click()
      await page.locator('.picker-panel').getByRole('radiogroup', { name: 'Assistant' }).getByRole('radio', { name: new RegExp('^' + name) }).click()
      await page.locator('.chat-items').click({ position: { x: 5, y: 5 } })
      await expect(page.locator('.assistant-head .assistant-name')).toHaveText(name)
      await page.locator('.file-row', { hasText: '_results.qmd' }).click()

      await send('edit sections/_results.qmd: every library => all six libraries')
      await expect(ask()).toContainText(`${name} wants to make this edit`)
      await ask().getByRole('button', { name: 'Accept' }).click()
      const turn = page.locator('.turn-card')
      await expect(turn).toContainText('Changed 1 file')
      expect(results()).toContain('all six libraries')

      // the turn is in the paper's own record too: the Changes list offers it after the chat is gone
      await page.locator('.statusbar [data-item="changes"]').click()
      const changes = page.getByRole('dialog', { name: 'Changes' })
      await expect(changes.locator('.turn-row')).toHaveCount(1)
      await expect(changes.locator('.turn-row')).toContainText('sections/_results.qmd')
      await changes.locator('.turn-row').getByRole('button', { name: 'Undo' }).click()
      await page.getByRole('dialog', { name: 'Undo this turn' }).getByRole('button', { name: 'Put Back 1 File' }).click()
      await expect(turn.locator('.turn-undone')).toContainText('sections/_results.qmd')
      expect(results()).toContain('every library')
      expect(gitStatus(paper)).toBe('')
    })
  }

  test('the note added to a response reaches the round’s Google Doc', async () => {
    paper = makePaper({ reviews: true })
    running = await launch(paper, undefined, { claude: true, google: 'in' }) // a stand-in for Google: nobody's Drive
    page = running.page
    await expect(page.locator('.round-row')).toContainText('3 open', { timeout: 60_000 })
    await page.getByRole('button', { name: 'Add the API key' }).click()
    await page.locator('#claude-key').fill(KEY)
    await page.getByRole('button', { name: 'Save the key' }).click()
    await expect(box()).toBeVisible()
    await page.locator('.file-row', { hasText: '_results.qmd' }).click()
    await editFor('JS1.03', 'edit sections/_results.qmd: every library => all six libraries')
    await ask().getByRole('button', { name: 'Accept' }).click()
    await expect(page.locator('.turn-card').last()).toContainText('for JS1.03')
    await editFor('JS1.01', 'edit sections/_results.qmd: all six libraries => each of the libraries')
    await ask().getByRole('button', { name: 'Accept' }).click()
    await expect(page.locator('.turn-card').last()).toContainText('for JS1.01')

    await page.locator('.dock-tabs button', { hasText: 'Reply' }).click()
    await page.getByRole('button', { name: 'Make the Google Doc' }).click()
    await expect(page.locator('.reply-status')).toContainText('Up to date', { timeout: 30_000 })
    const doc = (): string => googleDocs(running)[0]?.text ?? ''
    expect(doc()).not.toContain('revised again later')

    const row = page.locator('.reply-row[data-row="JS1.03"]')
    await row.getByRole('button', { name: 'Add a note to the response' }).click()
    // the Doc is rebuilt from the responses a few seconds after one changes
    await expect.poll(doc, { timeout: 30_000 }).toContain('This passage was revised again later, in response to comment JS1.01.')
    await expect(row.getByRole('button', { name: 'Add a note to the response' })).toHaveCount(0) // said once
  })
})

import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { claudeStarted, inPreview, launch, makePaper, menu, quit, shot, type Running } from './helpers'

async function capture(running: Running, name: string): Promise<void> {
  if (!process.env.SCRIPTORIUM_SHOTS) return
  // The HTML file may be ready a little before the preview has painted it.
  await expect.poll(() => inPreview<boolean>(running.page, '!!document.querySelector("h1")').catch(() => false), { timeout: 30_000 }).toBe(true)
  // Wait for the disclosure animation to finish before capturing the native window.
  await running.page.waitForTimeout(200)
  await shot(running, name)
}

function paperGit(paper: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=Test Author', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { cwd: paper, encoding: 'utf8' }).trim()
}

test('a searchable Git timeline stays scoped to the selected document', async () => {
  const paper = makePaper()
  const git = (...args: string[]): string => paperGit(paper, ...args)
  for (const [file, title] of [['manuscript.qmd', 'Revise abstract for the first submission'], ['SI.qmd', 'Expand the supporting methods'], ['sections/_results.qmd', 'Clarify recovery across compound libraries']]) {
    const full = path.join(paper, file)
    writeFileSync(full, readFileSync(full, 'utf8') + '\nMore text.\n')
    git('commit', '-qam', title)
  }
  git('tag', 'version/submitted', 'HEAD~2')
  const running = await launch(paper)
  try {
    const page = running.page
    await expect(page.locator('[data-item="changes"]')).toHaveText('No changes')
    await page.getByRole('button', { name: 'Git history' }).click()
    const history = page.locator('.history-section')
    const entries = history.locator('.hist-entry')
    await expect(entries).toHaveCount(4)
    await expect(entries.first()).toContainText('HEAD')
    await expect(entries.first()).toContainText(git('rev-parse', '--short', 'HEAD'))
    await expect(history).toContainText('Local only')
    await entries.first().locator('.hist-entry-row').click()
    await expect(entries.first()).toContainText('sections/_results.qmd')
    await capture(running, 'history')
    await entries.first().getByRole('button', { name: 'sections/_results.qmd' }).click()
    const changes = page.getByRole('dialog', { name: 'Changes in this entry' })
    await expect(changes.locator('.diff-line.add')).toContainText(['More text.'])
    await capture(running, 'history-entry')
    await changes.getByText('Done').click()
    await history.getByLabel('Search history').fill('SUBMITTED')
    await expect(entries).toHaveCount(1)
    await expect(entries.first()).toContainText('Revise abstract')
    await history.getByLabel('History type').selectOption('turn')
    await expect(history).toContainText('No matches')
    await history.getByLabel('Search history').clear()
    await history.getByLabel('History type').selectOption('version')
    await history.getByRole('button', { name: 'This file' }).click()
    await expect(entries).toHaveCount(2)
    await expect(history).not.toContainText('Expand the supporting methods')
    await page.locator('.sidebar-views').getByText('Paper', { exact: true }).click()
    await expect(page.locator('.file-row').first()).toBeVisible()
  } finally {
    await quit(running)
  }
})

test('feedback can be dismissed and the side panes fit a narrow window', async () => {
  const running = await launch(makePaper(), undefined, { claude: { plan: 'Claude Max' } })
  try {
    const { page, app } = running
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 670))
    await page.getByRole('button', { name: 'Git history' }).click()
    await page.locator('.review-toggle').click()
    await page.locator('.hist-entry-row').first().click()
    await page.locator('.hist-footer').getByText('Save…').click()
    const notice = page.locator('.feedback')
    await expect(notice.getByRole('status')).toContainText('Nothing has changed')
    await capture(running, 'narrow-feedback')
    await notice.getByRole('button', { name: 'Dismiss notification' }).click()
    await expect(notice).toHaveCount(0)
    for (const selector of ['.sidebar-views', '.hist-list', '.assistant-head', '.agent-runs']) {
      expect(await page.locator(selector).evaluate((el) => el.scrollWidth - el.clientWidth), selector).toBeLessThanOrEqual(1)
    }
  } finally {
    await quit(running)
  }
})

test('a search can reach a named version older than the first 80 entries', async () => {
  const paper = makePaper()
  paperGit(paper, 'tag', 'version/first-submission')
  for (let i = 1; i <= 80; i++) paperGit(paper, 'commit', '--allow-empty', '-qm', `Revision ${i}`)
  const running = await launch(paper)
  try {
    const { page } = running
    await page.getByRole('button', { name: 'Git history' }).click()
    await page.getByLabel('Search history').fill('first-submission')
    await expect(page.getByText('No matches in the loaded history.')).toBeVisible()
    await page.getByText('Load older activity').click()
    await expect(page.locator('.hist-entry')).toHaveCount(1)
    await expect(page.locator('.hist-tag')).toHaveText('first-submission')
    await expect(page.getByText('Load older activity')).toHaveCount(0)
  } finally {
    await quit(running)
  }
})

test('parallel read-only runs keep the editing chat and its pending approval isolated', async () => {
  const paper = makePaper()
  const running = await launch(paper, undefined, { claude: true, codex: true })
  try {
    const page = running.page
    const before = readFileSync(path.join(paper, 'sections/_results.qmd'), 'utf8')
    await page.locator('.picker-button').click()
    await page.getByRole('radio', { name: /^ChatGPT/ }).click()
    await page.keyboard.press('Escape')
    const composer = page.locator('.chat-box textarea')
    await composer.fill('edit sections/_results.qmd: every library => all six libraries')
    await composer.press('Enter')
    const ask = page.locator('.chat-items .ask')
    await expect(ask).toContainText('ChatGPT wants to make this edit')
    await composer.fill('A draft to keep')
    await page.locator('.review-toggle').click()
    const panel = page.getByRole('region', { name: 'Background reviews' })
    await expect(ask).toBeVisible()
    await expect(composer).toHaveValue('A draft to keep')
    const run = async (key: string, prompt: string): Promise<void> => {
      await panel.getByText('New review…').click()
      await expect(composer).toHaveCount(1)
      await page.getByLabel('Review agent').selectOption(key)
      await page.getByLabel('Review task').fill(prompt)
      await page.getByRole('button', { name: 'Run review' }).click()
    }
    await run('critic', 'Review the discussion in depth')
    const critic = panel.locator('article', { hasText: 'Manuscript Critic' })
    await expect(critic).toContainText('Running')
    await run('general', 'edit sections/_results.qmd: every library => a single library')
    const second = panel.locator('article', { hasText: 'General Assistant' })
    await expect(second).toContainText('Complete')
    await second.locator('.run-toggle').click()
    await expect(second).toContainText('I have left the text as it was.')
    await expect(critic).toContainText('Running')
    await capture(running, 'agent-runs')
    await critic.getByRole('button', { name: 'Stop' }).click()
    await expect(critic).toContainText('Stopped')
    await expect(second).toContainText('Complete')
    await expect(ask).toBeVisible()
    await expect(composer).toHaveValue('A draft to keep')
    await expect(ask).toContainText('all six libraries')
    expect(readFileSync(path.join(paper, 'sections/_results.qmd'), 'utf8')).toBe(before)
    await ask.getByRole('button', { name: 'Accept' }).click()
    await expect(page.locator('.chat-items .said.claude').last()).toContainText('Done.')
    expect(readFileSync(path.join(paper, 'sections/_results.qmd'), 'utf8')).toBe(before.replace('every library', 'all six libraries'))
  } finally {
    await quit(running)
  }
})

test('a failed review can be retried with context off and only inspection tools', async () => {
  const running = await launch(makePaper(), undefined, { claude: true, mode: 'auto' })
  try {
    const { page } = running
    await page.getByRole('button', { name: 'Add the API key' }).click()
    await page.locator('#claude-key').fill('sk-ant-test-' + 'k'.repeat(44))
    await page.getByRole('button', { name: 'Save the key' }).click()
    await page.locator('.review-toggle').click()
    const panel = page.getByRole('region', { name: 'Background reviews' })
    await panel.getByText('New review…').click()
    await page.getByLabel('Review task').fill('fail')
    await page.getByRole('button', { name: 'Run review' }).click()
    await panel.getByRole('button', { name: /Failed/ }).click()
    await expect(panel).toContainText('The model is overloaded')
    await panel.getByText('Reuse prompt').click()
    await expect(page.getByLabel('Review task')).toHaveValue('fail')
    await page.getByLabel('Review task').fill('Check the introduction')
    await page.getByLabel(/Include editor context/).uncheck()
    await page.getByRole('button', { name: 'Run review' }).click()
    await panel.getByRole('button', { name: /Complete/ }).click()
    await expect(panel).toContainText('You said: Check the introduction')
    await expect(panel).not.toContainText('With it came')
    await panel.getByText('Use in chat').click()
    await expect(page.locator('.chat-box textarea')).toHaveValue(/You said: Check the introduction/)
    await expect(page.locator('.chat-items .said.user')).toHaveCount(0)
    expect(claudeStarted(running)).toMatchObject({
      tools: ['Read', 'Grep', 'Glob'], strictMcpConfig: true, serverNames: [], settingSources: [], permissionMode: 'default',
    })
  } finally {
    await quit(running)
  }
})

test('batch import previews the selection, keeps valid journals and reports failures without changing the paper', async () => {
  const paper = makePaper()
  const before = readFileSync(path.join(paper, 'scriptorium.toml'), 'utf8')
  const dir = mkdtempSync(path.join(os.tmpdir(), 'journal-definitions-'))
  const files = ['First', 'Invalid', 'Second', 'Skip'].map((name) => {
    const file = path.join(dir, name + '.toml')
    writeFileSync(file, 'extends = "rsc"\nname = "' + name + '"\n' + (name === 'Invalid' ? '' : '[format]\nkind = "rsc"\n'))
    return file
  })
  const running = await launch(paper)
  try {
    const { page, app } = running
    const own = path.join(running.google, 'config', 'journals')
    await expect(page.locator('.file-row').first()).toBeVisible()
    await menu(app, 'journal-formats')
    const dialog = page.getByRole('dialog', { name: 'Journals' })
    await dialog.getByText('Import TOML').click()
    await app.evaluate(({ dialog: native }, paths) => {
      native.showOpenDialog = (async () => ({ canceled: false, filePaths: paths })) as typeof native.showOpenDialog
    }, files)
    await dialog.getByText('Choose a .toml file…').click()
    await dialog.getByLabel('Skip.toml').uncheck()
    expect(existsSync(path.join(own, 'first.toml'))).toBe(false)
    await dialog.getByRole('button', { name: 'Import selected (3)' }).click()
    await expect(dialog.getByRole('alert')).toContainText('Invalid.toml')
    await expect(dialog.getByRole('status')).toContainText('Imported 2 of 3 formats.')
    await expect(dialog.locator('[data-key="second"]')).toBeVisible()
    await dialog.getByLabel('Search journals').fill('FIRST')
    await expect(dialog.locator('.journal-name')).toHaveText(['First'])
    await capture(running, 'batch-import')
    for (const key of ['first', 'second', 'skip', 'invalid']) {
      expect(existsSync(path.join(own, key + '.toml'))).toBe(['first', 'second'].includes(key))
    }
    expect(readFileSync(path.join(paper, 'scriptorium.toml'), 'utf8')).toBe(before)
  } finally {
    await quit(running)
  }
})

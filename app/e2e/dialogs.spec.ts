import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import type { MenuAction } from '../src/shared/types'
import { launch, makePaper, menu, quit } from './helpers'

// The windows that open over the paper (Export Submission, Journals, the Python environment, the setup
// checks, New Paper) on the real backend. None of them renders, exports or makes anything here.

/** The name of the dialog the keyboard is in, 'editor' when it is in the editor, else null. */
const keyboardIn = (page: Page): Promise<string | null> =>
  page.evaluate(() => {
    const at = document.activeElement
    return at?.closest('[role="dialog"]')?.getAttribute('aria-label') ?? (at?.closest('.cm-editor') ? 'editor' : null)
  })

test('a dialog holds the keyboard while it is open, and Escape closes only the one on top', async () => {
  const paper = makePaper()
  const running = await launch(paper)
  try {
    const page = running.page
    await expect(page.locator('.status-render')).toContainText('Preview rendered', { timeout: 60_000 })
    await page.locator('.file-row', { hasText: '_results.qmd' }).click()
    await expect(page.locator('.tab.active')).toContainText('_results.qmd')
    await page.locator('.cm-content').click()
    expect(await keyboardIn(page)).toBe('editor')
    const file = path.join(paper, 'sections/_results.qmd')
    const before = readFileSync(file, 'utf8')

    // each is opened with the keyboard in the editor, typed into at once, and closed with Escape
    const dialogs: [MenuAction, string][] = [
      ['export-submission', 'Export submission'],
      ['show-python', 'Python environment'],
      ['show-checks', 'The paper’s setup'],
      ['new-paper', 'New paper'],
    ]
    for (const [action, name] of dialogs) {
      await menu(running.app, action)
      await expect(page.getByRole('dialog', { name })).toBeVisible()
      await expect.poll(() => keyboardIn(page)).toBe(name)
      await page.keyboard.type('zq')
      await page.keyboard.press('Escape')
      await expect(page.getByRole('dialog', { name })).toHaveCount(0)
      // the keyboard is back where it was, and nothing that was typed reached the file behind the dialog
      await expect.poll(() => keyboardIn(page)).toBe('editor')
      await expect(page.locator('.tab-close.dirty')).toHaveCount(0)
      await expect(page.locator('.cm-content')).not.toContainText('zq')
    }

    // Journals opened from Export Submission: Escape closes Journals, and Export stays with what was chosen
    await menu(running.app, 'export-submission')
    const exporting = page.getByRole('dialog', { name: 'Export submission' })
    await exporting.getByRole('button', { name: 'Journals…' }).click()
    const journals = page.getByRole('dialog', { name: 'Journals' })
    await expect(journals).toBeVisible()
    await expect.poll(() => keyboardIn(page)).toBe('Journals')
    await page.keyboard.press('Escape')
    await expect(journals).toHaveCount(0)
    await expect(exporting).toBeVisible()
    // asked for again while it is open, it is left as it is
    await menu(running.app, 'export-submission')
    await expect(exporting).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(exporting).toHaveCount(0)

    expect(readFileSync(file, 'utf8')).toBe(before)
    await expect(page.locator('.tab-close.dirty')).toHaveCount(0)
  } finally {
    await quit(running)
  }
})

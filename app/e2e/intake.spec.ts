import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { launch, makePaper, menu, quit, REPO_DIR, shot } from './helpers'

const INTRO = 'sections/_introduction.qmd'
const NOTE = 'Could you define ultralarge here?'

function makeReviewPdf(paper: string, output: string, annotated: boolean): void {
  const sentence = readFileSync(path.join(paper, INTRO), 'utf8').split('\n')[2]
  execFileSync('uv', ['run', 'python', '-c', `
import sys
sys.path.insert(0, 'tests')
from pdfkit import review_fixture
output, sentence, note = sys.argv[1:]
review_fixture(output, sentence, note, "Ultralarge libraries", "John Smith")
`, output, sentence, annotated ? NOTE : ''], { cwd: REPO_DIR })
}

test('imports an annotated PDF from outside the paper and reveals its live comment', async () => {
  const paper = makePaper()
  const incoming = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-incoming-'))
  const source = path.join(incoming, 'source.pdf')
  makeReviewPdf(paper, source, true)
  const original = readFileSync(source)
  const modified = statSync(source).mtimeMs
  const running = await launch(paper)
  try {
    const { page } = running
    await expect(page.locator('.file-row', { hasText: '_introduction.qmd' })).toBeVisible()
    const section = page.locator('.side-heading', { hasText: 'Reviews' })
    await expect(section).toHaveCount(0)
    await menu(running.app, 'import-review')
    const dialog = page.getByRole('dialog', { name: 'Import review' })
    await dialog.locator('input[name="sourcePath"]').fill(source)
    await expect(dialog.getByText('Annotated PDF · 1 page · 1 comment')).toBeVisible()
    await expect(dialog.getByText('No send stamp found', { exact: false })).toBeVisible()
    await expect(dialog.locator('select[name="coauthor"]')).toHaveValue('JS')
    await expect(dialog.getByText('JS1 · reviews/2026-11-28_smith')).toBeVisible()
    await shot(running, 'import-pdf')
    await dialog.getByRole('button', { name: 'Import', exact: true }).click()

    await expect(dialog).toHaveCount(0)
    const round = path.join(paper, 'reviews/2026-11-28_smith')
    expect(readFileSync(path.join(round, 'annotated.pdf'))).toEqual(original)
    const ledger = JSON.parse(readFileSync(path.join(round, 'comments.json'), 'utf8'))
    expect(ledger.comments[0].anchor.file).toBe(INTRO)
    expect(existsSync(path.join(round, ledger.comments[0].crop))).toBe(true)
    expect(readFileSync(source)).toEqual(original)
    expect(statSync(source).mtimeMs).toBe(modified)

    await expect(section).toBeVisible()
    await expect(page.locator('.round-row')).toContainText('JS1')
    await expect(page.locator('.tab.active')).toContainText('_introduction.qmd')
    const marker = page.getByRole('button', { name: 'Open comment JS1.01', exact: true })
    await expect(marker).toHaveAttribute('aria-current', 'true')
    await expect(page.locator('.margin')).toHaveCount(0)
    await marker.click()
    await expect(page.locator('.margin .card[data-comment="JS1.01"]')).toContainText(NOTE)
    await expect(page.locator('.cm-comment-selected')).toContainText('Ultralarge libraries')
    await expect(page.locator('.status-notice')).toContainText('Imported 1 comment as JS1 (1 anchored).')

    await menu(running.app, 'show-reply')
    const response = 'We now define an ultralarge library as one containing at least a billion products.'
    await page.locator('.reply').getByLabel('Response to JS1.01').fill(response)
    await page.getByRole('button', { name: 'Export reply…' }).click()
    const exported = page.getByRole('dialog', { name: 'Export reply' })
    for (const file of ['response.docx', 'response.md', 'replied.pdf']) {
      await expect(exported.getByText(file, { exact: true })).toBeVisible()
      expect(existsSync(path.join(round, file))).toBe(true)
      if (process.env.SCRIPTORIUM_SHOTS) {
        mkdirSync(process.env.SCRIPTORIUM_SHOTS, { recursive: true })
        copyFileSync(path.join(round, file), path.join(process.env.SCRIPTORIUM_SHOTS, file))
      }
    }
    expect(readFileSync(path.join(round, 'response.md'), 'utf8')).toContain(response)
    await exported.getByRole('button', { name: 'Reveal' }).first().click()
    await exported.getByRole('button', { name: 'Open' }).first().click()
    await shot(running, 'reply-export')
    await exported.getByRole('button', { name: 'Done' }).click()

    await page.getByRole('button', { name: 'Import…', exact: true }).click()
    await dialog.locator('input[name="sourcePath"]').fill(source)
    await expect(dialog.getByLabel('Rebuild existing round')).toBeVisible()
    const importButton = dialog.getByRole('button', { name: 'Import', exact: true })
    await expect(importButton).toBeDisabled()
    await dialog.getByLabel('Rebuild existing round').check()
    await expect(importButton).toBeEnabled()
  } finally {
    await quit(running)
    rmSync(incoming, { recursive: true, force: true })
  }
})

test('choosing an unannotated PDF previews it and leaves Import disabled', async () => {
  const paper = makePaper()
  const incoming = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-incoming-'))
  const source = path.join(incoming, 'plain copy.pdf')
  makeReviewPdf(paper, source, false)
  const running = await launch(paper)
  try {
    await expect(running.page.locator('.file-row', { hasText: '_introduction.qmd' })).toBeVisible()
    await running.app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [file] })) as typeof dialog.showOpenDialog
    }, source)
    await menu(running.app, 'import-review')
    const dialog = running.page.getByRole('dialog', { name: 'Import review' })
    await dialog.getByRole('button', { name: 'Choose PDF or Word file…' }).click()
    await expect(dialog.getByText('Annotated PDF · 1 page · 0 comments')).toBeVisible()
    await expect(dialog.getByText('No annotations found.')).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Import', exact: true })).toBeDisabled()
    expect(existsSync(path.join(paper, 'reviews'))).toBe(false)
  } finally {
    await quit(running)
    rmSync(incoming, { recursive: true, force: true })
  }
})

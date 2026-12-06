import { execFileSync } from 'node:child_process'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { googleState, launch, makePaper, menu, quit, REPO_DIR } from './helpers'

async function capture(page: Page, name: string) {
  const dir = process.env.SCRIPTORIUM_SEND_SHOTS
  if (!dir) return
  mkdirSync(dir, { recursive: true })
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme })
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    await page.getByRole('dialog').screenshot({ path: path.join(dir, name + '-' + theme + '.png') })
  }
}

test('preview, save a version, and prepare PDF, Word and private Google copies', async () => {
  const paper = makePaper()
  const running = await launch(paper, undefined, { google: 'in' })
  const { page } = running
  try {
    await expect(page.locator('.file-row', { hasText: '_introduction.qmd' })).toBeVisible()
    await menu(running.app, 'send-version')
    const dialog = page.getByRole('dialog', { name: 'Send a Version' })
    await dialog.getByLabel('John Smith (JS)').check()
    await dialog.getByLabel('Word', { exact: true }).check()
    await dialog.getByLabel('Google Doc', { exact: true }).check()
    await expect(dialog.getByLabel('Share by email as commenter')).not.toBeChecked()
    await dialog.getByLabel('Version note').fill('Revised manuscript and SI')
    await dialog.getByText('Add coauthor', { exact: true }).click()
    await dialog.getByLabel('Name', { exact: true }).fill('Ada Lovell')
    await dialog.getByLabel('Initials', { exact: true }).fill('AL')
    await dialog.getByLabel('Email', { exact: true }).fill('ada@example.org')
    await dialog.getByRole('button', { name: 'Add to paper' }).click()
    await expect(dialog.getByLabel('Ada Lovell (AL)')).toBeChecked()
    await dialog.getByLabel('Diff for AL').uncheck()
    await capture(page, 'send')
    await dialog.getByRole('button', { name: 'Preview' }).click()
    await expect(dialog.getByText('Uncommitted edits')).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Send', exact: true })).toBeDisabled()
    await capture(page, 'preview')
    expect(existsSync(path.join(paper, 'reviews/sends.json'))).toBe(false)
    await dialog.getByRole('button', { name: 'Save a version first' }).click()
    await expect(dialog.getByRole('button', { name: 'Send', exact: true })).toBeEnabled()
    await dialog.getByRole('button', { name: 'Send', exact: true }).click()
    await dialog.getByRole('button', { name: 'Continue editing' }).click()
    await expect(dialog).toHaveCount(0)
    await menu(running.app, 'send-version')
    await expect(dialog.getByText('Version recorded', { exact: true })).toBeVisible({ timeout: 120_000 })
    expect(readFileSync(path.join(paper, 'manuscript.tex'), 'utf8')).toContain('the rendered LaTeX the paper tracks')
    const [entry] = JSON.parse(readFileSync(path.join(paper, 'reviews/sends.json'), 'utf8')).sends
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: paper, encoding: 'utf8' })).toBe('')
    expect(entry.to).toEqual(['JS', 'AL'])
    expect(entry.tag).toBeTruthy()
    expect(googleState(running).perms).toEqual([])
    const first = dialog.getByRole('button', { name: 'Open', exact: true }).first()
    await first.click()
    expect(await running.app.evaluate(() => (globalThis as { scriptoriumOpened?: string }).scriptoriumOpened)).toContain(entry.dir)
    await capture(page, 'receipt')
    if (process.env.SCRIPTORIUM_SEND_SHOTS) {
      for (const file of [entry.pdf, entry.documents.manuscript.docx, entry.documents.SI.docx])
        copyFileSync(path.join(paper, 'reviews', entry.dir, file), path.join(process.env.SCRIPTORIUM_SEND_SHOTS, file))
    }
    await dialog.getByRole('button', { name: 'Done' }).click()
    await menu(running.app, 'who-has-what')
    await expect(page.getByText('Revised manuscript and SI', { exact: false }).first()).toBeVisible()
    await capture(page, 'status')

    appendFileSync(path.join(paper, 'sections/_results.qmd'), '\nWe repeated the analysis on a second panel.\n')
    const row = page.getByRole('dialog', { name: 'Who Has What' }).locator('section').filter({ hasText: 'John Smith' })
    await row.getByRole('button', { name: 'Send them the latest…' }).click()
    await dialog.getByLabel('Ada Lovell (AL)').check()
    await dialog.getByLabel('Diff for AL').uncheck()
    await dialog.getByRole('button', { name: 'Preview' }).click()
    await expect(dialog.getByText('Diff since ' + entry.tag)).toBeVisible()
    await dialog.getByLabel('Send with +dirty stamp').check()
    await dialog.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(dialog.getByText('Version recorded', { exact: true })).toBeVisible({ timeout: 120_000 })
    const second = JSON.parse(readFileSync(path.join(paper, 'reviews/sends.json'), 'utf8')).sends[1]
    expect(second.dirty).toBe(true)
    expect(second.tag).toBeNull()
    expect(Object.keys(second.diffs)).toEqual(['JS'])
    expect(second.diffs.JS.since).toBe(entry.id)
    if (process.env.SCRIPTORIUM_SEND_SHOTS) {
      copyFileSync(path.join(paper, 'reviews', second.dir, second.diffs.JS.pdf), path.join(process.env.SCRIPTORIUM_SEND_SHOTS, 'diff.pdf'))
    }
  } finally {
    await quit(running)
  }
})

test('Who Has What opens Send and Import Review for the selected coauthor', async () => {
  const paper = makePaper({ reviews: true })
  appendFileSync(path.join(paper, 'scriptorium.toml'), '\n[coauthors.AL]\nname = "Ada Lovell"\n')
  const incoming = path.join(paper, 'returned.pdf')
  execFileSync(
    'uv',
    [
      'run',
      'python',
      '-c',
      `
import sys
sys.path.insert(0, 'tests')
from pdfkit import Rect, mark, paper
from pypdf import PdfWriter
path = sys.argv[1]
paper(path, [((72, 72), "Adaptive selection", 11, (0, 0, 0))])
writer = PdfWriter(clone_from=path)
mark(writer, 0, 'Text', [Rect(72, 752, 90, 770)], 'Clarify the method', 'John Smith')
writer.write(path)
`,
      incoming,
    ],
    { cwd: REPO_DIR },
  )
  const running = await launch(paper, undefined, { google: 'out' })
  const { page } = running
  try {
    await expect(page.locator('.file-row', { hasText: '_introduction.qmd' })).toBeVisible()
    await menu(running.app, 'who-has-what')
    const status = page.getByRole('dialog', { name: 'Who Has What' })
    await expect(status.getByText('JS1 · 4 comments, version unknown')).toBeVisible()
    await status.locator('section').filter({ hasText: 'John Smith' }).getByRole('button', { name: 'Send them the latest…' }).click()
    const send = page.getByRole('dialog', { name: 'Send a Version' })
    await expect(send.getByLabel('John Smith (JS)')).toBeChecked()
    await expect(send.getByLabel('Google Doc', { exact: true })).toBeDisabled()
    await send.getByRole('button', { name: 'Cancel' }).click()
    await menu(running.app, 'who-has-what')
    await status.locator('section').filter({ hasText: 'Ada Lovell' }).getByRole('button', { name: 'Import their comments…' }).click()
    const intake = page.getByRole('dialog', { name: 'Import review' })
    await intake.locator('[name=sourcePath]').fill(incoming)
    await expect(intake.locator('[name=coauthor]')).toHaveValue('AL')
    await expect(intake.getByLabel('Reviewer', { exact: true })).toHaveValue('Ada Lovell')
  } finally {
    await quit(running)
  }
})

import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { formatCalls, gitStatus, launch, makePaper, menu, quit, shot, type Running } from './helpers'

// The journal formats here are stand-ins (tests/serve_fake_formats.py in the repository root): a made-up
// "J. Tests", the paper's journal, whose PDF is the paper's ordinary one with a subtitle, and a bundle
// that is a few small files. Quarto and LaTeX are the real ones, as in the other PDF tests.

const formatButton = (page: Page): Locator => page.locator('.format-button')
const items = (page: Page): Locator => page.locator('.format-item')
const exportDialog = (page: Page): Locator => page.getByRole('dialog', { name: 'Export submission' })

/** The PDF kept for a format, in the app's cache beside the shadows. */
function kept(running: Running, style: string, file: string): string {
  const root = path.join(running.userData, 'cache', 'formats')
  const [only] = existsSync(root) ? readdirSync(root) : []
  return path.join(root, only ?? 'none', style, file)
}

test.describe('journal formats', () => {
  let paper: string
  let running: Running
  let page: Page

  test.beforeEach(async () => {
    paper = makePaper()
    running = await launch(paper, undefined, { formats: true })
    page = running.page
    await expect(page.locator('.status-render')).toContainText('Preview rendered', { timeout: 60_000 })
  })

  test.afterEach(async () => {
    await quit(running)
  })

  test('the PDF is set as a journal sets it, from a menu the backend fills, and the choice is remembered', async () => {
    await page.locator('.segmented button', { hasText: 'PDF' }).click()
    await expect(formatButton(page)).toHaveText('Own format')
    await formatButton(page).click()
    // by journal: the paper's own first, its printed layout before the one that is sent; then the paper's own format; then the rest
    await expect(page.locator('.format-group-title')).toHaveText([/^J\. Tests\s*this paper’s journal$/, 'This paper', 'Other Lett.', 'J. Cheminform.'])
    // (the last item opens the Journals window)
    await expect(items(page).locator('.format-item-title')).toHaveText(['Journal layout', 'Submission layout', 'The paper’s own format', 'Journal layout', 'Submission layout', 'Journal layout', 'Submission layout', 'Journals…'])
    await expect(items(page).locator('.format-item-note')).toHaveText([
      'two columns, as printed',
      'one column, double spaced. This is what the journal is sent.',
      'the paper\'s own PDF format, from its _quarto.yml',
      'This Mac’s LaTeX lacks otherclass.cls, otherfont.sty.',
      'Other Letters is set with a class that is not on this computer yet.',
      ...Array(2).fill('Missing: sn-jnl.cls, sn-basic.bst. Download Springer Nature’s LaTeX template in Journals…'),
      'Add a journal, or choose this paper’s',
    ])
    await expect(items(page).nth(3)).toBeDisabled()
    await expect(items(page).nth(2)).toHaveAttribute('aria-checked', 'true')
    await shot(running, '70-format-menu')

    await items(page).nth(0).click()
    await expect(formatButton(page)).toHaveText('J. Tests · journal layout')
    await expect(page.locator('.status-render')).toContainText('PDF rendered', { timeout: 180_000 })
    await page.locator('.render-notes summary').click()
    await expect(page.locator('.render-notes li')).toHaveText('A reference to a section reads “the Methods section”: this journal does not number sections.')
    // the bar names the format whole, at the pane's ordinary width
    expect(await page.locator('.format-current').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    // the backend made the app's copy ready, and Quarto was run with what it said to run
    const prepared = formatCalls(running).filter((c) => c.what === 'prepare')
    expect(prepared.map((c) => c.format)).toEqual(['jtest-journal'])
    expect(String(prepared[0].folder)).toContain(path.join('cache', 'shadows'))
    await menu(running.app, 'toggle-log')
    const log = page.locator('.log-body')
    await expect(log).toContainText('$ quarto render manuscript.qmd --to pdf -M subtitle:Set as J. Tests, journal layout')
    await expect(log).toContainText('set as jtest-journal')
    await expect(log).toContainText('note: A reference to a section reads “the Methods section”')
    // its PDF is kept apart from the paper's own, and nothing was written in the paper
    expect(existsSync(kept(running, 'jtest-journal', 'manuscript.pdf'))).toBe(true)
    expect(gitStatus(paper)).toBe('')
    await shot(running, '71-format-pdf')

    // the SI is one this journal leaves in the paper's own format: it is rendered as such, and the log says so
    await page.locator('.segmented button', { hasText: 'SI' }).click()
    await page.locator('.dock-bar .icon-button[title^="Render the PDF"]').click()
    await expect(page.locator('.status-render')).toContainText('PDF rendered', { timeout: 180_000 })
    await expect(log).toContainText('SI.qmd is set in the paper’s own format for jtest-journal')

    // opened again, the paper's PDF is still set as the journal
    await quit(running)
    running = await launch(paper, running.userData, { formats: true })
    page = running.page
    await expect(page.locator('.status-render')).toContainText('Preview rendered', { timeout: 60_000 })
    await page.locator('.segmented button', { hasText: 'PDF' }).click()
    await expect(formatButton(page)).toHaveText('J. Tests · journal layout')
  })

  test('going back to the paper’s own format shows the paper’s own PDF, which the journal’s render left alone', async () => {
    const shown = page.locator('webview[src*="manuscript.pdf"]')
    await page.locator('.segmented button', { hasText: 'PDF' }).click()
    await page.locator('.dock-bar .icon-button[title^="Render the PDF"]').click()
    await expect(page.locator('.status-render')).toContainText('PDF rendered', { timeout: 180_000 })
    // the paper's own PDF is kept by itself, as each journal's is, and that copy is what is shown
    const own = kept(running, 'preprint', 'manuscript.pdf')
    await expect(shown).toHaveAttribute('src', /\/formats\/[^/]+\/preprint\/manuscript\.pdf/)
    const before = readFileSync(own)

    await formatButton(page).click()
    await items(page).nth(0).click()
    await expect(formatButton(page)).toHaveText('J. Tests · journal layout')
    await expect(page.locator('.status-render')).toContainText('PDF rendered', { timeout: 180_000 })
    await expect(shown).toHaveAttribute('src', /\/formats\/[^/]+\/jtest-journal\/manuscript\.pdf/)
    // the journal's render wrote over the file Quarto writes in the shadow, but not over the paper's own PDF
    expect(readFileSync(own).equals(before)).toBe(true)
    expect(readFileSync(kept(running, 'jtest-journal', 'manuscript.pdf')).equals(before)).toBe(false)

    // back to the paper's own format: its own PDF at once, not the journal's under its name
    await formatButton(page).click()
    await items(page).nth(2).click()
    await expect(formatButton(page)).toHaveText('Own format')
    await expect(shown).toHaveAttribute('src', /\/formats\/[^/]+\/preprint\/manuscript\.pdf/)
    expect(gitStatus(paper)).toBe('')
  })

  test('Export Submission builds the bundle outside the paper and shows what came of it', async () => {
    const out = path.join(realpathSync(mkdtempSync(path.join(os.tmpdir(), 'scriptorium-bundle-'))), 'to-send')
    const repo = realpathSync(paper) // as the backend names the paper's folder
    await menu(running.app, 'export-submission')
    const dialog = exportDialog(page)
    await expect(dialog).toBeVisible()
    // the paper's journal, in the layout it is sent in, and a folder beside the paper's
    await expect(dialog.locator('[name="journal"]')).toHaveValue('jtest')
    await expect(dialog.locator('[name="journal"] option')).toHaveText(['Journal of Tests', 'Other Letters', 'Journal of Cheminformatics'])
    await expect(dialog.locator('[name="layout"]')).toHaveValue('jtest-submission')
    await expect(dialog.locator('[name="layout"] option')).toHaveText(['Journal layout', 'Submission layout (what the journal is sent)'])
    await expect(dialog.locator('[name="folder"]')).toHaveValue(`${repo}-jtest-submission`)
    await shot(running, '72-export')

    await dialog.locator('[name="journal"]').selectOption('jcheminf')
    await expect(dialog.getByRole('button', { name: 'Export', exact: true })).toBeDisabled()
    await expect(dialog).toContainText('Missing: sn-jnl.cls, sn-basic.bst. Download Springer Nature’s LaTeX template in Journals…')
    await dialog.getByRole('button', { name: 'Journals…' }).click()
    const journals = page.getByRole('dialog', { name: 'Journals' })
    await expect(journals.getByText('Download template…')).toBeVisible()
    await journals.getByRole('button', { name: 'Done' }).click()
    await dialog.locator('[name="journal"]').selectOption('jtest')

    // inside the paper is refused here, before the backend is asked
    await dialog.locator('[name="folder"]').fill(path.join(repo, 'submission'))
    await expect(dialog).toContainText('That is inside the paper’s own folder.')
    await dialog.getByRole('button', { name: 'Export', exact: true }).click()
    await expect(dialog.locator('[name="folder"]')).toBeVisible()
    expect(formatCalls(running).filter((c) => c.what === 'export')).toEqual([])

    await dialog.locator('[name="folder"]').fill(out)
    await dialog.getByRole('button', { name: 'Export', exact: true }).click()
    await expect(dialog).toContainText(/The bundle is in .*to-send, with the \.zip to upload beside it: 4 files\./, { timeout: 60_000 })
    await expect(dialog.getByLabel('The bundle’s manifest')).toContainText('Scriptorium submission bundle: Journal of Tests (J. Tests)')
    await expect(dialog.getByLabel('The bundle’s manifest')).toContainText('manuscript.tex   the manuscript: one LaTeX file')
    await expect(dialog.locator('.export-notes')).toContainText('The Supporting Information is set in the paper\'s own format')
    await expect(dialog.locator('.np-failure')).toHaveCount(0)
    expect(formatCalls(running).filter((c) => c.what === 'export')).toEqual([{ what: 'export', journal: 'jtest', out, layout: 'submission', zip: true }])
    expect(readFileSync(path.join(out, 'MANIFEST.txt'), 'utf8')).toContain('Checked')
    expect(existsSync(out + '.zip')).toBe(true)
    expect(gitStatus(paper)).toBe('')
    await shot(running, '73-export-done')
    // Finder is shown the .zip (a test's window only notes it)
    await dialog.getByRole('button', { name: 'Show in Finder' }).click()
    expect(await running.app.evaluate(() => (globalThis as { scriptoriumShown?: string }).scriptoriumShown)).toBe(out + '.zip')

    // a bundle that was written with something left to fix says what
    writeFileSync(path.join(running.formats, 'control.json'), JSON.stringify({ export: 'problems' }))
    await dialog.getByRole('button', { name: 'Export Another' }).click()
    await dialog.getByRole('button', { name: 'Export', exact: true }).click()
    const left = dialog.locator('.np-failure')
    await expect(left).toContainText('These are left to fix before it is sent:', { timeout: 60_000 })
    await expect(left.locator('li')).toHaveText(['2 citations have no entry in references.bib: lee2021, kim2022', 'Not passed: every citation and cross-reference in the manuscript resolves'])

    // one that does not compile is not written, and the lines of the LaTeX log are shown
    writeFileSync(path.join(running.formats, 'control.json'), JSON.stringify({ export: 'fails' }))
    await dialog.getByRole('button', { name: 'Export Another' }).click()
    await dialog.getByRole('button', { name: 'Export', exact: true }).click()
    await expect(dialog.locator('.np-failure')).toHaveText('No bundle was written.', { timeout: 60_000 })
    await expect(dialog.getByLabel('Why the bundle was not written')).toContainText('manuscript.tex:42: Undefined control sequence \\figref')
    await shot(running, '74-export-failed')
    await dialog.getByRole('button', { name: 'Back to the Choices' }).click()
    await expect(dialog.locator('[name="folder"]')).toHaveValue(out)
  })
})

// The real backend, with nothing typeset in a journal's format: only what it says of a paper whose
// settings name a journal this computer does not have (a coauthor's own, or a name misspelt).
test('a paper that names a journal this Mac lacks opens all the same, and says so where the journal matters', async () => {
  const paper = makePaper()
  const toml = path.join(paper, 'scriptorium.toml')
  writeFileSync(toml, 'journal = "a-coauthors-journal"\n' + readFileSync(toml, 'utf8'))
  const running = await launch(paper)
  try {
    const page = running.page
    const said = 'this paper names the journal `a-coauthors-journal` (in scriptorium.toml), which is not on this computer'
    // it opens and its preview renders, as any paper's
    await expect(page.locator('.titlebar-title')).toHaveText('test-paper')
    await expect(page.locator('.status-render')).toContainText('Preview rendered', { timeout: 120_000 })

    // the PDF's menu: the journal leads as the paper's own, cannot be chosen, and says why
    await page.locator('.segmented button', { hasText: 'PDF' }).click()
    await expect(formatButton(page)).toHaveText('Own format')
    await formatButton(page).click()
    const own = page.locator('.format-group', { hasText: 'this paper’s journal' })
    await expect(own.locator('.format-group-title')).toContainText('a-coauthors-journal')
    await expect(own.locator('.format-item')).toHaveCount(1)
    await expect(own.locator('.format-item')).toBeDisabled()
    await expect(own.locator('.format-item-note')).toContainText(said)
    // ... with what to press in the window, not what to type in a terminal
    await expect(own.locator('.format-item-note')).toContainText('Add it in Journals…')
    await expect(own.locator('.format-item-note')).not.toContainText('scriptorium journal add')
    await shot(running, '77-journal-not-here')

    // Journals…, from the foot of the menu, says it above the journals there are
    await page.getByRole('menuitem', { name: /^Journals…/ }).click()
    const journals = page.getByRole('dialog', { name: 'Journals' })
    await expect(journals.locator('.np-error').first()).toContainText(said, { timeout: 60_000 })
    await expect(journals.locator('.journal-list')).toContainText('J. Chem. Theory Comput.')
    await shot(running, '78-journals-not-here')
    await journals.getByRole('button', { name: 'Done' }).click()

    // and it is one of the things to fix that the status bar counts
    const item = page.locator('.status-doctor')
    await expect(item).toHaveText(/^\d+ setup warnings?$/, { timeout: 60_000 })
    await item.click()
    const checks = page.getByRole('dialog', { name: 'The paper’s setup' })
    await expect(checks.locator('.checks[data-group="paper"] .check.fix', { hasText: 'a-coauthors-journal' })).toContainText('which is not on this computer')
  } finally {
    await quit(running)
  }
})

// The one check on the real journal formats, run only when asked for (SCRIPTORIUM_REAL_FORMATS=1): the paper's
// journal is one that ships with Scriptorium, its PDF is set with the journal's own LaTeX class, and a bundle
// is built and proved. It needs that class in this computer's LaTeX, and takes some minutes.
test('with the real formats: the PDF is set as JCTC sets it, and a bundle is built', async () => {
  test.skip(!process.env.SCRIPTORIUM_REAL_FORMATS, 'set SCRIPTORIUM_REAL_FORMATS=1 to set the paper with a journal’s own LaTeX class')
  test.setTimeout(900_000)
  const paper = makePaper()
  const toml = path.join(paper, 'scriptorium.toml')
  writeFileSync(toml, 'journal = "jctc"\n' + readFileSync(toml, 'utf8'))
  const running = await launch(paper)
  try {
    const page = running.page
    await expect(page.locator('.status-render')).toContainText('Preview rendered', { timeout: 120_000 })
    await page.locator('.segmented button', { hasText: 'PDF' }).click()
    await formatButton(page).click()
    // the first layout of the journal the paper's settings name: its journal layout
    const own = page.locator('.format-group', { hasText: 'this paper’s journal' }).locator('.format-item').first()
    await expect(own).toBeEnabled()
    await own.click()
    await expect(page.locator('.status-render')).toContainText('PDF rendered', { timeout: 400_000 })
    await expect(formatButton(page)).toHaveText(/J\. Chem\. Theory Comput\. · journal layout/)
    expect(await page.locator('.format-current').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    expect(existsSync(kept(running, 'jctc-journal', 'manuscript.pdf'))).toBe(true)
    // only the line this test wrote itself: the render left the paper alone
    expect(gitStatus(paper)).toBe('M scriptorium.toml')
    await shot(running, '75-real-format')

    const out = path.join(mkdtempSync(path.join(os.tmpdir(), 'scriptorium-bundle-')), 'jctc')
    await menu(running.app, 'export-submission')
    const dialog = exportDialog(page)
    await expect(dialog.locator('[name="journal"]')).toHaveValue('jctc')
    await dialog.locator('[name="folder"]').fill(out)
    await dialog.getByRole('button', { name: 'Export', exact: true }).click()
    await expect(dialog).toContainText('The bundle is in', { timeout: 600_000 })
    expect(readFileSync(path.join(out, 'MANIFEST.txt'), 'utf8')).toContain('Scriptorium submission bundle')
    expect(existsSync(path.join(out, 'manuscript.tex'))).toBe(true)
    await shot(running, '76-real-export')
  } finally {
    await quit(running)
  }
})

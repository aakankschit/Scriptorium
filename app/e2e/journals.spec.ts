import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { formatCalls, launch, makePaper, menu, quit, shot, type Running } from './helpers'

// The journals are the stand-in's (tests/serve_fake_formats.py): three that "ship", a broken one of the
// author's own, four that achemso "knows". Nothing is downloaded and nothing of this computer's own
// journals is read or written: asked to fetch a format, the stand-in only writes down that it was.

const dialog = (page: Page): Locator => page.getByRole('dialog', { name: 'Journals' })
const journal = (page: Page, key: string): Locator => dialog(page).locator(`.journal-row[data-key="${key}"]`)
const calls = (running: Running, what: string): Record<string, unknown>[] =>
  formatCalls(running)
    .filter((c) => c.what === what)
    .map(({ what: _what, ...rest }) => rest)

test.describe('the Journals window', () => {
  let running: Running
  let page: Page

  test.beforeEach(async () => {
    running = await launch(makePaper(), undefined, { formats: true })
    page = running.page
    await expect(page.locator('.status-render')).toContainText('Preview rendered', { timeout: 60_000 })
    // from the PDF's format menu
    await page.locator('.segmented button', { hasText: 'PDF' }).click()
    await page.locator('.format-button').click()
    await page.getByRole('menuitem', { name: /^Journals…/ }).click()
    await expect(dialog(page).locator('.journal-row').first()).toBeVisible()
  })

  test.afterEach(async () => {
    await quit(running)
  })

  test('lists every journal with where it comes from and whether it can be typeset here', async () => {
    await expect(dialog(page).locator('.journal-name')).toHaveText([/^J\. Tests\s*this paper’s journal$/, 'broken', 'J. Cheminform.', 'Other Lett.'])
    await expect(journal(page, 'jtest')).toContainText('Journal of Tests · Society of Tests · Comes with Scriptorium')
    await expect(journal(page, 'jtest')).toContainText('Typeset here: with ACS\'s achemso class')
    await expect(journal(page, 'other').locator('.journal-note.wrong')).toHaveText('This Mac’s LaTeX lacks otherclass.cls, otherfont.sty.')
    await expect(journal(page, 'other').getByRole('button', { name: 'Use for this paper' })).toBeDisabled()
    // one of the author's own whose definition cannot be used: said why, and it can be removed
    await expect(journal(page, 'broken')).toContainText('Added by you')
    await expect(journal(page, 'broken').locator('.journal-note.wrong')).toHaveText('its definition has no [format] table, so it says nothing of how the journal is typeset')
    await shot(running, '80-journals')
    await journal(page, 'broken').getByRole('button', { name: 'Remove…' }).click()
    expect(calls(running, 'journal.remove')).toEqual([])
    await journal(page, 'broken').getByRole('button', { name: 'Remove it' }).click()
    await expect(journal(page, 'broken')).toHaveCount(0)
    expect(calls(running, 'journal.remove')).toEqual([{ key: 'broken' }])
    await expect(dialog(page).locator('.journal-notes')).toContainText('broken was removed.')
  })

  test('asks before downloading the template and refreshes both lists after consent', async () => {
    const row = journal(page, 'jcheminf')
    await expect(row).toContainText('Comes with Scriptorium')
    await expect(row).toContainText('Springer Nature’s LaTeX template, which is not on this computer.')
    const offer = row.getByRole('button', { name: 'Download template…' })
    const question = dialog(page).getByRole('group', { name: 'Download the template' })
    await offer.click()
    await expect(question).toContainText('Springer Nature’s website')
    await question.getByText('Cancel').click()
    await expect(question).toHaveCount(0)
    expect(calls(running, 'journal.template.fetch')).toEqual([])
    await offer.click()
    await question.getByText('Download it').click()
    await expect(row.getByRole('button', { name: 'Use for this paper' })).toBeEnabled()
    expect(calls(running, 'journal.template.fetch')).toEqual([{ name: 'sn-article' }])
    await dialog(page).getByText('Done', { exact: true }).click()
    await page.locator('.format-button').click()
    await expect(page.getByRole('group', { name: 'J. Cheminform.' }).getByRole('menuitemradio').first()).toBeEnabled()
  })

  test('shows the manual download instructions when the publisher cannot be reached', async () => {
    const message = 'Download the ZIP by hand and keep it with scriptorium template sn-article PATH.'
    writeFileSync(path.join(running.formats, 'control.json'), JSON.stringify({ template_error: message }))
    await journal(page, 'jcheminf').getByText('Download template…').click()
    await dialog(page).getByText('Download it', { exact: true }).click()
    await expect(dialog(page).getByRole('alert')).toHaveText(message)
    await expect(journal(page, 'jcheminf').getByText('Download template…')).toBeEnabled()
  })

  test('adds a journal in each of five ways, asking before anything is downloaded', async () => {
    // an ACS journal, found by its name among those achemso knows
    await dialog(page).getByRole('tab', { name: 'An ACS journal' }).click()
    await expect(dialog(page).getByRole('option')).toHaveCount(4)
    await dialog(page).locator('[name="acs-search"]').fill('org lett')
    await expect(dialog(page).getByRole('option')).toHaveText([/^Org\. Lett\.\s*Add$/])
    await shot(running, '81-journals-acs')
    await dialog(page).getByRole('option', { name: /Org\. Lett\./ }).click()
    await expect(journal(page, 'org-lett')).toContainText('American Chemical Society · Added by you')
    await expect(dialog(page).locator('.journal-notes')).toContainText('Org. Lett. was added.')
    await expect(dialog(page).locator('.journal-notes')).toContainText('check them against the journal\'s author guidelines')
    // one that is a journal here already is not offered again
    await dialog(page).getByRole('tab', { name: 'An ACS journal' }).click()
    await expect(dialog(page).getByRole('tab', { name: 'An ACS journal' })).toHaveAttribute('aria-selected', 'true')
    await expect(dialog(page).getByRole('option')).toHaveCount(4)
    await expect(dialog(page).getByRole('option', { name: /J\. Chem\. Theory Comput\./ })).toBeDisabled()

    // an RSC journal, by its name
    await dialog(page).getByRole('tab', { name: 'An RSC journal' }).click()
    await dialog(page).locator('[name="rsc-name"]').fill('Chemical Science')
    await dialog(page).getByRole('button', { name: 'Add', exact: true }).click()
    await expect(journal(page, 'chemical-science')).toContainText('Royal Society of Chemistry · Added by you')

    await dialog(page).getByRole('tab', { name: 'A Springer Nature journal' }).click()
    await dialog(page).getByLabel('Journal name').fill('Journal of Molecular Modeling')
    await dialog(page).getByLabel('Reference style').selectOption({ label: 'Vancouver numbered' })
    await dialog(page).getByRole('button', { name: 'Add', exact: true }).click()
    await expect(journal(page, 'journal-of-molecular-modeling')).toContainText('Springer Nature · Added by you')

    // a definition file
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'scriptorium-journal-')), 'my-journal.toml')
    writeFileSync(file, 'name = "My Journal"\n')
    await running.app.evaluate(({ dialog: d }, chosen) => {
      d.showOpenDialog = (async () => ({ canceled: false, filePaths: [chosen] })) as typeof d.showOpenDialog
    }, file)
    await dialog(page).getByRole('tab', { name: 'A definition file' }).click()
    await dialog(page).getByRole('button', { name: 'Choose a .toml file…' }).click()
    await expect(journal(page, 'my-journal')).toBeVisible()

    // a Quarto format named on GitHub: nothing is asked of the backend until the download is agreed to
    await dialog(page).getByRole('tab', { name: 'A Quarto journal format' }).click()
    await dialog(page).locator('[name="extension"]').fill('quarto-journals/elsevier')
    await dialog(page).getByRole('button', { name: 'Add', exact: true }).click()
    const ask = dialog(page).getByRole('group', { name: 'Download the format' })
    await expect(ask).toContainText('This downloads the Quarto extension quarto-journals/elsevier from GitHub (github.com/quarto-journals/elsevier), with quarto add')
    await expect(ask.getByRole('button', { name: 'Download and add it' })).toBeInViewport()
    await shot(running, '82-journals-download')
    expect(calls(running, 'journal.add').filter((c) => 'extension' in c)).toEqual([])
    await ask.getByRole('button', { name: 'Cancel' }).click()
    await expect(ask).toHaveCount(0)
    await dialog(page).getByRole('button', { name: 'Add', exact: true }).click()
    await ask.getByRole('button', { name: 'Download and add it' }).click()
    await expect(journal(page, 'elsevier')).toContainText('Typeset here: with a Quarto format you brought')
    // and one in a folder of this Mac is added without asking: there is nothing to download
    const folder = path.join(mkdtempSync(path.join(os.tmpdir(), 'scriptorium-journal-')), 'house-style')
    mkdirSync(folder)
    await dialog(page).getByRole('tab', { name: 'A Quarto journal format' }).click()
    await dialog(page).locator('[name="extension"]').fill(folder)
    await dialog(page).getByRole('button', { name: 'Add', exact: true }).click()
    await expect(journal(page, 'house-style')).toBeVisible()

    expect(calls(running, 'journal.add')).toEqual([
      { acs: 'orlef7' },
      { rsc: 'Chemical Science' },
      { springer: 'Journal of Molecular Modeling', reference_style: 'sn-vancouver-num' },
      { file },
      { extension: 'quarto-journals/elsevier', fetch: true },
      { extension: folder },
    ])
  })

  test('makes a journal the paper’s own, and asks before the figure sizes follow it', async () => {
    await dialog(page).getByRole('tab', { name: 'An ACS journal' }).click()
    await dialog(page).getByRole('option', { name: /Org\. Lett\./ }).click()
    await journal(page, 'org-lett').getByRole('button', { name: 'Use for this paper' }).click()
    // the journal is the paper's now; its figure sizes are not, and are shown side by side
    const sizes = dialog(page).getByRole('group', { name: 'Figure sizes' })
    await expect(sizes).toContainText('Org. Lett. is now this paper’s journal.')
    await expect(sizes.locator('tbody tr')).toHaveText([/A one-column figure\s*8\.5 cm\s*8\.25 cm/, /Resolution\s*300 dpi\s*600 dpi/])
    await expect(sizes).toContainText('Every figure is then drawn again at the new sizes at the next render.')
    await expect(journal(page, 'org-lett').locator('.journal-name')).toContainText('this paper’s journal')
    expect(calls(running, 'journal.use')).toEqual([{ journal: 'org-lett' }])
    await shot(running, '83-journals-sizes')
    await sizes.getByRole('button', { name: 'Make the figures follow the journal' }).click()
    await expect(sizes).toHaveCount(0)
    await expect(dialog(page).locator('.journal-notes')).toContainText('The paper’s figure sizes are now Org. Lett.’s.')
    expect(calls(running, 'journal.use')).toEqual([{ journal: 'org-lett' }, { journal: 'org-lett', figure_sizes: true }])

    // back in the pane, the PDF's menu leads with the paper's new journal
    await dialog(page).getByRole('button', { name: 'Done' }).click()
    await page.locator('.format-button').click()
    await expect(page.locator('.format-group-title').first()).toHaveText(/^Org\. Lett\.\s*this paper’s journal$/)
    await page.keyboard.press('Escape')

    // a journal whose sizes are the paper's already is simply used; and the window opens from Export too
    await menu(running.app, 'export-submission')
    await page.getByRole('dialog', { name: 'Export submission' }).getByRole('button', { name: 'Journals…' }).click()
    await journal(page, 'jtest').getByRole('button', { name: 'Use for this paper' }).click()
    await expect(dialog(page).locator('.journal-notes')).toContainText('J. Tests is now this paper’s journal.')
    await expect(dialog(page).getByRole('group', { name: 'Figure sizes' })).toHaveCount(0)
  })
})

// The window on the real backend, with no stand-in for the journals: the four that ship are listed, and a
// journal is added, made the paper's and removed. Nothing is downloaded and no LaTeX is run; the author's own
// journals are a folder of the test's (launch points SCRIPTORIUM_CONFIG_DIR at one), never this computer's.
test('with the real backend: a journal is added, made the paper’s, and removed', async () => {
  const paper = makePaper()
  const running = await launch(paper)
  const own = path.join(running.google, 'config', 'journals')
  try {
    const page = running.page
    await expect(page.locator('.status-render')).toContainText('Preview rendered', { timeout: 60_000 })
    await page.locator('.segmented button', { hasText: 'PDF' }).click()
    await page.locator('.format-button').click()
    await page.getByRole('menuitem', { name: /^Journals…/ }).click()
    for (const key of ['jctc', 'jcim', 'dd', 'jcheminf']) await expect(journal(page, key)).toContainText('Comes with Scriptorium')
    await expect(dialog(page).locator('.journal-folder')).toContainText(path.join('config', 'journals'))
    expect(existsSync(path.join(own, 'chemical-science.toml'))).toBe(false)

    const add = async (name: string): Promise<void> => {
      await dialog(page).getByRole('tab', { name: 'An RSC journal' }).click()
      await dialog(page).locator('[name="rsc-name"]').fill(name)
      await dialog(page).getByRole('button', { name: 'Add', exact: true }).click()
    }
    await add('Chemical Science')
    await expect(journal(page, 'chemical-science')).toContainText('Royal Society of Chemistry · Added by you')
    expect(readFileSync(path.join(own, 'chemical-science.toml'), 'utf8')).toContain('Chemical Science')

    // made the paper's: one line of its scriptorium.toml. (A computer whose LaTeX cannot set the journal
    // says so on the row and does not offer it; there is then nothing more to check here.)
    const use = journal(page, 'chemical-science').getByRole('button', { name: 'Use for this paper' })
    if (await use.isEnabled()) {
      await use.click()
      await expect(journal(page, 'chemical-science').locator('.journal-name')).toContainText('this paper’s journal')
      expect(readFileSync(path.join(paper, 'scriptorium.toml'), 'utf8')).toMatch(/^journal = "chemical-science"$/m)
      // the paper sets no figure sizes of its own: the window says so, shows the journal's, and offers to write them
      const sizes = dialog(page).getByRole('group', { name: 'Figure sizes' })
      await expect(sizes).toContainText('Chemical Science is now this paper’s journal. The paper sets no figure sizes of its own')
      await expect(sizes.locator('tbody tr').first()).toHaveText(/A one-column figure\s*not set\s*8\.3 cm/)
      // nothing the backend wrote for the command line is shown beside it
      await expect(dialog(page)).not.toContainText('--figure-sizes')
      await shot(running, '84-journals-real')
      await sizes.getByRole('button', { name: 'Make the figures follow the journal' }).click()
      await expect(sizes).toHaveCount(0)
      await expect(dialog(page).locator('.journal-notes')).toContainText('Written into scriptorium.toml: A one-column figure 8.3 cm')
      const settings = readFileSync(path.join(paper, 'scriptorium.toml'), 'utf8')
      expect(settings).toMatch(/^\[journal_profile\]$/m)
      expect(settings).toMatch(/^figure\.single_column_cm = 8\.3$/m)
    }
    await shot(running, '85-journals-real-sized')

    // one of the author's own is removed: its row and its file
    await add('Dalton Transactions')
    await expect(journal(page, 'dalton-transactions')).toContainText('Added by you')
    expect(existsSync(path.join(own, 'dalton-transactions.toml'))).toBe(true)
    await journal(page, 'dalton-transactions').getByRole('button', { name: 'Remove…' }).click()
    await journal(page, 'dalton-transactions').getByRole('button', { name: 'Remove it' }).click()
    await expect(journal(page, 'dalton-transactions')).toHaveCount(0)
    expect(existsSync(path.join(own, 'dalton-transactions.toml'))).toBe(false)
    // and one that ships cannot be
    await expect(journal(page, 'jctc').getByRole('button', { name: 'Remove…' })).toHaveCount(0)

    await dialog(page).getByRole('tab', { name: 'A Springer Nature journal' }).click()
    await dialog(page).getByLabel('Journal name').fill('Journal of Molecular Modeling')
    await expect(dialog(page).getByLabel('Reference style')).toHaveValue('sn-basic')
    await dialog(page).getByLabel('Reference style').selectOption('sn-vancouver-num')
    await dialog(page).getByRole('button', { name: 'Add', exact: true }).click()
    await expect(journal(page, 'journal-of-molecular-modeling')).toBeVisible()
    expect(readFileSync(path.join(own, 'journal-of-molecular-modeling.toml'), 'utf8')).toContain('reference_style = "sn-vancouver-num"')

    // An ACS journal, from this computer's own achemso class (a LaTeX without the class says so instead).
    await dialog(page).getByRole('tab', { name: 'An ACS journal' }).click()
    const search = dialog(page).locator('[name="acs-search"]')
    await expect(search.or(dialog(page).locator('.journal-way .np-error'))).toBeVisible({ timeout: 60_000 })
    if (await search.isVisible()) {
      await search.fill('org lett')
      await dialog(page).getByRole('option', { name: /Org\. Lett\./ }).click()
      await expect(journal(page, 'orlef7')).toContainText('American Chemical Society · Added by you')
      expect(readFileSync(path.join(own, 'orlef7.toml'), 'utf8')).toMatch(/^code = "orlef7"$/m)
      // asked for again, it is there already and is not offered
      await dialog(page).getByRole('tab', { name: 'An ACS journal' }).click()
      await dialog(page).locator('[name="acs-search"]').fill('org lett')
      await expect(dialog(page).getByRole('option', { name: /Org\. Lett\./ })).toBeDisabled()
    }

    // A definition written by hand: checked, then copied into the author's own journals.
    const made = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-journal-'))
    const file = path.join(made, 'house-journal.toml')
    writeFileSync(file, 'extends = "rsc"\nname = "House Journal"\npublisher = "A House"\n\n[format]\nkind = "rsc"\n')
    const choose = (chosen: string): Promise<void> =>
      running.app.evaluate(({ dialog: d }, picked) => {
        d.showOpenDialog = (async () => ({ canceled: false, filePaths: [picked] })) as typeof d.showOpenDialog
      }, chosen)
    await choose(file)
    await dialog(page).getByRole('tab', { name: 'A definition file' }).click()
    await dialog(page).getByRole('button', { name: 'Choose a .toml file…' }).click()
    await expect(journal(page, 'house-journal')).toContainText('A House · Added by you')
    expect(readFileSync(path.join(own, 'house-journal.toml'), 'utf8')).toContain('name = "House Journal"')
    // ... and one that cannot be used is refused, with the reason, and nothing is kept
    const bad = path.join(made, 'no-format.toml')
    writeFileSync(bad, 'extends = "rsc"\nname = "No Format"\n')
    await choose(bad)
    await dialog(page).getByRole('tab', { name: 'A definition file' }).click()
    await dialog(page).getByRole('button', { name: 'Choose a .toml file…' }).click()
    await expect(dialog(page).locator('.journal-error')).toContainText('[format]')
    await expect(journal(page, 'no-format')).toHaveCount(0)
    expect(existsSync(path.join(own, 'no-format.toml'))).toBe(false)

    // A Quarto format extension in a folder of this computer (a made-up journal's: none is downloaded):
    // a copy is kept beside its definition.
    const ext = path.join(made, 'brought', '_extensions', 'madeup', 'jmadeup')
    mkdirSync(ext, { recursive: true })
    writeFileSync(
      path.join(ext, '_extension.yml'),
      [
        'title: Journal of Made-up Results', 'author: Nobody', 'version: 0.1.0', 'quarto-required: ">=1.4.0"', 'contributes:', '  formats:',
        '    pdf:', '      documentclass: jmadeup', '      pdf-engine: pdflatex', '      format-resources:', '        - jmadeup.cls', '',
      ].join('\n'),
    )
    writeFileSync(path.join(ext, 'jmadeup.cls'), '\\NeedsTeXFormat{LaTeX2e}\n\\ProvidesClass{jmadeup}\n\\LoadClass{article}\n')
    await dialog(page).getByRole('tab', { name: 'A Quarto journal format' }).click()
    await dialog(page).locator('[name="extension"]').fill(path.join(made, 'brought'))
    await dialog(page).getByRole('button', { name: 'Add', exact: true }).click()
    await expect(journal(page, 'jmadeup')).toContainText('Added by you', { timeout: 60_000 })
    await expect(dialog(page).getByRole('group', { name: 'Download the format' })).toHaveCount(0)
    expect(readFileSync(path.join(own, 'jmadeup.toml'), 'utf8')).toMatch(/^kind = "quarto"$/m)
    await shot(running, '86-journals-real-all-ways')
    // removed again, its definition and the kept copy of its extension both go
    await journal(page, 'jmadeup').getByRole('button', { name: 'Remove…' }).click()
    await journal(page, 'jmadeup').getByRole('button', { name: 'Remove it' }).click()
    await expect(journal(page, 'jmadeup')).toHaveCount(0)
    expect(readdirSync(own).filter((name) => name.includes('jmadeup'))).toEqual([])
  } finally {
    await quit(running)
  }
})

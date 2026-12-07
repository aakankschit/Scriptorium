import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { inPreview, launch, makePaper, menu, quit, setZotero, shot, zoteroRequests, type Running, type ZoteroState } from './helpers'

// Zotero here is always the stand-in (tests/fakezotero.py in the repository root, started by the helpers)
// or nothing at all: every item, key, library and collection below is made up, and no request reaches the
// Zotero of whoever is at this computer.

const person = (lastName: string, firstName: string) => ({ firstName, lastName })

/** Items in My Library. `smith:2021:J.Chem.` is a key Pandoc cannot read bare: it ends in a period. */
const JONES = {
  library: 'user', key: 'JONE2020', itemType: 'journalArticle', citationKey: 'jones2020', title: 'Stacking Gaussian processes for screening',
  creators: [person('Jones', 'Ada')], date: '2020', publicationTitle: 'Journal of Examples', DOI: '10.1000/example.jones', collections: [],
}
const PERIOD = {
  library: 'user', key: 'SMIT2021', itemType: 'journalArticle', citationKey: 'smith:2021:J.Chem.', title: 'Sampling reagents in pieces',
  creators: [person('Smith', 'Bea')], date: '2021', publicationTitle: 'Journal of Made-Up Chemistry', DOI: '10.1000/example.smith', collections: [],
}
/** Under the key the test paper already uses (smith2020, "Adaptive selection"), another work. */
const OTHER_SMITH = {
  library: 'user', key: 'OTHR2020', itemType: 'journalArticle', citationKey: 'smith2020', title: 'An unrelated survey of everything',
  creators: [person('Smith', 'Cal')], date: '2020', publicationTitle: 'Journal of Elsewhere', DOI: '10.1000/example.other', collections: [],
}
const BASE: ZoteroState = { mode: 'ok', version: '10.0.9', better_bibtex: '9.0.77', groups: [], items: [JONES, PERIOD], collections: [] }

const palette = (page: Page): Locator => page.getByRole('dialog', { name: 'Insert citation' })
// Every `menu(..., 'insert-citation')` that is followed by typing waits for the palette's input to have the keyboard first:
// the command and the window's focus arrive a few milliseconds after the call returns, and a key sent before lands in the editor.
const refsDialog = (page: Page): Locator => page.getByRole('dialog', { name: 'References and Zotero' })
const completion = (page: Page): Locator => page.locator('.cm-tooltip-autocomplete')
const bib = (paper: string): string => readFileSync(path.join(paper, 'references.bib'), 'utf8')
const manuscript = (paper: string): string => readFileSync(path.join(paper, 'manuscript.qmd'), 'utf8')

/** The stand-in was only read from: GETs, and Better BibTeX's api.ready and item.export. */
function expectOnlyReads(running: Running): void {
  const requests = zoteroRequests(running)
  for (const r of requests) {
    if (r.method === 'GET') {
      expect(r.path === '/connector/ping' || r.path.startsWith('/api/'), r.path).toBe(true)
      continue
    }
    expect(r.method, r.path).toBe('POST')
    expect(r.path).toBe('/better-bibtex/json-rpc')
    expect(['api.ready', 'item.export']).toContain(JSON.parse(r.body).method)
  }
}

/** CodeMirror takes no Enter in the first 75 ms after a completion list opens (so that one meant for a new
 * line is not taken for a choice): a test waits that out, as a person does without noticing. */
function settle(page: Page): Promise<void> {
  return page.waitForTimeout(150)
}

/** Put the cursor at the end of the manuscript, on a line of its own. */
async function endOfManuscript(page: Page): Promise<void> {
  await page.locator('.file-row', { hasText: 'manuscript.qmd' }).first().click()
  await expect(page.locator('.tab.active')).toContainText('manuscript.qmd')
  await page.locator('.cm-content').click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.type('\n')
}

async function waitForPreview(page: Page): Promise<void> {
  await expect(page.locator('.status-render')).toContainText('Preview rendered', { timeout: 60_000 })
}

/** The rendered preview's list of references, in lower case (the citation style sets titles' capitals its own way). */
function previewRefs(page: Page): Promise<string> {
  return inPreview<string>(page, '(document.querySelector("#refs")?.textContent ?? "").toLowerCase()').catch(() => '')
}

test.describe('references from Zotero', () => {
  let paper: string
  let running: Running
  let page: Page

  test.afterEach(async () => {
    if (running) await quit(running)
  })

  test('typing @ lists the paper’s keys; an unknown key is marked, a known one and a cross-reference are not', async () => {
    paper = makePaper()
    running = await launch(paper, undefined, { zotero: BASE })
    page = running.page
    await waitForPreview(page)
    await expect(page.locator('.status-refs')).toHaveText('1 reference')
    await endOfManuscript(page)

    // the list opens by itself after @, and accepting writes the key
    await page.keyboard.type('As @sm')
    await expect(completion(page)).toBeVisible()
    await expect(completion(page).locator('li').first()).toContainText('smith2020')
    await expect(completion(page).locator('li').last()).toContainText('Search Zotero for "sm"…')
    await shot(running, '80-cite-completion')
    await settle(page)
    await page.keyboard.press('Enter')
    await expect(completion(page)).toHaveCount(0)

    // typed in braces (the editor closes the brace itself): the choice takes the brace too, and is written bare
    await page.keyboard.type(' and @{sm')
    await expect(page.locator('.cm-activeLine')).toHaveText('As @smith2020 and @{sm}')
    await expect(completion(page).locator('li').first()).toContainText('smith2020')
    await settle(page)
    await page.keyboard.press('Enter')
    await expect(page.locator('.cm-activeLine')).toHaveText('As @smith2020 and @smith2020')
    await page.keyboard.type(' and @nobody2000 and @fig-x.')
    await page.keyboard.press('Escape')
    await expect(page.locator('.cm-activeLine')).toHaveText('As @smith2020 and @smith2020 and @nobody2000 and @fig-x.')

    // the unknown key is marked, the known one and the cross-reference are not; the status bar counts it
    await expect(page.locator('.cm-cite-unknown')).toHaveText(['@nobody2000'])
    await expect(page.locator('.status-refs')).toHaveText('1 reference · 1 not found')
    await expect(page.locator('.status-refs')).toHaveAttribute('data-tone', 'warn')
    await shot(running, '81-cite-unknown')

    // its hover says so, and offers to look in Zotero
    await page.locator('.cm-cite-unknown').hover()
    await expect(page.locator('.cm-cite-hover')).toContainText('nobody2000 is not in the paper’s references.')
    await expect(page.locator('.cm-cite-hover').getByRole('button', { name: 'Find in Zotero…' })).toBeVisible()
    await page.mouse.move(0, 0)

    // no list for an e-mail address, a cross-reference or inside a code cell
    await page.keyboard.type('\nWrite to ada@exa')
    await page.keyboard.type(' or see @fig-')
    await page.waitForTimeout(400)
    await expect(completion(page)).toHaveCount(0)
    await page.keyboard.type('scatter. Run `f(@sm')
    await page.waitForTimeout(400)
    await expect(completion(page)).toHaveCount(0)
    await page.keyboard.type(')` and $x@sm')
    await page.waitForTimeout(400)
    await expect(completion(page)).toHaveCount(0)
    await page.keyboard.type('$.\n\n```{python}\nx = @sm')
    await page.waitForTimeout(400)
    await expect(completion(page)).toHaveCount(0)
    await expect(page.locator('.cm-cite-unknown')).toHaveText(['@nobody2000'])
  })

  test('the palette adds a Zotero item the paper lacks, writes its key, and the preview shows the reference', async () => {
    paper = makePaper()
    running = await launch(paper, undefined, { zotero: BASE })
    page = running.page
    await waitForPreview(page)
    await endOfManuscript(page)
    await page.keyboard.type('Stacking helps')
    await menu(running.app, 'insert-citation')
    await expect(palette(page).locator('input')).toBeFocused()
    await expect(palette(page)).toBeVisible()
    await page.keyboard.type('stacking')
    const row = palette(page).locator('.cite-row[data-kind="zotero"]')
    await expect(row).toHaveCount(1)
    await expect(row).toContainText('Jones 2020')
    await expect(row).toContainText('Stacking Gaussian processes for screening')
    await expect(row).toContainText('Journal of Examples')
    await expect(row.locator('.cite-key')).toHaveText('jones2020')
    await shot(running, '82-cite-palette')
    await page.keyboard.press('Enter')
    await expect(palette(page)).toHaveCount(0)

    // the entry is in references.bib on disk, as Better BibTeX exported it, and the key is in the text
    await expect.poll(() => bib(paper)).toContain('@article{jones2020,')
    expect(bib(paper)).toContain('@article{smith2020,')
    await expect(page.locator('.cm-activeLine')).toHaveText('Stacking helps [@jones2020]')
    await expect(page.locator('.cm-cite-unknown')).toHaveCount(0)
    await expect(page.locator('.status-refs')).toHaveText('2 references')

    // one edit: undone in one step
    await page.keyboard.press('ControlOrMeta+Z')
    await expect(page.locator('.cm-activeLine')).toHaveText('Stacking helps')
    await page.keyboard.press('ControlOrMeta+Shift+Z')
    await expect(page.locator('.cm-activeLine')).toHaveText('Stacking helps [@jones2020]')

    await menu(running.app, 'save')
    await expect.poll(() => manuscript(paper)).toContain('Stacking helps [@jones2020]')
    await expect.poll(() => previewRefs(page), { timeout: 60_000 }).toContain('stacking gaussian processes for screening')
    expect(await inPreview<string>(page, 'document.body.textContent')).not.toContain('?@jones2020')
    expectOnlyReads(running)
  })

  test('a key that ends in a period is written in braces, and renders', async () => {
    paper = makePaper()
    running = await launch(paper, undefined, { zotero: BASE })
    page = running.page
    await waitForPreview(page)
    await endOfManuscript(page)
    await page.keyboard.type('Reagents were sampled')
    // References > Insert Citation… is on ⇧⌘C
    const item = await running.app.evaluate(({ Menu }) => {
      const found = Menu.getApplicationMenu()?.items.find((m) => m.label === 'References')?.submenu?.items.find((m) => m.label === 'Insert Citation…')
      return found ? { accelerator: found.accelerator } : null
    })
    expect(item).toEqual({ accelerator: 'CmdOrCtrl+Shift+C' })
    await menu(running.app, 'insert-citation')
    await expect(palette(page).locator('input')).toBeFocused()
    await expect(palette(page)).toBeVisible()
    await page.keyboard.type('sampling reagents')
    await expect(palette(page).locator('.cite-row[data-kind="zotero"] .cite-key')).toHaveText('smith:2021:J.Chem.')
    await page.keyboard.press('Enter')
    await expect(page.locator('.cm-activeLine')).toHaveText('Reagents were sampled [@{smith:2021:J.Chem.}]')
    // coloured as a citation, the braces and the final period with it
    await expect(page.locator('.cm-activeLine .cm-cite')).toHaveText(['@{smith:2021:J.Chem.}'])
    await expect.poll(() => bib(paper)).toContain('@article{smith:2021:J.Chem.,')
    await expect(page.locator('.cm-cite-unknown')).toHaveCount(0)
    await menu(running.app, 'save')
    await expect.poll(() => previewRefs(page), { timeout: 60_000 }).toContain('sampling reagents in pieces')
    expect(await inPreview<string>(page, 'document.body.textContent')).not.toContain('?@smith:2021')
    expectOnlyReads(running)
  })

  test('references.bib with unsaved edits is saved first: after an add it has both, and no conflict is shown', async () => {
    paper = makePaper()
    running = await launch(paper, undefined, { zotero: BASE })
    page = running.page
    await waitForPreview(page)
    await page.locator('.file-row', { hasText: 'references.bib' }).click()
    await expect(page.locator('.tab.active')).toContainText('references.bib')
    await page.locator('.cm-content').click()
    await page.keyboard.press('ControlOrMeta+End')
    await page.keyboard.type('\n% A note typed here and not saved.\n')
    await expect(page.locator('.tab-close.dirty')).toHaveCount(1)

    await endOfManuscript(page)
    await page.keyboard.type('Stacking helps')
    await menu(running.app, 'insert-citation')
    await expect(palette(page).locator('input')).toBeFocused()
    await page.keyboard.type('stacking')
    await expect(palette(page).locator('.cite-row[data-kind="zotero"]')).toHaveCount(1)
    await page.keyboard.press('Enter')
    await expect(palette(page)).toHaveCount(0)
    await expect(page.locator('.cm-activeLine')).toHaveText('Stacking helps [@jones2020]')

    // on disk: the edit, then the new entry after it
    const text = bib(paper)
    expect(text).toContain('% A note typed here and not saved.')
    expect(text.indexOf('% A note typed here')).toBeLessThan(text.indexOf('@article{jones2020,'))
    // in the window: the buffer has both, is not taken for edited, and nothing asks which version to keep
    await page.locator('.tab', { hasText: 'references.bib' }).click()
    await expect(page.locator('.cm-content')).toContainText('% A note typed here and not saved.')
    await expect(page.locator('.cm-content')).toContainText('@article{jones2020,')
    await expect(page.getByText('This file changed on disk while you were editing it.')).toHaveCount(0)
    await page.waitForTimeout(1000) // the watcher's word comes later, and must find nothing new
    await expect(page.getByText('This file changed on disk while you were editing it.')).toHaveCount(0)
    await expect(page.locator('.tab', { hasText: 'references.bib' }).locator('.tab-close.dirty')).toHaveCount(0)
    expectOnlyReads(running)
  })

  test('with Zotero closed, the palette still offers and inserts the paper’s references and says Zotero is not open', async () => {
    paper = makePaper()
    running = await launch(paper) // nothing answers where the backend looks for Zotero
    page = running.page
    await waitForPreview(page)
    await endOfManuscript(page)
    await page.keyboard.type('Selection adapts')
    await menu(running.app, 'insert-citation')
    await expect(palette(page).locator('input')).toBeFocused()
    await expect(palette(page)).toBeVisible()
    await expect(palette(page).locator('.cite-zotero')).toContainText('Zotero is not open.')
    await expect(palette(page).getByRole('button', { name: 'Try again' })).toBeVisible()
    await page.keyboard.type('adaptive')
    await expect(palette(page).locator('.cite-row')).toHaveCount(1)
    await expect(palette(page).locator('.cite-row[data-kind="paper"] .cite-key')).toHaveText('smith2020')
    await shot(running, '83-cite-zotero-closed')
    await page.keyboard.press('Enter')
    await expect(palette(page)).toHaveCount(0)
    await expect(page.locator('.cm-activeLine')).toHaveText('Selection adapts [@smith2020]')
    // everything else as before: no toast about Zotero
    await expect(page.locator('.status-notice')).toHaveCount(0)

    // over a file that is not Markdown or Quarto, the palette does not open, and the window says why
    await page.locator('.file-row', { hasText: 'references.bib' }).click()
    await expect(page.locator('.tab.active')).toContainText('references.bib')
    await menu(running.app, 'insert-citation')
    await expect(page.locator('.status-notice')).toContainText('Citations go in a Markdown or Quarto file.')
    await expect(palette(page)).toHaveCount(0)
  })

  test('the dialog links a library and a collection, and Refresh brings the entries up to date', async () => {
    paper = makePaper()
    // the paper has an entry Zotero now has changed (same DOI, a new volume), and one written by hand
    writeFileSync(
      path.join(paper, 'references.bib'),
      bib(paper) +
        '\n@article{lee2019,\n  title = {Gaussian processes for screening},\n  author = {Lee, Kim},\n  journal = {Journal of Tests},\n  volume = {1},\n  doi = {10.1000/example.lee},\n  year = {2019}\n}\n' +
        '\n@misc{mine2000, title = {My own notes, which are not in Zotero}, year = {2000}}\n',
    )
    const lee = {
      library: 'user', key: 'LEEE2019', itemType: 'journalArticle', citationKey: 'lee2019', title: 'Gaussian processes for screening',
      creators: [person('Lee', 'Kim')], date: '2019', publicationTitle: 'Journal of Tests', volume: '2', DOI: '10.1000/example.lee', collections: [],
    }
    const kim = {
      library: 'user', key: 'KIMM2022', itemType: 'journalArticle', citationKey: 'kim2022', title: 'Collections of made-up reagents',
      creators: [person('Kim', 'Dee')], date: '2022', publicationTitle: 'Journal of Examples', DOI: '10.1000/example.kim', collections: ['PAPRAAAA'],
    }
    const state: ZoteroState = {
      ...BASE,
      groups: [{ id: 111111, name: 'Made-up Lab' }],
      items: [JONES, lee, kim],
      collections: [
        { library: 'user', key: 'PAPRAAAA', name: 'This paper', parent: null },
        { library: 'user', key: 'PAPRBBBB', name: 'Drafts', parent: 'PAPRAAAA' },
      ],
    }
    running = await launch(paper, undefined, { zotero: state })
    page = running.page
    await waitForPreview(page)
    await expect(page.locator('.status-refs')).toHaveText('3 references')
    await page.locator('.status-refs').click()
    const dialog = refsDialog(page)
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText('references.bib')
    await expect(dialog).toContainText('Zotero 10.0.9 is open, with Better BibTeX 9.0.77.')
    await expect(dialog.locator('#refs-library option')).toHaveText(['Not linked', 'My Library', 'Made-up Lab'])
    await expect(dialog).toContainText('turn that export off in Zotero')

    await dialog.locator('#refs-library').selectOption('user')
    await expect.poll(() => readFileSync(path.join(paper, 'scriptorium.toml'), 'utf8')).toContain('library = "user"')
    await expect(dialog.locator('#refs-collection option')).toHaveText(['No collection', 'This paper (1)', 'Drafts (0)'])
    // a sub-collection is set in under its parent
    expect(await dialog.locator('#refs-collection option').nth(2).textContent()).toBe('\u2003Drafts (0)')
    await dialog.locator('#refs-collection').selectOption('PAPRAAAA')
    await expect.poll(() => readFileSync(path.join(paper, 'scriptorium.toml'), 'utf8')).toContain('collection = "PAPRAAAA"')
    const toml = readFileSync(path.join(paper, 'scriptorium.toml'), 'utf8')
    expect(toml).toContain('[zotero]')
    expect(toml).toContain('root = "manuscript.qmd"')
    await shot(running, '84-references-dialog')

    await dialog.getByRole('button', { name: 'Refresh from Zotero' }).click()
    await expect(dialog.locator('.refs-sentence')).toHaveText('references.bib: 1 updated, 1 added, 0 unchanged.')
    await expect(dialog).toContainText('Zotero does not have these keys, left as they are: smith2020, mine2000.')
    const text = bib(paper)
    // the changed entry is Zotero's now; the hand-written one is as it was; the collection's item is added
    expect(text).toMatch(/@article\{lee2019,[^@]*volume = \{2\}/)
    expect(text).not.toMatch(/@article\{lee2019,[^@]*volume = \{1\}/)
    expect(text).toContain('@misc{mine2000, title = {My own notes, which are not in Zotero}, year = {2000}}')
    expect(text).toContain('@article{kim2022,')
    expect(text).toContain('@article{smith2020,\n  author = {Smith, Ada},')
    await expect(page.locator('.status-refs')).toHaveText('4 references')
    await shot(running, '85-references-refreshed')

    // unlinking clears the table's keys
    await dialog.getByRole('button', { name: 'Unlink' }).click()
    await expect.poll(() => readFileSync(path.join(paper, 'scriptorium.toml'), 'utf8')).not.toContain('library =')
    expectOnlyReads(running)
  })

  test('a key the paper already uses for another work: the palette shows the conflict and writes nothing', async () => {
    paper = makePaper()
    running = await launch(paper, undefined, { zotero: { ...BASE, items: [JONES, PERIOD, OTHER_SMITH] } })
    page = running.page
    await waitForPreview(page)
    const before = bib(paper)
    await endOfManuscript(page)
    await page.keyboard.type('A survey')
    await menu(running.app, 'insert-citation')
    await expect(palette(page).locator('input')).toBeFocused()
    await page.keyboard.type('unrelated survey')
    const row = palette(page).locator('.cite-row[data-kind="zotero"]')
    await expect(row.locator('.cite-key')).toHaveText('smith2020')
    await page.keyboard.press('Enter')
    await expect(palette(page).locator('.cite-errors')).toContainText('smith2020')
    await expect(palette(page)).toBeVisible()
    await shot(running, '86-cite-conflict')
    expect(bib(paper)).toBe(before)
    await page.keyboard.press('Escape')
    await expect(palette(page)).toHaveCount(0)
    await expect(page.locator('.cm-activeLine')).toHaveText('A survey')

    // picked with an item that can be added: that one goes in, the conflict is said, and the palette keeps the keyboard
    await menu(running.app, 'insert-citation')
    await expect(palette(page).locator('input')).toBeFocused()
    await page.keyboard.type('unrelated survey')
    await expect(row).toHaveCount(1)
    await page.keyboard.press('Tab')
    await palette(page).locator('input').fill('stacking')
    await expect(palette(page).locator('.cite-row[data-kind="zotero"]')).toHaveCount(1)
    await page.keyboard.press('Tab')
    await expect(palette(page).locator('.cite-chip')).toHaveCount(2)
    await page.keyboard.press('Enter')
    await expect(palette(page).locator('.cite-errors')).toContainText('smith2020')
    await expect(page.locator('.cm-activeLine')).toHaveText('A survey [@jones2020]')
    expect(bib(paper)).toContain('@article{jones2020,')
    expect(bib(paper).split('@article{smith2020,').length).toBe(2)
    // what went in is spent: only the conflict is still picked, and typing goes to the search box, not the text
    await expect(palette(page).locator('.cite-chip')).toHaveText(['smith2020'])
    await page.keyboard.type('x')
    await expect(palette(page).locator('input')).toHaveValue('stackingx')
    await page.keyboard.press('Escape')
    await expect(palette(page)).toHaveCount(0)
    await expect(page.locator('.cm-activeLine')).toHaveText('A survey [@jones2020]')
    expectOnlyReads(running)
  })

  test('the list’s Zotero row and the hover’s Find in Zotero replace what was typed; the hover says what a key is', async () => {
    paper = makePaper()
    running = await launch(paper, undefined, { zotero: BASE })
    page = running.page
    await waitForPreview(page)
    await endOfManuscript(page)

    // in brackets the editor closed itself: the palette's choice replaces the typed key, and adds no brackets
    await page.keyboard.type('Stacking helps [@stack')
    await expect(page.locator('.cm-activeLine')).toHaveText('Stacking helps [@stack]')
    await expect(completion(page).locator('li')).toHaveText(['Search Zotero for "stack"…'])
    await settle(page)
    await page.keyboard.press('Enter')
    await expect(palette(page)).toBeVisible()
    await expect(palette(page).locator('input')).toHaveValue('stack')
    await expect(palette(page).locator('.cite-row[data-kind="zotero"] .cite-key')).toHaveText('jones2020')
    await page.keyboard.press('Enter')
    await expect(palette(page)).toHaveCount(0)
    await expect(page.locator('.cm-activeLine')).toHaveText('Stacking helps [@jones2020]')

    // a key in braces: no stray brace is left
    await page.keyboard.press('End')
    await page.keyboard.type(' and @{sampl')
    await expect(page.locator('.cm-activeLine')).toHaveText('Stacking helps [@jones2020] and @{sampl}')
    await expect(completion(page).locator('li').last()).toContainText('Search Zotero for "sampl"…')
    await settle(page)
    await page.keyboard.press('ArrowUp') // the last row, whatever is above it
    await page.keyboard.press('Enter')
    await expect(palette(page).locator('.cite-row[data-kind="zotero"] .cite-key')).toHaveText('smith:2021:J.Chem.')
    await page.keyboard.press('Enter')
    await expect(page.locator('.cm-activeLine')).toHaveText('Stacking helps [@jones2020] and @{smith:2021:J.Chem.}')

    // a key the paper lacks: the hover's button finds it and replaces just that key
    await page.keyboard.type(', as @nobody2000 said.')
    await page.keyboard.press('Escape')
    await page.locator('.cm-cite-unknown').hover()
    await page.locator('.cm-cite-hover').getByRole('button', { name: 'Find in Zotero…' }).click()
    await expect(palette(page).locator('input')).toHaveValue('nobody2000')
    await palette(page).locator('input').fill('jones')
    await expect(palette(page).locator('.cite-row[data-kind="paper"] .cite-key')).toHaveText('jones2020')
    await page.keyboard.press('Enter')
    await expect(page.locator('.cm-activeLine')).toHaveText('Stacking helps [@jones2020] and @{smith:2021:J.Chem.}, as @jones2020 said.')
    await expect(page.locator('.cm-cite-unknown')).toHaveCount(0)

    // the hover over a known key says what it is; over one in the wrong case, how the file spells it
    await page.mouse.move(0, 0)
    await page.locator('.cm-activeLine .cm-cite', { hasText: '@jones2020' }).first().hover()
    await expect(page.locator('.cm-cite-hover')).toContainText('Jones 2020')
    await expect(page.locator('.cm-cite-hover')).toContainText('Journal of Examples')
    await page.mouse.move(0, 0)
    await page.keyboard.type(' Also @Jones2020.')
    await page.keyboard.press('Escape')
    await expect(page.locator('.cm-cite-unknown')).toHaveText(['@Jones2020'])
    await page.locator('.cm-cite-unknown').hover()
    await expect(page.locator('.cm-cite-hover')).toContainText('The paper’s references spell this key jones2020.')
    await shot(running, '87-cite-case')
    expectOnlyReads(running)
  })

  test('the stand-in for Zotero is only ever read from', async () => {
    paper = makePaper()
    running = await launch(paper, undefined, { zotero: BASE })
    page = running.page
    await waitForPreview(page)
    await endOfManuscript(page)
    // a search, two adds by Enter and Tab, a link, a refresh: everything the window asks of Zotero
    await menu(running.app, 'insert-citation')
    await expect(palette(page).locator('input')).toBeFocused()
    await page.keyboard.type('2021')
    await expect(palette(page).locator('.cite-row[data-kind="zotero"]')).toHaveCount(1)
    await page.keyboard.press('Tab')
    await expect(palette(page).locator('.cite-chip')).toHaveCount(1)
    await palette(page).locator('input').fill('jones')
    await expect(palette(page).locator('.cite-row[data-kind="zotero"]')).toHaveCount(1)
    await page.keyboard.press('Tab')
    await page.keyboard.press('Enter')
    await expect(palette(page)).toHaveCount(0)
    // in the order picked, as one citation
    await expect(page.locator('.cm-activeLine')).toHaveText('[@{smith:2021:J.Chem.}; @jones2020]')
    setZotero(running, { ...BASE, items: [{ ...JONES, title: 'Stacking Gaussian processes for screening, revised' }, PERIOD] })
    await menu(running.app, 'refresh-references')
    await expect(refsDialog(page).locator('.refs-sentence')).toHaveText('references.bib: 1 updated, 0 added, 1 unchanged.')
    await refsDialog(page).locator('#refs-library').selectOption('user')
    await expect.poll(() => readFileSync(path.join(paper, 'scriptorium.toml'), 'utf8')).toContain('library = "user"')
    const requests = zoteroRequests(running)
    expect(requests.length).toBeGreaterThan(5)
    expect(requests.some((r) => r.method === 'POST' && JSON.parse(r.body).method === 'item.export')).toBe(true)
    expectOnlyReads(running)
  })
})

import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { launch, makeConda, makePaper, menu, quit, shot, type Running } from './helpers'

// Papers are made in temporary folders, by the real `scriptorium new` from this checkout's template,
// with the step that builds the uv environment left out (it downloads packages). The conda
// environments offered are stand-ins (tests/standins.py).

const dialog = (page: Page): Locator => page.getByRole('dialog', { name: 'New paper' })
const field = (page: Page, name: string): Locator => dialog(page).locator(`[name="${name}"]`)
const tree = (page: Page): Locator => dialog(page).locator('.np-tree-row .np-tree-name')
const template = (page: Page, name: string | RegExp): Locator => dialog(page).getByRole('radio', { name })

test.describe('a new paper', () => {
  let parent: string
  let running: Running
  let page: Page

  test.beforeEach(async () => {
    parent = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-new-'))
    const conda = makeConda(path.join(mkdtempSync(path.join(os.tmpdir(), 'scriptorium-conda-')), 'miniforge'), { 'paper-env': ['matplotlib'] })
    running = await launch(null, undefined, { conda })
    page = running.page
    await page.getByRole('button', { name: 'New Paper…' }).click()
    await expect(dialog(page)).toBeVisible()
    await expect(field(page, 'title')).toBeVisible({ timeout: 30_000 })
  })

  test.afterEach(async () => {
    await quit(running)
  })

  test('is made from the window: the tree follows the choices, and the paper opens', async () => {
    // the templates come from the backend: the generic preprint first, then one for each journal it knows
    await expect(template(page, /Generic preprint/)).toHaveAttribute('aria-checked', 'true')
    await expect(template(page, /^Royal Society of Chemistry$/)).toBeVisible()
    await expect(template(page, /^American Chemical Society$/)).toBeVisible()
    // a journal goes by its short name, with its full name and publisher under it
    await expect(template(page, /^J\. Chem\. Theory Comput\./)).toContainText('Journal of Chemical Theory and Computation · American Chemical Society')

    await expect(field(page, 'author_name')).toHaveValue('Test Author')
    await expect(field(page, 'author_email')).toHaveValue('test@example.org')
    await field(page, 'title').fill('Adaptive selection in ultralarge libraries')
    await expect(field(page, 'folder')).toHaveValue('adaptive-selection-in-ultralarge-libraries')
    await field(page, 'parent').fill(parent)
    await expect(dialog(page)).toContainText('/adaptive-selection-in-ultralarge-libraries')

    // what will be made, as the template lays it out
    await expect(tree(page).filter({ hasText: /^manuscript\.qmd$/ })).toBeVisible({ timeout: 30_000 })
    await expect(dialog(page).locator('.np-tree-root')).toHaveText('adaptive-selection-in-ultralarge-libraries/')
    for (const name of ['sections/', '_introduction.qmd', '_results.qmd', 'code/', 'figlib.py', 'data/', 'SI.qmd', '.gitattributes', 'scriptorium.toml', '.git/', '.venv/']) {
      await expect(tree(page).filter({ hasText: new RegExp('^' + name.replace(/[./]/g, '\\$&') + '$') })).toHaveCount(1)
    }
    await shot(running, '60-new-paper')

    // it changes with the choices
    await dialog(page).getByLabel('A Supporting Information document').uncheck()
    await expect(tree(page).filter({ hasText: /^SI\.qmd$/ })).toHaveCount(0)
    await template(page, /^Royal Society of Chemistry$/).click()
    await expect(tree(page).filter({ hasText: /^royal-society-of-chemistry\.csl$/ })).toHaveCount(1)
    await dialog(page).getByLabel(/Keep figure exports/).uncheck()
    await expect(tree(page).filter({ hasText: /^\.gitattributes$/ })).toHaveCount(0)
    // building the environment downloads packages: left for later here, and the tree says so by leaving .venv out
    await dialog(page).getByLabel(/^Build it now/).uncheck()
    await expect(tree(page).filter({ hasText: /^\.venv\/$/ })).toHaveCount(0)

    await field(page, 'affiliation').fill('Department of Tests, Example University')
    await dialog(page).getByRole('button', { name: 'Create', exact: true }).click()

    // the paper opens in this window, with its files and sections
    const made = path.join(parent, 'adaptive-selection-in-ultralarge-libraries')
    await expect(page.locator('.titlebar-title')).toHaveText('adaptive-selection-in-ultralarge-libraries', { timeout: 60_000 })
    await expect(dialog(page)).toHaveCount(0)
    await expect(page.locator('.file-row .file-name').filter({ hasText: /^manuscript\.qmd$/ })).toBeVisible()
    await expect(page.locator('.file-row .file-name').filter({ hasText: /^_introduction\.qmd$/ })).toBeVisible()
    await expect(page.locator('.file-row .file-name').filter({ hasText: /^SI\.qmd$/ })).toHaveCount(0)
    await expect(page.locator('.outline-row').first()).toBeVisible()
    // its Python is the .venv uv will build, which is not there yet: said, with the way to build it
    await expect(page.locator('.status-env')).toHaveText(/^Python · \.venv \(uv\) · not made yet$/, { timeout: 30_000 })
    await shot(running, '61-new-paper-open')

    // on disk: what was asked for, and a first commit
    expect(readFileSync(path.join(made, 'scriptorium.toml'), 'utf8')).toContain('journal = "rsc"')
    expect(readFileSync(path.join(made, 'manuscript.qmd'), 'utf8')).toContain('Adaptive selection in ultralarge libraries')
    // the author is git's (in a test, the tests' own identity), with the affiliation typed here
    const authors = readFileSync(path.join(made, '_authors.yml'), 'utf8')
    expect(authors).toContain('Test Author')
    expect(authors).toContain('Department of Tests, Example University')
    expect(existsSync(path.join(made, 'SI.qmd'))).toBe(false)
    expect(existsSync(path.join(made, '.gitattributes'))).toBe(false)
    expect(existsSync(path.join(made, '.venv'))).toBe(false)
    expect(execFileSync('git', ['log', '--oneline'], { cwd: made, encoding: 'utf8' }).trim().split('\n')).toHaveLength(1)
  })

  test('a folder with things in it is refused beside the field; a conda environment can be the paper’s Python', async () => {
    mkdirSync(path.join(parent, 'taken'))
    writeFileSync(path.join(parent, 'taken', 'notes.txt'), 'mine\n')
    await field(page, 'parent').fill(parent)
    // Create with nothing filled in says what is missing, beside each field
    await dialog(page).getByRole('button', { name: 'Create', exact: true }).click()
    await expect(dialog(page)).toContainText('Give the paper a working title.')
    await expect(dialog(page)).toContainText('Something above needs changing first.')

    await field(page, 'title').fill('Taken')
    await expect(field(page, 'folder')).toHaveValue('taken')
    const problem = dialog(page).locator('.np-error', { hasText: 'taken already exists there and has things in it.' })
    await expect(problem).toBeVisible()
    await dialog(page).getByRole('button', { name: 'Create', exact: true }).click()
    await expect(problem).toBeVisible()
    await expect(page.locator('.titlebar-title')).toHaveText('Scriptorium')
    expect(readFileSync(path.join(parent, 'taken', 'notes.txt'), 'utf8')).toBe('mine\n')
    await shot(running, '62-new-paper-taken')

    // another name: the title no longer changes it
    await field(page, 'folder').fill('fresh-paper')
    await expect(problem).toHaveCount(0)
    await field(page, 'title').fill('A fresh paper')
    await expect(field(page, 'folder')).toHaveValue('fresh-paper')

    // the conda environments of this Mac (here, the stand-in's) are offered by name
    await dialog(page).getByLabel(/A conda environment on this Mac/).check()
    await expect(field(page, 'conda')).toHaveValue('conda:paper-env')
    await expect(field(page, 'conda').locator('option')).toHaveText([/^paper-env \(Python 3\.11\)$/])
    await expect(tree(page).filter({ hasText: /^\.venv\/$/ })).toHaveCount(0)
    await dialog(page).getByRole('button', { name: 'Create', exact: true }).click()
    await expect(page.locator('.titlebar-title')).toHaveText('fresh-paper', { timeout: 60_000 })
    expect(readFileSync(path.join(parent, 'fresh-paper', 'scriptorium.toml'), 'utf8')).toContain('python = "conda:paper-env"')
    await expect(page.locator('.status-env')).toHaveText(/conda paper-env/, { timeout: 30_000 })
    // the setting is part of the first commit: nothing is left changed
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: path.join(parent, 'fresh-paper'), encoding: 'utf8' })).toBe('')
  })

  test('a folder that cannot be written in is said before anything is run', async () => {
    const locked = path.join(parent, 'locked')
    mkdirSync(locked)
    chmodSync(locked, 0o555)
    try {
      await field(page, 'parent').fill(locked)
      await field(page, 'title').fill('Nowhere to go')
      await expect(dialog(page).locator('.np-error', { hasText: `You are not allowed to make a folder in ${locked}.` })).toBeVisible()
    } finally {
      chmodSync(locked, 0o755)
    }
  })

  test('a journal the author added is a template too: the paper is laid out for its publisher, then made the journal’s', async () => {
    // the window asks the backend each time it opens: close it, add a journal as Journals… does (a file
    // in the settings folder, which in a test is the test's own), and open it again
    await page.keyboard.press('Escape')
    await expect(dialog(page)).toHaveCount(0)
    const journals = path.join(running.google, 'config', 'journals')
    mkdirSync(journals, { recursive: true })
    writeFileSync(
      path.join(journals, 'chemical-science.toml'),
      'extends = "rsc"\nname = "Chemical Science"\nshort_name = "Chem. Sci."\npublisher = "Royal Society of Chemistry"\nchecked = false\n\n' +
        '[format]\nkind = "rsc"\nmanuscript_types = ["article"]\nnumber_sections = true\n',
    )
    await page.getByRole('button', { name: 'New Paper…' }).click()
    const mine = template(page, /^Chem\. Sci\./)
    await expect(mine).toContainText('Chemical Science · Royal Society of Chemistry · Added by you', { timeout: 30_000 })
    await mine.click()
    await field(page, 'title').fill('In a journal of my own')
    await field(page, 'parent').fill(parent)
    // laid out as its publisher's papers are
    await expect(tree(page).filter({ hasText: /^royal-society-of-chemistry\.csl$/ })).toHaveCount(1, { timeout: 30_000 })
    await dialog(page).getByLabel(/^Build it now/).uncheck()
    await shot(running, '64-new-paper-own-journal')
    await dialog(page).getByRole('button', { name: 'Create', exact: true }).click()

    const made = path.join(parent, 'in-a-journal-of-my-own')
    await expect(page.locator('.titlebar-title')).toHaveText('in-a-journal-of-my-own', { timeout: 60_000 })
    expect(readFileSync(path.join(made, 'scriptorium.toml'), 'utf8')).toContain('journal = "chemical-science"')
    expect(existsSync(path.join(made, 'royal-society-of-chemistry.csl'))).toBe(true)
    // the journal is part of the first commit: nothing is left changed
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: made, encoding: 'utf8' })).toBe('')
  })
})

test('a failure leaves the window open with what was printed and what was and was not made', async () => {
  // a backend that asks the real one everything, but whose `new` writes one file and then gives up
  const data = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-data-'))
  const parent = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-new-'))
  const failing = path.join(data, 'failing-backend')
  writeFileSync(
    failing,
    '#!/bin/sh\nif [ "$1" = "new" ] && [ "$2" != "--describe" ] && [ "$3" != "--tree" ]; then\n' +
      '  mkdir -p "$2" && echo half > "$2/README.md"\n  echo "wrote the first file"\n  echo "error: the template could not be read" >&2\n  exit 3\nfi\nexec scriptorium "$@"\n',
  )
  chmodSync(failing, 0o755)
  writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ backendCommand: failing }))
  const running = await launch(null, data)
  try {
    const page = running.page
    await page.getByRole('button', { name: 'New Paper…' }).click()
    await field(page, 'title').fill('Half made')
    await field(page, 'parent').fill(parent)
    await dialog(page).getByLabel(/^Decide later/).check()
    await dialog(page).getByRole('button', { name: 'Create', exact: true }).click()
    const failure = dialog(page).locator('.np-failure')
    await expect(failure).toContainText('scriptorium new stopped with an error (exit 3).', { timeout: 60_000 })
    await expect(failure).toContainText('The folder was made, but the paper’s files are not all there.')
    await expect(failure).toContainText('Nothing was committed.')
    await expect(failure).toContainText('To try again with the same name, move that folder away first.')
    const log = dialog(page).locator('.np-log')
    await expect(log).toContainText(`$ scriptorium new ${path.join(parent, 'half-made')} --defaults`)
    await expect(log).toContainText('error: the template could not be read')
    await shot(running, '63-new-paper-failed')
    // no paper was opened, and the fields are as they were to go back to
    await expect(page.locator('.titlebar-title')).toHaveText('Scriptorium')
    await dialog(page).getByRole('button', { name: 'Back to the Fields' }).click()
    await expect(field(page, 'title')).toHaveValue('Half made')
    await expect(dialog(page).locator('.np-error', { hasText: 'half-made already exists there and has things in it.' })).toBeVisible()
  } finally {
    await quit(running)
  }
})

// The one check here that builds a real environment, run only when asked for (SCRIPTORIUM_REAL_UV=1): uv
// downloads the template's packages into the new paper's own .venv, in a temporary folder, which takes a
// minute or two. Then the whole of a first session: the paper opens, its preview renders through Jupyter
// with that environment, and its example figure's cell runs alone.
test('with the real uv: Build it now makes the paper’s environment, and its example figure is drawn', async () => {
  test.skip(!process.env.SCRIPTORIUM_REAL_UV, 'set SCRIPTORIUM_REAL_UV=1 to build a new paper’s environment with uv (it downloads packages)')
  test.setTimeout(900_000)
  const parent = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-new-'))
  const running = await launch(null)
  try {
    const page = running.page
    await page.getByRole('button', { name: 'New Paper…' }).click()
    await expect(field(page, 'title')).toBeVisible({ timeout: 30_000 })
    await field(page, 'title').fill('A first paper')
    await field(page, 'parent').fill(parent)
    await expect(dialog(page).getByLabel(/^Build it now/)).toBeChecked()
    await expect(tree(page).filter({ hasText: /^\.venv\/$/ })).toHaveCount(1, { timeout: 30_000 })
    await dialog(page).getByRole('button', { name: 'Create', exact: true }).click()

    const made = path.join(parent, 'a-first-paper')
    await expect(page.locator('.titlebar-title')).toHaveText('a-first-paper', { timeout: 600_000 })
    expect(existsSync(path.join(made, '.venv', 'bin', 'python'))).toBe(true)
    // the environment is the paper's own, and has what the paper needs
    await expect(page.locator('.status-env')).toHaveText(/^Python 3\.\d+ · \.venv \(uv\)$/, { timeout: 60_000 })
    await expect(page.locator('.status-env')).toHaveAttribute('data-tone', 'ok', { timeout: 60_000 })
    // the preview runs the example figure's cell through Jupyter
    await expect(page.locator('.status-render')).toContainText('Preview rendered', { timeout: 300_000 })
    await shot(running, '65-new-paper-built')
    // and the cell runs alone
    await page.locator('.file-row', { hasText: '_results.qmd' }).click()
    await page.locator('.cm-run-button[data-label="fig-example"]').click()
    const out = page.locator('.cm-fig-out[data-label="fig-example"]')
    await expect(out).toHaveAttribute('data-status', 'ok', { timeout: 120_000 })
    expect(await out.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(200)
    await shot(running, '66-new-paper-figure')
    // nothing about the new paper's setup needs fixing
    await menu(running.app, 'show-checks')
    await expect(page.getByRole('dialog', { name: 'The paper’s setup' })).toContainText('Nothing needs fixing.', { timeout: 60_000 })
  } finally {
    await quit(running)
  }
})

test('with a paper open, File › New Paper… offers the window too', async () => {
  const running = await launch(makePaper())
  try {
    const page = running.page
    await expect(page.locator('.titlebar-title')).toHaveText('test-paper', { timeout: 30_000 })
    await menu(running.app, 'new-paper')
    await expect(dialog(page)).toBeVisible()
    await expect(field(page, 'title')).toBeVisible({ timeout: 30_000 })
    await page.keyboard.press('Escape')
    await expect(dialog(page)).toHaveCount(0)
  } finally {
    await quit(running)
  }
})

test('creates a paper directly in the empty folder already open in the window', async () => {
  const folder = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'scriptorium-in-place-')))
  writeFileSync(path.join(folder, '.DS_Store'), '')
  const running = await launch(folder)
  try {
    const page = running.page
    await expect(page.locator('.empty').first()).toContainText('This folder has no paper yet.')
    await page.getByRole('button', { name: 'New Paper in This Folder…' }).click()
    await expect(field(page, 'parent')).toHaveValue(folder, { timeout: 30_000 })
    await expect(dialog(page).getByLabel('Put files straight into this folder')).toBeChecked()
    await expect(field(page, 'folder')).toHaveCount(0)
    await expect(dialog(page).locator('.np-tree-root')).toHaveText(`${path.basename(folder)}/`)
    const conflict = dialog(page).getByRole('alert').filter({ hasText: 'This folder already has things in it.' })
    await field(page, 'parent').fill(path.dirname(folder))
    await expect(conflict).toBeVisible()
    await field(page, 'parent').fill(`${folder}/`)
    await expect(conflict).toHaveCount(0)
    await field(page, 'title').fill('My working title')
    await dialog(page).getByLabel(/^Decide later/).check()
    await dialog(page).getByRole('button', { name: 'Create', exact: true }).click()

    await expect(page.locator('.tab.active')).toContainText('manuscript.qmd', { timeout: 60_000 })
    await expect(page.locator('.cm-content')).toContainText('My working title')
    expect(readFileSync(path.join(folder, 'manuscript.qmd'), 'utf8')).toContain('My working title')
    expect(existsSync(path.join(folder, 'my-working-title'))).toBe(false)
    expect(running.app.windows()).toHaveLength(1)
  } finally {
    await quit(running)
  }
})

test('sets up a folder with a draft and refreshes its setup in the app', async () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-init-'))
  const draft = path.join(folder, 'draft.qmd')
  const original = '# My draft\n\nThe existing text.\n'
  writeFileSync(draft, original)
  const running = await launch(folder)
  try {
    const page = running.page
    const setup = page.getByRole('dialog', { name: 'Set up this folder' })
    await expect(page.locator('.empty').first()).toContainText('This folder is not set up for Scriptorium yet.')
    await page.getByRole('button', { name: 'Set Up This Folder…' }).click()
    await expect(setup.getByRole('option', { name: 'Journal of Chemical Theory and Computation' })).toBeAttached({ timeout: 30_000 })
    await setup.getByLabel('Journal').selectOption('jctc')
    await setup.getByLabel('Data folders').fill('data, , results')
    await expect(setup.getByLabel('Overwrite existing scriptorium.toml')).toHaveCount(0)
    await setup.getByRole('button', { name: 'Set Up', exact: true }).click()

    await expect(page.locator('.status-notice')).toHaveText('This folder is set up for Scriptorium.', { timeout: 30_000 })
    await expect(page.locator('.file-row', { hasText: 'scriptorium.toml' })).toBeVisible()
    expect(readFileSync(path.join(folder, 'scriptorium.toml'), 'utf8')).toContain('data_dirs = ["data", "results"]')
    expect(readFileSync(path.join(folder, 'scriptorium.toml'), 'utf8')).toContain('journal = "jctc"')
    expect(existsSync(path.join(folder, 'code', 'figlib.py'))).toBe(true)
    expect(readFileSync(draft, 'utf8')).toBe(original)
    await page.locator('.file-row', { hasText: 'draft.qmd' }).click()
    await page.locator('.cm-content').press('Meta+ArrowDown')
    await page.keyboard.type('Unsaved edits stay open.')
    await expect(page.locator('.tab.active .tab-close.dirty')).toBeVisible()
    await menu(running.app, 'init-paper')
    const overwrite = setup.getByLabel('Overwrite existing scriptorium.toml')
    await expect(overwrite).toBeVisible()
    await expect(setup.getByRole('button', { name: 'Set Up', exact: true })).toBeDisabled()
    await overwrite.check()
    await setup.getByLabel('Data folders').fill('revised')
    await setup.getByRole('button', { name: 'Set Up', exact: true }).click()
    await expect(setup).toHaveCount(0)
    await expect(page.locator('.cm-content')).toContainText('Unsaved edits stay open.')
    await expect(page.locator('.tab.active .tab-close.dirty')).toBeVisible()
    expect(readFileSync(draft, 'utf8')).toBe(original)
    expect(readFileSync(path.join(folder, 'scriptorium.toml'), 'utf8')).toContain('data_dirs = ["revised"]')
  } finally {
    await quit(running)
  }
})

test('unfinished setup steps stay in New Paper and Retry syncs the new folder', async () => {
  const data = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-retry-'))
  const parent = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-new-'))
  const backend = path.join(data, 'report.cjs')
  writeFileSync(backend, `
    const fs = require('node:fs')
    const [cmd, folder, option] = process.argv.slice(2)
    if (cmd === 'new' && folder !== '--describe' && option !== '--tree') {
      if (!process.argv.includes('--report-json')) process.exit(2)
      fs.mkdirSync(folder)
      fs.writeFileSync(require('node:path').join(folder, 'manuscript.qmd'), '# Title')
      console.log(JSON.stringify({path: folder, problems: [
        {step: 'uv-sync', message: 'Package download interrupted.'},
        {step: 'git-lfs', message: 'LFS hooks need attention.'},
      ]}))
    } else {
      const offer = {templates: [{id: 'generic', name: 'Generic'}], defaults: {}, help: {}, identity: {}, layout_keys: [], tools: {git: true, git_lfs: true, uv: true}}
      console.log(JSON.stringify(cmd === 'env' ? { groups: [] } : folder === '--describe' ? offer : ['manuscript.qmd']))

    }
  `)
  const bin = path.join(data, 'chosen')
  mkdirSync(bin)
  const uv = path.join(bin, process.platform === 'win32' ? 'sync-test.cmd' : 'sync-test')
  writeFileSync(uv, process.platform === 'win32' ? '@echo %1>sync-ran.txt\r\n' : '#!/bin/sh\nprintf "%s" "$1" >sync-ran.txt\n', { mode: 0o755 })
  writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ backendCommand: `"${process.execPath}" "${backend}"`, uvPath: uv }))
  const running = await launch(null, data)
  try {
    const page = running.page
    await page.getByRole('button', { name: 'New Paper…' }).click()
    await field(page, 'title').fill('Sync retry')
    await field(page, 'parent').fill(parent)
    await dialog(page).getByRole('button', { name: 'Create', exact: true }).click()
    const failure = dialog(page).getByRole('alert')
    await expect(failure).toContainText('Package download interrupted.')
    await failure.getByRole('button', { name: 'Retry' }).click()
    await expect(failure).not.toContainText('Package download interrupted.')
    await expect(failure).toContainText('LFS hooks need attention.')
    expect(readFileSync(path.join(parent, 'sync-retry', 'sync-ran.txt'), 'utf8').trim()).toBe('sync')
  } finally { await quit(running) }
})

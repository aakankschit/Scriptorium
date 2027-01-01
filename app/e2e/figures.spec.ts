import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { gitStatus, launch, makeConda, makePaper, makeVenv, menu, quit, rendered, REPO_DIR, shot, type Running } from './helpers'

// Every environment here is a stand-in made in a temporary folder (tests/standins.py in the repository
// root): real venvs with nothing installed from anywhere, a matplotlib that draws without being
// matplotlib, and a conda that lists what it was given. Nothing of this computer's own is listed or run
// but the python3 that makes them.

const envStatus = (page: Page): Locator => page.locator('.status-env')
const dialog = (page: Page): Locator => page.getByRole('dialog', { name: 'Python environment' })
const row = (page: Page, name: string | RegExp): Locator => dialog(page).getByRole('radio', { name })
const output = (page: Page, label: string): Locator => page.locator(`.cm-fig-out[data-label="${label}"]`)
const runButton = (page: Page, label: string): Locator => page.locator(`.cm-run-button[data-label="${label}"]`)
const settings = (paper: string): string => readFileSync(path.join(paper, 'scriptorium.toml'), 'utf8')

test.describe('figure cells and the paper’s Python', () => {
  let paper: string
  let conda: string
  let running: Running
  let page: Page

  test.beforeEach(async () => {
    paper = makePaper({ figures: true })
    // a conda with two environments: one that can draw, one with nothing in it
    conda = makeConda(path.join(mkdtempSync(path.join(os.tmpdir(), 'scriptorium-conda-')), 'miniforge'), {
      'paper-env': ['matplotlib'],
      'bare-env': [],
    })
    running = await launch(paper, undefined, { conda })
    page = running.page
    await expect(page.locator('.status-render')).toContainText('Preview rendered', { timeout: 60_000 })
  })

  test.afterEach(async () => {
    await quit(running)
  })

  const openFigures = async (): Promise<void> => {
    await page.locator('.file-row', { hasText: '_figures.qmd' }).click()
    await expect(page.locator('.tab.active')).toContainText('_figures.qmd')
  }

  test('the status bar names the Python in use', async () => {
    // the paper's own .venv, found without being named in its settings
    await expect(envStatus(page)).toHaveText(/^Python 3\.\d+ · \.venv \(uv\)$/)
    await expect(envStatus(page)).toHaveAttribute('data-tone', 'ok')
    expect(settings(paper)).not.toContain('python')
    // and it is the one Quarto was handed
    await menu(running.app, 'toggle-log')
    await expect(page.locator('.log-body')).toContainText(`with ${path.join(realpathSync(paper), '.venv/bin/python')}`)
    await shot(running, '40-python-status')
  })

  test('the dialog says what is in use and lists the environments found', async () => {
    await envStatus(page).click()
    await expect(dialog(page)).toBeVisible()
    const inUse = dialog(page).locator('.env-current')
    await expect(inUse.locator('.env-name')).toHaveText(/Python 3\.\d+ · \.venv \(uv\)/)
    await expect(inUse).toContainText('This is an environment in this paper’s folder, made by uv.')
    await expect(inUse.locator('.env-facts dd').first()).toHaveText('.venv/bin/python')
    await expect(inUse).toContainText('Chosen automatically (the environment in this paper’s .venv folder). The paper’s settings name no Python.')
    await expect(inUse).toContainText('It has what this paper needs: matplotlib.')

    // nothing is set, so Automatic is the choice, and the environment it leads to is marked
    await expect(row(page, /^Automatic/)).toHaveAttribute('aria-checked', 'true')
    await expect(row(page, /^Automatic/)).toContainText(/Now Python 3\.\d+ · \.venv \(uv\) \(the environment in this paper’s \.venv folder\)/)
    const groups = dialog(page).locator('.env-group')
    await expect(groups.locator('.env-group-title')).toHaveText(['In this paper’s folder', 'Conda environments', 'Other Pythons on this Mac'])
    await expect(groups.nth(0).locator('.pick-title')).toHaveText(/\.venv \(uv\)\s*in use/)
    await expect(groups.nth(1).locator('.pick-title')).toHaveText(['Python 3.11 · conda bare-env', 'Python 3.11 · conda paper-env'])
    await expect(groups.nth(1).locator('.env-path').first()).toContainText('miniforge/envs/bare-env/bin/python')
    await shot(running, '41-python-dialog')
    await page.keyboard.press('Escape')
    await expect(dialog(page)).toHaveCount(0)
  })

  test('choosing an environment writes the paper’s setting, checks it and renders again', async () => {
    await menu(running.app, 'toggle-log')
    await envStatus(page).click()
    await row(page, /conda paper-env/).click()
    await expect(row(page, /conda paper-env/)).toHaveAttribute('aria-checked', 'true')
    expect(settings(paper)).toBe('root = "manuscript.qmd"\npython = "conda:paper-env"\n\n[coauthors.JS]\nname = "John Smith"\nemail = "js@example.org"\n')
    await expect(envStatus(page)).toHaveText(/^Python 3\.\d+ · conda paper-env$/)
    await expect(dialog(page).locator('.env-current')).toContainText('Set for this paper: python = "conda:paper-env" in scriptorium.toml.')
    await expect(dialog(page).locator('.env-current')).toContainText('This is the conda environment paper-env.')
    // the preview was rendered again, with that interpreter
    await expect(page.locator('.log-body')).toContainText('miniforge/envs/paper-env/bin/python', { timeout: 60_000 })
    await expect(page.locator('.status-render')).toContainText('Preview rendered', { timeout: 60_000 })

    // one that cannot draw: said in a sentence, with the command that fixes it for a conda environment
    await row(page, /conda bare-env/).click()
    await expect(envStatus(page)).toHaveText(/conda bare-env · lacks 1 package$/)
    await expect(envStatus(page)).toHaveAttribute('data-tone', 'warn')
    const problem = dialog(page).locator('.env-problem')
    await expect(problem).toContainText('This environment lacks matplotlib, which the paper’s figure code imports.')
    await expect(problem.locator('code')).toHaveText('conda install -n bare-env -c conda-forge matplotlib')
    await expect(dialog(page).locator('.env-need.lacking')).toHaveText('✕ matplotlib')
    await shot(running, '42-python-missing')
    await problem.getByRole('button', { name: 'Copy' }).click()
    await expect(problem.getByRole('button', { name: 'Copied' })).toBeVisible()
    // (a test's window leaves the real clipboard alone, and keeps what it would have put there)
    expect(await running.app.evaluate(() => (globalThis as { scriptoriumCopied?: string }).scriptoriumCopied)).toBe(
      'conda install -n bare-env -c conda-forge matplotlib',
    )
    // the stand-in conda was asked for its list and never to install
    expect(existsSync(path.join(path.dirname(conda), 'asked.txt'))).toBe(false)

    // back to automatic: the key goes, and the paper's own environment is in use again
    await row(page, /^Automatic/).click()
    await expect(envStatus(page)).toHaveText(/^Python 3\.\d+ · \.venv \(uv\)$/)
    expect(settings(paper)).toBe('root = "manuscript.qmd"\n\n[coauthors.JS]\nname = "John Smith"\nemail = "js@example.org"\n')
  })

  test('the fix can be run here: the exact command is shown first, and nothing runs before the say', async () => {
    const asked = path.join(path.dirname(conda), 'asked.txt')
    await envStatus(page).click()
    await row(page, /conda bare-env/).click()
    const problem = dialog(page).locator('.env-problem')
    await expect(problem.locator('.env-fix code')).toHaveText('conda install -n bare-env -c conda-forge matplotlib')
    // the first press only shows what would be run: the conda that was found, by its full path, told not to stop and ask
    await problem.getByRole('button', { name: 'run it here…' }).click()
    const say = problem.getByRole('group', { name: 'Run the command here' })
    await expect(say.locator('code')).toHaveText(`${conda} install -y -n bare-env -c conda-forge matplotlib`)
    await shot(running, '47-run-here')
    expect(existsSync(asked)).toBe(false)
    await say.getByRole('button', { name: 'Cancel' }).click()
    await expect(say).toHaveCount(0)
    expect(existsSync(asked)).toBe(false)

    await problem.getByRole('button', { name: 'run it here…' }).click()
    await say.getByRole('button', { name: 'Run', exact: true }).click()
    // the dialog gets out of the way, and what the command prints is where the render log goes
    await expect(dialog(page)).toHaveCount(0)
    const log = page.getByRole('region', { name: 'Command output' })
    await expect(log.locator('.log-body')).toContainText(`$ ${conda} install -y -n bare-env -c conda-forge matplotlib`)
    await expect(log.locator('.log-body')).toContainText('Done.')
    // that command and no other was run (the stand-in conda writes down what it is asked, and installs nothing)
    expect(readFileSync(asked, 'utf8')).toBe('install -y -n bare-env -c conda-forge matplotlib\n')
    await expect(page.locator('.status-notice')).toContainText('something is still missing')
    await expect(envStatus(page)).toHaveText(/lacks 1 package$/)
    await shot(running, '48-ran-here')
    await log.getByRole('button', { name: 'Show the render log' }).click()
    await expect(page.getByRole('region', { name: 'Render log' })).toBeVisible()
  })

  test('an interpreter can be chosen by its file, and a broken choice is said plainly', async () => {
    const elsewhere = makeVenv(path.join(mkdtempSync(path.join(os.tmpdir(), 'scriptorium-env-')), 'drawing-env'), { packages: ['matplotlib'] })
    await running.app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [file] })) as typeof dialog.showOpenDialog
    }, elsewhere)
    await envStatus(page).click()
    await dialog(page).getByRole('button', { name: 'Choose another interpreter…' }).click()
    await expect(envStatus(page)).toHaveText(/^Python 3\.\d+ · drawing-env$/)
    expect(settings(paper)).toContain(`python = "${elsewhere}"`)
    await expect(dialog(page).locator('.env-current')).toContainText('This is a virtual environment (venv).')
    // it is listed, and is the choice
    await expect(row(page, /drawing-env/)).toHaveAttribute('aria-checked', 'true')
    await page.keyboard.press('Escape')

    // the settings edited by hand to name a Python that is not there: the status bar says so without being asked
    writeFileSync(path.join(paper, 'scriptorium.toml'), 'root = "manuscript.qmd"\npython = "/opt/nowhere/bin/python3"\n')
    await expect(envStatus(page)).toHaveText(/not found$/, { timeout: 20_000 })
    await expect(envStatus(page)).toHaveAttribute('data-tone', 'warn')
    await envStatus(page).click()
    await expect(dialog(page).locator('.env-problem')).toContainText('/opt/nowhere/bin/python3 does not exist.')
    await expect(dialog(page).locator('.env-problem')).toContainText('Choose another environment here.')
    await shot(running, '43-python-gone')
  })

  test('a cell runs and its picture shows under it', async () => {
    await openFigures()
    // a button on each cell that can be run by itself: its own label, or its figure block's
    await expect(page.locator('.cm-run-button')).toHaveText(['▶ Run', '▶ Run'])
    await runButton(page, 'fig-line').click()
    const out = output(page, 'fig-line')
    await expect(out).toHaveAttribute('data-status', 'ok', { timeout: 30_000 })
    await expect(out.locator('.cm-fig-state')).toHaveText(/^ran in \d+\.\d s$/)
    const picture = out.locator('img')
    await expect(picture).toBeVisible()
    expect(await picture.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(100)
    // it is the preview picture the backend wrote, in the paper's working folder
    expect(existsSync(path.join(paper, '.scriptorium/preview/fig-line.png'))).toBe(true)

    // the figure placed from a file has its picture under its line, which can be put away
    const thumb = page.locator('.cm-fig-thumb img')
    await expect(thumb).toBeVisible()
    expect(await thumb.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(100)
    await shot(running, '44-cell-ran')
    await page.locator('.cm-thumb-button').click()
    await expect(thumb).toHaveCount(0)
    await expect(page.locator('.cm-thumb-button')).toHaveText('▸ picture')
    await page.locator('.cm-thumb-button').click()
    await expect(thumb).toBeVisible()

    // the output can be put away too
    await out.locator('.cm-fig-close').click()
    await expect(out).toHaveCount(0)
  })

  test('a file with unsaved edits is saved before its cell runs, and the button says so', async () => {
    await openFigures()
    await page.locator('.cm-line', { hasText: 'ax.plot([1, 2, 3], [2, 4, 8])' }).click()
    await page.keyboard.press('End')
    await page.keyboard.type('\nax.set_xlabel("Top-N window")')
    await expect(page.locator('.tab.active .tab-close.dirty')).toBeVisible()
    await expect(runButton(page, 'fig-line')).toHaveText('▶ Save & Run')
    await expect(runButton(page, 'fig-line')).toHaveAttribute('title', /^Save this file, then run fig-line/)
    await runButton(page, 'fig-line').click()
    await expect(output(page, 'fig-line')).toHaveAttribute('data-status', 'ok', { timeout: 30_000 })
    expect(readFileSync(path.join(paper, 'sections/_figures.qmd'), 'utf8')).toContain('ax.set_xlabel("Top-N window")')
    await expect(page.locator('.tab.active .tab-close.dirty')).toHaveCount(0)
    await expect(runButton(page, 'fig-line')).toHaveText('▶ Run')
    // edited again, the output stays and says it is of the cell as it was
    await page.keyboard.type('\nax.set_ylabel("Recovery")')
    await expect(output(page, 'fig-line').locator('.cm-fig-state.stale')).toHaveText('the cell has changed since')
  })

  test('a failing cell shows the end of its error', async () => {
    await openFigures()
    await runButton(page, 'fig-broken').click()
    const out = output(page, 'fig-broken')
    await expect(out).toHaveAttribute('data-status', 'failed', { timeout: 30_000 })
    await expect(out.locator('.cm-fig-state.failed')).toHaveText('failed')
    await expect(out.locator('.cm-fig-error')).toContainText('ValueError: no data for the scatter plot')
    await expect(out.locator('.cm-fig-error')).toContainText('_figures.qmd:13')
    await expect(out.locator('img')).toHaveCount(0)
    await shot(running, '45-cell-failed')
    // the menu's command runs the cell the cursor is in
    await page.locator('.cm-line', { hasText: 'ax.plot([1, 2, 3], [2, 4, 8])' }).click()
    await menu(running.app, 'run-cell')
    await expect(output(page, 'fig-line')).toHaveAttribute('data-status', 'ok', { timeout: 30_000 })
  })

  test('a cell slower than the paper’s limit is flagged', async () => {
    writeFileSync(path.join(paper, 'scriptorium.toml'), 'root = "manuscript.qmd"\n\n[figures]\nmax_cell_seconds = 0.2\n')
    const figures = path.join(paper, 'sections/_figures.qmd')
    writeFileSync(figures, readFileSync(figures, 'utf8').replace('fig, ax = plt.subplots()', 'import time\ntime.sleep(0.5)\nfig, ax = plt.subplots()'))
    await openFigures()
    await expect(page.locator('.cm-content')).toContainText('time.sleep(0.5)')
    await runButton(page, 'fig-line').click()
    await expect(output(page, 'fig-line').locator('.cm-fig-state.slow')).toHaveText(/^ran in 0\.[5-9] s, slower than this paper’s limit of 0\.2 s for a cell$/, {
      timeout: 30_000,
    })
  })

  test('a Python that cannot draw: the cell’s failure leads to the environment', async () => {
    await envStatus(page).click()
    await row(page, /conda bare-env/).click()
    await expect(envStatus(page)).toHaveText(/lacks 1 package$/)
    await page.keyboard.press('Escape')
    await openFigures()
    await runButton(page, 'fig-line').click()
    const out = output(page, 'fig-line')
    await expect(out).toHaveAttribute('data-status', 'failed', { timeout: 30_000 })
    await expect(out.locator('.cm-fig-error')).toContainText("No module named 'matplotlib'")
    await expect(out).toContainText('The paper’s Python lacks something this cell needs.')
    await out.getByRole('button', { name: 'Python environment…' }).click()
    await expect(dialog(page).locator('.env-problem code')).toHaveText('conda install -n bare-env -c conda-forge matplotlib')
  })

  test('doctor’s warnings are counted in the status bar and listed', async () => {
    const item = page.locator('.status-doctor')
    await expect(item).toHaveText(/^\d+ setup warnings$/, { timeout: 30_000 })
    await item.click()
    const checks = page.getByRole('dialog', { name: 'The paper’s setup' })
    await expect(checks).toContainText(/\d+ things need fixing\./)
    const figures = checks.locator('.checks[data-group="figures"]')
    await expect(figures.locator('.check.fix', { hasText: 'lacks execute: cache: true' })).toBeVisible()
    await expect(figures.locator('.check.fix', { hasText: 'fig-line never calls export()' })).toBeVisible()
    await expect(figures.locator('.check.fix code', { hasText: 'scriptorium init' }).first()).toBeVisible()
    await expect(checks.locator('.checks[data-group="paper"] .check-passed')).toContainText('passed')
    expect(Number((await item.textContent())!.split(' ')[0])).toBe(await checks.locator('.check.fix').count())
    await shot(running, '46-checks')
    // fixing one and checking again takes it off the list
    const quarto = path.join(paper, '_quarto.yml')
    writeFileSync(quarto, readFileSync(quarto, 'utf8') + '\nexecute:\n  cache: true\n')
    await checks.getByRole('button', { name: 'Check again' }).click()
    await expect(figures.locator('.check.fix', { hasText: 'lacks execute: cache: true' })).toHaveCount(0)
    // the Python is not doctor's to show here: the dialog points to where it is
    await checks.getByRole('button', { name: 'see it' }).click()
    await expect(dialog(page)).toBeVisible()
  })
})

test('beside the comments, in a narrow editor, the output and the pictures stay inside it', async () => {
  const paper = makePaper({ figures: true, reviews: true })
  const running = await launch(paper)
  try {
    const page = running.page
    await expect(page.locator('.status-render')).toContainText('Preview rendered', { timeout: 60_000 })
    await page.locator('.file-row', { hasText: '_figures.qmd' }).click()
    await expect(page.locator('.margin')).toHaveCount(0)
    await page.getByRole('button', { name: 'Open comment JS1.05', exact: true }).click()
    await expect(page.locator('.margin .card.selected')).toHaveAttribute('data-comment', 'JS1.05')
    await runButton(page, 'fig-broken').click()
    await runButton(page, 'fig-line').click()
    await expect(output(page, 'fig-line')).toHaveAttribute('data-status', 'ok', { timeout: 30_000 })
    await expect(output(page, 'fig-broken')).toHaveAttribute('data-status', 'failed', { timeout: 30_000 })
    await expect(page.locator('.cm-fig-thumb img')).toBeVisible()
    const widths = await page.evaluate(() => {
      const scroller = document.querySelector('.cm-scroller')!
      const right = scroller.getBoundingClientRect().right
      const inside = [...document.querySelectorAll('.cm-fig-out, .cm-fig-out img, .cm-fig-error, .cm-fig-thumb img, .cm-run-button')].every(
        (el) => el.getBoundingClientRect().right <= right,
      )
      return { editor: scroller.clientWidth, inside, sideways: scroller.scrollWidth > scroller.clientWidth }
    })
    expect(widths.editor).toBeLessThan(500) // the comments column is there, and the editor is the narrow one
    expect(widths).toMatchObject({ inside: true, sideways: false })
    await shot(running, '50-narrow-editor')
  } finally {
    await quit(running)
  }
})

test('a paper of prose is not told to set up for figures', async () => {
  const paper = makePaper()
  const running = await launch(paper)
  try {
    const page = running.page
    await expect(page.locator('.status-render')).toContainText('Preview rendered', { timeout: 60_000 })
    // no environment of its own: the first python3 on PATH, and nothing is asked of it
    await expect(page.locator('.status-env')).toHaveText(/^Python( 3\.\d+)? · \S/)
    await expect(page.locator('.status-env')).toHaveAttribute('data-tone', 'ok')
    await page.locator('.status-env').click()
    const inUse = page.getByRole('dialog', { name: 'Python environment' }).locator('.env-current')
    await expect(inUse).toContainText('This paper has no Python cells yet, so nothing is needed of its Python.')
    await expect(inUse).toContainText(/Chosen automatically \(the first python3? on your PATH\)/)
    await page.keyboard.press('Escape')
    // doctor's advice about figure cells waits until there are some
    await menu(running.app, 'show-checks')
    const checks = page.getByRole('dialog', { name: 'The paper’s setup' })
    await expect(checks.locator('.checks.later[data-group="figures"]')).toContainText('This paper has no Python cells yet.')
    const fixes = await checks.locator('.checks:not(.later) .check.fix').allTextContents()
    expect(fixes.every((fix) => /^(quarto|lualatex|latexdiff) not found/.test(fix))).toBe(true)
    const warning = page.locator('.status-doctor')
    if (fixes.length) await expect(warning).toHaveText(`${fixes.length} setup ${fixes.length === 1 ? 'warning' : 'warnings'}`)
    else await expect(warning).toHaveCount(0)
    expect(existsSync(rendered(running, 'manuscript.html'))).toBe(true)
  } finally {
    await quit(running)
  }
})

// The one check here on real tools, run only when asked for: SCRIPTORIUM_TEST_PYTHON names an interpreter
// that has Jupyter, jupyter-cache, matplotlib and pandas (the backend's end-to-end tests use the same). The
// repository's fixture paper, whose figure is drawn by a cell, is rendered by Quarto's Jupyter engine and
// its cell is run alone, both with that interpreter. Nothing is installed anywhere.
test('with a real Python: the preview runs the paper’s cells and a cell runs alone', async () => {
  const python = process.env.SCRIPTORIUM_TEST_PYTHON
  test.skip(!python, 'set SCRIPTORIUM_TEST_PYTHON to an interpreter with Jupyter and matplotlib')
  const paper = path.join(mkdtempSync(path.join(os.tmpdir(), 'scriptorium-e2e-')), 'fixture-paper')
  cpSync(path.join(REPO_DIR, 'tests', 'fixture-paper'), paper, { recursive: true })
  const run = (command: string, args: string[]): string => execFileSync(command, args, { cwd: paper, encoding: 'utf8' })
  run('uv', ['run', '--project', REPO_DIR, 'scriptorium', 'init', '--journal', 'rsc', '--data-dir', 'data', '--python', python!])
  run('git', ['init', '-q', '-b', 'main'])
  run('git', ['add', '-A'])
  run('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'draft'])
  const running = await launch(paper)
  try {
    const page = running.page
    // Jupyter starts a kernel and runs the cells: slower than a paper of prose
    await expect(page.locator('.status-render')).toContainText('Preview rendered', { timeout: 180_000 })
    await expect(page.getByRole('button', { name: 'Copy path for data/summary.csv' })).toBeVisible()
    await expect(page.locator('.status-env')).toHaveAttribute('data-tone', 'ok', { timeout: 30_000 })
    await expect(page.locator('.status-env')).toHaveText(/^Python 3\.\d+ · \S/)
    // the cell ran in the render, and its figure is in the page
    expect(readFileSync(rendered(running, 'manuscript.html'), 'utf8')).toContain('figures/fig-demo.png')
    // What the render wrote in the paper's own folder: the figure files, by the cell's own export() (in the
    // shadow, figures/ is a link to the paper's). Nothing else: no .tex, no _output, no __pycache__, no cache.
    expect(gitStatus(paper).split('\n').sort()).toEqual(['?? figures/fig-demo.pdf', '?? figures/fig-demo.png', '?? figures/fig-demo.tiff'])
    await page.locator('.status-env').click()
    await expect(page.getByRole('dialog', { name: 'Python environment' }).locator('.env-current')).toContainText(/It has what this paper needs: ipykernel, nbclient, nbformat, pyyaml, jupyter-cache, matplotlib, numpy, pandas\./)
    await shot(running, '51-real-python-dialog')
    await page.keyboard.press('Escape')

    await page.locator('.file-row', { hasText: '_results.qmd' }).click()
    await page.locator('.cm-run-button[data-label="fig-demo"]').click()
    const out = page.locator('.cm-fig-out[data-label="fig-demo"]')
    await expect(out).toHaveAttribute('data-status', 'ok', { timeout: 60_000 })
    expect(await out.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(200)
    // the figure line names no extension: the picture under it is the PNG the render exported
    await expect(page.locator('.cm-fig-thumb img')).toBeVisible()
    await shot(running, '49-real-python-cell')
    // a cell run alone writes only in the paper's working folder, which its .gitignore lists
    expect(existsSync(path.join(paper, '.scriptorium/preview/fig-demo.png'))).toBe(true)
    expect(gitStatus(paper).split('\n').filter((line) => !line.includes('figures/fig-demo.') && !line.includes('__pycache__'))).toEqual([])
    // The paper itself passes the checks from `scriptorium init`.
    await menu(running.app, 'show-checks')
    const checks = page.getByRole('dialog', { name: 'The paper’s setup' })
    await expect(checks.locator('.checks[data-group="paper"] .check-passed')).toBeVisible({ timeout: 30_000 })
    await expect(checks.locator('.check.fix').filter({ hasNotText: /^(quarto|lualatex|latexdiff) not found/ })).toHaveCount(0)
  } finally {
    await quit(running)
  }
})

import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { version } from '../package.json'
import { gitStatus, inPreview, launch, makePaper, menu, quit, rendered, REPO_DIR, shot, type Running } from './helpers'

const renderStatus = (page: Page) => page.locator('.status-render')

test.describe('a paper in the window', () => {
  let paper: string
  let running: Running
  let page: Page

  test.beforeEach(async () => {
    paper = makePaper()
    running = await launch(paper)
    page = running.page
    await expect(renderStatus(page)).toContainText('Preview rendered', { timeout: 60_000 })
  })

  test.afterEach(async () => {
    await quit(running)
  })

  test('lists the files in include order and previews the manuscript', async () => {
    await expect(page.locator('.titlebar-title')).toHaveText('test-paper')
    await expect(page.getByText('Backend ready', { exact: true })).toBeVisible()
    await expect(page.locator('.file-row .file-name')).toHaveText([
      'manuscript.qmd',
      '_introduction.qmd',
      '_results.qmd',
      'SI.qmd',
      '_quarto.yml',
      'references.bib',
      'scriptorium.toml',
    ])
    await expect(page.locator('.tab.active')).toContainText('manuscript.qmd')
    await expect(page.locator('.outline-row')).toHaveText(['1. Introduction', '1.1 Scope', '2. Results'])
    await expect(page.locator('.status-item', { hasText: 'Backend ready' })).toBeVisible()

    const html = readFileSync(rendered(running, 'manuscript.html'), 'utf8')
    expect(html).toContain('Thompson sampling searches over reagents')
    // the headings carry typed numbers, and the PDF does not number: neither does the preview
    expect(html).not.toContain('header-section-number')
    // the project's settings apply: the citation is resolved from its bibliography
    expect(html).toContain('Journal of Tests')
    expect(html).not.toContain('[@smith2020]')
    expect(await inPreview<string>(page, 'document.querySelector("h1.title").textContent')).toBe('A paper for testing')
    await shot(running, '01-open')
  })

  test('renders in the shadow and leaves the paper as git knew it', async () => {
    expect(gitStatus(paper)).toBe('')
    await menu(running.app, 'render-pdf')
    await expect(renderStatus(page)).toContainText('PDF rendered', { timeout: 180_000 })
    expect(existsSync(rendered(running, 'manuscript.pdf'))).toBe(true)
    // the tracked .tex is as committed, and nothing new shows up
    expect(gitStatus(paper)).toBe('')
    expect(readFileSync(path.join(paper, 'manuscript.tex'), 'utf8')).toContain('must not touch it')
    expect(existsSync(path.join(paper, '_output'))).toBe(false)
    expect(existsSync(path.join(paper, '.scriptorium'))).toBe(false)
    await expect(page.locator('.segmented button.on', { hasText: 'PDF' })).toBeVisible()
    await shot(running, '02-pdf')
  })

  test('saving an edit renders the preview again', async () => {
    await page.locator('.file-row', { hasText: '_results.qmd' }).click()
    await expect(page.locator('.tab.active')).toContainText('_results.qmd')
    await page.locator('.cm-content').click()
    await page.keyboard.press('Meta+ArrowDown')
    await page.keyboard.type('A freshly typed sentence appears in the preview.\n')
    await expect(page.locator('.tab.active .tab-close.dirty')).toBeVisible()
    await menu(running.app, 'save')
    await expect(page.locator('.tab.active .tab-close.dirty')).toHaveCount(0)
    expect(readFileSync(path.join(paper, 'sections/_results.qmd'), 'utf8')).toContain('A freshly typed sentence')
    await expect
      .poll(() => readFileSync(rendered(running, 'manuscript.html'), 'utf8'), { timeout: 60_000 })
      .toContain('A freshly typed sentence appears in the preview.')
    await expect(renderStatus(page)).toContainText('Preview rendered')
    await expect
      .poll(() => inPreview<string>(page, 'document.body.textContent'), { timeout: 20_000 })
      .toContain('A freshly typed sentence')
    expect(gitStatus(paper)).toBe('M sections/_results.qmd')
    await shot(running, '03-edited')
  })

  test('a failed render says so and keeps the last good preview', async () => {
    await page.locator('.cm-content').click()
    await page.keyboard.press('Meta+ArrowUp')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.type('broken: [unclosed\n')
    await menu(running.app, 'save')
    await expect(renderStatus(page)).toContainText('render failed', { timeout: 60_000 })
    await expect(page.locator('.banner.warn')).toContainText('The last render failed')
    expect(await inPreview<string>(page, 'document.querySelector("h1.title").textContent')).toBe('A paper for testing')
    await renderStatus(page).click()
    await expect(page.locator('.log-body')).toContainText('YAMLException')
    await shot(running, '04-failed')

    // put it right: the preview recovers
    await page.locator('.cm-content').click()
    // typing and its line break are separate steps to undo
    for (let i = 0; i < 3; i++) await page.keyboard.press('Meta+z')
    await expect(page.locator('.cm-content')).not.toContainText('broken')
    await menu(running.app, 'save')
    await expect(renderStatus(page)).toContainText('Preview rendered', { timeout: 60_000 })
    await expect(page.locator('.banner.warn')).toHaveCount(0)
  })

  test('the preview follows the cursor, and a double-click finds the source line', async () => {
    await page.locator('.outline-row', { hasText: '1.1 Scope' }).click()
    await expect(page.locator('.tab.active')).toContainText('_introduction.qmd')
    // (the test paper has a table of contents, which repeats the headings: the body's is the one to find)
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    await expect.poll(() => inPreview<number>(page, 'window.scrollY'), { timeout: 10_000 }).toBeGreaterThan(200)
    await shot(running, '05-synced')

    // double-click the second sentence of Results, in the preview
    await inPreview(
      page,
      `(() => {
        const p = [...document.querySelectorAll('p')].find((el) => el.textContent.includes('The advantage held'))
        p.scrollIntoView()
        const range = document.createRange()
        const node = [...p.childNodes].reverse().find((n) => n.nodeType === 3 && n.nodeValue.includes('advantage'))
        const at = node.nodeValue.indexOf('advantage')
        range.setStart(node, at)
        range.setEnd(node, at + 4)
        const box = range.getBoundingClientRect()
        p.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: box.left + 2, clientY: box.top + box.height / 2 }))
      })()`,
    )
    await expect(page.locator('.tab.active')).toContainText('_results.qmd')
    await expect(page.locator('.statusbar')).toContainText('Ln 4,')
  })

  test('a file changed outside the app is picked up', async () => {
    await page.locator('.file-row', { hasText: '_results.qmd' }).click()
    const file = path.join(paper, 'sections/_results.qmd')
    writeFileSync(file, readFileSync(file, 'utf8') + '\nA sentence written by another program.\n')
    await expect(page.locator('.cm-content')).toContainText('written by another program')
    // it is the saved text: nothing to save, and nothing to ask about when the window closes
    await expect(page.locator('.tab-close.dirty')).toHaveCount(0)
    await expect
      .poll(() => readFileSync(rendered(running, 'manuscript.html'), 'utf8'), { timeout: 60_000 })
      .toContain('written by another program')
  })

  test('the supporting information previews on its own', async () => {
    await page.locator('.segmented button', { hasText: 'SI' }).click()
    await expect(renderStatus(page)).toContainText('Preview rendered', { timeout: 60_000 })
    await expect.poll(() => existsSync(rendered(running, 'SI.html'))).toBe(true)
    await expect
      .poll(() => inPreview<string>(page, 'document.body.textContent'), { timeout: 20_000 })
      .toContain('The warmup scores a random sample')
  })

  test('remembers the open files for next time', async () => {
    await page.locator('.file-row', { hasText: '_results.qmd' }).click()
    await expect(page.locator('.tab')).toHaveCount(2)
    await page.waitForTimeout(900) // the memory is written after a pause
    await quit(running)
    running = await launch(null, running.userData)
    page = running.page
    await expect(page.locator('.tab.active')).toContainText('_results.qmd', { timeout: 30_000 })
    await expect(page.locator('.tab')).toHaveCount(2)
  })
})

test('data files appear by folder, copy into code and follow changes outside the editor', { tag: '@installed' }, async () => {
  const paper = makePaper({ reviews: true })
  const table = 'data/processed/Summary 1.csv'
  const raw = 'measurements/run_01.spc'
  appendFileSync(path.join(paper, 'scriptorium.toml'), '\n[figures]\ndata_dirs = ["measurements"]\n')
  for (const file of [table, raw, 'data/raw/trace.npy', 'scores.parquet', '_output/ignore.csv']) {
    mkdirSync(path.dirname(path.join(paper, file)), { recursive: true })
    writeFileSync(path.join(paper, file), file === table ? 'sample,value\n1,7\n' : Buffer.from([0, 255, 0]))
  }
  const running = await launch(paper)
  const { page } = running
  try {
    const rows = page.locator('.data-file')
    await expect(rows).toHaveText(['Summary 1.csv', 'trace.npy', 'run_01.spc', 'scores.parquet'])
    await expect(page.locator('.tab.active')).toContainText('manuscript.qmd')
    await page.locator('.cm-content').click()
    const folder = page.locator('.data-toggle').filter({ hasText: 'processed' })
    await folder.click()
    await expect(rows.filter({ hasText: 'Summary 1.csv' })).toHaveCount(0)
    await folder.click()
    await page.getByRole('button', { name: 'Copy path for ' + table }).click()
    await expect(page.locator('.statusbar')).toContainText('Copied ' + table)
    expect(await running.app.evaluate(() => (globalThis as { scriptoriumCopied?: string }).scriptoriumCopied)).toBe(table)
    await expect(page.locator('.cm-content')).toBeFocused()
    await expect(page.locator('.tab')).toHaveCount(1)
    await shot(running, 'data-files')
    await menu(running.app, 'quick-open')
    await expect(page.getByRole('dialog', { name: 'Go to file' })).toBeVisible()
    await expect(page.getByRole('option', { name: /Summary 1|trace\.npy|scores\.parquet/ })).toHaveCount(0)
    await page.keyboard.press('Escape')

    renameSync(path.join(paper, table), path.join(paper, 'data/processed/renamed.csv'))
    rmSync(path.join(paper, raw))
    writeFileSync(path.join(paper, 'sample.tsv'), 'x\ty\n')
    await expect(rows).toHaveText(['renamed.csv', 'trace.npy', 'sample.tsv', 'scores.parquet'])
    await expect(page.locator('.tab.active')).toContainText('manuscript.qmd')
  } finally {
    await quit(running)
  }
})

test('a backend with a different version identifies both versions and opens Setup', async () => {
  const data = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-data-'))
  const script = path.join(data, 'backend.py')
  writeFileSync(script, 'from scriptorium import cli, server\nserver.__version__ = "0.0.1"\nraise SystemExit(cli.main())\n')
  writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ backendCommand: `uv run --project "${REPO_DIR}" python "${script}"` }))
  const running = await launch(makePaper(), data)
  try {
    const page = running.page
    const warning = page.getByRole('button', { name: 'Backend version mismatch' })
    await expect(warning).toHaveAttribute('data-tone', 'warn')
    await warning.click()
    const dialog = page.getByRole('dialog', { name: 'Backend version mismatch' })
    await expect(dialog).toContainText(`Scriptorium app ${version} is running with backend 0.0.1.`)
    await dialog.getByRole('button', { name: 'Open Setup…' }).click()
    await expect(page.getByRole('dialog', { name: 'Setup', exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
  } finally {
    await quit(running)
  }
})

test('with no paper, the window offers to open one', async () => {
  const running = await launch(null)
  await expect(running.page.locator('.welcome h1')).toHaveText('Scriptorium')
  await expect(running.page.getByRole('button', { name: 'Open Paper…' })).toBeVisible()
  await shot(running, '00-welcome')
  await quit(running)
})

// A Mac that has the app but not yet the `scriptorium` command it runs: what a new user sees first.
test('without the backend installed, the window opens Setup, for a paper and for a new one', async () => {
  const data = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-data-'))
  writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ backendCommand: 'scriptorium-that-is-not-installed' }))
  const running = await launch(makePaper(), data)
  try {
    const page = running.page
    const setup = page.getByRole('dialog', { name: 'Setup' })
    await expect(setup).toBeVisible()
    await expect(setup.locator('.setup-row').filter({ hasText: 'Backend' })).toContainText('Missing')
    await shot(running, '01-no-backend')
    await setup.getByRole('button', { name: 'Done' }).click()
    await expect(page.locator('.welcome-error')).toContainText('Choose a backend in Setup')
    await page.getByRole('button', { name: 'New Paper…' }).click()
    await expect(page.getByRole('dialog', { name: 'New paper' }).locator('.dialog-error')).toContainText('Choose a backend in Setup')
  } finally {
    await quit(running)
  }
})

test('a folder that is not a paper opens with nothing to show, without failing', async () => {
  const empty = path.join(path.dirname(makePaper()), 'empty')
  mkdirSync(empty)
  const running = await launch(empty)
  await expect(running.page.locator('.titlebar-title')).toHaveText('empty', { timeout: 30_000 })
  await expect(running.page.locator('.empty').first()).toBeVisible()
  await quit(running)
})

test('Setup saves a chosen executable and clears the override', async () => {
  const running = await launch(null)
  try {
    const { app, page } = running
    await expect(page.getByRole('button', { name: 'Open Paper…' })).toBeVisible()
    await menu(app, 'setup')
    const setup = page.getByRole('dialog', { name: 'Setup', exact: true })
    const quarto = setup.locator('.setup-row').filter({ hasText: 'Quarto' })
    const original = (await page.evaluate(() => window.api.setup())).rows.find(row => row.key === 'quartoPath')!
    await app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
    }, original.path)
    await quarto.getByRole('button', { name: 'Use my own…' }).click()
    await expect(quarto).toContainText('Your own at ' + original.path)
    expect(JSON.parse(readFileSync(path.join(running.userData, 'settings.json'), 'utf8')).quartoPath).toBe(original.path)
    await quarto.getByRole('button', { name: 'Use the bundled one' }).click()
    expect((await page.evaluate(() => window.api.setup())).rows.find(row => row.key === 'quartoPath')).toEqual(original)
  } finally { await quit(running) }
})

test('a backend package-install notification stays visible until its request completes', async () => {
  const data = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-progress-'))
  const script = path.join(data, 'progress.py')
  const release = path.join(data, 'finish')
  writeFileSync(script, `import json, time
from pathlib import Path
from scriptorium import cli, server

handle = server.Server.handle
def fixture(self, line):
    request = json.loads(line)
    if request.get("method") != "test.progress":
        return handle(self, line)
    self.send({"method": "progress", "params": {"id": request["id"], "message": "Installing the test LaTeX package…"}})
    while not Path(__file__).with_name("finish").exists():
        time.sleep(0.02)
    self.send({"id": request["id"], "result": True})
    return True

server.Server.handle = fixture
raise SystemExit(cli.main())
`)
  writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ backendCommand: `uv run --project "${REPO_DIR}" python "${script}"` }))
  const running = await launch(makePaper(), data)
  try {
    await expect(running.page.getByText('Backend ready', { exact: true })).toBeVisible()
    const done = running.page.evaluate(() => window.api.backendTry('test.progress'))
    const message = running.page.getByRole('status').filter({ hasText: 'Installing the test LaTeX package…' })
    await expect(message).toBeVisible()
    writeFileSync(release, '')
    expect(await done).toMatchObject({ ok: true })
    await expect(message).toHaveCount(0)
  } finally {
    writeFileSync(release, '')
    await quit(running)
  }
})

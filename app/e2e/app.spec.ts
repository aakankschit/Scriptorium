import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { gitStatus, inPreview, launch, makePaper, menu, rendered, type Running } from './helpers'

const SHOTS = process.env.SCRIPTORIUM_SHOTS

/** Save a picture of the window, for looking over by eye. */
async function shot(running: Running, name: string): Promise<void> {
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  // taken by Electron: page.screenshot() draws a <webview>'s content in the wrong place
  const png = await running.app.evaluate(async ({ BrowserWindow }) =>
    (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'),
  )
  writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(png, 'base64'))
}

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
    await running.app.close()
  })

  test('lists the files in include order and previews the manuscript', async () => {
    await expect(page.locator('.titlebar-title')).toHaveText('test-paper')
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
    await running.app.close()
    running = await launch(null, running.userData)
    page = running.page
    await expect(page.locator('.tab.active')).toContainText('_results.qmd', { timeout: 30_000 })
    await expect(page.locator('.tab')).toHaveCount(2)
  })
})

test('with no paper, the window offers to open one', async () => {
  const running = await launch(null)
  await expect(running.page.locator('.welcome h1')).toHaveText('Scriptorium')
  await expect(running.page.getByRole('button', { name: 'Open Paper…' })).toBeVisible()
  await shot(running, '00-welcome')
  await running.app.close()
})

test('a folder that is not a paper opens with nothing to show, without failing', async () => {
  const empty = path.join(path.dirname(makePaper()), 'empty')
  mkdirSync(empty)
  const running = await launch(empty)
  await expect(running.page.locator('.titlebar-title')).toHaveText('empty', { timeout: 30_000 })
  await expect(running.page.locator('.empty').first()).toBeVisible()
  await running.app.close()
})

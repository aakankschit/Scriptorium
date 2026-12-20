import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { gitStatus, inPreview, menu } from './helpers'

test.skip(
  process.platform !== 'win32' || !process.env.SCRIPTORIUM_PACKAGED,
  'Runs against the installed Windows Scriptorium.exe when SCRIPTORIUM_PACKAGED is set',
)

function makeSmokePaper(): string {
  const paper = path.join(mkdtempSync(path.join(os.tmpdir(), 'scriptorium-win-smoke-')), 'test-paper')
  mkdirSync(path.join(paper, 'sections'), { recursive: true })
  const files = {
    '_quarto.yml': `project:
  type: default
  output-dir: _output
bibliography: references.bib
format:
  html:
    toc: true
  pdf:
    keep-tex: true
`,
    'references.bib': `@article{smith2020,
  author = {Smith, Ada},
  title = {Adaptive selection},
  journal = {Journal of Tests},
  year = {2020}
}
`,
    'manuscript.qmd': `---
title: "A paper for testing"
---

{{< include sections/_introduction.qmd >}}

{{< include sections/_results.qmd >}}
`,
    'sections/_introduction.qmd': '# Introduction\n\nThompson sampling searches over reagents [@smith2020].\n',
    'sections/_results.qmd': '# Results\n\nRecovery rose as the window widened.\n',
    'SI.qmd': '---\ntitle: "Supporting Information"\n---\n\n# Extra methods\n',
    'manuscript.tex': '% Tracked source from an earlier render.\n',
    '.gitignore': '_output/\n.scriptorium/\n',
    'scriptorium.toml': 'root = "manuscript.qmd"\n',
  }
  for (const [file, content] of Object.entries(files)) writeFileSync(path.join(paper, file), content, 'utf8')
  const git = (...args: string[]) => execFileSync('git', args, { cwd: paper })
  git('init', '-q', '-b', 'main')
  git('add', '-A')
  git('-c', 'core.autocrlf=false', '-c', 'user.name=Test Author', '-c', 'user.email=test@example.org', 'commit', '-qm', 'draft')
  return paper
}

async function withInstalledApp(
  paper: string | null,
  check: (app: ElectronApplication, page: Page, userData: string) => Promise<void>,
): Promise<void> {
  const userData = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-win-data-'))
  const app = await _electron.launch({
    executablePath: process.env.SCRIPTORIUM_PACKAGED!,
    args: paper ? [paper] : [],
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env as Record<string, string>,
      SCRIPTORIUM_USER_DATA: userData,
      SCRIPTORIUM_CACHE: path.join(userData, 'cache'),
      SCRIPTORIUM_NO_FOCUS: '1',
      SCRIPTORIUM_ZOTERO: 'http://127.0.0.1:9',
      SCRIPTORIUM_KEYS: 'memory',
    },
  })
  try {
    const page = await app.firstWindow()
    const pageErrors: string[] = []
    page.on('pageerror', error => pageErrors.push(error.stack ?? error.message))
    await check(app, page, userData)
    expect(pageErrors).toEqual([])
  } finally {
    await app.evaluate(({ app: a }) => a.exit(0)).catch(() => {})
    await app.close().catch(() => {})
  }
}

async function saveShot(app: ElectronApplication, name: string): Promise<void> {
  const dir = process.env.SCRIPTORIUM_SHOTS
  if (!dir) return
  mkdirSync(dir, { recursive: true })
  const png = await app.evaluate(async ({ BrowserWindow }) =>
    (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'),
  )
  writeFileSync(path.join(dir, `${name}.png`), Buffer.from(png, 'base64'))
}

test('installed Windows welcome screen, native menu, and bundled claude.exe', async () => {
  await withInstalledApp(null, async (app, page) => {
    await expect(page.locator('.welcome h1')).toHaveText('Scriptorium')
    expect(await page.evaluate(() => document.documentElement.dataset.platform)).toBe('win32')
    await expect(page.getByRole('button', { name: 'Open Paper…', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'New Paper…', exact: true })).toBeVisible()
    const native = await app.evaluate(({ Menu }) => {
      const items = Menu.getApplicationMenu()?.items ?? []
      const sidebar = items.find(item => item.label === 'View')?.submenu?.items.find(item => item.label === 'Toggle Sidebar')
      const claude = process.getBuiltinModule('path').join(process.resourcesPath, 'app.asar.unpacked',
        'node_modules', '@anthropic-ai', 'claude-agent-sdk-win32-x64', 'claude.exe')
      return {
        firstMenu: items[0]?.label,
        fileHasQuit: items[0]?.submenu?.items.some(item => item.role === 'quit'),
        sidebarShortcut: sidebar?.accelerator,
        bundledClaude: process.getBuiltinModule('fs').existsSync(claude),
      }
    })
    expect(native).toEqual({ firstMenu: 'File', fileHasQuit: true, sidebarShortcut: 'CmdOrCtrl+B', bundledClaude: true })
    await saveShot(app, '01-welcome-win')
  })
})

test('packaged Scriptorium.exe opens a paper, renders HTML & PDF via real Quarto/TinyTeX, edits/saves, and shows Windows assistant UI', async () => {
  test.setTimeout(450_000)
  const paper = makeSmokePaper()
  await withInstalledApp(paper, async (app, page, userData) => {
    const backend = page.locator('.status-item', { hasText: 'Backend ready' })
    await expect(backend).toBeVisible()
    const installedVersion = await app.evaluate(({ app: a }) => a.getVersion())
    await expect(backend).toHaveAttribute('title', `scriptorium ${installedVersion}`)
    await expect(page.locator('.file-row .file-name')).toHaveText([
      'manuscript.qmd', '_introduction.qmd', '_results.qmd', 'SI.qmd', '_quarto.yml', 'references.bib', 'scriptorium.toml',
    ])
    const status = page.locator('.status-render')
    await expect(status).toContainText('Preview rendered', { timeout: 90_000 })
    const shadows = path.join(userData, 'cache', 'shadows')
    const [shadow] = readdirSync(shadows)
    const output = path.join(shadows, shadow, '_output')
    const htmlFile = path.join(output, 'manuscript.html')
    const html = readFileSync(htmlFile, 'utf8')
    expect(html).toContain('Thompson sampling searches over reagents')
    expect(html).toContain('Journal of Tests')
    expect(html).not.toContain('[@smith2020]')
    await expect.poll(() => inPreview(page, 'document.querySelector("h1.title")?.textContent').catch(() => null))
      .toBe('A paper for testing')
    expect(gitStatus(paper)).toBe('')
    await saveShot(app, '02-preview-win')

    await page.locator('.file-row', { hasText: '_results.qmd' }).click()
    await expect(page.locator('.tab.active')).toContainText('_results.qmd')
    await page.locator('.cm-content').click()
    await page.keyboard.press('Control+End')
    const sentence = 'Windows installer smoke sentence.'
    await page.keyboard.type(`\n${sentence}\n`)
    const dirty = page.locator('.tab.active .tab-close.dirty')
    await expect(dirty).toBeVisible()
    const saveShortcut = await app.evaluate(({ Menu }) =>
      Menu.getApplicationMenu()?.items.find(item => item.label === 'File')
        ?.submenu?.items.find(item => item.label === 'Save')?.accelerator,
    )
    expect(saveShortcut).toBe('CmdOrCtrl+S')
    await menu(app, 'save')
    await expect(dirty).toHaveCount(0)
    expect(readFileSync(path.join(paper, 'sections', '_results.qmd'), 'utf8')).toContain(sentence)
    await expect.poll(() => existsSync(htmlFile) ? readFileSync(htmlFile, 'utf8') : '', { timeout: 90_000 })
      .toContain(sentence)
    await menu(app, 'render-pdf')
    await expect(status).toContainText('PDF rendered', { timeout: 180_000 })
    expect(statSync(path.join(output, 'manuscript.pdf')).size).toBeGreaterThan(0)
    await expect(page.locator('.segmented button.on', { hasText: 'PDF' })).toBeVisible()
    await saveShot(app, '03-pdf-win')

    const assistant = page.locator('aside.dock.assistant')
    if (await assistant.count() === 0) await menu(app, 'toggle-chat')
    await expect(assistant).toBeVisible()
    const hide = assistant.getByRole('button', { name: 'Hide the assistant' })
    await expect(hide).toHaveAttribute('title', /Ctrl\+Alt\+K/)
    await expect(hide).not.toHaveAttribute('title', /⌘/)
    await assistant.locator('button.picker-button[aria-haspopup="dialog"]').click()
    const choices = page.getByRole('dialog', { name: 'Assistant, model and effort' }).getByRole('radiogroup', { name: 'Assistant', exact: true })
    await expect(choices).toContainText('On this PC')
    await expect(choices).not.toContainText('On this Mac')
    await page.keyboard.press('Escape')
    await expect(assistant.locator('.agent-picker-button')).toContainText('General Assistant')
    await saveShot(app, '04-assistant-win')
  })
})

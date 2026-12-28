import { execFileSync } from 'node:child_process'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { version } from '../package.json'
import { inPreview, launch, makePaper, menu, quit, rendered, shot, type Running } from './helpers'

/** Quarto finishes before Chromium paints the guest page. Inspect the guest's
 * actual compositor surface before capturing the entire window for acceptance. */
async function waitForPreview(running: Running, format: 'html' | 'pdf') {
  const view = await running.page.locator('webview:visible').first().boundingBox()
  expect(view).toBeTruthy()
  const rect = { x: Math.ceil(view!.x), y: Math.ceil(view!.y), width: Math.floor(view!.width), height: Math.floor(view!.height) }
  await expect.poll(() => running.app.evaluate(async ({ BrowserWindow }, { rect, format }) => {
    const pixels = (await BrowserWindow.getAllWindows()[0].capturePage(rect)).toBitmap()
    let ink = 0
    let white = 0
    for (let i = 0; i < pixels.length; i += 4) {
      const b = pixels[i], g = pixels[i + 1], r = pixels[i + 2]
      if (r > 245 && g > 245 && b > 245) white++
      if (format === 'pdf' ? b > r + 40 && r < 100 && g > r + 10 : r < 100 && g < 100 && b < 100) ink++
    }
    return white > 1000 && ink > 200
  }, { rect, format })).toBe(true)
}

test('a bundled first launch prepares LaTeX and creates and renders a paper', async () => {
  test.skip(process.env.SCRIPTORIUM_BUNDLE_E2E !== '1', 'requires the native vendor payload and paper Python dependencies')
  test.setTimeout(600_000)
  const home = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-first-launch-'))
  const env: Record<string, string> = process.platform === 'win32'
    ? { USERPROFILE: home, LOCALAPPDATA: path.join(home, 'AppData', 'Local'), APPDATA: path.join(home, 'AppData', 'Roaming'), PATH: path.join(process.env.SystemRoot!, 'System32') }
    : { HOME: home, PATH: '/usr/bin:/bin' }
  const running = await launch(null, undefined, { toolchain: { emptyGitIdentity: true, env: { ...env, SCRIPTORIUM_NO_SYSTEM_TOOLS: '1', UV_PYTHON_DOWNLOADS: 'never', UV_PYTHON_INSTALL_DIR: path.join(home, 'managed-python') } } })
  const { page } = running
  try {
    const setup = page.getByRole('dialog', { name: 'Setup', exact: true })
    await page.getByRole('button', { name: /Preparing LaTeX/ }).click()
    await expect(setup).toBeVisible()
    const state = await page.evaluate(() => window.api.setup())
    for (const row of state.rows) {
      console.log(row.label, row.source, row.path)
      expect(row.source).toBe('bundled')
    }
    await expect(setup.getByRole('progressbar')).toBeVisible()
    if (process.env.SCRIPTORIUM_SHOTS) {
      mkdirSync(process.env.SCRIPTORIUM_SHOTS, { recursive: true })
      await page.screenshot({ path: path.join(process.env.SCRIPTORIUM_SHOTS, '01-preparing-latex.png') })
    }
    await expect(setup.getByRole('progressbar')).toHaveCount(0, { timeout: 90_000 })
    await expect(setup.getByRole('alert')).toHaveCount(0)
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme })
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      if (process.env.SCRIPTORIUM_SHOTS) await page.screenshot({ path: path.join(process.env.SCRIPTORIUM_SHOTS, '02-setup-' + theme + '.png') })
    }
    await setup.getByRole('button', { name: 'Done' }).click()
    await page.getByRole('button', { name: 'New Paper…' }).click()
    const form = page.getByRole('dialog', { name: 'New paper' })
    await form.getByRole('radio', { name: /JCTC|Journal of Chemical Theory/i }).click()
    await form.locator('[name=title]').fill('Bundled paper')
    await form.locator('[name=author_name]').fill('Test Author')
    await form.locator('[name=author_email]').fill('test@example.org')
    await form.locator('[name=parent]').fill(home)
    await expect(form.locator('.np-tree-name').filter({ hasText: /^manuscript\.qmd$/ })).toBeVisible()
    await shot(running, '03-new-paper')
    if (process.env.SCRIPTORIUM_SHOTS) {
      await form.locator('.np-sub').filter({ has: page.locator('[name=python_version]') }).screenshot({
        path: path.join(process.env.SCRIPTORIUM_SHOTS, '03-python.png'),
      })
    }
    await form.getByRole('button', { name: 'Create', exact: true }).click()
    await expect(page.locator('.titlebar-title')).toHaveText('bundled-paper', { timeout: 150_000 })
    await expect(page.getByText('Backend ready', { exact: true })).toHaveAttribute('title', `scriptorium ${version}`)
    const git = state.rows.find(row => row.key === 'gitPath')!.path
    const folder = path.join(home, 'bundled-paper')
    const answers = readFileSync(path.join(folder, '.copier-answers.yml'), 'utf8')
    expect(answers).toContain('_src_path: scriptorium:paper-template')
    expect(answers).toContain(`_commit: v${version}`)
    const python = path.join(folder, process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python')
    const base = execFileSync(python, ['-IB', '-c', 'import sys; assert sys.version_info[:2] == (3, 13); print(sys._base_executable)'], { encoding: 'utf8' }).trim()
    expect(realpathSync(base)).toBe(realpathSync(state.rows[0].path))
    expect(existsSync(path.join(home, 'managed-python'))).toBe(false)
    console.log('Paper base interpreter:', base)
    expect(execFileSync(git, ['config', '--local', 'user.email'], { cwd: folder, encoding: 'utf8' }).trim()).toBe('test@example.org')
    expect(execFileSync(git, ['log', '-1', '--format=%an'], { cwd: folder, encoding: 'utf8' }).trim()).toBe('Test Author')
    if (process.platform !== 'win32') {
      const processes = execFileSync('/bin/ps', ['-Ao', 'command='], { encoding: 'utf8' })
      const serve = processes.split('\n').find(line => line.includes('scriptorium serve --paper ' + home))
      console.log(serve)
      expect(serve).toContain(state.rows[0].path + ' -I -B -m scriptorium serve')
    }
    await expect(page.locator('.status-render')).toContainText('Preview rendered', { timeout: 90_000 })
    await expect.poll(() => inPreview<string>(page, 'document.querySelector("h1.title")?.textContent')).toBe('Bundled paper')
    if (process.env.SCRIPTORIUM_SHOTS) await waitForPreview(running, 'html')
    await shot(running, '04-html')
    await page.locator('.file-row', { hasText: '_results.qmd' }).click()
    await page.locator('.cm-run-button[data-label="fig-example"]').click()
    await expect(page.locator('.cm-fig-out[data-label="fig-example"] img')).toBeVisible({ timeout: 60_000 })
    if (process.env.SCRIPTORIUM_SHOTS) {
      await page.locator('.cm-fig-out[data-label="fig-example"]').screenshot({
        path: path.join(process.env.SCRIPTORIUM_SHOTS, '05-figure-cell.png'),
      })
    }
    await menu(running.app, 'render-pdf')
    await expect(page.locator('.status-render')).toContainText('PDF rendered', { timeout: 90_000 })
    await page.locator('.format-button').click()
    await page.locator('.format-group', { hasText: 'this paper’s journal' }).locator('.format-item').first().click()
    await expect(page.locator('.format-button')).toHaveText(/J\. Chem\. Theory Comput\. · journal layout/)
    const formats = path.join(running.userData, 'cache', 'formats')
    await expect.poll(() => existsSync(formats) && readdirSync(formats).some(key =>
      existsSync(path.join(formats, key, 'jctc-journal', 'manuscript.pdf'))), { timeout: 150_000 }).toBe(true)
    await expect(page.locator('.status-render')).toContainText('PDF rendered', { timeout: 150_000 })
    const pdf = path.join(formats, readdirSync(formats)[0], 'jctc-journal', 'manuscript.pdf')
    if (process.env.SCRIPTORIUM_SHOTS) {
      await waitForPreview(running, 'pdf')
      await shot(running, '06-jctc')
    }
    if (process.env.SCRIPTORIUM_SHOTS) copyFileSync(pdf, path.join(process.env.SCRIPTORIUM_SHOTS, 'jctc.pdf'))

    appendFileSync(path.join(folder, 'sections/_introduction.qmd'), '\nThe revised paper compares both groups.\n')
    execFileSync(git, ['commit', '-qm', 'Revise introduction', '--', 'sections/_introduction.qmd'], { cwd: folder })
    await menu(running.app, 'show-history')
    const entry = page.locator('.history-section .hist-entry', { hasText: 'Scaffold from' })
    await entry.locator('.hist-entry-row').click()
    await entry.getByRole('button', { name: 'Changes as PDF' }).click()
    const diff = page.getByRole('region', { name: 'PDF changes' })
    await expect(diff.locator('webview')).toBeVisible({ timeout: 240_000 })
    await diff.getByRole('button', { name: 'Open externally' }).click()
    const opened = () => running.app.evaluate(() => (globalThis as { scriptoriumOpened?: string }).scriptoriumOpened ?? '')
    await expect.poll(opened, { timeout: 240_000 }).toMatch(/diff-since-.*\.pdf$/)
    expect(readFileSync(await opened()).subarray(0, 5).toString()).toBe('%PDF-')
    if (process.env.SCRIPTORIUM_SHOTS) copyFileSync(await opened(), path.join(process.env.SCRIPTORIUM_SHOTS, 'diff.pdf'))
    await shot(running, '07-history-diff')
  } finally {
    console.log('Paper and first-run home:', home)
    await quit(running)
  }
})

test('bundled tools precede the login PATH and an explicit backend takes precedence', async () => {
  test.skip(process.env.SCRIPTORIUM_LOGIN_E2E !== '1', 'requires a vendor payload and an editable scriptorium on the login PATH')
  const options = { toolchain: { env: { PYTHONDONTWRITEBYTECODE: '1' } } }
  const data = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-login-'))
  const paper = makePaper()
  // Ask the engine that actually typesets the PDF for its binary directory.
  // The test document is copied into the renderer's shadow before it is compiled.
  appendFileSync(path.join(paper, 'manuscript.qmd'), '\n```{=latex}\n' + String.raw`\directlua{local f=assert(io.open("engine-origin.txt","w")); f:write(kpse.var_value("SELFAUTOLOC")); f:close()}` + '\n```\n')
  appendFileSync(path.join(paper, '_quarto.yml'), '\npdf-engine: lualatex\n')
  writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ backendCommand: 'scriptorium' }))
  for (const explicit of [false, true]) {
    const running = await launch(paper, data, options)
    try {
      await expect(running.page.locator('.file-row').first()).toBeVisible()
      const state = await running.page.evaluate(() => window.api.setup())
      for (const row of state.rows) {
        console.log(row.label, row.source, row.path)
        expect(row.source).toBe(explicit && row.key === 'backendOverride' ? 'own' : 'bundled')
      }
      const backend = state.rows.find(row => row.key === 'backendOverride')!
      const ps = execFileSync('/bin/ps', ['-Ao', 'command='], { encoding: 'utf8' })
      const serve = ps.split('\n').find(line => line.includes('serve --paper ' + paper) && line.includes(backend.path))
      console.log(serve)
      expect(serve).toBeTruthy()
      if (!explicit) {
        await menu(running.app, 'render-pdf')
        await expect(running.page.locator('.status-render')).toContainText('PDF rendered', { timeout: 120_000 })
        const origin = readFileSync(path.resolve(path.dirname(rendered(running, 'manuscript.pdf')), '../engine-origin.txt'), 'utf8')
        console.log('PDF engine directory:', origin)
        await shot(running, '08-login-pdf')
        if (process.env.SCRIPTORIUM_SHOTS) copyFileSync(rendered(running, 'manuscript.pdf'), path.join(process.env.SCRIPTORIUM_SHOTS, 'login.pdf'))
        expect(realpathSync(origin)).toBe(realpathSync(state.rows.find(row => row.key === 'texBin')!.path))
        await running.page.evaluate(() => window.api.updateSettings({ backendOverride: 'scriptorium' }))
      }
      await expect.poll(async () => (await running.page.evaluate(() => window.api.setup())).progress).toBe(null)
    } finally { await quit(running) }
  }
})

test('the installed app keeps the released app’s backend choice when migrating settings', async () => {
  test.skip(!process.env.SCRIPTORIUM_PACKAGED_PYTHON, 'requires the installed app')
  const data = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-settings-compat-'))
  const settings = path.join(data, 'settings.json')
  const fixture = process.env.SCRIPTORIUM_COMPAT_SETTINGS
  if (fixture) copyFileSync(fixture, settings)
  else writeFileSync(settings, JSON.stringify({ backendCommand: 'scriptorium' }))
  const running = await launch(makePaper(), data, { mode: null, toolchain: { env: {} } })
  try {
    await expect(running.page.getByText('Backend ready', { exact: true })).toHaveAttribute('title', `scriptorium ${version}`)
    const state = await running.page.evaluate(() => window.api.setup())
    const backend = state.rows.find(row => row.key === 'backendOverride')
    expect(backend?.source).toBe('bundled')
    expect(realpathSync(backend!.path)).toBe(realpathSync(process.env.SCRIPTORIUM_PACKAGED_PYTHON!))
    await running.page.evaluate(() => window.api.updateSettings({ backendOverride: '' }))
  } finally {
    await quit(running)
  }
  const saved = JSON.parse(readFileSync(settings, 'utf8'))
  expect(saved).toMatchObject({ backendOverride: '', backendCommand: 'scriptorium' })
  console.log('Migrated test settings:', settings)
})

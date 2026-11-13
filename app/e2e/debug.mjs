// Launch the built app on a folder, print what the window logs, and save a screenshot.
// usage: node e2e/debug.mjs <paper-folder> <screenshot.png> [seconds]
import { mkdtempSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron } from '@playwright/test'

const [paper, shot, seconds = '8'] = process.argv.slice(2)
const data = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-data-'))
const appDir = path.resolve(import.meta.dirname, '..')
const { HOME, USER, SHELL, TMPDIR } = process.env
const bare = { HOME, USER, SHELL, TMPDIR, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }
// DEBUG_EXE: the packaged app's executable, to try that instead of the build in out/
const exe = process.env.DEBUG_EXE
const app = await _electron.launch({
  ...(exe ? { executablePath: exe } : {}),
  args: exe ? [paper] : [appDir, paper],
  cwd: appDir,
  // DEBUG_BARE_ENV: the little an app started from Finder gets, to check that it finds its tools itself
  env: { ...(process.env.DEBUG_BARE_ENV ? bare : process.env), SCRIPTORIUM_USER_DATA: data, SCRIPTORIUM_CACHE: path.join(data, 'cache'), SCRIPTORIUM_NO_FOCUS: '1',
    // never the Zotero of whoever is at this computer, unless one is named
    SCRIPTORIUM_ZOTERO: process.env.SCRIPTORIUM_ZOTERO ?? 'http://127.0.0.1:9' },
})
app.process().stderr.on('data', (d) => process.stdout.write('[main] ' + d))
if (process.env.DEBUG_DARK) await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'dark'))
const page = await app.firstWindow()
page.on('console', (m) => console.log('[window]', m.type(), m.text()))
page.on('pageerror', (e) => console.log('[window error]', e.message))
await page.waitForTimeout(Number(seconds) * 1000)
if (process.env.DEBUG_MENU) {
  // a menu command to choose once the paper is open, then a second wait
  await app.evaluate(({ BrowserWindow }, a) => BrowserWindow.getAllWindows()[0].webContents.send('menu', a), process.env.DEBUG_MENU)
  await page.waitForTimeout(Number(process.env.DEBUG_WAIT ?? seconds) * 1000)
}
if (process.env.DEBUG_EVAL) console.log('[eval]', JSON.stringify(await page.evaluate(process.env.DEBUG_EVAL)))
console.log('[text]', (await page.locator('body').innerText()).slice(0, 1500))
// the window as the compositor draws it; page.screenshot misplaces a <webview>'s content
const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
writeFileSync(shot, Buffer.from(png, 'base64'))
console.log('[cache]', path.join(data, 'cache'))
await app.close()

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { githubCalls, launch, makePaper, quit, redirectGitHub, shot, type Running } from './helpers'

const git = (repo: string, ...args: string[]): string => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()

const REPOS = {
  'jsmith/test-paper': { private: true, description: 'Thompson sampling manuscript', updated: '2026-12-03T09:00:00Z' },
  'jsmith/notes': { private: false, description: 'Reading notes', updated: '2026-11-20T09:00:00Z' },
  'jdoe/docking-si': { private: false, description: 'Supporting information for the docking paper', updated: '2026-10-01T09:00:00Z' },
}

const scratch: string[] = []

function folder(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-e2e-gh-'))
  scratch.push(dir)
  return dir
}

/** A bare repository holding the test paper, for the stand-in to be "GitHub": the paper's own history, on disk. */
function bareOfPaper(): string {
  const paper = makePaper()
  scratch.push(path.dirname(paper))
  const bare = path.join(folder(), 'remote.git')
  execFileSync('git', ['clone', '-q', '--bare', paper, bare])
  return bare
}

async function snap(running: Running, name: string): Promise<void> {
  const theme = process.env.SCRIPTORIUM_THEME
  await shot(running, theme ? `${name}-${theme}` : name)
}

test.describe('Open from GitHub', () => {
  let running: Running
  let page: Page

  const dialog = (): Locator => page.getByRole('dialog', { name: 'Open from GitHub' })
  const rows = (): Locator => dialog().getByRole('listitem')

  /** The folder chooser answers with `chosen`, as if the person had picked it. */
  async function picksFolder(chosen: string): Promise<void> {
    await running.app.evaluate(({ dialog: d }, folderPath) => {
      d.showOpenDialog = (async () => ({ canceled: false, filePaths: [folderPath] })) as typeof d.showOpenDialog
    }, chosen)
  }

  test.afterEach(async () => {
    if (running) await quit(running)
    while (scratch.length) rmSync(scratch.pop()!, { recursive: true, force: true })
  })

  test('signed out goes through the one-time code, then lists the repositories', async () => {
    running = await launch(null, undefined, { github: { login: null, repos: REPOS, control: { login_delay: 3 } } })
    page = running.page
    await page.getByRole('button', { name: 'Open from GitHub…' }).click()
    await expect(dialog()).toBeVisible()
    await expect(dialog()).toContainText('Sign in to GitHub to see the repositories you can open')
    await dialog().getByRole('button', { name: 'Sign in to GitHub' }).click()
    // the one-time code, large, with Copy and Open GitHub, and a waiting line
    await expect(dialog().getByLabel('One-time code')).toHaveText(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/, { timeout: 30_000 })
    await expect(dialog().getByRole('button', { name: 'Copy' })).toBeVisible()
    await expect(dialog().getByRole('button', { name: 'Open GitHub' })).toBeVisible()
    await expect(dialog()).toContainText('Waiting for you to finish in the browser')
    await expect(rows()).toHaveCount(0)
    await expect(rows().first()).toBeVisible({ timeout: 60_000 })
    await expect(rows()).toHaveCount(3)
    await expect(dialog()).toContainText('Signed in as @jsmith')
    expect(githubCalls(running).some((c) => c.argv.includes('login') || c.argv[0] === 'auth')).toBe(true)
  })

  test('the search narrows the list, private ones are marked', async () => {
    running = await launch(null, undefined, { github: { repos: REPOS } })
    page = running.page
    await page.getByRole('button', { name: 'Open from GitHub…' }).click()
    await expect(rows()).toHaveCount(3, { timeout: 60_000 })
    await expect(rows().filter({ hasText: 'jsmith/test-paper' })).toContainText('Private')
    await expect(rows().filter({ hasText: 'jsmith/notes' })).not.toContainText('Private')
    await snap(running, 'F8-open-from-github-list')
    const search = dialog().getByRole('textbox', { name: 'Search your repositories' })
    await search.fill('DOCKING')
    await expect(rows()).toHaveCount(1)
    await expect(rows().first()).toContainText('jdoe/docking-si')
    await search.fill('thompson')
    await expect(rows()).toHaveCount(1)
    await expect(rows().first()).toContainText('jsmith/test-paper')
    await search.fill('nothing like this')
    await expect(rows()).toHaveCount(0)
    await expect(dialog()).toContainText('None of your 3 repositories matches')
    await search.fill('')
    await expect(rows()).toHaveCount(3)
    // Clone and Open waits for a repository and a folder
    await expect(dialog().getByRole('button', { name: 'Clone and Open' })).toBeDisabled()
  })

  test('cloning into a chosen folder shows the whole folder, then opens the paper', async () => {
    const bare = bareOfPaper()
    const parent = folder()
    running = await launch(null, undefined, { github: { repos: REPOS } })
    page = running.page
    redirectGitHub(running, 'jsmith/test-paper', bare)
    await picksFolder(parent)
    await page.getByRole('button', { name: 'Open from GitHub…' }).click()
    await expect(rows()).toHaveCount(3, { timeout: 60_000 })
    await rows().filter({ hasText: 'jsmith/test-paper' }).click()
    await dialog().getByRole('button', { name: 'Choose Folder…' }).click()
    // where it will go, in full
    await expect(dialog().getByTestId('clone-folder')).toContainText(path.join(parent, 'test-paper'))
    await expect(dialog().getByRole('textbox', { name: 'The folder to put the paper in' })).toHaveValue(parent)
    await expect(dialog()).toContainText('still opens, as a plain folder')
    // the copying is slowed in the main process so that its log can be seen (the real copy is far faster)
    await running.app.evaluate(({ ipcMain }) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => Promise<unknown>> })._invokeHandlers
      const real = handlers.get('github:clone')!
      ipcMain.removeHandler('github:clone')
      ipcMain.handle('github:clone', async (...a: unknown[]) => {
        const out = await (real as (...x: unknown[]) => Promise<unknown>)(...a)
        await new Promise((r) => setTimeout(r, 2500))
        return out
      })
    })
    await dialog().getByRole('button', { name: 'Clone and Open' }).click()
    await expect(dialog().getByLabel('What is being copied')).toContainText('Cloning into', { timeout: 30_000 })
    await snap(running, 'F9-open-from-github-clone-log')
    // then the paper opens like any other
    await expect(page.locator('.file-row', { hasText: '_results.qmd' })).toBeVisible({ timeout: 90_000 })
    await expect(dialog()).toHaveCount(0)
    expect(existsSync(path.join(parent, 'test-paper', 'manuscript.qmd'))).toBe(true)
    expect(git(path.join(parent, 'test-paper'), 'config', '--get', 'remote.origin.url')).toBe('https://github.com/jsmith/test-paper.git')
  })

  test('a folder that has something in it gives a sentence, and nothing is copied', async () => {
    const bare = bareOfPaper()
    const parent = folder()
    mkdirSync(path.join(parent, 'test-paper'))
    writeFileSync(path.join(parent, 'test-paper', 'mine.txt'), 'something of mine\n')
    running = await launch(null, undefined, { github: { repos: REPOS } })
    page = running.page
    redirectGitHub(running, 'jsmith/test-paper', bare)
    await picksFolder(parent)
    await page.getByRole('button', { name: 'Open from GitHub…' }).click()
    await expect(rows()).toHaveCount(3, { timeout: 60_000 })
    await rows().filter({ hasText: 'jsmith/test-paper' }).click()
    await dialog().getByRole('button', { name: 'Choose Folder…' }).click()
    await dialog().getByRole('button', { name: 'Clone and Open' }).click()
    await expect(dialog().getByRole('alert')).toContainText('test-paper already exists there and has things in it', { timeout: 30_000 })
    await expect(dialog()).toBeVisible() // the window stays: another folder can be chosen
    expect(readFileSync(path.join(parent, 'test-paper', 'mine.txt'), 'utf8')).toBe('something of mine\n')
    expect(existsSync(path.join(parent, 'test-paper', 'manuscript.qmd'))).toBe(false)
    await expect(page.locator('.file-row')).toHaveCount(0)
  })

  test('a repository that is not a Scriptorium paper opens as a folder', async () => {
    const plain = path.join(folder(), 'plain')
    mkdirSync(plain)
    writeFileSync(path.join(plain, 'README.md'), '# Notes\n')
    git(plain, 'init', '-q', '-b', 'main')
    git(plain, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'add', '-A')
    git(plain, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'notes')
    const bare = path.join(folder(), 'plain.git')
    execFileSync('git', ['clone', '-q', '--bare', plain, bare])
    const parent = folder()
    running = await launch(null, undefined, { github: { repos: REPOS } })
    page = running.page
    redirectGitHub(running, 'jsmith/notes', bare)
    await picksFolder(parent)
    await page.getByRole('button', { name: 'Open from GitHub…' }).click()
    await expect(rows()).toHaveCount(3, { timeout: 60_000 })
    await rows().filter({ hasText: 'jsmith/notes' }).click()
    await dialog().getByRole('button', { name: 'Choose Folder…' }).click()
    await dialog().getByRole('button', { name: 'Clone and Open' }).click()
    await expect(dialog()).toHaveCount(0, { timeout: 90_000 })
    expect(existsSync(path.join(parent, 'notes', 'README.md'))).toBe(true)
    // it is open, the way any folder is: the editor offers to set it up for Scriptorium
    await expect(page.getByText('This folder is not set up for Scriptorium yet.')).toBeVisible({ timeout: 30_000 })
    await expect(page.getByRole('button', { name: 'Set Up This Folder…' })).toBeVisible()
  })
})

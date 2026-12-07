import { execFileSync } from 'node:child_process'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { githubControl, githubState, gitStatus, launch, ledgerEntry, makePaper, menu, quit, shot, type Running } from './helpers'

const git = (repo: string, ...args: string[]): string => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()

const INTRO = 'sections/_introduction.qmd'
const RESULTS = 'sections/_results.qmd'
const LINE4 = 'Thompson sampling searches over reagents instead of products [@smith2020].'
const SLUG = 'jsmith/test-paper'
const CLOSING = 'This closing sentence of the introduction sits far down the page.'

/** The two computers of the tests: the author's paper, Jane Doe's copy of it, and the bare repository between them (all
 * on disk in a scratch folder: nothing reaches any network, and git's configuration is never touched but these two). */
interface Pair {
  paper: string
  jane: string
  bare: string
  root: string
}

const made: string[] = []

function pair(options: { reviews?: boolean; github?: boolean } = {}): Pair {
  const paper = makePaper(options)
  const root = path.dirname(paper)
  made.push(root)
  git(paper, 'config', 'user.name', 'Test Author')
  git(paper, 'config', 'user.email', 'author@example.org')
  git(paper, 'config', 'commit.gpgsign', 'false')
  const bare = path.join(root, 'remote.git')
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare])
  // a paper that GitHub knows: its address is GitHub's, and git is told (in this paper's own configuration) to find it in the bare repository
  if (options.github) {
    git(paper, 'remote', 'add', 'origin', `https://github.com/${SLUG}.git`)
    git(paper, 'config', `url.${bare}.insteadOf`, `https://github.com/${SLUG}.git`)
  } else git(paper, 'remote', 'add', 'origin', bare)
  git(paper, 'push', '-q', '-u', 'origin', 'main')
  const jane = path.join(root, 'jane')
  execFileSync('git', ['clone', '-q', bare, jane])
  git(jane, 'config', 'user.name', 'Jane Doe')
  git(jane, 'config', 'user.email', 'jdoe@example.org')
  git(jane, 'config', 'commit.gpgsign', 'false')
  return { paper, jane, bare, root }
}

function change(repo: string, rel: string, from: string, to: string): void {
  const file = path.join(repo, rel)
  const text = readFileSync(file, 'utf8')
  if (!text.includes(from)) throw new Error(`${rel} has no "${from}"`)
  writeFileSync(file, text.replace(from, to))
}

/** A version of the author's, made in Terminal. */
function mine(p: Pair, rel: string, from: string, to: string, message: string): void {
  change(p.paper, rel, from, to)
  git(p.paper, 'commit', '-qam', message)
}

/** Jane saves a version and pushes it. */
function janes(p: Pair, rel: string, from: string, to: string, message: string): void {
  change(p.jane, rel, from, to)
  git(p.jane, 'commit', '-qam', message)
  git(p.jane, 'push', '-q', 'origin', 'main')
}

const disk = (p: Pair, rel: string): string => readFileSync(path.join(p.paper, rel), 'utf8')

/** A picture for the coordinator, named for the theme the run is in. */
async function snap(running: Running, name: string): Promise<void> {
  const theme = process.env.SCRIPTORIUM_THEME
  await shot(running, theme ? `${name}-${theme}` : name)
}

test.describe('Getting coauthors’ versions', () => {
  let running: Running
  let page: Page
  let p: Pair

  const dialog = (name: string | RegExp): Locator => page.getByRole('dialog', { name })
  const latest = (): Locator => dialog('Get the latest')
  const choose = (): Locator => dialog('Choose what to keep')

  async function start(): Promise<void> {
    running = await launch(p.paper)
    page = running.page
    await expect(page.locator('.file-row', { hasText: '_results.qmd' })).toBeVisible({ timeout: 60_000 })
  }

  async function open(file: string): Promise<void> {
    await page.locator('.file-row', { hasText: file }).click()
    await expect(page.locator('.cm-content')).toHaveAttribute('contenteditable', 'true')
  }

  test.afterEach(async () => {
    if (running) await quit(running)
    while (made.length) rmSync(made.pop()!, { recursive: true, force: true })
  })

  test('a coauthor’s version shows as ↓ 1 after a fetch, and arrives through Get the Latest', async () => {
    p = pair()
    janes(p, RESULTS, 'every library', 'all six libraries', 'Tighten the results')
    await start()
    await open('_results.qmd')
    const item = page.locator('.statusbar .sync-incoming')
    await expect(item).toHaveText('↓ 1', { timeout: 60_000 })
    expect(git(p.paper, 'log', '-1', '--format=%s')).toBe('draft') // looking changed nothing

    await item.click()
    const d = latest()
    await expect(d).toContainText('Your coauthors have 1 version', { timeout: 60_000 })
    await expect(d).toContainText('Tighten the results')
    await expect(d.locator('.sync-version').first()).toContainText('Jane Doe') // who made it
    await expect(d).toContainText(RESULTS)
    await snap(running, 'F1-get-the-latest-preview')
    await d.getByRole('button', { name: 'Get the Latest', exact: true }).click()
    await expect(d.getByRole('status')).toContainText('Brought in 1 version from your coauthors, which changed 1 file', { timeout: 60_000 })
    await expect(page.locator('.cm-content')).toContainText('all six libraries')
    expect(disk(p, RESULTS)).toContain('all six libraries')
    expect(git(p.paper, 'log', '-1', '--format=%s')).toBe('Tighten the results')
    await d.getByRole('button', { name: 'Done' }).click()
    await expect(d).toBeHidden()
    await expect(item).toHaveCount(0)
    expect(gitStatus(p.paper)).toBe('')
  })

  test('already up to date says so, and the menu opens it', async () => {
    p = pair()
    await start()
    await menu(running.app, 'get-latest')
    await expect(latest().getByRole('status')).toContainText('You already have the latest', { timeout: 60_000 })
    await latest().getByRole('button', { name: 'Done' }).click()
  })

  test('typing that is not saved yet is saved first, and kept through a clean merge', async () => {
    p = pair()
    janes(p, INTRO, 'nobody can score', 'no one can score', 'Reword the introduction')
    await start()
    await open('_results.qmd')
    await page.locator('.cm-content').click()
    await page.keyboard.press('Meta+ArrowDown')
    await page.keyboard.type('\nA sentence typed just now.\n')
    await expect(page.locator('.cm-content')).toContainText('A sentence typed just now.')
    expect(disk(p, RESULTS)).not.toContain('typed just now') // still only in the window

    await menu(running.app, 'get-latest')
    const d = latest()
    await expect(d).toContainText('Your coauthors have 1 version', { timeout: 60_000 })
    // saved before it looked: it is on disk now, and not offered as something to lose
    expect(disk(p, RESULTS)).toContain('A sentence typed just now.')
    await d.getByRole('button', { name: 'Get the Latest', exact: true }).click()
    await expect(d.getByRole('status')).toContainText('Brought in 1 version', { timeout: 60_000 })
    expect(disk(p, RESULTS)).toContain('A sentence typed just now.')
    expect(disk(p, INTRO)).toContain('no one can score')
    await expect(page.locator('.cm-content')).toContainText('A sentence typed just now.')
    expect(git(p.paper, 'status', '--porcelain')).toContain('_results.qmd') // still the author's, not yet a version
  })

  test('a file both of you changed is made a version first, then the latest comes in', async () => {
    p = pair()
    janes(p, RESULTS, 'Recovery rose as the window widened', 'Recovery climbed as the window widened', 'Reword the first sentence')
    await start()
    await open('_results.qmd')
    await page.locator('.cm-content').click()
    await page.keyboard.press('Meta+ArrowDown')
    await page.keyboard.type('\nA closing line that Jane never saw.\n')

    await menu(running.app, 'get-latest')
    const d = latest()
    await expect(d).toContainText('Your coauthors have 1 version', { timeout: 60_000 })
    await expect(d).toContainText('you changed it too')
    await expect(d).toContainText('Next you save a version of it')
    await snap(running, 'F2-needs-a-version')
    await d.getByRole('button', { name: 'Save a Version, Then Get the Latest' }).click()
    // the words of the version are the author's to change
    const message = d.locator('#sync-version-message')
    await expect(message).toBeVisible()
    await expect(message).not.toHaveValue('')
    await message.fill('My closing line')
    await snap(running, 'F3-save-a-version-first')
    await d.getByRole('button', { name: 'Save Version and Get the Latest' }).click()
    await expect(d.getByRole('status')).toContainText('Brought in 1 version', { timeout: 60_000 })
    const text = disk(p, RESULTS)
    expect(text).toContain('Recovery climbed as the window widened')
    expect(text).toContain('A closing line that Jane never saw.')
    expect(git(p.paper, 'log', '--format=%s', '-4')).toContain('My closing line')
    expect(git(p.paper, 'log', '--format=%s', '-4')).toContain('Reword the first sentence')
    expect(gitStatus(p.paper)).toBe('')
    await expect(page.locator('.cm-content')).toContainText('Recovery climbed')
    await expect(page.locator('.cm-content')).toContainText('A closing line that Jane never saw.')
  })

  /** The author and Jane each changed the first passage (and, with `two`, the last sentence) differently. */
  async function conflict(two = false): Promise<void> {
    p = pair()
    mine(p, INTRO, LINE4, 'Thompson sampling searches over reagents, not products [@smith2020].', 'My wording')
    janes(p, INTRO, LINE4, 'Thompson sampling searches the reagents, not whole products [@smith2020].', 'Jane’s wording')
    if (two) {
      mine(p, INTRO, CLOSING, 'This closing sentence is mine.', 'My ending')
      change(p.jane, INTRO, CLOSING, 'This closing sentence is Jane’s.')
      git(p.jane, 'commit', '-qam', 'Jane’s ending')
      git(p.jane, 'push', '-q', 'origin', 'main')
    }
    await start()
    await open('_introduction.qmd')
    await expect(page.locator('.statusbar .sync-incoming')).toHaveText('↓ ' + (two ? 2 : 1), { timeout: 60_000 })
    await menu(running.app, 'get-latest')
    const d = latest()
    await expect(d).toContainText('Your coauthors have', { timeout: 60_000 })
    await d.getByRole('button', { name: 'Get the Latest', exact: true }).click()
    await expect(choose()).toBeVisible({ timeout: 60_000 })
  }

  const passage = (k: number, n = 1): Locator => choose().getByRole('group', { name: `Passage ${k} of ${n} in ${INTRO}` })

  test('one conflicting passage: keep mine', async () => {
    await conflict()
    const before = disk(p, INTRO)
    expect(before).toContain('<<<<<<<') // git has left its markers: the window is what keeps them from being used
    await expect(passage(1)).toContainText('searches over reagents, not products')
    await expect(passage(1)).toContainText('searches the reagents, not whole products')
    await expect(choose()).toContainText('1 choice left to make in 1 file')
    await expect(choose().getByRole('button', { name: 'Finish' })).toBeDisabled()
    await passage(1).getByRole('button', { name: 'Keep mine' }).click()
    await expect(choose()).toContainText('Everything is decided')
    await choose().getByRole('button', { name: 'Finish' }).click()
    await expect(latest().getByRole('status')).toContainText('Done: 1 version from your coauthors is in', { timeout: 60_000 })
    const text = disk(p, INTRO)
    expect(text).toContain('Thompson sampling searches over reagents, not products [@smith2020].')
    expect(text).not.toContain('<<<<<<<')
    expect(text).not.toContain('whole products')
    expect(git(p.paper, 'log', '-1', '--format=%P').split(' ')).toHaveLength(2) // a version with both histories
    expect(gitStatus(p.paper)).toBe('')
    await expect(page.locator('.cm-content')).toContainText('over reagents, not products')
    await expect(page.locator('.cm-content')).not.toContainText('<<<<<<<')
  })

  test('one conflicting passage: keep theirs', async () => {
    await conflict()
    await passage(1).getByRole('button', { name: 'Keep theirs' }).click()
    await choose().getByRole('button', { name: 'Finish' }).click()
    await expect(latest().getByRole('status')).toContainText('Done: 1 version', { timeout: 60_000 })
    const text = disk(p, INTRO)
    expect(text).toContain('Thompson sampling searches the reagents, not whole products [@smith2020].')
    expect(text).not.toContain('over reagents, not products')
    expect(git(p.paper, 'log', '-1', '--format=%P').split(' ')).toHaveLength(2)
    expect(gitStatus(p.paper)).toBe('')
  })

  test('one conflicting passage: keep both, and the result can be edited first', async () => {
    await conflict()
    await passage(1).getByRole('button', { name: 'Keep both' }).click()
    const result = passage(1).getByRole('textbox', { name: /What the paper will say here/ })
    await expect(result).toHaveValue(/over reagents, not products.*\n.*whole products/)
    await result.fill('Thompson sampling searches the reagents, not whole products, and not one by one [@smith2020].\n')
    await expect(passage(1).getByRole('button', { name: 'Keep both' })).toHaveAttribute('aria-pressed', 'false') // it is its own text now
    await choose().getByRole('button', { name: 'Finish' }).click()
    await expect(latest().getByRole('status')).toContainText('Done: 1 version', { timeout: 60_000 })
    const text = disk(p, INTRO)
    expect(text).toContain('Thompson sampling searches the reagents, not whole products, and not one by one [@smith2020].')
    expect(text).not.toContain('<<<<<<<')
    expect(gitStatus(p.paper)).toBe('')
    // and a keep-both with no edit
  })

  test('keep both without an edit puts mine, then theirs', async () => {
    await conflict()
    await passage(1).getByRole('button', { name: 'Keep both' }).click()
    await choose().getByRole('button', { name: 'Finish' }).click()
    await expect(latest().getByRole('status')).toContainText('Done: 1 version', { timeout: 60_000 })
    const lines = disk(p, INTRO).split('\n')
    const at = lines.indexOf('Thompson sampling searches over reagents, not products [@smith2020].')
    expect(at).toBeGreaterThan(0)
    expect(lines[at + 1]).toBe('Thompson sampling searches the reagents, not whole products [@smith2020].')
  })

  test('two passages, chosen differently, and the count falls as they are decided', async () => {
    await conflict(true)
    const view = choose()
    await expect(view).toContainText('2 choices left to make in 1 file')
    await expect(view.getByRole('group', { name: `Passage 1 of 2 in ${INTRO}` })).toBeVisible()
    await expect(view.getByRole('group', { name: `Passage 2 of 2 in ${INTRO}` })).toBeVisible()
    await snap(running, 'F4-conflict-two-passages')
    await passage(1, 2).getByRole('button', { name: 'Keep theirs' }).click()
    await expect(view).toContainText('1 choice left to make in 1 file')
    await expect(view.getByRole('button', { name: 'Finish' })).toBeDisabled()
    await passage(2, 2).getByRole('button', { name: 'Keep both' }).click()
    await snap(running, 'F5-conflict-chosen')
    await view.getByRole('button', { name: 'Finish' }).click()
    await expect(latest().getByRole('status')).toContainText('Done: 2 versions from your coauthors are in', { timeout: 60_000 })
    const text = disk(p, INTRO)
    expect(text).toContain('Thompson sampling searches the reagents, not whole products')
    expect(text).not.toContain('over reagents, not products')
    expect(text).toContain('This closing sentence is mine.\nThis closing sentence is Jane’s.')
    expect(gitStatus(p.paper)).toBe('')
  })

  test('Cancel puts the file back exactly as it was', async () => {
    await conflict()
    const before = disk(p, INTRO)
    const head = git(p.paper, 'rev-parse', 'HEAD')
    expect(before).toContain('<<<<<<<') // the merge is under way: markers on disk
    await passage(1).getByRole('button', { name: 'Keep theirs' }).click()
    await choose().getByRole('button', { name: 'Cancel Getting the Latest…' }).click()
    await expect(choose()).toContainText('Everything you chose here is thrown away')
    await choose().getByRole('button', { name: 'Keep Going' }).click()
    await expect(passage(1)).toBeVisible() // nothing was cancelled by asking
    await choose().getByRole('button', { name: 'Cancel Getting the Latest…' }).click()
    await choose().getByRole('button', { name: 'Cancel Getting the Latest', exact: true }).click()
    await expect(latest().getByRole('status')).toContainText('Cancelled. The paper is as it was', { timeout: 60_000 })
    expect(git(p.paper, 'rev-parse', 'HEAD')).toBe(head)
    const text = disk(p, INTRO)
    expect(text).toContain('Thompson sampling searches over reagents, not products [@smith2020].')
    expect(text).not.toContain('<<<<<<<')
    expect(text).not.toContain('whole products')
    expect(gitStatus(p.paper)).toBe('')
    expect(() => git(p.paper, 'rev-parse', '-q', '--verify', 'MERGE_HEAD')).toThrow()
    await expect(page.locator('.cm-content')).toContainText('over reagents, not products')
    await expect(page.locator('.cm-content')).not.toContainText('<<<<<<<')
  })

  test('a paper opened in the middle of getting the latest offers to continue or cancel', async () => {
    p = pair()
    mine(p, INTRO, LINE4, 'Thompson sampling searches over reagents, not products [@smith2020].', 'My wording')
    janes(p, INTRO, LINE4, 'Thompson sampling searches the reagents, not whole products [@smith2020].', 'Jane’s wording')
    git(p.paper, 'fetch', '-q', 'origin')
    try {
      git(p.paper, 'merge', 'origin/main', '--no-edit')
    } catch {
      // the conflict is the point
    }
    expect(git(p.paper, 'rev-parse', '-q', '--verify', 'MERGE_HEAD')).not.toBe('')
    await start()
    const prompt = dialog('Getting the latest is not finished')
    await expect(prompt).toBeVisible({ timeout: 60_000 })
    await expect(prompt).toContainText('some files need a decision')
    await expect(page.locator('.statusbar')).toContainText('Getting the latest is not finished')
    await snap(running, 'F6-unfinished-on-opening')
    // Save a Version waits, and says why
    await menu(running.app, 'save-version')
    await expect(prompt).toContainText('Saving a version waits until this is finished')
    await menu(running.app, 'push-versions')
    await expect(prompt).toContainText('Pushing versions waits until this is finished')
    await page.keyboard.press('Escape')
    await expect(prompt).toBeVisible() // it is not left by accident
    await prompt.getByRole('button', { name: 'Continue' }).click()
    await expect(choose()).toBeVisible()
    await expect(choose()).toContainText('1 choice left to make in 1 file')
    await passage(1).getByRole('button', { name: 'Keep theirs' }).click()
    await choose().getByRole('button', { name: 'Finish' }).click()
    await expect(latest().getByRole('status')).toContainText('Done', { timeout: 60_000 })
    expect(disk(p, INTRO)).toContain('whole products')
    expect(gitStatus(p.paper)).toBe('')
    await latest().getByRole('button', { name: 'Done' }).click()
    await expect(page.locator('.statusbar')).not.toContainText('not finished')
  })

  test('a paper opened mid-merge can cancel it from the first question', async () => {
    p = pair()
    mine(p, INTRO, LINE4, 'Thompson sampling searches over reagents, not products [@smith2020].', 'My wording')
    janes(p, INTRO, LINE4, 'Thompson sampling searches the reagents, not whole products [@smith2020].', 'Jane’s wording')
    git(p.paper, 'fetch', '-q', 'origin')
    const head = git(p.paper, 'rev-parse', 'HEAD')
    try {
      git(p.paper, 'merge', 'origin/main', '--no-edit')
    } catch {
      // the conflict is the point
    }
    await start()
    const prompt = dialog('Getting the latest is not finished')
    await expect(prompt).toBeVisible({ timeout: 60_000 })
    await prompt.getByRole('button', { name: 'Cancel Getting the Latest…' }).click()
    await prompt.getByRole('button', { name: 'Cancel Getting the Latest', exact: true }).click()
    await expect(latest().getByRole('status')).toContainText('Cancelled', { timeout: 60_000 })
    expect(git(p.paper, 'rev-parse', 'HEAD')).toBe(head)
    expect(disk(p, INTRO)).not.toContain('<<<<<<<')
    expect(gitStatus(p.paper)).toBe('')
  })

  test('Push Versions, when coauthors are ahead, offers Get the Latest, and then pushes', async () => {
    p = pair()
    mine(p, RESULTS, 'every library', 'all six libraries', 'My results')
    janes(p, INTRO, 'nobody can score', 'no one can score', 'Reword the introduction')
    await start()
    await expect(page.locator('.statusbar .sync-incoming')).toHaveText('↓ 1', { timeout: 60_000 })
    await menu(running.app, 'push-versions')
    const push = dialog('Push versions')
    await expect(push).toContainText('Your coauthors have 1 version that this computer does not have')
    await expect(push).not.toContainText('git pull')
    await expect(push).not.toContainText('Terminal')
    await snap(running, 'F7-push-when-behind')
    await push.getByRole('button', { name: 'Get the Latest…' }).click()
    const d = latest()
    await expect(d).toContainText('Reword the introduction', { timeout: 60_000 })
    await d.getByRole('button', { name: 'Get the Latest', exact: true }).click()
    await expect(d.getByRole('status')).toContainText('Brought in 1 version', { timeout: 60_000 })
    await d.getByRole('button', { name: 'Done' }).click()
    // back in Push Versions, where the push can be made now
    await expect(push).toBeVisible()
    const go = push.getByRole('button', { name: /^Push \d Versions?$/ })
    await expect(go).toBeEnabled({ timeout: 30_000 })
    await go.click()
    await expect(push).toBeHidden({ timeout: 60_000 })
    expect(git(p.bare, 'rev-parse', 'main')).toBe(git(p.paper, 'rev-parse', 'HEAD'))
    expect(disk(p, INTRO)).toContain('no one can score')
    expect(disk(p, RESULTS)).toContain('all six libraries')
  })

  test('a ledger both of you changed is merged without a question: both answers are kept', async () => {
    p = pair({ reviews: true })
    const ledger = 'reviews/2026-10-02_smith/comments.json'
    const edit = (repo: string, fields: Record<string, unknown>): void => {
      const file = path.join(repo, ledger)
      const data = JSON.parse(readFileSync(file, 'utf8'))
      Object.assign(data.comments.find((c: { id: string }) => c.id === 'JS1.01'), fields)
      writeFileSync(file, JSON.stringify(data, null, 1) + '\n')
    }
    edit(p.paper, { status: 'declined', updated: '2026-12-02T09:00:00' })
    git(p.paper, 'commit', '-qam', 'Decline JS1.01')
    edit(p.jane, { response: 'Agreed, and done.', updated: '2026-12-03T09:00:00' })
    git(p.jane, 'commit', '-qam', 'Answer JS1.01')
    git(p.jane, 'push', '-q', 'origin', 'main')
    await start()
    await expect(page.locator('.statusbar .sync-incoming')).toHaveText('↓ 1', { timeout: 60_000 })
    await menu(running.app, 'get-latest')
    const d = latest()
    await expect(d).toContainText('Your coauthors have 1 version', { timeout: 60_000 })
    await d.getByRole('button', { name: 'Get the Latest', exact: true }).click()
    // no question about the two answers: the ledger merges field by field
    await expect(d.getByRole('status')).toContainText('Brought in 1 version', { timeout: 60_000 })
    await expect(choose()).toHaveCount(0)
    const entry = ledgerEntry(p.paper, 'JS1.01') as { status: string; response: string }
    expect(entry.status).toBe('declined')
    expect(entry.response).toBe('Agreed, and done.')
    expect(gitStatus(p.paper)).toBe('')
  })

  test('offline is a sentence, with what git said under Details, and the paper is untouched', async () => {
    p = pair()
    await start()
    // a name that cannot be found (the reserved .invalid): GitHub cannot be reached, as when there is no connection
    git(p.paper, 'remote', 'set-url', 'origin', 'https://scriptorium-test.invalid/jsmith/test-paper.git')
    await menu(running.app, 'get-latest')
    const d = latest()
    await expect(d.getByRole('alert')).toContainText('Could not reach GitHub', { timeout: 60_000 })
    await expect(d.locator('.sync-failure .version-error')).not.toContainText('fatal:') // git's words are under Details only
    await d.getByText('Details', { exact: true }).click()
    await expect(d.locator('.sync-details pre')).toContainText(/scriptorium-test\.invalid|Could not resolve host/)
    expect(gitStatus(p.paper)).toBe('')
    await d.getByRole('button', { name: 'Close', exact: true }).last().click()
  })

  test('a repository that cannot be opened is said so, not called offline', async () => {
    p = pair()
    await start()
    git(p.paper, 'remote', 'set-url', 'origin', path.join(p.root, 'nowhere.git'))
    await menu(running.app, 'get-latest')
    const d = latest()
    await expect(d.getByRole('alert')).toContainText('cannot open the paper’s repository', { timeout: 60_000 })
    await expect(d.locator('.sync-failure .version-error')).not.toContainText('Could not reach GitHub')
    await d.getByText('Details', { exact: true }).click()
    await expect(d.locator('.sync-details pre')).toContainText(/nowhere\.git/)
    expect(gitStatus(p.paper)).toBe('')
    await d.getByRole('button', { name: 'Close', exact: true }).last().click()
  })

  test('a missing git name and email is offered from the GitHub account, and never set unasked', async () => {
    p = pair()
    janes(p, INTRO, 'nobody can score', 'no one can score', 'Reword the introduction')
    // the author has no name set for this paper (and none anywhere: the test's own configuration is emptied)
    git(p.paper, 'config', '--unset', 'user.name')
    git(p.paper, 'config', '--unset', 'user.email')
    running = await launch(p.paper, undefined, { github: { login: 'jdoe', name: 'Jane Doe' } })
    page = running.page
    await expect(page.locator('.file-row', { hasText: '_results.qmd' })).toBeVisible({ timeout: 60_000 })
    // the test's global git configuration names a Test Author: take it away from this paper's reach
    writeFileSync(path.join(running.userData, 'gitconfig'), '[init]\n\tdefaultBranch = main\n')
    await menu(running.app, 'get-latest')
    const d = latest()
    await expect(d).toContainText('Your coauthors have 1 version', { timeout: 60_000 })
    await d.getByRole('button', { name: 'Get the Latest', exact: true }).click()
    await expect(d.getByRole('alert')).toContainText('Git does not know your name and email', { timeout: 60_000 })
    const name = d.getByLabel('Name', { exact: true })
    await expect(name).toHaveValue('Jane Doe', { timeout: 30_000 })
    // GitHub's private address has the account's number in front of the login
    const id = await page.evaluate(async () => (await window.api.githubAccount()).id)
    expect(id).toBeGreaterThan(0)
    await expect(d.getByLabel('Email', { exact: true })).toHaveValue(`${id}+jdoe@users.noreply.github.com`)
    await expect(d.getByTestId('identity-will')).toContainText('Jane Doe')
    expect(() => git(p.paper, 'config', '--local', '--get', 'user.name')).toThrow() // nothing is set until the click
    await d.getByRole('button', { name: 'Set Name and Email for This Paper' }).click()
    await expect(d.getByRole('alert')).toHaveCount(0)
    expect(git(p.paper, 'config', '--local', '--get', 'user.name')).toBe('Jane Doe')
    expect(git(p.paper, 'config', '--local', '--get', 'user.email')).toBe(`${id}+jdoe@users.noreply.github.com`)
    await d.getByRole('button', { name: 'Get the Latest', exact: true }).click()
    await expect(d.getByRole('status')).toContainText('Brought in 1 version', { timeout: 60_000 })
  })

  test('the account’s public email is offered when it has one', async () => {
    p = pair()
    janes(p, INTRO, 'nobody can score', 'no one can score', 'Reword the introduction')
    git(p.paper, 'config', '--unset', 'user.name')
    git(p.paper, 'config', '--unset', 'user.email')
    running = await launch(p.paper, undefined, { github: { login: 'jdoe', name: 'Jane Doe' } })
    page = running.page
    await expect(page.locator('.file-row', { hasText: '_results.qmd' })).toBeVisible({ timeout: 60_000 })
    writeFileSync(path.join(running.userData, 'gitconfig'), '[init]\n\tdefaultBranch = main\n')
    writeFileSync(path.join(running.github.folder, 'state.json'), JSON.stringify({ ...githubState(running), email: 'jane@example.org' }))
    await menu(running.app, 'get-latest')
    const d = latest()
    await expect(d).toContainText('Your coauthors have 1 version', { timeout: 60_000 })
    await d.getByRole('button', { name: 'Get the Latest', exact: true }).click()
    await expect(d.getByLabel('Email', { exact: true })).toHaveValue('jane@example.org', { timeout: 30_000 })
    await expect(d).toContainText('public one on your account')
    await expect(d.getByLabel('Email', { exact: true })).toBeEditable()
    expect(() => git(p.paper, 'config', '--local', '--get', 'user.email')).toThrow()
  })

  /** What the status bar holds: its items, whether they sit on one row, and which are cut off. */
  async function barState(): Promise<{ rows: number; wide: boolean; height: number; cut: string[]; names: string[]; widths: string }> {
    return page.locator('.statusbar').evaluate((el) => {
      const items = [...el.children].filter((c) => !c.classList.contains('spacer')) as HTMLElement[]
      return {
        rows: new Set(items.map((c) => c.offsetTop)).size,
        wide: el.scrollWidth > el.clientWidth,
        height: el.clientHeight,
        cut: items.filter((c) => c.scrollWidth > c.clientWidth + 1).map((c) => c.textContent ?? ''),
        names: items.map((c) => c.textContent ?? ''),
        widths: items.map((c) => `${c.textContent}=${Math.round(c.getBoundingClientRect().width)}`).join(' | ') + ` of ${el.clientWidth}`,
      }
    })
  }

  /** The bar with everything in it: the issues (a failed reading), GitHub, versions not pushed, and the rest. */
  async function crowdTheBar(): Promise<void> {
    await running.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 800))
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeLessThanOrEqual(1280)
    await open('_introduction.qmd')
    await page.locator('.cm-line', { hasText: 'Thompson sampling' }).first().click()
    await expect(page.locator('.statusbar')).toContainText('GitHub: @jsmith', { timeout: 30_000 })
    githubControl(running, { fail: 'offline' })
    await menu(running.app, 'sync-issues')
    await expect(page.locator('.status-issues')).toBeVisible({ timeout: 30_000 })
  }

  test('every status bar item at once, with versions waiting, fits one line in a window 1280 wide', async () => {
    p = pair({ github: true })
    mine(p, RESULTS, 'every library', 'each library', 'A version of mine')
    janes(p, INTRO, 'nobody can score', 'no one can score', 'Reword the introduction')
    running = await launch(p.paper, undefined, { github: { repos: { [SLUG]: {} } } })
    page = running.page
    await expect(page.locator('.file-row', { hasText: '_results.qmd' })).toBeVisible({ timeout: 60_000 })
    await crowdTheBar()
    await expect(page.locator('.statusbar .sync-incoming')).toHaveText('↓ 1', { timeout: 60_000 })
    await expect(page.locator('.statusbar')).toContainText('not pushed')
    const bar = await barState()
    await snap(running, 'F10-status-bar-incoming')
    expect(bar.names.join(' | ')).toMatch(/Ln \d+, Col \d+/)
    expect(bar.rows).toBe(1)
    expect(bar.wide, bar.widths).toBe(false)
    expect(bar.height).toBeLessThanOrEqual(26)
    // only the long failure sentence may be shortened, and it still says what it is
    expect(bar.cut.filter((t) => !t.startsWith('Issues:') && !t.startsWith('Python'))).toEqual([])
  })

  test('every status bar item at once, with getting the latest unfinished, fits one line in a window 1280 wide', async () => {
    p = pair({ github: true })
    mine(p, INTRO, LINE4, 'Thompson sampling searches over reagents, not products [@smith2020].', 'My wording')
    janes(p, INTRO, LINE4, 'Thompson sampling searches the reagents, not whole products [@smith2020].', 'Jane’s wording')
    git(p.paper, 'fetch', '-q', 'origin')
    try {
      git(p.paper, 'merge', 'origin/main', '--no-edit')
    } catch {
      // the conflict is the point
    }
    running = await launch(p.paper, undefined, { github: { repos: { [SLUG]: {} } } })
    page = running.page
    const prompt = dialog('Getting the latest is not finished')
    await expect(prompt).toBeVisible({ timeout: 60_000 })
    await prompt.getByRole('button', { name: 'Not Now' }).click()
    await expect(prompt).toBeHidden()
    await crowdTheBar()
    await expect(page.locator('.statusbar')).toContainText('Getting the latest is not finished')
    await expect(page.locator('.statusbar')).toContainText('not pushed')
    const bar = await barState()
    await snap(running, 'F11-status-bar-unfinished')
    expect(bar.rows).toBe(1)
    expect(bar.wide, bar.widths).toBe(false)
    expect(bar.height).toBeLessThanOrEqual(26)
    expect(bar.cut.filter((t) => !t.startsWith('Issues:') && !t.startsWith('Python'))).toEqual([])
  })

  test('the window can be closed, and reopened from the status bar for as long as the paper is unfinished', async () => {
    await conflict()
    // Escape and a click outside do not leave it; Not Now does, and says so
    await page.keyboard.press('Escape')
    await expect(choose()).toBeVisible()
    await choose().getByRole('button', { name: 'Not Now' }).click()
    await expect(choose()).toBeHidden()
    // what the editor shows now is git's, with its markers
    await expect(page.locator('.cm-content')).toContainText('<<<<<<<', { timeout: 30_000 })
    const item = page.locator('.statusbar').getByRole('button', { name: 'Getting the latest is not finished' })
    await expect(item).toBeVisible()
    // saving and pushing a version wait, with the reason
    await menu(running.app, 'save-version')
    const prompt = dialog('Getting the latest is not finished')
    await expect(prompt).toContainText('Saving a version waits until this is finished')
    await prompt.getByRole('button', { name: 'Not Now' }).click()
    await expect(prompt).toBeHidden()
    await item.click()
    await expect(prompt).toBeVisible()
    await prompt.getByRole('button', { name: 'Continue' }).click()
    await expect(choose()).toContainText('1 choice left to make in 1 file')
    // closed again, and again reopened: nothing was lost and nothing was decided on the way
    await choose().getByRole('button', { name: 'Not Now' }).click()
    await item.click()
    await dialog('Getting the latest is not finished').getByRole('button', { name: 'Continue' }).click()
    await passage(1).getByRole('button', { name: 'Keep theirs' }).click()
    await choose().getByRole('button', { name: 'Finish' }).click()
    await expect(latest().getByRole('status')).toContainText('Done', { timeout: 60_000 })
    expect(disk(p, INTRO)).toContain('whole products')
    expect(disk(p, INTRO)).not.toContain('<<<<<<<')
    expect(gitStatus(p.paper)).toBe('')
    await latest().getByRole('button', { name: 'Done' }).click()
    await expect(page.locator('.statusbar')).not.toContainText('not finished')
  })

  test('typing beside the markers is kept, and is a choice only once the window finishes the file', async () => {
    await conflict()
    await choose().getByRole('button', { name: 'Not Now' }).click()
    await page.locator('.cm-content').click()
    await page.keyboard.press('Meta+ArrowDown')
    await page.keyboard.type('\nA line typed while the markers were showing.\n')
    await menu(running.app, 'save')
    await expect.poll(() => disk(p, INTRO), { timeout: 30_000 }).toContain('typed while the markers')
    expect(disk(p, INTRO)).toContain('<<<<<<<')
    // typing did not settle anything: git still lists the file as in conflict, and no version was made
    expect(git(p.paper, 'ls-files', '-u')).not.toBe('')
    await page.locator('.statusbar').getByRole('button', { name: 'Getting the latest is not finished' }).click()
    await dialog('Getting the latest is not finished').getByRole('button', { name: 'Continue' }).click()
    await expect(choose()).toContainText('1 choice left to make in 1 file')
    await expect(choose().getByRole('button', { name: 'Finish' })).toBeDisabled()
    await passage(1).getByRole('button', { name: 'Keep mine' }).click()
    await choose().getByRole('button', { name: 'Finish' }).click()
    await expect(latest().getByRole('status')).toContainText('Done', { timeout: 60_000 })
    const text = disk(p, INTRO)
    expect(text).toContain('A line typed while the markers were showing.')
    expect(text).toContain('searches over reagents, not products')
    expect(text).not.toContain('<<<<<<<')
    expect(gitStatus(p.paper)).toBe('')
  })

  test('a file whose markers were taken out by hand counts as decided only after it is confirmed in the window', async () => {
    await conflict()
    await choose().getByRole('button', { name: 'Not Now' }).click()
    // the markers and the other side's words are removed outside the app, as a person might in another editor
    const marked = disk(p, INTRO)
    const hand = marked.replace(/<<<<<<< [^\n]*\n([\s\S]*?)=======\n[\s\S]*?>>>>>>> [^\n]*\n/, 'Thompson sampling, as I settled it by hand [@smith2020].\n')
    expect(hand).not.toContain('<<<<<<<')
    writeFileSync(path.join(p.paper, INTRO), hand)
    await expect(page.locator('.cm-content')).toContainText('settled it by hand', { timeout: 30_000 })
    const head = git(p.paper, 'rev-parse', 'HEAD')
    // git still lists the file as in conflict, so no version can be made behind the window's back
    expect(git(p.paper, 'ls-files', '-u')).not.toBe('')
    await menu(running.app, 'save-version')
    await expect(dialog('Getting the latest is not finished')).toContainText('Saving a version waits')
    await dialog('Getting the latest is not finished').getByRole('button', { name: 'Continue' }).click()
    await expect(choose()).toContainText('choice left to make in 1 file')
    await expect(choose()).toContainText('settled it by hand')
    await expect(choose().getByRole('button', { name: 'Finish' })).toBeDisabled()
    await snap(running, 'F12-settled-by-hand')
    expect(git(p.paper, 'rev-parse', 'HEAD')).toBe(head)
    expect(git(p.paper, 'ls-files', '-u')).not.toBe('')
    // the person confirms the text: only now does the file count
    await choose().getByRole('button', { name: 'Use This Text' }).click()
    await expect(choose()).toContainText('Everything is decided')
    await choose().getByRole('button', { name: 'Finish' }).click()
    await expect(latest().getByRole('status')).toContainText('Done', { timeout: 60_000 })
    expect(disk(p, INTRO)).toBe(hand)
    expect(git(p.paper, 'log', '-1', '--format=%P').split(' ')).toHaveLength(2)
    expect(gitStatus(p.paper)).toBe('')
  })

  test('the backend’s kinds reach the window: a refused push says behind, a missing remote says no-remote', async () => {
    p = pair()
    janes(p, INTRO, 'nobody can score', 'no one can score', 'Reword the introduction')
    mine(p, RESULTS, 'every library', 'each library', 'A version of mine')
    await start()
    const refused = await page.evaluate(() => window.api.backendTry('versions.push'))
    expect(refused).toMatchObject({ ok: false, data: 'behind' })
    const nothing = await page.evaluate(() => window.api.backendTry('sync.abort'))
    expect(nothing).toMatchObject({ ok: false, data: 'other' })
    git(p.paper, 'remote', 'remove', 'origin')
    const none = await page.evaluate(() => window.api.backendTry('sync.pull'))
    expect(none).toMatchObject({ ok: false, data: 'no-remote' })
  })
})

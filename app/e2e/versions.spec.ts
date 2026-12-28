import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { REPO_DIR, launch, makePaper, menu, quit, shot, type Running } from './helpers'

const git = (repo: string, ...args: string[]): string => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()

/** The test paper, with a name and email of its own for the versions it saves (never the tester's). */
function paperWithIdentity(options: { reviews?: boolean } = {}): string {
  const paper = makePaper(options)
  git(paper, 'config', 'user.name', 'Test Author')
  git(paper, 'config', 'user.email', 'author@example.org')
  git(paper, 'config', 'commit.gpgsign', 'false')
  git(paper, 'config', 'tag.gpgsign', 'false')
  return paper
}

/** A remote for the paper: a bare repository in a temporary folder, nothing on any network. */
function bareRemote(paper: string): string {
  const bare = path.join(mkdtempSync(path.join(os.tmpdir(), 'scriptorium-e2e-remote-')), 'paper.git')
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare])
  git(paper, 'remote', 'add', 'origin', bare)
  git(paper, 'push', '-q', '-u', 'origin', 'main')
  return bare
}

function edit(paper: string, rel: string, from: string, to: string): void {
  const file = path.join(paper, rel)
  const text = readFileSync(file, 'utf8')
  if (!text.includes(from)) throw new Error(`${rel} has no "${from}"`)
  writeFileSync(file, text.replace(from, to))
}

const results = (paper: string): string => readFileSync(path.join(paper, 'sections/_results.qmd'), 'utf8')

/** Whether a diff can be built on this computer at all: the backend's own answer (it looks beyond PATH for TeX). */
function hasLatexdiff(): boolean {
  const check = "import sys; from scriptorium import texdiff; sys.exit(0 if texdiff.which('latexdiff', texdiff.tex_env()) else 1)"
  try {
    execFileSync('uv', ['run', '--project', REPO_DIR, 'python', '-c', check], { stdio: 'pipe' })
    return true
  } catch {
    return false
  }
}

test.describe('Versions: saved when asked, named, pushed, compared and restored', () => {
  let running: Running
  let page: Page

  test.afterEach(async () => {
    if (running) await quit(running)
  })

  test('a version holds the ticked files only, is named, listed in History and pushed', async () => {
    const paper = paperWithIdentity({ reviews: true })
    const bare = bareRemote(paper)
    edit(paper, 'sections/_results.qmd', 'every library', 'all six libraries')
    edit(paper, 'sections/_introduction.qmd', 'nobody can score', 'no one can score')
    // something the author staged in Terminal: it must stay exactly as staged
    writeFileSync(path.join(paper, 'notes.txt'), 'a note to self\n')
    git(paper, 'add', 'notes.txt')
    const before = git(paper, 'rev-parse', 'HEAD')

    running = await launch(paper)
    page = running.page
    await expect(page.locator('.round-row')).toContainText('3 open', { timeout: 60_000 })
    await expect(page.locator('.statusbar [data-item="changes"]')).toHaveText('3 files changed')
    await expect(page.locator('.statusbar .status-button', { hasText: 'Last version' })).toBeVisible()

    await menu(running.app, 'save-version')
    const dialog = page.getByRole('dialog', { name: 'Save a version' })
    await expect(dialog.locator('.version-file')).toHaveCount(3)
    await expect(dialog.locator('#version-summary')).not.toHaveValue('') // a draft to start from
    await dialog.locator('#version-summary').fill('Tighten the results')
    await dialog.locator('.version-file', { hasText: 'notes.txt' }).locator('input').uncheck()
    await dialog.locator('#version-name').fill('Revision 1')
    await expect(dialog).toContainText('version/revision-1')
    await shot(running, '75-versions-save')
    await dialog.getByRole('button', { name: 'Save Version' }).click()
    await expect(dialog).toBeHidden()

    // one commit on the branch, of the two sections; the staged note is still staged, and nothing else moved
    expect(git(paper, 'rev-parse', 'HEAD~1')).toBe(before)
    expect(git(paper, 'log', '-1', '--format=%s')).toBe('Tighten the results')
    expect(git(paper, 'show', '--name-only', '--format=', 'HEAD').split('\n').sort()).toEqual(['sections/_introduction.qmd', 'sections/_results.qmd'])
    expect(git(paper, 'diff', '--cached', '--name-only')).toBe('notes.txt')
    expect(git(paper, 'tag', '--list', 'version/*')).toBe('version/revision-1')
    expect(git(paper, 'stash', 'list')).toBe('')
    await expect(page.locator('.statusbar [data-item="changes"]')).toHaveText('1 file changed')

    // History lists it, named, and not pushed yet
    await menu(running.app, 'show-history')
    const history = page.locator('.history-section')
    const row = history.locator('.hist-entry').first()
    await expect(row).toContainText('Tighten the results')
    await expect(row.locator('.hist-tag', { hasText: 'revision-1' })).toBeVisible()
    await expect(row.locator('.hist-tag', { hasText: 'not pushed' })).toBeVisible()

    // Push: says where to and what, and pushes the version and its name; the app's checkpoints stay here
    const notPushed = page.locator('.statusbar .status-button', { hasText: '1 version not pushed' })
    await notPushed.click()
    const push = page.getByRole('dialog', { name: 'Push versions' })
    await expect(push).toContainText(bare)
    await expect(push.locator('.hist-file')).toContainText('Tighten the results')
    await shot(running, '76-versions-push')
    await push.getByRole('button', { name: 'Push 1 Version' }).click()
    await expect(push).toBeHidden()
    await expect(notPushed).toBeHidden()
    expect(git(bare, 'rev-parse', 'main')).toBe(git(paper, 'rev-parse', 'HEAD'))
    expect(git(bare, 'tag', '--list')).toBe('version/revision-1')
    expect(git(bare, 'for-each-ref', 'refs/scriptorium')).toBe('')
    expect(git(paper, 'for-each-ref', '--format=%(refname)', 'refs/scriptorium').length).toBeGreaterThan(0)
    await expect(row.locator('.hist-tag', { hasText: 'not pushed' })).toBeHidden()
  })

  test('bars mark the lines changed since the last version, and one can be put back', async () => {
    const paper = paperWithIdentity()
    edit(paper, 'sections/_results.qmd', 'every library', 'all six libraries')
    running = await launch(paper)
    page = running.page
    await page.locator('.file-row', { hasText: '_results.qmd' }).click()
    const bar = page.locator('.cm-change-bars .cm-change-bar')
    await expect(bar).toHaveCount(1)
    await expect(bar).toHaveAttribute('data-kind', 'changed')
    await bar.click()
    const was = page.locator('.cm-was-there')
    await expect(was).toContainText('The advantage held on every library in the panel.')
    await shot(running, '77-versions-bars')
    await was.getByRole('button', { name: 'Put back' }).click()
    await expect(page.locator('.cm-content')).toContainText('held on every library')
    await expect(bar).toHaveCount(0)
    // an edit like any other: on disk once saved
    await menu(running.app, 'save')
    await expect.poll(() => results(paper)).toContain('every library')
    await expect(page.locator('.statusbar [data-item="changes"]')).toHaveText('No changes')
  })

  test('in a long file the bars follow the typing once it pauses', async () => {
    const paper = paperWithIdentity()
    const long = Array.from({ length: 900 }, (_, i) => `Sentence ${i + 1} of a long results section, long enough to need a pause.`).join('\n\n')
    writeFileSync(path.join(paper, 'sections/_results.qmd'), `# 2. Results\n\n${long}\n`)
    git(paper, 'commit', '-qam', 'A long section')
    edit(paper, 'sections/_results.qmd', 'Sentence 2 of', 'Sentence two of')
    running = await launch(paper)
    page = running.page
    await page.locator('.file-row', { hasText: '_results.qmd' }).click()
    const bar = page.locator('.cm-change-bars .cm-change-bar')
    await expect(bar).toHaveCount(1)
    // a line typed at the top: the bars move with it once typing pauses
    await page.locator('.cm-content').click()
    await page.keyboard.press('Meta+ArrowUp')
    await page.keyboard.type('A line put in.\n')
    await expect(bar).toHaveCount(2)
    await expect(page.locator('.cm-change-bar[data-kind="added"]')).toHaveCount(1)
  })

  test('the paper is compared with an earlier version, and put back as it was', async () => {
    const paper = paperWithIdentity()
    const draft = git(paper, 'rev-parse', 'HEAD')
    edit(paper, 'sections/_results.qmd', 'every library', 'all six libraries')
    git(paper, 'commit', '-qam', 'Second version')
    edit(paper, 'sections/_results.qmd', 'Recovery rose', 'Recovery climbed')
    const head = git(paper, 'rev-parse', 'HEAD')

    running = await launch(paper)
    page = running.page
    await page.locator('.file-row', { hasText: '_results.qmd' }).click()
    await expect(page.locator('.statusbar [data-item="changes"]')).toHaveText('1 file changed')

    // Compare With: the last version, and the earlier ones
    await menu(running.app, 'compare-with')
    const picker = page.getByRole('dialog', { name: 'Compare with' })
    await expect(picker.locator('.pick-row', { hasText: 'the last version' })).toBeVisible()
    await picker.locator('.pick-row', { hasText: 'draft' }).click()
    const banner = page.locator('.banner.compare')
    await expect(banner).toContainText('draft')
    await expect(page.locator('.cm-deletedChunk').first()).toContainText('Recovery rose')
    await expect(page.locator('.cm-change-bars')).toHaveCount(0) // the comparison says it all
    await banner.getByRole('button', { name: 'Stop comparing' }).click()

    // History: the draft, restored for the whole paper after saying what will happen
    await menu(running.app, 'show-history')
    const entry = page.locator('.history-section .hist-entry', { hasText: 'draft' })
    await entry.locator('.hist-entry-row').click()
    await entry.getByRole('button', { name: 'Restore the paper…' }).click()
    const dialog = page.getByRole('dialog', { name: 'Restore the paper' })
    await expect(dialog.locator('.hist-file')).toHaveText(['sections/_results.qmd'])
    await shot(running, '78-versions-restore')
    await dialog.getByRole('button', { name: 'Restore 1 File' }).click()
    await expect(dialog).toBeHidden()
    expect(results(paper)).toBe(git(paper, 'show', `${draft}:sections/_results.qmd`) + '\n')
    await expect(page.locator('.cm-content')).toContainText('Recovery rose as the window widened')
    expect(git(paper, 'rev-parse', 'HEAD')).toBe(head) // a restore is not a version
    // the paper as it was before is kept, so the restore can itself be taken back
    expect(git(paper, 'for-each-ref', '--format=%(refname)', 'refs/scriptorium/checkpoints').split('\n').length).toBeGreaterThanOrEqual(2)
  })

  test('the changes since a version are marked up in a PDF, without rendering over the paper', async () => {
    test.skip(!hasLatexdiff(), 'needs latexdiff')
    test.setTimeout(480_000)
    const paper = paperWithIdentity()
    edit(paper, 'sections/_results.qmd', 'every library', 'all six libraries')
    git(paper, 'commit', '-qam', 'Second version')
    running = await launch(paper)
    page = running.page
    await expect(page.locator('.statusbar [data-item="changes"]')).toHaveText('No changes')
    await menu(running.app, 'show-history')
    const entry = page.locator('.history-section .hist-entry', { hasText: 'draft' })
    await entry.locator('.hist-entry-row').click()
    await entry.getByRole('button', { name: 'Changes as PDF' }).click()
    await expect(entry.getByRole('button', { name: 'Building the PDF…' })).toBeVisible()
    await expect(entry.getByRole('button', { name: 'Changes as PDF' })).toBeVisible({ timeout: 420_000 })
    const panel = page.getByRole('region', { name: 'PDF changes' })
    await expect(panel.locator('webview')).toBeVisible()
    await expect(panel.locator('webview')).toHaveAttribute('src', /diff-since-.*\.pdf\?v=/)
    await expect(panel.getByText('Added')).toBeVisible()
    await expect(panel.getByText('[Deleted]')).toBeVisible()
    expect(await running.app.evaluate(() => (globalThis as { scriptoriumOpened?: string }).scriptoriumOpened)).toBeFalsy()
    await panel.getByRole('button', { name: 'Open externally' }).click()
    const opened = await running.app.evaluate(() => (globalThis as { scriptoriumOpened?: string }).scriptoriumOpened ?? '')
    expect(opened).toMatch(/diff-since-.*\.pdf$/)
    expect(readFileSync(opened).subarray(0, 4).toString()).toBe('%PDF')
    // the paper's own sources and git state are as they were: the text was rendered in a copy
    expect(git(paper, 'status', '--porcelain', '--untracked-files=no')).toBe('')
    expect(git(paper, 'worktree', 'list').split('\n')).toHaveLength(1)
  })

  test('a passage changed for one comment and then another is shown layer by layer', async () => {
    const paper = paperWithIdentity({ reviews: true })
    edit(paper, 'sections/_results.qmd', 'every library', 'each of the libraries')
    // two recorded changes: JS1.03's, then JS1.01's over the same words
    const ledger = path.join(paper, 'reviews/2026-10-02_smith/comments.json')
    const data = JSON.parse(readFileSync(ledger, 'utf8'))
    const record = (id: string, old: string, now: string, at: string): Record<string, unknown> => ({
      id,
      file: 'sections/_results.qmd',
      old,
      new: now,
      before: 'The advantage held on ',
      after: ' in the panel.',
      at,
      by: 'claude',
      turn: null,
    })
    for (const c of data.comments) {
      if (c.id === 'JS1.03') Object.assign(c, { status: 'applied', response: 'Named the libraries.', changes: [record('r1', 'every library', 'all six libraries', '2026-11-14T10:00:00Z')] })
      if (c.id === 'JS1.01') c.changes = [record('r2', 'all six libraries', 'each of the libraries', '2026-11-14T11:00:00Z')]
    }
    writeFileSync(ledger, JSON.stringify(data, null, 1) + '\n')

    running = await launch(paper)
    page = running.page
    await expect(page.locator('.round-row')).toBeVisible({ timeout: 60_000 })
    await page.locator('.file-row', { hasText: '_results.qmd' }).click()
    // the words JS1.01's change put in are marked in the text, with its ID
    await expect(page.locator('.cm-change-chip')).toHaveText('JS1.01')
    await page.locator('.cm-change-chip').click()
    const layers = page.getByRole('dialog', { name: 'This passage, layer by layer' })
    await expect(layers.locator('.layer')).toHaveCount(3)
    await expect(layers.locator('.layer').nth(0)).toContainText('Before any change')
    await expect(layers.locator('.layer').nth(0).locator('mark')).toHaveText('every library')
    await expect(layers.locator('.layer').nth(1)).toContainText('JS1.03')
    await expect(layers.locator('.layer').nth(2)).toContainText('JS1.01 · now')
    await page.waitForTimeout(300) // the window draws what it has before it is captured
    await shot(running, '79-versions-layers')

    // Put back: JS1.03's words return in place of JS1.01's, as an edit in the editor
    await layers.locator('.layer').nth(1).getByRole('button', { name: 'Put back' }).click()
    await expect(layers).toBeHidden()
    await expect(page.locator('.cm-content')).toContainText('held on all six libraries in the panel')
    expect(results(paper)).toContain('each of the libraries') // not saved yet
  })
})

test('Changes compares the paper with a previous assistant edit and flags later edits', async () => {
  test.skip(!hasLatexdiff(), 'needs latexdiff')
  test.setTimeout(480_000)
  const paper = paperWithIdentity()
  // Keep the changed paragraph on the first page of the real PDF.
  const intro = path.join(paper, 'sections/_introduction.qmd')
  writeFileSync(intro, readFileSync(intro, 'utf8').split('Filler sentence')[0])
  git(paper, 'commit', '-qam', 'Short introduction')
  const running = await launch(paper, undefined, { claude: { plan: 'Claude Max' }, mode: 'ask' })
  try {
    const { page } = running
    const changes = page.getByRole('radio', { name: 'Changes', exact: true })
    const panel = page.getByRole('region', { name: 'PDF changes' })
    await changes.click()
    await panel.getByRole('button', { name: 'Build diff' }).click()
    await expect(panel).toContainText('No text changes since this version.')
    await page.getByRole('radio', { name: 'Preview', exact: true }).click()
    const box = page.locator('.chat-box textarea')
    await page.locator('.file-row', { hasText: '_results.qmd' }).click()
    await box.fill('edit sections/_results.qmd: every library => all six libraries')
    await box.press('Enter')
    await page.locator('.banner.proposal').getByText('Accept').click()
    const turn = page.locator('.turn-card')
    await expect(turn).toContainText('Changed 1 file')
    await page.getByRole('button', { name: 'New chat', exact: true }).click()
    await page.getByRole('button', { name: 'New chat', exact: true }).click()
    await expect(page.locator('.preview-slot')).toBeHidden()
    await turn.getByRole('button', { name: 'PDF diff' }).click()
    await expect(changes).toHaveAttribute('aria-checked', 'true')
    await expect(panel).toContainText('Building the comparison')
    await expect(panel.getByLabel('Compare with')).toHaveValue(/^\d{8}T\d{6}-/)
    await expect(panel.getByRole('button', { name: 'Building…' })).toBeDisabled()
    await page.getByRole('radio', { name: 'Preview', exact: true }).click()
    await expect(page.locator('.preview-slot webview:visible')).toHaveCount(1)
    await changes.click()
    await expect(panel.getByText('Building the comparison PDF…')).toHaveCount(0, { timeout: 420_000 })
    await expect(panel.locator('webview')).toBeVisible()
    await expect(panel.locator('.banner.warn')).toHaveCount(0)
    const source = await panel.locator('webview').getAttribute('src')
    expect(source).toMatch(/diff-since-.*\.pdf\?v=/)
    const pdf = fileURLToPath(source!)
    expect(readFileSync(pdf).subarray(0, 5).toString()).toBe('%PDF-')
    const check = 'import sys,pypdf;print(" ".join(p.extract_text() for p in pypdf.PdfReader(sys.argv[1]).pages))'
    const text = execFileSync('uv', ['run', '--project', REPO_DIR, 'python', '-c', check, pdf], { encoding: 'utf8' })
    // The PDF extractor can place the margin line number between words.
    expect(text).toMatch(/\[every\d*\s+library\s*\]/)
    expect(text).toContain('all six libraries')
    if (process.env.SCRIPTORIUM_SHOTS) {
      mkdirSync(process.env.SCRIPTORIUM_SHOTS, { recursive: true })
      copyFileSync(pdf, path.join(process.env.SCRIPTORIUM_SHOTS, 'marked-up.pdf'))
      await page.waitForTimeout(1400)
      await shot(running, 'preview-latexdiff')
    }
    await page.getByRole('radio', { name: 'PDF', exact: true }).click()
    await expect(panel).toHaveCount(0)
    await changes.click()
    await expect(panel.locator('webview')).toHaveAttribute('src', source!)
    await page.locator('.cm-content').click()
    await page.keyboard.type('An additional edit. ')
    await expect(panel.locator('.banner.warn')).toContainText('Rebuild')
    await expect(panel.getByRole('button', { name: 'Save and build' })).toBeVisible()
    expect(results(paper)).not.toContain('An additional edit.')
    expect(readFileSync(path.join(paper, 'manuscript.tex'), 'utf8')).toContain('preview must not touch it')
  } finally { await quit(running) }
})

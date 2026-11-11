/** A check against the real Google Drive of whoever is signed in, on a made-up paper.
 *
 * It runs only when asked for:   SCRIPTORIUM_LIVE_GOOGLE=1 npx playwright test e2e/live-google.spec.ts
 *
 * It makes a folder, a Doc and a diff PDF in that Drive, all named "Scriptorium live check",
 * shares them with nobody, posts one comment and one reply in the Doc, and puts all three in
 * the bin when it is done. Nothing of a real paper goes anywhere. What only Google can answer
 * is checked here: that the Doc is made and replaced in place, that the pane can show Google's
 * own export of it, that its access can be listed, and that a comment posted from the pane is
 * kept by Google, can be answered and resolved, and is still there once the Doc's text has
 * been replaced. */

import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { inPreview, launch, makePaper, quit, REPO_DIR, shot, type Running } from './helpers'

const TITLE = 'Scriptorium live check (safe to delete)'
const LEDGER = 'reviews/2026-10-02_jespers/comments.json'

function git(repo: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
}

/** The test paper under names that are nobody's: a made-up reviewer, a title that says what it is. */
function livePaper(): string {
  const paper = makePaper({ reviews: true, sent: true })
  const edit = (rel: string, change: (text: string) => string): void =>
    writeFileSync(path.join(paper, rel), change(readFileSync(path.join(paper, rel), 'utf8')))
  edit('manuscript.qmd', (t) => t.replace('A paper for testing', TITLE))
  edit('scriptorium.toml', () => 'root = "manuscript.qmd"\n')
  edit(LEDGER, (t) => t.replaceAll('Willem Jespers', 'Test Reviewer'))
  git(paper, 'add', '-A')
  git(paper, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'names for the live check')
  return paper
}

/** Everything the paper's ledger says it put in Drive. */
function driveIds(paper: string): string[] {
  const read = (rel: string): Record<string, any> => (existsSync(path.join(paper, rel)) ? JSON.parse(readFileSync(path.join(paper, rel), 'utf8')) : {})
  const publish = read(LEDGER).round?.publish ?? {}
  return [publish.doc?.id, publish.diff?.id, read('reviews/sends.json').drive?.folder].filter(Boolean)
}

/** Put files in the Drive's bin, and say which of them are still there afterwards. */
function bin(ids: string[]): string[] {
  const script = [
    'import json, sys',
    'from scriptorium import gdocs',
    'd = gdocs.Drive.signed_in()',
    'for fid in sys.argv[1:]:',
    '    d.trash(fid)',
    'print(json.dumps([fid for fid in sys.argv[1:] if d.get(fid) is not None]))',
  ].join('\n')
  const out = execFileSync('uv', ['run', '--project', REPO_DIR, 'python', '-c', script, ...ids], { encoding: 'utf8' })
  return JSON.parse(out.trim().split('\n').pop() ?? '[]')
}

test('against the real Google: a Doc is made, shown, updated in place, and its access listed', async () => {
  test.skip(process.env.SCRIPTORIUM_LIVE_GOOGLE !== '1', 'touches a real Google Drive: set SCRIPTORIUM_LIVE_GOOGLE=1 to run it')
  test.setTimeout(900_000)
  const paper = livePaper()
  let running: Running | undefined
  try {
    running = await launch(paper, undefined, { google: 'real' })
    const page = running.page
    const facts = page.locator('.reply-facts')
    const status = page.locator('.reply-status')
    /** What the pane shows of the Doc: the page fetched from Google (on the pane's Doc view). */
    const shown = async (): Promise<string> => {
      const view = page.getByRole('radio', { name: 'Doc', exact: true })
      if ((await view.getAttribute('aria-checked')) !== 'true') await view.click()
      return inPreview<string>(page, 'document.body.innerText').catch(() => '')
    }
    const updated = (): string => JSON.parse(readFileSync(path.join(paper, LEDGER), 'utf8')).round.publish?.published ?? ''
    const took = async (what: string, wait: () => Promise<void>): Promise<void> => {
      const from = Date.now()
      await wait()
      console.log(`LIVE ${what}: ${((Date.now() - from) / 1000).toFixed(1)} s`)
    }
    await expect(page.locator('.round-row')).toContainText('3 open', { timeout: 60_000 })
    await page.locator('.dock-tabs button', { hasText: 'Reply' }).click()
    await expect(page.locator('.reply-start')).toContainText('No Google Doc for WJ1 yet')

    // the diff first, so the Doc is made with it
    await facts.getByRole('button', { name: 'Build the diff' }).click()
    await took('diff built', () => expect(facts).toContainText('Diff built', { timeout: 600_000 }))

    await page.getByRole('button', { name: 'Make the Google Doc' }).click()
    await took('folder, diff PDF and Doc made in Drive', () => expect(status).toContainText('Up to date', { timeout: 180_000 }))
    await expect(facts).toContainText('linked from the Doc.')
    await expect(facts).toContainText('Not shared with anyone yet')
    expect(driveIds(paper)).toHaveLength(3)
    const doc = JSON.parse(readFileSync(path.join(paper, LEDGER), 'utf8')).round.publish.doc

    // the pane shows Google's own export of the Doc
    await took('the Doc fetched from Google and shown', () => expect.poll(shown, { timeout: 60_000 }).toContain('Cut, as suggested.'))
    const text = await shown()
    expect(text).toContain(`Responses to Test Reviewer, round 1`)
    expect(text).toMatch(/diff p\.\s\d+/)
    const layout = await inPreview<{ page: number; table: number; columns: number }>(
      page,
      `(() => { const t = document.querySelector('table'); return { page: document.documentElement.clientWidth, table: t ? t.getBoundingClientRect().width : 0, columns: t ? t.rows[0].cells.length : 0 } })()`,
    )
    console.log('LIVE layout in the pane:', JSON.stringify(layout))
    await shot(running, 'live-1-doc')
    const replies = path.join(running.userData, 'cache', 'replies')
    const saved = path.join(replies, readdirSync(replies)[0], 'WJ1.html')
    if (process.env.SCRIPTORIUM_SHOTS) copyFileSync(saved, path.join(process.env.SCRIPTORIUM_SHOTS, 'live-export.html'))

    // an answer changes: the same Doc says so, and the pane with it
    execFileSync('scriptorium', ['ledger', 'set', 'WJ1.02', '--response', 'Updated in the live check.'], { cwd: paper })
    await took('an answer reached the Doc and came back to the pane', () =>
      expect.poll(shown, { timeout: 120_000 }).toContain('Updated in the live check.'),
    )
    expect(JSON.parse(readFileSync(path.join(paper, LEDGER), 'utf8')).round.publish.doc.id).toBe(doc.id)
    await expect(status).toContainText('Up to date')

    // who can open it, as Google lists them: the owner, and nobody else (nothing is shared here)
    await page.getByRole('button', { name: 'Share…' }).click()
    const dialog = page.locator('.dialog')
    await expect(dialog.locator('.access-row')).toHaveCount(1, { timeout: 30_000 })
    await expect(dialog.locator('.access-row')).toContainText('you (owner)')
    await shot(running, 'live-2-share')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    expect(table(layout)).toBe(true)

    // a comment posted from the pane is kept by Google, and read back under its row
    await page.getByRole('radio', { name: 'Write' }).click()
    const row = page.locator('.reply-edit .reply-row[data-row="WJ1.01"]')
    const again = page.getByRole('button', { name: 'Read the Doc and its comments from Google again' })
    await expect(facts).toContainText('Nobody has commented in the Doc.', { timeout: 60_000 })
    await row.getByRole('button', { name: 'Comment in the Doc' }).click()
    await row.getByLabel('Comment on WJ1.01 in the Doc').fill('A comment from the live check.')
    await row.getByRole('button', { name: 'Post to the Doc' }).click()
    await took('a comment posted to the Doc', () => expect(row.locator('.thread-text')).toHaveText('A comment from the live check.', { timeout: 60_000 }))
    await again.click()
    await took('the comments read back from Google', () => expect(facts).toContainText('1 open comment in the Doc: on WJ1.01.', { timeout: 60_000 }))
    await expect(row.locator('.thread-head')).toContainText('You')

    // it is answered and resolved from the pane
    await row.locator('.thread').getByLabel('Reply to your comment').fill('And a reply to it.')
    await row.locator('.thread').getByRole('button', { name: 'Reply and resolve' }).click()
    await took('a reply that resolves it', () => expect(row.locator('.thread')).toHaveClass(/resolved/, { timeout: 60_000 }))
    await expect(row.locator('.thread-reply')).toContainText('And a reply to it.')
    await expect(facts).toContainText('Every comment in the Doc is resolved.')

    // the Doc's text is replaced once more: Google still has the comment, and it is still under its row
    const before = updated()
    execFileSync('scriptorium', ['ledger', 'set', 'WJ1.03', '--response', 'Updated after the comment.'], { cwd: paper })
    await expect.poll(updated, { timeout: 120_000 }).not.toBe(before)
    await expect(status).toContainText('Up to date', { timeout: 60_000 })
    await again.click()
    await expect(again).toBeEnabled({ timeout: 60_000 })
    await expect(row.locator('.thread-text')).toHaveText('A comment from the live check.')
    await expect(row.locator('.thread')).toHaveClass(/resolved/)
    await shot(running, 'live-3-comments')
  } finally {
    if (running) await quit(running)
    const ids = driveIds(paper)
    const left = ids.length ? bin(ids) : []
    console.log(`LIVE put ${ids.length} items in the Drive's bin; still out of it: ${left.length}`)
    expect(left).toEqual([])
  }
})

/** The table fits the pane: all seven columns, no wider than the page. */
function table(layout: { page: number; table: number; columns: number }): boolean {
  return layout.columns === 7 && layout.table > 0 && layout.table <= layout.page + 1
}

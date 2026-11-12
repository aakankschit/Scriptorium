import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import {
  gitStatus,
  googleComment,
  googleControl,
  googleDocs,
  googleState,
  inPreview,
  launch,
  ledgerEntry,
  makePaper,
  quit,
  REPO_DIR,
  shot,
  type Running,
} from './helpers'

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

/** The round's publish record, as its ledger has it on disk. */
function published(paper: string): { doc?: { id: string }; shared?: Record<string, { email: string; role: string }> } {
  const data = JSON.parse(readFileSync(path.join(paper, 'reviews/2026-10-02_jespers/comments.json'), 'utf8'))
  return data.round.publish ?? {}
}

test.describe('the reply to a round, kept in a Google Doc', () => {
  let paper: string
  let running: Running
  let page: Page
  const status = (): Locator => page.locator('.reply-status')
  const facts = (): Locator => page.locator('.reply-facts')
  const banner = (): Locator => page.locator('.reply .banner')
  const card = (id: string): Locator => page.locator(`.margin .card[data-comment="${id}"]`)
  const docText = (): string => googleDocs(running)[0]?.text ?? ''
  const row = (id: string): Locator => page.locator(`.reply-edit .reply-row[data-row="${id}"]`)
  /** What the pane shows of the Doc: the page fetched from Google (on the pane's Doc view). */
  const shown = async (): Promise<string> => {
    const doc = page.getByRole('radio', { name: 'Doc', exact: true })
    if ((await doc.getAttribute('aria-checked')) !== 'true') await doc.click()
    return inPreview<string>(page, 'document.body.innerText').catch(() => '')
  }
  /** An answer recorded from outside the app, as Claude or the terminal would. */
  const answer = (id: string, response: string): void => {
    execFileSync('scriptorium', ['ledger', 'set', id, '--response', response], { cwd: paper })
  }

  async function open(google: 'in' | 'out' = 'in', sent = false): Promise<void> {
    paper = makePaper({ reviews: true, sent })
    running = await launch(paper, undefined, { google })
    page = running.page
    await expect(page.locator('.round-row')).toContainText('3 open', { timeout: 60_000 })
    await page.locator('.dock-tabs button', { hasText: 'Reply' }).click()
  }

  async function makeDoc(): Promise<string> {
    await page.getByRole('button', { name: 'Make the Google Doc' }).click()
    await expect(status()).toContainText('Up to date', { timeout: 30_000 })
    return googleDocs(running)[0].id
  }

  test.afterEach(async () => {
    if (running) await quit(running) // a test skipped before it opened anything has nothing to close
  })

  test('nothing goes to Google until the Doc is asked for; then it holds the table', async () => {
    await open()
    await expect(page.locator('.reply-start')).toContainText('No Google Doc for WJ1 yet')
    await expect(facts()).toContainText('1 of 4 comments answered. No response yet: WJ1.01, WJ1.02, WJ1.03.')
    await expect(status()).toHaveText('No Google Doc yet')
    await expect(page.locator('.status-reply')).toHaveCount(0)
    expect(googleState(running).files).toEqual({})
    expect(gitStatus(paper)).toBe('')
    await shot(running, '20-reply-start')

    await makeDoc()
    const [doc] = googleDocs(running)
    expect(doc.name).toBe('Responses to Willem Jespers, round 1 – A paper for testing')
    expect(doc.text).toContain('Cut, as suggested.')
    expect(doc.text).toContain('No response yet.')
    // the pane shows the Doc as Google has it
    await expect.poll(shown).toContain('Cut, as suggested.')
    await expect(facts()).toContainText('Not shared with anyone yet')
    await expect(page.locator('.status-reply')).toContainText('WJ1 Doc: updated')
    await expect(page.locator('.status-notice')).toContainText('Only you can open it')
    expect(googleState(running).perms).toEqual([])
    // the paper records it in its reviews folder, and nowhere else
    expect(gitStatus(paper).split('\n').map((l) => l.trim().split(/\s+/)[1]).sort()).toEqual([
      'reviews/2026-10-02_jespers/comments.json',
      'reviews/2026-10-02_jespers/comments.md',
      'reviews/sends.json',
    ])
    expect(published(paper).doc?.id).toBe(doc.id)
    await shot(running, '21-reply-doc')
  })

  test('an answer written on a card reaches the Doc by itself, in one update', async () => {
    await open()
    const id = await makeDoc()
    const before = googleState(running).uploads
    await page.locator('.comment-row', { hasText: 'WJ1.03' }).click()
    await card('WJ1.03').locator('.card-response').fill('Reworded, and the figure now shows it.')
    await card('WJ1.03').locator('.card-text').click() // leaving the box saves it
    await card('WJ1.03').locator('.chip-button', { hasText: 'Applied' }).click()
    await expect.poll(docText, { timeout: 30_000 }).toContain('Reworded, and the figure now shows it.')
    await expect(status()).toContainText('Up to date')
    // the same Doc, and the response and the status went up together
    expect(googleDocs(running).map((d) => d.id)).toEqual([id])
    expect(googleState(running).uploads).toBe(before + 1)
    await expect.poll(shown).toContain('Reworded, and the figure now shows it.')
    await expect(facts()).toContainText('2 of 4 comments answered. No response yet: WJ1.01, WJ1.02.')
    await shot(running, '22-reply-updated')

    // an answer recorded outside the app (by Claude, or in a terminal) goes the same way
    answer('WJ1.02', 'Answered from the terminal.')
    await expect.poll(docText, { timeout: 30_000 }).toContain('Answered from the terminal.')
    await expect.poll(shown).toContain('Answered from the terminal.')
    // a comment still open is named even though it has an answer
    await expect(facts()).toContainText('No response yet: WJ1.01. Answered but still open: WJ1.02.')
    await facts().locator('.link', { hasText: 'WJ1.01' }).click()
    await expect(card('WJ1.01')).toHaveClass(/selected/)
  })

  test('the responses are written in the Reply pane, and the Doc follows them', async () => {
    await open()
    // before there is a Doc, every row is there to write in
    const rows = page.locator('.reply-edit .reply-row[data-row^="WJ1"]')
    await expect(rows).toHaveCount(4)
    await expect(row('WJ1.04').getByLabel('Response to WJ1.04')).toHaveValue('Cut, as suggested.')
    await expect(row('WJ1.04').getByLabel('Status of WJ1.04')).toHaveValue('applied')
    await expect(row('WJ1.03')).toContainText('Comment number 3 from the reviewer.')
    await row('WJ1.02').getByLabel('Response to WJ1.02').fill('Moved up, beside the claim it supports.')
    await row('WJ1.02').locator('.reply-comment').click() // leaving the box saves it
    await expect.poll(() => ledgerEntry(paper, 'WJ1.02').response).toBe('Moved up, beside the claim it supports.')
    expect(googleState(running).files).toEqual({}) // and nothing has gone to Google
    await shot(running, '27-reply-write')

    await makeDoc()
    expect(docText()).toContain('Moved up, beside the claim it supports.')
    // the rows are in the order the Doc has them
    const inDoc = [...new Set([...docText().matchAll(/WJ1\.0\d/g)].map((m) => m[0]))]
    expect(await rows.evaluateAll((all) => all.map((r) => r.getAttribute('data-row')))).toEqual(inDoc)
    await expect(page.locator('.reply-note')).toContainText('an edit made in Google Docs itself would be lost')

    // with the Doc made, a response and a status changed here go up by themselves, in one update
    const before = googleState(running).uploads
    await row('WJ1.03').getByLabel('Response to WJ1.03').fill('Counted: six of six.')
    await row('WJ1.03').locator('.reply-comment').click()
    await row('WJ1.03').getByLabel('Status of WJ1.03').selectOption('applied')
    await expect.poll(docText, { timeout: 30_000 }).toContain('Counted: six of six.')
    await expect(status()).toContainText('Up to date')
    expect(ledgerEntry(paper, 'WJ1.03').status).toBe('applied')
    expect(googleState(running).uploads).toBe(before + 1)
    await expect(facts()).toContainText('3 of 4 comments answered. No response yet: WJ1.01.')
    // the card beside the text has the same words: there is one response, shown in two places
    await row('WJ1.03').locator('.card-id').click()
    await expect(card('WJ1.03')).toHaveClass(/selected/)
    await expect(card('WJ1.03').locator('.card-response')).toHaveValue('Counted: six of six.')
    // and the Doc as Google has it is one click away
    await expect.poll(shown).toContain('Counted: six of six.')
  })

  test('comments made in the Doc sit under the rows they are about, and are answered from the pane', async () => {
    await open()
    const id = await makeDoc()
    const held = (): { content: string; resolved: boolean; replies: { content?: string; action?: string }[] }[] =>
      googleState(running).files[id].comments
    await expect(facts()).toContainText('Nobody has commented in the Doc.')
    // the reviewer comments in Google Docs: on the words of one response, and on nothing in particular
    googleControl(running, {
      comments: { [id]: [googleComment('k1', 'Was it cut from the SI too?', 'Cut, as suggested.'), googleComment('k2', 'Thanks, this is clear.')] },
    })
    await page.getByRole('button', { name: 'Read the Doc and its comments from Google again' }).click()
    await expect(facts()).toContainText('2 open comments in the Doc: on WJ1.04, and on the reply as a whole.')
    const thread = row('WJ1.04').locator('.thread[data-thread="k1"]')
    const whole = page.locator('.reply-whole .thread[data-thread="k2"]')
    await facts().locator('.reply-threads .link', { hasText: 'WJ1.04' }).click()
    await expect(thread.locator('.thread-head')).toContainText('Willem Jespers')
    await expect(thread.locator('.card-quote')).toHaveText('Cut, as suggested.')
    await expect(thread.locator('.thread-text')).toHaveText('Was it cut from the SI too?')
    await expect(whole.locator('.thread-text')).toHaveText('Thanks, this is clear.')
    await shot(running, '28-reply-comments')

    // a reply goes to the Doc, and so does resolving
    await thread.getByLabel('Reply to Willem Jespers’s comment').fill('Yes, from both.')
    await thread.getByRole('button', { name: 'Reply', exact: true }).click()
    await expect(thread.locator('.thread-reply')).toHaveText('You: Yes, from both.')
    await expect(thread.getByLabel('Reply to Willem Jespers’s comment')).toHaveValue('')
    expect(held()[0].replies.map((r) => [r.content, r.action ?? null])).toEqual([['Yes, from both.', null]])
    await whole.getByRole('button', { name: 'Resolve' }).click()
    await expect(whole).toHaveClass(/resolved/)
    await expect(whole).toContainText('You resolved it.')
    expect(held()[1].resolved).toBe(true)
    await expect(facts()).toContainText('1 open comment in the Doc: on WJ1.04.')
    await whole.getByRole('button', { name: 'Reopen' }).click()
    await expect(whole).not.toHaveClass(/resolved/)
    expect(held()[1].resolved).toBe(false)

    // a comment of one's own, about a row: Google has no place in the text for it, so its words say which row
    const mine = row('WJ1.01')
    await mine.getByRole('button', { name: 'Comment in the Doc' }).click()
    await mine.getByLabel('Comment on WJ1.01 in the Doc').fill('Is the 2020 paper the right one to cite?')
    await expect(mine.locator('.thread-hint')).toContainText('starting “WJ1.01:”')
    await mine.getByRole('button', { name: 'Post to the Doc' }).click()
    await expect(mine.locator('.thread-text')).toHaveText('Is the 2020 paper the right one to cite?')
    await expect(mine.locator('.thread-head')).toContainText('You')
    expect(held()[2].content).toBe('WJ1.01: Is the 2020 paper the right one to cite?')

    // an answer changes, and the Doc's text is replaced: the comments are still there, under their rows
    answer('WJ1.02', 'Answered after the comments.')
    await expect.poll(docText, { timeout: 30_000 }).toContain('Answered after the comments.')
    await expect(status()).toContainText('Up to date')
    await expect(thread.locator('.thread-text')).toHaveText('Was it cut from the SI too?')
    await expect(mine.locator('.thread-text')).toHaveText('Is the 2020 paper the right one to cite?')
    expect(held()).toHaveLength(3)
    await shot(running, '29-reply-answered')
  })

  test('the assistant stays beside the reply, and a row’s response can be drafted with it', async () => {
    paper = makePaper({ reviews: true })
    running = await launch(paper, undefined, { google: 'in', claude: { plan: 'Claude Max' } })
    page = running.page
    await expect(page.locator('.round-row')).toContainText('3 open', { timeout: 60_000 })
    await page.locator('.dock-tabs button', { hasText: 'Reply' }).click()
    // the reply and the assistant are side by side: neither covers the other
    await expect(page.locator('.reply-edit')).toBeVisible()
    await expect(page.locator('.assistant .chat-box textarea')).toBeVisible()
    await row('WJ1.03').getByRole('button', { name: 'Draft with Claude' }).click()
    await expect(page.locator('.said.user .said-text')).toContainText('Draft my response to review comment WJ1.03:')
    await expect(page.locator('.said.user .said-text')).toContainText('only when I agree.')
    // the comment goes along as what the message is about, and the reply is still there to read
    await expect(page.locator('.chat-items .said.claude').last().locator('pre')).toContainText('comment: WJ1.03')
    await expect(row('WJ1.03').getByLabel('Response to WJ1.03')).toBeVisible()
    await shot(running, '30-reply-beside-assistant')
  })

  test('with automatic updates off, the Doc waits to be told', async () => {
    await open()
    await makeDoc()
    await page.locator('.reply-facts .reply-auto input').uncheck()
    answer('WJ1.02', 'Held back for now.')
    await expect(banner()).toContainText('The Doc is behind your answers.')
    await expect(status()).toHaveText('Behind your answers')
    await page.waitForTimeout(4000) // longer than an automatic update takes to start
    expect(docText()).not.toContain('Held back for now.')
    await banner().locator('button', { hasText: 'Update now' }).click()
    await expect.poll(docText, { timeout: 30_000 }).toContain('Held back for now.')
    await expect(banner()).toHaveCount(0)
    // the choice is kept for next time
    await expect
      .poll(() => JSON.parse(readFileSync(path.join(running.userData, 'settings.json'), 'utf8')).replyAuto)
      .toBe(false)
  })

  test('the Doc is shared with the addresses typed, as the access chosen', async () => {
    await open()
    const id = await makeDoc()
    await page.getByRole('button', { name: 'Share…' }).click()
    const dialog = page.locator('.dialog')
    await expect(dialog.locator('.access')).toContainText('lead@example.org') // from Google: the owner
    await dialog.locator('.suggestions button', { hasText: 'Willem Jespers' }).click()
    await dialog.locator('#share-emails').fill('second@example.org nobody')
    await dialog.locator('#share-emails').press('Enter')
    await expect(dialog.locator('.chip')).toHaveText(['wj@example.org', 'second@example.org'])
    await expect(dialog.locator('.dialog-error')).toContainText('nobody is not an email address')
    await expect(dialog.locator('#share-emails')).toHaveValue('nobody')
    expect(googleState(running).perms).toEqual([])
    await dialog.locator('#share-emails').fill('')
    await dialog.locator('#share-role').selectOption('reader')
    await dialog.locator('#share-message').fill('Here are my answers.')
    await shot(running, '23-reply-share')
    await dialog.getByRole('button', { name: 'Share with 2 people' }).click()
    await expect(dialog).toHaveCount(0)

    expect(googleState(running).perms.map((p) => [p.file, p.emailAddress, p.role, p.message, p.notify])).toEqual([
      [id, 'wj@example.org', 'reader', 'Here are my answers.', 'true'],
      [id, 'second@example.org', 'reader', 'Here are my answers.', 'true'],
    ])
    await expect(facts()).toContainText('Shared with wj@example.org (can view), second@example.org (can view).')
    await expect(page.locator('.status-notice')).toContainText('Shared with 2 people.')
    expect(Object.keys(published(paper).shared ?? {}).sort()).toEqual(['WJ', 'second@example.org'])
    // next time, the dialog lists them and no longer suggests the one already there
    await page.getByRole('button', { name: 'Share…' }).click()
    await expect(dialog.locator('.access-row')).toHaveCount(3)
    await expect(dialog.locator('.suggestions')).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toHaveCount(0)
  })

  test('an expired sign-in is said, and signing in again brings the Doc up to date', async () => {
    await open()
    await makeDoc()
    googleControl(running, { fail: 'expired' })
    answer('WJ1.02', 'Answered while signed out.')
    await expect(banner()).toContainText('Your Google sign-in has expired', { timeout: 30_000 })
    await expect(status()).toHaveText('Sign in to Google to update the Doc')
    await expect(page.locator('.status-reply')).toHaveAttribute('data-tone', 'failed')
    expect(docText()).not.toContain('Answered while signed out.')
    await shot(running, '24-reply-expired')

    googleControl(running, {})
    await banner().locator('button', { hasText: 'Sign in to Google' }).click()
    await expect.poll(docText, { timeout: 30_000 }).toContain('Answered while signed out.')
    await expect(status()).toContainText('Up to date')
    await expect(banner()).toHaveCount(0)
  })

  test('with nobody signed in, the pane offers the sign-in first', async () => {
    await open('out')
    await expect(page.locator('.reply-start')).toContainText('Sign in to Google to keep the reply in a Google Doc.')
    await page.getByRole('button', { name: 'Sign in to Google' }).click()
    await expect(page.locator('.reply-start')).toContainText('No Google Doc for WJ1 yet', { timeout: 30_000 })
    await expect(page.locator('.status-notice')).toContainText('Signed in to Google as lead@example.org.')
    await makeDoc()
    expect(docText()).toContain('Cut, as suggested.')
  })

  test('a Doc deleted in Drive is not made again unasked', async () => {
    await open()
    const first = await makeDoc()
    googleControl(running, { trash: [first] })
    answer('WJ1.02', 'Written after the Doc was binned.')
    await expect(banner()).toContainText('was deleted in Drive', { timeout: 30_000 })
    expect(googleDocs(running)).toEqual([])
    await banner().locator('button', { hasText: 'Make a new Doc' }).click()
    await expect.poll(() => googleDocs(running).length, { timeout: 30_000 }).toBe(1)
    const [again] = googleDocs(running)
    expect(again.id).not.toBe(first)
    expect(again.text).toContain('Written after the Doc was binned.')
    await expect(status()).toContainText('Up to date')
    await expect.poll(shown).toContain('Written after the Doc was binned.')
  })

  test('when Google cannot be reached it says so, and the answer goes up on trying again', async () => {
    await open()
    await makeDoc()
    googleControl(running, { fail: 'offline' })
    answer('WJ1.02', 'Written while offline.')
    await expect(banner()).toContainText('Google could not be reached', { timeout: 30_000 })
    await expect(status()).toContainText('Could not reach Google')
    googleControl(running, {})
    await banner().locator('button', { hasText: 'Try again' }).click()
    await expect.poll(docText, { timeout: 30_000 }).toContain('Written while offline.')
    await expect(status()).toContainText('Up to date')
  })

  test('the diff is built without rendering over the paper, shown, and goes up with the Doc', async () => {
    test.skip(!hasLatexdiff(), 'needs latexdiff')
    test.setTimeout(480_000)
    await open('in', true)
    await expect(facts()).toContainText('No diff yet. Without one the reviewer cannot see where each change was made.')
    await page.getByRole('radio', { name: 'Diff' }).click()
    await expect(page.locator('.reply-start')).toContainText('No diff for WJ1 yet.')
    await page.locator('.reply-start').getByRole('button', { name: 'Build the diff' }).click()
    await expect(facts()).toContainText('Building the diff…')
    await expect(facts()).toContainText('Diff built', { timeout: 400_000 })
    await expect(page.locator('.reply-diff-error')).toHaveCount(0)

    // the PDF is in the round's folder and the ledger knows where each comment is in it;
    // the paper's own rendered files (a tracked manuscript.tex among them) are as they were
    expect(gitStatus(paper).split('\n').map((l) => l.trim().split(/\s+/)[1]).sort()).toEqual([
      'reviews/2026-10-02_jespers/comments.json',
      'reviews/2026-10-02_jespers/comments.md',
      'reviews/2026-10-02_jespers/diff.pdf',
    ])
    expect((ledgerEntry(paper, 'WJ1.03').diff as { page: number }).page).toBeGreaterThan(0)
    // the version the reviewer read was rendered with the paper's own settings (its citation is resolved),
    // so the diff shows the edits and not a difference in how the two versions were rendered
    const read = JSON.parse(readFileSync(path.join(paper, 'reviews/2026-10-02_jespers/comments.json'), 'utf8')).round.sent
    const old = readFileSync(path.join(paper, '.scriptorium/tex', read, 'manuscript.tex'), 'utf8')
    expect(old).toContain('held on every library')
    expect(old).not.toContain('@smith2020')
    await expect(page.locator('.reply .viewer webview')).toHaveAttribute('src', /diff\.pdf/)
    await page.waitForTimeout(1500)
    await shot(running, '25-reply-diff')

    // the Doc, made now, links the diff and cites its pages
    await page.getByRole('radio', { name: 'Write' }).click()
    await makeDoc()
    const files = Object.values(googleState(running).files)
    expect(files.filter((f) => f.mimeType === 'application/pdf').map((f) => f.name)).toEqual(['A paper for testing – diff for WJ1.pdf'])
    expect(docText()).toContain('the diff PDF')
    expect(docText()).toMatch(/diff p\.\s\d+, l\.\s\d+/) // pandoc ties "p." to its number with a no-break space
    await expect(facts()).toContainText('linked from the Doc.')

    // a status changes: the diff's margin colours are old, and updating it is quick (nothing is rendered again)
    execFileSync('scriptorium', ['ledger', 'set', 'WJ1.03', '--status', 'applied', '--response', 'Counted.'], { cwd: paper })
    await expect(facts()).toContainText('Statuses have changed since the diff was built')
    const uploads = googleState(running).uploads
    await facts().getByRole('button', { name: 'Update the diff' }).click()
    await expect(facts()).toContainText('linked from the Doc.', { timeout: 60_000 })
    await expect.poll(docText).toContain('Counted.')
    expect(googleState(running).uploads).toBeGreaterThan(uploads)
    await shot(running, '26-reply-diff-linked')
  })

  test('a round that records no version read says why it has no diff', async () => {
    await open()
    await expect(facts()).toContainText('No diff can be built: WJ1 does not record which version the reviewer read.')
    await expect(facts().getByRole('button', { name: /diff/ })).toHaveCount(0)
    await page.getByRole('radio', { name: 'Diff' }).click()
    await expect(page.locator('.reply-start')).toContainText('scriptorium diff WJ1 --since COMMIT')
  })

  test('the Doc opens in the browser, and the paper stays one click away', async () => {
    await open()
    const id = await makeDoc()
    await running.app.evaluate(({ shell }) => {
      const opened: string[] = []
      ;(globalThis as unknown as { opened: string[] }).opened = opened
      shell.openExternal = async (url: string) => {
        opened.push(url)
      }
    })
    await page.getByRole('button', { name: 'Open in Google Docs' }).click()
    await expect
      .poll(() => running.app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened))
      .toEqual([`https://docs.google.com/document/d/${id}/edit`])
    // back to the paper: its preview is there (it went on rendering behind the reply)
    await page.locator('.dock-tabs button', { hasText: 'Paper' }).click()
    await expect(page.locator('.status-render')).toContainText('Preview rendered', { timeout: 60_000 })
    await expect.poll(() => inPreview<string>(page, 'document.title').catch(() => '')).toBe('A paper for testing')
  })
})

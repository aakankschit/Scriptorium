import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { claudeStarted, launch, makePaper, quit, shot, type LaunchOptions, type Running } from './helpers'

/** Shaped like an Anthropic API key, and nobody's. */
const KEY = 'sk-ant-test-' + 'k'.repeat(40) + 'wxyz'

test.describe('Claude in the window', () => {
  let paper: string
  let running: Running
  let page: Page
  const box = (): Locator => page.locator('.chat-box textarea')
  const claude = (): Locator => page.locator('.chat-items .said.claude')
  const ask = (): Locator => page.locator('.chat-items .ask')
  const results = (): string => readFileSync(path.join(paper, 'sections/_results.qmd'), 'utf8')

  async function open(options: LaunchOptions = { claude: true }, key = true): Promise<void> {
    paper = makePaper({ reviews: true })
    running = await launch(paper, undefined, options)
    page = running.page
    await expect(page.locator('.round-row')).toContainText('3 open', { timeout: 60_000 })
    await expect(page.locator('.assistant')).toBeVisible() // the assistant has its own pane, beside the paper
    if (!key) return
    await page.getByRole('button', { name: 'Add the API key' }).click()
    await page.locator('#claude-key').fill(KEY)
    await page.getByRole('button', { name: 'Save the key' }).click()
    await expect(box()).toBeVisible()
  }

  async function send(text: string): Promise<void> {
    await box().fill(text)
    await box().press('Enter')
  }

  test.afterEach(async () => {
    if (running) await quit(running)
  })

  test('it needs an API key, keeps it out of sight, and can forget it', async () => {
    await open({ claude: true }, false)
    await expect(page.locator('.chat .start-card')).toContainText('Claude needs your Anthropic API key.')
    await expect(box()).toHaveCount(0)
    await page.getByRole('button', { name: 'Add the API key' }).click()
    const dialog = page.locator('.dialog')
    await expect(dialog).toContainText('Charged to your Anthropic account')
    await page.locator('#claude-key').fill('my password')
    await dialog.getByRole('button', { name: 'Save the key' }).click()
    await expect(dialog.locator('.dialog-error')).toContainText('does not look like an Anthropic API key')
    await page.locator('#claude-key').fill(KEY)
    await dialog.getByRole('button', { name: 'Save the key' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(box()).toBeVisible()

    // the window can say that a key is saved, and which, but never the key
    await page.getByRole('button', { name: 'Sign-in and keys' }).click()
    await expect(dialog).toContainText('A key ending in wxyz is saved.')
    await expect(page.locator('#claude-key')).toHaveValue('')
    expect(await page.content()).not.toContain(KEY)
    expect(readFileSync(path.join(running.userData, 'settings.json'), 'utf8')).not.toContain('sk-ant')
    await shot(running, '30-claude-key')
    await dialog.getByRole('button', { name: 'Remove it' }).click()
    await dialog.getByRole('button', { name: 'Done' }).click()
    await expect(page.locator('.chat .start-card')).toContainText('Claude needs your Anthropic API key.')
  })

  test('a message goes with what is open, the answer streams in, and the chat runs on the key alone', async () => {
    await open()
    await page.locator('.file-row', { hasText: '_results.qmd' }).click()
    await expect(page.locator('.chat-context')).toContainText('_results.qmd:1')
    await send('hello there')
    await expect(page.locator('.said.user')).toContainText('hello there')
    await expect(page.locator('.said.user .said-foot')).toContainText('_results.qmd:1')
    await expect(claude().last()).toContainText('You said: hello there')
    await expect(claude().last().locator('pre')).toContainText('file: sections/_results.qmd')
    await expect(page.locator('.chat-cost')).toContainText('$0.01 this chat')
    await expect(page.locator('.status-claude')).toContainText('Claude · $0.01')

    const started = claudeStarted(running)
    expect(started.cwd).toBe(realpathSync(paper))
    expect(started.keyEnding).toBe('wxyz')
    expect(started.otherCredentials).toEqual([]) // the login planted in the app's environment did not get through
    expect(started.hasPath).toBe(true)
    expect(started.permissionMode).toBe('default') // in "ask" the author is asked, whatever mode their own settings name
    expect(started.settingSources).toEqual(['user', 'project', 'local'])
    expect(started.allowedTools).toContain('mcp__app__*')
    expect(started.appendsPrompt).toBe(true)
    expect(started.resume).toBeNull()

    // without the context: the chip can be dropped for one message
    await page.locator('.chat-context button').click()
    await send('and again')
    await expect(claude().last()).toContainText('You said: and again')
    await expect(claude().last().locator('pre')).toHaveCount(0)
    await expect(page.locator('.chat-context')).toBeVisible() // back for the next message

    await shot(running, '31-claude-chat')

    // who, on which model, thinking how hard: one button says it, and opens the choices
    const button = page.locator('.picker-button')
    await expect(button).toHaveText(/Claude.*Opus 5\.5/)
    await button.click()
    const panel = page.locator('.picker-panel')
    await expect(panel.getByRole('radiogroup', { name: 'Assistant' }).getByRole('radio')).toHaveText([/^Claude.*ready.*API key \(ending wxyz\)/, /^ChatGPT.*not set up/, /^Gemini.*not set up/, /^On this Mac.*not set up/])
    // each model once, by its real name; the default first
    await expect(panel.getByRole('radiogroup', { name: 'Model' }).getByRole('radio')).toHaveText([/^Opus 5\.5Recommended\. The most capable$/, /^Sonnet 5\.5Quick, for everyday work$/])
    await expect(panel.getByRole('radiogroup', { name: 'Effort' }).getByRole('radio')).toHaveText(['Auto', 'Low', 'Medium', 'High', 'Extra high', 'Max'])
    await expect(panel.getByRole('radio', { name: 'Auto' })).toHaveAttribute('aria-checked', 'true')
    await panel.getByRole('radio', { name: 'Extra high' }).click()
    await expect(panel.locator('.effort-note')).toContainText('Thinks at length')
    await expect.poll(() => JSON.parse(readFileSync(path.join(running.claude, 'flags.json'), 'utf8'))).toEqual({ effortLevel: 'xhigh' })
    await shot(running, '32-picker')
    // choosing a model tells the session; an effort the new model does not offer goes back to the model's own
    await panel.getByRole('radio', { name: /Sonnet 5\.5/ }).click()
    await expect.poll(() => JSON.parse(readFileSync(path.join(running.claude, 'model.json'), 'utf8')).model).toBe('sonnet')
    await expect(panel.getByRole('radiogroup', { name: 'Effort' }).getByRole('radio')).toHaveText(['Auto', 'Low', 'Medium', 'High'])
    await expect(panel.getByRole('radio', { name: 'Auto' })).toHaveAttribute('aria-checked', 'true')
    await expect.poll(() => JSON.parse(readFileSync(path.join(running.claude, 'flags.json'), 'utf8'))).toEqual({ effortLevel: null })
    await page.keyboard.press('Escape')
    await page.locator('.chat-items').click({ position: { x: 5, y: 5 } })
    await expect(panel).toHaveCount(0)
    await expect(button).toHaveText(/Claude.*Sonnet 5\.5/)
    const saved = JSON.parse(readFileSync(path.join(running.userData, 'settings.json'), 'utf8'))
    expect(saved.choices.claude).toEqual({ model: 'sonnet', effort: null, mode: 'ask' })
  })

  test('an edit waits as a diff: accepted, it is made; rejected, the text stays and Claude is told why', async () => {
    await open()
    await page.locator('.file-row', { hasText: '_results.qmd' }).click()
    await send('edit sections/_results.qmd: every library => all six libraries')
    await expect(ask()).toContainText('Claude wants to make this edit')
    await expect(ask().locator('.diff-head')).toContainText('sections/_results.qmd')
    await expect(ask().locator('.diff-head')).toContainText('+1 −1')
    await expect(ask().locator('.diff-line.del')).toHaveText(/The advantage held on every library in the panel\./)
    await expect(ask().locator('.diff-line.add')).toHaveText(/The advantage held on all six libraries in the panel\./)
    await expect(ask().locator('.diff-line.add mark')).toHaveText(['all', 'six', 'libraries'])
    // nothing is changed until the author says so, and the tab shows Claude is waiting
    expect(results()).toContain('every library')
    await expect(page.locator('.assistant-head .tab-dot.asking')).toBeVisible()
    await expect(page.locator('.status-claude')).toContainText('Claude is waiting for your say')
    // the editor shows the edit where it would land: the file as it would read, the change marked, nothing typed in
    const banner = page.locator('.banner.proposal')
    await expect(banner).toContainText('Claude’s edit to _results.qmd, not made yet')
    await expect(banner.locator('button')).toHaveText(['Accept', 'Reject', 'Back to the file'])
    await expect(page.locator('.cm-content')).toContainText('The advantage held on all six libraries in the panel.')
    await expect(page.locator('.cm-deletedChunk')).toContainText('every library')
    await expect(page.locator('.cm-content')).toHaveAttribute('contenteditable', 'false')
    expect(results()).toContain('every library')
    await shot(running, '32-claude-edit')

    // back to the file as it is, with the edit still waiting; and to the edit again from its card
    await banner.locator('button', { hasText: 'Back to the file' }).click()
    await expect(banner).toHaveCount(0)
    await expect(page.locator('.cm-content')).toContainText('every library')
    await expect(page.locator('.cm-deletedChunk')).toHaveCount(0)
    await expect(ask()).toBeVisible()
    await ask().locator('.diff-head .link').click()
    await expect(banner).toBeVisible()

    await banner.locator('button', { hasText: 'Accept' }).click()
    await expect(claude().last()).toContainText('Done. The sentence now reads as you asked.')
    expect(results()).toContain('all six libraries')
    await expect(page.locator('.asked').last()).toContainText('Accepted')
    // the editor is the file again, with its new text, and nothing counts as unsaved
    await expect(banner).toHaveCount(0)
    await expect(page.locator('.cm-deletedChunk')).toHaveCount(0)
    await expect(page.locator('.cm-content')).toContainText('all six libraries')
    await expect(page.locator('.cm-content')).toHaveAttribute('contenteditable', 'true')
    await expect(page.locator('.tab-close.dirty')).toHaveCount(0)

    await send('edit sections/_results.qmd: all six libraries => every single library')
    await ask().getByRole('button', { name: 'Reject…' }).click()
    await ask().locator('input').fill('Keep the count.')
    await ask().getByRole('button', { name: 'Reject', exact: true }).click()
    await expect(claude().last()).toContainText('I left the text as it was. You said: Keep the count.')
    expect(results()).toContain('all six libraries')
    await expect(page.locator('.asked.denied')).toContainText('Rejected: Keep the count.')
    await expect(page.locator('.banner.proposal')).toHaveCount(0)
    await expect(page.locator('.cm-content')).not.toContainText('every single library')
  })

  test('a command waits to be allowed: once, never, or for the rest of the chat', async () => {
    await open()
    await send('run rm -rf figures')
    await expect(ask()).toContainText('Claude wants to run a command')
    await expect(ask().locator('.ask-command')).toHaveText('rm -rf figures')
    await ask().getByRole('button', { name: 'Deny…' }).click()
    await ask().locator('input').fill('Not that folder.')
    await ask().locator('input').press('Enter')
    await expect(claude().last()).toContainText('Not run. Not that folder.')

    await send('run git log --oneline')
    await ask().getByRole('button', { name: 'Allow once' }).click()
    await expect(claude().last()).toContainText('It ran.')
    await send('run git log -1')
    await expect(ask()).toBeVisible() // once was once
    await ask().getByRole('button', { name: 'Always in this chat' }).click()
    await expect(page.locator('.asked').last()).toContainText('Allowed for the rest of this chat')
    await send('run git status')
    await expect(claude().last()).toContainText('It ran, without asking this time.')
    await expect(ask()).toHaveCount(0)
    await expect(page.locator('.tool .tool-what').last()).toHaveText('git status')
  })

  test('Claude’s questions are answered with its choices or in the author’s words', async () => {
    await open()
    await send('ask')
    await expect(ask().locator('.question')).toHaveCount(2)
    await expect(ask().getByRole('button', { name: 'Answer' })).toBeDisabled()
    await ask().locator('.option', { hasText: 'RSC' }).click()
    await ask().locator('.option', { hasText: 'Introduction' }).click()
    await ask().locator('.option', { hasText: 'Results' }).click()
    await shot(running, '33-claude-question')
    await ask().getByRole('button', { name: 'Answer' }).click()
    await expect(claude().last()).toContainText('You chose: RSC / Introduction, Results.')

    await send('ask')
    await ask().locator('.question-other').first().fill('The journal’s own')
    await ask().locator('.option', { hasText: 'Results' }).click()
    await ask().getByRole('button', { name: 'Answer' }).click()
    await expect(claude().last()).toContainText('You chose: The journal’s own / Results.')
  })

  test('through its tools Claude sees what is open, and shows a place in the editor', async () => {
    await open()
    await page.locator('.file-row', { hasText: '_introduction.qmd' }).click()
    await send('window')
    await expect(claude().last()).toContainText('You had sections/_introduction.qmd open at line 1.')
    await expect(claude().last()).toContainText('The editor shows sections/_results.qmd at line 4.')
    await expect(claude().last()).toContainText('A file that is not there: refused.')
    await expect(page.locator('.tab.active')).toContainText('_results.qmd')
    await expect(page.locator('.statusbar')).toContainText('Ln 4,')
    await expect(page.locator('.tool .tool-name')).toHaveText(['Looked at the window', 'Showed', 'Showed'])
    await expect(page.locator('.tool.failed')).toHaveCount(1)
    await expect(ask()).toHaveCount(0) // its own tools need no say
  })

  test('assistant navigation highlights a comment without opening the panel', async () => {
    await open()
    await send('show-review')
    await expect(claude().last()).toContainText('Comment JS1.03 is selected')
    await expect(page.locator('.tab.active')).toContainText('_results.qmd')
    const marker = page.getByRole('button', { name: 'Open comment JS1.03', exact: true })
    await expect(marker).toHaveAttribute('aria-current', 'true')
    await expect(page.locator('.margin')).toHaveCount(0)
    await marker.click()
    await expect(page.locator('.margin .card.selected')).toHaveAttribute('data-comment', 'JS1.03')
  })

  test('a comment card hands its comment to Claude', async () => {
    await open()
    // with the assistant's pane put away, a card's button brings it back
    await page.getByRole('button', { name: 'Hide the assistant', exact: true }).click()
    await expect(page.locator('.assistant')).toBeHidden()
    await page.locator('.comment-row', { hasText: 'JS1.03' }).click()
    const card = page.locator('.margin .card[data-comment="JS1.03"]')
    await card.getByRole('button', { name: 'Fix with Claude' }).click()
    await expect(page.locator('.assistant')).toBeVisible()
    await expect(page.locator('.dock-tabs button.on')).toHaveText('Paper') // and the paper stays where it was
    await expect(page.locator('.said.user .said-text')).toHaveText('Use the scriptorium:review-walk skill for JS1.03.')
    await expect(claude().last().locator('pre')).toContainText('comment: JS1.03')

    await page.locator('.comment-row', { hasText: 'JS1.01' }).click()
    await page.locator('.margin .card[data-comment="JS1.01"]').getByRole('button', { name: 'Ask Claude' }).click()
    await expect(page.locator('.chat-context')).toContainText('JS1.01')
    await expect(box()).toBeFocused()
    await page.keyboard.type('What is he asking for?')
    await page.keyboard.press('Enter')
    await expect(claude().last()).toContainText('You said: What is he asking for?')
    await expect(claude().last().locator('pre')).toContainText('comment: JS1.01')
  })

  test('overlapping startup requests share a single editing session', async () => {
    await open()
    await send('Ready')
    await expect(claude().last()).toContainText('You said: Ready')
    const before = claudeStarted(running).starts
    await page.evaluate(async () => {
      await window.api.chatNew()
      await Promise.all([window.api.chatStart(), window.api.chatStart(), window.api.chatStart()])
    })
    expect(claudeStarted(running).starts).toBe(before + 1)
  })

  test('a turn can be stopped; a message sent meanwhile waits, and is dropped with it', async () => {
    await open()
    await send('slow')
    await expect(claude().last()).toContainText('word3')
    await expect(page.locator('.assistant-head .tab-dot')).toBeVisible()
    await send('this one waits')
    await expect(page.locator('.said.user.waiting')).toContainText('this one waits')
    await expect(page.locator('.chat-queued')).toHaveText('1 message waiting')
    await page.getByRole('button', { name: 'Stop', exact: true }).click()
    await expect(page.locator('.chat-note', { hasText: 'Stopped.' })).toBeVisible()
    await expect(page.locator('.said.user')).toHaveCount(1)
    await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0)
    // the chat is still there for the next message
    await send('after the stop')
    await expect(claude().last()).toContainText('You said: after the stop')
  })

  test('a turn that fails says why, and the chat goes on', async () => {
    await open()
    await send('fail')
    await expect(page.locator('.chat-note.error')).toContainText('The model is overloaded. Try again in a moment.')
    await send('still here')
    await expect(claude().last()).toContainText('You said: still here')
  })

  test('a new chat keeps the original open and the paper chat can still be resumed on relaunch', async () => {
    await open({ claude: { plan: 'Claude Max' } }, false)
    await send('remember the six libraries')
    await expect(claude().last()).toContainText('You said: remember the six libraries')
    await page.getByRole('button', { name: 'New chat' }).click()
    await expect(page.locator('.private-chat .chat-empty')).toBeVisible()
    await expect(page.locator('.private-chat .said')).toHaveCount(0)
    await expect(page.locator('[data-chat-id="paper"] .said.user')).toContainText('remember the six libraries')
    await quit(running)
    running = await launch(paper, running.userData, { claude: { plan: 'Claude Max' } })
    page = running.page
    await expect(page.locator('.chat-tile')).toHaveCount(2, { timeout: 30_000 })
    await expect(page.locator('.private-chat .chat-empty')).toBeVisible()
    await expect(page.locator('[data-chat-id="paper"] .said.user')).toContainText('remember the six libraries')
    await expect(page.locator('.chat-stack')).toBeVisible()
    await page.getByRole('button', { name: 'Expand both chats' }).click()
    await page.getByRole('button', { name: 'Back to paper' }).click()
    await page.locator('[data-chat-id="paper"] textarea').fill('and one more thing')
    await page.locator('[data-chat-id="paper"] textarea').press('Enter')
    await expect(claude().last()).toContainText('You said: and one more thing')
    expect(claudeStarted(running).resume).toMatch(/^chat/)
  })

  test('a chat that starts on anything but the key is stopped', async () => {
    await open({ claude: { source: 'none' } })
    await send('hello')
    await expect(page.locator('.chat-note.error')).toContainText('Claude did not start on your API key (it reported "none"), so nothing was sent')
    await expect(claude()).toHaveCount(0)
    // the message never reached the session
    expect(existsSync(path.join(running.claude, 'started.json'))).toBe(true)
    expect(readdirSync(running.claude).filter((name) => name.startsWith('chat-'))).toEqual([])
  })
})

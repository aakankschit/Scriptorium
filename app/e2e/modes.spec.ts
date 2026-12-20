import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { claudeStarted, launch, makePaper, quit, shot, type LaunchOptions, type Running } from './helpers'

/** The modes: how much an assistant does before the author has a say. Every other test runs in "ask",
 * where everything waits; these run as a first launch does, each assistant in its usual mode. */
test.describe('How much an assistant does without asking', () => {
  let paper: string
  let running: Running
  let page: Page
  const box = (): Locator => page.locator('.chat-box textarea')
  const said = (): Locator => page.locator('.chat-items .said.claude')
  const ask = (): Locator => page.locator('.chat-items .ask')
  const mode = (): Locator => page.locator('.mode-button')
  const applied = (): Locator => page.locator('.chat-items .tool .applied')
  const results = (): string => readFileSync(path.join(paper, 'sections/_results.qmd'), 'utf8')
  const note = (name: string): Record<string, any> => JSON.parse(readFileSync(path.join(running.agents, name), 'utf8'))
  const claudeNote = (name: string): Record<string, any> => JSON.parse(readFileSync(path.join(running.claude, name), 'utf8'))
  const saved = (): Record<string, any> => JSON.parse(readFileSync(path.join(running.userData, 'settings.json'), 'utf8'))

  async function open(options: LaunchOptions): Promise<void> {
    paper = makePaper({ reviews: true })
    running = await launch(paper, undefined, { mode: null, ...options })
    page = running.page
    await expect(page.locator('.round-row')).toContainText('3 open', { timeout: 60_000 })
    await expect(box()).toBeVisible()
  }

  async function send(text: string): Promise<void> {
    await box().fill(text)
    await box().press('Enter')
  }

  /** Open the choices under the message box. */
  async function modes(): Promise<Locator> {
    if (!(await page.locator('.mode-panel').count())) await mode().click()
    return page.locator('.mode-panel')
  }

  async function setMode(title: string): Promise<void> {
    await (await modes()).getByRole('radio', { name: new RegExp('^' + title) }).click()
    await expect(page.locator('.mode-panel')).toHaveCount(0)
    await expect(mode()).toHaveText(title)
  }

  async function choose(name: string): Promise<void> {
    await page.locator('.picker-button').click()
    await page.locator('.picker-panel').getByRole('radiogroup', { name: 'Assistant' }).getByRole('radio', { name: new RegExp('^' + name) }).click()
    await page.locator('.chat-items').click({ position: { x: 5, y: 5 } })
    await expect(page.locator('.assistant-head .assistant-name')).toHaveText(name)
  }

  test.afterEach(async () => {
    if (running) await quit(running)
  })

  test('Claude starts in Auto: an edit is made at once and shown in the chat, and only what its own check stops at is asked', async () => {
    await open({ claude: { plan: 'Claude Max' } })
    await expect(mode()).toHaveText('Auto')
    await page.locator('.file-row', { hasText: '_results.qmd' }).click()
    await expect(page.locator('.cm-content')).toContainText('every library')

    await send('edit sections/_results.qmd: every library => all six libraries')
    await expect(said().last()).toContainText('Done. The sentence now reads as you asked.')
    expect(claudeStarted(running).permissionMode).toBe('auto') // Claude Code's own mode of that name
    // nothing was asked, and nothing waited in the editor: the file is changed, and the editor shows it as it now is
    await expect(ask()).toHaveCount(0)
    await expect(page.locator('.asked')).toHaveCount(0)
    await expect(page.locator('.banner.proposal')).toHaveCount(0)
    expect(results()).toContain('all six libraries')
    await expect(page.locator('.cm-content')).toContainText('The advantage held on all six libraries in the panel.')
    await expect(page.locator('.tab-close.dirty')).toHaveCount(0)
    // what was changed is shown under the call, as the call itself says it
    await expect(applied()).toHaveCount(1)
    await expect(applied().locator('.diff-head')).toContainText('sections/_results.qmd')
    await expect(applied().locator('.diff-head')).toContainText('+1 −1')
    await expect(applied().locator('.diff-line.del')).toHaveText(/every library/)
    await expect(applied().locator('.diff-line.add')).toHaveText(/all six libraries/)
    await shot(running, '60-mode-auto-edit')

    // a routine command runs unasked too; one that Claude Code's check stops at is put to the author as ever
    await send('run git log -1')
    await expect(said().last()).toContainText('It ran, without asking this time.')
    await expect(ask()).toHaveCount(0)
    await send('run rm -rf figures')
    await expect(ask()).toContainText('Claude wants to run a command')
    await expect(ask().locator('.ask-command')).toHaveText('rm -rf figures')
    await ask().getByRole('button', { name: 'Deny…' }).click()
    await ask().locator('input').press('Enter')
    await expect(said().last()).toContainText('Not run.')
  })

  test('the mode is chosen under the message box, takes hold in the chat under way, and is kept', async () => {
    await open({ claude: { plan: 'Claude Max' } })
    const panel = await modes()
    await expect(panel.getByRole('radio')).toHaveText([
      /^Ask firstEvery edit, and every command that changes something, waits for your say\.$/,
      /^Accept editsEdits to the paper’s files are made at once and shown in the chat\. Commands that change something still wait\.$/,
      /^AutoClaude Code checks each action itself: routine edits and commands go ahead, and it asks when it is unsure\.$/,
    ])
    await expect(panel.getByRole('radio', { name: /^Auto/ })).toHaveAttribute('aria-checked', 'true')
    await shot(running, '61-mode-choices')
    await page.keyboard.press('Escape')
    await expect(page.locator('.mode-panel')).toHaveCount(0)

    await send('hello')
    await expect(said().last()).toContainText('You said: hello')

    // Accept edits: the edit is made, the command waits
    await setMode('Accept edits')
    await expect.poll(() => existsSync(path.join(running.claude, 'modes.json')) && claudeNote('modes.json').now).toBe('acceptEdits')
    await send('edit sections/_results.qmd: every library => all six libraries')
    await expect(said().last()).toContainText('Done. The sentence now reads as you asked.')
    await expect(ask()).toHaveCount(0)
    expect(results()).toContain('all six libraries')
    await expect(applied()).toHaveCount(1)
    await send('run git log -1')
    await expect(ask()).toContainText('Claude wants to run a command')
    await ask().getByRole('button', { name: 'Allow once' }).click()
    await expect(said().last()).toContainText('It ran.')

    // Ask first: the edit waits as a diff, and shows where it would land
    await setMode('Ask first')
    await expect.poll(() => claudeNote('modes.json').now).toBe('default')
    await send('edit sections/_results.qmd: all six libraries => every single library')
    await expect(ask()).toContainText('Claude wants to make this edit')
    expect(results()).toContain('all six libraries')
    await ask().getByRole('button', { name: 'Accept' }).click()
    await expect(said().last()).toContainText('Done. The sentence now reads as you asked.')
    expect(results()).toContain('every single library')
    // an edit that was asked about showed its diff on its card: it is not shown a second time
    await expect(applied()).toHaveCount(1)

    expect(saved().choices.claude).toEqual({ model: null, effort: null, mode: 'ask' })
    // the next launch is in the mode the window was left in, and Claude Code is started in it
    await quit(running)
    running = await launch(paper, running.userData, { claude: { plan: 'Claude Max' }, mode: null })
    page = running.page
    await expect(mode()).toHaveText('Ask first', { timeout: 60_000 })
    await send('hello again')
    await expect(said().last()).toContainText('You said: hello again')
    expect(claudeStarted(running).permissionMode).toBe('default')
  })

  test('with a model that cannot check its own actions, Auto is not offered and Accept edits is in force', async () => {
    await open({ claude: { plan: 'Claude Max' } })
    await send('hello')
    await expect(said().last()).toContainText('You said: hello')
    await expect(mode()).toHaveText('Auto')
    await page.locator('.picker-button').click()
    await page.locator('.picker-panel').getByRole('radio', { name: /Sonnet/ }).click()
    await page.locator('.chat-items').click({ position: { x: 5, y: 5 } })
    await expect(mode()).toHaveText('Accept edits')
    const auto = (await modes()).getByRole('radio', { name: /^Auto/ })
    await expect(auto).toBeDisabled()
    await expect(auto).toContainText('Claude Code does not offer its own check with this model.')
    await page.keyboard.press('Escape')

    // Claude Code is put in the mode in force with the next message; the author's choice is kept for a model that can
    await send('run git log -1')
    await expect(ask()).toContainText('Claude wants to run a command')
    expect(claudeNote('modes.json').asked).toEqual(['auto', 'acceptEdits'])
    await ask().getByRole('button', { name: 'Allow once' }).click()
    await expect(said().last()).toContainText('It ran.')
    expect(saved().choices.claude.mode ?? null).toBeNull()
  })

  test('a Claude Code that will not take up Auto says so in the chat, and goes on asking', async () => {
    await open({ claude: { plan: 'Claude Max', auto: false } })
    await expect(mode()).toHaveText('Auto')
    await send('edit sections/_results.qmd: every library => all six libraries')
    await expect(page.locator('.chat-note').filter({ hasText: 'did not take up' })).toHaveText('Claude Code did not take up “Auto” here: it is in “Ask first”, and will ask accordingly.')
    await expect(ask()).toContainText('Claude wants to make this edit')
    expect(results()).toContain('every library')
    await ask().getByRole('button', { name: 'Accept' }).click()
    await expect(said().last()).toContainText('Done. The sentence now reads as you asked.')
    // said once, not with every turn
    await send('hello')
    await expect(said().last()).toContainText('You said: hello')
    await expect(page.locator('.chat-note').filter({ hasText: 'did not take up' })).toHaveCount(1)
  })

  test('ChatGPT: Accept edits makes a patch to the paper at once and still asks about commands; Auto leaves both to Codex', async () => {
    await open({ claude: { plan: 'Claude Max' }, codex: true })
    await choose('ChatGPT')
    await expect(mode()).toHaveText('Accept edits')
    const auto = (await modes()).getByRole('radio', { name: /^Auto/ })
    await expect(auto).toBeEnabled()
    await expect(auto).toContainText('Codex edits files and runs commands inside the paper’s folder without asking, deleting files included.')
    await page.keyboard.press('Escape')

    await send('edit sections/_results.qmd: every library => all six libraries')
    await expect(said().last()).toContainText('Done.')
    await expect(ask()).toHaveCount(0)
    await expect(page.locator('.banner.proposal')).toHaveCount(0)
    expect(results()).toContain('on all six libraries')
    // Codex was still started on the policy that asks: it was the app that said yes, to an edit of the paper's own file
    expect(note('codex-started.json')).toMatchObject({ approvalPolicy: 'untrusted', sandbox: 'workspace-write' })
    await expect(applied().locator('.diff-head')).toContainText('sections/_results.qmd')
    await expect(applied().locator('.diff-line.add')).toHaveText(/all six libraries/)

    await send('run make figures')
    await expect(ask()).toContainText('ChatGPT wants to run a command')
    await ask().getByRole('button', { name: 'Deny…' }).click()
    await ask().getByRole('button', { name: 'Deny', exact: true }).click()
    await expect(said().last()).toContainText('I did not run it.')

    // a file that is not the paper's own is asked about even here
    writeFileSync(path.join(paper, '.hidden.md'), 'alpha\n')
    await send('edit .hidden.md: alpha => beta')
    await expect(ask()).toContainText('ChatGPT wants to make this edit')
    await ask().getByRole('button', { name: 'Reject…' }).click()
    await ask().getByRole('button', { name: 'Reject', exact: true }).click()
    await expect(said().last()).toContainText('I have left the text as it was.')
    expect(readFileSync(path.join(paper, '.hidden.md'), 'utf8')).toBe('alpha\n')

    // Auto: Codex is told its own policy for that with the next turn, and asks about neither
    await setMode('Auto')
    await send('run make figures')
    await expect(said().last()).toContainText('It ran.')
    await send('edit sections/_results.qmd: all six libraries => every single library')
    await expect(said().last()).toContainText('Done.')
    await expect(ask()).toHaveCount(0)
    expect(results()).toContain('every single library')
    expect(note('codex-turns.json').policies).toEqual(['untrusted', 'untrusted', 'untrusted', 'on-request', 'on-request'])
    expect(saved().choices.chatgpt.mode).toBe('auto')
  })

  test('Gemini Auto handles repeated reads and inspection commands but asks about edits and other commands', async () => {
    await open({ claude: { plan: 'Claude Max' }, acp: true })
    await choose('Gemini')
    await expect(mode()).toHaveText('Auto')
    await modes()
    await shot(running, 'gemini-auto')
    await mode().click()
    for (const prompt of ['read manuscript.qmd', 'search library', 'run ls -la', 'run cat manuscript.qmd', 'run rg library sections', 'run wc -l manuscript.qmd']) {
      const n = await said().count()
      await send(prompt)
      await expect(said()).toHaveCount(n + 1)
      await expect(said().last()).toContainText('It ran.')
      await expect(ask()).toHaveCount(0)
    }
    await send('run ls -t')
    await expect(ask()).toContainText('did not offer a one-time approval')
    await expect(ask().getByRole('button', { name: 'Allow once' })).toHaveCount(0)
    await expect(ask().getByRole('button', { name: 'Always in this chat' })).toBeVisible()
    await ask().getByRole('button', { name: 'Deny…' }).click()
    await ask().getByRole('button', { name: 'Deny', exact: true }).click()
    await expect(said().last()).toContainText('I did not run it.')
    await send('edit sections/_results.qmd: every library => a different library')
    await expect(ask()).toContainText('Gemini wants to make this edit')
    expect(results()).toContain('every library')
    await ask().getByRole('button', { name: 'Reject…' }).click()
    await ask().getByRole('button', { name: 'Reject', exact: true }).click()
    await expect(said().last()).toContainText('left the text')
    await send('run cat manuscript.qmd > another.txt')
    await expect(ask()).toContainText('Gemini wants to run a command')
    await ask().getByRole('button', { name: 'Deny…' }).click()
    await ask().getByRole('button', { name: 'Deny', exact: true }).click()
    await expect(said().last()).toContainText('I did not run it.')
    await setMode('Ask first')
    await send('run ls -la')
    await expect(ask()).toContainText('Gemini wants to run a command')
    await ask().getByRole('button', { name: 'Allow once' }).click()
    await expect(said().last()).toContainText('It ran.')
    await setMode('Auto')
    expect(saved().choices.gemini.mode).toBe('auto')
  })

  test('Gemini’s explicit Accept edits mode makes an edit to the paper at once, and asks about commands and other files', async () => {
    await open({ claude: { plan: 'Claude Max' }, acp: true })
    await choose('Gemini')
    await expect(mode()).toHaveText('Auto')
    await setMode('Accept edits')

    await send('edit sections/_results.qmd: every library => all six libraries')
    await expect(said().last()).toContainText('Done.')
    await expect(ask()).toHaveCount(0)
    expect(results()).toContain('all six libraries')
    await expect(applied().locator('.diff-line.add')).toHaveText(/all six libraries/)

    await send('run make figures')
    await expect(ask()).toContainText('Gemini wants to run a command')
    await ask().getByRole('button', { name: 'Allow once' }).click()
    await expect(said().last()).toContainText('It ran.')

    writeFileSync(path.join(paper, '.hidden.md'), 'alpha\n')
    await send('edit .hidden.md: alpha => beta')
    await expect(ask()).toContainText('Gemini wants to make this edit')
    await ask().getByRole('button', { name: 'Reject…' }).click()
    await ask().getByRole('button', { name: 'Reject', exact: true }).click()
    await expect(said().last()).toContainText('I have left the text as it was.')
    expect(readFileSync(path.join(paper, '.hidden.md'), 'utf8')).toBe('alpha\n')
  })
})

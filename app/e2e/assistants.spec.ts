import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { claudeStarted, launch, makePaper, quit, shot, type LaunchOptions, type Running } from './helpers'

/** The assistants other than Claude-on-a-key: Claude on the plan Claude Code is signed in to,
 * ChatGPT through Codex, Gemini through an ACP agent. All on stand-ins: no account is touched. */
test.describe('Who the author talks to', () => {
  let paper: string
  let running: Running
  let page: Page
  const box = (): Locator => page.locator('.chat-box textarea')
  const said = (): Locator => page.locator('.chat-items .said.claude')
  const ask = (): Locator => page.locator('.chat-items .ask')
  /** Who the assistant's pane says is being talked to. */
  const who = (): Locator => page.locator('.assistant-head .assistant-name')
  const results = (): string => readFileSync(path.join(paper, 'sections/_results.qmd'), 'utf8')
  const note = (name: string): Record<string, any> => JSON.parse(readFileSync(path.join(running.agents, name), 'utf8'))

  async function open(options: LaunchOptions): Promise<void> {
    paper = makePaper({ reviews: true })
    running = await launch(paper, undefined, options)
    page = running.page
    await expect(page.locator('.round-row')).toContainText('3 open', { timeout: 60_000 })
    await expect(who()).toHaveText('Claude')
  }

  async function send(text: string): Promise<void> {
    await box().fill(text)
    await box().press('Enter')
  }

  /** Open the picker and choose an assistant by name. */
  async function choose(name: string): Promise<Locator> {
    if (!(await page.locator('.picker-panel').count())) await page.locator('.picker-button').click()
    const panel = page.locator('.picker-panel')
    await panel.getByRole('radiogroup', { name: 'Assistant' }).getByRole('radio', { name: new RegExp('^' + name) }).click()
    return panel
  }

  test.afterEach(async () => {
    if (running) await quit(running)
  })

  test('Claude runs on the plan Claude Code is signed in to: no key is asked for, and no price is shown', async () => {
    await open({ claude: { plan: 'Claude Max' } })
    // no card asking for a key: the chat is there, and the process was started to see who is signed in
    await expect(box()).toBeVisible()
    await expect(page.locator('.chat .start-card')).toHaveCount(0)
    await expect(page.locator('.picker-button')).toHaveText(/Claude.*Opus 5\.5/)
    await send('hello')
    await expect(said().last()).toContainText('You said: hello')
    const started = claudeStarted(running)
    expect(started.keyEnding).toBe('') // no key was handed to the process
    expect(started.model).toBeNull() // nor a model: Claude Code's own default
    await expect(page.locator('.chat-cost')).toHaveCount(0)
    await expect(page.locator('.status-claude')).toHaveText('Claude')

    await page.locator('.picker-button').click()
    await expect(page.locator('.picker-panel').getByRole('radio', { name: /^Claude/ })).toContainText('Runs on your Claude Max plan, through Claude Code.')
    await page.locator('.picker-panel').getByRole('button', { name: 'Sign-in and keys…' }).click()
    const dialog = page.locator('.dialog')
    await expect(dialog.getByRole('radio', { name: /Your Claude plan/ })).toHaveAttribute('aria-checked', 'true')
    await expect(dialog).toContainText('Signed in: Claude Max plan.')
    await expect(page.locator('#claude-key')).toHaveCount(0) // the key's box is only there for signing in by key
    await shot(running, '33-sign-in')
    // signing in by key instead is one choice away, and asks for the key
    await dialog.getByRole('radio', { name: /An Anthropic API key/ }).click()
    await expect(page.locator('#claude-key')).toBeVisible()
    await dialog.getByRole('radio', { name: /Your Claude plan/ }).click()
    await dialog.getByRole('button', { name: 'Done' }).click()
    await expect(box()).toBeVisible()
  })

  test('with Claude Code signed in to nothing, the pane says what to do, and looks again when asked', async () => {
    await open({ claude: { plan: '' }, codex: 'signed-out' })
    const card = page.locator('.chat .start-card')
    await expect(card).toContainText('Claude is not set up on this Mac yet.')
    await expect(card).toContainText('run "claude", and sign in with your Claude account')
    await expect(card.getByRole('link', { name: 'Claude Code' })).toHaveAttribute('href', 'https://claude.com/product/claude-code')
    await card.getByRole('button', { name: 'Copy', exact: true }).click()
    await expect(card.getByRole('button', { name: 'Copied' })).toBeVisible()
    expect(await running.app.evaluate(() => (globalThis as { scriptoriumCopied?: string }).scriptoriumCopied)).toBe('claude')
    await expect(box()).toHaveCount(0)
    await card.getByRole('button', { name: 'Check again' }).click()
    await expect(card).toContainText('Claude is not set up on this Mac yet.') // still nobody signed in
    // the others say where they stand too
    await page.locator('.picker-button').click()
    const rows = page.locator('.picker-panel').getByRole('radiogroup', { name: 'Assistant' }).getByRole('radio')
    await expect(rows.nth(1)).toHaveText(/^ChatGPT.*not signed in.*Codex is not signed in\.$/)
    await expect(rows.nth(2)).toHaveText(/^Gemini.*not set up.*not installed on this Mac\.$/)
    await expect(rows.nth(3)).toHaveText(/^On this Mac.*not set up.*Ollama is not running on this Mac\.$/)
    // what to do about each is said in full where there is room for it
    await page.locator('.picker-panel').getByRole('button', { name: 'Sign-in and keys…' }).click()
    const dialog = page.getByRole('dialog', { name: 'Sign-in and keys' })
    await expect(dialog).toContainText('run "codex login", and sign in with your ChatGPT account')
    await expect(dialog).toContainText('Install it from antigravity.google')
    const codex = dialog.getByRole('listitem').filter({ hasText: 'ChatGPT' })
    await expect(codex.locator('code')).toHaveText(['codex login'])
    await codex.getByRole('button', { name: 'Copy', exact: true }).click()
    await expect(codex.getByRole('button', { name: 'Copied' })).toBeVisible()
    expect(await running.app.evaluate(() => (globalThis as { scriptoriumCopied?: string }).scriptoriumCopied)).toBe('codex login')

    const gemini = dialog.getByRole('listitem').filter({ hasText: 'Gemini' })
    await expect(gemini.locator('code')).toHaveText(['curl -fsSL https://antigravity.google/cli/install.sh | bash', 'agy'])
    const site = gemini.getByRole('link', { name: 'Antigravity CLI' })
    const url = 'https://antigravity.google/product/antigravity-cli'
    await expect(site).toHaveAttribute('href', url)
    // Watch what the click opens without opening a browser on the test machine.
    await page.evaluate(() => {
      window.open = (url) => {
        document.body.dataset.opened = String(url)
        return null
      }
    })
    await site.click()
    await expect(page.locator('body')).toHaveAttribute('data-opened', url)
    await expect(dialog).toBeVisible()
  })

  test('ChatGPT, through Codex: on its own sign-in, with its models, and every change waiting for a say', async () => {
    await open({ claude: { plan: 'Claude Max' }, codex: true })
    const panel = await choose('ChatGPT')
    await expect(who()).toHaveText('ChatGPT') // the pane is named for who is being talked to
    await expect(panel.getByRole('radio', { name: /^ChatGPT/ })).toContainText('Runs on your ChatGPT Plus plan, through Codex.')
    // Codex's own models and effort levels, with what Codex says of them
    await expect(panel.getByRole('radiogroup', { name: 'Model' }).getByRole('radio')).toHaveText([/^GPT-SolThe workhorse\.$/, /^GPT-LunaFast and light\.$/])
    await expect(panel.getByRole('radiogroup', { name: 'Effort' }).getByRole('radio')).toHaveText(['Low', 'High'])
    await expect(panel.getByRole('radio', { name: 'Low' })).toHaveAttribute('aria-checked', 'true') // the model's usual setting
    await panel.getByRole('radio', { name: 'High' }).click()
    await shot(running, '34-chatgpt-picker')
    await page.locator('.chat-items').click({ position: { x: 5, y: 5 } })
    await expect(page.locator('.picker-button')).toHaveText(/ChatGPT.*GPT-Sol.*High effort/)

    await send('hello')
    await expect(said().last()).toContainText('You said: hello (the default model, high effort)')
    const started = note('codex-started.json')
    expect(started).toMatchObject({ approvalPolicy: 'untrusted', sandbox: 'workspace-write', provider: null, told: true })

    // a patch is shown as the file it would leave, and made only when accepted
    await send('edit sections/_results.qmd: every library => all six libraries')
    await expect(ask()).toContainText('ChatGPT wants to make this edit')
    await expect(ask().locator('.diff-line.add')).toContainText('all six libraries')
    await expect(page.locator('.banner.proposal')).toContainText('ChatGPT’s edit to _results.qmd')
    expect(results()).toContain('on every library')
    await ask().getByRole('button', { name: 'Accept' }).click()
    await expect(said().last()).toContainText('Done.')
    expect(results()).toContain('on all six libraries')

    // a command waits too; a refusal with a reason is said to the turn, since Codex's reply has no room for it
    await send('run make figures')
    await expect(ask()).toContainText('ChatGPT wants to run a command')
    await ask().getByRole('button', { name: 'Deny…' }).click()
    await ask().locator('input').fill('not now')
    await ask().getByRole('button', { name: 'Deny', exact: true }).click()
    await expect(said().last()).toContainText('I did not run it.')
    await expect.poll(() => existsSync(path.join(running.agents, 'codex-steer.json')) && note('codex-steer.json').text).toBe('I declined that. not now')

    // another model, for the next message
    await page.locator('.picker-button').click()
    await page.locator('.picker-panel').getByRole('radio', { name: /GPT-Luna/ }).click()
    await page.locator('.chat-items').click({ position: { x: 5, y: 5 } })
    await send('again')
    await expect(said().last()).toContainText('You said: again (gpt-luna, usual effort)') // Luna has no "high": back to its own

    // going back to Claude ends this chat: a chat is with one assistant
    await choose('Claude')
    await expect(who()).toHaveText('Claude')
    await expect(page.locator('.chat-items .said')).toHaveCount(0)
    const saved = JSON.parse(readFileSync(path.join(running.userData, 'settings.json'), 'utf8'))
    expect(saved.assistant).toBe('claude')
    expect(saved.choices.chatgpt).toEqual({ model: 'gpt-luna', effort: null, mode: 'ask' })
  })

  test('Gemini, through an agent that speaks ACP: its models, and an edit that waits', async () => {
    await open({ claude: { plan: 'Claude Max' }, acp: true })
    await choose('Gemini')
    await page.locator('.chat-items').click({ position: { x: 5, y: 5 } })
    await expect(who()).toHaveText('Gemini')
    await send('hello')
    // the protocol has no place for standing instructions: they went ahead of the first message
    await expect(said().last()).toContainText('You said: hello (g-flash, medium thinking, told about the app)')
    expect(note('acp-started.json')).toMatchObject({ mcpServers: [] })

    // once a chat is open the agent says which models and thinking levels it has
    await page.locator('.picker-button').click()
    const panel = page.locator('.picker-panel')
    await expect(panel.getByRole('radiogroup', { name: 'Model' }).getByRole('radio')).toHaveText([/^Gemini FlashFast\.$/, /^Gemini ProCareful\.$/])
    await panel.getByRole('radio', { name: /Gemini Pro/ }).click()
    await panel.getByRole('radio', { name: 'High' }).click()
    await expect.poll(() => existsSync(path.join(running.agents, 'acp-options.json')) && note('acp-options.json')).toEqual({ model: 'g-pro', level: 'high' })
    await page.locator('.chat-items').click({ position: { x: 5, y: 5 } })
    await send('and now')
    await expect(said().last()).toContainText('You said: and now (g-pro, high thinking)')

    await send('edit sections/_results.qmd: every library => all six libraries')
    await expect(ask()).toContainText('Gemini wants to make this edit')
    await expect(page.locator('.banner.proposal')).toContainText('Gemini’s edit to _results.qmd')
    await ask().getByRole('button', { name: 'Reject…' }).click()
    await ask().getByRole('button', { name: 'Reject', exact: true }).click()
    await expect(said().last()).toContainText('I have left the text as it was.')
    expect(results()).toContain('on every library')
    await send('edit sections/_results.qmd: every library => all six libraries')
    await ask().getByRole('button', { name: 'Accept' }).click()
    await expect(said().last()).toContainText('Done.')
    expect(results()).toContain('on all six libraries')
  })
})

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { launch, makePaper, menu, quit, shot, type Running } from './helpers'

test.describe('Custom writing agents', () => {
  let paper: string
  let running: Running
  let page: Page
  const box = (): Locator => page.locator('.chat-box textarea')
  const said = (): Locator => page.locator('.chat-items .said.claude')
  const note = (name: string): Record<string, any> => JSON.parse(readFileSync(path.join(running.agents, name), 'utf8'))

  test.afterEach(async () => {
    if (running) await quit(running)
  })

  test('switches to read-only Manuscript Critic on ChatGPT/Codex and blocks edits without prompting', async () => {
    paper = makePaper()
    running = await launch(paper, undefined, { claude: true, codex: true })
    page = running.page
    await expect(page.locator('.agent-picker-button')).toContainText('General Assistant', { timeout: 60_000 })

    // Switch assistant to ChatGPT (Codex)
    await page.locator('.picker-button').click()
    await page.locator('.picker-panel').getByRole('radiogroup', { name: 'Assistant' }).getByRole('radio', { name: /^ChatGPT/ }).click()
    await page.keyboard.press('Escape')

    // Switch writing agent to Manuscript Critic (read-only)
    await page.locator('.agent-picker-button').click()
    await page.locator('.picker-panel').getByRole('radiogroup', { name: 'Writing agent' }).getByRole('radio', { name: /^Manuscript Critic/ }).click()
    await expect(page.locator('.agent-picker-button')).toContainText('Manuscript Critic')
    await expect(page.locator('.chat-agent-bar .agent-badge.read-only')).toHaveText('Read-only')
    await expect(page.locator('.chat-send .mode-button.locked')).toHaveText('Read-only')

    // Attempting an edit must be silently declined in read-only sandbox with no ask card
    const before = readFileSync(path.join(paper, 'sections/_results.qmd'), 'utf8')
    await box().fill('edit sections/_results.qmd: every library => all six libraries')
    await box().press('Enter')
    await expect(said().last()).toContainText('I have left the text as it was.')
    expect(await page.locator('.chat-items .ask').count()).toBe(0)
    expect(readFileSync(path.join(paper, 'sections/_results.qmd'), 'utf8')).toBe(before)
    expect(note('codex-started.json')).toMatchObject({ sandbox: 'read-only', approvalPolicy: 'untrusted' })
    expect(note('codex-started.json').developerInstructions).toContain('Active Scriptorium Agent: Manuscript Critic')
  })

  test('manages custom agents and previews compiled prompts in AgentsDialog', async () => {
    paper = makePaper()
    running = await launch(paper, undefined, { claude: true })
    page = running.page
    await expect(page.locator('.agent-picker-button')).toContainText('General Assistant', { timeout: 60_000 })

    await page.locator('.agent-manage-link').click()
    const dialog = page.getByRole('dialog', { name: 'Writing agents and rules' })
    await expect(dialog).toBeVisible()

    // Preview compiled prompt for built-in Scientific Drafter
    await dialog.locator('[data-agent-key="drafter"]').getByRole('button', { name: 'Preview' }).click()
    const preview = dialog.getByRole('region', { name: 'Compiled prompt for drafter' })
    await expect(preview).toContainText('Scientific Drafter')
    await expect(preview).toContainText('one sentence per line')
    await preview.getByRole('button', { name: 'Close preview' }).click()

    // Create a custom per-paper agent
    await dialog.getByRole('button', { name: 'New agent…' }).click()
    const form = dialog.getByRole('form', { name: 'New writing agent' })
    await form.getByLabel('Display name').fill('Methods Drafter')
    await expect(form.getByLabel('Key (filename)')).toHaveValue('methods-drafter')
    await form.getByLabel('Save in').selectOption('paper')
    await form.getByLabel('Description').fill('Drafts detailed methods sections.')
    await form.getByLabel('Agent instructions (Markdown)').fill('Report software versions and parameters clearly.')
    await form.getByRole('button', { name: 'Save agent' }).click()

    // Verify agent appears in list and file was created in <paper>/agents/
    const row = dialog.locator('[data-agent-key="methods-drafter"]')
    await expect(row).toContainText('Methods Drafter')
    await expect(row).toContainText('This paper')
    expect(existsSync(path.join(paper, 'agents', 'methods-drafter.md'))).toBe(true)

    // Activate it and close dialog
    await row.getByRole('button', { name: 'Use' }).click()
    await dialog.getByRole('button', { name: 'Done' }).click()
    await expect(page.locator('.agent-picker-button')).toContainText('Methods Drafter')
    await expect(page.locator('.chat-agent-bar .agent-badge.propose-only')).toHaveText('Propose only')
  })

  test('runs post-turn deterministic checks on edited turns and steps through Section Pipeline gates', async () => {
    paper = makePaper()
    running = await launch(paper, undefined, { claude: true, codex: true })
    page = running.page
    await expect(page.locator('.agent-picker-button')).toContainText('General Assistant', { timeout: 60_000 })

    // Switch to ChatGPT (fake Codex) and Scientific Drafter (propose-only, with checks)
    await page.locator('.picker-button').click()
    await page.locator('.picker-panel').getByRole('radiogroup', { name: 'Assistant' }).getByRole('radio', { name: /^ChatGPT/ }).click()
    await page.keyboard.press('Escape')

    await page.locator('.agent-picker-button').click()
    await page.locator('.picker-panel').getByRole('radiogroup', { name: 'Writing agent' }).getByRole('radio', { name: /^Scientific Drafter/ }).click()

    // Edit introduces an AI tell + unknown citation; accept the propose-only diff and verify check strip renders
    await box().fill('edit sections/_results.qmd: every library => every library as we delve [@missing2099]')
    await box().press('Enter')
    const ask = page.locator('.chat-items .ask')
    await expect(ask).toContainText('ChatGPT wants to make this edit')
    await ask.getByRole('button', { name: 'Accept' }).click()
    const checksStrip = page.locator('.turn-checks')
    await expect(checksStrip).toBeVisible()
    await expect(checksStrip).toContainText('1 citations')
    await expect(checksStrip).toContainText('1 AI tells')
    await expect(checksStrip.getByRole('button', { name: 'Ask agent to fix' })).toBeVisible()

    // Switch to Section Pipeline (3-stage workflow) and walk through the approval gates
    await page.locator('.agent-picker-button').click()
    await page.locator('.picker-panel').getByRole('radiogroup', { name: 'Writing agent' }).getByRole('radio', { name: /^Section Pipeline/ }).click()
    await box().fill('Draft the binding affinity results')
    await box().press('Enter')

    const wfBar = page.locator('.workflow-bar')
    await expect(wfBar).toBeVisible()
    await expect(wfBar.getByRole('button', { name: 'Continue to Draft prose' })).toBeVisible()
    // Stage 1 ran with critic (read-only)
    expect(note('codex-started.json')).toMatchObject({ sandbox: 'read-only' })

    // Advance to Stage 2 (Draft prose -> drafter, workspace-write + propose-only)
    await wfBar.getByRole('button', { name: 'Continue to Draft prose' }).click()
    await expect(wfBar.getByRole('button', { name: 'Continue to Check & Critique' })).toBeVisible()
    expect(note('codex-started.json')).toMatchObject({ sandbox: 'workspace-write', approvalPolicy: 'untrusted' })

    // Advance to Stage 3 (Check & Critique -> critic, read-only) and finish
    await wfBar.getByRole('button', { name: 'Continue to Check & Critique' }).click()
    await expect(wfBar).toContainText('Workflow finished.')
    expect(note('codex-started.json')).toMatchObject({ sandbox: 'read-only' })
  })

  test('auto-selects a coding agent default harness, allows manual override, and runs Python checks', async () => {
    paper = makePaper()
    mkdirSync(path.join(paper, 'code'), { recursive: true })
    writeFileSync(path.join(paper, 'code', 'figlib.py'), 'def size(kind):\n    return (3.3, 2.5)\n', 'utf8')
    running = await launch(paper, undefined, { claude: true, codex: true })
    page = running.page
    await expect(page.locator('.agent-picker-button')).toContainText('General Assistant', { timeout: 60_000 })
    await expect(page.locator('.picker-button')).toContainText('Claude')

    // Customize Coding Agent pinned to ChatGPT (Codex) in this paper
    await page.locator('.agent-manage-link').click()
    const dialog = page.getByRole('dialog', { name: 'Writing agents and rules' })
    await expect(dialog.locator('[data-agent-key="coder"]')).toContainText('Coding Agent')
    await dialog.locator('[data-agent-key="coder"]').getByRole('button', { name: 'Customize' }).click()
    const form = dialog.getByRole('form', { name: 'New writing agent' })
    await form.getByLabel('Display name').fill('Codex Coder')
    await form.getByLabel('Save in').selectOption('paper')
    await form.getByLabel('Default harness').selectOption('chatgpt')
    await form.getByRole('button', { name: 'Save agent' }).click()

    const row = dialog.locator('[data-agent-key="codex-coder"]')
    await expect(row).toContainText('Codex Coder')
    await expect(row).toContainText('Codex')

    // Activating the coding agent auto-switches the active harness from Claude to ChatGPT (Codex)
    await row.getByRole('button', { name: 'Use' }).click()
    await dialog.getByRole('button', { name: 'Done' }).click()
    await expect(page.locator('.agent-picker-button')).toContainText('Codex Coder')
    await expect(page.locator('.picker-button')).toContainText('ChatGPT')

    // Send an edit to code/figlib.py introducing a syntax error and verify Python syntax check fires
    await box().fill('edit code/figlib.py: def size => def size(')
    await box().press('Enter')
    const ask = page.locator('.chat-items .ask')
    await expect(ask).toContainText('ChatGPT wants to make this edit')
    await ask.getByRole('button', { name: 'Accept' }).click()
    const checksStrip = page.locator('.turn-checks')
    await expect(checksStrip).toBeVisible()
    await expect(checksStrip).toContainText('1 Python syntax')
    expect(note('codex-started.json').developerInstructions).toContain('Active Scriptorium Agent: Codex Coder')
    expect(note('codex-started.json').developerInstructions).toContain('### Paper Code Environment')

    // Manual override back to Claude keeps Codex Coder active
    await page.locator('.picker-button').click()
    await page.locator('.picker-panel').getByRole('radiogroup', { name: 'Assistant' }).getByRole('radio', { name: /^Claude/ }).click()
    await page.keyboard.press('Escape')
    await expect(page.locator('.picker-button')).toContainText('Claude')
    await expect(page.locator('.agent-picker-button')).toContainText('Codex Coder')
  })

  test('moves from writing to a specific block, reviews a real patch and undoes it in the same chat', async () => {
    paper = makePaper({ figures: true })
    const file = path.join(paper, 'sections/_figures.qmd')
    const before = readFileSync(file, 'utf8')
    running = await launch(paper, undefined, { claude: { plan: 'Claude Max' }, mode: 'ask' })
    page = running.page
    await page.locator('.file-row', { hasText: '_figures.qmd' }).click()
    await expect(page.getByRole('button', { name: /Agent runs/ })).toHaveCount(0)
    await box().fill('Keep the series blue')
    await box().press('Enter')
    await expect(said().last()).toContainText('Keep the series blue')
    await expect(page.locator('.chat-send')).not.toContainText('Stop')
    await box().fill('Which data are plotted?')
    await page.getByRole('button', { name: 'Edit code block at line 5 with the Coding Agent' }).click()
    await expect(page.locator('.agent-picker-button')).toContainText('Coding Agent')
    await expect(box()).toBeFocused()
    await expect(box()).toHaveValue('Which data are plotted?')
    await expect(page.locator('.chat-context')).toHaveAttribute('title', /fig-line/)
    await expect(page.getByLabel('Code block', { exact: true })).toHaveValue('5')
    await expect(page.locator('.chat-items .said.user')).toContainText('Keep the series blue')
    await box().press('Enter')
    await expect(said().last()).toContainText('L9: ax.plot')
    await expect(said().last()).toContainText('Keep the series blue')
    await expect(said().last()).not.toContainText('Recovery rises')
    await expect(said().last()).not.toContainText('raise ValueError')
    await page.getByLabel('Code block', { exact: true }).selectOption('13')
    await expect(page.locator('.chat-context')).toHaveAttribute('title', /fig-broken/)
    await page.getByLabel('Code block', { exact: true }).selectOption('5')
    await box().fill('edit sections/_figures.qmd: [2, 4, 8] => [2, 4, 9]')
    await box().press('Enter')
    await expect(page.locator('.banner.proposal')).toContainText('_figures.qmd')
    await expect(page.locator('.chat-items .ask .diff-line.add')).toContainText('[2, 4, 9]')
    expect(readFileSync(file, 'utf8')).toBe(before)
    await shot(running, 'code-block-proposal')
    await page.locator('.banner.proposal').getByText('Accept').click()
    await expect(page.locator('.turn-card')).toContainText('_figures.qmd')
    expect(readFileSync(file, 'utf8')).toBe(before.replace('[2, 4, 8]', '[2, 4, 9]'))
    await page.locator('.turn-card').getByText('Undo').click()
    await page.getByRole('dialog', { name: 'Undo this turn' }).getByRole('button', { name: 'Put Back 1 File' }).click()
    await expect.poll(() => readFileSync(file, 'utf8')).toBe(before)
  })

  test('previews code returned as text against just the selection without running or saving it', async () => {
    paper = makePaper({ figures: true })
    const file = path.join(paper, 'sections/_figures.qmd')
    const before = readFileSync(file, 'utf8')
    running = await launch(paper, undefined, { claude: { plan: 'Claude Max' }, mode: 'ask' })
    page = running.page
    await page.locator('.file-row', { hasText: '_figures.qmd' }).click()
    await page.getByRole('button', { name: 'Edit code block at line 5 with the Coding Agent' }).click()
    const plot = page.locator('.cm-line', { hasText: 'ax.plot' })
    await plot.click()
    await page.keyboard.press('Home')
    await page.keyboard.press('Shift+End')
    await expect(page.locator('.chat-context')).toContainText('selection L9')
    await box().fill('Show a scatter plot instead')
    await box().press('Enter')
    const review = page.getByRole('button', { name: /Review selection replacement/ })
    await review.click()
    const proposal = page.getByRole('group', { name: 'Review code replacement' })
    await expect(proposal.locator('.diff-line.add')).toContainText('ax.scatter')
    await expect(plot).toBeVisible()
    await proposal.getByText('Cancel').click()
    await expect(plot).toBeVisible()
    await review.click()
    await expect(proposal.getByText('Replace selection')).toBeVisible()
    if (process.env.SCRIPTORIUM_SHOTS) {
      await expect(page.locator('.status-render')).toContainText('Preview rendered', { timeout: 60_000 })
      await page.waitForTimeout(250)
      await shot(running, 'snippet-review')
    }
    await proposal.getByText('Replace selection').click()
    await expect(page.locator('.cm-line', { hasText: 'ax.scatter' })).toBeVisible()
    await expect(page.locator('.cm-fig-out')).toHaveCount(0)
    expect(readFileSync(file, 'utf8')).toBe(before)
    await page.keyboard.press('ControlOrMeta+z')
    await expect(plot).toBeVisible()
    await menu(running.app, 'save')
    expect(readFileSync(file, 'utf8')).toBe(before)
  })

  test('identifies the selected prose range for a writer and lists code targets without that prose for a coder', async () => {
    paper = makePaper({ figures: true })
    running = await launch(paper, undefined, { claude: { plan: 'Claude Max' } })
    page = running.page
    await page.locator('.file-row', { hasText: '_figures.qmd' }).click()
    await page.locator('.agent-picker-button').click()
    await page.locator('[data-agent="coder"]').click()
    await page.locator('.cm-line', { hasText: 'Recovery rises' }).click()
    await page.keyboard.press('Home')
    await page.keyboard.press('Shift+End')
    await box().fill('Which cells can I edit?')
    await box().press('Enter')
    await expect(said().last()).toContainText('fig-broken [python] lines 13-16')
    await expect(said().last()).not.toContainText('Recovery rises')
    await expect(page.locator('.chat-send')).not.toContainText('Stop')
    await page.locator('.agent-picker-button').click()
    await page.locator('[data-agent="drafter"]').click()
    await expect(page.locator('.chat-context')).toContainText('selection L3')
    await box().fill('What is selected?')
    await box().press('Enter')
    await expect(said().last()).toContainText('selection_range: 3:1–3:37')
    await expect(said().last()).toContainText('Recovery rises as the window widens.')
    await expect(page.locator('.chat-items .said.user')).toHaveCount(2)
  })
})

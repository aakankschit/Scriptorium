import { expect, test } from '@playwright/test'
import { launch, makePaper, menu, quit, shot } from './helpers'

test('New Chat from a hidden pane preserves all four composers at the minimum window size', async () => {
  const running = await launch(makePaper(), undefined, { claude: { plan: 'Claude Max' } })
  try {
    const { page, app } = running
    const chats = page.locator('.chat-tile')
    const boxes = chats.locator('.chat-box textarea')
    await expect(boxes.first()).toBeVisible({ timeout: 30_000 })
    await boxes.first().fill('Unsent paper message')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(880, 560))
    await menu(app, 'toggle-chat')
    await expect(boxes.first()).toBeHidden()
    for (let n = 2; n <= 4; n++) {
      await menu(app, 'new-chat')
      await expect(boxes).toHaveCount(n)
      await expect(boxes.nth(n - 1)).toBeFocused()
      await boxes.nth(n - 1).fill('Notes for chat ' + n)
    }
    await expect(page.getByRole('button', { name: 'New chat', exact: true })).toBeDisabled()
    for (let i = 0; i < 4; i++) {
      await expect(boxes.nth(i)).toBeInViewport({ ratio: 1 })
      const transcript = chats.nth(i).locator('.chat-items')
      expect(await transcript.evaluate((el) => el.clientHeight)).toBeGreaterThanOrEqual(42)
      expect(await chats.nth(i).evaluate((node) => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(1)
      await expect(chats.nth(i).getByRole('button', { name: 'Send', exact: true })).toBeInViewport({ ratio: 1 })
      expect(await chats.nth(i).evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
      await expect(boxes.nth(i)).toHaveValue(i ? 'Notes for chat ' + (i + 1) : 'Unsent paper message')
    }
    await shot(running, 'compact-chats')
    await menu(app, 'toggle-chat')
    await menu(app, 'toggle-chat')
    await expect(boxes.nth(3)).toHaveValue('Notes for chat 4')
    await expect(boxes.first()).toHaveValue('Unsent paper message')
  } finally {
    await quit(running)
  }
})

test('model and effort selected during startup reach the first message', async () => {
  const running = await launch(makePaper(), undefined, { claude: { plan: 'Claude Max' }, codex: true })
  try {
    const { page } = running
    await expect(page.locator('.chat-box textarea')).toBeVisible({ timeout: 30_000 })
    await page.evaluate(async () => {
      const api = window.api
      await api.chatChoose('chatgpt')
      await api.chatLook(['chatgpt'])
      await api.chatNew()
      await Promise.all([api.chatStart(), api.chatModel('gpt-sol'), api.chatEffort('high')])
      await api.chatSend('first message')
    })
    const reply = page.locator('.chat-items .said.claude').last()
    await expect(reply).toContainText('effort)')
    await expect(reply).toContainText('first message (gpt-sol, high effort)', { timeout: 2000 })
  } finally {
    await quit(running)
  }
})

test('local provider logos follow the active assistant and starter prompts only prepare drafts', async () => {
  const running = await launch(makePaper({ figures: true }), undefined, { claude: { plan: 'Claude Max' }, codex: true, acp: true })
  try {
    const { page, app } = running
    const panel = page.locator('[data-chat-id="paper"]')
    const draft = panel.locator('.chat-box textarea')
    const picker = panel.locator('.picker-button')
    await page.locator('.file-row', { hasText: '_figures.qmd' }).click()
    await expect(panel.locator('.paper-welcome .provider-logo')).toHaveAttribute('data-provider', 'claude')
    if (process.env.SCRIPTORIUM_SHOTS) {
      await expect(page.locator('.status-render')).toContainText('Preview rendered', { timeout: 60_000 })
      await page.waitForTimeout(250)
      await shot(running, 'assistant-home')
    }
    await draft.fill('Keep my draft.')
    await panel.getByRole('button', { name: 'Tighten the writing' }).click()
    await expect(draft).toBeFocused()
    await expect(draft).toHaveValue(/^Keep my draft\.\n\nTighten the wording/)
    await expect(panel.locator('.said')).toHaveCount(0)
    await draft.clear()
    await picker.click()
    const providers = panel.getByRole('radiogroup', { name: 'Assistant' })
    const logos = providers.locator('.provider-logo')
    await expect(logos).toHaveCount(4)
    await expect.poll(() => logos.evaluateAll((images) => images.every((img) =>
      img instanceof HTMLImageElement && img.naturalWidth > 0 && img.src.startsWith('file:')))).toBe(true)
    expect(await logos.evaluateAll((images) => images.map((img) => img.getAttribute('src')?.split('/').pop())))
      .toEqual(['claude-color.svg', 'openai.svg', 'gemini-color.svg', 'ollama.svg'])
    await providers.locator('[data-assistant="chatgpt"]').click()
    await expect(picker.locator('.provider-logo')).toHaveAttribute('data-provider', 'chatgpt')
    await expect(picker).toContainText('GPT-Sol')
    if (process.env.SCRIPTORIUM_SHOTS) {
      await expect(providers.locator('[data-assistant="gemini"]')).toContainText('ready')
      await page.waitForTimeout(180)
      await shot(running, 'assistant-providers')
    }
    await providers.locator('[data-assistant="gemini"]').click()
    await page.keyboard.press('Escape')
    await expect(panel.locator('.paper-welcome .provider-logo')).toHaveAttribute('data-provider', 'gemini')
    await page.getByRole('button', { name: 'Edit code block at line 5 with the Coding Agent' }).click()
    await panel.getByRole('button', { name: 'Explain this block' }).click()
    await expect(draft).toHaveValue(/^Explain what this code block/)
    await expect(panel.locator('.said')).toHaveCount(0)
    if (process.env.SCRIPTORIUM_SHOTS) {
      await expect(panel.locator('.chat-send')).not.toContainText('Stop')
      await page.waitForTimeout(180)
      await shot(running, 'assistant-code')
    }
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(880, 560))
    await picker.click()
    await expect(providers).toBeVisible()
    for (const selector of ['.assistant-head', '.chat-agent-bar', '.picker-panel', '.chat-box']) {
      expect(await panel.locator(selector).evaluate((el) => el.scrollWidth - el.clientWidth), selector).toBeLessThanOrEqual(1)
    }
    await page.keyboard.press('Escape')
    await draft.press('Enter')
    await expect(panel.locator('.reply-author .provider-logo').first()).toHaveAttribute('data-provider', 'gemini')
    await expect(panel.getByRole('button', { name: 'Send', exact: true })).toBeInViewport({ ratio: 1 })
  } finally {
    await quit(running)
  }
})

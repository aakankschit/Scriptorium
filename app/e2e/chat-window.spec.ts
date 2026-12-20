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

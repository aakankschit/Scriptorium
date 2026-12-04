import path from 'node:path'
import type { MenuItemConstructorOptions } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { bundledClaudePath } from '../src/main/bundledClaude'
import { buildMenuTemplate } from '../src/main/menu'

vi.mock('electron', () => ({ app: { name: 'Scriptorium' }, BrowserWindow: {}, Menu: {} }))

describe('Claude Code in the packaged app', () => {
  const resources = path.resolve('resources')
  const prefix = path.join(resources, 'app.asar.unpacked', 'node_modules', '@anthropic-ai')

  it('finds the platform package and uses the native executable name', () => {
    const mac = path.join(prefix, 'claude-agent-sdk-darwin-arm64', 'claude')
    const win = path.join(prefix, 'claude-agent-sdk-win32-x64', 'claude.exe')
    const exists = (file: string): boolean => file === mac || file === win
    expect(bundledClaudePath(resources, 'darwin', 'arm64', exists)).toBe(mac)
    expect(bundledClaudePath(resources, 'win32', 'x64', exists)).toBe(win)
    expect(bundledClaudePath(resources, 'win32', 'arm64', exists)).toBeUndefined()
  })
})

describe('the native application menu', () => {
  const options = { newWindow: () => {}, dev: true }
  const items = (menu: MenuItemConstructorOptions[], name: string): MenuItemConstructorOptions[] =>
    menu.find((item) => item.label === name)?.submenu as MenuItemConstructorOptions[]

  it('keeps the application menu and sidebar shortcut on macOS', () => {
    const menu = buildMenuTemplate(options, 'darwin')
    expect(items(menu, 'Scriptorium')).toContainEqual({ role: 'quit' })
    expect(items(menu, 'File')).not.toContainEqual({ role: 'quit' })
    expect(items(menu, 'View')).toContainEqual(expect.objectContaining({ label: 'Toggle Sidebar', accelerator: 'Ctrl+Cmd+S' }))
  })

  it('puts Quit under File and uses the Windows sidebar shortcut', () => {
    const menu = buildMenuTemplate(options, 'win32')
    expect(menu.map((item) => item.label)).not.toContain('Scriptorium')
    expect(items(menu, 'File').slice(-2)).toEqual([{ type: 'separator' }, { role: 'quit' }])
    expect(items(menu, 'View')).toContainEqual(expect.objectContaining({ label: 'Toggle Sidebar', accelerator: 'CmdOrCtrl+B' }))
  })

  it.each(['darwin', 'win32'] as const)('assigns the common accelerators on %s', (platform) => {
    const menu = buildMenuTemplate(options, platform)
    expect(items(menu, 'View')).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: 'Toggle Comments', accelerator: 'CmdOrCtrl+Alt+C' }),
      expect.objectContaining({ label: 'Toggle Preview', accelerator: 'CmdOrCtrl+Alt+P' }),
      expect.objectContaining({ label: 'Toggle Render Log', accelerator: 'CmdOrCtrl+Alt+L' }),
      expect.objectContaining({ role: 'reload', accelerator: 'CmdOrCtrl+Alt+R' }),
    ]))
    expect(items(menu, 'Assistant')).toContainEqual(expect.objectContaining({ label: 'Show or Hide Assistant', accelerator: 'CmdOrCtrl+Alt+K' }))
    expect(items(menu, 'File')).toContainEqual(expect.objectContaining({ label: 'Update Paper Template…' }))
    expect(items(menu, 'Review')).toContainEqual(expect.objectContaining({ label: 'Show Reply', accelerator: 'CmdOrCtrl+Alt+G' }))
    expect(items(buildMenuTemplate({ ...options, dev: false }, platform), 'View')).not.toContainEqual(expect.objectContaining({ role: 'reload' }))
  })
})

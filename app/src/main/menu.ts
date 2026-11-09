import { app, BrowserWindow, Menu, type MenuItemConstructorOptions } from 'electron'
import type { MenuAction } from '@shared/types'

function send(action: MenuAction): () => void {
  return () => BrowserWindow.getFocusedWindow()?.webContents.send('menu', action)
}

export function buildMenu(options: { newWindow: () => void; dev: boolean }): Menu {
  const template: MenuItemConstructorOptions[] = [
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'File',
      submenu: [
        { label: 'Open Paper…', accelerator: 'CmdOrCtrl+O', click: send('open-paper') },
        { label: 'New Window', accelerator: 'CmdOrCtrl+Shift+N', click: options.newWindow },
        { label: 'Go to File…', accelerator: 'CmdOrCtrl+P', click: send('quick-open') },
        { type: 'separator' },
        { label: 'Save', accelerator: 'CmdOrCtrl+S', click: send('save') },
        { label: 'Save All', accelerator: 'CmdOrCtrl+Alt+S', click: send('save-all') },
        { type: 'separator' },
        { label: 'Close Tab', accelerator: 'CmdOrCtrl+W', click: send('close-tab') },
        { label: 'Close Window', accelerator: 'CmdOrCtrl+Shift+W', role: 'close' },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { label: 'Toggle Sidebar', accelerator: 'Ctrl+Cmd+S', click: send('toggle-sidebar') },
        { label: 'Toggle Preview', accelerator: 'Alt+Cmd+P', click: send('toggle-dock') },
        { label: 'Toggle Render Log', accelerator: 'Alt+Cmd+L', click: send('toggle-log') },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        ...(options.dev
          ? ([{ type: 'separator' }, { role: 'reload', accelerator: 'Alt+Cmd+R' }, { role: 'toggleDevTools' }] as MenuItemConstructorOptions[])
          : ([{ type: 'separator' }, { role: 'toggleDevTools' }] as MenuItemConstructorOptions[])),
      ],
    },
    {
      label: 'Render',
      submenu: [
        { label: 'Render Preview', accelerator: 'CmdOrCtrl+R', click: send('render-html') },
        { label: 'Render PDF', accelerator: 'CmdOrCtrl+Shift+R', click: send('render-pdf') },
      ],
    },
    { role: 'windowMenu' },
  ]
  return Menu.buildFromTemplate(template)
}

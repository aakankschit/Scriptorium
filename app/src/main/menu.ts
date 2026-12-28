import { app, BrowserWindow, Menu, type MenuItemConstructorOptions } from 'electron'
import type { MenuAction } from '@shared/types'

function send(action: MenuAction): () => void {
  return () => BrowserWindow.getFocusedWindow()?.webContents.send('menu', action)
}

export function buildMenu(options: { newWindow: () => void; dev: boolean }): Menu {
  return Menu.buildFromTemplate(buildMenuTemplate(options))
}

export function buildMenuTemplate(options: { newWindow: () => void; dev: boolean }, platform: NodeJS.Platform = process.platform): MenuItemConstructorOptions[] {
  const appMenu: MenuItemConstructorOptions[] = platform === 'darwin' ? [
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        { label: 'Setup…', click: send('setup') },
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
  ] : []
  const fileQuit: MenuItemConstructorOptions[] = platform === 'darwin' ? [] : [{ type: 'separator' }, { role: 'quit' }]
  const developerTools: MenuItemConstructorOptions[] = [{ type: 'separator' }]
  if (options.dev) developerTools.push({ role: 'reload', accelerator: 'CmdOrCtrl+Alt+R' })
  developerTools.push({ role: 'toggleDevTools' })
  return [
    ...appMenu,
    {
      label: 'File',
      submenu: [
        { label: 'New Paper…', accelerator: 'CmdOrCtrl+N', click: send('new-paper') },
        { label: 'New Paper in This Folder…', click: send('new-paper-in-folder') },
        { label: 'Update Paper Template…', click: send('update-template') },
        { label: 'Set Up This Folder…', click: send('init-paper') },
        { label: 'Open Paper…', accelerator: 'CmdOrCtrl+O', click: send('open-paper') },
        { label: 'Open from GitHub…', click: send('open-from-github') },
        { label: 'New Window', accelerator: 'CmdOrCtrl+Shift+N', click: options.newWindow },
        { label: 'Go to File…', accelerator: 'CmdOrCtrl+P', click: send('quick-open') },
        { type: 'separator' },
        { label: 'Save', accelerator: 'CmdOrCtrl+S', click: send('save') },
        { label: 'Save All', accelerator: 'CmdOrCtrl+Alt+S', click: send('save-all') },
        { type: 'separator' },
        { label: 'Journal Formats…', click: send('journal-formats') },
        { label: 'Export Submission…', accelerator: 'CmdOrCtrl+Shift+E', click: send('export-submission') },
        { type: 'separator' },
        { label: 'Close Tab', accelerator: 'CmdOrCtrl+W', click: send('close-tab') },
        { label: 'Close Window', accelerator: 'CmdOrCtrl+Shift+W', role: 'close' },
        ...fileQuit,
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { label: 'Toggle Sidebar', accelerator: platform === 'darwin' ? 'Ctrl+Cmd+S' : 'CmdOrCtrl+B', click: send('toggle-sidebar') },
        { label: 'Toggle Comments', accelerator: 'CmdOrCtrl+Alt+C', click: send('toggle-margin') },
        { label: 'Toggle Preview', accelerator: 'CmdOrCtrl+Alt+P', click: send('toggle-dock') },
        { label: 'Toggle Render Log', accelerator: 'CmdOrCtrl+Alt+L', click: send('toggle-log') },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        ...developerTools,
      ],
    },
    {
      label: 'Render',
      submenu: [
        { label: 'Render Preview', accelerator: 'CmdOrCtrl+R', click: send('render-html') },
        { label: 'Render PDF', accelerator: 'CmdOrCtrl+Shift+R', click: send('render-pdf') },
        { type: 'separator' },
        { label: 'Run Figure Cell', accelerator: 'CmdOrCtrl+Shift+Return', click: send('run-cell') },
        { type: 'separator' },
        { label: 'Python Environment…', click: send('show-python') },
        { label: 'Check the Paper’s Setup…', click: send('show-checks') },
      ],
    },
    {
      label: 'References',
      submenu: [
        { label: 'Insert Citation…', accelerator: 'CmdOrCtrl+Shift+C', click: send('insert-citation') },
        { label: 'References and Zotero…', click: send('show-references') },
        { label: 'Refresh from Zotero', click: send('refresh-references') },
      ],
    },
    {
      label: 'Assistant',
      submenu: [
        { label: 'Show or Hide Assistant', accelerator: 'CmdOrCtrl+Alt+K', click: send('toggle-chat') },
        { label: 'New Chat', click: send('new-chat') },
      ],
    },
    {
      label: 'Review',
      submenu: [
        { label: 'Comment on Selection', accelerator: 'CmdOrCtrl+Alt+M', click: send('comment-selection') },
        { label: 'Submit Comments as Issues…', click: send('submit-comments') },
        { label: 'Refresh from GitHub', click: send('sync-issues') },
        { type: 'separator' },
        { label: 'Send a Version…', click: send('send-version') },
        { label: 'Who Has What', click: send('who-has-what') },
        { label: 'Import Review…', click: send('import-review') },
        { type: 'separator' },
        { label: 'Show Reply', accelerator: 'CmdOrCtrl+Alt+G', click: send('show-reply') },
        { label: 'Update Google Doc Now', click: send('update-reply') },
        { label: 'Build the Diff', click: send('build-diff') },
        { type: 'separator' },
        { label: 'Record Where Comments Are Now', click: send('locate-comments') },
      ],
    },
    {
      label: 'History',
      submenu: [
        { label: 'Compare with the Last Version', accelerator: 'CmdOrCtrl+Shift+D', click: send('compare-last') },
        { label: 'Compare With…', click: send('compare-with') },
        { type: 'separator' },
        { label: 'Save a Version…', accelerator: 'CmdOrCtrl+Shift+S', click: send('save-version') },
        { label: 'Get the Latest…', click: send('get-latest') },
        { label: 'Push Versions…', click: send('push-versions') },
        { type: 'separator' },
        { label: 'Show Changes…', click: send('show-changes') },
        { label: 'Show History', click: send('show-history') },
      ],
    },
    { role: 'windowMenu' },
    ...(platform === 'darwin' ? [] : [{ label: 'Help', submenu: [{ label: 'Setup…', click: send('setup') }] }]),
  ]
}

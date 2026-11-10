import { createHash } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, shell, type WebContents } from 'electron'
import { RpcFailure } from '@shared/jsonrpc'
import type { BackendAnswer, InitialState, RenderJob, Settings, TroubleKind } from '@shared/types'
import { resolveEnv } from './env'
import { buildMenu } from './menu'
import { PaperSession } from './paper'
import { SettingsStore } from './settings'

// A separate user-data folder, for tests and for trying things without touching real settings.
if (process.env.SCRIPTORIUM_USER_DATA) app.setPath('userData', process.env.SCRIPTORIUM_USER_DATA)

// Where the papers' render shadows are kept. It must have no folder whose name starts with a dot.
const cacheRoot = process.env.SCRIPTORIUM_CACHE || path.join(os.homedir(), 'Library', 'Caches', 'Scriptorium')
/** Tests and tooling open windows that must not take the keyboard from whoever is at the computer. */
const quiet = !!process.env.SCRIPTORIUM_NO_FOCUS
if (quiet) {
  // such a window is often behind others, and Chromium stops drawing a covered window
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
  app.commandLine.appendSwitch('disable-renderer-backgrounding')
}

const dev = !app.isPackaged && !!process.env.ELECTRON_RENDERER_URL
const previewPreload = path.join(__dirname, '../preload/preview.js')

let settings: SettingsStore
let env: Promise<NodeJS.ProcessEnv>
const sessions = new Map<number, PaperSession>()
const initialPaper = new Map<number, string | null>()
const dirty = new Map<number, number>()
const closing = new Set<number>()

/** A paper's own folder in the cache: its name, and a few characters of a hash of its path. */
function shadowFor(repo: string): string {
  const name = path.basename(repo).replace(/[^\w-]+/g, '-').replace(/^-+/, '') || 'paper'
  const hash = createHash('sha1').update(repo).digest('hex').slice(0, 8)
  return path.join(cacheRoot, 'shadows', `${name}-${hash}`)
}

function isFolder(p: string): boolean {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}

/** The folder named on the command line, if any. */
function paperFromArgs(argv: string[]): string | null {
  const args = argv.slice(app.isPackaged ? 1 : 2).filter((a) => !a.startsWith('-'))
  const found = args.map((a) => path.resolve(a)).find(isFolder)
  return found ?? null
}

function send(contents: WebContents, channel: string, ...payload: unknown[]): void {
  if (!contents.isDestroyed()) contents.send(channel, ...payload)
}

function createWindow(paper: string | null): BrowserWindow {
  const win = new BrowserWindow({
    width: 1480,
    height: 940,
    minWidth: 880,
    minHeight: 560,
    show: false,
    title: 'Scriptorium',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 13 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1c1c1e' : '#ffffff',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      webviewTag: true,
      backgroundThrottling: !quiet,
    },
  })
  const contents = win.webContents
  const id = contents.id
  initialPaper.set(id, paper)

  win.once('ready-to-show', () => (quiet ? win.showInactive() : win.show()))
  win.on('close', (event) => {
    if (closing.has(id) || !(dirty.get(id) ?? 0)) return
    event.preventDefault()
    const count = dirty.get(id) ?? 0
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      message: count === 1 ? 'One file has unsaved changes.' : `${count} files have unsaved changes.`,
      detail: 'Your changes will be lost if you do not save them.',
      buttons: ['Save All', 'Cancel', "Don't Save"],
      defaultId: 0,
      cancelId: 1,
    })
    if (choice === 0) send(contents, 'menu', 'save-all-and-close')
    else if (choice === 2) {
      closing.add(id)
      win.close()
    }
  })
  win.on('closed', () => {
    sessions.get(id)?.dispose()
    sessions.delete(id)
    initialPaper.delete(id)
    dirty.delete(id)
    closing.delete(id)
  })

  // The window shows only the app. Links open in the browser.
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  contents.on('will-navigate', (event, url) => {
    if (dev && url.startsWith(process.env.ELECTRON_RENDERER_URL!)) return
    event.preventDefault()
  })
  // The preview is a <webview>: it gets our preload and nothing else, and shows only files.
  contents.on('will-attach-webview', (event, webPreferences, params) => {
    delete webPreferences.preload
    webPreferences.preload = previewPreload
    webPreferences.nodeIntegration = false
    webPreferences.contextIsolation = true
    webPreferences.sandbox = true
    webPreferences.plugins = true // Chromium's PDF viewer
    if (params.src && !params.src.startsWith('file:') && params.src !== 'about:blank') event.preventDefault()
  })

  if (dev) void win.loadURL(process.env.ELECTRON_RENDERER_URL!)
  else void win.loadFile(path.join(__dirname, '../renderer/index.html'))
  return win
}

/** Keep a preview on the paper's rendered files; send any other link to the browser. */
function guardPreview(contents: WebContents): void {
  const external = (url: string): boolean => {
    if (url.startsWith('file:')) return false
    if (/^https?:/.test(url)) void shell.openExternal(url)
    return true
  }
  contents.setWindowOpenHandler(({ url }) => {
    external(url)
    return { action: 'deny' }
  })
  contents.on('will-navigate', (event, url) => {
    if (external(url)) event.preventDefault()
  })
}

function sessionOf(contents: WebContents): PaperSession {
  const session = sessions.get(contents.id)
  if (!session) throw new Error('No paper is open in this window.')
  return session
}

async function openPaper(contents: WebContents, folder: string): Promise<PaperSession> {
  sessions.get(contents.id)?.dispose()
  sessions.delete(contents.id)
  const session = await PaperSession.open(folder, settings.get().backendCommand, await env, shadowFor, {
    info: (info) => send(contents, 'paper:info', info),
    changes: (changes) => send(contents, 'fs:changed', changes),
    renderState: (state) => send(contents, 'render:state', state),
    renderLog: (key, text, fresh) => send(contents, 'render:log', key, text, fresh),
    backend: (status) => send(contents, 'backend:status', status),
  })
  if (contents.isDestroyed()) {
    session.dispose()
    throw new Error('The window was closed.')
  }
  sessions.set(contents.id, session)
  settings.addRecent(session.repo)
  const win = BrowserWindow.fromWebContents(contents)
  win?.setTitle(session.info.name)
  win?.setRepresentedFilename(session.repo)
  return session
}

const KINDS: readonly string[] = ['sign-in', 'offline', 'gone'] satisfies TroubleKind[]

/** A call's outcome as a value, so the window learns what kind of trouble it was (an error crossing to it keeps only its text). */
async function answer<T>(call: Promise<T>): Promise<BackendAnswer<T>> {
  try {
    return { ok: true, result: await call }
  } catch (e) {
    const kind = e instanceof RpcFailure && e.data && KINDS.includes(e.data) ? (e.data as TroubleKind) : null
    return { ok: false, message: e instanceof Error ? e.message : String(e), kind }
  }
}

function registerIpc(): void {
  ipcMain.handle('app:initial', (event): InitialState => ({
    paper: initialPaper.get(event.sender.id) ?? null,
    previewPreload: pathToFileURL(previewPreload).href,
    settings: settings.get(),
  }))
  ipcMain.handle('paper:pick', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const options = {
      title: 'Open Paper',
      message: "Choose the paper's folder",
      properties: ['openDirectory' as const],
    }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    return result.canceled ? null : result.filePaths[0]
  })
  ipcMain.handle('paper:open', async (event, folder: string) => {
    if (typeof folder !== 'string' || !isFolder(folder)) throw new Error(`${folder} is not a folder.`)
    const session = await openPaper(event.sender, folder)
    return { info: session.info, backend: session.backend.status, renders: session.renderStates() }
  })
  ipcMain.handle('fs:read', (event, rel: string) => sessionOf(event.sender).read(rel))
  ipcMain.handle('fs:write', (event, rel: string, text: string) => sessionOf(event.sender).write(rel, text))
  ipcMain.handle('fs:image', (event, rel: string) => sessionOf(event.sender).image(rel))
  ipcMain.handle('render:request', (event, job: RenderJob) => sessionOf(event.sender).render(job))
  ipcMain.handle('render:log', (event, key: string) => sessionOf(event.sender).renderLog(key))
  ipcMain.handle('backend:call', (event, method: string, params: Record<string, unknown>) =>
    sessionOf(event.sender).backend.call(method, params),
  )
  ipcMain.handle('backend:try', (event, method: string, params: Record<string, unknown>) =>
    answer(sessionOf(event.sender).backend.call(method, params)),
  )
  ipcMain.handle('reply:view', (event, round: string) => answer(sessionOf(event.sender).replyView(round)))
  ipcMain.handle('reply:diff', (event, round: string, rebuild: boolean) =>
    answer(sessionOf(event.sender).replyDiff(round, !!rebuild)),
  )
  ipcMain.handle('google:pick-client', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const options = {
      title: 'OAuth Client File',
      message: 'Choose the OAuth client file you downloaded from Google Cloud Console',
      properties: ['openFile' as const],
      filters: [{ name: 'JSON', extensions: ['json'] }],
    }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    return result.canceled ? null : result.filePaths[0]
  })
  ipcMain.handle('settings:get', () => settings.get())
  ipcMain.handle('settings:update', (_event, change: Partial<Settings>) => settings.update(change))
  ipcMain.on('window:dirty', (event, count: number) => {
    dirty.set(event.sender.id, count)
    BrowserWindow.fromWebContents(event.sender)?.setDocumentEdited(count > 0)
  })
  ipcMain.on('window:close', (event) => {
    closing.add(event.sender.id)
    BrowserWindow.fromWebContents(event.sender)?.close()
  })
  ipcMain.on('window:new', (_event, folder: string | null) => {
    createWindow(folder && isFolder(folder) ? folder : null)
  })
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv) => {
    createWindow(paperFromArgs(argv))
  })
  app.on('web-contents-created', (_event, contents) => {
    if (contents.getType() === 'webview') guardPreview(contents)
  })
  app.on('open-file', (event, file) => {
    event.preventDefault()
    const folder = isFolder(file) ? file : path.dirname(file)
    if (app.isReady()) createWindow(folder)
    else process.env.SCRIPTORIUM_PAPER = folder
  })
  app.on('window-all-closed', () => {
    app.quit()
  })

  void app.whenReady().then(() => {
    // the packaged app carries its icon; run from the build folder, the Dock would show Electron's
    if (!app.isPackaged) app.dock?.setIcon(path.join(__dirname, '../../resources/icon.png'))
    settings = new SettingsStore(path.join(app.getPath('userData'), 'settings.json'))
    env = resolveEnv()
    registerIpc()
    Menu.setApplicationMenu(buildMenu({ newWindow: () => createWindow(null), dev }))
    const asked = process.env.SCRIPTORIUM_PAPER || paperFromArgs(process.argv)
    const last = settings.get().recent.find((p) => existsSync(p)) ?? null
    createWindow(asked && isFolder(asked) ? path.resolve(asked) : last)
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow(null)
    })
  })
}

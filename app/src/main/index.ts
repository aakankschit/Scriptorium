import { createHash } from 'node:crypto'
import type { ChatState, ChatWorkspace, PaperChoice } from '@shared/chatWorkspace'
import { ChatArchive, recentConversation } from './chatArchive'
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, nativeTheme, safeStorage, shell, type WebContents } from 'electron'
import { RpcFailure } from '@shared/jsonrpc'
import {
  ASSISTANT_IDS,
  type AgentAccess,
  type AgentList,
  type AppToolName,
  type ChatAbout,
  type DraftChatConfig,
  type DraftFile,
  type AssistantId,
  type BackendAnswer,
  type ChatAnswer,
  type ChatMode,
  type ChatPast,
  type ChatStatus,
  type ClaudeAuth,
  type CompiledAgent,
  type InitialState,
  type NewPaperAnswers,
  type NewPaperResult,
  type RenderJob,
  type Settings, type ToolKey, type SetupState,
  type TroubleKind,
  type ZoteroTrouble,
} from '@shared/types'
import { AcpSession, lookAtAcp } from './acp'
import { modeInForce, modelInForce } from '@shared/modes'
import type { ActiveAgent, ChatSession, ChatSetup, Found } from './assistant'
import { bundledClaudePath } from './bundledClaude'
import { ClaudeSession, type Sdk } from './claude'
import { CODEX_MISSING, CodexSession, lookAtCodex } from './codex'
import { resolveEnv } from './env'
import { lookAtOllama } from './ollama'
import { buildMenu } from './menu'
import * as github from './github'
import * as newPaper from './newPaper'
import { execTool } from './proc'
import { prepareTex } from './tex'
import { applyToolAliases } from './toolAliases'
import { resolveToolchain } from './toolchain'
import { PaperSession, runStep } from './paper'
import { resolveCommand } from './peer'
import { KeyStore } from './secrets'
import { DEFAULT_AGENT, lastChatFor, SettingsStore, withLastChat } from './settings'
import { ParallelChats, type DraftContext } from './parallelChats'
import { AgentRuns } from './agentRuns'
import { Turns } from './turns'

export { bundledClaudePath } from './bundledClaude'

// A separate user-data folder, for tests and for trying things without touching real settings.
if (process.env.SCRIPTORIUM_USER_DATA) app.setPath('userData', process.env.SCRIPTORIUM_USER_DATA)

// Where the papers' render shadows are kept. It must have no folder whose name starts with a dot.
const cacheRoot = process.env.SCRIPTORIUM_CACHE || (process.platform === 'win32'
  ? path.join(process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Scriptorium') : app.getPath('userData'), 'Cache')
  : path.join(os.homedir(), 'Library', 'Caches', 'Scriptorium'))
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
let keys: KeyStore
let baseEnv: NodeJS.ProcessEnv
let runtime: ReturnType<typeof resolveToolchain>
let ready: Promise<void>
let unpacking: Promise<void> | undefined
let progress: number | null = null
let texError: string | null = null
const retryFolders = new Map<number, { folder: string; version: string }>()
const syncRetries = new Map<number, AbortController>()
function setupState(): SetupState {
  return { rows: runtime.rows, progress: runtime.preparation ? progress : null, error: runtime.preparation ? texError : null }
}
function broadcastSetup() {
  for (const win of BrowserWindow.getAllWindows()) send(win.webContents, 'setup:state', setupState())
}
const versions = new Map<string, Promise<string | undefined>>()
function readBundledVersions(tools: ReturnType<typeof resolveToolchain>) {
  for (const row of tools.rows) {
    if (row.source !== 'bundled' || row.version) continue
    const backend = row.key === 'backendOverride'
    if (!backend && row.key !== 'lfsPath') continue
    const args = backend
      ? ['-I', '-B', '-c', 'from importlib.metadata import version; print(version("scriptorium"))']
      : ['version']
    if (!versions.has(row.path)) versions.set(row.path, new Promise(resolve => {
      execTool(row.path, args, { env: tools.env, encoding: 'utf8', timeout: 5000 }, (err, out) => {
        resolve(err ? undefined : backend ? out.trim() : /^git-lfs\/([^ ]+)/.exec(out)?.[1])
      })
    }))
    void versions.get(row.path)!.then(version => {
      row.version = version
      if (tools === runtime) broadcastSetup()
    })
  }
}
function selectedTools(selection: Settings) {
  const tools = resolveToolchain(selection, baseEnv, {
    resources: app.isPackaged ? process.resourcesPath : undefined, vendor: path.join(__dirname, '../../vendor'),
    home: os.homedir(), platform: process.platform, arch: process.arch,
  })
  if (tools.rows.some(row => row.override && row.key !== 'backendOverride')) {
    tools.env = applyToolAliases(tools.rows, tools.env, app.getPath('userData'))
  }
  return tools
}
function refreshTools(tools = selectedTools(settings.get())) {
  runtime = tools
  readBundledVersions(runtime)
  if (runtime.preparation && !unpacking) {
    progress = 0
    texError = null
    unpacking = prepareTex(runtime.preparation, percent => {
      if (progress === percent) return
      progress = percent
      broadcastSetup()
    }).then(() => { progress = null }, e => { texError = String(e.message || e); progress = null }).finally(broadcastSetup)
  }
  broadcastSetup()
}
async function waitForTex() {
  await unpacking
  if (texError) throw new Error(texError)
}
async function toolsNow() { await ready; return runtime }
const sessions = new Map<number, PaperSession>()
/** Each window's chat with its assistant, once it has one. */
const chats = new Map<number, ChatSession>()
const startingChats = new Map<number, Promise<ChatSession | null>>()
/** Calls of an assistant's `app` tools that the window has not answered yet. */
const toolCalls = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
let toolCallSeq = 0
/** A stand-in for the SDK's `query`, for tests: the path of a module that exports one. */
const fakeClaude = process.env.SCRIPTORIUM_FAKE_CLAUDE
/** Keep the API key in memory only, never on disk: for tests, and for trying a key without saving it. */
const keysInMemory = !!fakeClaude || process.env.SCRIPTORIUM_KEYS === 'memory'
/** The other assistants' programs. A test names stand-ins, or names nothing that exists so that no real sign-in is touched. */
const codexCommand = process.env.SCRIPTORIUM_CODEX || 'codex'
const acpCommand = process.env.SCRIPTORIUM_ACP || 'agy acp'
const acpModelsCommand = process.env.SCRIPTORIUM_ACP ? process.env.SCRIPTORIUM_ACP_MODELS : 'agy models'
const ollamaUrl = (process.env.SCRIPTORIUM_OLLAMA || 'http://127.0.0.1:11434').replace(/\/$/, '')
/** How wide a figure's picture is made for the editor, in pixels (it is shown at half that, for sharp screens). */
const THUMB_WIDTH = 1200
/** Each window's `scriptorium new` under way, to stop it by. */
const creations = new Map<number, newPaper.Creation>()
const initialPaper = new Map<number, string | null>()
const dirty = new Map<number, number>()
const closing = new Set<number>()
/** Each window's latest `paper:open`: a paper whose opening another one overtook in the window is closed again. */
const opening = new Map<number, number>()
let openSeq = 0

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

/** Bring a window to the front. A quiet run's (a test's) is only shown, and the keyboard stays where it was. */
function bringForward(win: BrowserWindow): void {
  if (quiet) return win.showInactive()
  if (win.isMinimized()) win.restore()
  win.focus()
}

/** The window that has the paper in `folder` open, if one has. */
function windowWithPaper(folder: string): BrowserWindow | undefined {
  let repo: string
  try {
    repo = realpathSync(folder) // as the backend names the paper
  } catch {
    return undefined
  }
  return BrowserWindow.getAllWindows().find((win) => sessions.get(win.webContents.id)?.repo === repo)
}

/** A window for a paper: the one that has it open already, brought to the front, else a new one. A paper
 * open in two windows would have two sessions rendering in one shadow. */
function windowFor(paper: string | null): void {
  const open = paper ? windowWithPaper(paper) : undefined
  if (open) bringForward(open)
  else createWindow(paper)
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
  const png = path.join(__dirname, '../../resources/icon.png')
  const ico = path.join(__dirname, '../../resources/icon.ico')
  const win = new BrowserWindow({
    width: 1600,
    height: 980,
    minWidth: 880,
    minHeight: 560,
    show: false,
    title: 'Scriptorium',
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 13 } } as const
      : { icon: process.platform === 'win32' && existsSync(ico) ? ico : png }),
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
    if (closing.has(id)) return
    if (creations.has(id)) {
      const choice = dialog.showMessageBoxSync(win, {
        type: 'warning',
        message: 'A paper is being made in this window.',
        detail: 'Closing the window stops making it where it is. What has been written so far stays in its folder.',
        buttons: ['Cancel', 'Stop and Close'],
        defaultId: 0,
        cancelId: 0,
      })
      if (choice !== 1) return event.preventDefault()
      // it is stopped once the window has closed: the unsaved files below may still keep it open
    }
    if (!(dirty.get(id) ?? 0)) return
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
    closeDrafts(id)
    reviews.clear(id)
    endChat(id)
    syncRetries.get(id)?.abort()
    retryFolders.delete(id)
    creations.get(id)?.stop()
    sessions.get(id)?.dispose()
    sessions.delete(id)
    agentCache.delete(id)
    opening.delete(id)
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

// ---------------------------------------------------------------------------
// The assistant
// ---------------------------------------------------------------------------

/** What the window calls each assistant, and the program that does its work. */
const ASSISTANTS: Record<AssistantId, { name: string; engine: string }> = {
  claude: { name: 'Claude', engine: 'Claude Code' },
  chatgpt: { name: 'ChatGPT', engine: 'Codex' },
  gemini: { name: 'Gemini', engine: 'Antigravity' },
  local: { name: process.platform === 'darwin' ? 'On this Mac' : process.platform === 'win32' ? 'On this PC' : 'On this computer', engine: 'Ollama' },
}

/** What has been learned about each assistant on this computer, by looking at it or by starting it. */
const found: Record<AssistantId, Found> = { claude: {}, chatgpt: {}, gemini: {}, local: {} }
const looking = new Map<AssistantId, Promise<void>>()

let sdk: Promise<Sdk> | undefined

/** The Claude Agent SDK, loaded when the first chat starts (it is an ES module, and a large one). */
function loadSdk(): Promise<Sdk> {
  sdk ??= (async () => {
    const real = await import('@anthropic-ai/claude-agent-sdk')
    if (!fakeClaude) return real
    const fake = (await import(pathToFileURL(fakeClaude).href)) as Partial<Sdk>
    return { ...real, ...fake } as Sdk
  })()
  return sdk
}

/** Whether the author's own Claude Code settings already load the scriptorium plugin. */
function pluginEnabled(): boolean {
  try {
    const user = JSON.parse(readFileSync(path.join(os.homedir(), '.claude', 'settings.json'), 'utf8')) as {
      enabledPlugins?: Record<string, unknown>
    }
    return Object.entries(user.enabledPlugins ?? {}).some(([name, on]) => /^scriptorium@/.test(name) && on !== false)
  } catch {
    return false
  }
}

function endChat(id: number): void {
  restoredPaper.delete(id)
  startingChats.delete(id)
  chats.get(id)?.close()
  chats.delete(id)
}

/** The checkpoints taken around each of the assistant's turns. */
const turns = new Turns()
const reviews = new AgentRuns()
const parallel = new Map<number, ParallelChats>()
const archives = new Map<number, ChatArchive>()
const saveFailures = new Set<number>()
const paperChoices = new Map<number, PaperChoice>()
const restoredPaper = new Map<number, ChatState>()

/** Defaults are global, but a saved conversation belongs to its own provider and agent. */
function preferences(win: number): Settings {
  const s = settings.get()
  const active = paperChoices.get(win)
  if (!active) return s
  const { provider, agent, model, effort, mode } = active
  return { ...s, assistant: provider, agent, choices: { ...s.choices, [provider]: { model, effort, mode } } }
}

function selectPaperChat(win: number, s: Settings): void {
  const choice = s.choices[s.assistant]
  paperChoices.set(win, { provider: s.assistant, agent: s.agent || DEFAULT_AGENT, model: choice.model,
    effort: choice.effort, mode: choice.mode ?? null })
}
const applyingDraft = new Set<number>()
const preparingTurn = new Set<number>()

function closeDrafts(id: number): void {
  const current = parallel.get(id)
  parallel.delete(id)
  archives.delete(id)
  saveFailures.delete(id)
  paperChoices.delete(id)
  void current?.clear().catch((error) => console.warn('Could not release a chat draft', error))
}

/** Changing Claude credentials invalidates the processes using them. Keep the
 * saved session IDs so a follow-up can resume after signing back in. */
function disconnectClaude(): void {
  for (const [id, choice] of paperChoices) {
    parallel.get(id)?.disconnectClaude()
    if (choice.provider !== 'claude') continue
    const saved = archives.get(id)?.workspace
    endChat(id)
    if (saved?.paper.provider === 'claude' && saved.paper.agent === choice.agent && saved.chat.sessionId &&
        saved.chat.items.some((i) => i.kind === 'user')) restoredPaper.set(id, saved.chat)
  }
}

/** Ask the window something for one of an assistant's `app` tools, and wait (not for ever) for its answer. */
function callWindow(contents: WebContents, name: AppToolName, args: Record<string, unknown>): Promise<unknown> {
  return new Promise((resolve, reject) => {
    if (contents.isDestroyed()) return reject(new Error('The window is closed.'))
    const id = String(++toolCallSeq)
    const timer = setTimeout(() => {
      toolCalls.delete(id)
      reject(new Error('The window did not answer.'))
    }, 15_000)
    toolCalls.set(id, {
      resolve: (value) => (clearTimeout(timer), resolve(value)),
      reject: (error) => (clearTimeout(timer), reject(error)),
    })
    contents.send('chat:tool', id, name, args)
  })
}

/** How Claude signs in: as chosen, or (not chosen yet) with a saved key if there is one, otherwise Claude Code's own sign-in. */
function claudeAuth(): ClaudeAuth {
  return settings.get().claudeAuth ?? (keys.status().present ? 'key' : 'plan')
}

const agentCache = new Map<number, AgentList>()

function activeAgentKey(contents: WebContents): string {
  return preferences(contents.id).agent || DEFAULT_AGENT
}

function activeAgentAccess(contents: WebContents): AgentAccess {
  const key = activeAgentKey(contents)
  const row = agentCache.get(contents.id)?.agents.find((a) => a.key === key)
  return row?.access ?? 'edit'
}

async function refreshAgents(contents: WebContents): Promise<AgentList | null> {
  const paper = sessions.get(contents.id)
  if (!paper) return null
  try {
    const list = await paper.backend.call<AgentList>('agent.list')
    agentCache.set(contents.id, list)
    pushStatus()
    return list
  } catch {
    return null
  }
}

function chatStatus(contents: WebContents): ChatStatus {
  const s = preferences(contents.id)
  const repo = sessions.get(contents.id)?.repo
  const agent = activeAgentKey(contents)
  return {
    current: s.assistant,
    agent,
    agentAccess: activeAgentAccess(contents),
    claudeAuth: claudeAuth(),
    key: keys.status(),
    assistants: ASSISTANT_IDS.map((id) => ({
      id,
      ...ASSISTANTS[id],
      state: found[id].state ?? 'unknown',
      account: found[id].account ?? null,
      help: found[id].help ?? null,
      models: found[id].models ?? [],
      model: s.choices[id].model,
      effort: s.choices[id].effort,
      mode: s.choices[id].mode ?? null,
      last: lastChatFor(s, repo, id, agent),
    })),
  }
}

/** How much an assistant does unasked, as things stand now: the author's choice, or that assistant's usual,
 * and never a mode the model in use cannot do. */
function modeNow(win: number, id: AssistantId): ChatMode {
  const choice = preferences(win).choices[id]
  return modeInForce(id, choice.mode, modelInForce(found[id].models ?? [], choice.model))
}

/** Tell every window where the assistants stand now. */
function pushStatus(): void {
  for (const win of BrowserWindow.getAllWindows()) send(win.webContents, 'chat:status', chatStatus(win.webContents))
}

function learn(id: AssistantId, news: Found): void {
  found[id] = { ...found[id], ...news }
  pushStatus()
}

/** Look at an assistant without starting a chat: is its program here, who is signed in, which models are there. */
function look(id: AssistantId, cwd: string): Promise<void> {
  const under = looking.get(id)
  if (under) return under
  const job = (async (): Promise<void> => {
    const e = (await toolsNow()).env
    if (id === 'chatgpt') learn(id, await lookAtCodex(codexCommand, e, cwd))
    else if (id === 'gemini') learn(id, await lookAtAcp(acpCommand, e, cwd, acpModelsCommand))
    else if (id === 'local') {
      const local = await lookAtOllama(ollamaUrl)
      // the models are Ollama's; the hands that edit with them are Codex's
      learn(id, local.state === 'ready' && !resolveCommand(codexCommand, e) ? { ...local, state: 'missing', help: `Local models are run through Codex. ${CODEX_MISSING}` } : local)
    }
    // Claude says who is signed in only once its process is started: see chat:start
  })()
    .catch(() => {})
    .finally(() => looking.delete(id))
  looking.set(id, job)
  return job
}

/** A picker change can arrive while the agent is still compiling. Wait for that
 * exact session and ignore it if the user has since switched chats. */
async function chatBeingConfigured(win: number): Promise<ChatSession | undefined> {
  const chat = await (startingChats.get(win) ?? chats.get(win))
  return chat && chats.get(win) === chat ? chat : undefined
}

/** The window's chat, started if there is none: with the assistant, model and effort chosen, in the paper's folder. */
async function chatFor(contents: WebContents, resume?: string): Promise<ChatSession | null> {
  const id = contents.id
  const existing = chats.get(id)
  if (existing && existing.phase !== 'off') return existing
  // Prewarming and the first send can overlap while the writing agent compiles.
  // They must share one session so Stop and approvals reach the active process.
  const pending = startingChats.get(id)
  if (pending) return pending
  const previous = resume ? undefined : restoredPaper.get(id)
  const start: Promise<ChatSession | null> = createChat(contents, activeAgentKey(contents), resume ?? previous?.sessionId ?? undefined, undefined, undefined, previous).then((chat) => {
    if (startingChats.get(id) !== start) return null // superseded before any process started
    chats.set(id, chat)
    restoredPaper.delete(id)
    chat.start()
    return chat
  })
  startingChats.set(id, start)
  try {
    return await start
  } finally {
    if (startingChats.get(id) === start) startingChats.delete(id)
  }
}

/** Reviews get separate processes, can only read, and never replace the resumable editing session. */
async function createChat(contents: WebContents, agentKey: string, resume?: string, review?: ChatSetup['emit'], draft?: DraftContext, previous?: ChatState): Promise<ChatSession> {
  const paper = sessionOf(contents)
  const s = preferences(contents.id)
  const id = draft?.config.provider ?? s.assistant
  let activeAgent: ActiveAgent = { key: DEFAULT_AGENT, name: 'General Assistant', access: 'edit', instructions: '' }
  try {
    const compiled = await paper.backend.call<CompiledAgent>('agent.compile', { key: agentKey, compact: id === 'local' })
    activeAgent = { key: compiled.key, name: compiled.name, access: compiled.access, qmdCodeOnly: compiled.qmd_code_only, instructions: compiled.instructions }
  } catch (e) {
    if (review || agentKey !== DEFAULT_AGENT) throw e
  }
  if (review) {
    activeAgent.access = 'read-only'
    activeAgent.instructions += '\nThis is an independent read-only review. Return findings and suggested wording here. Do not change files or ask for approval.'
  }
  if (draft) {
    activeAgent.instructions += '\nYou are working in a private copy of the saved paper sources. Only work inside this directory. The author reviews and applies file changes separately. There is no live editor, git history, or review ledger here.'
  }
  const setup: ChatSetup = {
    cwd: draft?.cwd ?? paper.repo,
    env: (await toolsNow()).env,
    model: draft ? draft.config.model : s.choices[id].model,
    effort: draft ? draft.config.effort : s.choices[id].effort,
    mode: () => draft ? modeInForce(id, draft.config.mode, modelInForce(found[id].models ?? [], draft.config.model)) : modeNow(contents.id, id),
    agent: activeAgent,
    resume: draft?.previous?.sessionId ?? resume,
    history: recentConversation(draft?.previous ?? previous),
    emit: draft?.emit ?? review ?? ((event) => {
      send(contents, 'chat:event', event)
      // the turn is over, however it ended (answered, stopped, failed, the program gone): record the paper again
      if (event.type === 'result' || (event.type === 'phase' && event.phase === 'off')) {
        void turns.end(contents.id, paper.backend, (done) => send(contents, 'chat:event', done))
      }
    }),
    callWindow: (name, args) => review || draft
      ? Promise.reject(new Error('This session cannot control the editor.'))
      : callWindow(contents, name, args),
    onSession: (sessionId) => {
      if (review || draft) return
      settings.update(withLastChat(settings.get(), paper.repo, id, agentKey, { sessionId, at: new Date().toISOString() }))
      pushStatus()
    },
    onFound: (news) => { if (!review && !draft) learn(id, news) },
  }
  let chat: ChatSession
  if (id === 'claude') {
    const apiKey = claudeAuth() === 'key' ? keys.read() : null
    if (claudeAuth() === 'key' && !apiKey) throw new Error('Add your Anthropic API key in Settings first.')
    chat = new ClaudeSession({
      ...setup,
      review: !!review,
      privateDraft: !!draft,
      sdk: await loadSdk(),
      apiKey,
      executable: app.isPackaged ? bundledClaudePath(process.resourcesPath) : undefined,
      plugin: !pluginEnabled() && paper.info.plugin_dir ? paper.info.plugin_dir : undefined,
    })
  } else if (id === 'chatgpt') chat = new CodexSession({ ...setup, command: codexCommand })
  else if (id === 'local') {
    // a local chat needs a model named: the one chosen, or the first Ollama has
    if (!found.local.models) await look('local', paper.repo)
    const model = setup.model ?? found.local.models?.[0]?.value ?? null
    if (!model) throw new Error(found.local.help ?? 'There is no local model to talk to.')
    chat = new CodexSession({ ...setup, model, effort: null, command: codexCommand, provider: 'ollama' })
  } else chat = new AcpSession({ ...setup, command: acpCommand, engine: ASSISTANTS.gemini.engine })
  return chat
}

async function openPaper(contents: WebContents, folder: string): Promise<PaperSession> {
  const token = ++openSeq
  opening.set(contents.id, token)
  closeDrafts(contents.id)
  reviews.clear(contents.id)
  endChat(contents.id) // a chat is about one paper
  sessions.get(contents.id)?.dispose()
  sessions.delete(contents.id)
  agentCache.delete(contents.id)
  const tools = await toolsNow()
  const session = await PaperSession.open(folder, tools.argv, tools.env, shadowFor, {
    info: (info) => send(contents, 'paper:info', info),
    dataFiles: (repo, paths) => send(contents, 'paper:data-files', repo, paths),
    changes: (changes) => send(contents, 'fs:changed', changes),
    renderState: (state) => send(contents, 'render:state', state),
    renderLog: (key, text, fresh) => send(contents, 'render:log', key, text, fresh),
    taskLog: (text, fresh) => send(contents, 'task:log', text, fresh),
    backendLog: (text) => send(contents, 'backend:log', text),
    progress: message => send(contents, 'backend:progress', message),
    backend: (status) => send(contents, 'backend:status', status),
  }, tools.quarto, tools.preparation ? waitForTex : undefined)
  if (contents.isDestroyed()) {
    session.dispose()
    throw new Error('The window was closed.')
  }
  // another paper was asked for in this window while this one was opening: that one is the window's
  if (opening.get(contents.id) !== token) {
    session.dispose()
    throw new Error('Another paper was opened in this window.')
  }
  // a paper is open in one window at a time: two would render in one shadow
  const other = BrowserWindow.getAllWindows().find((win) => win.webContents.id !== contents.id && sessions.get(win.webContents.id)?.repo === session.repo)
  if (other) {
    session.dispose()
    bringForward(other)
    throw new Error(`${session.info.name} is open in another window.`)
  }
  sessions.set(contents.id, session)
  void refreshAgents(contents)
  settings.addRecent(session.repo)
  const win = BrowserWindow.fromWebContents(contents)
  win?.setTitle(session.info.name)
  if (process.platform === 'darwin') win?.setRepresentedFilename(session.repo)
  return session
}

const KINDS: readonly string[] = ['sign-in', 'offline', 'gone'] satisfies TroubleKind[]
const ZOTERO_KINDS: readonly string[] = ['closed', 'off', 'old', 'error'] satisfies ZoteroTrouble[]

/** A call's outcome as a value, so the window learns what kind of trouble it was (an error crossing to it keeps only its text). */
async function answer<T>(call: Promise<T>): Promise<BackendAnswer<T>> {
  try {
    return { ok: true, result: await call }
  } catch (e) {
    const data = e instanceof RpcFailure && typeof e.data === 'string' ? e.data : null
    const kind = data && KINDS.includes(data) ? (data as TroubleKind) : null
    const zotero = data && ZOTERO_KINDS.includes(data) ? (data as ZoteroTrouble) : null
    const code = e instanceof RpcFailure ? e.code : null
    return { ok: false, message: e instanceof Error ? e.message : String(e), kind, code, zotero, data }
  }
}

function registerIpc(): void {
  ipcMain.handle('app:initial', (event): InitialState => ({
    appVersion: app.getVersion(),
    platform: process.platform,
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
    const win = event.sender.id
    let workspace: ChatWorkspace | null = null
    let chatProblem: string | null = null
    selectPaperChat(win, settings.get())
    try {
      const archive = new ChatArchive(app.getPath('userData'), session.repo)
      workspace = archive.load()
      archives.set(win, archive)
      parallel.set(win, new ParallelChats(archive))
      if (workspace) {
        paperChoices.set(win, { ...workspace.paper })
        if (workspace.chat.items.some((i) => i.kind === 'user')) restoredPaper.set(win, workspace.chat)
      }
    } catch (error) {
      chatProblem = 'Could not restore chats. Saved files are untouched. ' + String(error)
    }
    return { info: session.info, backend: session.backend.status, renders: session.renderStates(),
      workspace, chatProblem, assist: chatStatus(event.sender) }
  })
  ipcMain.on('chat:save-workspace', ({ sender }, data: ChatWorkspace) => {
    const archive = archives.get(sender.id)
    const choice = paperChoices.get(sender.id)
    if (!archive || !choice || data.repo !== archive.repo || data.paper.provider !== choice.provider || data.paper.agent !== choice.agent) return
    try {
      archive.save(data)
      if (saveFailures.delete(sender.id)) send(sender, 'chat:save-error', archive.repo, null)
    } catch (error) {
      saveFailures.add(sender.id)
      send(sender, 'chat:save-error', archive.repo, 'Could not save chats. ' + String(error))
    }
  })
  ipcMain.handle('review:pick-files', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const options = {
      title: 'Import Review',
      message: 'Choose an annotated PDF, or the Word files returned by a coauthor',
      properties: ['openFile' as const, 'multiSelections' as const],
      filters: [{ name: 'Annotated PDF or Word', extensions: ['pdf', 'docx'] }],
    }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    return result.canceled ? null : result.filePaths
  })
  ipcMain.handle('fs:read', (event, rel: string) => sessionOf(event.sender).read(rel))
  ipcMain.handle('fs:write', (event, rel: string, text: string) => sessionOf(event.sender).write(rel, text))
  ipcMain.handle('fs:image', (event, rel: string) => sessionOf(event.sender).image(rel))
  // the picture a figure line places, small enough to sit under the line: a journal-size PNG is thousands of pixels wide
  ipcMain.handle('fs:figure', async (event, written: string, file: string): Promise<{ path: string; url: string } | null> => {
    const found = await sessionOf(event.sender).figureFile(String(written), String(file))
    if (!found) return null
    if (found.type === 'image/png' || found.type === 'image/jpeg') {
      const picture = nativeImage.createFromPath(found.full)
      if (!picture.isEmpty()) {
        const small = picture.getSize().width > THUMB_WIDTH ? picture.resize({ width: THUMB_WIDTH, quality: 'good' }) : picture
        return { path: found.path, url: small.toDataURL() }
      }
    }
    return { path: found.path, url: await sessionOf(event.sender).image(found.path) }
  })
  ipcMain.handle('paper:refresh', async (event) => {
    const session = sessionOf(event.sender)
    await session.refreshInfo(true)
    return session.info
  })
  // in a window opened not to disturb (a test's), the system's clipboard is the person's own: it is left alone
  ipcMain.handle('clipboard:write', (_event, text: string) => {
    if (quiet) (globalThis as { scriptoriumCopied?: string }).scriptoriumCopied = String(text)
    else clipboard.writeText(String(text))
  })
  // a new paper: the backend is asked as a command each time, since no paper (and so no `serve`) is open for it
  ipcMain.handle('setup:get', async () => { await ready; return setupState() })
  ipcMain.handle('setup:retry', () => {
    if (texError) { unpacking = undefined; refreshTools() }
  })
  ipcMain.handle('setup:choose', async (event, key: ToolKey, reset: boolean) => {
    await ready
    const row = runtime.rows.find(r => r.key === key)
    if (!row) throw new Error('Unknown tool.')
    let file = ''
    if (!reset) {
      const win = BrowserWindow.fromWebContents(event.sender)
      if (!win) return false
      const pick = await dialog.showOpenDialog(win, {
        title: key === 'texBin' ? 'Choose the folder containing lualatex' : 'Choose ' + row.label,
        properties: [key === 'texBin' ? 'openDirectory' : 'openFile', 'showHiddenFiles'],
      })
      if (pick.canceled) return false
      file = pick.filePaths[0]
      if (key === 'backendOverride') file = '"' + file + '"'
    }
    const tools = selectedTools({ ...settings.get(), [key]: file })
    settings.update({ [key]: file })
    refreshTools(tools)
    return true
  })
  ipcMain.handle('new:retry', async event => {
    const id = event.sender.id
    const retry = retryFolders.get(id)
    if (!retry || syncRetries.has(id)) throw new Error('No environment to retry.')
    const controller = new AbortController()
    syncRetries.set(id, controller)
    try {
      const python = retry.version === '3.13' && runtime.env.SCRIPTORIUM_BUNDLED_PYTHON
      const args = python ? ['--python', python] : []
      const env = python ? { ...runtime.env, UV_PYTHON: python, UV_PYTHON_DOWNLOADS: 'never' } : runtime.env
      const code = await runStep([runtime.uv || 'uv', 'sync', ...args], retry.folder, env, text => send(event.sender, 'new:log', text), controller.signal)
      if (code === 0) retryFolders.delete(id)
      return code === 0
    } finally {
      syncRetries.delete(id)
    }
  })
  ipcMain.handle('new:offer', async (_event, defaultParent?: string) => {
    // beside the paper worked on last, else in Documents
    const last = settings.get().recent.find((p) => existsSync(path.dirname(p)))
    const parent = defaultParent && isFolder(defaultParent) ? defaultParent : last ? path.dirname(last) : path.join(os.homedir(), 'Documents')
    const tools = await toolsNow()
    return newPaper.offer(tools.argv, tools.env, parent)
  })
  ipcMain.handle('new:tree', async (_event, answers: NewPaperAnswers) => {
    const tools = await toolsNow()
    return newPaper.tree(tools.argv, tools.env, answers)
  })
  ipcMain.handle('new:check', (_event, parent: string, name: string, inPlace?: boolean) => newPaper.folderProblem(String(parent), String(name), Boolean(inPlace)))
  ipcMain.handle('new:pick-parent', async (event, from: string, inPlace?: boolean) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const options = {
      title: 'Where to Put the Paper',
      message: inPlace ? 'Choose an empty folder for the paper’s files' : 'Choose the folder to make the paper’s folder in',
      defaultPath: isFolder(from) ? from : undefined,
      properties: ['openDirectory' as const, 'createDirectory' as const],
    }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    return result.canceled ? null : result.filePaths[0]
  })
  ipcMain.handle('new:create', async (event, answers: NewPaperAnswers): Promise<NewPaperResult> => {
    const id = event.sender.id
    const tools = await toolsNow()
    if (creations.has(id)) throw new Error('A paper is already being made in this window.')
    const creation = newPaper.create(tools.argv, tools.env, answers, (text) => send(event.sender, 'new:log', text))
    creations.set(id, creation)
    try {
      const result = await creation.done
      retryFolders.delete(id)
      if (result.problems?.some(p => p.step === 'uv-sync')) retryFolders.set(id, { folder: result.path, version: answers.python_version.trim() })
      return result
    } finally {
      creations.delete(id)
    }
  })
  ipcMain.handle('new:stop', (event) => creations.get(event.sender.id)?.stop())
  // a submission bundle: where to write it, what its manifest says, and showing it in Finder
  ipcMain.handle('export:pick-folder', async (event, from: string) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const options = {
      title: 'Where to Write the Submission',
      message: 'Choose a folder outside the paper’s own to write the submission in',
      defaultPath: isFolder(from) ? from : isFolder(path.dirname(from)) ? path.dirname(from) : undefined,
      properties: ['openDirectory' as const, 'createDirectory' as const],
    }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    return result.canceled ? null : result.filePaths[0]
  })
  // a journal to add: its definition file, or the folder of a Quarto format
  ipcMain.handle('journal:pick', async (event, kind: 'file' | 'folder') => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const options =
      kind === 'file'
        ? { title: 'Import Journal Formats', message: 'Choose one or more journal definitions (.toml)', properties: ['openFile' as const, 'multiSelections' as const], filters: [{ name: 'Journal definition', extensions: ['toml'] }] }
        : { title: 'Quarto Journal Format', message: 'Choose the folder that holds the Quarto format extension', properties: ['openDirectory' as const] }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    return result.canceled ? [] : result.filePaths
  })
  ipcMain.handle('export:manifest', (_event, folder: string) => readFileSync(path.join(String(folder), 'MANIFEST.txt'), 'utf8'))
  ipcMain.handle('shell:show', (_event, file: string) => {
    // a test's window does not bring Finder to the front over whoever is at the computer
    if (quiet) (globalThis as { scriptoriumShown?: string }).scriptoriumShown = String(file)
    else shell.showItemInFolder(String(file))
  })
  ipcMain.handle('env:fix', (event, shown: string) => sessionOf(event.sender).runFix(String(shown)))
  ipcMain.handle('env:pick', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const options = {
      title: 'Python Interpreter',
      message: process.platform === 'win32'
        ? 'Choose a Python interpreter: python.exe inside an environment’s Scripts folder'
        : 'Choose a Python interpreter: the python or python3 inside an environment’s bin folder',
      ...(process.platform === 'win32' ? { filters: [{ name: 'Python executable', extensions: ['exe'] }] } : {}),
      defaultPath: sessions.get(event.sender.id)?.repo,
      // an environment's folder often starts with a dot (.venv), and its python is a link
      properties: ['openFile' as const, 'showHiddenFiles' as const, 'noResolveAliases' as const, 'treatPackageAsDirectory' as const],
    }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    return result.canceled ? null : result.filePaths[0]
  })
  ipcMain.handle('render:request', (event, job: RenderJob) => sessionOf(event.sender).render(job))
  ipcMain.handle('render:log', (event, key: string) => sessionOf(event.sender).renderLog(key))
  // Only the command crosses IPC. The selection stays in the originating editor.
  ipcMain.handle('editor:comment-menu', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || win.webContents !== event.sender) return false
    return new Promise<boolean>((resolve) => {
      const menu = Menu.buildFromTemplate([
        { label: 'Add Comment', click: () => resolve(true) },
        { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' },
        { type: 'separator' },
        { role: 'selectAll' },
      ])
      menu.popup({ window: win, callback: () => setImmediate(() => resolve(false)) })
    })
  })
  ipcMain.handle('backend:call', (event, method: string, params: Record<string, unknown>) =>
    sessionOf(event.sender).call(method, params),
  )
  ipcMain.handle('backend:try', (event, method: string, params: Record<string, unknown>) =>
    answer(sessionOf(event.sender).call(method, params)),
  )
  ipcMain.handle('reply:view', (event, round: string) => answer(sessionOf(event.sender).replyView(round)))
  ipcMain.handle('reply:diff', (event, round: string, rebuild: boolean) =>
    answer(sessionOf(event.sender).replyDiff(round, !!rebuild)),
  )
  ipcMain.handle('versions:diff', (event, rev: string, rebuild: boolean) => answer(sessionOf(event.sender).versionDiff(String(rev), !!rebuild)))
  // GitHub, with or without a paper: who is signed in, signing in, the repositories, copying one
  ipcMain.handle('github:account', async () => {
    const tools = await toolsNow()
    return github.account(tools.argv, tools.env)
  })
  ipcMain.handle('github:login', async (event) => {
    const tools = await toolsNow()
    return github.login(tools.argv, tools.env, code => send(event.sender, 'github:code', code)).done
  })
  ipcMain.handle('github:logout', async () => {
    const tools = await toolsNow()
    return github.logout(tools.argv, tools.env)
  })
  ipcMain.handle('github:cancel-login', () => github.cancelLogin())
  ipcMain.handle('github:repos', async () => {
    const tools = await toolsNow()
    return github.repos(tools.argv, tools.env)
  })
  ipcMain.handle('github:clone', async (event, slug: string, parent: string) => {
    const tools = await toolsNow()
    return github.clone(tools.argv, tools.env, String(slug), String(parent), line => send(event.sender, 'github:clone-log', line))
  })
  ipcMain.handle('github:pick-parent', async (event, from: string) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const options = {
      title: 'Where to Put the Paper',
      message: 'Choose the folder to copy the paper into',
      defaultPath: isFolder(from) ? from : undefined,
      properties: ['openDirectory' as const, 'createDirectory' as const],
    }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    return result.canceled ? null : result.filePaths[0]
  })
  ipcMain.handle('shell:external', async (_event, url: string): Promise<boolean> => {
    if (!github.isGitHubUrl(url)) return false
    // a test's window opens no browser over whoever is at the computer
    if (quiet) (globalThis as { scriptoriumExternal?: string }).scriptoriumExternal = url
    else await shell.openExternal(url)
    return true
  })
  ipcMain.handle('shell:open', async (_event, file: string) => {
    // a test's window opens nothing over whoever is at the computer
    if (quiet) (globalThis as { scriptoriumOpened?: string }).scriptoriumOpened = String(file)
    else await shell.openPath(String(file))
  })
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
  ipcMain.handle('draft:send', ({ sender }, config: DraftChatConfig, text: string) => {
    const paper = sessionOf(sender)
    if (!ASSISTANT_IDS.includes(config.provider)) throw new Error('Unknown assistant.')
    const board = parallel.get(sender.id)
    if (!board) throw new Error('Chat storage is unavailable. Reopen the paper to try again.')
    return board.send(paper.info, config, text,
      (draft) => createChat(sender, config.agent, undefined, undefined, draft),
      (event) => send(sender, 'draft:event', config.id, event))
  })
  ipcMain.handle('draft:stop', ({ sender }, id: string) => parallel.get(sender.id)?.stop(id))
  ipcMain.on('draft:answer', ({ sender }, id: string, askId: string, answer: ChatAnswer) =>
    parallel.get(sender.id)?.answer(id, askId, answer))
  ipcMain.handle('draft:changes', ({ sender }, id: string) => parallel.get(sender.id)?.changes(id) ?? [])
  ipcMain.handle('draft:close', ({ sender }, id: string) => parallel.get(sender.id)?.close(id))
  ipcMain.handle('draft:apply', async ({ sender }, id: string, change: DraftFile) => {
    const win = sender.id
    const board = parallel.get(win)
    const paper = sessionOf(sender)
    if (!board) throw new Error('The draft is closed.')
    const check = () => {
      if (board !== parallel.get(win) || paper !== sessions.get(win)) throw new Error('The paper changed.')
      if (dirty.get(win)) throw new Error('Save open edits before applying a draft.')
      if (preparingTurn.has(win) || chats.get(win)?.phase === 'running') throw new Error('Wait for the paper chat to finish first.')
    }
    check()
    if (applyingDraft.has(win)) throw new Error('Another change is being applied.')
    applyingDraft.add(win)
    try {
      await board.apply(id, change, async (provider, write) => {
        await turns.begin(win, paper.backend, provider, { comment: null, prompt: 'Apply draft · ' + change.path })
        try {
          check()
          write()
        } finally {
          await turns.end(win, paper.backend, (done) => send(sender, 'draft:event', id, done))
        }
      })
    } finally {
      applyingDraft.delete(win)
    }
  })
  ipcMain.handle('review:start', ({ sender }, id: string, agent: string, prompt: string, repo: string, provider: AssistantId) => {
    if (sessionOf(sender).repo !== repo || preferences(sender.id).assistant !== provider) throw new Error('The paper or assistant changed. Start the review again.')
    return reviews.start(sender.id, id, prompt,
      // Providers install the answer callback immediately after emitting an ask.
      (emit) => createChat(sender, agent, undefined, (event) => event.type === 'ask' ? queueMicrotask(() => emit(event)) : emit(event)),
      (event) => send(sender, 'review:event', id, event))
  })
  ipcMain.handle('review:stop', ({ sender }, id: string) => reviews.stop(sender.id, id))
  ipcMain.handle('chat:status', (event) => chatStatus(event.sender))
  // look at the assistants named (all of them, if none is): what is learned comes back as chat:status
  ipcMain.handle('chat:look', async (event, ids?: AssistantId[]) => {
    const cwd = sessions.get(event.sender.id)?.repo ?? os.homedir()
    await Promise.all((ids?.length ? ids : ASSISTANT_IDS).filter((id) => ASSISTANT_IDS.includes(id)).map((id) => look(id, cwd)))
  })
  ipcMain.handle('chat:choose', (event, id: AssistantId) => {
    if (!ASSISTANT_IDS.includes(id)) throw new Error('There is no such assistant.')
    const s = preferences(event.sender.id)
    if (id !== s.assistant) {
      settings.update({ assistant: id })
      selectPaperChat(event.sender.id, { ...s, assistant: id })
      endChat(event.sender.id)
      pushStatus()
    }
    return chatStatus(event.sender)
  })
  ipcMain.handle('chat:agent', async (event, key: string, applyHarness = true) => {
    const next = typeof key === 'string' && key.trim() ? key.trim() : DEFAULT_AGENT
    if (!agentCache.has(event.sender.id)) await refreshAgents(event.sender)
    const row = agentCache.get(event.sender.id)?.agents.find((a) => a.key === next)
    const preferred =
      applyHarness && row?.preferred_assistant && ASSISTANT_IDS.includes(row.preferred_assistant)
        ? row.preferred_assistant
        : null
    const s = preferences(event.sender.id)
    const nextAssistant = preferred ?? s.assistant
    const switchedAssistant = nextAssistant !== s.assistant
    if (next !== activeAgentKey(event.sender) || switchedAssistant) {
      settings.update({ agent: next, ...(switchedAssistant ? { assistant: nextAssistant } : {}) })
      selectPaperChat(event.sender.id, { ...s, agent: next, assistant: nextAssistant })
      const saved = archives.get(event.sender.id)?.workspace
      endChat(event.sender.id)
      // A role switch needs fresh permissions, but the paper conversation stays.
      // Workflow stages have their own explicit handoff. Never cross providers.
      if (applyHarness && !switchedAssistant && saved?.paper.provider === nextAssistant && saved.chat.items.some((i) => i.kind === 'user')) {
        restoredPaper.set(event.sender.id, { ...saved.chat, sessionId: null })
      }
      pushStatus()
      if (switchedAssistant) {
        const cwd = sessions.get(event.sender.id)?.repo ?? os.homedir()
        void look(nextAssistant, cwd)
      }
    }
    return chatStatus(event.sender)
  })
  ipcMain.handle('agent:list', async (event) => {
    const list = await sessionOf(event.sender).backend.call<AgentList>('agent.list')
    agentCache.set(event.sender.id, list)
    pushStatus()
    return list
  })
  ipcMain.handle('agent:compile', (event, key: string, compact = false) =>
    sessionOf(event.sender).backend.call<CompiledAgent>('agent.compile', { key, compact: !!compact }),
  )
  ipcMain.handle('agent:save', async (event, params: { key: string; scope?: string; from_key?: string; content?: string; replace?: boolean }) => {
    const res = await sessionOf(event.sender).call('agent.save', params)
    void refreshAgents(event.sender)
    return res
  })
  ipcMain.handle('agent:remove', async (event, key: string, scope = 'personal') => {
    const res = await sessionOf(event.sender).call('agent.remove', { key, scope })
    void refreshAgents(event.sender)
    return res
  })
  ipcMain.handle('agent:rule-save', async (event, params: { key: string; scope?: string; content?: string; replace?: boolean }) => {
    const res = await sessionOf(event.sender).call('agent.rule.save', params)
    void refreshAgents(event.sender)
    return res
  })
  ipcMain.handle('agent:rule-remove', async (event, key: string, scope = 'personal') => {
    const res = await sessionOf(event.sender).call('agent.rule.remove', { key, scope })
    void refreshAgents(event.sender)
    return res
  })
  ipcMain.handle('chat:set-key', (event, key: string) => {
    keys.set(String(key))
    settings.update({ claudeAuth: 'key' })
    found.claude = {}
    disconnectClaude()
    pushStatus()
    return chatStatus(event.sender)
  })
  ipcMain.handle('chat:clear-key', (event) => {
    keys.clear()
    found.claude = {}
    disconnectClaude()
    pushStatus()
    return chatStatus(event.sender)
  })
  ipcMain.handle('chat:claude-auth', (event, auth: ClaudeAuth) => {
    if (auth !== 'plan' && auth !== 'key') throw new Error('Claude signs in with a plan or with a key.')
    if (auth !== claudeAuth()) {
      settings.update({ claudeAuth: auth })
      found.claude = {}
      disconnectClaude()
      pushStatus()
    }
    return chatStatus(event.sender)
  })
  // start the assistant's process ahead of the first message: it says who is signed in and which models there are,
  // and the first answer is quicker. Nothing is sent to anyone by this.
  ipcMain.handle('chat:start', async (event) => {
    const id = preferences(event.sender.id).assistant
    if (id === 'claude' && claudeAuth() === 'key' && !keys.read()) return
    if (id !== 'claude') void look(id, sessionOf(event.sender).repo)
    await chatFor(event.sender)
  })
  ipcMain.handle('chat:send', async (event, text: string, about?: ChatAbout) => {
    const win = event.sender.id
    if (applyingDraft.has(win)) throw new Error('Wait for the draft change to finish applying.')
    preparingTurn.add(win)
    try {
      const chat = await chatFor(event.sender)
      if (!chat) return
      await turns.begin(win, sessionOf(event.sender).backend, preferences(win).assistant, about)
      if (chats.get(win) === chat) void chat.send(String(text))
    } finally {
      preparingTurn.delete(win)
    }
  })
  ipcMain.handle('chat:resume', async (event): Promise<ChatPast[]> => {
    const status = chatStatus(event.sender)
    const last = status.assistants.find((a) => a.id === status.current)?.last
    if (!last) return []
    endChat(event.sender.id)
    const chat = await chatFor(event.sender, last.sessionId)
    return chat ? chat.past().catch(() => []) : []
  })
  ipcMain.handle('chat:stop', (event) => chats.get(event.sender.id)?.interrupt())
  ipcMain.handle('chat:new', (event) => endChat(event.sender.id))
  ipcMain.handle('chat:model', async (event, model: string | null) => {
    const s = preferences(event.sender.id)
    const next = typeof model === 'string' && model ? model : null
    const updated = settings.update({ choices: { ...s.choices, [s.assistant]: { ...s.choices[s.assistant], model: next } } })
    selectPaperChat(event.sender.id, { ...updated, assistant: s.assistant, agent: s.agent })
    pushStatus()
    // a local chat is with one model from its first word: another model is another chat
    if (s.assistant === 'local') endChat(event.sender.id)
    else await (await chatBeingConfigured(event.sender.id))?.setModel(next)
  })
  ipcMain.handle('chat:effort', async (event, effort: string | null) => {
    const s = preferences(event.sender.id)
    const next = typeof effort === 'string' && effort ? effort : null
    const updated = settings.update({ choices: { ...s.choices, [s.assistant]: { ...s.choices[s.assistant], effort: next } } })
    selectPaperChat(event.sender.id, { ...updated, assistant: s.assistant, agent: s.agent })
    pushStatus()
    await (await chatBeingConfigured(event.sender.id))?.setEffort(next)
  })
  ipcMain.handle('chat:mode', async (event, mode: ChatMode | null) => {
    const s = preferences(event.sender.id)
    const next = mode === 'ask' || mode === 'edits' || mode === 'auto' ? mode : null
    const updated = settings.update({ choices: { ...s.choices, [s.assistant]: { ...s.choices[s.assistant], mode: next } } })
    selectPaperChat(event.sender.id, { ...updated, assistant: s.assistant, agent: s.agent })
    pushStatus()
    await chats.get(event.sender.id)?.modeChanged()
  })
  ipcMain.on('chat:answer', (event, id: string, answer: ChatAnswer) => chats.get(event.sender.id)?.answer(id, answer))
  ipcMain.on('chat:tool-reply', (_event, id: string, ok: boolean, value: unknown) => {
    const call = toolCalls.get(id)
    toolCalls.delete(id)
    if (ok) call?.resolve(value)
    else call?.reject(new Error(String(value)))
  })
  ipcMain.handle('settings:get', () => settings.get())
  // A window speaks only for the paper it has open: the rest of the `papers` it sends is its copy from
  // when it started, and another window may have changed them since.
  ipcMain.handle('settings:update', (event, change: Partial<Settings>) => {
    if (runtime && runtime.rows.some(row => row.key in change && change[row.key] !== settings.get()[row.key])) {
      const tools = selectedTools({ ...settings.get(), ...change })
      refreshTools(tools)
    }
    if (!change?.papers) return settings.update(change)
    const { papers, ...rest } = change
    const repo = sessions.get(event.sender.id)?.repo
    return settings.update(repo && papers[repo] ? { ...rest, papers: { [repo]: papers[repo] } } : rest)
  })
  ipcMain.on('window:dirty', (event, count: number) => {
    dirty.set(event.sender.id, count)
    if (process.platform === 'darwin') BrowserWindow.fromWebContents(event.sender)?.setDocumentEdited(count > 0)
  })
  ipcMain.on('window:close', (event) => {
    closing.add(event.sender.id)
    BrowserWindow.fromWebContents(event.sender)?.close()
  })
  ipcMain.on('window:new', (_event, folder: string | null) => {
    windowFor(folder && isFolder(folder) ? folder : null)
  })
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv) => {
    const found = paperFromArgs(argv)
    if (found) return windowFor(found)
    const existing = BrowserWindow.getAllWindows()[0]
    if (existing) bringForward(existing)
    else createWindow(null)
  })
  app.on('web-contents-created', (_event, contents) => {
    if (contents.getType() === 'webview') guardPreview(contents)
  })
  app.on('open-file', (event, file) => {
    event.preventDefault()
    const folder = isFolder(file) ? file : path.dirname(file)
    if (app.isReady()) windowFor(folder)
    else process.env.SCRIPTORIUM_PAPER = folder
  })
  app.on('window-all-closed', () => {
    app.quit()
  })

  void app.whenReady().then(() => {
    // the packaged app carries its icon; run from the build folder, the Dock would show Electron's
    if (!app.isPackaged) app.dock?.setIcon(path.join(__dirname, '../../resources/icon.png'))
    settings = new SettingsStore(path.join(app.getPath('userData'), 'settings.json'))
    // the API key: encrypted by the system's own store (or, when asked, kept in memory and never written)
    keys = new KeyStore(keysInMemory ? null : path.join(app.getPath('userData'), 'anthropic.key'), {
      available: () => safeStorage.isEncryptionAvailable(),
      encrypt: (text) => safeStorage.encryptString(text),
      decrypt: (data) => safeStorage.decryptString(data),
    })
    ready = resolveEnv().then(base => { baseEnv = base; refreshTools() })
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

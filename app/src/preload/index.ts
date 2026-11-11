import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type {
  AppToolName,
  AssistantId,
  BackendAnswer,
  BackendStatus,
  ChatAnswer,
  ChatEvent,
  ChatPast,
  ChatStatus,
  ClaudeAuth,
  FileChange,
  FileContent,
  InitialState,
  MenuAction,
  PaperInfo,
  RenderJob,
  RenderState,
  ReplyRound,
  Settings,
} from '@shared/types'

function on<Args extends unknown[]>(channel: string, listener: (...args: Args) => void): () => void {
  const wrapped = (_event: IpcRendererEvent, ...args: unknown[]): void => listener(...(args as Args))
  ipcRenderer.on(channel, wrapped)
  return () => ipcRenderer.removeListener(channel, wrapped)
}

export interface OpenedPaper {
  info: PaperInfo
  backend: BackendStatus
  renders: RenderState[]
}

const api = {
  initial: (): Promise<InitialState> => ipcRenderer.invoke('app:initial'),
  pickPaper: (): Promise<string | null> => ipcRenderer.invoke('paper:pick'),
  openPaper: (folder: string): Promise<OpenedPaper> => ipcRenderer.invoke('paper:open', folder),
  read: (path: string): Promise<FileContent> => ipcRenderer.invoke('fs:read', path),
  write: (path: string, text: string): Promise<FileContent> => ipcRenderer.invoke('fs:write', path, text),
  image: (path: string): Promise<string> => ipcRenderer.invoke('fs:image', path),
  render: (job: RenderJob): Promise<void> => ipcRenderer.invoke('render:request', job),
  renderLog: (key: string): Promise<string> => ipcRenderer.invoke('render:log', key),
  backendCall: <T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> =>
    ipcRenderer.invoke('backend:call', method, params),
  /** Like `backendCall`, but a failure comes back as a value that says what kind it was. */
  backendTry: <T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<BackendAnswer<T>> =>
    ipcRenderer.invoke('backend:try', method, params),
  replyView: (round: string): Promise<BackendAnswer<{ path: string }>> => ipcRenderer.invoke('reply:view', round),
  replyDiff: (round: string, rebuild = false): Promise<BackendAnswer<ReplyRound>> => ipcRenderer.invoke('reply:diff', round, rebuild),
  pickGoogleClient: (): Promise<string | null> => ipcRenderer.invoke('google:pick-client'),
  chatStatus: (): Promise<ChatStatus> => ipcRenderer.invoke('chat:status'),
  /** Look at assistants (all of them, if none is named) without starting a chat. What is learned arrives through `onChatStatus`. */
  chatLook: (ids?: AssistantId[]): Promise<void> => ipcRenderer.invoke('chat:look', ids),
  chatChoose: (id: AssistantId): Promise<ChatStatus> => ipcRenderer.invoke('chat:choose', id),
  chatClaudeAuth: (auth: ClaudeAuth): Promise<ChatStatus> => ipcRenderer.invoke('chat:claude-auth', auth),
  /** Hand the API key to the main process to keep. It cannot be read back from here. */
  chatSetKey: (key: string): Promise<ChatStatus> => ipcRenderer.invoke('chat:set-key', key),
  chatClearKey: (): Promise<ChatStatus> => ipcRenderer.invoke('chat:clear-key'),
  chatStart: (): Promise<void> => ipcRenderer.invoke('chat:start'),
  chatSend: (text: string): Promise<void> => ipcRenderer.invoke('chat:send', text),
  chatResume: (): Promise<ChatPast[]> => ipcRenderer.invoke('chat:resume'),
  chatStop: (): Promise<void> => ipcRenderer.invoke('chat:stop'),
  chatNew: (): Promise<void> => ipcRenderer.invoke('chat:new'),
  chatModel: (model: string | null): Promise<void> => ipcRenderer.invoke('chat:model', model),
  chatEffort: (effort: string | null): Promise<void> => ipcRenderer.invoke('chat:effort', effort),
  chatAnswer: (id: string, answer: ChatAnswer): void => ipcRenderer.send('chat:answer', id, answer),
  chatToolReply: (id: string, ok: boolean, value: unknown): void => ipcRenderer.send('chat:tool-reply', id, ok, value),
  onChatEvent: (fn: (event: ChatEvent) => void) => on('chat:event', fn),
  onChatStatus: (fn: (status: ChatStatus) => void) => on('chat:status', fn),
  onChatTool: (fn: (id: string, name: AppToolName, args: Record<string, unknown>) => void) => on('chat:tool', fn),
  updateSettings: (change: Partial<Settings>): Promise<Settings> => ipcRenderer.invoke('settings:update', change),
  setDirty: (count: number): void => ipcRenderer.send('window:dirty', count),
  closeWindow: (): void => ipcRenderer.send('window:close'),
  newWindow: (folder: string | null): void => ipcRenderer.send('window:new', folder),

  onInfo: (fn: (info: PaperInfo) => void) => on('paper:info', fn),
  onChanges: (fn: (changes: FileChange[]) => void) => on('fs:changed', fn),
  onRenderState: (fn: (state: RenderState) => void) => on('render:state', fn),
  onRenderLog: (fn: (key: string, text: string, fresh: boolean) => void) => on('render:log', fn),
  onBackend: (fn: (status: BackendStatus) => void) => on('backend:status', fn),
  onMenu: (fn: (action: MenuAction) => void) => on('menu', fn),
}

export type Api = typeof api

contextBridge.exposeInMainWorld('api', api)

import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import type { ChatWorkspace } from '@shared/chatWorkspace'
import type {
  AgentList,
  AppToolName,
  ChatAbout,
  DraftChatConfig,
  DraftFile,
  AssistantId,
  BackendAnswer,
  BackendStatus,
  ChatAnswer,
  ChatEvent,
  ChatMode,
  ChatPast,
  ChatStatus,
  ClaudeAuth,
  CompiledAgent,
  FileChange,
  FileContent,
  GitHubAccount,
  GitHubRepoChoice,
  InitialState,
  MenuAction,
  NewPaperAnswers,
  NewPaperOffer,
  NewPaperResult,
  PaperInfo,
  RenderJob,
  RenderState,
  ReplyRound,
  Settings, SetupState, ToolKey,
} from '@shared/types'

function on<Args extends unknown[]>(channel: string, listener: (...args: Args) => void): () => void {
  const wrapped = (_event: IpcRendererEvent, ...args: unknown[]): void => listener(...(args as Args))
  ipcRenderer.on(channel, wrapped)
  return () => ipcRenderer.removeListener(channel, wrapped)
}

export interface OpenedPaper {
  workspace: ChatWorkspace | null
  chatProblem: string | null
  assist: ChatStatus
  info: PaperInfo
  backend: BackendStatus
  renders: RenderState[]
}

const api = {
  setup: (): Promise<SetupState> => ipcRenderer.invoke('setup:get'),
  chooseTool: (key: ToolKey, reset = false): Promise<boolean> => ipcRenderer.invoke('setup:choose', key, reset),
  retryTex: (): Promise<void> => ipcRenderer.invoke('setup:retry'),
  onSetup: (fn: (state: SetupState) => void) => on('setup:state', fn),
  retrySync: (): Promise<boolean> => ipcRenderer.invoke('new:retry'),
  initial: (): Promise<InitialState> => ipcRenderer.invoke('app:initial'),
  pickPaper: (): Promise<string | null> => ipcRenderer.invoke('paper:pick'),
  pickReviewFiles: (): Promise<string[] | null> => ipcRenderer.invoke('review:pick-files'),
  filePath: (file: File): string => webUtils.getPathForFile(file),
  openPaper: (folder: string): Promise<OpenedPaper> => ipcRenderer.invoke('paper:open', folder),
  read: (path: string): Promise<FileContent> => ipcRenderer.invoke('fs:read', path),
  write: (path: string, text: string): Promise<FileContent> => ipcRenderer.invoke('fs:write', path, text),
  image: (path: string): Promise<string> => ipcRenderer.invoke('fs:image', path),
  /** The picture a figure line places (`written` is the path on the line, `file` the source file it is in), sized for the editor. */
  figure: (written: string, file: string): Promise<{ path: string; url: string } | null> => ipcRenderer.invoke('fs:figure', written, file),
  /** Ask the backend what the paper is made of again, and give back what it says. */
  refreshPaper: (): Promise<PaperInfo> => ipcRenderer.invoke('paper:refresh'),
  /** Choose a journal's definition file, or the folder of a Quarto journal format. */
  pickJournal: (kind: 'file' | 'folder'): Promise<string[]> => ipcRenderer.invoke('journal:pick', kind),
  pickExportFolder: (from: string): Promise<string | null> => ipcRenderer.invoke('export:pick-folder', from),
  /** The MANIFEST.txt of a submission bundle the backend has written. */
  exportManifest: (folder: string): Promise<string> => ipcRenderer.invoke('export:manifest', folder),
  showInFinder: (file: string): Promise<void> => ipcRenderer.invoke('shell:show', file),
  /** Open a file in the system's default program for its type. */
  openFile: (file: string): Promise<void> => ipcRenderer.invoke('shell:open', file),
  /** The marked-up PDF of what changed since a version. */
  versionDiff: (rev: string, rebuild = false): Promise<BackendAnswer<{ pdf: string | null; label: string; same?: boolean }>> =>
    ipcRenderer.invoke('versions:diff', rev, rebuild),
  /** What the backend prints while it works on a slow call. */
  onBackendProgress: (fn: (message: string | null) => void) => on('backend:progress', fn),
  onBackendLog: (fn: (text: string) => void) => on('backend:log', fn),
  /** What a new paper can be asked for: the templates, the defaults, the conda environments here. */
  newPaperOffer: (defaultParent?: string): Promise<NewPaperOffer> => ipcRenderer.invoke('new:offer', defaultParent),
  /** The files the answers would make, from the backend's template. Nothing is written. */
  newPaperTree: (answers: NewPaperAnswers): Promise<string[]> => ipcRenderer.invoke('new:tree', answers),
  /** What is in the way of making a paper in `parent/name`, or null. */
  newPaperCheck: (parent: string, name: string, inPlace?: boolean): Promise<string | null> => ipcRenderer.invoke('new:check', parent, name, inPlace),
  pickNewPaperParent: (from: string, inPlace?: boolean): Promise<string | null> => ipcRenderer.invoke('new:pick-parent', from, inPlace),
  /** Make the paper. What `scriptorium new` prints arrives through `onNewPaperLog`. */
  createPaper: (answers: NewPaperAnswers): Promise<NewPaperResult> => ipcRenderer.invoke('new:create', answers),
  stopCreatingPaper: (): Promise<void> => ipcRenderer.invoke('new:stop'),
  onNewPaperLog: (fn: (text: string) => void) => on('new:log', fn),
  /** Run the command that fixes the paper's Python: `shown` is that command as the author was shown it, and
   * nothing else is run. What it prints arrives through `onTaskLog`. Its exit code. */
  runFix: (shown: string): Promise<number | null> => ipcRenderer.invoke('env:fix', shown),
  commentMenu: (): Promise<boolean> => ipcRenderer.invoke('editor:comment-menu'),
  /** Put text on the clipboard. */
  copy: (text: string): Promise<void> => ipcRenderer.invoke('clipboard:write', text),
  /** Choose an interpreter's file, for a Python the app did not find itself. */
  pickInterpreter: (): Promise<string | null> => ipcRenderer.invoke('env:pick'),
  render: (job: RenderJob): Promise<void> => ipcRenderer.invoke('render:request', job),
  renderLog: (key: string): Promise<string> => ipcRenderer.invoke('render:log', key),
  backendCall: <T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> =>
    ipcRenderer.invoke('backend:call', method, params),
  /** Like `backendCall`, but a failure comes back as a value that says what kind it was. */
  backendTry: <T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<BackendAnswer<T>> =>
    ipcRenderer.invoke('backend:try', method, params),
  replyView: (round: string): Promise<BackendAnswer<{ path: string }>> => ipcRenderer.invoke('reply:view', round),
  replyDiff: (round: string, rebuild = false): Promise<BackendAnswer<ReplyRound>> => ipcRenderer.invoke('reply:diff', round, rebuild),
  /** Who is signed in to GitHub on this computer. */
  githubAccount: (): Promise<GitHubAccount> => ipcRenderer.invoke('github:account'),
  /** Sign in to GitHub: the one-time code arrives through `onGithubCode`, and this resolves with the account
   * (not signed in, with `why`, if it was cancelled or did not finish). One sign-in at a time. */
  githubLogin: (): Promise<GitHubAccount> => ipcRenderer.invoke('github:login'),
  githubLogout: (): Promise<GitHubAccount> => ipcRenderer.invoke('github:logout'),
  githubCancelLogin: (): Promise<void> => ipcRenderer.invoke('github:cancel-login'),
  onGithubCode: (fn: (code: { code: string; url: string }) => void) => on('github:code', fn),
  githubRepos: (): Promise<GitHubRepoChoice[]> => ipcRenderer.invoke('github:repos'),
  /** Copy a repository into `parent/<name>`; what git says arrives through `onGithubCloneLog`. The folder it made. */
  githubClone: (slug: string, parent: string): Promise<string> => ipcRenderer.invoke('github:clone', slug, parent),
  onGithubCloneLog: (fn: (line: string) => void) => on('github:clone-log', fn),
  pickCloneParent: (from: string): Promise<string | null> => ipcRenderer.invoke('github:pick-parent', from),
  /** Open a link to github.com in the browser. Any other address is refused (false). */
  openExternal: (url: string): Promise<boolean> => ipcRenderer.invoke('shell:external', url),
  pickGoogleClient: (): Promise<string | null> => ipcRenderer.invoke('google:pick-client'),
  draftSend: (config: DraftChatConfig, text: string): Promise<void> => ipcRenderer.invoke('draft:send', config, text),
  draftStop: (id: string): Promise<void> => ipcRenderer.invoke('draft:stop', id),
  draftAnswer: (id: string, askId: string, answer: ChatAnswer): void => ipcRenderer.send('draft:answer', id, askId, answer),
  draftChanges: (id: string): Promise<DraftFile[]> => ipcRenderer.invoke('draft:changes', id),
  draftApply: (id: string, change: DraftFile): Promise<void> => ipcRenderer.invoke('draft:apply', id, change),
  draftClose: (id: string): Promise<void> => ipcRenderer.invoke('draft:close', id),
  onDraftEvent: (fn: (id: string, event: ChatEvent) => void) => on('draft:event', fn),
  startReview: (id: string, agent: string, prompt: string, repo: string, provider: AssistantId): Promise<void> =>
    ipcRenderer.invoke('review:start', id, agent, prompt, repo, provider),
  stopReview: (id: string): Promise<void> => ipcRenderer.invoke('review:stop', id),
  onReviewEvent: (fn: (id: string, event: ChatEvent) => void) => on('review:event', fn),
  saveWorkspace: (data: ChatWorkspace): void => ipcRenderer.send('chat:save-workspace', data),
  onWorkspaceError: (fn: (repo: string, message: string | null) => void) => on('chat:save-error', fn),
  chatStatus: (): Promise<ChatStatus> => ipcRenderer.invoke('chat:status'),
  /** Look at assistants (all of them, if none is named) without starting a chat. What is learned arrives through `onChatStatus`. */
  chatLook: (ids?: AssistantId[]): Promise<void> => ipcRenderer.invoke('chat:look', ids),
  chatChoose: (id: AssistantId): Promise<ChatStatus> => ipcRenderer.invoke('chat:choose', id),
  chatChooseAgent: (key: string, applyHarness?: boolean): Promise<ChatStatus> => ipcRenderer.invoke('chat:agent', key, applyHarness),
  agentList: (): Promise<AgentList> => ipcRenderer.invoke('agent:list'),
  agentCompile: (key: string, compact?: boolean): Promise<CompiledAgent> => ipcRenderer.invoke('agent:compile', key, compact),
  agentSave: (params: { key: string; scope?: string; from_key?: string; content?: string; replace?: boolean }): Promise<unknown> =>
    ipcRenderer.invoke('agent:save', params),
  agentRemove: (key: string, scope?: string): Promise<unknown> => ipcRenderer.invoke('agent:remove', key, scope),
  agentRuleSave: (params: { key: string; scope?: string; content?: string; replace?: boolean }): Promise<unknown> =>
    ipcRenderer.invoke('agent:rule-save', params),
  agentRuleRemove: (key: string, scope?: string): Promise<unknown> => ipcRenderer.invoke('agent:rule-remove', key, scope),
  chatClaudeAuth: (auth: ClaudeAuth): Promise<ChatStatus> => ipcRenderer.invoke('chat:claude-auth', auth),
  /** Hand the API key to the main process to keep. It cannot be read back from here. */
  chatSetKey: (key: string): Promise<ChatStatus> => ipcRenderer.invoke('chat:set-key', key),
  chatClearKey: (): Promise<ChatStatus> => ipcRenderer.invoke('chat:clear-key'),
  chatStart: (): Promise<void> => ipcRenderer.invoke('chat:start'),
  /** `about` goes with the checkpoint taken before the message: the comment it was started from, and its words. */
  chatSend: (text: string, about?: ChatAbout): Promise<void> => ipcRenderer.invoke('chat:send', text, about),
  chatResume: (): Promise<ChatPast[]> => ipcRenderer.invoke('chat:resume'),
  chatStop: (): Promise<void> => ipcRenderer.invoke('chat:stop'),
  chatNew: (): Promise<void> => ipcRenderer.invoke('chat:new'),
  chatModel: (model: string | null): Promise<void> => ipcRenderer.invoke('chat:model', model),
  chatEffort: (effort: string | null): Promise<void> => ipcRenderer.invoke('chat:effort', effort),
  /** How much the assistant in use does unasked; null goes back to that assistant's usual. */
  chatMode: (mode: ChatMode | null): Promise<void> => ipcRenderer.invoke('chat:mode', mode),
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
  onDataFiles: (fn: (repo: string, paths: string[]) => void) => on('paper:data-files', fn),
  onChanges: (fn: (changes: FileChange[]) => void) => on('fs:changed', fn),
  onRenderState: (fn: (state: RenderState) => void) => on('render:state', fn),
  onRenderLog: (fn: (key: string, text: string, fresh: boolean) => void) => on('render:log', fn),
  onTaskLog: (fn: (text: string, fresh: boolean) => void) => on('task:log', fn),
  onBackend: (fn: (status: BackendStatus) => void) => on('backend:status', fn),
  onMenu: (fn: (action: MenuAction) => void) => on('menu', fn),
}

export type Api = typeof api

contextBridge.exposeInMainWorld('api', api)

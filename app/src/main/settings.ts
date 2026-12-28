/** The app's settings, one JSON file in its user-data folder. */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { ASSISTANT_IDS, type AssistantId, type Layout, type Settings } from '@shared/types'

export const DEFAULT_AGENT = 'general'

/** Look up the last resumable chat for `(repo, assistant, agent)`, falling back to the legacy
 * `chats[repo][assistant]` slot for the default `general` agent. */
export function lastChatFor(
  s: Pick<Settings, 'chats' | 'agentChats'>,
  repo: string | undefined,
  assistant: AssistantId,
  agent = DEFAULT_AGENT,
): { sessionId: string; at: string } | null {
  if (!repo) return null
  const scoped = s.agentChats?.[repo]?.[`${assistant}:${agent}`]
  if (scoped) return scoped
  if (agent === DEFAULT_AGENT) return s.chats[repo]?.[assistant] ?? null
  return null
}

/** Record the last resumable chat for `(repo, assistant, agent)` without clobbering other agents' threads. */
export function withLastChat(
  s: Pick<Settings, 'chats' | 'agentChats'>,
  repo: string,
  assistant: AssistantId,
  agent: string,
  entry: { sessionId: string; at: string },
): Pick<Settings, 'chats' | 'agentChats'> {
  const key = `${assistant}:${agent}`
  const nextAgentChats = { ...(s.agentChats ?? {}), [repo]: { ...(s.agentChats?.[repo] ?? {}), [key]: entry } }
  const nextChats = agent === DEFAULT_AGENT ? { ...s.chats, [repo]: { ...s.chats[repo], [assistant]: entry } } : s.chats
  return { chats: nextChats, agentChats: nextAgentChats }
}

export const DEFAULT_SETTINGS: Settings = {
  settingsVersion: 2,
  backendOverride: '',
  quartoPath: '',
  texBin: '',
  gitPath: '',
  uvPath: '',
  lfsPath: '',
  ghPath: '',
  recent: [],
  layout: {
    sidebarWidth: 220,
    dockWidth: 440,
    marginWidth: 280,
    chatWidth: 340,
    sidebarOpen: true,
    dockOpen: true,
    marginOpen: true,
    chatOpen: true,
    logOpen: false,
    dockTab: 'paper',
  },
  papers: {},
  replyAuto: true,
  assistant: 'claude',
  agent: DEFAULT_AGENT,
  choices: {
    claude: { model: null, effort: null, mode: null },
    chatgpt: { model: null, effort: null, mode: null },
    gemini: { model: null, effort: null, mode: null },
    local: { model: null, effort: null, mode: null },
  },
  claudeAuth: null,
  chats: {},
  githubPost: {},
  agentChats: {},
}

const MAX_RECENT = 10

/** A layout as an earlier version saved it, brought to this one. The chat was once a tab of the
 * right pane (named "claude", then "chat"); it is now a pane of its own, and whoever had it
 * showing has it showing still. */
export function layoutNow(saved: (Partial<Omit<Layout, 'dockTab'>> & { dockTab?: unknown }) | undefined): Layout {
  const { dockTab, ...rest } = saved ?? {}
  return {
    ...DEFAULT_SETTINGS.layout,
    ...rest,
    ...(dockTab === 'paper' || dockTab === 'reply' ? { dockTab } : {}),
    ...(dockTab === 'chat' || dockTab === 'claude' ? { chatOpen: true } : {}),
  }
}

/** The papers a person said to post status changes for, as saved: only a true or false for a folder is kept. */
export function githubPostNow(saved: unknown): Record<string, boolean> {
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return {}
  return Object.fromEntries(Object.entries(saved).filter(([, value]) => typeof value === 'boolean'))
}

export class SettingsStore {
  private data: Settings

  constructor(private readonly file: string) {
    const saved = this.read()
    const { backendCommand: legacy, ...current } = saved ?? {}
    const oldCommand = typeof legacy === 'string' && legacy.trim() ? legacy : 'scriptorium'
    this.data = {
      ...structuredClone(DEFAULT_SETTINGS),
      ...current,
      settingsVersion: Math.max(DEFAULT_SETTINGS.settingsVersion, current.settingsVersion ?? 0),
      backendOverride: typeof current.backendOverride === 'string' ? current.backendOverride
        : oldCommand === 'scriptorium' ? '' : oldCommand,
      layout: layoutNow(saved?.layout),
      papers: { ...saved?.papers },
      assistant: saved?.assistant && ASSISTANT_IDS.includes(saved.assistant) ? saved.assistant : DEFAULT_SETTINGS.assistant,
      agent: typeof saved?.agent === 'string' && saved.agent.trim() ? saved.agent.trim() : DEFAULT_AGENT,
      choices: { ...structuredClone(DEFAULT_SETTINGS.choices), ...saved?.choices },
      chats: { ...saved?.chats },
      githubPost: githubPostNow(saved?.githubPost),
      agentChats: { ...saved?.agentChats },
      recent: Array.isArray(saved?.recent) ? saved.recent : [],
    }
    if (saved && (saved.settingsVersion !== this.data.settingsVersion || saved.backendOverride !== this.data.backendOverride || legacy !== oldCommand)) {
      this.write()
    }
  }

  get(): Settings {
    return this.data
  }

  /** Change some settings. `papers` is changed paper by paper: each window sends what it remembers of its own
   * paper, and another window's paper is left as that window last said. */
  update(change: Partial<Settings>): Settings {
    this.data = { ...this.data, ...change, layout: { ...this.data.layout, ...change.layout }, papers: { ...this.data.papers, ...change.papers }, githubPost: { ...this.data.githubPost, ...change.githubPost } }
    this.write()
    return this.data
  }

  addRecent(paper: string): void {
    this.update({ recent: [paper, ...this.data.recent.filter((p) => p !== paper)].slice(0, MAX_RECENT) })
  }

  private read(): (Partial<Settings> & { backendCommand?: string }) | null {
    if (!existsSync(this.file)) return null
    try {
      const saved = JSON.parse(readFileSync(this.file, 'utf8'))
      return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : null
    } catch {
      return null
    }
  }

  private write(): void {
    mkdirSync(path.dirname(this.file), { recursive: true })
    // The released app reads this key directly. Preserve its own choice even
    // when it changed that choice after this instance opened the file.
    const old = this.read()?.backendCommand
    const backendCommand = typeof old === 'string' && old.trim() ? old : 'scriptorium'
    writeFileSync(this.file, JSON.stringify({ ...this.data, backendCommand }, null, 2))
  }
}

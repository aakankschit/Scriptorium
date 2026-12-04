/** The app's settings, one JSON file in its user-data folder. */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { ASSISTANT_IDS, type Layout, type Settings } from '@shared/types'

export const DEFAULT_SETTINGS: Settings = {
  settingsVersion: 1,
  backendCommand: '',
  quartoPath: '',
  texBin: '',
  gitPath: '',
  uvPath: '',
  lfsPath: '',
  recent: [],
  layout: {
    sidebarWidth: 220,
    dockWidth: 440,
    marginWidth: 260,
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
  choices: {
    claude: { model: null, effort: null, mode: null },
    chatgpt: { model: null, effort: null, mode: null },
    gemini: { model: null, effort: null, mode: null },
    local: { model: null, effort: null, mode: null },
  },
  claudeAuth: null,
  chats: {},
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

export class SettingsStore {
  private data: Settings

  constructor(private readonly file: string) {
    const saved = this.read()
    if (saved && (saved.settingsVersion ?? 0) < DEFAULT_SETTINGS.settingsVersion) {
      saved.settingsVersion = DEFAULT_SETTINGS.settingsVersion
      if (saved.backendCommand === 'scriptorium') saved.backendCommand = ''
      // Persist the migration before accepting a new, explicit backend selection.
      writeFileSync(this.file, JSON.stringify(saved, null, 2))
    }
    this.data = {
      ...structuredClone(DEFAULT_SETTINGS),
      ...saved,
      layout: layoutNow(saved?.layout),
      papers: { ...saved?.papers },
      assistant: saved?.assistant && ASSISTANT_IDS.includes(saved.assistant) ? saved.assistant : DEFAULT_SETTINGS.assistant,
      choices: { ...structuredClone(DEFAULT_SETTINGS.choices), ...saved?.choices },
      chats: { ...saved?.chats },
      recent: Array.isArray(saved?.recent) ? saved.recent : [],
    }
  }

  get(): Settings {
    return this.data
  }

  /** Change some settings. `papers` is changed paper by paper: each window sends what it remembers of its own
   * paper, and another window's paper is left as that window last said. */
  update(change: Partial<Settings>): Settings {
    this.data = { ...this.data, ...change, layout: { ...this.data.layout, ...change.layout }, papers: { ...this.data.papers, ...change.papers } }
    this.write()
    return this.data
  }

  addRecent(paper: string): void {
    this.update({ recent: [paper, ...this.data.recent.filter((p) => p !== paper)].slice(0, MAX_RECENT) })
  }

  private read(): Partial<Settings> | null {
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
    writeFileSync(this.file, JSON.stringify(this.data, null, 2))
  }
}

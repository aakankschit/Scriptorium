/** The app's settings, one JSON file in its user-data folder. */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { ASSISTANT_IDS, type AssistantId, type Settings } from '@shared/types'

export const DEFAULT_SETTINGS: Settings = {
  backendCommand: 'scriptorium',
  recent: [],
  layout: {
    sidebarWidth: 240,
    dockWidth: 520,
    marginWidth: 290,
    sidebarOpen: true,
    dockOpen: true,
    marginOpen: true,
    logOpen: false,
    dockTab: 'paper',
  },
  papers: {},
  replyAuto: true,
  assistant: 'claude',
  choices: {
    claude: { model: null, effort: null },
    chatgpt: { model: null, effort: null },
    gemini: { model: null, effort: null },
    local: { model: null, effort: null },
  },
  claudeAuth: null,
  chats: {},
}

const MAX_RECENT = 10

/** Whether a saved right-pane tab is one there still is (the chat's tab had another name once). */
const tabNow = (tab: unknown): boolean => tab === undefined || tab === 'paper' || tab === 'reply' || tab === 'chat'

export class SettingsStore {
  private data: Settings

  constructor(private readonly file: string) {
    this.data = this.read()
  }

  get(): Settings {
    return this.data
  }

  update(change: Partial<Settings>): Settings {
    this.data = { ...this.data, ...change, layout: { ...this.data.layout, ...change.layout } }
    this.write()
    return this.data
  }

  addRecent(paper: string): void {
    this.update({ recent: [paper, ...this.data.recent.filter((p) => p !== paper)].slice(0, MAX_RECENT) })
  }

  private read(): Settings {
    if (!existsSync(this.file)) return structuredClone(DEFAULT_SETTINGS)
    try {
      const saved = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<Settings>
      return {
        ...DEFAULT_SETTINGS,
        ...saved,
        layout: { ...DEFAULT_SETTINGS.layout, ...saved.layout, ...(tabNow(saved.layout?.dockTab) ? {} : { dockTab: 'chat' as const }) },
        papers: { ...saved.papers },
        assistant: ASSISTANT_IDS.includes(saved.assistant as AssistantId) ? (saved.assistant as AssistantId) : DEFAULT_SETTINGS.assistant,
        choices: { ...structuredClone(DEFAULT_SETTINGS.choices), ...saved.choices },
        chats: { ...saved.chats },
        recent: Array.isArray(saved.recent) ? saved.recent : [],
      }
    } catch {
      return structuredClone(DEFAULT_SETTINGS) // a damaged file: start over rather than refuse to open
    }
  }

  private write(): void {
    mkdirSync(path.dirname(this.file), { recursive: true })
    writeFileSync(this.file, JSON.stringify(this.data, null, 2))
  }
}

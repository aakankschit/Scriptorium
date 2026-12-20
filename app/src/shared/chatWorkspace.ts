/** Plain data only. Live processes, callbacks, credentials and approval grants never travel with the workspace. */
import type { ChatAsk, ChatPhase, DraftChatConfig, EditPreview, TurnDone, AssistantId, ChatMode } from './types'

export type ChatItem =
  | { kind: 'user'; id: string; text: string; context: string | null; waiting: boolean }
  | { kind: 'assistant'; id: string; text: string; streaming: boolean }
  /** `edits`: what an edit changed, as its own call says it, shown when it was made without the author being asked. */
  | { kind: 'tool'; id: string; name: string; input: Record<string, unknown>; state: 'running' | 'done' | 'failed'; result: string | null; edits?: EditPreview[] }
  | { kind: 'ask'; id: string; ask: ChatAsk; state: 'waiting' | 'allowed' | 'denied' | 'answered' | 'withdrawn'; said: string | null }
  | { kind: 'note'; id: string; tone: 'info' | 'error'; text: string }
  /** What a turn changed in the paper's files, to look at or take back. `undone` names the files put back. */
  | { kind: 'turn'; id: string; turn: TurnDone; undone: string[] | null }

export interface ChatState {
  phase: ChatPhase
  items: ChatItem[]
  /** What the chat has cost so far, as Claude Code estimates it. */
  costUsd: number
  /** What the last turn added to that. */
  turnUsd: number | null
  sessionId: string | null
  model: string | null
  skills: string[]
  plugins: string[]
  seq: number
}

export interface PaperChoice {
  provider: AssistantId
  agent: string
  model: string | null
  effort: string | null
  mode: ChatMode | null
}

export interface SavedDraft {
  config: DraftChatConfig
  number: number
  input: string
  context: boolean
  started: boolean
  unread: boolean
  chat: ChatState
}

export interface ChatWorkspace {
  version: 1
  repo: string
  paper: PaperChoice
  chat: ChatState
  input: string
  context: boolean
  view: string
  drafts: SavedDraft[]
}

/** Choosing who to talk to, on which model, and how hard it should think: what
 * the picker shows, worked out from what the main process knows. */

import { assistantMayRead, commentInMessage, commentLabel } from './issues'
import { modeChoices, modeInForce, modelInForce, type ModeChoice } from '@shared/modes'
import type { AssistantId, AssistantInfo, ChatMode, ChatModel, ChatStatus, EffortLevel, ReviewComment } from '@shared/types'
import { isMac, isWindows, thisMachine } from './platform'

interface SetupGuide {
  url: string
  siteLabel: string
  install?: string
  login?: string
  note?: string
}

const MAC_GUIDES: Record<AssistantId, SetupGuide> = {
  claude: {
    url: 'https://claude.com/product/claude-code',
    siteLabel: 'Claude Code',
    install: 'curl -fsSL https://claude.ai/install.sh | bash',
    login: 'claude',
  },
  chatgpt: {
    url: 'https://developers.openai.com/codex/cli',
    siteLabel: 'Codex CLI',
    install: 'brew install --cask codex',
    login: 'codex login',
  },
  gemini: {
    url: 'https://antigravity.google/product/antigravity-cli',
    siteLabel: 'Antigravity CLI',
    install: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
    login: 'agy',
    note: 'If you use the installer script, add ~/.local/bin to your PATH.',
  },
  local: {
    url: 'https://ollama.com/download/mac',
    siteLabel: 'Ollama for macOS',
    install: 'brew install ollama',
    note: 'Local models also need Codex CLI.',
  },
}

const NPM_CODEX = { ...MAC_GUIDES.chatgpt, install: 'npm install -g @openai/codex' }

const WINDOWS_GUIDES: Record<AssistantId, SetupGuide> = {
  claude: {
    ...MAC_GUIDES.claude,
    install: 'irm https://claude.ai/install.ps1 | iex',
    note: 'Requires Git for Windows (Git Bash) from git-scm.com/downloads/win.',
  },
  chatgpt: NPM_CODEX,
  gemini: {
    url: MAC_GUIDES.gemini.url,
    siteLabel: MAC_GUIDES.gemini.siteLabel,
    login: 'agy',
    note: 'Install Antigravity CLI from antigravity.google, make sure agy is on your PATH, and run agy once to sign in.',
  },
  local: {
    url: 'https://ollama.com/download/windows',
    siteLabel: 'Ollama for Windows',
    install: 'winget install Ollama.Ollama',
    note: MAC_GUIDES.local.note,
  },
}

const LINUX_GUIDES: Record<AssistantId, SetupGuide> = {
  ...MAC_GUIDES,
  chatgpt: NPM_CODEX,
  local: {
    url: 'https://ollama.com/download/linux',
    siteLabel: 'Ollama for Linux',
    install: 'curl -fsSL https://ollama.com/install.sh | sh',
    note: MAC_GUIDES.local.note,
  },
}

export function setupGuide(id: AssistantId, platform: NodeJS.Platform = 'darwin'): SetupGuide {
  const guides = isMac(platform) ? MAC_GUIDES : isWindows(platform) ? WINDOWS_GUIDES : LINUX_GUIDES
  return { ...guides[id] }
}

const EFFORT_NAMES: Record<string, string> = {
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
  ultra: 'Ultra',
}

/** What each level is for, in a writer's terms, when the maker does not say. */
const EFFORT_NOTES: Record<string, string> = {
  none: 'No thinking before the answer.',
  minimal: 'Barely pauses to think. For the simplest requests.',
  low: 'Quick. For small, clear edits and short questions.',
  medium: 'Balanced speed and care. Right for most writing work.',
  high: 'Thinks longer. For rewrites and comments that need judgment.',
  xhigh: 'Thinks at length. For hard arguments and tangled sections.',
  max: 'As long as it needs: the slowest, and it uses the most of your allowance.',
  ultra: 'Thinks at length and hands parts of the work to helpers. The most of your allowance.',
}

export function effortName(value: string): string {
  return EFFORT_NAMES[value] ?? value.charAt(0).toUpperCase() + value.slice(1)
}

export function effortNote(level: EffortLevel): string {
  return EFFORT_NOTES[level.value] ?? level.description
}

/** A model as a row of the picker. `value` null is "leave it to the assistant". */
export interface ModelRow {
  value: string | null
  title: string
  note: string
  efforts: EffortLevel[]
  defaultEffort: string | null
}

/** "Opus 5.5 · Best for everyday, complex tasks" names the model before the dot and describes it after. */
function split(model: ChatModel): { title: string; note: string } {
  // only Claude Code words a description this way, and its models are the ones that resolve to a full id
  const at = model.resolved ? model.description.indexOf(' · ') : -1
  if (at > 0 && at < 40) return { title: model.description.slice(0, at), note: model.description.slice(at + 3) }
  return { title: model.name, note: model.description }
}

/** The models to offer, the assistant's own default first.
 *
 * Claude Code lists a "default" entry and then the model it stands for under its own name:
 * the two become one row, whose choice is "leave it to Claude Code". For the others the first
 * model listed is the default, and choosing nothing means that one. */
export function modelRows(models: ChatModel[]): ModelRow[] {
  const standIn = models.find((m) => m.value === 'default')
  const rows: ModelRow[] = []
  const seen = new Set<string>()
  if (standIn) {
    // what the default is comes before a dot in its description, or is all of it, or is the listed model it resolves to
    const twin = models.find((m) => m !== standIn && !!standIn.resolved && m.resolved === standIn.resolved)
    const named = split(standIn)
    const bare = !standIn.description.includes(' · ') && standIn.description.length <= 30 && !/[.!?]$/.test(standIn.description) ? standIn.description : ''
    const title = named.title !== standIn.name ? named.title : bare || (twin ? split(twin).title : standIn.name)
    const note = named.title !== standIn.name ? named.note : bare ? (twin ? split(twin).note : '') : standIn.description
    rows.push({ value: null, title, note: note ? `Recommended. ${note}` : 'Recommended.', efforts: standIn.efforts, defaultEffort: standIn.defaultEffort })
    if (standIn.resolved) seen.add(standIn.resolved)
  }
  for (const model of models) {
    if (model === standIn) continue
    const key = model.resolved ?? model.value
    if (seen.has(key)) continue // another name for a model already listed
    seen.add(key)
    rows.push({ value: model.value, ...split(model), efforts: model.efforts, defaultEffort: model.defaultEffort })
  }
  return rows
}

/** The row that is in force: the one chosen, or the default when nothing is (or what was chosen is gone). */
export function currentRow(rows: ModelRow[], chosen: string | null, models: ChatModel[] = []): ModelRow | null {
  if (!rows.length) return null
  if (chosen) {
    // a saved full id may be one that a listed short name stands for
    const known = models.find((m) => m.value === chosen || m.resolved === chosen)
    const row = rows.find((r) => r.value === chosen) ?? (known ? rows.find((r) => r.value === known.value || (known.resolved && r.title === split(known).title)) : undefined)
    if (row) return row
  }
  return rows[0]
}

/** The effort in force for a model: the one chosen if the model offers it, else the model's own (null when that is not known). */
export function currentEffort(row: ModelRow | null, chosen: string | null): string | null {
  if (!row || !row.efforts.length) return null
  if (chosen && row.efforts.some((e) => e.value === chosen)) return chosen
  return row.defaultEffort && row.efforts.some((e) => e.value === row.defaultEffort) ? row.defaultEffort : null
}

export function currentAssistant(status: ChatStatus | null): AssistantInfo | null {
  return status?.assistants.find((a) => a.id === status.current) ?? null
}

/** Whether a chat can be started with it: a Claude that is to sign in by key needs the key. */
export function usable(status: ChatStatus, a: AssistantInfo): boolean {
  if (a.id === 'claude' && status.claudeAuth === 'key') return status.key.present
  return a.state === 'ready' || a.state === 'unknown'
}

/** Where an assistant stands. `brief` keeps to the first sentence, for its row in the picker;
 * the whole of it, with what to do, is for where there is room. */
export function standing(a: AssistantInfo, platform?: NodeJS.Platform): string
export function standing(status: ChatStatus, a: AssistantInfo, brief?: boolean, platform?: NodeJS.Platform): string
export function standing(statusOrAssistant: ChatStatus | AssistantInfo, assistantOrPlatform: AssistantInfo | NodeJS.Platform = 'darwin', brief = false, platform: NodeJS.Platform = 'darwin'): string {
  if ('id' in statusOrAssistant && typeof assistantOrPlatform === 'string') return whereItStands(statusOrAssistant, assistantOrPlatform)
  if ('id' in statusOrAssistant || typeof assistantOrPlatform === 'string') throw new TypeError('Expected a chat status and assistant')
  const whole = whereItStands(assistantOrPlatform, platform, statusOrAssistant)
  return brief ? (/^.*?[.:](?=\s|$)/.exec(whole)?.[0].replace(/:$/, '.') ?? whole) : whole
}

function whereItStands(a: AssistantInfo, platform: NodeJS.Platform, status?: ChatStatus): string {
  if (a.id === 'claude' && status?.claudeAuth === 'key') {
    return status.key.present ? `Runs on your Anthropic API key (ending ${status.key.hint}), billed for what it uses.` : 'Needs your Anthropic API key, or your Claude plan.'
  }
  if (a.state === 'ready') return `Runs on ${a.account ?? 'your own sign-in'}, through ${a.engine}.`
  if (a.state === 'unknown') return a.help ?? `Through ${a.engine}, with the sign-in it has on ${thisMachine(platform)}.`
  return a.help ?? `${a.engine} is not set up on ${thisMachine(platform)}.`
}

/** What the picker's button says: who, on what, thinking how hard. */
export function pickerLabel(status: ChatStatus | null): { who: string; model: string | null; effort: string | null } {
  const a = currentAssistant(status)
  if (!a) return { who: 'Assistant', model: null, effort: null }
  const rows = modelRows(a.models)
  const row = currentRow(rows, a.model, a.models)
  const effort = currentEffort(row, a.effort)
  return { who: a.name, model: row?.title ?? a.model, effort: effort ? effortName(effort) : null }
}

/** How much the assistant in use does unasked: the modes it offers, and the one in force
 * (the author's choice, or its usual; never one the model in use cannot do). */
export function modesOf(a: AssistantInfo | null): { choices: ModeChoice[]; mode: ChatMode } | null {
  if (!a) return null
  const model = modelInForce(a.models, a.model)
  return { choices: modeChoices(a.id, model), mode: modeInForce(a.id, a.mode, model) }
}

/** The message for a button on a card, or null when the comment is from someone who is not a coauthor: such a
 * comment is never put into a prompt. Only the comment's ID goes into the message, never its text or replies. */
export function messageFor(kind: 'fix' | 'draft', assistant: AssistantInfo['id'], comment: Pick<ReviewComment, 'id' | 'issue'>, agent?: string): string | null {
  if (!assistantMayRead(comment)) return null
  return kind === 'fix' ? fixMessage(assistant, comment.id, agent) : draftMessage(comment.id)
}

/** What to send for "Draft with ...": the response to one comment, proposed first and recorded only on a yes.
 * It is short enough to read as the author's own message; how the ledger is read and written is in what
 * every assistant is told when a chat starts. */
export function draftMessage(commentId: string): string {
  return (
    `Draft my response to review comment ${commentInMessage(commentId)}: what was done about it and where, in one to three sentences, in my voice. ` +
    `Show me the wording first, and record it (scriptorium ledger set ${commentId} --response "...") only when I agree.`
  )
}

/** What to send for "Fix with ...": when a Scriptorium writing agent (such as `reviewer`) is active,
 * all assistants follow the same model-agnostic review steps; under the default `general` agent,
 * Claude still uses its bundled review-walk skill. */
export function fixMessage(assistant: AssistantInfo['id'], commentId: string, agent?: string): string {
  if (assistant === 'claude' && (!agent || agent === 'general')) return `Use the scriptorium:review-walk skill for ${commentInMessage(commentId)}.`
  return [
    `Work on review comment ${commentInMessage(commentId)}.`,
    `Read it with: scriptorium ledger show ${commentId}`,
    'Find the sentence it is about and propose the smallest edit that answers it, keeping one sentence per line.',
    `When I have accepted the edit, record it with: scriptorium ledger set ${commentId} --status applied --response "<one line to ${commentLabel(commentId) === commentId ? 'the reviewer' : 'the person who opened the issue'}>"`,
    'If the comment needs no change to the text, say why and suggest the response instead, and change nothing until I agree.',
  ].join('\n')
}

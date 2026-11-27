/** How much an assistant does unasked: what each mode means for each assistant,
 * which of them it offers, and which is in force.
 *
 * The three assistants' programs differ in what they can be trusted to decide
 * for themselves, so a mode is said in each one's own terms and one that a
 * program cannot do is shown as such, never quietly made up for. */

import type { AssistantId, ChatMode, ChatModel } from './types'

export interface ModeChoice {
  value: ChatMode
  title: string
  /** What it does, in a sentence or two. */
  note: string
  /** Why it cannot be chosen here; null when it can. */
  off: string | null
}

export const MODE_TITLES: Record<ChatMode, string> = { ask: 'Ask first', edits: 'Accept edits', auto: 'Auto' }

/** The mode each assistant is in until the author chooses one. Claude Code checks each action itself, so it
 * starts in Auto; the others have no such check, so they start by making edits and asking about commands. */
export const DEFAULT_MODE: Record<AssistantId, ChatMode> = { claude: 'auto', chatgpt: 'edits', gemini: 'edits', local: 'edits' }

const ASK = 'Every edit, and every command that changes something, waits for your say.'
const EDITS = 'Edits to the paper’s files are made at once and shown in the chat. Commands that change something still wait.'

const AUTO: Record<AssistantId, string> = {
  claude: 'Claude Code checks each action itself: routine edits and commands go ahead, and it asks when it is unsure.',
  chatgpt:
    'Codex edits files and runs commands inside the paper’s folder without asking, deleting files included. It asks before reaching outside the folder or onto the network.',
  local:
    'Codex edits files and runs commands inside the paper’s folder without asking, deleting files included. It asks before reaching outside the folder or onto the network.',
  gemini: '',
}

/** The model in force: the one chosen (by either of its names), or the assistant's own default. */
export function modelInForce(models: ChatModel[], chosen: string | null): ChatModel | null {
  return (chosen ? models.find((m) => m.value === chosen || m.resolved === chosen) : undefined) ?? models.find((m) => m.value === 'default') ?? models[0] ?? null
}

/** Why Auto cannot be used with this assistant on this model; null when it can. */
function autoOff(id: AssistantId, model: ChatModel | null): string | null {
  if (id === 'gemini') return 'Antigravity has no check of its own to leave this to. Accept edits is the most it does unasked.'
  if (id === 'claude' && model?.auto === false) return 'Claude Code does not offer its own check with this model. Choose another model, or Accept edits.'
  return null
}

/** The three modes as this assistant offers them. */
export function modeChoices(id: AssistantId, model: ChatModel | null): ModeChoice[] {
  const off = autoOff(id, model)
  return [
    { value: 'ask', title: MODE_TITLES.ask, note: ASK, off: null },
    { value: 'edits', title: MODE_TITLES.edits, note: EDITS, off: null },
    { value: 'auto', title: MODE_TITLES.auto, note: off ?? AUTO[id], off },
  ]
}

/** The mode in force: the author's choice, or the assistant's usual; one it cannot do becomes Accept edits. */
export function modeInForce(id: AssistantId, chosen: ChatMode | null | undefined, model: ChatModel | null): ChatMode {
  const wanted = chosen === 'ask' || chosen === 'edits' || chosen === 'auto' ? chosen : DEFAULT_MODE[id]
  return wanted === 'auto' && autoOff(id, model) ? 'edits' : wanted
}

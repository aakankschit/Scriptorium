/** The chat with the assistant as the window shows it: what was said, the tools it
 * used, and what it asked the author. Events from the main process are folded
 * into it one at a time. */

import { commentLabel } from './issues'
import type { ChatEvent, ChatPast, EditPreview } from '@shared/types'
import type { ChatItem, ChatState } from '@shared/chatWorkspace'
import type { QmdCellSpan } from '@shared/qmdCells'
import type { ActiveCodeCell } from './qmdCells'
export type { ChatItem, ChatState } from '@shared/chatWorkspace'

export const EMPTY_CHAT: ChatState = {
  phase: 'off',
  items: [],
  costUsd: 0,
  turnUsd: null,
  sessionId: null,
  model: null,
  skills: [],
  plugins: [],
  seq: 0,
}

/** An item about to be added: its id is given to it, unless it brings one (a tool call's, a question's). */
type NewItem = ChatItem extends infer T ? (T extends ChatItem ? Omit<T, 'id'> & { id?: string } : never) : never

function push(state: ChatState, item: NewItem): ChatState {
  const seq = state.seq + 1
  return { ...state, seq, items: [...state.items, { ...item, id: item.id ?? 'i' + seq } as ChatItem] }
}

function change(state: ChatState, match: (item: ChatItem) => boolean, to: (item: ChatItem) => ChatItem): ChatState {
  return { ...state, items: state.items.map((item) => (match(item) ? to(item) : item)) }
}

/** Nothing is being written or waited for any more: the turn ended, or the chat did. */
function settle(state: ChatState): ChatState {
  return change(
    state,
    (item) =>
      (item.kind === 'assistant' && item.streaming) ||
      (item.kind === 'tool' && item.state === 'running') ||
      (item.kind === 'ask' && item.state === 'waiting'),
    (item) =>
      item.kind === 'assistant'
        ? { ...item, streaming: false }
        : item.kind === 'tool'
          ? { ...item, state: 'done' }
          : item.kind === 'ask'
            ? { ...item, state: 'withdrawn' }
            : item,
  )
}

/** The author's message, shown at once; `waiting` until its turn begins. */
export function addUser(state: ChatState, text: string, context: string | null, waiting: boolean): ChatState {
  return push(state, { kind: 'user', text, context, waiting })
}

/** The author answered something Claude asked. */
export function answered(state: ChatState, id: string, to: 'allowed' | 'denied' | 'answered', said: string | null): ChatState {
  return change(
    state,
    (item) => item.kind === 'ask' && item.id === id,
    (item) => (item.kind === 'ask' ? { ...item, state: to, said } : item),
  )
}

/** The messages of an earlier chat, put above what is to come. */
export function withPast(state: ChatState, past: ChatPast[]): ChatState {
  let next = state
  for (const m of past) {
    next = m.role === 'user' ? push(next, { kind: 'user', text: m.text, context: null, waiting: false }) : push(next, { kind: 'assistant', text: m.text, streaming: false })
  }
  return past.length ? push(next, { kind: 'note', tone: 'info', text: 'The chat goes on from here.' }) : next
}

export function applyEvent(state: ChatState, event: ChatEvent): ChatState {
  switch (event.type) {
    case 'phase': {
      let next: ChatState = { ...state, phase: event.phase }
      if (event.phase === 'off') next = settle(next)
      if (event.phase === 'running') {
        // the oldest message still waiting is the one this turn answers
        const first = next.items.find((item) => item.kind === 'user' && item.waiting)
        if (first) next = change(next, (item) => item === first, (item) => (item.kind === 'user' ? { ...item, waiting: false } : item))
      }
      if (!event.error) return next
      // the same failure again (the start, then the message that needed it) is said once, where the chat now ends
      const error = event.error
      next = { ...next, items: next.items.filter((item) => !(item.kind === 'note' && item.tone === 'error' && item.text === error)) }
      return push(next, { kind: 'note', tone: 'error', text: error })
    }
    case 'init':
      return { ...state, sessionId: event.sessionId, model: event.model, skills: event.skills, plugins: event.plugins }
    case 'delta': {
      const last = state.items[state.items.length - 1]
      if (last?.kind === 'assistant' && last.streaming) {
        return { ...state, items: [...state.items.slice(0, -1), { ...last, text: last.text + event.text }] }
      }
      return push(state, { kind: 'assistant', text: event.text, streaming: true })
    }
    case 'assistant': {
      let next = state
      for (const block of event.blocks) {
        if (block.kind === 'text') {
          const last = next.items[next.items.length - 1]
          // the words that streamed in, now whole
          if (last?.kind === 'assistant' && last.streaming) {
            next = { ...next, items: [...next.items.slice(0, -1), { ...last, text: block.text, streaming: false }] }
          } else next = push(next, { kind: 'assistant', text: block.text, streaming: false })
        } else if (!next.items.some((item) => item.kind === 'tool' && item.id === block.id)) {
          // the words before a tool call are finished (other tools may still be running beside this one)
          next = change(next, (item) => item.kind === 'assistant' && item.streaming, (item) => (item.kind === 'assistant' ? { ...item, streaming: false } : item))
          next = push(next, { kind: 'tool', id: block.id, name: block.name, input: block.input, state: 'running', result: null, ...(block.edits?.length ? { edits: block.edits } : {}) })
          // the say this call is waiting on may have come first: the call reads before it
          const at = next.items.findIndex((item) => item.kind === 'ask' && item.ask.toolId === block.id)
          if (at >= 0) {
            const items = [...next.items]
            const [call] = items.splice(items.length - 1, 1)
            items.splice(at, 0, call)
            next = { ...next, items }
          }
        }
      }
      return next
    }
    case 'tool-result':
      return change(
        state,
        (item) => item.kind === 'tool' && item.id === event.toolId,
        (item) => (item.kind === 'tool' ? { ...item, state: event.ok ? 'done' : 'failed', result: event.text } : item),
      )
    case 'ask':
      return push(state, { kind: 'ask', id: 'ask' + event.id, ask: event.ask, state: 'waiting', said: null })
    case 'note':
      return push(state, { kind: 'note', tone: 'info', text: event.text })
    case 'ask-closed':
      return change(
        state,
        (item) => item.kind === 'ask' && item.id === 'ask' + event.id && item.state === 'waiting',
        (item) => (item.kind === 'ask' ? { ...item, state: 'withdrawn' } : item),
      )
    case 'result': {
      const next = settle({ ...state, costUsd: event.costUsd, turnUsd: Math.max(0, event.costUsd - state.costUsd) })
      if (event.stopped) return push(next, { kind: 'note', tone: 'info', text: 'Stopped.' })
      return event.ok || !event.error ? next : push(next, { kind: 'note', tone: 'error', text: event.error })
    }
    case 'turn':
      return push(state, { kind: 'turn', id: 'turn' + event.turn.turn, turn: event.turn, undone: null })
  }
}

/** A turn's changes were taken back: its card says which files. */
export function turnUndone(state: ChatState, turn: string, files: string[]): ChatState {
  return change(
    state,
    (item) => item.kind === 'turn' && item.turn.turn === turn,
    (item) => (item.kind === 'turn' ? { ...item, undone: [...(item.undone ?? []), ...files] } : item),
  )
}

/** The edits of a tool call that were made without the author being asked: those of a call that finished
 * and that no ask in the chat was about. (One that was asked about showed its diff on the ask.) */
export function appliedEdits(state: ChatState, item: Extract<ChatItem, { kind: 'tool' }>): EditPreview[] {
  if (!item.edits?.length || item.state !== 'done') return NO_EDITS
  return state.items.some((other) => other.kind === 'ask' && other.ask.toolId === item.id) ? NO_EDITS : item.edits
}

/** One list for "none", so that whoever watches for a change sees none. */
const NO_EDITS: EditPreview[] = []

/** What the author has in front of them, for the assistant to read "this" and "here" by. */
export interface ChatContext {
  file: string | null
  line: number | null
  selection: string | null
  comment: string | null
  range?: { fromLine: number; fromColumn: number; toLine: number; toColumn: number }
  cells?: QmdCellSpan[]
  codeOnly?: boolean
  /** Active executable code block when the cursor is inside a `.qmd` cell or figure div. */
  cell?: ActiveCodeCell | null
  /** File-level setup cell (e.g. `from figlib import ...`) when distinct from `cell`. */
  setupCell?: ActiveCodeCell | null
}

/** The context as the chip beside the message box says it. */
export function contextLabel(c: ChatContext): string | null {
  const parts: string[] = []
  if (c.file) {
    const base = c.file.slice(c.file.lastIndexOf('/') + 1) + (c.line ? ':' + c.line : '')
    const tag = c.cell ? ` (${c.cell.label ?? `${c.cell.lang} cell`})` : ''
    parts.push(base + tag)
  }
  if (c.selection) parts.push(c.range ? `selection L${c.range.fromLine}${c.range.toLine === c.range.fromLine ? '' : '–' + c.range.toLine}` : 'selection')
  if (c.comment) parts.push(commentLabel(c.comment))
  return parts.length ? parts.join(' · ') : null
}

/** A message with the context under it, in the block the system prompt tells the assistant about. */
export function withContext(text: string, c: ChatContext | null): string {
  if (!c || !contextLabel(c)) return text
  const lines: string[] = []
  if (c.file) lines.push('file: ' + c.file)
  if (c.line) lines.push('line: ' + c.line)
  if (c.selection && c.range) {
    const { fromLine, fromColumn, toLine, toColumn } = c.range
    lines.push(`selection_range: ${fromLine}:${fromColumn}–${toLine}:${toColumn} (1-based, end exclusive)`)
  }
  if (c.selection) lines.push('selection: ' + JSON.stringify(c.selection.length > 2000 ? c.selection.slice(0, 2000) + '…' : c.selection))
  if (c.comment) lines.push('comment: ' + c.comment)
  if (c.codeOnly && !c.cell && c.cells?.length) {
    lines.push('Available code blocks (no active block):')
    for (const cell of c.cells.slice(0, 40)) {
      lines.push(`- ${cell.label ?? '(unlabelled)'} [${cell.lang}] lines ${cell.start}-${cell.end}`)
    }
    if (c.cells.length > 40) lines.push(`…and ${c.cells.length - 40} more`)
  }
  if (c.setupCell) {
    lines.push(`setup_cell: lines ${c.setupCell.startLine}-${c.setupCell.endLine} [${c.setupCell.lang}]`)
    lines.push('<setup_cell>\n' + c.setupCell.numbered + '\n</setup_cell>')
  }
  if (c.cell) {
    lines.push(`code_cell: ${c.cell.label ?? '(unlabelled)'} [${c.cell.lang}] lines ${c.cell.startLine}-${c.cell.endLine}`)
    lines.push('<code_cell>\n' + c.cell.numbered + '\n</code_cell>')
  }
  return `${text}\n\n<scriptorium-context>\n${lines.join('\n')}\n</scriptorium-context>`
}

/** "$0.42", and "under a cent" amounts as they are. */
export function money(usd: number): string {
  if (usd <= 0) return '$0.00'
  return usd < 0.01 ? '<$0.01' : '$' + usd.toFixed(2)
}

/** A tool call in a few words: the command, the file, the pattern. */
export function toolSummary(name: string, input: Record<string, unknown>): string {
  const text = (key: string): string => (typeof input[key] === 'string' ? (input[key] as string) : '')
  const short = (value: string, n = 120): string => (value.length > n ? value.slice(0, n - 1) + '…' : value)
  const base = (file: string): string => file.slice(file.lastIndexOf('/') + 1)
  if (name === 'Bash') return short(text('command').split('\n')[0])
  if (name === 'Read' || name === 'Edit' || name === 'Write' || name === 'NotebookEdit') return base(text('file_path') || text('notebook_path'))
  if (name === 'Grep' || name === 'Glob') return short(text('pattern'))
  if (name === 'Skill') return text('skill') || text('command')
  if (name === 'Agent' || name === 'Task') return short(text('description') || text('subagent_type'))
  if (name === 'WebFetch') return short(text('url'))
  if (name === 'WebSearch') return short(text('query'))
  if (name.startsWith('mcp__app__')) return [text('file') && base(text('file')) + (input.line ? ':' + input.line : ''), text('id')].filter(Boolean).join(' ')
  return ''
}

/** A tool's name as the chat says it: the app's own tools by what they do. */
export function toolName(name: string): string {
  const app: Record<string, string> = {
    mcp__app__editor_state: 'Looked at the window',
    mcp__app__open_location: 'Showed',
    mcp__app__show_comment: 'Selected comment',
    mcp__app__refresh_preview: 'Refreshed the preview',
  }
  return app[name] ?? name.replace(/^mcp__([^_]+(?:_[^_]+)*)__/, '$1: ')
}

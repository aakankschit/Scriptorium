import { CHAT_LIMIT, type AssistantInfo, type ChatAnswer, type ChatEvent, type DraftChatConfig, type DraftFile } from '@shared/types'
import { filesChanged, notify, setLayout } from './actions'
import { currentContext } from './chat'
import { currentAssistant, modesOf } from './lib/assistants'
import { unwrapped } from './lib/errors'
import { addUser, answered, applyEvent, contextLabel, EMPTY_CHAT, withContext, type ChatState } from './lib/transcript'
import { get, set } from './store'

export interface DraftChat {
  config: DraftChatConfig
  number: number
  chat: ChatState
  input: string
  context: boolean
  busy: boolean
  started: boolean
  unread: boolean
  changes: DraftFile[]
  problem: string | null
  scanning: boolean
}

function errorText(e: unknown): string {
  return unwrapped(e instanceof Error ? e.message : String(e))
}

export function updateDraft(id: string, edit: (row: DraftChat) => Partial<DraftChat>): void {
  set((s) => ({ draftChats: s.draftChats.map((row) => row.config.id === id ? { ...row, ...edit(row) } : row) }))
}

export function providerDefaults(a: AssistantInfo): Pick<DraftChatConfig, 'provider' | 'model' | 'effort' | 'mode'> {
  return { provider: a.id, model: a.model, effort: a.effort, mode: modesOf(a)?.mode ?? 'ask' }
}

export function openDraftChat(): void {
  const { draftChats, assist, info, agents } = get()
  if (!info || !assist) return
  if (!get().layout.chatOpen) setLayout({ chatOpen: true })
  if (draftChats.length >= CHAT_LIMIT - 1) {
    set({ chatView: 'all', expandPair: false, runsOpen: false })
    return notify('All four chats are open. Close a private chat to start another.', 'info')
  }
  const a = currentAssistant(assist)
  if (!a) return
  const id = crypto.randomUUID()
  const agent = agents?.agents.find((item) => item.key === assist.agent && !item.problem && !item.workflow?.length)
  const number = [2, 3, 4].find((n) => !draftChats.some((d) => d.number === n))!
  const row: DraftChat = {
    config: { id, repo: info.repo, agent: agent?.key ?? 'general', ...providerDefaults(a) },
    number, input: '', context: true, busy: false, started: false, unread: false, changes: [],
    chat: EMPTY_CHAT, problem: null, scanning: false,
  }
  const trigger = document.activeElement
  set({ draftChats: [...draftChats, row].sort((a, b) => a.number - b.number), chatView: 'all', expandPair: false, runsOpen: false })
  requestAnimationFrame(() => {
    // Never redirect typing if the author has already chosen a different box.
    if (document.activeElement !== trigger && document.activeElement !== document.body) return
    document.querySelector<HTMLTextAreaElement>(`[data-chat-id="${id}"] textarea`)?.focus()
  })
}

export function focusChat(view: string): void {
  set({ chatView: view, expandPair: false, runsOpen: false })
  if (!get().layout.chatOpen) setLayout({ chatOpen: true })
  if (view === 'all') set((s) => ({ draftChats: s.draftChats.map((r) => ({ ...r, unread: false })) }))
  else if (view !== 'paper') updateDraft(view, () => ({ unread: false }))
}

export async function closeDraftChat(id: string): Promise<void> {
  const next = get().draftChats.filter((row) => row.config.id !== id)
  set({ draftChats: next, expandPair: false, chatView: !next.length || get().chatView === id ? 'paper' : get().chatView })
  try { await window.api.draftClose(id) } catch (e) { notify(errorText(e)) }
}

export async function refreshDraft(id: string): Promise<void> {
  const row = get().draftChats.find((r) => r.config.id === id)
  if (!row || row.busy || row.scanning) return
  updateDraft(id, () => ({ scanning: true }))
  try {
    const changes = await window.api.draftChanges(id)
    updateDraft(id, () => ({ changes, scanning: false }))
  } catch (e) {
    updateDraft(id, () => ({ problem: errorText(e), scanning: false }))
  }
}

export function draftEvent(id: string, event: ChatEvent): void {
  const finished = event.type === 'result' || (event.type === 'phase' && event.phase === 'off')
  const s = get()
  const hidden = !s.layout.chatOpen || (s.chatView !== id && s.chatView !== 'all')
  updateDraft(id, (r) => ({
    chat: applyEvent(r.chat, event),
    ...(finished ? { busy: false } : {}),
    ...(hidden && (finished || event.type === 'ask') ? { unread: true } : {}),
  }))
  if (finished) void refreshDraft(id)
}

export async function sendDraft(id: string): Promise<void> {
  const row = get().draftChats.find((r) => r.config.id === id)
  const text = row?.input.trim()
  if (!row || row.busy || row.scanning || !text) return
  const context = row.context ? currentContext(row.config.agent) : null
  updateDraft(id, (r) => ({
    input: '', started: true, busy: true, problem: null, unread: false,
    chat: addUser(r.chat, text, context && contextLabel(context), false),
  }))
  try {
    await window.api.draftSend(row.config, withContext(text, context))
  } catch (e) {
    updateDraft(id, (r) => ({ busy: false, problem: errorText(e), input: r.input || text }))
  }
}

export function answerDraft(id: string, itemId: string, answer: ChatAnswer, said: string | null = null): void {
  window.api.draftAnswer(id, itemId.replace(/^ask/, ''), answer)
  updateDraft(id, (r) => ({ chat: answered(r.chat, itemId, 'answers' in answer ? 'answered' : 'deny' in answer ? 'denied' : 'allowed', said) }))
}

export async function applyDraft(id: string, change: DraftFile): Promise<void> {
  if (get().applyingDraft) return
  if (Object.values(get().dirty).some(Boolean) || Object.values(get().conflicts).some(Boolean)) {
    updateDraft(id, () => ({ problem: 'Save or resolve open edits before applying a draft.' }))
    return
  }
  set({ applyingDraft: id })
  updateDraft(id, () => ({ problem: null }))
  try {
    await window.api.draftApply(id, change)
    if (!get().draftChats.some((r) => r.config.id === id)) return
    await filesChanged([{ path: change.path, exists: !change.deleted }])
    notify(`Applied ${change.path} to the paper.`, 'info')
  } catch (e) {
    updateDraft(id, () => ({ problem: errorText(e) }))
  } finally {
    set({ applyingDraft: null })
    for (const r of get().draftChats) if (r.changes.length) void refreshDraft(r.config.id)
  }
}

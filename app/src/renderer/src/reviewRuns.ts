import { REVIEW_LIMIT, type AgentInfo, type AssistantId, type ChatEvent } from '@shared/types'
import { notify, saveAll, setLayout } from './actions'
import { currentContext } from './chat'
import { currentAssistant, usable } from './lib/assistants'
import { unwrapped } from './lib/errors'
import { applyEvent, contextLabel, EMPTY_CHAT, withContext, type ChatState } from './lib/transcript'
import { get, set } from './store'

export interface ReviewRun {
  id: string
  agent: string
  name: string
  providerId: AssistantId
  provider: string
  priced: boolean
  prompt: string
  context: string | null
  status: 'Saving' | 'Starting' | 'Running' | 'Complete' | 'Stopped' | 'Failed'
  chat: ChatState
  unread: boolean
}

export function live(run: ReviewRun): boolean {
  return run.status === 'Saving' || run.status === 'Starting' || run.status === 'Running'
}

export function showRuns(): void {
  set({ runsOpen: true, chatView: 'paper' })
  if (!get().layout.chatOpen) setLayout({ chatOpen: true })
}

export function updateRun(id: string, event: ChatEvent): void {
  set((s) => ({
    reviewRuns: s.reviewRuns.map((run) => {
      if (run.id !== id || !live(run)) return run
      let status = run.status
      if (event.type === 'phase' && event.phase === 'running') status = 'Running'
      if (event.type === 'phase' && event.phase === 'off') status = 'Failed'
      if (event.type === 'result') status = event.stopped ? 'Stopped' : event.ok ? 'Complete' : 'Failed'
      const chat = applyEvent(run.chat, event)
      return { ...run, status, chat, unread: status === 'Complete' || status === 'Failed' }
    }),
  }))
}

export async function startReview(agent: AgentInfo, prompt: string, includeContext: boolean): Promise<void> {
  const { assist, info, reviewRuns } = get()
  const assistant = currentAssistant(assist)
  if (!info || !assist || !assistant || !usable(assist, assistant) || !prompt.trim() || reviewRuns.filter(live).length >= REVIEW_LIMIT) return
  const context = includeContext && get().active ? currentContext(agent.key) : null
  const id = crypto.randomUUID()
  const run: ReviewRun = {
    id, agent: agent.key, name: agent.name, providerId: assistant.id, provider: assistant.name, prompt, context: context && contextLabel(context),
    priced: assistant.id === 'claude' && assist.claudeAuth === 'key',
    status: 'Saving', chat: EMPTY_CHAT, unread: false,
  }
  set({ reviewRuns: [run, ...reviewRuns] })
  try {
    if (Object.values(get().conflicts).some(Boolean)) throw new Error('Resolve the files that changed on disk before running a review.')
    if (!(await saveAll())) throw new Error('Some files could not be saved. Save them before running this review.')
    if (!get().reviewRuns.some((r) => r.id === id && live(r))) return
    set((s) => ({ reviewRuns: s.reviewRuns.map((r) => r.id === id ? { ...r, status: 'Starting' } : r) }))
    await window.api.startReview(id, agent.key, withContext(prompt, context), info.repo, assistant.id)
  } catch (error) {
    updateRun(id, { type: 'phase', phase: 'off', error: unwrapped(error instanceof Error ? error.message : String(error)) })
  }
}

export async function stopReview(id: string): Promise<void> {
  try {
    // Cancel synchronously while saving so startReview cannot launch after a stop.
    if (get().reviewRuns.find((r) => r.id === id)?.status !== 'Saving') await window.api.stopReview(id)
    updateRun(id, { type: 'result', stopped: true, ok: false, costUsd: 0, seconds: 0 })
  } catch {
    notify('Could not stop the review. Try again.')
  }
}

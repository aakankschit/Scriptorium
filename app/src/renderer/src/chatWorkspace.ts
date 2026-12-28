import type { ChatWorkspace, SavedDraft } from '@shared/chatWorkspace'
import type { ChatStatus } from '@shared/types'
import { refreshDraft, type DraftChat } from './draftChats'
import { recoverChat } from './lib/chatRecovery'
import { EMPTY_CHAT } from './lib/transcript'
import { get, set, useStore } from './store'

let loaded: string | undefined

function restoreDraft(saved: SavedDraft): DraftChat {
  return {
    ...saved, ...recoverChat(saved.chat, saved.input),
    busy: false, scanning: false, problem: null, changes: [],
  }
}

export function restoreWorkspace(workspace: ChatWorkspace | null, assist: ChatStatus, problem: string | null): void {
  loaded = undefined
  const first = workspace ? recoverChat(workspace.chat, workspace.input) : { chat: EMPTY_CHAT, input: '' }
  const draftChats = workspace?.drafts.map(restoreDraft) ?? []
  set({
    assist, draftChats, chatSaveProblem: problem, chatView: workspace?.view ?? 'paper', expandPair: false, applyingDraft: null,
    reviewRuns: [], runsOpen: false, chat: first.chat, chatQueue: [], chatDraft: first.input, chatWithContext: workspace?.context ?? true, chatComment: null,
    chatSettingsOpen: false, agentsDialogOpen: false, proposal: null, turnChecks: {}, workflow: null,
  })
  if (problem) return
  loaded = get().info?.repo
  for (const row of draftChats) if (row.started) void refreshDraft(row.config.id)
  if (workspace) {
    const providers = new Set([assist.current, ...draftChats.map((r) => r.config.provider)])
    void window.api.chatLook([...providers]).catch(() => {})
  }
}

function save(): void {
  const { assist, info, phase, chat, chatDraft, chatWithContext, chatView, draftChats } = get()
  if (!loaded || loaded !== info?.repo || phase !== 'ready' || !assist) return
  const a = assist.assistants.find((item) => item.id === assist.current)
  if (!a) return
  // Deliberately exclude application credentials, provider account data, the
  // live task queue, pending callbacks and re-computable file previews.
  window.api.saveWorkspace({
    version: 1, repo: loaded, view: chatView, input: chatDraft, context: chatWithContext, chat,
    paper: { provider: a.id, agent: assist.agent ?? 'general', model: a.model, effort: a.effort, mode: a.mode },
    drafts: draftChats.map(({ config, number, chat, input, context, started, unread }) =>
      ({ config, number, chat, input, context, started, unread })),
  })
}

/** Persist structural changes immediately. Coalesce token deltas within a
 * turn, with a final flush on a result or window unload. */
export function watchWorkspace(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const flush = () => {
    clearTimeout(timer)
    timer = undefined
    save()
  }
  const unsubscribe = useStore.subscribe((s, before) => {
    if (s.phase !== 'ready') {
      clearTimeout(timer)
      timer = undefined
      loaded = undefined
      return
    }
    if (!loaded) return
    const choice = s.assist?.assistants.find((a) => a.id === s.assist?.current)
    const old = before.assist?.assistants.find((a) => a.id === before.assist?.current)
    const preference = choice?.id === old?.id && (choice?.mode !== old?.mode || choice?.model !== old?.model || choice?.effort !== old?.effort)
    const sameInput = s.chatDraft === before.chatDraft && s.chatWithContext === before.chatWithContext
    if (s.chat === before.chat && sameInput && s.draftChats === before.draftChats &&
        s.chatView === before.chatView && !preference) return
    const streaming = (chat: typeof s.chat) => {
      const item = chat.items.at(-1)
      return item?.kind === 'assistant' && item.streaming
    }
    if (s.chatView === before.chatView && sameInput && !preference &&
        (s.chat !== before.chat ? streaming(s.chat) : s.draftChats.some((r, i) =>
          r.chat !== before.draftChats[i]?.chat && streaming(r.chat)))) {
      timer ??= setTimeout(flush, 200)
    } else flush()
  })
  window.addEventListener('beforeunload', flush)
  return () => {
    unsubscribe()
    window.removeEventListener('beforeunload', flush)
    clearTimeout(timer)
    loaded = undefined
  }
}

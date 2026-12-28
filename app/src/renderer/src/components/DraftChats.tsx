import { createContext, useContext, useLayoutEffect, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { CHAT_LIMIT, type ChatMode, type DraftChatConfig } from '@shared/types'
import { notify } from '../actions'
import { answerDraft, applyDraft, closeDraftChat, focusChat, openDraftChat, providerDefaults, refreshDraft, sendDraft, updateDraft, type DraftChat } from '../draftChats'
import { modesOf, usable } from '../lib/assistants'
import type { ChatItem, ChatState } from '../lib/transcript'
import { chatsCoverPaper, useStore } from '../store'
import { CloseIcon, SendIcon } from './icons'
import { ProviderLogo } from './ProviderLogo'
import { EditDiff } from './EditDiff'
import { CopyButton } from './CopyButton'

const Scope = createContext<{ name: string; row: DraftChat } | null>(null)
export function useDraftScope() { return useContext(Scope) }
export function useDraftAnswer() {
  const scope = useDraftScope()
  return scope ? answerDraft.bind(null, scope.row.config.id) : null
}

/** Follow new output when the board changes size, keeping a reader's scroll position otherwise. */
export function useTranscriptScroll(items: ChatItem[], changes?: DraftChat['changes']) {
  const ref = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const follow = () => {
    const el = ref.current
    if (el && pinned.current) el.scrollTop = el.scrollHeight
  }
  useLayoutEffect(follow, [items, changes])
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const observer = new ResizeObserver(follow)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  const onScroll = () => {
    const el = ref.current
    if (el?.clientHeight) pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60
  }
  return { ref, onScroll }
}

function stateLabel(chat: ChatState, busy = false): string {
  if (chat.items.some((i) => i.kind === 'ask' && i.state === 'waiting')) return 'Needs input'
  if (busy || chat.phase === 'running') return 'Working'
  if (chat.phase === 'starting') return 'Starting'
  const last = chat.items.at(-1)
  if (last?.kind === 'note' && last.tone === 'error') return 'Failed'
  return chat.items.length ? 'Ready' : 'New'
}

type Message = ComponentType<{ item: ChatItem }>

function PrivateChat({ row, Item }: { row: DraftChat; Item: Message }) {
  const status = useStore((s) => s.assist)
  const agents = useStore((s) => s.agents)
  const applying = useStore((s) => s.applyingDraft)
  const active = useStore((s) => s.active)
  const mainBusy = useStore((s) => s.chat.phase === 'running')
  const { config, chat, number, changes, busy } = row
  const { id } = config
  const provider = status?.assistants.find((a) => a.id === config.provider)
  const agent = agents?.agents.find((a) => a.key === config.agent)
  const locked = agent && agent.access !== 'edit'
  const ready = !!status && !!provider && usable(status, provider)
  const modes = modesOf(provider ? { ...provider, model: config.model, mode: config.mode } : null)
  const scroll = useTranscriptScroll(chat.items, changes)
  const [expanded, expand] = useState(false)
  const edit = (patch: Partial<DraftChatConfig>) => updateDraft(id, () => ({ config: { ...config, ...patch } }))
  const canSend = ready && !!row.input.trim() && !busy && !row.scanning && applying !== id
  return (
    <Scope.Provider value={{ name: provider?.name ?? 'Assistant', row }}>
      <div className="dock-page chat private-chat">
        <div className="private-options">
          <ProviderLogo id={config.provider} size={18} />
          <select aria-label="Assistant" title={provider?.name} value={config.provider} disabled={row.started} onChange={(e) => {
            const picked = status?.assistants.find((a) => a.id === e.target.value)
            if (picked) {
              edit(providerDefaults(picked))
              void window.api.chatLook([picked.id]).catch(() => notify('Could not check this assistant.'))
            }
          }}>
            {status?.assistants.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <select className="draft-role" aria-label="Writing agent" title={agent?.name} value={config.agent} disabled={row.started} onChange={(e) => {
            const nextKey = e.target.value
            const nextAgent = agents?.agents.find((a) => a.key === nextKey)
            const preferred = nextAgent?.preferred_assistant
            const preferredProvider = preferred ? status?.assistants.find((a) => a.id === preferred) : undefined
            if (preferredProvider && preferredProvider.id !== config.provider) {
              edit({ agent: nextKey, ...providerDefaults(preferredProvider) })
              void window.api.chatLook([preferredProvider.id]).catch(() => notify('Could not check this assistant.'))
            } else {
              edit({ agent: nextKey })
            }
          }}>
            {agents?.agents.filter((a) => !a.problem && !a.workflow?.length).map((a) => <option key={a.key} value={a.key}>{a.name}</option>)}
          </select>
          {!!provider?.models.length && !row.started && <select aria-label="Model" value={config.model ?? ''} onChange={(e) => edit({ model: e.target.value || null, effort: null })}>
            <option value="">Default model</option>
            {provider.models.map((m) => <option key={m.value} value={m.value}>{m.name}</option>)}
          </select>}
          {row.started && chat.model && <span title={chat.model}>{chat.model}</span>}
        </div>
        <div className="chat-items" {...scroll}>
          {!chat.items.length && <div className="empty chat-empty">
            <p className="reply-start-title">Private draft · Chat {number}</p>
            <p>Changes stay in this private copy until you apply them to the paper.</p>
            {!ready && <p>Set up {provider?.name} in the paper chat or choose a different assistant.</p>}
          </div>}
          {chat.items.map((item) => <Item key={item.id} item={item} />)}
          {busy && chat.items.at(-1)?.kind === 'user' && <div className="chat-note" role="status">Waiting for {provider?.name}…</div>}
          {row.problem && <div className="chat-note error" role="alert">{row.problem}</div>}
          {!!changes.length && !busy && <div className="draft-changes">
            <div className="draft-summary">
              <button className="link" aria-expanded={expanded} onClick={() => expand(!expanded)}>
                {expanded ? 'Hide' : 'Review'} {changes.length} draft {changes.length === 1 ? 'change' : 'changes'}
              </button>
              <button className="link" disabled={row.scanning} onClick={() => void refreshDraft(id)}>Refresh</button>
            </div>
            {expanded && changes.map((change) => <section key={change.path} className="draft-file">
              <EditDiff edit={change} />
              {change.conflict && <p role="alert">The paper changed since this draft was copied. Review both versions and merge manually.</p>}
              <div className="ask-row">
                {!change.deleted && <CopyButton text={change.after} title="Copy the proposed file" />}
                <button className="chip-button" disabled={change.conflict || row.scanning || mainBusy || !!applying} onClick={() => void applyDraft(id, change)}>
                  {change.deleted ? 'Delete from paper' : 'Apply to paper'}
                </button>
              </div>
              {mainBusy && <p>Wait for the paper chat to finish before applying.</p>}
            </section>)}
          </div>}
        </div>
        <div className="chat-box">
          {active && <label className="private-context"><input type="checkbox" checked={row.context}
            onChange={(e) => updateDraft(id, () => ({ context: e.target.checked }))} /><span title={active}>Include editor context · {active.split('/').pop()}</span></label>}
          <textarea aria-label={`Message chat ${number}`} rows={2} placeholder={`Message ${provider?.name ?? 'assistant'}…`} value={row.input}
            onChange={(e) => updateDraft(id, () => ({ input: e.target.value }))}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              if (canSend) void sendDraft(id)
            } }} />
          <div className="chat-send">
            {locked ? <span className="mode-button locked">{agent.access === 'read-only' ? 'Read-only' : 'Propose only'}</span> :
              <select aria-label="Approval mode" className="mode-button" value={modes?.mode ?? 'ask'} disabled={busy}
                title={modes?.choices.find((c) => c.value === modes.mode)?.note}
                onChange={(e) => edit({ mode: e.target.value as ChatMode })}>
                {modes?.choices.map((m) => <option key={m.value} value={m.value} disabled={!!m.off}>{m.title}</option>)}
              </select>}
            <span className="spacer" />
            {busy && <button className="chip-button" onClick={() => void window.api.draftStop(id).catch(() => notify('Could not stop the chat.'))}>Stop</button>}
            <button className="send-message" disabled={!canSend} onClick={() => void sendDraft(id)} aria-label="Send" title="Send (Enter)"><SendIcon /></button>
          </div>
        </div>
      </div>
    </Scope.Provider>
  )
}

function ChatTile({ id, title, status, children }: { id: string; title: string; status: string; children: ReactNode }) {
  const view = useStore((s) => s.chatView)
  const multiple = useStore((s) => s.draftChats.length > 0)
  const applying = useStore((s) => s.applyingDraft === id)
  const [confirm, setConfirm] = useState(false)
  return (
    <section className="chat-tile" data-chat-id={id} aria-label={title} hidden={view !== 'all' && view !== id}>
      {multiple && <div className="tile-title">
        <strong>{title}{id !== 'paper' && <span className="draft-kind"> · Private</span>}</strong>
        <span className="tile-state" data-state={status} role="status">{status}</span>
        <span className="spacer" />
        {view === 'all' && <button className="link" aria-label={`Focus ${title}`} onClick={() => focusChat(id)}>Focus</button>}
        {id !== 'paper' && <button className="icon-button" aria-label={`Close ${title}`} disabled={applying} onClick={() => setConfirm(true)}><CloseIcon /></button>}
      </div>}
      {confirm && <div className="close-draft" role="alert">
        <span>Delete this saved conversation and its private draft? Closing the window keeps both.</span>
        <button className="link" onClick={() => setConfirm(false)}>Keep</button>
        <button className="chip-button" disabled={applying} onClick={() => void closeDraftChat(id)}>Close chat</button>
      </div>}
      {children}
    </section>
  )
}

export function ChatBoard({ children, Item }: { children: ReactNode; Item: Message }) {
  const rows = useStore((s) => s.draftChats)
  const view = useStore((s) => s.chatView)
  const main = useStore((s) => stateLabel(s.chat))
  const saveProblem = useStore((s) => s.chatSaveProblem)
  const wide = useStore(chatsCoverPaper)
  const count = rows.length + 1
  return (
    <>
      {saveProblem && <div className="close-draft" role="alert">Chats aren’t being saved. {saveProblem}</div>}
      {rows.length > 0 && (view !== 'all' || wide || count > 2) && <div className="board-tools">
        {view === 'all' ? <>
          <strong>{count} chats</strong><span className="private-legend">{!saveProblem && 'Saved locally · '}Only the paper chat edits the original directly.</span>
          <span className="spacer" />
          <button className="chip-button" onClick={() => focusChat('paper')}>Back to paper</button>
        </> : <>
          <select aria-label="Choose chat" value={view} onChange={(e) => focusChat(e.target.value)}>
            <option value="paper">Paper · {main}</option>
            {rows.map((r) => <option key={r.config.id} value={r.config.id}>Chat {r.number} · {stateLabel(r.chat, r.busy)}{r.unread ? ' •' : ''}</option>)}
          </select>
          <button className="link" onClick={() => focusChat('all')}>All chats ({count})</button>
        </>}
        <button className="chip-button" disabled={count >= CHAT_LIMIT} onClick={openDraftChat}
          title={count >= CHAT_LIMIT ? 'Close a private chat to free a slot' : 'Start another independent conversation'}>New chat</button>
      </div>}
      <div className="chat-board" data-count={count}>
        <ChatTile id="paper" title="Paper chat" status={main}>{children}</ChatTile>
        {rows.map((row) => <ChatTile key={row.config.id} id={row.config.id} title={`Chat ${row.number}`} status={stateLabel(row.chat, row.busy)}>
          <PrivateChat row={row} Item={Item} />
        </ChatTile>)}
      </div>
    </>
  )
}

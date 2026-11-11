import { setLayout } from '../actions'
import { currentAssistant } from '../lib/assistants'
import { dockTab, useStore } from '../store'
import { ChatPane } from './ChatPane'
import { PreviewPane } from './PreviewPane'
import { ReplyPane } from './ReplyPane'

type Tab = 'paper' | 'reply' | 'chat'

/** The right pane: the rendered paper, the reply to a round of comments, or the chat with the assistant. */
export function Dock() {
  const hasRounds = useStore((s) => s.rounds.length > 0)
  const tab = useStore(dockTab)
  // the chat's tab is named for who is being talked to; what they wait on the author for shows on it, whichever tab is open
  const who = useStore((s) => currentAssistant(s.assist)?.name ?? 'Claude')
  const NAMES: Record<Tab, string> = { paper: 'Paper', reply: 'Reply', chat: who }
  const asking = useStore((s) => s.chat.items.some((item) => item.kind === 'ask' && item.state === 'waiting'))
  const working = useStore((s) => s.chat.phase === 'running')
  const tabs: Tab[] = hasRounds ? ['paper', 'reply', 'chat'] : ['paper', 'chat']
  return (
    <aside className="dock">
      <div className="dock-tabs" role="tablist" aria-label="Right pane">
        {tabs.map((name) => (
          <button key={name} role="tab" aria-selected={tab === name} className={tab === name ? 'on' : ''} onClick={() => setLayout({ dockTab: name })}>
            {NAMES[name]}
            {name === 'chat' && (asking || working) && (
              <span className={'tab-dot' + (asking ? ' asking' : '')} title={asking ? `${who} is waiting for your say` : `${who} is at work`} />
            )}
          </button>
        ))}
      </div>
      {/* the preview and the chat stay loaded behind the other tabs: a render or a reply goes on unseen */}
      <div className="dock-slot" style={{ display: tab === 'paper' ? undefined : 'none' }}>
        <PreviewPane />
      </div>
      {tab === 'reply' && (
        <div className="dock-slot">
          <ReplyPane />
        </div>
      )}
      <div className="dock-slot" style={{ display: tab === 'chat' ? undefined : 'none' }}>
        <ChatPane />
      </div>
    </aside>
  )
}

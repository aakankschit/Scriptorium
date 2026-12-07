import { setLayout } from '../actions'
import { dockTab, hasReplyRounds, useStore } from '../store'
import { PreviewPane } from './PreviewPane'
import { ReplyPane } from './ReplyPane'

type Tab = 'paper' | 'reply'
const NAMES: Record<Tab, string> = { paper: 'Paper', reply: 'Reply' }

/** The pane beside the editor that shows what is being made: the rendered paper, or the reply to a
 * round of comments. The assistant has a pane of its own next to it, so either stays in view while talking. */
export function Dock() {
  const hasRounds = useStore((s) => hasReplyRounds(s.rounds))
  const tab = useStore(dockTab)
  const tabs: Tab[] = hasRounds ? ['paper', 'reply'] : ['paper']
  return (
    <aside className="dock">
      <div className="dock-tabs" role="tablist" aria-label="Paper or reply">
        {tabs.map((name) => (
          <button key={name} role="tab" aria-selected={tab === name} className={tab === name ? 'on' : ''} onClick={() => setLayout({ dockTab: name })}>
            {NAMES[name]}
          </button>
        ))}
      </div>
      {/* the preview stays loaded behind the reply: a render goes on unseen */}
      <div className="dock-slot" style={{ display: tab === 'paper' ? undefined : 'none' }}>
        <PreviewPane />
      </div>
      {tab === 'reply' && (
        <div className="dock-slot">
          <ReplyPane />
        </div>
      )}
    </aside>
  )
}

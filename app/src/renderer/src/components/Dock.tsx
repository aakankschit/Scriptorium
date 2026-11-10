import { setLayout } from '../actions'
import { dockTab, useStore } from '../store'
import { PreviewPane } from './PreviewPane'
import { ReplyPane } from './ReplyPane'

/** The right pane: the rendered paper, or the reply to a round of comments. */
export function Dock() {
  const hasRounds = useStore((s) => s.rounds.length > 0)
  const tab = useStore(dockTab)
  return (
    <aside className="dock">
      {hasRounds && (
        <div className="dock-tabs" role="tablist" aria-label="Right pane">
          <button role="tab" aria-selected={tab === 'paper'} className={tab === 'paper' ? 'on' : ''} onClick={() => setLayout({ dockTab: 'paper' })}>
            Paper
          </button>
          <button role="tab" aria-selected={tab === 'reply'} className={tab === 'reply' ? 'on' : ''} onClick={() => setLayout({ dockTab: 'reply' })}>
            Reply
          </button>
        </div>
      )}
      {/* the preview stays loaded behind the reply, so coming back to it is instant */}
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

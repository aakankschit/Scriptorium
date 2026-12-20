import { useEffect, useState } from 'react'
import { REVIEW_LIMIT } from '@shared/types'
import { currentAssistant, usable } from '../lib/assistants'
import { Markdown } from '../lib/markdown'
import { money, toolName, toolSummary } from '../lib/transcript'
import { live, startReview, stopReview, type ReviewRun } from '../reviewRuns'
import { set, useStore } from '../store'
import { ChevronIcon } from './icons'
import { CopyButton } from './CopyButton'

function RunRow({ run, repeat }: { run: ReviewRun; repeat: () => void }) {
  const [open, setOpen] = useState(false)
  const visible = useStore((s) => s.runsOpen && s.layout.chatOpen)
  useEffect(() => {
    if (visible && open && run.unread) set((s) => ({ reviewRuns: s.reviewRuns.map((r) => r === run ? { ...r, unread: false } : r) }))
  }, [visible, open, run])
  const answers = run.chat.items.filter((i) => i.kind === 'assistant')
  const tools = run.chat.items.filter((i) => i.kind === 'tool')
  const latest = tools.at(-1)
  const notes = run.chat.items.filter((i) => i.kind === 'note')
  return (
    <article className="review-run" data-state={run.status}>
      <div className="run-heading">
        <button className="run-toggle" aria-label={`${run.name}, ${run.status}${run.unread ? ', unread' : ''}`} aria-expanded={open} onClick={() => setOpen(!open)}>
          <ChevronIcon open={open} />
          <span className="run-agent">{run.name}</span>
          <span className="run-status" role="status">{run.unread && <i aria-hidden="true" />}{run.status}</span>
        </button>
        {live(run) && <button className="chip-button" title={`Stop ${run.name} · ${run.prompt}`} onClick={() => void stopReview(run.id)}>Stop</button>}
      </div>
      <button className="run-prompt" aria-expanded={open} onClick={() => setOpen(!open)}>{run.prompt}</button>
      <div className="run-meta">{[run.provider, run.chat.model, run.context,
        run.priced && run.chat.costUsd > 0 && `≈ ${money(run.chat.costUsd)}`].filter(Boolean).join(' · ')}</div>
      {live(run) && latest && <div className="run-meta">{toolName(latest.name)} {toolSummary(latest.name, latest.input)}</div>}
      {open && (
        <div className="run-output">
          {tools.length > 0 && <details>
            <summary>{tools.length} tool {tools.length === 1 ? 'call' : 'calls'}</summary>
            {tools.map((tool) => <div key={tool.id}>{toolName(tool.name)} {toolSummary(tool.name, tool.input)} · {tool.state}</div>)}
          </details>}
          {answers.map((answer) => <Markdown key={answer.id} text={answer.text} />)}
          {notes.map((item) => <div className={'chat-note ' + item.tone} key={item.id}>{item.text}</div>)}
          {!answers.length && !notes.length && <span className="np-hint">{live(run) ? 'Waiting for a response…' : 'No response returned.'}</span>}
          {!live(run) && (
            <div className="run-actions">
              {answers.length > 0 && <CopyButton text={answers.map((a) => a.text).join('\n\n')} title="Copy review text" />}
              <button className="chip-button" onClick={repeat}>Reuse prompt</button>
              <button className="link" onClick={() => set((s) => ({ reviewRuns: s.reviewRuns.filter((r) => r.id !== run.id) }))}>Dismiss</button>
            </div>
          )}
        </div>
      )}
    </article>
  )
}

export function AgentRunsPane() {
  const runs = useStore((s) => s.reviewRuns)
  const list = useStore((s) => s.agents)
  const status = useStore((s) => s.assist)
  const active = useStore((s) => s.active)
  const dirty = useStore((s) => Object.values(s.dirty).some(Boolean))
  const assistant = currentAssistant(status)
  const ready = !!status && !!assistant && usable(status, assistant)
  const agents = list?.agents.filter((a) => !a.problem && !a.workflow?.length) ?? []
  const [key, setKey] = useState('critic')
  const [prompt, setPrompt] = useState('')
  const [include, setInclude] = useState(true)
  const [adding, setAdding] = useState(false)
  const agent = agents.find((a) => a.key === key) ?? agents[0]
  const count = runs.filter(live).length
  const full = count >= REVIEW_LIMIT
  const showForm = adding || !runs.length
  return (
    <section className="agent-runs" aria-label="Agent runs">
      <header className="runs-intro">
        <div className="run-heading">
          <strong>Parallel reviews</strong>
          <span className="spacer" />
          <span className="run-meta" role="status">{count} of {REVIEW_LIMIT} active</span>
        </div>
        <p>Agents read the paper and return suggestions here. Only the main chat can edit.</p>
        {!showForm && <button className="button" disabled={full} onClick={() => setAdding(true)}>New review…</button>}
      </header>
      {showForm && (
        <form className="run-form" onSubmit={(e) => {
          e.preventDefault()
          if (!ready || !agent || !prompt.trim() || full) return
          void startReview(agent, prompt.trim(), include)
          setPrompt('')
          setAdding(false)
        }}>
          <label>Writing agent
            <select className="np-input" aria-label="Review agent" value={agent?.key ?? ''} onChange={(e) => setKey(e.target.value)}>
              {agents.map((a) => <option key={a.key} value={a.key}>{a.name}</option>)}
            </select>
          </label>
          <textarea className="np-input" aria-label="Review task" value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={4} placeholder="What should this agent check?" />
          {active && <label className="run-context">
            <input type="checkbox" checked={include} onChange={(e) => setInclude(e.target.checked)} />
            Include editor context · {active.split('/').pop()}
          </label>}
          {dirty && <span className="np-hint">Starting a review saves your open edits first.</span>}
          <div className="run-actions">
            <span className="run-meta">{assistant?.name} · Read-only</span>
            <span className="spacer" />
            {!!runs.length && <button type="button" className="link" onClick={() => setAdding(false)}>Cancel</button>}
            <button className="button primary" disabled={!ready || !agent || !prompt.trim() || full}>Run review</button>
          </div>
          {!ready && <span className="np-hint"><button type="button" className="link" onClick={() => set({ runsOpen: false })}>Set up an assistant</button> in the main chat to run reviews.</span>}
          {ready && !agent && <span className="np-hint">No writing agents are available for review.</span>}
        </form>
      )}
      {runs.map((run) => <RunRow key={run.id} run={run} repeat={() => {
        setKey(run.agent)
        setPrompt(run.prompt)
        setAdding(true)
        requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.run-form textarea')?.focus())
      }} />)}
    </section>
  )
}

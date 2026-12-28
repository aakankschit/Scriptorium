import { useEffect, useState, useRef, type ReactNode } from 'react'
import { REVIEW_LIMIT } from '@shared/types'
import { addToChatDraft } from '../chat'
import { ProviderLogo } from './ProviderLogo'
import { Markdown } from '../lib/markdown'
import { money, toolName, toolSummary } from '../lib/transcript'
import { live, startReview, stopReview, type ReviewRun } from '../reviewRuns'
import { set, useStore } from '../store'
import { ChevronIcon } from './icons'

function addReviewToChat(run: ReviewRun, answer: string): void {
  const prompt = `Review these suggestions from ${run.name} and make the appropriate edits in the paper.\n\n${run.prompt}\n${answer}`
  addToChatDraft(prompt)
}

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
      <div className="run-meta"><ProviderLogo id={run.providerId} size={13} />{[run.provider, run.chat.model, run.context,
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
              {run.status === 'Complete' && answers.length > 0 && (
                <button className="chip-button" title="Add these suggestions to your message for editing" onClick={() => addReviewToChat(run, answers.map((a) => a.text).join('\n\n'))}>Use in chat</button>
              )}
              <button className="chip-button" onClick={repeat}>Reuse prompt</button>
              <button className="link" onClick={() => set((s) => ({ reviewRuns: s.reviewRuns.filter((r) => r.id !== run.id) }))}>Dismiss</button>
            </div>
          )}
        </div>
      )}
    </article>
  )
}

/** Reviews share the paper chat's composer slot. Keep the paper draft and the
 * independent review prompt separate, including while an approval is pending. */
export function BackgroundReviews({ children }: { children: ReactNode }) {
  const runs = useStore((s) => s.reviewRuns)
  const expanded = useStore((s) => s.runsOpen)
  const list = useStore((s) => s.agents)
  const active = useStore((s) => s.active)
  const dirty = useStore((s) => Object.values(s.dirty).some(Boolean))
  const agents = list?.agents.filter((a) => !a.problem && !a.workflow?.length) ?? []
  const [key, setKey] = useState('critic')
  const [prompt, setPrompt] = useState('')
  const [include, setInclude] = useState(true)
  const [adding, setAdding] = useState(false)
  const agent = agents.find((a) => a.key === key) ?? agents[0]
  const count = runs.filter(live).length
  const full = count >= REVIEW_LIMIT
  const input = useRef<HTMLTextAreaElement>(null)
  const drafting = expanded && adding
  useEffect(() => {
    if (drafting) input.current?.focus()
  }, [drafting])
  const submit = () => {
    if (!agent || !prompt.trim() || full) return
    void startReview(agent, prompt.trim(), include)
    setPrompt('')
    setAdding(false)
  }
  return (
    <>
      <section className="agent-runs" id="background-reviews" aria-label="Background reviews" hidden={!expanded}>
        <header className="runs-intro">
          <div className="run-heading">
            <strong>Read-only reviews</strong>
            <span className="spacer" />
            {!adding && <button className="chip-button" disabled={full || !agent} onClick={() => setAdding(true)}>New review…</button>}
          </div>
          <p>{runs.length ? `${count} of ${REVIEW_LIMIT} active` : 'Get a second opinion while you work. Use the chat below for edits.'}</p>
        </header>
        {runs.map((run) => <RunRow key={run.id} run={run} repeat={() => {
          setKey(run.agent)
          setPrompt(run.prompt)
          setAdding(true)
          input.current?.focus()
        }} />)}
      </section>
      {drafting ? (
        <div className="chat-box review-box">
          <div className="run-heading">
            <select aria-label="Review agent" value={agent?.key ?? ''} onChange={(e) => setKey(e.target.value)}>
              {agents.map((a) => <option key={a.key} value={a.key}>{a.name}</option>)}
            </select>
            <span className="run-meta">Read-only</span>
          </div>
          {active && <label className="run-context">
            <input type="checkbox" checked={include} onChange={(e) => setInclude(e.target.checked)} />
            Include editor context · {active.split('/').pop()}
          </label>}
          {dirty && <span className="np-hint">Starting a review saves your open edits first.</span>}
          <textarea ref={input} aria-label="Review task" value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={2}
            placeholder="What should this agent check?" onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                submit()
              }
              if (e.key === 'Escape') setAdding(false)
            }} />
          <div className="chat-send">
            <button className="link" onClick={() => setAdding(false)}>Back to chat</button>
            <span className="spacer" />
            <button className="chip-button primary" disabled={!agent || !prompt.trim() || full} onClick={submit}>Run review</button>
          </div>
        </div>
      ) : children}
    </>
  )
}

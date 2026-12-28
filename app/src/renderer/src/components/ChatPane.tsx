import { TouchedWarning, TurnCard } from './HistoryParts'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { MODE_TITLES } from '@shared/modes'
import type { AgentInfo, AssistantInfo, ChatAsk, ChatQuestion, ChatStatus } from '@shared/types'
import {
  addToChatDraft,
  answerAsk,
  chooseAgent,
  chooseAssistant,
  clearWorkflow,
  continueWorkflow,
  currentContext,
  loadAgents,
  lookAgain,
  lookAround,
  newChat,
  openAgentsDialog,
  openEdited,
  removeKey,
  resumeChat,
  reviewProposal,
  saveKey,
  sendChat,
  setChatEffort,
  setChatMode,
  setChatModel,
  setClaudeAuth,
  stopChat,
  stopWorkflow,
  warmChat,
} from '../chat'
import { agentAccessLabel, agentAccessNote, assistantHarnessLabel, currentAgent, originLabel } from '../lib/agents'
import { currentAssistant, currentEffort, currentRow, effortName, effortNote, modelRows, modesOf, pickerLabel, setupGuide, standing, usable } from '../lib/assistants'
import { ChatBoard, useDraftScope, useDraftAnswer, useTranscriptScroll } from './DraftChats'
import { focusChat } from '../draftChats'
import { BackgroundReviews } from './BackgroundReviews'
import { editor } from '../editor/controller'
import { live, showRuns } from '../reviewRuns'
import { AgentsDialog } from './AgentsDialog'
import { CopyButton } from './CopyButton'
import { EditDiff } from './EditDiff'
import { SnippetReview } from './SnippetReview'
import { Markdown } from '../lib/markdown'
import { isMac, shortcut, terminalName, thisMachine } from '../lib/platform'
import { when } from '../lib/replyStatus'
import { appliedEdits, contextLabel, money, toolName, toolSummary, type ChatItem } from '../lib/transcript'
import { setLayout, showDock } from '../actions'
import { chatsCoverPaper, set, useStore } from '../store'
import { AssistantIcon, CheckIcon, ChevronIcon, CloseIcon, CodeIcon, DocumentIcon, DownIcon, GearIcon, InsertPromptIcon, NewChatIcon, PenIcon, ReviewIcon, SendIcon, SlidersIcon } from './icons'
import { ProviderLogo } from './ProviderLogo'

/** What the assistant in use is called: "Claude", "ChatGPT". */
function useName(): string {
  const name = useStore((s) => currentAssistant(s.assist)?.name ?? 'Claude')
  return useDraftScope()?.name ?? name
}

// ---------------------------------------------------------------------------
// What the assistant asks
// ---------------------------------------------------------------------------

/** A tool the assistant wants to use: what it would do, and the author's say. */
function ToolAsk({ id, ask }: { id: string; ask: Extract<ChatAsk, { kind: 'tool' }> }) {
  const name = useName()
  const scoped = useDraftAnswer()
  const answer = scoped ?? answerAsk
  const [denying, setDenying] = useState(false)
  const [why, setWhy] = useState('')
  const isEdit = ask.tool === 'Edit' || ask.tool === 'Write'
  const patch = typeof ask.input.diff === 'string' ? ask.input.diff : null
  const command = typeof ask.input.command === 'string' ? ask.input.command : null
  const about = typeof ask.input.description === 'string' ? ask.input.description : null
  const deny = (): void => answer(id, { deny: why }, why.trim() ? `${isEdit ? 'Rejected' : 'Denied'}: ${why.trim()}` : isEdit ? 'Rejected' : 'Denied')
  return (
    <div className="ask" role="group" aria-label={`${name} asks to use ${ask.tool}`}>
      <div className="ask-title">
        {ask.title ??
          (isEdit
            ? ask.tool === 'Write'
              ? `${name} wants to write a file`
              : ask.edits.length > 1
                ? `${name} wants to make these edits`
                : `${name} wants to make this edit`
            : command
              ? `${name} wants to run a command`
              : `${name} wants to use ${toolName(ask.tool)}`)}
      </div>
      {ask.edits.length > 0 || patch ? (
        <>
          {ask.edits.map((edit, index) => (
            <EditDiff key={edit.path} edit={edit} open={scoped ? undefined : () => reviewProposal(id, index)} hint="Show the edit in the editor, where it would land" />
          ))}
          {patch && <pre className="ask-command">{patch.slice(0, 6000)}</pre>}
        </>
      ) : command ? (
        <>
          {about && <div className="ask-about">{about}</div>}
          <pre className="ask-command">{command}</pre>
        </>
      ) : (
        <pre className="ask-command">{JSON.stringify(ask.input, null, 1).slice(0, 1500)}</pre>
      )}
      {!scoped && <TouchedWarning askId={id} />}
      {denying ? (
        <div className="ask-row">
          <input
            autoFocus
            value={why}
            placeholder={`Tell ${name} why, or what to do instead (optional)`}
            onChange={(e) => setWhy(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && deny()}
          />
          <button className="chip-button primary" onClick={deny}>
            {isEdit ? 'Reject' : 'Deny'}
          </button>
          <button className="chip-button" onClick={() => setDenying(false)}>
            Back
          </button>
        </div>
      ) : (
        <div className="ask-row">
          {ask.canOnce === false ? <span className="ask-about">This assistant did not offer a one-time approval.</span> : (
            <button className="chip-button primary" onClick={() => answer(id, { allow: 'once' }, isEdit ? 'Accepted' : 'Allowed once')}>
              {isEdit ? 'Accept' : 'Allow once'}
            </button>
          )}
          {ask.canAlways && !isEdit && (
            <button className="chip-button" title="Do not ask again for this kind of call, until this chat ends" onClick={() => answer(id, { allow: 'always' }, 'Allowed for the rest of this chat')}>
              Always in this chat
            </button>
          )}
          <button className="chip-button" onClick={() => setDenying(true)}>
            {isEdit ? 'Reject…' : 'Deny…'}
          </button>
        </div>
      )}
    </div>
  )
}

/** Questions the assistant puts to the author, each with its choices and room for another answer. */
function QuestionAsk({ id, questions }: { id: string; questions: ChatQuestion[] }) {
  const answer = useDraftAnswer() ?? answerAsk
  const [picked, setPicked] = useState<Record<string, string[]>>({})
  const [other, setOther] = useState<Record<string, string>>({})
  const value = (q: ChatQuestion): string => [...(picked[q.question] ?? []), ...(other[q.question]?.trim() ? [other[q.question].trim()] : [])].join(', ')
  const ready = questions.every((q) => value(q))
  const pick = (q: ChatQuestion, label: string): void => {
    const have = picked[q.question] ?? []
    const next = q.multiSelect ? (have.includes(label) ? have.filter((x) => x !== label) : [...have, label]) : have.includes(label) ? [] : [label]
    setPicked({ ...picked, [q.question]: next })
    if (!q.multiSelect) setOther({ ...other, [q.question]: '' })
  }
  const submit = (): void => {
    const answers = Object.fromEntries(questions.map((q) => [q.question, value(q)]))
    answer(id, { answers }, questions.map((q) => value(q)).join(' · '))
  }
  return (
    <div className="ask" role="group" aria-label="The assistant asks">
      {questions.map((q) => (
        <div key={q.question} className="question">
          <div className="ask-title">
            {q.header && <span className="badge quiet">{q.header}</span>} {q.question}
          </div>
          <div className="options">
            {q.options.map((o) => {
              const on = (picked[q.question] ?? []).includes(o.label)
              return (
                <button key={o.label} className={'option' + (on ? ' on' : '')} aria-pressed={on} onClick={() => pick(q, o.label)}>
                  <span className="option-label">{o.label}</span>
                  {o.description && <span className="option-about">{o.description}</span>}
                </button>
              )
            })}
          </div>
          <input
            className="question-other"
            value={other[q.question] ?? ''}
            placeholder={q.multiSelect ? 'Something else to add' : 'Or say something else'}
            onChange={(e) => {
              setOther({ ...other, [q.question]: e.target.value })
              if (!q.multiSelect && e.target.value) setPicked({ ...picked, [q.question]: [] })
            }}
          />
        </div>
      ))}
      <div className="ask-row">
        <button className="chip-button primary" disabled={!ready} onClick={submit}>
          Answer
        </button>
        <button className="chip-button" onClick={() => answer(id, { deny: 'The author chose not to answer these questions.' }, 'Not answered')}>
          Skip
        </button>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// The chat
// ---------------------------------------------------------------------------

/** A tool the assistant used: one line, opening to what it gave back. */
function ToolLine({ item }: { item: Extract<ChatItem, { kind: 'tool' }> }) {
  const [open, setOpen] = useState(false)
  const summary = toolSummary(item.name, item.input)
  // an edit that was made without asking is shown here, since no card showed it first
  const scope = useDraftScope()
  const applied = useStore((s) => appliedEdits(scope?.row.chat ?? s.chat, item))
  return (
    <div className={'tool ' + item.state}>
      <button className="tool-line" aria-expanded={open} disabled={!item.result} onClick={() => setOpen(!open)}>
        <ChevronIcon open={open} />
        <span className="tool-name">{toolName(item.name)}</span>
        <span className="tool-what">{summary}</span>
        <span className="tool-state">{item.state === 'running' ? '…' : item.state === 'failed' ? 'failed' : ''}</span>
      </button>
      {open && item.result && <pre className="tool-result">{item.result}</pre>}
      {applied.length > 0 && (
        <div className="applied" role="group" aria-label="Changed without asking">
          {applied.map((edit) => (
            <EditDiff key={edit.path} edit={edit} open={scope ? undefined : () => openEdited(edit)} hint="Open the file in the editor" />
          ))}
        </div>
      )}
    </div>
  )
}

function Item({ item, offerEdit = false }: { item: ChatItem; offerEdit?: boolean }) {
  const paper = useStore((s) => currentAssistant(s.assist))
  const draft = useDraftScope()
  const author = draft?.row.config.provider ?? paper?.id
  const name = draft?.name ?? paper?.name ?? 'Assistant'
  switch (item.kind) {
    case 'user':
      return (
        <div className={'said user' + (item.waiting ? ' waiting' : '')}>
          <div className="said-text">{item.text}</div>
          {(item.context || item.waiting) && (
            <div className="said-foot">{[item.context, item.waiting ? `waiting for ${name} to finish` : null].filter(Boolean).join(' · ')}</div>
          )}
        </div>
      )
    case 'assistant':
      return (
        <div className={'said claude' + (item.streaming ? ' streaming' : '')}>
          {author && <div className="reply-author"><ProviderLogo id={author} size={16} />{name}</div>}
          <Markdown text={item.text} codeAction={offerEdit ? (snippet) => <SnippetReview snippet={snippet} /> : undefined} />
        </div>
      )
    case 'tool':
      // its questions are shown as the card they come with, not as a tool it used
      return item.name === 'AskUserQuestion' ? null : <ToolLine item={item} />
    case 'note':
      return (
        <div className={'chat-note ' + item.tone} role={item.tone === 'error' ? 'alert' : 'status'}>
          {item.text}
        </div>
      )
    case 'turn':
      return <TurnCard turn={item.turn} undone={item.undone} />
    case 'ask':
      if (item.state !== 'waiting') {
        const what = item.ask.kind === 'question' ? item.ask.questions.map((q) => q.header || q.question).join(', ') : toolName(item.ask.tool) + ' ' + toolSummary(item.ask.tool, item.ask.input)
        return (
          <div className={'asked ' + item.state}>
            <span className="asked-what">{what}</span>
            <span className="asked-said">{item.state === 'withdrawn' ? 'Not answered: the turn ended' : item.said}</span>
          </div>
        )
      }
      return item.ask.kind === 'question' ? <QuestionAsk id={item.id} questions={item.ask.questions} /> : <ToolAsk id={item.id} ask={item.ask} />
  }
}

function AgentIcon({ agent }: { agent: AgentInfo | null }) {
  if (agent?.qmd_code_only) return <CodeIcon />
  if (agent?.access === 'read-only') return <ReviewIcon />
  if (agent?.access === 'propose-only') return <PenIcon />
  return <AssistantIcon />
}

function StarterPrompts({ agent }: { agent: AgentInfo | null }) {
  const reviewsOpen = useStore((s) => s.runsOpen)
  if (!agent || agent.workflow?.length || reviewsOpen) return null
  const prompts = agent.qmd_code_only ? [
    { Icon: CodeIcon, label: 'Explain this block', text: 'Explain what this code block does and which inputs it needs.' },
    { Icon: ReviewIcon, label: 'Look for bugs', text: 'Check this code for bugs and point out the lines most likely to cause a problem.' },
    { Icon: PenIcon, edits: true, label: 'Simplify the code', text: 'Simplify this code in place while preserving its behavior and outputs.' },
  ] : [
    { Icon: PenIcon, edits: true, label: 'Tighten the writing', text: 'Tighten the wording of this passage while keeping the meaning, citations and numbers intact.' },
    { Icon: ReviewIcon, label: 'Check the argument', text: 'Check the argument in this section. Which claims need stronger evidence?' },
    { Icon: DocumentIcon, label: 'Summarize this section', text: 'Summarize the main findings and limitations of this section in three sentences.' },
  ]
  return (
    <div className="starter-prompts" role="group" aria-label="Suggested prompts">
      {prompts.map(({ Icon, label, text, edits }) => agent.access === 'read-only' && edits ? null : (
        <button key={label} onClick={() => addToChatDraft(text)} title={text}>
          <Icon />{label}<span className="spacer" /><InsertPromptIcon />
        </button>
      ))}
    </div>
  )
}

function Transcript() {
  const items = useStore((s) => s.chat.items)
  const phase = useStore((s) => s.chat.phase)
  const assistant = useStore((s) => currentAssistant(s.assist))
  const name = assistant?.name ?? 'Claude'
  const last = assistant?.last ?? null
  const agent = useStore((s) => currentAgent(s.agents, s.assist?.agent))
  const mode = agent?.access === 'propose-only' ? 'ask' : modesOf(assistant)?.mode ?? 'ask'
  const scroll = useTranscriptScroll(items)
  const waiting = items.length > 0 && phase === 'running' && items[items.length - 1].kind === 'user'
  return (
    <div className="chat-items" {...scroll}>
      {items.length === 0 && (
        <div className="empty chat-empty paper-welcome">
          {assistant && <ProviderLogo id={assistant.id} size={38} />}
          <p className="reply-start-title">
            {agent?.access === 'read-only' ? 'Review your paper' : agent?.qmd_code_only ? 'Work on your code' : 'Work on your paper'}
          </p>
          <p>{agent?.access === 'read-only'
            ? `${agent.name} can review your work and suggest changes.`
            : agent?.qmd_code_only
              ? 'Choose a block, select a few lines or name a script to get started.'
              : 'Select a passage or a code block, or ask a question about your paper.'}</p>
          <StarterPrompts agent={agent} />
          {agent?.access !== 'read-only' && (
            <p className="approval-hint">{mode === 'ask' || (mode === 'auto' && assistant?.id === 'gemini')
              ? 'You’ll review edits before they’re applied.'
              : `${name} can edit files directly. You can undo changes here.`}</p>
          )}
          {last && (
            <button className="button" onClick={() => void resumeChat()}>
              Go on with the last chat ({when(last.at)})
            </button>
          )}
        </div>
      )}
      {items.map((item) => (
        <Item key={item.id} item={item}
          offerEdit={item === items.at(-1) && phase === 'idle' && !!agent && agent.access !== 'read-only'} />
      ))}
      {(waiting || phase === 'starting') && <div className="chat-note info">{phase === 'starting' ? `Starting ${name}…` : `${name} is thinking…`}</div>}
    </div>
  )
}

/** How much the assistant does without asking first: the mode in force, and the ones to choose from. */
function ModeSwitch() {
  const name = useName()
  const a = useStore((s) => currentAssistant(s.assist))
  const access = useStore((s) => s.assist?.agentAccess ?? 'edit')
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const modes = useMemo(() => modesOf(a), [a])
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent): void => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [open])
  if (!modes) return null
  if (access === 'read-only') {
    return (
      <span className="mode-button locked" data-mode="read-only" title={agentAccessNote('read-only')}>
        <span className="mode-dot read-only" aria-hidden />
        Read-only
      </span>
    )
  }
  const effective = access === 'propose-only' ? 'ask' : modes.mode
  return (
    <div className="mode" ref={box} onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}>
      <button
        className="mode-button"
        data-mode={effective}
        aria-haspopup="true"
        aria-expanded={open}
        title={access === 'propose-only' ? agentAccessNote('propose-only') : `What ${name} does without asking you first`}
        onClick={() => setOpen(!open)}
      >
        <span className={'mode-dot ' + effective} aria-hidden />
        {MODE_TITLES[effective]}
        <ChevronIcon open={open} />
      </button>
      {open && (
        <div className="mode-panel" role="radiogroup" aria-label={`What ${name} does without asking`}>
          {access === 'propose-only' && (
            <p className="pick-about">This writing agent is propose-only: every edit waits for your Accept/Reject diff.</p>
          )}
          {modes.choices.map((choice) => {
            const blocked = !!choice.off || (access === 'propose-only' && choice.value !== 'ask')
            return (
              <button
                key={choice.value}
                className={'pick-row' + (choice.value === effective ? ' on' : '')}
                role="radio"
                aria-checked={choice.value === effective}
                disabled={blocked}
                data-mode={choice.value}
                onClick={() => (setChatMode(choice.value), setOpen(false))}
              >
                <span className="pick-mark" aria-hidden />
                <span className="pick-text">
                  <span className="pick-title">{choice.title}</span>
                  <span className="pick-note">{choice.note}</span>
                </span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

function Composer() {
  const name = useName()
  const draft = useStore((s) => s.chatDraft)
  const phase = useStore((s) => s.chat.phase)
  const queued = useStore((s) => s.chatQueue.length)
  // what goes along with the message: read afresh whenever the cursor or the comment in hand changes
  const cursor = useStore((s) => s.cursor)
  const active = useStore((s) => s.active)
  const comment = useStore((s) => s.chatComment ?? s.selectedComment)
  const withContext = useStore((s) => s.chatWithContext)
  const agent = useStore((s) => currentAgent(s.agents, s.assist?.agent))
  const proposal = useStore((s) => s.proposal)
  const context = useMemo(() => currentContext(), [cursor, active, comment, agent, proposal]) // eslint-disable-line react-hooks/exhaustive-deps
  const label = contextLabel(context)
  const cells = proposal ? undefined : context.cells
  const busy = phase === 'running' || phase === 'starting'
  const send = (): void => {
    if (!draft.trim()) return
    void sendChat(draft, withContext ? currentContext() : null)
    set({ chatDraft: '', chatWithContext: true })
  }
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      send()
    }
  }
  return (
    <div className="chat-box">
      {label && withContext && (
        <div className="chat-context" title={label}>
          <div className="context-file">
            <DocumentIcon />
            <span>{cells?.length ? contextLabel({ ...context, cell: null }) : label}</span>
            <button aria-label="Send without this context" onClick={() => set({ chatWithContext: false })}>
              <CloseIcon />
            </button>
          </div>
          {!!cells?.length && (
            <div className="chat-target">
              <CodeIcon />
              <select aria-label="Code block" value={context.cell?.startLine ?? ''}
                title="Go to a code block and include it with your message"
                onChange={(e) => {
                  editor.goto(Number(e.target.value), false)
                  e.currentTarget.closest('.chat-box')?.querySelector('textarea')?.focus()
                }}>
                <option value="" disabled>Code block ({cells.length})</option>
                {cells.map((c) => <option key={c.start} value={c.start}>
                  {c.label ? c.label + ' · ' : ''}{c.lang} · L{c.start}–{c.end}
                </option>)}
              </select>
              <DownIcon />
            </div>
          )}
        </div>
      )}
      <textarea
        value={draft}
        rows={Math.min(8, Math.max(2, draft.split('\n').length))}
        aria-label={`Message ${name}`}
        placeholder={busy ? `${name} is at work. A message sent now waits its turn.`
          : agent?.access === 'read-only' ? 'Ask a question or request a review…'
          : withContext && context.selection ? 'What should change in the selection?'
          : withContext && context.cell ? 'What should change in this code block?'
          : 'Ask a question or describe an edit…'}
        onChange={(e) => set({ chatDraft: e.target.value })}
        onFocus={warmChat}
        onKeyDown={onKey}
      />
      <div className="chat-send">
        <ModeSwitch />
        {queued > 0 && <span className="chat-queued">{queued === 1 ? '1 message waiting' : `${queued} messages waiting`}</span>}
        <span className="spacer" />
        {busy && (
          <button className="chip-button" onClick={stopChat}>
            Stop
          </button>
        )}
        <button className="send-message" disabled={!draft.trim()} onClick={send} title="Send (Enter)" aria-label="Send">
          <SendIcon />
        </button>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Who, on which model, thinking how hard
// ---------------------------------------------------------------------------

/** One assistant in the picker: who it is, what it runs on, and what to do if it is not set up. */
function AssistantRow({ status, a }: { status: ChatStatus; a: AssistantInfo }) {
  const platform = useStore((s) => s.platform)
  const on = status.current === a.id
  const ready = usable(status, a) && a.state !== 'unknown'
  return (
    <button className={'pick-row' + (on ? ' on' : '')} role="radio" aria-checked={on} data-assistant={a.id} onClick={() => void chooseAssistant(a.id)}>
      <ProviderLogo id={a.id} size={22} />
      <span className="pick-text">
        <span className="pick-title">
          {a.name}
          <span className={'pick-state ' + (ready ? 'ready' : a.state === 'unknown' ? 'unknown' : 'off')}>
            {ready ? 'ready' : a.state === 'unknown' && usable(status, a) ? 'not checked yet' : a.state === 'signed-out' ? 'not signed in' : 'not set up'}
          </span>
        </span>
        <span className="pick-note">{standing(status, a, true, platform)}</span>
      </span>
      {on && <CheckIcon />}
    </button>
  )
}

/** The panel behind the picker's button: three choices, each said in a sentence. */
function PickerPanel({ status, close }: { status: ChatStatus; close: () => void }) {
  const a = currentAssistant(status)
  const [older, setOlder] = useState(false)
  const rows = useMemo(() => modelRows(a?.models ?? []), [a?.models])
  const row = currentRow(rows, a?.model ?? null, a?.models)
  const effort = currentEffort(row, a?.effort ?? null)
  // the newest few are what is nearly always wanted; the rest are a click away, unless one of them is in use
  const FEW = 5
  const at = row ? rows.indexOf(row) : 0
  const shown = older || rows.length <= FEW + 1 || at >= FEW ? rows : rows.slice(0, FEW)
  const level = row?.efforts.find((e) => e.value === effort) ?? null
  return (
    <div className="picker-panel" role="dialog" aria-label="Assistant, model and effort" onKeyDown={(e) => e.key === 'Escape' && close()}>
      <section>
        <h4>Provider</h4>
        <div role="radiogroup" aria-label="Assistant">
          {status.assistants.map((x) => (
            <AssistantRow key={x.id} status={status} a={x} />
          ))}
        </div>
        <div className="pick-links">
          <button className="link" onClick={() => void lookAgain()}>
            Check again
          </button>
          <button className="link" onClick={() => (close(), set({ chatSettingsOpen: true }))}>
            Sign-in and keys…
          </button>
        </div>
      </section>
      {a && rows.length > 0 && (
        <section>
          <h4>Model</h4>
          <div role="radiogroup" aria-label="Model">
            {shown.map((r) => (
              <button key={r.value ?? ''} className={'pick-row' + (r === row ? ' on' : '')} role="radio" aria-checked={r === row} onClick={() => setChatModel(r.value)}>
                <span className="pick-mark" aria-hidden />
                <span className="pick-text">
                  <span className="pick-title">{r.title}</span>
                  {r.note && <span className="pick-note">{r.note}</span>}
                </span>
              </button>
            ))}
          </div>
          {shown.length < rows.length && (
            <div className="pick-links">
              <button className="link" onClick={() => setOlder(true)}>
                {rows.length - shown.length} more models
              </button>
            </div>
          )}
        </section>
      )}
      {a && rows.length === 0 && usable(status, a) && (
        <section>
          <h4>Model</h4>
          <p className="pick-about">{a.state === 'unknown' ? `Asking ${a.engine} which models it has…` : `${a.engine} chooses the model.`}</p>
        </section>
      )}
      {row && row.efforts.length > 0 && (
        <section>
          <h4>Effort</h4>
          <p className="pick-about">Higher effort can take longer and use more of your plan.</p>
          <div className="effort" role="radiogroup" aria-label="Effort">
            {/* with no known default, "Auto" is the model's own choice */}
            {!row.defaultEffort && (
              <button role="radio" aria-checked={!effort} className={!effort ? 'on' : ''} onClick={() => setChatEffort(null)}>
                Auto
              </button>
            )}
            {row.efforts.map((e) => (
              <button key={e.value} role="radio" aria-checked={effort === e.value} className={effort === e.value ? 'on' : ''} onClick={() => setChatEffort(e.value)}>
                {effortName(e.value)}
              </button>
            ))}
          </div>
          <p className="pick-note effort-note">
            {level ? effortNote(level) : 'The model’s own setting: it decides how long to think for each request.'}
            {level && row.defaultEffort === level.value ? ' This is the model’s usual setting.' : ''}
          </p>
        </section>
      )}
    </div>
  )
}

/** The button that says who is being talked to, and opens the choices. */
function Picker() {
  const status = useStore((s) => s.assist)
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const label = pickerLabel(status)
  useEffect(() => {
    if (!open) return
    lookAround()
    const away = (e: MouseEvent): void => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [open])
  if (!status) return <span className="dock-status">Assistant</span>
  return (
    <div className="picker" ref={box}>
      <button className="picker-button" aria-haspopup="dialog" aria-expanded={open} title="Choose provider, model and effort" onClick={() => setOpen(!open)}>
        <ProviderLogo id={status.current} size={25} />
        <span className="provider-summary">
          <span className="provider-name"><span className="picker-who assistant-name">{label.who}</span><DownIcon /></span>
          {(label.model || label.effort) && <span className="provider-detail">
            {label.model && <span className="picker-what">{label.model}</span>}
            {label.effort && <span className="picker-what">{label.effort} effort</span>}
          </span>}
        </span>
      </button>
      {open && <PickerPanel status={status} close={() => setOpen(false)} />}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Sign-in
// ---------------------------------------------------------------------------

/** How each assistant signs in. Only Claude's key is ever given to the app; the rest is done in each maker's own program. */
export function ChatSettings() {
  const status = useStore((s) => s.assist)
  const platform = useStore((s) => s.platform)
  const terminal = terminalName(platform)
  const [key, setKey] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const close = (): void => set({ chatSettingsOpen: false })
  const save = async (): Promise<void> => {
    setBusy(true)
    const problem = await saveKey(key)
    setBusy(false)
    if (problem) setError(problem)
    else close()
  }
  const claude = status?.assistants.find((a) => a.id === 'claude')
  const byKey = status?.claudeAuth === 'key'
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="dialog" role="dialog" aria-label="Sign-in and keys" onKeyDown={(e) => e.key === 'Escape' && close()}>
        <header className="dialog-head">
          <span>Sign-in and keys</span>
          <span className="spacer" />
          <button className="icon-button" aria-label="Close" onClick={close}>
            <CloseIcon />
          </button>
        </header>
        <div className="dialog-body">
          <h4 className="dialog-section"><ProviderLogo id="claude" size={17} />Claude</h4>
          <div role="radiogroup" aria-label="How Claude signs in">
            <button className={'pick-row' + (!byKey ? ' on' : '')} role="radio" aria-checked={!byKey} onClick={() => void setClaudeAuth('plan')}>
              <span className="pick-mark" aria-hidden />
              <span className="pick-text">
                <span className="pick-title">Your Claude plan</span>
                <span className="pick-note">
                  Uses the sign-in Claude Code already has on {thisMachine(platform)}, and counts against that plan’s limits. Scriptorium never sees the sign-in.
                  {!byKey && claude?.state === 'ready' && claude.account ? ` Signed in: ${claude.account.replace(/^your /, '')}.` : ''}
                  {!byKey && claude?.state === 'signed-out' ? ` Not signed in: open ${terminal}, run “claude”, and sign in.` : ''}
                </span>
              </span>
            </button>
            <button className={'pick-row' + (byKey ? ' on' : '')} role="radio" aria-checked={byKey} onClick={() => void setClaudeAuth('key')}>
              <span className="pick-mark" aria-hidden />
              <span className="pick-text">
                <span className="pick-title">An Anthropic API key</span>
                <span className="pick-note">
                  Charged to your Anthropic account for what it uses. The key is encrypted with {isMac(platform) ? 'your Mac’s Keychain' : 'your operating system’s secure storage'}, kept on this computer only,
                  and given to Claude’s own process and to nothing else.
                </span>
              </span>
            </button>
          </div>
          {byKey && (
            <>
              {status?.key.present && (
                <div className="access-row">
                  <span>A key ending in {status.key.hint} is saved.</span>
                  <button className="link" onClick={() => void removeKey()}>
                    Remove it
                  </button>
                </div>
              )}
              <label className="field-label" htmlFor="claude-key">
                {status?.key.present ? 'Replace it with another key' : 'API key'} (made at{' '}
                <a href="https://console.anthropic.com/settings/keys" onClick={(e) => (e.preventDefault(), window.open('https://console.anthropic.com/settings/keys'))}>
                  console.anthropic.com
                </a>
                )
              </label>
              <input
                id="claude-key"
                className="key-input"
                type="password"
                autoFocus
                autoComplete="off"
                spellCheck={false}
                value={key}
                placeholder="sk-ant-…"
                onChange={(e) => (setKey(e.target.value), setError(null))}
                onKeyDown={(e) => e.key === 'Enter' && key.trim() && void save()}
              />
              {error && (
                <p className="dialog-error" role="alert">
                  {error}
                </p>
              )}
            </>
          )}
          <h4 className="dialog-section">Other providers</h4>
          <p className="dialog-text">
            ChatGPT, Gemini and local models sign in inside their own programs, in {terminal}, and Scriptorium only starts those programs:
          </p>
          <ul className="dialog-list provider-list">
            {status?.assistants
              .filter((a) => a.id !== 'claude')
              .map((a) => (
                <li key={a.id}>
                  <ProviderLogo id={a.id} size={17} /><b>{a.name}</b> · {standing(status, a, false, platform)}
                  <AssistantSetup assistant={a} />
                </li>
              ))}
          </ul>
        </div>
        <footer className="dialog-foot">
          <button className="button" onClick={() => void lookAgain()}>
            Check again
          </button>
          <span className="spacer" />
          <button className="button" onClick={close}>
            {byKey && key ? 'Cancel' : 'Done'}
          </button>
          {byKey && (
            <button className="button primary" disabled={busy || !key.trim()} onClick={() => void save()}>
              Save the key
            </button>
          )}
        </footer>
      </div>
    </div>
  )
}

function AssistantSetup({ assistant }: { assistant: AssistantInfo }) {
  const platform = useStore((s) => s.platform)
  const guide = setupGuide(assistant.id, platform)
  const commands = [
    assistant.state === 'missing' ? guide.install : undefined,
    assistant.state === 'missing' || assistant.state === 'signed-out' ? guide.login : undefined,
  ]
  return (
    <div className="assistant-setup">
      <a href={guide.url} onClick={(e) => (e.preventDefault(), window.open(guide.url))}>{guide.siteLabel}</a>
      {commands.map((command) => command && (
        <div className="copy-command" key={command}>
          <code>{command}</code>
          <CopyButton text={command} />
        </div>
      ))}
      {assistant.state === 'missing' && guide.note && <p>{guide.note}</p>}
    </div>
  )
}

/** In place of the chat, when the assistant chosen cannot be talked to yet: what is missing, and the ways on. */
function NotReady({ status, a }: { status: ChatStatus; a: AssistantInfo }) {
  const platform = useStore((s) => s.platform)
  const needsKey = a.id === 'claude' && status.claudeAuth === 'key'
  return (
    <div className="empty start-card">
      <ProviderLogo id={a.id} size={38} />
      <p className="reply-start-title">{needsKey ? 'Claude needs your Anthropic API key.' : `${a.name} is not set up on ${thisMachine(platform)} yet.`}</p>
      <p>{needsKey ? 'It runs in this window on your own key, charged to your Anthropic account for what it uses. The key stays on this computer.' : standing(status, a, false, platform)}</p>
      {needsKey ? (
        <>
          <button className="button primary" onClick={() => set({ chatSettingsOpen: true })}>
            Add the API key
          </button>
          <button className="button" onClick={() => void setClaudeAuth('plan')}>
            Use my Claude plan instead
          </button>
        </>
      ) : (
        <>
          <AssistantSetup assistant={a} />
          <button className="button primary" onClick={() => void lookAgain()}>
            Check again
          </button>
        </>
      )}
    </div>
  )
}

/** The Scriptorium writing agent picker: choose role/rules independently of which model runs it. */
function AgentPicker() {
  const multiple = useStore((s) => s.draftChats.length > 0)
  const list = useStore((s) => s.agents)
  const workflow = useStore((s) => s.workflow)
  const busy = useStore((s) => s.chat.phase === 'running' || !!s.chatQueue.length || s.workflow?.status === 'running')
  const assistAgent = useStore((s) => s.assist?.agent ?? 'general')
  const activeKey = workflow?.agentKey ?? assistAgent
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const active = currentAgent(list, activeKey)
  useEffect(() => {
    if (!open) return
    void loadAgents()
    const away = (e: MouseEvent): void => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [open])
  if (!list || list.agents.length === 0) return null
  return (
    <div className="chat-agent-bar">
      <div className="picker" ref={box}>
        <button
          className="agent-picker-button"
          aria-haspopup="dialog"
          aria-expanded={open}
          title="Choose a writing or coding agent for this chat"
          onClick={() => setOpen(!open)}
        >
          <AgentIcon agent={active} />
          <span className="picker-who">{active?.name ?? activeKey}</span>
          <DownIcon />
        </button>
        {open && (
          <div className="picker-panel" role="dialog" aria-label="Writing agent" onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}>
            <section>
              <h4>Scriptorium agent</h4>
              <p className="pick-about">{busy ? 'Finish or stop this request before switching agents.' : 'Change roles in this chat. An agent with a different default assistant starts a new conversation.'}</p>
              <div role="radiogroup" aria-label="Writing agent">
                {list.agents.map((agent) => {
                  const on = agent.key === (active?.key ?? activeKey)
                  const harness = assistantHarnessLabel(agent.preferred_assistant)
                  return (
                    <button
                      key={agent.key}
                      className={'pick-row' + (on ? ' on' : '')}
                      role="radio"
                      aria-checked={on}
                      disabled={busy || !!agent.problem}
                      data-agent={agent.key}
                      onClick={() => (void chooseAgent(agent.key), setOpen(false))}
                    >
                      <AgentIcon agent={agent} />
                      <span className="pick-text">
                        <span className="pick-title">
                          {agent.name}
                          {agent.preferred_assistant && <span className="pick-state"><ProviderLogo id={agent.preferred_assistant} size={13} />{harness}</span>}
                          {agent.qmd_code_only && <span className="pick-state unknown">code blocks only</span>}
                          {agent.workflow?.length ? <span className="agent-badge workflow">{agent.workflow.length}-stage</span> : null}
                          {agent.access !== 'edit' && <span className={'agent-badge ' + agent.access}>{agentAccessLabel(agent.access)}</span>}
                          {agent.origin !== 'shipped' && <span className="pick-state unknown">{originLabel(agent.origin)}</span>}
                        </span>
                        <span className={'pick-note' + (agent.problem ? ' wrong' : '')}>{agent.problem ?? agent.description}</span>
                      </span>
                      {on && <CheckIcon />}
                    </button>
                  )
                })}
              </div>
              <div className="pick-links">
                <button className="link" onClick={() => (setOpen(false), openAgentsDialog())}>
                  Manage agents &amp; rules…
                </button>
              </div>
            </section>
          </div>
        )}
      </div>
      {active && active.access !== 'edit' && (
        <span className={'agent-badge ' + active.access} title={agentAccessNote(active.access)}>
          {agentAccessLabel(active.access)}
        </span>
      )}
      <button className="icon-button agent-manage-link" aria-label="Manage agents and rules" title="Manage agents and rules" onClick={openAgentsDialog}>
        <SlidersIcon />
      </button>
      <span className="spacer" />
      {!multiple && <ReviewToggle />}
    </div>
  )
}

/** Progress stepper and approval gate for a multi-step writing workflow. */
function WorkflowBar() {
  const wf = useStore((s) => s.workflow)
  if (!wf) return null
  const next = wf.stages[wf.index + 1]
  return (
    <div className="workflow-bar" role="region" aria-label={`Workflow: ${wf.agentName}`}>
      <div className="workflow-steps">
        {wf.stages.map((stage, i) => {
          const state = wf.status === 'done' || i < wf.index ? 'done' : i === wf.index ? wf.status : 'pending'
          return (
            <span key={stage.id} className={'workflow-step ' + state}>
              {state === 'done' ? '✓' : `${i + 1}.`} {stage.title}
            </span>
          )
        })}
      </div>
      {wf.status === 'waiting' && next && (
        <div className="workflow-actions">
          <button className="chip-button primary" onClick={() => void continueWorkflow()}>
            Continue to {next.title}
          </button>
          <button className="chip-button" onClick={() => void stopWorkflow()}>
            Stop workflow
          </button>
          <span className="workflow-hint">Or type below to revise this stage.</span>
        </div>
      )}
      {wf.status === 'running' && (
        <div className="workflow-actions">
          <span className="workflow-hint">Running stage {wf.index + 1} of {wf.stages.length}…</span>
          <span className="spacer" />
          <button className="chip-button" onClick={() => void stopWorkflow()}>
            Stop workflow
          </button>
        </div>
      )}
      {(wf.status === 'done' || wf.status === 'stopped') && (
        <div className="workflow-actions">
          <span className="workflow-hint">{wf.status === 'done' ? 'Workflow finished.' : 'Workflow stopped.'}</span>
          <span className="spacer" />
          <button className="link" onClick={clearWorkflow}>
            Dismiss
          </button>
        </div>
      )}
    </div>
  )
}

export function ChatPane() {
  const paper = useStore((s) => s.info?.repo)
  const status = useStore((s) => s.assist)
  const cost = useStore((s) => s.chat.costUsd)
  const turn = useStore((s) => s.chat.turnUsd)
  const hasItems = useStore((s) => s.chat.items.length > 0)
  const multiple = useStore((s) => s.draftChats.length > 0)
  const settingsOpen = useStore((s) => s.chatSettingsOpen)
  const agentsDialogOpen = useStore((s) => s.agentsDialogOpen)
  const shown = useStore((s) => s.layout.chatOpen)
  const a = currentAssistant(status)
  // money is counted only where it is spent by the call: a chat on a plan has no price of its own
  const priced = status?.current === 'claude' && status.claudeAuth === 'key'
  const ready = !!status && !!a && usable(status, a)
  // seeing the chat is reason enough to find out who is signed in and what models there are
  useEffect(() => {
    if (shown && ready) warmChat()
  }, [shown, ready, status?.current, status?.claudeAuth, status?.agent])
  return (
    <section className="dock-page chat" aria-label={a?.name ?? 'Assistant'}>
      <div className={multiple ? 'dock-bar' : 'dock-bar assistant-head'}>
        <Picker />
        {!multiple && <ChatActivity />}
        {priced && (
          <span
            className="dock-status chat-cost"
            title={`What this chat has cost so far, as Claude Code estimates it${turn !== null && cost > 0 ? ` (the last turn: ${money(turn)})` : ''}. Your Anthropic account has the billed amount.`}
          >
            {hasItems || cost > 0 ? `${money(cost)} this chat` : ''}
          </span>
        )}
        <span className="spacer" />
        {!multiple && (
          <button className="icon-button" title="New chat" aria-label="New chat" onClick={() => void newChat()}>
            <NewChatIcon />
          </button>
        )}
        <button className="icon-button" title="Sign-in and keys" aria-label="Sign-in and keys" onClick={() => set({ chatSettingsOpen: true })}>
          <GearIcon />
        </button>
        {!multiple && <HideAssistant />}
      </div>
      <AgentPicker />
      {status && a && !ready ? (
        <>
          {hasItems && <Transcript />}
          <NotReady status={status} a={a} />
        </>
      ) : (
        <>
          <Transcript />
          <WorkflowBar />
          <BackgroundReviews key={paper}><Composer /></BackgroundReviews>
        </>
      )}
      {settingsOpen && <ChatSettings />}
      {agentsDialogOpen && <AgentsDialog />}
    </section>
  )
}

function ChatActivity() {
  const asking = useStore((s) => s.chat.items.some((item) => item.kind === 'ask' && item.state === 'waiting'))
  const working = useStore((s) => s.chat.phase === 'running')
  if (!working && !asking) return null
  return <span className={'tab-dot' + (asking ? ' asking' : '')} role="status" aria-label={asking ? 'Needs input' : 'Working'} title={asking ? 'Waiting for your input' : 'Working'} />
}

function HideAssistant() {
  const platform = useStore((s) => s.platform)
  return (
    <button className="icon-button" title={`Hide the assistant (${shortcut('assistant', platform)})`} aria-label="Hide the assistant" onClick={() => setLayout({ chatOpen: false })}>
      <CloseIcon />
    </button>
  )
}

function ReviewToggle() {
  const runsOpen = useStore((s) => s.runsOpen)
  const status = useStore((s) => s.assist)
  const a = currentAssistant(status)
  const running = useStore((s) => s.reviewRuns.filter(live).length)
  const unread = useStore((s) => s.reviewRuns.filter((r) => r.unread).length)
  if (!status || !a || !usable(status, a)) return null
  return (
    <button className="review-toggle" aria-expanded={runsOpen} aria-controls="background-reviews"
      title="Read-only reviews in the background" onClick={() => runsOpen ? set({ runsOpen: false }) : showRuns()}>
      <ChevronIcon open={runsOpen} />Reviews{running > 0 && <span className="run-count">{running} active</span>}
      {unread > 0 && <span className="run-unread" title={`${unread} unread`}>{unread}</span>}
    </button>
  )
}

export function AssistantPane() {
  const grid = useStore((s) => s.chatView === 'all' && s.layout.chatOpen)
  const wide = useStore(chatsCoverPaper)
  const extra = useStore((s) => s.draftChats.length)
  const stacked = grid && extra === 1 && !wide
  const activity = useStore((s) => s.draftChats.filter((r) => r.busy || r.unread).length)
  return (
    <aside className={['dock assistant', grid && 'chat-grid', stacked && 'chat-stack', wide && 'chat-wide',
      grid && extra > 1 && 'chat-multi'].filter(Boolean).join(' ')} aria-label="Assistant">
      {extra > 0 && (
        <div className="assistant-head">
          {stacked && <strong>2 chats</strong>}
          {grid && extra > 1 ? (
            <button className="link" onClick={() => showDock('paper')}>Show preview</button>
          ) : grid && extra === 1 ? (
            <button className="link" aria-label={wide ? 'Dock both chats' : 'Expand both chats'}
              onClick={() => set({ expandPair: !wide })}>
              {wide ? 'Dock chats' : 'Expand'}
            </button>
          ) : (
            <button className="link" onClick={() => focusChat('all')} aria-label="Show all chats">
              Chats {activity > 0 && !grid && <span className="run-unread">{activity}</span>}
            </button>
          )}
          <ChatActivity />
          <span className="spacer" />
          <ReviewToggle />
          {stacked && (
            <button className="icon-button" title="New chat" aria-label="New chat" onClick={newChat}><NewChatIcon /></button>
          )}
          <HideAssistant />
        </div>
      )}
      <div className="dock-slot"><ChatBoard Item={Item}><ChatPane /></ChatBoard></div>
    </aside>
  )
}

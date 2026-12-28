/** The assistant in the window: choosing who it is, sending it messages, answering
 * what it asks, and doing for it what its `app` tools ask of the window. */

import type { AppToolName, AssistantId, AssistantInfo, ChatAbout, ChatAnswer, ChatEvent, ChatMode, ChatStatus, CheckReport, ClaudeAuth, CompiledAgent, EditPreview, TurnDone } from '@shared/types'
import { notify, openFile, requestRender, saveAll, setLayout } from './actions'
import { editor } from './editor/controller'
import { assistantMayRead, contextComment, NOT_FOR_ASSISTANTS } from './lib/issues'
import { agentAccessLabel, currentAgent } from './lib/agents'
import { qmdContext } from './lib/qmdCells'
import { currentAssistant, currentEffort, currentRow, messageFor, modelRows, usable } from './lib/assistants'
import { diffLines } from './lib/diff'
import { addUser, answered, applyEvent, contextLabel, EMPTY_CHAT, withContext, withPast, type ChatContext, type ChatState } from './lib/transcript'
import { fixChecksPrompt, stagePrompt, startWorkflowRun, type WorkflowRun } from './lib/workflow'
import { checkTouched, checkTurnTouched, refreshHistory } from './history'
import { draftEvent, openDraftChat } from './draftChats'
import { recoverChat } from './lib/chatRecovery'
import { watchWorkspace } from './chatWorkspace'
import { updateRun } from './reviewRuns'
import { commentDisplay, loadReviews, navigateToComment } from './reviews'
import { allFiles, get, set } from './store'
import { unwrapped } from './lib/errors'

const api = window.api

function message(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e)
  return unwrapped(text)
}

function chat(change: (chat: ChatState) => ChatState): void {
  set((s) => ({ chat: change(s.chat) }))
}

// ---------------------------------------------------------------------------
// Starting up, and who to talk to
// ---------------------------------------------------------------------------

/** Load the writing agents and rulesets available for the open paper. */
export async function loadAgents(): Promise<void> {
  try {
    set({ agents: await api.agentList() })
  } catch {
    // older or mock backends without agent.list keep null cleanly
  }
}

/** Change roles in the same conversation. The provider process must still restart
 * with the new instructions and permissions. Never send history to another provider. */
export async function chooseAgent(key: string): Promise<void> {
  const { chat, chatQueue, workflow, assist: previous } = get()
  if ((previous?.agent ?? 'general') === key && !workflow) return
  if (chat.phase === 'running' || chatQueue.length || workflow?.status === 'running' ||
      chat.items.some((i) => i.kind === 'ask' && i.state === 'waiting')) {
    return notify('Finish or stop the current request before changing agents.', 'info')
  }
  try {
    const assist = await api.chatChooseAgent(key, true)
    const switched = previous?.current !== assist.current
    const keep = !switched && chat.items.some((i) => i.kind === 'user')
    const name = currentAgent(get().agents, key)?.name ?? key
    // Tool and approval IDs start from zero in each new process.
    const next = keep ? applyEvent({ ...recoverChat(get().chat, '').chat, sessionId: null, costUsd: 0, turnUsd: null },
      { type: 'note', text: 'Switched to ' + name + '.' }) : EMPTY_CHAT
    set({ assist, chat: next, chatQueue: [], ...(!keep && { turnChecks: {} }), workflow: null, runsOpen: false })
    if (switched) void api.chatLook([assist.current]).catch(() => {})
    warmChat()
  } catch (e) {
    notify('The agent could not be changed: ' + message(e))
  }
}

export function openAgentsDialog(): void {
  set({ agentsDialogOpen: true })
  void loadAgents()
}

export function closeAgentsDialog(): void {
  set({ agentsDialogOpen: false })
}

export async function saveCustomAgent(params: { key: string; scope: 'personal' | 'paper'; from_key?: string; content?: string; replace?: boolean }): Promise<string | null> {
  try {
    await api.agentSave(params)
    await loadAgents()
    return null
  } catch (e) {
    return message(e)
  }
}

export async function removeCustomAgent(key: string, scope: 'personal' | 'paper'): Promise<string | null> {
  try {
    await api.agentRemove(key, scope)
    await loadAgents()
    return null
  } catch (e) {
    return message(e)
  }
}

export async function saveCustomRule(params: { key: string; scope: 'personal' | 'paper'; content?: string; replace?: boolean }): Promise<string | null> {
  try {
    await api.agentRuleSave(params)
    await loadAgents()
    return null
  } catch (e) {
    return message(e)
  }
}

export async function removeCustomRule(key: string, scope: 'personal' | 'paper'): Promise<string | null> {
  try {
    await api.agentRuleRemove(key, scope)
    await loadAgents()
    return null
  } catch (e) {
    return message(e)
  }
}

export async function previewCompiledAgent(key: string, compact = false): Promise<{ compiled?: CompiledAgent; error?: string }> {
  try {
    return { compiled: await api.agentCompile(key, compact) }
  } catch (e) {
    return { error: message(e) }
  }
}

/** The assistant in use, if the main process has said who there is. */
function assistant(): AssistantInfo | null {
  return currentAssistant(get().assist)
}

/** Whether a chat can be started now with the assistant chosen. */
function canChat(): boolean {
  const status = get().assist
  const a = assistant()
  return !!status && !!a && usable(status, a)
}

/** Listen to the main process for the chat's events and for the assistant's calls on the window. */
export function listenToChat(): (() => void)[] {
  return [
    watchWorkspace(),
    api.onWorkspaceError((repo, problem) => {
      if (get().info?.repo === repo) set({ chatSaveProblem: problem })
    }),
    api.onChatEvent(onEvent),
    api.onDraftEvent((id, event) => {
      draftEvent(id, event)
      if (event.type === 'turn') afterPaperChange(event.turn)
    }),
    api.onReviewEvent(updateRun),
    // who is signed in, which models there are: learned as assistants are looked at and started
    api.onChatStatus((assist) => set({ assist })),
    api.onChatTool((id, name, args) => void onTool(id, name, args)),
    // the author went back to the file itself (chose a tab, closed it): the proposal is no longer on show
    editor.onProposal((path) => {
      if (!path && get().proposal) set({ proposal: null })
    }),
  ]
}

/** The author is about to write to the assistant: have its process ready, which also shows who is signed in
 * and which models there are. Nothing is sent to anyone by this. */
export function warmChat(): void {
  if (get().chat.phase !== 'off' || !canChat()) return
  // Opening the paper restores local history. Reconnect on the next message.
  if (get().chat.items.some((item) => item.kind === 'user')) return
  // one that already failed to start is not tried again behind the author's back: "Check again" does that
  if (get().chat.items.some((item) => item.kind === 'note' && item.tone === 'error')) return
  api.chatStart().catch((e) => chat((c) => applyEvent(c, { type: 'phase', phase: 'off', error: message(e) })))
}

/** Talk to another assistant. A chat is with one of them: the one under way ends. */
export async function chooseAssistant(id: AssistantId): Promise<void> {
  if (get().assist?.current === id) return
  endProposal()
  set({ assist: await api.chatChoose(id), chat: EMPTY_CHAT, chatQueue: [], turnChecks: {}, workflow: null })
  void api.chatLook([id]).catch(() => {})
  warmChat()
}

/** Look again at who is installed and signed in (after the author has set something up in Terminal). */
export async function lookAgain(): Promise<void> {
  // what went wrong before is cleared, so the assistant in use is started afresh
  if (get().chat.phase === 'off') set((s) => ({ chat: { ...s.chat, items: s.chat.items.filter((item) => !(item.kind === 'note' && item.tone === 'error')) } }))
  await api.chatLook().catch(() => {})
  warmChat()
}

/** Look at every assistant (the picker is opening), and have the one in use started so its models are listed. */
export function lookAround(): void {
  void api.chatLook().catch(() => {})
  warmChat()
}

function signedIn(assist: ChatStatus): void {
  if (assist.current !== 'claude') return set({ assist })
  const { chat, chatDraft } = get()
  const restored = chat.items.some((i) => i.kind === 'user')
    ? recoverChat(chat, chatDraft)
    : { chat: EMPTY_CHAT, input: chatDraft }
  set({ assist, chat: restored.chat, chatDraft: restored.input, chatQueue: [] })
}

export async function setClaudeAuth(auth: ClaudeAuth): Promise<void> {
  if (get().assist?.claudeAuth === auth) return
  signedIn(await api.chatClaudeAuth(auth))
  warmChat()
}

/** Change what the assistant in use is set to, in what the window shows, ahead of the main process saying so. */
function choose(change: { model?: string | null; effort?: string | null; mode?: ChatMode | null }): void {
  set((s) => (s.assist ? { assist: { ...s.assist, assistants: s.assist.assistants.map((a) => (a.id === s.assist!.current ? { ...a, ...change } : a)) } } : {}))
}

/** The model from the next message on; null leaves it to the assistant. */
export function setChatModel(model: string | null): void {
  const a = assistant()
  if (!a) return
  // an effort the new model does not offer goes back to that model's own
  const row = currentRow(modelRows(a.models), model, a.models)
  if (a.effort && currentEffort(row, a.effort) !== a.effort) setChatEffort(null)
  choose({ model })
  // a local chat is with one model from its first word
  if (a.id === 'local' && get().chat.items.length) set({ chat: EMPTY_CHAT, chatQueue: [] })
  api.chatModel(model).catch((e) => notify('The model could not be changed: ' + message(e)))
}

/** How hard it thinks, from the next message on; null leaves it to the model. */
export function setChatEffort(effort: string | null): void {
  choose({ effort })
  api.chatEffort(effort).catch((e) => notify('The effort could not be changed: ' + message(e)))
}

/** How much the assistant does unasked, from now on: an ask already waiting still waits for its answer. */
export function setChatMode(mode: ChatMode): void {
  choose({ mode })
  api.chatMode(mode).catch((e) => notify('The mode could not be changed: ' + message(e)))
}

// ---------------------------------------------------------------------------
// Edits shown where they would land
// ---------------------------------------------------------------------------

/** Show an edit the assistant is asking to make where it would land: the file as it would read, the changes marked. */
async function showProposal(askId: string, edit: EditPreview): Promise<void> {
  if (!allFiles(get().info).includes(edit.path)) return // not one of the paper's sources: the card's diff is all there is
  await openFile(edit.path, undefined, true)
  const waiting = get().chat.items.some((item) => item.kind === 'ask' && item.id === askId && item.state === 'waiting')
  if (!waiting || !editor.has(edit.path)) return
  const first = diffLines(edit.before, edit.after)[0]?.lines.find((line) => line.kind !== 'same')?.no
  editor.showProposal(edit.path, edit.before, edit.after, first)
  set({ proposal: { askId, path: edit.path } })
}

/** The proposed edit was decided, or is no longer on offer: the editor shows the file again. */
function endProposal(askId?: string): void {
  const showing = get().proposal
  if (!showing || (askId && showing.askId !== askId)) return
  set({ proposal: null })
  editor.endProposal()
}

/** Look at a waiting edit in the editor (again, after having gone back to the file; or another file of the same change). */
export function reviewProposal(askId: string, index = 0): void {
  const item = get().chat.items.find((x) => x.kind === 'ask' && x.id === askId)
  const edit = item?.kind === 'ask' && item.state === 'waiting' && item.ask.kind === 'tool' ? item.ask.edits[index] : undefined
  if (edit && item?.kind === 'ask' && item.ask.kind === 'tool' && item.ask.canOnce !== false) {
    showChat()
    void showProposal(askId, edit)
  }
}

export function hideProposal(): void {
  endProposal()
}

/** Show a file the assistant changed without asking, if it is one of the paper's sources. */
export function openEdited(edit: EditPreview): void {
  if (allFiles(get().info).includes(edit.path)) {
    showChat()
    void openFile(edit.path)
  }
}

async function runTurnChecks(turn: TurnDone): Promise<void> {
  const s = get()
  const activeKey = s.assist?.agent ?? 'general'
  const agent = currentAgent(s.agents, activeKey)
  if (!agent?.checks.length) return
  const checkFiles = turn.files
    .filter((f) => f.state !== 'deleted' && (f.path.endsWith('.qmd') || f.path.endsWith('.py')))
    .map((f) => f.path)
  if (!checkFiles.length) return
  try {
    const report = await api.backendCall<CheckReport>('check.run', { files: checkFiles, checks: agent.checks, agent: agent.key })
    set((prev) => ({ turnChecks: { ...prev.turnChecks, [turn.turn]: report } }))
  } catch {
    // older or mock backends without check.run skip quietly
  }
}

export function askToFixChecks(report: CheckReport): void {
  if (report.findings.length === 0) return
  void sendChat(fixChecksPrompt(report), null, null)
}

function lastAssistantReply(): string {
  const items = get().chat.items
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]
    if (item.kind === 'assistant' && item.text.trim()) return item.text.trim()
  }
  return ''
}

let workflowSwitching = false

async function dispatchWorkflowStage(run: WorkflowRun, context: ChatContext | null): Promise<void> {
  const stage = run.stages[run.index]
  if (!stage) return
  let nextRun = run
  if (stage.checks?.length) {
    try {
      const files = run.editedFiles.length ? run.editedFiles : undefined
      const report = await api.backendCall<CheckReport>('check.run', {
        ...(files ? { files } : {}),
        checks: stage.checks,
        agent: stage.agent ?? run.agentKey,
      })
      nextRun = { ...run, checkReport: report }
    } catch {
      // checks unavailable; proceed with stage prompt
    }
  }
  set({ workflow: nextRun })

  const stageAgentKey = stage.agent ?? run.agentKey
  const stageAgent = currentAgent(get().agents, stageAgentKey)
  workflowSwitching = true
  try {
    const status = await api.chatChooseAgent(stageAgentKey, false)
    set({ assist: status })
  } finally {
    workflowSwitching = false
  }

  const badge = stageAgent ? `${stageAgent.name}${stageAgent.access !== 'edit' ? ` · ${agentAccessLabel(stageAgent.access)}` : ''}` : stageAgentKey
  chat((c) => applyEvent(c, { type: 'note', text: `Stage ${nextRun.index + 1}/${nextRun.stages.length}: ${stage.title} (${badge})` }))
  const prompt = stagePrompt(nextRun)
  const full = withContext(prompt, context)
  await deliver(full, { comment: null, prompt: `${stage.title}: ${nextRun.goal}` })
}

export async function continueWorkflow(): Promise<void> {
  const wf = get().workflow
  if (!wf || wf.status !== 'waiting') return
  const nextIndex = wf.index + 1
  if (nextIndex >= wf.stages.length) {
    set({ workflow: { ...wf, status: 'done' } })
    return
  }
  const nextRun: WorkflowRun = { ...wf, index: nextIndex, status: 'running', checkReport: null }
  set({ workflow: nextRun })
  await dispatchWorkflowStage(nextRun, currentContext())
}

export async function stopWorkflow(): Promise<void> {
  const wf = get().workflow
  if (!wf) return
  stopChat()
  set({ workflow: { ...wf, status: 'stopped' } })
  try {
    set({ assist: await api.chatChooseAgent(wf.agentKey, false) })
  } catch {
    // ignore restore errors
  }
}

export function clearWorkflow(): void {
  const wf = get().workflow
  set({ workflow: null })
  if (wf && (get().assist?.agent ?? 'general') !== wf.agentKey) {
    void api.chatChooseAgent(wf.agentKey, false).then((assist) => set({ assist })).catch(() => {})
  }
}

function afterPaperChange(turn: TurnDone): void {
  void loadReviews()
  void refreshHistory()
  void checkTurnTouched(turn)
  void runTurnChecks(turn)
}

function onEvent(event: ChatEvent): void {
  // Closing a previous stage's session between workflow stages emits phase: 'off'; keep the workflow moving cleanly.
  if (workflowSwitching && event.type === 'phase' && event.phase === 'off') return
  chat((c) => applyEvent(c, event))
  if (event.type === 'ask' && event.ask.kind === 'tool' && event.ask.edits.length) void checkTouched('ask' + event.id, event.ask.edits, turnComment)
  if (event.type === 'turn') {
    afterPaperChange(event.turn)
    const wf = get().workflow
    if (wf && wf.status === 'running') {
      const qmds = event.turn.files.filter((f) => f.state !== 'deleted' && f.path.endsWith('.qmd')).map((f) => f.path)
      if (qmds.length) {
        const merged = Array.from(new Set([...wf.editedFiles, ...qmds]))
        set({ workflow: { ...wf, editedFiles: merged } })
      }
    }
  }
  if (event.type === 'ask' && event.ask.kind === 'tool' && event.ask.canOnce !== false && event.ask.edits[0]) void showProposal('ask' + event.id, event.ask.edits[0])
  if (event.type === 'ask-closed') endProposal('ask' + event.id)
  if (event.type === 'result' || (event.type === 'phase' && event.phase === 'off')) endProposal()
  if (event.type === 'result') {
    const wf = get().workflow
    if (wf && wf.status === 'running') {
      const stage = wf.stages[wf.index]
      const summary = lastAssistantReply()
      const stageSummaries = stage && summary ? { ...wf.stageSummaries, [stage.id]: summary } : wf.stageSummaries
      const hasMore = wf.index + 1 < wf.stages.length
      if (!event.ok || (stage?.gate === 'approve' && hasMore)) {
        set({ workflow: { ...wf, status: 'waiting', stageSummaries } })
      } else if (hasMore) {
        const nextRun: WorkflowRun = { ...wf, index: wf.index + 1, status: 'running', stageSummaries, checkReport: null }
        set({ workflow: nextRun })
        void dispatchWorkflowStage(nextRun, currentContext())
      } else {
        set({ workflow: { ...wf, status: 'done', stageSummaries } })
        if ((get().assist?.agent ?? 'general') !== wf.agentKey) {
          void api.chatChooseAgent(wf.agentKey, false).then((assist) => set({ assist })).catch(() => {})
        }
      }
    }
  }
  if (event.type === 'result' || (event.type === 'phase' && event.phase === 'idle')) void sendNext()
  if (event.type === 'phase' && event.phase === 'off' && event.error) dropQueue()
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

/** What the author has in front of them: the file and line, a selection, the comment in hand,
 * and (when the cursor is inside a `.qmd` code block) the active code cell + setup cell. */
export function currentContext(agentKey = get().assist?.agent): ChatContext {
  const s = get()
  const at = editor.proposing ? null : editor.cursor()
  const selection = editor.proposing ? null : editor.selection()
  const file = at?.path ?? s.active
  const line = at?.line ?? null
  const codeOnly = currentAgent(s.agents, agentKey)?.qmd_code_only
  const qmd = file && /\.qmd$/i.test(file) ? qmdContext(editor.text(file) ?? s.texts[file] ?? '', line ?? 0) : null
  // A selection can end inside code but start in prose, or span several cells.
  const include = selection && (!qmd || !codeOnly || (qmd.cell &&
    selection.fromLine >= qmd.cell.startLine && selection.toLine <= qmd.cell.endLine))
  return {
    file, line,
    selection: include ? selection.text : null,
    ...(include && { range: selection }),
    comment: contextComment(s.chatComment ?? s.selectedComment, s.comments),
    ...qmd,
    codeOnly,
  }
}

/** Say something to the assistant. While it is at work, the message waits its turn. `forComment` is the
 * review comment the message was started from (a card's button): what the turn changes in the text is
 * recorded as made for it. A comment that is merely selected is context, and claims nothing. */
export async function sendChat(text: string, context: ChatContext | null = currentContext(), forComment: string | null = get().chatComment): Promise<void> {
  const clean = text.trim()
  if (!clean) return
  if (get().applyingDraft) return notify('Wait for the draft change to finish applying.', 'info')
  if (get().chatView !== 'all' || get().runsOpen || !get().layout.chatOpen) showChat()
  if (!canChat()) {
    // not set up yet: the pane says what is missing, and for Claude on a key the box to give one opens
    const status = get().assist
    if (status?.current === 'claude' && status.claudeAuth === 'key') set({ chatSettingsOpen: true })
    return
  }
  const { chat: c, chatQueue, workflow } = get()
  const activeAgent = currentAgent(get().agents, get().assist?.agent)
  // Start a structured multi-step workflow when the selected agent defines one and no stage is currently waiting.
  if (activeAgent?.workflow?.length && (!workflow || workflow.status === 'done' || workflow.status === 'stopped')) {
    const run = startWorkflowRun(activeAgent.key, activeAgent.name, activeAgent.workflow, clean)
    chat((x) => addUser(x, clean, context ? contextLabel(context) : null, false))
    set({ chatComment: null, workflow: run })
    await dispatchWorkflowStage(run, context)
    return
  }
  // Sending a message while paused at a workflow gate revises the current stage in place.
  if (workflow && workflow.status === 'waiting') {
    set({ workflow: { ...workflow, status: 'running' } })
  }
  const busy = c.phase === 'running' || c.phase === 'starting' || chatQueue.length > 0
  const full = withContext(clean, context)
  // The paper checkpoint may still be pending while other chats finish.
  chat((x) => addUser(busy ? x : { ...x, phase: 'running' }, clean, context ? contextLabel(context) : null, busy))
  set({ chatComment: null })
  const about: ChatAbout = { comment: forComment, prompt: clean }
  if (busy) set((s) => ({ chatQueue: [...s.chatQueue, { text: full, about }] }))
  else await deliver(full, about)
}

/** The comment the turn under way was started from, if it was started from one. */
let turnComment: string | null = null

async function deliver(full: string, about: ChatAbout): Promise<void> {
  turnComment = about.comment
  try {
    if (Object.values(get().conflicts).some(Boolean)) throw new Error('Resolve the files that changed on disk before sending.')
    if (!(await saveAll())) throw new Error('Save your edits before sending this message.')
    await api.chatSend(full, about)
  } catch (e) {
    chat((c) => applyEvent(c, { type: 'phase', phase: 'off', error: message(e) }))
    dropQueue()
  }
}

async function sendNext(): Promise<void> {
  const { chat: c, chatQueue } = get()
  if (c.phase !== 'idle' || !chatQueue.length) return
  set({ chatQueue: chatQueue.slice(1) })
  await deliver(chatQueue[0].text, chatQueue[0].about)
}

/** Messages that were waiting will not be sent: take them out of the chat too. */
function dropQueue(): void {
  if (!get().chatQueue.length && !get().chat.items.some((item) => item.kind === 'user' && item.waiting)) return
  set((s) => ({ chatQueue: [], chat: { ...s.chat, items: s.chat.items.filter((item) => !(item.kind === 'user' && item.waiting)) } }))
}

/** Stop what the assistant is doing. The chat stays; messages that were waiting are dropped. */
export function stopChat(): void {
  dropQueue()
  void api.chatStop()
}

export function newChat(): void {
  openDraftChat()
}

/** Go on with the last chat about this paper, with what was said in it shown above. */
export async function resumeChat(): Promise<void> {
  try {
    const past = await api.chatResume()
    set({ chat: withPast(EMPTY_CHAT, past), chatQueue: [] })
  } catch (e) {
    notify('The last chat could not be opened: ' + message(e))
  }
}

/** The author's say on something the assistant asked. `said` is how the chat records it. */
export function answerAsk(itemId: string, answer: ChatAnswer, said: string | null = null): void {
  endProposal(itemId)
  api.chatAnswer(itemId.replace(/^ask/, ''), answer)
  chat((c) => answered(c, itemId, 'answers' in answer ? 'answered' : 'deny' in answer ? 'denied' : 'allowed', said))
}

// ---------------------------------------------------------------------------
// The key
// ---------------------------------------------------------------------------

/** Keep an API key, and have Claude sign in with it. Returns what was wrong with it, or null. */
export async function saveKey(key: string): Promise<string | null> {
  try {
    signedIn(await api.chatSetKey(key))
    return null
  } catch (e) {
    return message(e)
  }
}

export async function removeKey(): Promise<void> {
  signedIn(await api.chatClearKey())
}

// ---------------------------------------------------------------------------
// From the window
// ---------------------------------------------------------------------------

/** Bring the assistant's pane into view. It sits beside the paper and the reply, so neither is covered. */
export function showChat(): void {
  if (commentDisplay(get(), window.innerWidth) === 'drawer') set({ commentReveal: false })
  // Keep a visible pair together when opening a diff or asking about the editor.
  set((s) => ({ runsOpen: false, expandPair: false, chatView: s.chatView === 'all' && s.draftChats.length === 1 ? 'all' : 'paper' }))
  if (!get().layout.chatOpen) setLayout({ chatOpen: true })
}

function focusBox(): void {
  requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.chat-box textarea')?.focus())
}

/** Suggestions are drafts. Preserve any message the author has already started. */
export function addToChatDraft(text: string): void {
  set((s) => ({ runsOpen: false, chatDraft: [s.chatDraft, text].filter(Boolean).join('\n\n') }))
  focusBox()
}

/** A click on a cell is a target choice, never permission to send or apply an edit. */
export async function editCodeCell(line: number): Promise<void> {
  showChat()
  const { cell, range } = currentContext()
  if (!cell || cell.startLine !== line || !range || range.fromLine <= line || range.toLine >= cell.endLine) {
    editor.goto(line, false)
  }
  set({ chatWithContext: true, chatComment: null })
  const { agents, assist } = get()
  const active = currentAgent(agents, assist?.agent)
  if ((!active?.qmd_code_only || active.access === 'read-only') && agents?.agents.some((a) => a.key === 'coder' && !a.problem)) {
    await chooseAgent('coder')
  }
  focusBox()
}

/** Show the assistant's pane, ready to type in, or put it away. */
export function toggleChat(): void {
  const open = !get().layout.chatOpen
  setLayout({ chatOpen: open })
  if (open) focusBox()
}

/** A card's assistant button was pressed (a card that is from someone who is not a coauthor has none): say so, and stop, if the comment may not go. */
function mayUse(commentId: string): boolean {
  if (assistantMayRead(get().comments.find((c) => c.id === commentId))) return true
  notify(NOT_FOR_ASSISTANTS, 'info')
  return false
}

/** Start a message about a review comment: the box is ready, the comment goes along as context. */
export function askAssistant(commentId: string): void {
  if (!mayUse(commentId)) return
  set({ chatComment: commentId })
  showChat()
  focusBox()
}

/** Hand a review comment to the assistant to resolve: Claude through its review-walk skill, the others by the steps. */
export function fixWithAssistant(commentId: string): void {
  const comment = get().comments.find((c) => c.id === commentId)
  const message = comment && messageFor('fix', get().assist?.current ?? 'claude', comment, get().assist?.agent)
  if (!message) return void notify(NOT_FOR_ASSISTANTS, 'info')
  const at = editor.cursor()
  void sendChat(
    message,
    { file: at?.path ?? get().active, line: null, selection: null, comment: commentId },
    commentId,
  )
}

/** Ask the assistant to propose the response to a review comment. It is recorded only when the author agrees. */
export function draftWithAssistant(commentId: string): void {
  const comment = get().comments.find((c) => c.id === commentId)
  const message = comment && messageFor('draft', get().assist?.current ?? 'claude', comment)
  if (!message) return void notify(NOT_FOR_ASSISTANTS, 'info')
  // a response is being drafted, not the text changed: nothing of this turn is the comment's change
  void sendChat(message, { file: get().active, line: null, selection: null, comment: commentId }, null)
}

// ---------------------------------------------------------------------------
// The assistant's tools on the window
// ---------------------------------------------------------------------------

async function runTool(name: AppToolName, args: Record<string, unknown>): Promise<unknown> {
  const s = get()
  switch (name) {
    case 'editor_state': {
      const { file, line, cell, codeOnly, selection, range } = currentContext()
      const scoped = codeOnly && file && /\.qmd$/i.test(file)
      const inside = line && cell && line >= cell.startLine && line <= cell.endLine
      return {
        paper: s.info?.name ?? null,
        file, line,
        line_text: line && (!scoped || inside) ? editor.cursor()?.lineText ?? null : null,
        selection: range ? { text: selection, from_line: range.fromLine, to_line: range.toLine } : null,
        open_files: s.tabs,
        unsaved_files: Object.keys(s.dirty).filter((path) => s.dirty[path]),
        selected_comment: contextComment(s.selectedComment, s.comments),
        preview_document: s.previewDoc,
      }
    }
    case 'open_location': {
      const file = String(args.file ?? '').replace(/^\.\//, '')
      if (!allFiles(s.info).includes(file) && !(file in s.texts)) {
        throw new Error(`${file} is not one of the paper's files. They are: ${allFiles(s.info).join(', ')}`)
      }
      const line = typeof args.line === 'number' ? args.line : undefined
      await openFile(file, line)
      return line ? `The editor shows ${file} at line ${line}.` : `The editor shows ${file}.`
    }
    case 'show_comment': {
      const id = String(args.id ?? '')
      if (!s.comments.some((c) => c.id === id)) throw new Error(`There is no review comment ${id} in this paper's ledger.`)
      await navigateToComment(id)
      return `Comment ${id} is selected, and the editor is at its sentence.`
    }
    case 'refresh_preview':
      await saveAll()
      requestRender('html')
      return 'The preview is rendering again.'
  }
}

async function onTool(id: string, name: AppToolName, args: Record<string, unknown>): Promise<void> {
  try {
    api.chatToolReply(id, true, await runTool(name, args ?? {}))
  } catch (e) {
    api.chatToolReply(id, false, message(e))
  }
}

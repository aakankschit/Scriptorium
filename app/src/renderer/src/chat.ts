/** The assistant in the window: choosing who it is, sending it messages, answering
 * what it asks, and doing for it what its `app` tools ask of the window. */

import type { AppToolName, AssistantId, AssistantInfo, ChatAbout, ChatAnswer, ChatEvent, ChatMode, ClaudeAuth, EditPreview } from '@shared/types'
import { notify, openFile, requestRender, saveAll, setLayout } from './actions'
import { editor } from './editor/controller'
import { currentAssistant, currentEffort, currentRow, messageFor, modelRows, usable } from './lib/assistants'
import { assistantMayRead, contextComment, NOT_FOR_ASSISTANTS } from './lib/issues'
import { diffLines } from './lib/diff'
import { addUser, answered, applyEvent, contextLabel, EMPTY_CHAT, withContext, withPast, type ChatContext, type ChatState } from './lib/transcript'
import { checkTouched, checkTurnTouched, refreshHistory } from './history'
import { loadReviews, revealComment } from './reviews'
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

/** A paper was opened: no chat yet, and what the main process knows (who can be talked to, a chat to go back to). */
export async function loadChat(): Promise<void> {
  set({ chat: EMPTY_CHAT, chatQueue: [], chatDraft: '', chatComment: null, chatSettingsOpen: false, proposal: null })
  try {
    set({ assist: await api.chatStatus() })
  } catch {
    set({ assist: null })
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
    api.onChatEvent(onEvent),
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
  // one that already failed to start is not tried again behind the author's back: "Check again" does that
  if (get().chat.items.some((item) => item.kind === 'note' && item.tone === 'error')) return
  api.chatStart().catch((e) => chat((c) => applyEvent(c, { type: 'phase', phase: 'off', error: message(e) })))
}

/** Talk to another assistant. A chat is with one of them: the one under way ends. */
export async function chooseAssistant(id: AssistantId): Promise<void> {
  if (get().assist?.current === id) return
  endProposal()
  set({ assist: await api.chatChoose(id), chat: EMPTY_CHAT, chatQueue: [] })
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

export async function setClaudeAuth(auth: ClaudeAuth): Promise<void> {
  if (get().assist?.claudeAuth === auth) return
  set({ assist: await api.chatClaudeAuth(auth), chat: EMPTY_CHAT, chatQueue: [] })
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
  if (edit) void showProposal(askId, edit)
}

export function hideProposal(): void {
  endProposal()
}

/** Show a file the assistant changed without asking, if it is one of the paper's sources. */
export function openEdited(edit: EditPreview): void {
  if (allFiles(get().info).includes(edit.path)) void openFile(edit.path)
}

function onEvent(event: ChatEvent): void {
  chat((c) => applyEvent(c, event))
  if (event.type === 'ask' && event.ask.kind === 'tool' && event.ask.edits.length) void checkTouched('ask' + event.id, event.ask.edits, turnComment)
  if (event.type === 'turn') {
    void loadReviews() // what the turn changed for its comment is in the ledger now
    void refreshHistory()
    void checkTurnTouched(event.turn)
  }
  if (event.type === 'ask' && event.ask.kind === 'tool' && event.ask.edits[0]) void showProposal('ask' + event.id, event.ask.edits[0])
  if (event.type === 'ask-closed') endProposal('ask' + event.id)
  if (event.type === 'result' || (event.type === 'phase' && event.phase === 'off')) endProposal()
  if (event.type === 'result' || (event.type === 'phase' && event.phase === 'idle')) void sendNext()
  if (event.type === 'phase' && event.phase === 'off' && event.error) dropQueue()
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

/** What the author has in front of them: the file and line, a selection, the comment in hand. */
export function currentContext(): ChatContext {
  const s = get()
  const at = editor.cursor()
  const selection = editor.selection()
  return {
    file: at?.path ?? s.active,
    line: at?.line ?? null,
    selection: selection?.text.trim() || null,
    // the comment that is merely selected is attached by itself: one from someone who is not a coauthor is left out
    comment: contextComment(s.chatComment ?? s.selectedComment, s.comments),
  }
}

/** Say something to the assistant. While it is at work, the message waits its turn. `forComment` is the
 * review comment the message was started from (a card's button): what the turn changes in the text is
 * recorded as made for it. A comment that is merely selected is context, and claims nothing. */
export async function sendChat(text: string, context: ChatContext | null = currentContext(), forComment: string | null = get().chatComment): Promise<void> {
  const clean = text.trim()
  if (!clean) return
  showChat()
  if (!canChat()) {
    // not set up yet: the pane says what is missing, and for Claude on a key the box to give one opens
    const status = get().assist
    if (status?.current === 'claude' && status.claudeAuth === 'key') set({ chatSettingsOpen: true })
    return
  }
  const { chat: c, chatQueue } = get()
  const busy = c.phase === 'running' || c.phase === 'starting' || chatQueue.length > 0
  const full = withContext(clean, context)
  chat((x) => addUser(x, clean, context ? contextLabel(context) : null, busy))
  set({ chatComment: null })
  const about: ChatAbout = { comment: forComment, prompt: clean }
  if (busy) set((s) => ({ chatQueue: [...s.chatQueue, { text: full, about }] }))
  else await deliver(full, about)
}

/** The comment the turn under way was started from, if it was started from one. */
let turnComment: string | null = null

async function deliver(full: string, about: ChatAbout): Promise<void> {
  turnComment = about.comment
  await saveAll() // the assistant reads the files: what is on screen should be what is on disk
  try {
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

export async function newChat(): Promise<void> {
  await api.chatNew()
  set({ chat: EMPTY_CHAT, chatQueue: [] })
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
    set({ assist: await api.chatSetKey(key), chat: EMPTY_CHAT, chatQueue: [] })
    return null
  } catch (e) {
    return message(e)
  }
}

export async function removeKey(): Promise<void> {
  set({ assist: await api.chatClearKey(), chat: EMPTY_CHAT, chatQueue: [] })
}

// ---------------------------------------------------------------------------
// From the window
// ---------------------------------------------------------------------------

/** Bring the assistant's pane into view. It sits beside the paper and the reply, so neither is covered. */
export function showChat(): void {
  if (!get().layout.chatOpen) setLayout({ chatOpen: true })
}

function focusBox(): void {
  requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.chat-box textarea')?.focus())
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
  const message = comment && messageFor('fix', get().assist?.current ?? 'claude', comment)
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
      const at = editor.cursor()
      const selection = editor.selection()
      return {
        paper: s.info?.name ?? null,
        file: at?.path ?? s.active,
        line: at?.line ?? null,
        line_text: at?.lineText ?? null,
        selection: selection ? { text: selection.text, from_line: selection.fromLine, to_line: selection.toLine } : null,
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
      if (!s.comments.some((c) => c.id === id)) throw new Error(`There is no review comment ${id} in this paper's ledger.`) // for the assistant: the stored ID
      await revealComment(id)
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

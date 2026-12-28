/** ChatGPT in the window, and the models on this Mac: both through Codex.
 *
 * Codex is OpenAI's command-line agent. Its `app-server` mode is the interface
 * OpenAI gives local apps: JSON-RPC over stdio, with a command or a file change
 * put to the client before it happens, as its approval policy says. It is signed
 * in by the author (`codex login`, with their ChatGPT plan), and the app only
 * ever asks it who is signed in.
 *
 * The window's modes, in Codex's terms. It always works in its own sandbox, which
 * lets it write in the paper's folder and nowhere else, without the network.
 *  - ask: the "untrusted" policy, where all but plain reads are asked about;
 *  - edits: the same policy, with the app saying yes itself to a patch that
 *    touches only the paper's own files;
 *  - auto: the "on-request" policy, where Codex goes ahead inside the sandbox
 *    and asks before stepping out of it. Codex has a reviewer of its own for
 *    those requests; they are left with the author.
 *
 * Told to use the `ollama` provider instead of OpenAI, the same program runs a
 * model that Ollama serves on this computer, and nothing leaves it.
 */

import type { ChatAnswer, ChatAsk, ChatMode, ChatModel, ChatPast, ChatPhase, ChatQuestion, EditPreview } from '@shared/types'
import { version } from '../../package.json'
import { assistantEnv } from './env'
import { applyUnifiedDiff, clip, composePrompt, effectiveMode, paperFile, preview, readNow, readOnlyCommand, withConversation, withoutContext, type ChatSession, type ChatSetup, type Found } from './assistant'
import { Peer, resolveCommand } from './peer'
import { inspectionCommand } from './inspection'
import { qmdCodeEditAllowed } from '@shared/qmdCells'
import { QMD_EDIT_DENIAL, qmdBashDumpBlocked } from './qmdScope'

export interface CodexSetup extends ChatSetup {
  /** The command that starts Codex: "codex", unless the author or a test names another. */
  command: string
  /** A model provider other than OpenAI: "ollama" for the models on this Mac. */
  provider?: string
  /** Leave no record of the chat in Codex's own history (for checks that are not the author's chats). */
  ephemeral?: boolean
}

export const CODEX_MISSING = process.platform === 'win32'
  ? 'Codex is not installed on this PC. In PowerShell or Windows Terminal, run "npm install -g @openai/codex", then run "codex login" and sign in with ChatGPT. Choose Check again.'
  : 'Codex is not installed on this Mac. Install it (brew install codex, or npm install -g @openai/codex), run "codex login" in Terminal and sign in with ChatGPT; then choose Check again.'
export const CODEX_SIGN_IN = process.platform === 'win32'
  ? 'Codex is not signed in. Open PowerShell or Windows Terminal, run "codex login", and sign in with your ChatGPT account; then choose Check again.'
  : 'Codex is not signed in. Open Terminal, run "codex login", and sign in with your ChatGPT account; then choose Check again.'

const CLIENT = { name: 'scriptorium', title: 'Scriptorium', version }

interface CodexAccount {
  account: { type: string; planType?: string } | null
  requiresOpenaiAuth: boolean
}

interface CodexModel {
  id: string
  model: string
  displayName: string
  description: string
  hidden: boolean
  isDefault: boolean
  defaultReasoningEffort: string
  supportedReasoningEfforts: { reasoningEffort: string; description: string }[]
}

interface FileChange {
  path: string
  kind: { type: 'add' | 'delete' | 'update'; move_path?: string | null; movePath?: string | null }
  diff: string
}

/** One thing in a turn, as Codex reports it starting and finishing. */
interface Item {
  type: string
  id: string
  text?: string
  command?: string
  status?: string
  aggregatedOutput?: string | null
  exitCode?: number | null
  changes?: FileChange[]
  server?: string
  tool?: string
  arguments?: unknown
  result?: { content?: unknown[] } | null
  error?: { message: string } | null
  query?: string
  content?: { type: string; text?: string }[]
}

const PLANS: Record<string, string> = {
  free: 'Free',
  go: 'Go',
  plus: 'Plus',
  pro: 'Pro',
  prolite: 'Pro',
  promax: 'Pro',
  team: 'Team',
  business: 'Business',
  enterprise: 'Enterprise',
  edu: 'Edu',
}

/** What Codex says it is signed in with, in the words the window uses; null when it is signed in to nothing. */
export function codexRunsOn(answer: CodexAccount, platform = process.platform): string | null {
  const account = answer.account
  if (!account) return null
  if (account.type === 'chatgpt') return PLANS[account.planType ?? ''] ? `your ChatGPT ${PLANS[account.planType ?? '']} plan` : 'your ChatGPT account'
  if (account.type === 'apiKey') return 'an OpenAI API key set up in Codex, billed for what it uses'
  return `${account.type}, as Codex is set up on this ${platform === 'win32' ? 'PC' : 'Mac'}`
}

export function codexModels(list: CodexModel[]): ChatModel[] {
  return list
    .filter((m) => !m.hidden)
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault))
    .map((m) => ({
      value: m.model,
      name: m.displayName,
      description: m.description,
      resolved: null,
      efforts: m.supportedReasoningEfforts.map((e) => ({ value: e.reasoningEffort, description: e.description })),
      defaultEffort: m.defaultReasoningEffort || null,
    }))
}

/** Codex's approval policy for each of the window's modes. */
export function codexPolicy(mode: ChatMode): 'untrusted' | 'on-request' {
  return mode === 'auto' ? 'on-request' : 'untrusted'
}

/** What one change of a patch does, from the patch alone: the lines it found and the lines it leaves.
 *
 * For a patch applied without asking there is no moment to read the file before it changes. The lines are the
 * hunks' own, with a gap marked between hunks; a deleted file has no such picture. */
export function patchEdit(cwd: string, change: FileChange): EditPreview | null {
  if (change.kind.type === 'delete') return null
  const whole = change.kind.type === 'add' && !/^(@@|---|diff )/m.test(change.diff)
  if (whole) return preview(cwd, change.path, '', change.diff, true)
  const before: string[] = []
  const after: string[] = []
  let hunks = 0
  for (const line of change.diff.replace(/\n$/, '').split('\n')) {
    if (line.startsWith('@@')) {
      if (hunks++) (before.push('⋯'), after.push('⋯'))
    } else if (!hunks || line.startsWith('\\')) continue
    else if (line.startsWith('+')) after.push(line.slice(1))
    else if (line.startsWith('-')) before.push(line.slice(1))
    else (before.push(line.slice(1)), after.push(line.slice(1)))
  }
  return hunks ? preview(cwd, change.path, before.join('\n'), after.join('\n'), change.kind.type === 'add') : null
}

/** Scope is independent of the size limit on rendered diffs. Validate every
 * Quarto change before granting a single approval for the whole patch. */
async function codePatchAllowed(cwd: string, changes: FileChange[]): Promise<boolean> {
  if (!changes.length) return false
  for (const { path, kind, diff } of changes) {
    const destination = kind.movePath ?? kind.move_path
    if (!/\.qmd$/i.test(path) && !/\.qmd$/i.test(destination ?? '')) continue
    if (kind.type !== 'update' || destination) return false
    const now = await readNow(cwd, path)
    const after = applyUnifiedDiff(now.text, diff)
    if (!now.exists || after === null || !qmdCodeEditAllowed(now.text, after)) return false
  }
  return true
}

/** A file as one change of a patch would leave it, or null when that cannot be shown. */
export async function changePreview(cwd: string, change: FileChange): Promise<EditPreview | null> {
  const now = await readNow(cwd, change.path)
  if (change.kind.type === 'delete') return preview(cwd, change.path, now.text, '', false)
  if (change.kind.type === 'add') {
    // a new file comes as its text, or as a diff against nothing
    const after = /^(@@|---|diff )/m.test(change.diff) ? (applyUnifiedDiff('', change.diff) ?? change.diff) : change.diff
    return preview(cwd, change.path, '', after, true)
  }
  const after = applyUnifiedDiff(now.text, change.diff)
  return after === null ? null : preview(cwd, change.path, now.text, after, !now.exists)
}

/** The words of a turn's items that the author and the assistant said, for a chat that is gone back to. */
export function pastOf(turns: { items?: Item[] }[]): ChatPast[] {
  const out: ChatPast[] = []
  for (const turn of turns) {
    for (const item of turn.items ?? []) {
      if (item.type === 'userMessage') {
        const text = withoutContext((item.content ?? []).map((c) => (c.type === 'text' ? (c.text ?? '') : '')).join(''))
        if (text) out.push({ role: 'user', text })
      } else if (item.type === 'agentMessage' && item.text?.trim()) out.push({ role: 'assistant', text: item.text.trim() })
    }
  }
  return out
}

/** Ask Codex, without starting a chat, who is signed in and which models there are. */
export async function lookAtCodex(command: string, env: NodeJS.ProcessEnv, cwd: string): Promise<Found> {
  const found = resolveCommand(command, env)
  if (!found) return { state: 'missing', account: null, help: CODEX_MISSING }
  return new Promise<Found>((resolve) => {
    let settled = false
    const done = (value: Found): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      peer.stop()
      resolve(value)
    }
    const peer = new Peer(found.program, [...found.args, 'app-server'], cwd, env, {
      notification: () => {},
      request: () => {
        throw new Error('not now')
      },
      gone: (why) => done({ state: 'unknown', help: why ? `Codex did not answer. ${why}` : null }),
    })
    const timer = setTimeout(() => done({ state: 'unknown', help: 'Codex did not answer in time.' }), 12_000)
    peer.start()
    void (async () => {
      try {
        await peer.request('initialize', { clientInfo: CLIENT, capabilities: null })
        peer.notify('initialized')
        const account = await peer.request<CodexAccount>('account/read', { refreshToken: false })
        const on = codexRunsOn(account)
        if (!on) return done({ state: 'signed-out', account: null, help: CODEX_SIGN_IN })
        const models = await peer.request<{ data: CodexModel[] }>('model/list', {})
        done({ state: 'ready', account: on, help: null, models: codexModels(models.data ?? []) })
      } catch (e) {
        done({ state: 'unknown', help: `Codex did not answer. ${e instanceof Error ? e.message : String(e)}` })
      }
    })()
  })
}

export class CodexSession implements ChatSession {
  phase: ChatPhase = 'off'
  sessionId: string | null = null
  private peer: Peer | null = null
  /** Settles once Codex has said who is signed in: true if a chat can go on. */
  private ready: Promise<boolean> = Promise.resolve(false)
  private model: string | null
  private effort: string | null
  private turnId: string | null = null
  private turnStarted = 0
  private asks = new Map<string, (answer: ChatAnswer | null) => void>()
  private askSeq = 0
  /** The file changes of each patch, kept from when it was announced until its approval is asked. */
  private patches = new Map<string, FileChange[]>()
  private lastError: string | null = null
  private ended = false
  private stopping = false

  constructor(private readonly o: CodexSetup) {
    this.model = o.model
    this.effort = o.effort
  }

  start(): void {
    if (this.peer || this.ended) return
    this.setPhase('starting')
    const found = resolveCommand(this.o.command, this.o.env)
    if (!found) {
      this.o.onFound({ state: 'missing', account: null, help: CODEX_MISSING })
      this.end(CODEX_MISSING)
      return
    }
    this.peer = new Peer(found.program, [...found.args, 'app-server'], this.o.cwd, assistantEnv(this.o.env), {
      notification: (method, params) => this.take(method, (params ?? {}) as Record<string, unknown>),
      request: (method, params) => this.asked(method, (params ?? {}) as Record<string, unknown>),
      gone: (why) => {
        if (!this.ended) this.end(why ? `Codex stopped. ${why}` : undefined)
      },
    })
    this.peer.start()
    this.ready = this.check(this.peer)
  }

  /** Before a word is sent: is anyone signed in, and with what? */
  private async check(peer: Peer): Promise<boolean> {
    try {
      await peer.request('initialize', { clientInfo: CLIENT, capabilities: null })
      peer.notify('initialized')
      if (!this.o.provider) {
        const on = codexRunsOn(await peer.request<CodexAccount>('account/read', { refreshToken: false }))
        if (this.ended) return false
        if (!on) {
          this.o.onFound({ state: 'signed-out', account: null, help: CODEX_SIGN_IN })
          this.end(CODEX_SIGN_IN)
          return false
        }
        const models = await peer.request<{ data: CodexModel[] }>('model/list', {})
        this.o.onFound({ state: 'ready', account: on, help: null, models: codexModels(models.data ?? []) })
      }
      if (this.ended) return false
      if (this.phase === 'starting') this.setPhase('idle')
      return true
    } catch (e) {
      if (!this.ended) this.end(`Codex could not start: ${e instanceof Error ? e.message : String(e)}`)
      return false
    }
  }

  private modeNow(): ChatMode {
    return effectiveMode(this.o.mode(), this.o.agent?.access)
  }

  private approvalPolicy() {
    // A code-only role must see the patch before Codex applies it, even in Auto.
    return this.o.agent?.qmdCodeOnly ? 'untrusted' : codexPolicy(this.modeNow())
  }

  /** The thread is made with the first message, so a chat that was only opened leaves nothing in Codex's history. */
  private async openThread(peer: Peer): Promise<void> {
    const readOnly = this.o.agent?.access === 'read-only'
    const settings = {
      cwd: this.o.cwd,
      // what is put to the author goes by the mode (capped by agent access); read-only agents run in a read-only sandbox
      approvalPolicy: this.approvalPolicy(),
      sandbox: readOnly ? 'read-only' : 'workspace-write',
      developerInstructions: composePrompt(false, this.o.agent),
      ...(this.model ? { model: this.model } : {}),
      ...(this.o.provider ? { modelProvider: this.o.provider } : {}),
      ...(this.o.ephemeral ? { ephemeral: true } : {}),
    }
    const answer = this.o.resume
      ? await peer.request<{ thread: { id: string }; model: string }>('thread/resume', { threadId: this.o.resume, ...settings })
      : await peer.request<{ thread: { id: string }; model: string }>('thread/start', settings)
    this.sessionId = answer.thread.id
    this.o.onSession(this.sessionId)
    this.o.emit({ type: 'init', sessionId: this.sessionId, model: answer.model, skills: [], plugins: [] })
  }

  async send(text: string): Promise<void> {
    if (this.ended) return
    this.start()
    this.stopping = false
    this.lastError = null
    this.setPhase('running')
    if (!(await this.ready) || this.ended || !this.peer) return
    this.turnStarted = Date.now()
    try {
      if (!this.sessionId) {
        await this.openThread(this.peer)
        if (!this.o.resume) text = withConversation(text, this.o.history)
      }
      if (this.ended) return
      if (this.stopping) {
        this.stopping = false
        this.o.emit({ type: 'result', ok: false, stopped: true, costUsd: 0, seconds: 0 })
        this.setPhase('idle')
        return
      }
      const answer = await this.peer.request<{ turn: { id: string } }>('turn/start', {
        threadId: this.sessionId,
        input: [{ type: 'text', text, text_elements: [] }],
        // said with every turn: the author may have changed the mode since the last one
        approvalPolicy: this.approvalPolicy(),
        ...(this.model ? { model: this.model } : {}),
        ...(this.effort ? { effort: this.effort } : {}),
      })
      if (this.ended || this.phase !== 'running') return
      this.turnId = answer.turn.id
      if (this.stopping) await this.interrupt()
    } catch (e) {
      if (this.ended) return
      // the turn did not begin: the chat is still there for another try
      this.o.emit({ type: 'result', ok: false, costUsd: 0, seconds: 0, error: e instanceof Error ? e.message : String(e) })
      this.setPhase('idle')
    }
  }

  async interrupt(): Promise<void> {
    if (this.phase !== 'running') return
    this.stopping = true
    for (const resolve of this.asks.values()) resolve(null)
    if (this.sessionId && this.turnId) await this.peer?.request('turn/interrupt', { threadId: this.sessionId, turnId: this.turnId }).catch(() => {})
  }

  async setModel(model: string | null): Promise<void> {
    this.model = model
  }

  async setEffort(effort: string | null): Promise<void> {
    this.effort = effort
  }

  /** Codex is told the policy with each turn, and the app's own part is decided as each thing is asked. */
  async modeChanged(): Promise<void> {}

  answer(id: string, answer: ChatAnswer): void {
    this.asks.get(id)?.(answer)
  }

  /** What was said before, in the chat this one goes on from. */
  async past(): Promise<ChatPast[]> {
    if (!this.o.resume || !(await this.ready) || !this.peer) return []
    const answer = await this.peer.request<{ thread: { turns?: { items?: Item[] }[] } }>('thread/read', { threadId: this.o.resume, includeTurns: true })
    return pastOf(answer.thread.turns ?? [])
  }

  close(): void {
    if (!this.ended) this.end()
  }

  // -------------------------------------------------------------------------

  private setPhase(phase: ChatPhase, error?: string): void {
    this.phase = phase
    this.o.emit({ type: 'phase', phase, ...(error ? { error } : {}) })
  }

  private end(error?: string): void {
    this.ended = true
    for (const resolve of this.asks.values()) resolve(null)
    this.peer?.stop()
    this.peer = null
    this.setPhase('off', error)
  }

  /** Something Codex reports: words, a tool starting or finishing, the turn's end. */
  private take(method: string, p: Record<string, unknown>): void {
    const emit = this.o.emit
    switch (method) {
      case 'turn/started':
        this.turnId = (p.turn as { id?: string } | undefined)?.id ?? this.turnId
        return
      case 'item/agentMessage/delta':
        if (typeof p.delta === 'string' && p.delta) emit({ type: 'delta', text: p.delta })
        return
      case 'item/started': {
        const item = p.item as Item
        const tool = toolOf(item)
        if (item.type === 'fileChange') this.patches.set(item.id, item.changes ?? [])
        if (tool) emit({ type: 'assistant', id: item.id, blocks: [{ kind: 'tool', id: item.id, ...tool, ...this.editsOf(item) }] })
        return
      }
      case 'item/completed': {
        const item = p.item as Item
        if (item.type === 'agentMessage') {
          if (item.text) emit({ type: 'assistant', id: item.id, blocks: [{ kind: 'text', text: item.text }] })
          return
        }
        const tool = toolOf(item)
        if (!tool) return
        // a call that needed no say, and so was never announced as starting, is still shown
        emit({ type: 'assistant', id: item.id, blocks: [{ kind: 'tool', id: item.id, ...tool, ...this.editsOf(item) }] })
        emit({ type: 'tool-result', toolId: item.id, ...resultOf(item) })
        this.patches.delete(item.id)
        return
      }
      case 'error': {
        const error = p.error as { message?: string } | undefined
        if (error?.message && p.willRetry !== true) this.lastError = error.message
        return
      }
      case 'turn/completed': {
        const turn = (p.turn ?? {}) as { status?: string; error?: { message?: string } | null; durationMs?: number | null }
        const stopped = this.stopping
        this.stopping = false
        this.turnId = null
        const ok = stopped || turn.status === 'completed'
        const error = ok ? undefined : (turn.error?.message ?? this.lastError ?? 'The turn did not finish.')
        emit({
          type: 'result',
          ok,
          costUsd: 0,
          seconds: Math.round((turn.durationMs ?? Date.now() - this.turnStarted) / 100) / 10,
          ...(error ? { error } : {}),
          ...(stopped ? { stopped } : {}),
        })
        this.setPhase('idle')
        return
      }
    }
  }

  /** Something Codex asks before it goes on: may this command run, may this patch be applied, which of these. */
  private async asked(method: string, p: Record<string, unknown>): Promise<unknown> {
    const itemId = String(p.itemId ?? '')
    switch (method) {
      case 'item/commandExecution/requestApproval': {
        const command = typeof p.command === 'string' ? p.command : ''
        const local = (!p.cwd || p.cwd === this.o.cwd) && !p.reason && !p.additionalPermissions && !p.networkApprovalContext
        if (this.o.agent?.qmdCodeOnly && qmdBashDumpBlocked(command)) {
          return { decision: 'decline' }
        }
        if (this.o.agent?.access === 'read-only') {
          return { decision: local && inspectionCommand(this.o.cwd, command) ? 'accept' : 'decline' }
        }
        if (local && readOnlyCommand(command)) return { decision: 'accept' }
        const reason = typeof p.reason === 'string' ? p.reason : null
        const answer = await this.put({ kind: 'tool', tool: 'Bash', toolId: itemId, title: null, input: { command, ...(reason ? { description: reason } : {}) }, canAlways: true, edits: [] })
        return { decision: this.decision(answer) }
      }
      case 'item/fileChange/requestApproval': {
        if (this.o.agent?.access === 'read-only') return { decision: 'decline' }
        const changes = this.patches.get(itemId) ?? []
        if (this.o.agent?.qmdCodeOnly && !(await codePatchAllowed(this.o.cwd, changes))) {
          this.o.emit({ type: 'note', text: QMD_EDIT_DENIAL })
          return { decision: 'decline' }
        }
        // outside "ask", a patch to the paper's own files needs no say. One that asks for more (a reason given,
        // a folder to be opened up) or touches anything else is put to the author as in "ask".
        const asksMore = (typeof p.reason === 'string' && p.reason.trim() !== '') || (typeof p.grantRoot === 'string' && p.grantRoot !== '')
        if (this.modeNow() !== 'ask' && changes.length > 0 && !asksMore && changes.every((change) => paperFile(this.o.cwd, change.path))) return { decision: 'accept' }
        const edits = (await Promise.all(changes.map((change) => changePreview(this.o.cwd, change)))).filter((e): e is EditPreview => e !== null)
        const reason = typeof p.reason === 'string' ? p.reason : null
        const input = {
          file_path: changes[0]?.path ?? '',
          ...(reason ? { description: reason } : {}),
          // what could not be worked out as before-and-after is shown as the patch itself
          ...(edits.length < changes.length ? { diff: changes.map((c) => `${c.path}\n${c.diff}`).join('\n\n') } : {}),
        }
        const answer = await this.put({ kind: 'tool', tool: 'Edit', toolId: itemId, title: reason, input, canAlways: false, edits })
        return { decision: this.decision(answer) }
      }
      case 'item/tool/requestUserInput': {
        const asked = (Array.isArray(p.questions) ? p.questions : []) as { id: string; header?: string; question: string; options?: { label: string; description?: string }[] | null }[]
        const questions: ChatQuestion[] = asked.map((q) => ({
          question: q.question,
          header: q.header ?? '',
          multiSelect: false,
          options: (q.options ?? []).map((o) => ({ label: o.label, description: o.description ?? '' })),
        }))
        const answer = await this.put({ kind: 'question', toolId: itemId, questions })
        const answers: Record<string, { answers: string[] }> = {}
        if (answer && 'answers' in answer) {
          for (const q of asked) if (answer.answers[q.question]) answers[q.id] = { answers: [answer.answers[q.question]] }
        }
        return { answers }
      }
      case 'item/permissions/requestApproval':
        // wider access than the paper's folder is not something this window hands out
        return { permissions: {}, scope: 'turn' }
      case 'mcpServer/elicitation/request':
        return { action: 'decline', content: null, _meta: null }
      case 'item/tool/call':
        return { contentItems: [{ type: 'inputText', text: 'That tool is not available here.' }], success: false }
      case 'applyPatchApproval':
      case 'execCommandApproval':
        return { decision: { denied: { rejection: 'Not asked in a way this app can show.' } } }
    }
    throw new Error(`Scriptorium does not answer ${method}.`)
  }

  /** What a patch changes, to show under its line in the chat when it was applied without asking. */
  private editsOf(item: Item): { edits?: EditPreview[] } {
    if (item.type !== 'fileChange') return {}
    const edits = (item.changes ?? []).map((change) => patchEdit(this.o.cwd, change)).filter((e): e is EditPreview => e !== null)
    return edits.length ? { edits } : {}
  }

  /** Put something to the author and wait for their say; null if it was withdrawn first. */
  private async put(ask: ChatAsk): Promise<ChatAnswer | null> {
    const id = String(++this.askSeq)
    this.o.emit({ type: 'ask', id, ask })
    const answer = await new Promise<ChatAnswer | null>((resolve) => this.asks.set(id, resolve))
    this.asks.delete(id)
    if (answer === null) this.o.emit({ type: 'ask-closed', id })
    // a refusal that says why: Codex's reply has no room for it, so it is said to the turn
    else if ('deny' in answer && answer.deny.trim() && this.sessionId && this.turnId) {
      const told = { threadId: this.sessionId, expectedTurnId: this.turnId, input: [{ type: 'text', text: `I declined that. ${answer.deny.trim()}`, text_elements: [] }] }
      setTimeout(() => void this.peer?.request('turn/steer', told).catch(() => {}), 50)
    }
    return answer
  }

  private decision(answer: ChatAnswer | null): string {
    if (answer === null) return 'cancel'
    if ('allow' in answer) return answer.allow === 'always' ? 'acceptForSession' : 'accept'
    return 'decline'
  }
}

/** An item of a turn as the chat shows a tool: its name and what it was given. Null for what is not a tool. */
function toolOf(item: Item): { name: string; input: Record<string, unknown> } | null {
  switch (item.type) {
    case 'commandExecution':
      return { name: 'Bash', input: { command: item.command ?? '' } }
    case 'fileChange':
      return { name: 'Edit', input: { file_path: item.changes?.[0]?.path ?? '', files: item.changes?.length ?? 0 } }
    case 'mcpToolCall':
      return { name: `mcp__${item.server ?? 'server'}__${item.tool ?? 'tool'}`, input: (item.arguments ?? {}) as Record<string, unknown> }
    case 'dynamicToolCall':
      return { name: item.tool ?? 'tool', input: (item.arguments ?? {}) as Record<string, unknown> }
    case 'webSearch':
      return { name: 'WebSearch', input: { query: item.query ?? '' } }
  }
  return null
}

function resultOf(item: Item): { ok: boolean; text: string } {
  switch (item.type) {
    case 'commandExecution':
      if (item.status === 'declined') return { ok: false, text: 'Not run: you declined it.' }
      return { ok: item.status === 'completed' && (item.exitCode ?? 0) === 0, text: clip(item.aggregatedOutput ?? '') || (item.exitCode ? `exit ${item.exitCode}` : 'No output.') }
    case 'fileChange':
      return item.status === 'completed'
        ? { ok: true, text: 'The file was changed.' }
        : { ok: false, text: item.status === 'declined' ? 'Not changed: you rejected it.' : 'The change could not be applied.' }
    case 'mcpToolCall':
      return item.error ? { ok: false, text: item.error.message } : { ok: true, text: clip((item.result?.content ?? []).map((c) => (c as { text?: string }).text ?? '').join('\n')) }
  }
  return { ok: item.status !== 'failed', text: '' }
}

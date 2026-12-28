/** Claude in the window: one conversation about the open paper, run by the Claude
 * Agent SDK in the paper's folder.
 *
 * The SDK starts Claude Code's own process, so the author's CLAUDE.md, skills and
 * plugins apply here as they do in a terminal. What differs:
 *
 *  - it runs on what the author chose: the sign-in Claude Code already has on
 *    this computer (their Claude plan), which the app never reads, or an
 *    Anthropic API key kept by the app and handed to that process alone. Before
 *    a word is sent, the process is asked what it is running on, and a chat on
 *    anything other than what was chosen is stopped;
 *  - how much is done unasked is the mode the author chose in the window, not
 *    the one their own settings name for a terminal: Claude Code is put in the
 *    matching permission mode of its own, and whatever still needs a say (an
 *    edit, a command, a question) is put to the author in the window;
 *  - Claude gets a few `app` tools to see and point at what the window shows.
 */

import type {
  CanUseTool,
  HookCallback,
  Options,
  PermissionMode,
  PermissionResult,
  Query,
  SDKMessage,
  SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { inspectionCommand } from './inspection'
import { qmdCodeEditAllowed } from '@shared/qmdCells'
import { QMD_EDIT_DENIAL, qmdBashDumpBlocked, qmdReadCheck } from './qmdScope'
import { MODE_TITLES } from '@shared/modes'
import type { AppToolName, ChatAnswer, ChatAsk, ChatBlock, ChatMode, ChatModel, ChatPast, ChatPhase, ChatQuestion, EditPreview } from '@shared/types'
import { version } from '../../package.json'
import { assistantEnv } from './env'
import { clip, composePrompt, effectiveMode, preview, READ_ONLY_DENIAL, readNow, withConversation, withoutContext, type ChatSession, type ChatSetup } from './assistant'

/** The parts of the SDK used here. A test gives its own `query`. */
export type Sdk = Pick<typeof import('@anthropic-ai/claude-agent-sdk'), 'query' | 'createSdkMcpServer' | 'tool' | 'getSessionMessages'>

export interface ClaudeSetup extends ChatSetup {
  sdk: Sdk
  /** A background review needs only file inspection, with no editor or project tools. */
  review?: boolean
  privateDraft?: boolean
  /** The author's API key, to run on that; null to run on the sign-in Claude Code has on this computer. */
  apiKey: string | null
  /** Claude Code's executable, where the SDK cannot find its own (inside the packaged app). */
  executable?: string
  /** The scriptorium plugin's folder, when the author's settings do not already load it. */
  plugin?: string
}

/** Commands that only read, which need no say each time. */
const READ_ONLY = [
  'Bash(git status:*)',
  'Bash(git diff:*)',
  'Bash(git log:*)',
  'Bash(scriptorium ledger show:*)',
  'Bash(scriptorium ledger list:*)',
  'Bash(scriptorium ledger summary:*)',
  'Bash(scriptorium fig list:*)',
  'Bash(scriptorium fig show:*)',
  'Bash(scriptorium agent list:*)',
  'Bash(scriptorium agent rules:*)',
  'Bash(scriptorium agent show:*)',
  'Bash(scriptorium agent prompt:*)',
  'Bash(scriptorium agent validate:*)',
  'Bash(scriptorium check:*)',
  'Bash(scriptorium history status:*)',
  'Bash(scriptorium history turns:*)',
  'Bash(scriptorium history list:*)',
  'Bash(scriptorium history changed:*)',
  'Bash(scriptorium history show:*)',
  'Bash(scriptorium history versions:*)',
  'Bash(scriptorium history diff:*)',
  'Bash(scriptorium history comment:*)',
]


/** Claude Code's own name for each of the window's modes. */
const CLAUDE_MODE: Record<ChatMode, PermissionMode> = { ask: 'default', edits: 'acceptEdits', auto: 'auto' }

export function claudeMode(mode: ChatMode): PermissionMode {
  return CLAUDE_MODE[mode]
}

/** The window's mode that one of Claude Code's own is; null for one the window never sets (plan, bypass). */
function windowMode(mode: string | undefined): ChatMode | null {
  return (Object.keys(CLAUDE_MODE) as ChatMode[]).find((m) => CLAUDE_MODE[m] === mode) ?? null
}

/** User messages waiting for Claude, as the stream the SDK reads its input from. */
class Inbox implements AsyncIterable<SDKUserMessage> {
  private items: SDKUserMessage[] = []
  private wake: (() => void) | null = null
  private closed = false

  push(text: string): void {
    this.items.push({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null })
    this.wake?.()
  }

  close(): void {
    this.closed = true
    this.wake?.()
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<SDKUserMessage> {
    for (;;) {
      while (this.items.length) yield this.items.shift()!
      if (this.closed) return
      await new Promise<void>((resolve) => (this.wake = resolve))
      this.wake = null
    }
  }
}

/** The words of a message's content: its text blocks, without tool traffic. */
export function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((block) => (block && typeof block === 'object' && (block as { type?: string }).type === 'text' ? String((block as { text?: unknown }).text ?? '') : ''))
    .filter(Boolean)
    .join('\n')
}

/** What a tool gave back, as text short enough to show. */
export function resultText(content: unknown): string {
  return clip(typeof content === 'string' ? content : textOf(content) || (content == null ? '' : JSON.stringify(content)))
}

/** The questions of an AskUserQuestion call, with anything malformed left out. */
export function questionsOf(input: Record<string, unknown>): ChatQuestion[] {
  const list = Array.isArray(input.questions) ? input.questions : []
  return list
    .filter((q): q is Record<string, unknown> => !!q && typeof q === 'object' && typeof (q as { question?: unknown }).question === 'string')
    .map((q) => ({
      question: String(q.question),
      header: typeof q.header === 'string' ? q.header : '',
      multiSelect: q.multiSelect === true,
      options: (Array.isArray(q.options) ? q.options : [])
        .filter((o): o is Record<string, unknown> => !!o && typeof o === 'object' && typeof (o as { label?: unknown }).label === 'string')
        .map((o) => ({ label: String(o.label), description: typeof o.description === 'string' ? o.description : '' })),
    }))
}

/** A file as it is and as an Edit or Write call would leave it; null when that cannot be worked out. */
export async function editPreview(cwd: string, tool: string, input: Record<string, unknown>): Promise<EditPreview | null> {
  if ((tool !== 'Edit' && tool !== 'Write') || typeof input.file_path !== 'string') return null
  const now = await readNow(cwd, input.file_path)
  const after = editedText(now.text, tool, input)
  return after === null ? null : preview(cwd, input.file_path, now.text, after, !now.exists)
}

function editedText(before: string, tool: string, input: Record<string, unknown>): string | null {
  if (tool === 'Write') return typeof input.content === 'string' ? input.content : null
  const from = typeof input.old_string === 'string' ? input.old_string : ''
  const to = typeof input.new_string === 'string' ? input.new_string : ''
  if (!from || !before.includes(from)) return null
  return input.replace_all === true ? before.split(from).join(to) : before.replace(from, () => to)
}

/** What an Edit call changes, from the call alone: the passage as it was and as it is to be.
 *
 * For an edit made without asking there is no moment to read the file before it changes, so the call's own words
 * are what is shown. A Write says only what the file becomes, so it has no such picture. */
export function callEdit(cwd: string, tool: string, input: Record<string, unknown>): EditPreview | null {
  if (tool !== 'Edit' || typeof input.file_path !== 'string' || typeof input.old_string !== 'string' || typeof input.new_string !== 'string') return null
  return preview(cwd, input.file_path, input.old_string, input.new_string, false)
}

/** The environment Claude's process gets: the author's, with one way in.
 *
 * With an API key, the key is that way and any login or token from elsewhere is taken out.
 * Without one, every key and gateway is taken out, so that what is left is the sign-in
 * Claude Code itself keeps (in the Keychain, where only it reads it). */
export function claudeEnv(env: NodeJS.ProcessEnv, apiKey: string | null): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = { ...assistantEnv(env), CLAUDE_AGENT_SDK_CLIENT_APP: `scriptorium/${version}` }
  const others = ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY']
  // a login or token from elsewhere must not be what pays for, or speaks in, a chat on the key; nor a stray key in a chat on the plan
  for (const name of [...others, ...(apiKey ? ['CLAUDE_CODE_OAUTH_TOKEN'] : ['ANTHROPIC_API_KEY'])]) delete out[name]
  if (apiKey) out.ANTHROPIC_API_KEY = apiKey
  // nor is this a session inside another: the app may have been started from a terminal that Claude Code runs in
  for (const name of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT']) delete out[name]
  return out
}

/** What Claude's process says it is running on, in the words the window uses; null when it is signed in to nothing. */
export function runsOn(account: { subscriptionType?: string; apiKeySource?: string; apiProvider?: string } | undefined, platform = process.platform): string | null {
  const { subscriptionType, apiKeySource, apiProvider } = account ?? {}
  if (apiProvider && apiProvider !== 'firstParty') return `${apiProvider}, as Claude Code is set up on this ${platform === 'win32' ? 'PC' : 'Mac'}`
  if (subscriptionType) return `your ${/plan$/i.test(subscriptionType) ? subscriptionType : subscriptionType + ' plan'}`
  if (apiKeySource === '/login managed key') return 'your Anthropic Console account, billed for what it uses'
  if (apiKeySource && apiKeySource !== 'none') return `an API key set up in Claude Code (${apiKeySource})`
  return null
}

export const CLAUDE_SIGN_IN = process.platform === 'win32'
  ? 'Claude Code is not signed in on this PC. Open PowerShell or Windows Terminal, run "claude", and sign in with your Claude account; then choose Check again. Or use an Anthropic API key instead.'
  : 'Claude Code is not signed in on this Mac. Open Terminal, run "claude", and sign in with your Claude account; then choose Check again. Or use an Anthropic API key instead.'

export class ClaudeSession implements ChatSession {
  phase: ChatPhase = 'off'
  sessionId: string | null = null
  private inbox = new Inbox()
  private q: Query | null = null
  private asks = new Map<string, (answer: ChatAnswer | null) => void>()
  private askSeq = 0
  /** Settles once the process has said what it runs on: true if that is what the author chose. */
  private ready: Promise<boolean> = Promise.resolve(false)
  private stderrTail = ''
  private ended = false
  /** The author stopped the turn under way: however it ends, that is not a failure. */
  private stopping = false
  // The SDK can announce a session while warming up. Preserve the previous
  // resumable chat until this one has received an actual message.
  private sentMessage = false
  /** The mode Claude's process was last put in. */
  private modeSent: ChatMode | null = null
  /** A mode the process did not take up, said once. */
  private modeRefused: ChatMode | null = null

  constructor(private readonly o: ClaudeSetup) {}

  private modeNow(): ChatMode {
    return effectiveMode(this.o.mode(), this.o.agent?.access)
  }

  /** Start Claude's process and begin listening. Nothing is sent to Anthropic until the first message. */
  start(): void {
    if (this.q) return
    this.setPhase('starting')
    const o = this.o
    const readOnly = o.agent?.access === 'read-only'
    const options: Options = {
      cwd: o.cwd,
      env: claudeEnv(o.env, o.apiKey),
      ...(o.model ? { model: o.model } : {}),
      ...(o.effort ? { effort: o.effort as NonNullable<Options['effort']> } : {}),
      // the mode chosen in the window, capped by the active agent's access ceiling
      permissionMode: claudeMode((this.modeSent = this.modeNow())),
      canUseTool: this.ask,
      ...(o.review ? {
        tools: ['Read', 'Grep', 'Glob'],
        allowedTools: ['Read', 'Grep', 'Glob'],
        strictMcpConfig: true,
        settingSources: [],
      } : o.privateDraft ? {
        allowedTools: READ_ONLY,
        strictMcpConfig: true,
        settingSources: [],
      } : {
        allowedTools: ['mcp__app__*', ...READ_ONLY],
        settingSources: ['user', 'project', 'local'],
        mcpServers: { app: this.appTools() },
      }),
      ...(readOnly ? { disallowedTools: ['Edit', 'Write', 'NotebookEdit'] } : {}),
      ...(o.agent?.qmdCodeOnly ? { hooks: { PreToolUse: [{ matcher: 'Read|Bash|Edit|Write', hooks: [this.qmdCodeOnlyHook] }] } } : {}),
      includePartialMessages: true,
      systemPrompt: { type: 'preset', preset: 'claude_code', append: composePrompt(!o.review && !o.privateDraft, o.agent) },
      stderr: (data) => (this.stderrTail = (this.stderrTail + data).slice(-3000)),
      ...(o.resume ? { resume: o.resume } : {}),
      ...(o.executable ? { pathToClaudeCodeExecutable: o.executable } : {}),
      ...(!o.review && !o.privateDraft && o.plugin ? { plugins: [{ type: 'local' as const, path: o.plugin }] } : {}),
    }
    try {
      this.q = o.sdk.query({ prompt: this.inbox, options })
    } catch (e) {
      this.end(e instanceof Error ? e.message : String(e))
      return
    }
    this.ready = this.check(this.q)
    void this.listen(this.q)
  }

  /** Before a word goes to Anthropic: is this process on what the author chose, and on nothing else? */
  private async check(q: Query): Promise<boolean> {
    try {
      const init = await q.initializationResult()
      if (this.ended) return false
      const { apiKeySource, apiProvider } = init.account ?? {}
      let account: string
      if (this.o.apiKey) {
        if (apiKeySource !== 'ANTHROPIC_API_KEY' || (apiProvider !== undefined && apiProvider !== 'firstParty')) {
          // never a claude.ai login, another token, or a cloud provider found on this computer
          this.end(`Claude did not start on your API key (it reported "${apiKeySource ?? 'none'}"), so nothing was sent and the chat was stopped. Check the key in Settings.`)
          return false
        }
        account = 'your Anthropic API key, billed for what it uses'
      } else {
        const found = runsOn(init.account)
        if (!found) {
          this.o.onFound({ state: 'signed-out', account: null, help: CLAUDE_SIGN_IN })
          this.end(CLAUDE_SIGN_IN)
          return false
        }
        account = found
      }
      this.o.onFound({
        state: 'ready',
        account,
        help: null,
        models: (init.models ?? []).map(
          (m): ChatModel => ({
            value: m.value,
            name: m.displayName,
            description: m.description,
            resolved: m.resolvedModel ?? null,
            efforts: (m.supportsEffort ? (m.supportedEffortLevels ?? []) : []).map((value) => ({ value, description: '' })),
            defaultEffort: null,
            auto: m.supportsAutoMode ?? null,
          }),
        ),
      })
      if (this.phase === 'starting') this.setPhase('idle')
      return true
    } catch (e) {
      if (!this.ended) {
        const why = e instanceof Error ? e.message : String(e)
        const tail = this.stderrTail.trim().split('\n').slice(-4).join('\n')
        this.end(`Claude could not start: ${why}${tail ? '\n' + tail : ''}`)
      }
      return false
    }
  }

  /** Say something to Claude. One turn at a time: the window holds anything typed meanwhile. */
  async send(text: string): Promise<void> {
    if (this.ended) return
    this.start()
    this.stopping = false
    this.setPhase('running')
    if (!(await this.ready) || this.ended) return
    // the mode may have been changed since the last message, or the model may be one that cannot do the mode chosen
    await this.modeChanged()
    if (this.ended) return
    if (this.stopping) {
      this.stopping = false
      this.o.emit({ type: 'result', ok: false, stopped: true, costUsd: 0, seconds: 0 })
      this.setPhase('idle')
      return
    }
    if (!this.sentMessage && this.sessionId) this.o.onSession(this.sessionId)
    if (!this.sentMessage && !this.o.resume) text = withConversation(text, this.o.history)
    this.sentMessage = true
    this.inbox.push(text)
  }

  /** Stop the turn under way. The chat stays, for the next message. */
  async interrupt(): Promise<void> {
    if (this.phase !== 'running') return
    this.stopping = true
    for (const resolve of this.asks.values()) resolve(null)
    await this.q?.interrupt().catch(() => {})
  }

  async setModel(model: string | null): Promise<void> {
    await this.q?.setModel(model ?? undefined)
  }

  /** Null goes back to the model's own level. */
  async setEffort(effort: string | null): Promise<void> {
    await this.q?.applyFlagSettings({ effortLevel: effort as 'low' | 'medium' | 'high' | 'xhigh' | 'max' | null })
  }

  /** Put Claude's process in the mode the author has chosen (capped by agent access), if not in it already. */
  async modeChanged(): Promise<void> {
    const mode = this.modeNow()
    if (!this.q || this.ended || mode === this.modeSent) return
    this.modeSent = mode
    try {
      await this.q.setPermissionMode(claudeMode(mode))
    } catch (e) {
      // the process stays in the mode it had, which asks at least as much as the one wanted
      this.note(`Claude Code could not be put in “${MODE_TITLES[mode]}”: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  answer(id: string, answer: ChatAnswer): void {
    this.asks.get(id)?.(answer)
  }

  close(): void {
    if (this.ended) return
    this.end()
  }

  /** The earlier messages of the chat this one goes on from, to show above the ones to come. */
  async past(): Promise<ChatPast[]> {
    if (!this.o.resume) return []
    const messages = await this.o.sdk.getSessionMessages(this.o.resume, { dir: this.o.cwd, limit: 400 })
    const out: ChatPast[] = []
    for (const m of messages) {
      if (m.type !== 'user' && m.type !== 'assistant') continue
      // a user turn that is only a tool's result is not something the author said; nor is the window's own context block
      const text = withoutContext(textOf((m.message as { content?: unknown } | null)?.content))
      if (text) out.push({ role: m.type, text })
    }
    return out
  }

  // -------------------------------------------------------------------------

  private setPhase(phase: ChatPhase, error?: string): void {
    this.phase = phase
    this.o.emit({ type: 'phase', phase, ...(error ? { error } : {}) })
  }

  private note(text: string): void {
    this.o.emit({ type: 'note', text })
  }

  /** Claude's process says which mode it is in at the start of each turn: if that is not the one asked for, say so once. */
  private heard(mode: string | undefined): void {
    const wanted = this.modeSent
    if (!wanted || !mode || mode === claudeMode(wanted)) {
      if (mode && wanted && mode === claudeMode(wanted)) this.modeRefused = null
      return
    }
    if (this.modeRefused === wanted) return
    this.modeRefused = wanted
    const now = windowMode(mode)
    this.note(`Claude Code did not take up “${MODE_TITLES[wanted]}” here: it is in ${now ? `“${MODE_TITLES[now]}”` : `its own “${mode}” mode`}, and will ask accordingly.`)
  }

  private end(error?: string): void {
    this.ended = true
    for (const resolve of this.asks.values()) resolve(null)
    this.inbox.close()
    try {
      this.q?.close()
    } catch {
      // already gone
    }
    this.q = null
    this.setPhase('off', error)
  }

  private async listen(q: Query): Promise<void> {
    try {
      for await (const message of q) {
        if (this.ended) return
        this.take(message)
      }
      if (!this.ended) this.end()
    } catch (e) {
      if (this.ended) return
      const why = e instanceof Error ? e.message : String(e)
      const tail = this.stderrTail.trim().split('\n').slice(-4).join('\n')
      this.end(tail && !why.includes(tail) ? `${why}\n${tail}` : why)
    }
  }

  private take(m: SDKMessage): void {
    const emit = this.o.emit
    switch (m.type) {
      case 'system':
        // a change of mode is reported as it happens, where the process reports it at all
        if (m.subtype === 'status' && m.permissionMode) this.heard(m.permissionMode)
        if (m.subtype !== 'init') return
        if (this.o.apiKey && m.apiKeySource !== 'ANTHROPIC_API_KEY') {
          // checked before the first message too; this is what the turn itself reports
          this.end(`Claude did not run on your API key (it reported "${m.apiKeySource}"), so the chat was stopped. Check the key in Settings.`)
          return
        }
        this.sessionId = m.session_id
        if (this.sentMessage) this.o.onSession(m.session_id)
        emit({ type: 'init', sessionId: m.session_id, model: m.model, skills: m.skills ?? [], plugins: (m.plugins ?? []).map((p) => p.name) })
        this.heard(m.permissionMode)
        return
      case 'stream_event':
        // the main conversation's words as they come; a helper agent's are not shown
        if (m.parent_tool_use_id === null && m.event.type === 'content_block_delta' && m.event.delta.type === 'text_delta') {
          emit({ type: 'delta', text: m.event.delta.text })
        }
        return
      case 'assistant': {
        if (m.parent_tool_use_id !== null) return
        const blocks: ChatBlock[] = []
        for (const block of m.message.content) {
          if (block.type === 'text' && block.text) blocks.push({ kind: 'text', text: block.text })
          else if (block.type === 'tool_use') {
            const input = (block.input ?? {}) as Record<string, unknown>
            const edit = callEdit(this.o.cwd, block.name, input)
            blocks.push({ kind: 'tool', id: block.id, name: block.name, input, ...(edit ? { edits: [edit] } : {}) })
          }
        }
        if (blocks.length) emit({ type: 'assistant', id: m.uuid, blocks })
        return
      }
      case 'user': {
        if (m.parent_tool_use_id !== null || !Array.isArray(m.message.content)) return
        for (const block of m.message.content) {
          if (block.type === 'tool_result') {
            emit({ type: 'tool-result', toolId: block.tool_use_id, ok: block.is_error !== true, text: resultText(block.content) })
          }
        }
        return
      }
      case 'result': {
        const stopped = this.stopping
        this.stopping = false
        const ok = stopped || (m.subtype === 'success' && !m.is_error)
        const error = ok ? undefined : m.subtype === 'success' ? m.result : m.errors.join('\n') || m.subtype.replace(/_/g, ' ')
        emit({
          type: 'result',
          ok,
          costUsd: m.total_cost_usd,
          seconds: Math.round(m.duration_ms / 100) / 10,
          ...(error ? { error } : {}),
          ...(stopped ? { stopped } : {}),
        })
        this.setPhase('idle')
        return
      }
    }
  }

  /** The pre-tool hook also covers edits for which the SDK skips canUseTool. */
  private async qmdProblem(tool: string, args: Record<string, unknown>): Promise<string | null> {
    const file = typeof args.file_path === 'string' ? args.file_path : ''
    if (tool === 'Read') {
      const check = qmdReadCheck(this.o.cwd, file, { offset: args.offset, limit: args.limit })
      if (!check.allowed) return check.reason
    }
    if (tool === 'Bash' && typeof args.command === 'string') return qmdBashDumpBlocked(args.command)
    if ((tool === 'Edit' || tool === 'Write') && /\.qmd$/i.test(file)) {
      const now = await readNow(this.o.cwd, file)
      const after = editedText(now.text, tool, args)
      if (!now.exists || after === null || !qmdCodeEditAllowed(now.text, after)) return QMD_EDIT_DENIAL
    }
    return null
  }

  private qmdCodeOnlyHook: HookCallback = async (input) => {
    if (input.hook_event_name !== 'PreToolUse') return {}
    const args = (input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : {}) as Record<string, unknown>
    const reason = await this.qmdProblem(input.tool_name, args)
    if (!reason) return {}
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }
  }

  /** Put a tool call, or Claude's questions, to the author and wait for their say. */
  private ask: CanUseTool = async (tool, input, options): Promise<PermissionResult> => {
    if (this.o.agent?.qmdCodeOnly) {
      const reason = await this.qmdProblem(tool, input)
      if (reason) return { behavior: 'deny', message: reason }
    }
    if (this.o.agent?.access === 'read-only') {
      const mutatesFile = tool === 'Edit' || tool === 'Write' || tool === 'NotebookEdit'
      if (tool === 'Bash' && !options.blockedPath && typeof input.command === 'string' &&
          Object.keys(input).every((key) => ['command', 'description', 'timeout'].includes(key)) &&
          inspectionCommand(this.o.cwd, input.command)) return { behavior: 'allow', updatedInput: input }
      if (mutatesFile || tool === 'Bash') return { behavior: 'deny', message: READ_ONLY_DENIAL }
    }
    const id = String(++this.askSeq)
    const ask: ChatAsk =
      tool === 'AskUserQuestion'
        ? { kind: 'question', toolId: options.toolUseID, questions: questionsOf(input) }
        : {
            kind: 'tool',
            tool,
            toolId: options.toolUseID,
            title: options.title ?? null,
            input,
            canAlways: !options.suppressAlwaysAllowRule && !!options.suggestions?.length,
            edits: await editPreview(this.o.cwd, tool, input).then((edit) => (edit ? [edit] : [])),
          }
    this.o.emit({ type: 'ask', id, ask })
    const answer = await new Promise<ChatAnswer | null>((resolve) => {
      this.asks.set(id, resolve)
      options.signal.addEventListener('abort', () => resolve(null), { once: true })
    })
    this.asks.delete(id)
    if (answer === null) {
      this.o.emit({ type: 'ask-closed', id })
      return { behavior: 'deny', message: 'The request was withdrawn before the author answered.' }
    }
    if ('answers' in answer) return { behavior: 'allow', updatedInput: { questions: input.questions, answers: answer.answers } }
    if ('deny' in answer) return { behavior: 'deny', message: answer.deny.trim() || 'The author declined this.' }
    if (answer.allow === 'always' && options.suggestions?.length) {
      // for the rest of this chat only: nothing is written to the paper's or the author's settings
      return { behavior: 'allow', updatedInput: input, updatedPermissions: options.suggestions.map((s) => ({ ...s, destination: 'session' as const })) }
    }
    return { behavior: 'allow', updatedInput: input }
  }

  /** The tools through which Claude sees and points at what the window shows. */
  private appTools() {
    const { tool, createSdkMcpServer } = this.o.sdk
    const call = (name: AppToolName) => async (args: Record<string, unknown>) => {
      try {
        const value = await this.o.callWindow(name, args)
        return { content: [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value, null, 1) }] }
      } catch (e) {
        return { content: [{ type: 'text' as const, text: e instanceof Error ? e.message : String(e) }], isError: true }
      }
    }
    return createSdkMcpServer({
      name: 'app',
      version: '1.0.0',
      instructions: 'What the author sees in the Scriptorium window, and ways to show them something in it.',
      tools: [
        tool(
          'editor_state',
          'What the author has in front of them in the Scriptorium window: the file shown in the editor, the line the cursor is on and its text, any selected text, the files open in tabs, the files with unsaved edits, the review comment selected, and the document the preview shows.',
          {},
          call('editor_state'),
        ),
        tool(
          'open_location',
          'Show a file of the paper in the editor, scrolled to a line and with that line flashed, so the author looks at it. Use it after an edit, or to point at a passage.',
          {
            file: z.string().describe('Path of the file from the paper folder, e.g. sections/_methods.qmd'),
            line: z.number().int().positive().optional().describe('The line to show (1 is the first line)'),
          },
          call('open_location'),
        ),
        tool(
          'show_comment',
          'Select a review comment by its ID (e.g. JD2.42). The editor goes to its sentence and highlights the marker. The author can click it to open the thread.',
          { id: z.string().describe('The comment ID, as the ledger has it') },
          call('show_comment'),
        ),
        tool('refresh_preview', 'Render the preview of the paper again now (it already renders by itself whenever a file is saved).', {}, call('refresh_preview')),
      ],
    })
  }
}

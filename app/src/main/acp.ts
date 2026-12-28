/** An assistant that speaks the Agent Client Protocol: Google's, through its
 * Antigravity command-line agent (`agy acp`).
 *
 * ACP is the open protocol editors use to drive a command-line agent: JSON-RPC
 * over stdio, a session per conversation, the agent's words and tool calls as
 * `session/update` notifications, and a `session/request_permission` request
 * before anything that changes the paper. The agent is signed in by the author
 * (their Google account, in that program); the app only starts it.
 *
 * Scriptorium handles Auto locally. Only recognisable inspection calls pass without a prompt.
 */

import { geminiInspection } from './inspection'
import { qmdCodeEditAllowed } from '@shared/qmdCells'
import { QMD_EDIT_DENIAL, qmdBashDumpBlocked, qmdReadCheck } from './qmdScope'
import { RpcFailure } from '@shared/jsonrpc'
import type { ChatAnswer, ChatAsk, ChatModel, ChatPast, ChatPhase, EditPreview, EffortLevel } from '@shared/types'
import { version } from '../../package.json'
import { assistantEnv } from './env'
import { clip, composePrompt, effectiveMode, paperFile, paperPath, preview, readNow, withConversation, withoutContext, wrapAgentPrelude, type ChatSession, type ChatSetup, type Found } from './assistant'
import { Peer, resolveCommand } from './peer'
import { execTool } from './proc'

export interface AcpSetup extends ChatSetup {
  /** The command that starts the agent in ACP mode: "agy acp". */
  command: string
  /** What the window calls the program, for what it says when something is wrong. */
  engine: string
}

export const ACP_MISSING = process.platform === 'win32'
  ? 'The Antigravity command-line agent is not installed on this PC. Install it from antigravity.google, run "agy" once in PowerShell or Windows Terminal and sign in with Google; then choose Check again.'
  : 'The Antigravity command-line agent is not installed on this Mac. Install it from antigravity.google, run "agy" once in Terminal and sign in with Google; then choose Check again.'
export const ACP_OLD = process.platform === 'win32'
  ? 'The Antigravity command-line agent on this PC is too old to be driven from another app. Run "agy update" in PowerShell or Windows Terminal, then choose Check again.'
  : 'The Antigravity command-line agent on this Mac is too old to be driven from another app. Run "agy update" in Terminal, then choose Check again.'
export const ACP_SIGN_IN = process.platform === 'win32'
  ? 'Antigravity is not signed in. Open PowerShell or Windows Terminal, run "agy", and sign in with your Google account; then choose Check again.'
  : 'Antigravity is not signed in. Open Terminal, run "agy", and sign in with your Google account; then choose Check again.'

const CLIENT = { name: 'scriptorium', title: 'Scriptorium', version }

interface ConfigOption {
  id: string
  name?: string
  category?: string
  currentValue?: string
  options?: ({ value: string; name?: string; description?: string } | { group?: string; name?: string; options?: { value: string; name?: string; description?: string }[] })[]
}

interface ToolCall {
  toolCallId: string
  title?: string
  kind?: string
  status?: string
  content?: { type: string; path?: string; oldText?: string | null; newText?: string; content?: { type?: string; text?: string } }[]
  locations?: { path: string; line?: number }[]
  rawInput?: Record<string, unknown>
  rawOutput?: unknown
}

interface PermissionOption {
  optionId: string
  name: string
  kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always'
}

/** The choices of a select option, whether it lists them flat or in groups. */
function choices(option: ConfigOption | undefined): { value: string; name?: string; description?: string }[] {
  const out: { value: string; name?: string; description?: string }[] = []
  for (const entry of option?.options ?? []) {
    if ('value' in entry && typeof entry.value === 'string') out.push(entry)
    else if ('options' in entry) out.push(...(entry.options ?? []))
  }
  return out
}

/** The models and thinking levels a session offers, from its configuration options. */
export function acpModels(options: ConfigOption[] | undefined): { models: ChatModel[]; model: ConfigOption | null; effort: ConfigOption | null } {
  const model = options?.find((o) => o.category === 'model') ?? null
  const effort = options?.find((o) => o.category === 'thought_level') ?? null
  const efforts: EffortLevel[] = choices(effort ?? undefined).map((c) => ({ value: c.value, description: c.description ?? '' }))
  const models = choices(model ?? undefined).map(
    (c): ChatModel => ({ value: c.value, name: c.name ?? c.value, description: c.description ?? '', resolved: null, efforts, defaultEffort: effort?.currentValue ?? null }),
  )
  return { models, model, effort }
}

/** A tool call as the chat shows it. */
export function acpTool(call: ToolCall): { name: string; input: Record<string, unknown> } {
  const raw = call.rawInput ?? {}
  const file = call.locations?.[0]?.path ?? call.content?.find((c) => c.type === 'diff')?.path ?? (typeof raw.path === 'string' ? raw.path : typeof raw.file_path === 'string' ? raw.file_path : '')
  switch (call.kind) {
    case 'execute':
      return { name: 'Bash', input: { command: typeof raw.command === 'string' ? raw.command : typeof raw.CommandLine === 'string' ? raw.CommandLine : (call.title ?? '') } }
    case 'edit':
    case 'delete':
    case 'move':
      return { name: 'Edit', input: { file_path: file } }
    case 'read':
      return { name: 'Read', input: { file_path: file || (call.title ?? '') } }
    case 'search':
      return { name: 'Grep', input: { pattern: typeof raw.pattern === 'string' ? raw.pattern : typeof raw.query === 'string' ? raw.query : (call.title ?? '') } }
    case 'fetch':
      return { name: 'WebFetch', input: { url: typeof raw.url === 'string' ? raw.url : (call.title ?? '') } }
  }
  return { name: call.title || 'Tool', input: raw }
}

/** What a tool call gave back, as text. */
function outputOf(call: ToolCall): string {
  const text = (call.content ?? [])
    .map((c) => (c.type === 'content' ? (c.content?.text ?? '') : c.type === 'diff' ? `Changed ${c.path ?? 'a file'}.` : ''))
    .filter(Boolean)
    .join('\n')
  if (text) return clip(text)
  return call.rawOutput == null ? '' : clip(typeof call.rawOutput === 'string' ? call.rawOutput : JSON.stringify(call.rawOutput))
}

/** The models a command prints one to a line, as "id<tab>name". */
export function parseModelList(text: string): ChatModel[] {
  return text
    .split('\n')
    .map((line) => /^(\S+)\t(.+)$/.exec(line.trim()))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => ({ value: m[1], name: m[2].trim(), description: '', resolved: null, efforts: [], defaultEffort: null }))
}

/** Whether a program's own help mentions an ACP mode.
 *
 * This is asked before a single line is written to the program, so that the protocol's opening
 * line can never reach one that does not speak it: a command-line agent reads prompts from its
 * input, and what an older or different one would do with that line is not something to find out. */
export function helpMentionsAcp(help: string): boolean {
  return /(^|\s)acp(\s|$)/m.test(help)
}

function speaksAcp(found: { program: string; args: string[] }, env: NodeJS.ProcessEnv, cwd: string): Promise<boolean> {
  const args = [...found.args.filter((arg) => arg !== 'acp'), '--help']
  return new Promise((resolve) => execTool(found.program, args, { env, cwd, timeout: 10_000 }, (_error, stdout, stderr) => resolve(helpMentionsAcp(`${stdout ?? ''}\n${stderr ?? ''}`))))
}

/** See whether the agent is here and can be driven; with `modelsCommand`, also ask it which models the account has. */
export async function lookAtAcp(command: string, env: NodeJS.ProcessEnv, cwd: string, modelsCommand?: string): Promise<Found> {
  const found = resolveCommand(command, env)
  if (!found) return { state: 'missing', account: null, help: ACP_MISSING }
  if (!(await speaksAcp(found, env, cwd))) return { state: 'missing', account: null, help: ACP_OLD }
  const speaks = await new Promise<Found | null>((resolve) => {
    let settled = false
    const done = (value: Found | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      peer.stop()
      resolve(value)
    }
    const peer = new Peer(found.program, found.args, cwd, env, {
      notification: () => {},
      request: () => {
        throw new Error('not now')
      },
      // a program that does not know the "acp" word says so and leaves
      gone: () => done({ state: 'missing', account: null, help: ACP_OLD }),
    })
    const timer = setTimeout(() => done({ state: 'unknown', help: 'Antigravity did not answer in time.' }), 15_000)
    peer.start()
    peer
      .request('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: CLIENT })
      .then(() => done(null))
      .catch(() => done({ state: 'missing', account: null, help: ACP_OLD }))
  })
  if (speaks) return speaks
  const lister = modelsCommand ? resolveCommand(modelsCommand, env) : null
  const models = lister
    ? await new Promise<ChatModel[]>((resolve) => execTool(lister.program, lister.args, { env, cwd, timeout: 20_000 }, (_error, stdout) => resolve(parseModelList(stdout))))
    : []
  return { state: 'ready', account: 'your Google account', help: null, ...(models.length ? { models } : {}) }
}

export class AcpSession implements ChatSession {
  phase: ChatPhase = 'off'
  sessionId: string | null = null
  private peer: Peer | null = null
  private ready: Promise<boolean> = Promise.resolve(false)
  private model: string | null
  private effort: string | null
  private modelOption: ConfigOption | null = null
  private effortOption: ConfigOption | null = null
  private asks = new Map<string, (answer: ChatAnswer | null) => void>()
  private askSeq = 0
  /** Tool calls seen so far, each with everything said about it. */
  private calls = new Map<string, ToolCall>()
  private shown = new Set<string>()
  /** Words gathered while an old chat is replayed, rather than shown as new. */
  private replay: ChatPast[] | null = null
  private told = false
  private canLoad = false
  /** Why the author refused something: said to the agent as the next message, once the turn has stopped. */
  private followUp: string | null = null
  private ended = false
  private started = false
  private stopping = false

  constructor(private readonly o: AcpSetup) {
    this.model = o.model
    this.effort = o.effort
  }

  start(): void {
    if (this.started || this.ended) return
    this.started = true
    this.setPhase('starting')
    const found = resolveCommand(this.o.command, this.o.env)
    if (!found) {
      this.o.onFound({ state: 'missing', account: null, help: ACP_MISSING })
      this.end(ACP_MISSING)
      return
    }
    this.ready = this.check(found)
  }

  private async check(found: { program: string; args: string[] }): Promise<boolean> {
    // nothing is written to a program that has not said it speaks the protocol
    if (!(await speaksAcp(found, this.o.env, this.o.cwd))) {
      if (!this.ended) {
        this.o.onFound({ state: 'missing', account: null, help: ACP_OLD })
        this.end(ACP_OLD)
      }
      return false
    }
    if (this.ended) return false
    const peer = new Peer(found.program, found.args, this.o.cwd, assistantEnv(this.o.env), {
      notification: (method, params) => this.take(method, (params ?? {}) as Record<string, unknown>),
      request: (method, params) => this.asked(method, (params ?? {}) as Record<string, unknown>),
      gone: (why) => {
        if (!this.ended) this.end(why ? `${this.o.engine} stopped. ${why}` : undefined)
      },
    })
    this.peer = peer
    peer.start()
    try {
      const hello = await peer.request<{ agentCapabilities?: { loadSession?: boolean } }>('initialize', {
        protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: CLIENT,
      })
      this.canLoad = hello.agentCapabilities?.loadSession === true
      if (this.ended) return false
      if (this.phase === 'starting') this.setPhase('idle')
      return true
    } catch {
      if (!this.ended) {
        this.o.onFound({ state: 'missing', account: null, help: ACP_OLD })
        this.end(ACP_OLD)
      }
      return false
    }
  }

  /** The session is made with the first message, so a chat that was only opened leaves nothing in the agent's history. */
  private async openSession(peer: Peer): Promise<void> {
    const where = { cwd: this.o.cwd, mcpServers: [] }
    let answer: { sessionId?: string; configOptions?: ConfigOption[] }
    try {
      if (this.o.resume && (this.canLoad || !this.o.history?.length)) {
        this.replay = []
        try {
          answer = await peer.request('session/load', { sessionId: this.o.resume, ...where })
          answer.sessionId ??= this.o.resume
          this.told = true
        } catch (cause) {
          if (!(cause instanceof RpcFailure) || !this.o.history?.length || cause.code === -32000 || /auth|sign.?in|log.?in/i.test(cause.message)) throw cause
          this.replay = null
          answer = await peer.request('session/new', where)
        }
      } else answer = await peer.request('session/new', where)
    } catch (e) {
      // not signed in: that is done in the agent's own program, never here
      if (e instanceof RpcFailure && (e.code === -32000 || /auth|sign.?in|log.?in/i.test(e.message))) {
        this.o.onFound({ state: 'signed-out', account: null, help: `${ACP_SIGN_IN} (${e.message})` })
      }
      throw e
    }
    this.sessionId = answer.sessionId ?? null
    if (!this.sessionId) throw new Error(`${this.o.engine} did not open a chat.`)
    this.options(answer.configOptions)
    this.o.onSession(this.sessionId)
    // the author's choices, where the agent offers them
    if (this.model && this.modelOption && this.modelOption.currentValue !== this.model) await this.set(this.modelOption, this.model)
    if (this.effort && this.effortOption && this.effortOption.currentValue !== this.effort) await this.set(this.effortOption, this.effort)
    this.o.emit({ type: 'init', sessionId: this.sessionId, model: this.modelOption?.currentValue ?? this.model ?? '', skills: [], plugins: [] })
  }

  private options(list: ConfigOption[] | undefined): void {
    if (!list) return
    const { models, model, effort } = acpModels(list)
    this.modelOption = model
    this.effortOption = effort
    if (models.length) this.o.onFound({ state: 'ready', help: null, models })
  }

  private async set(option: ConfigOption, value: string): Promise<void> {
    const answer = await this.peer?.request<{ configOptions?: ConfigOption[] }>('session/set_config_option', { sessionId: this.sessionId, configId: option.id, value }).catch(() => null)
    if (answer?.configOptions) this.options(answer.configOptions)
  }

  async send(text: string): Promise<void> {
    if (this.ended) return
    this.start()
    this.stopping = false
    this.setPhase('running')
    if (!(await this.ready) || this.ended || !this.peer) return
    const started = Date.now()
    try {
      if (!this.sessionId) await this.openSession(this.peer)
      let next: string | null = text
      let reason = 'end_turn'
      while (next !== null && !this.ended && !this.stopping) {
        // the protocol has no place for standing instructions: they go ahead of the first message
        let prompt = next
        if (!this.told) {
          if (this.o.history?.length) {
            this.o.emit({ type: 'note', text: 'Gemini started a new session with the recent messages from this chat.' })
          }
          prompt = wrapAgentPrelude(composePrompt(false, this.o.agent), withConversation(next, this.o.history))
        }
        this.told = true
        this.replay = null
        const answer: { stopReason?: string } = await this.peer.request('session/prompt', { sessionId: this.sessionId, prompt: [{ type: 'text', text: prompt }] })
        reason = answer.stopReason ?? 'end_turn'
        next = this.followUp
        this.followUp = null
      }
      if (this.ended) return
      const stopped = this.stopping
      this.stopping = false
      const ok = stopped || reason === 'end_turn' || reason === 'cancelled'
      const error = ok ? undefined : reason === 'refusal' ? 'It declined to answer.' : `The turn ended early (${reason.replace(/_/g, ' ')}).`
      this.o.emit({ type: 'result', ok, costUsd: 0, seconds: Math.round((Date.now() - started) / 100) / 10, ...(error ? { error } : {}), ...(stopped ? { stopped } : {}) })
      this.setPhase('idle')
    } catch (e) {
      if (this.ended) return
      this.o.emit({ type: 'result', ok: false, costUsd: 0, seconds: 0, error: e instanceof Error ? e.message : String(e) })
      this.setPhase('idle')
    }
  }

  async interrupt(): Promise<void> {
    if (this.phase !== 'running') return
    this.stopping = true
    this.followUp = null
    for (const resolve of this.asks.values()) resolve(null)
    if (this.sessionId) this.peer?.notify('session/cancel', { sessionId: this.sessionId })
  }

  async setModel(model: string | null): Promise<void> {
    this.model = model
    if (model && this.sessionId && this.modelOption) await this.set(this.modelOption, model)
  }

  async setEffort(effort: string | null): Promise<void> {
    this.effort = effort
    if (effort && this.sessionId && this.effortOption) await this.set(this.effortOption, effort)
  }

  /** The mode is the app's own to keep here: it is read each time the agent asks. */
  async modeChanged(): Promise<void> {}

  answer(id: string, answer: ChatAnswer): void {
    this.asks.get(id)?.(answer)
  }

  /** Loading an old chat makes the agent say it over again: those words are its past. */
  async past(): Promise<ChatPast[]> {
    if (!this.o.resume || !(await this.ready) || !this.peer) return []
    if (!this.sessionId) await this.openSession(this.peer)
    const past = this.replay ?? []
    this.replay = null
    return past.map((m) => ({ ...m, text: m.role === 'user' ? withoutContext(m.text) : m.text.trim() })).filter((m) => m.text)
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

  private take(method: string, p: Record<string, unknown>): void {
    if (method !== 'session/update') return
    const update = (p.update ?? {}) as Record<string, unknown> & { sessionUpdate?: string; content?: { type?: string; text?: string }; configOptions?: ConfigOption[] }
    const text = update.content?.type === 'text' ? (update.content.text ?? '') : ''
    switch (update.sessionUpdate) {
      case 'user_message_chunk':
      case 'agent_message_chunk': {
        if (!text) return
        const role = update.sessionUpdate === 'user_message_chunk' ? 'user' : 'assistant'
        if (this.replay) {
          const last = this.replay[this.replay.length - 1]
          if (last?.role === role) last.text += text
          else this.replay.push({ role, text })
        } else if (role === 'assistant') this.o.emit({ type: 'delta', text })
        return
      }
      case 'tool_call':
      case 'tool_call_update': {
        if (this.replay) return
        const id = String(update.toolCallId ?? '')
        const call: ToolCall = { ...this.calls.get(id), ...(update as unknown as ToolCall), toolCallId: id }
        this.calls.set(id, call)
        this.show(call)
        if (call.status === 'completed' || call.status === 'failed') {
          this.o.emit({ type: 'tool-result', toolId: id, ok: call.status === 'completed', text: outputOf(call) })
          this.calls.delete(id)
        }
        return
      }
      case 'config_option_update':
        this.options(update.configOptions)
        return
    }
  }

  /** A tool call takes its place in the chat the first time it is heard of. */
  private show(call: ToolCall): void {
    if (this.shown.has(call.toolCallId) || call.kind === 'think') return
    this.shown.add(call.toolCallId)
    const edits = this.editsOf(call)
    this.o.emit({ type: 'assistant', id: call.toolCallId, blocks: [{ kind: 'tool', id: call.toolCallId, ...acpTool(call), ...(edits.length ? { edits } : {}) }] })
  }

  /** The files a call would change, each as the agent says it is and would be. */
  private editsOf(call: ToolCall): EditPreview[] {
    return (call.content ?? [])
      .filter((c) => c.type === 'diff' && typeof c.path === 'string')
      .map((c) => preview(this.o.cwd, c.path!, c.oldText ?? '', c.newText ?? '', c.oldText == null))
      .filter((e): e is EditPreview => e !== null)
  }

  private async asked(method: string, p: Record<string, unknown>): Promise<unknown> {
    if (method !== 'session/request_permission') throw new RpcFailure(`Scriptorium does not answer ${method}.`, -32601)
    const options = (Array.isArray(p.options) ? p.options : []) as PermissionOption[]
    const update = (p.toolCall ?? {}) as ToolCall
    const call: ToolCall = { ...this.calls.get(update.toolCallId), ...update }
    this.calls.set(call.toolCallId, call)
    this.show(call)
    const pick = (...kinds: PermissionOption['kind'][]): PermissionOption | undefined => kinds.map((kind) => options.find((o) => o.kind === kind)).find(Boolean)
    const selected = (option: PermissionOption | undefined): unknown => (option ? { outcome: { outcome: 'selected', optionId: option.optionId } } : { outcome: { outcome: 'cancelled' } })

    const tool = acpTool(call)
    const edits = this.editsOf(call)
    const mode = this.o.mode()
    const diffs = (call.content ?? []).filter((c) => c.type === 'diff')
    const places = [...diffs.map((c) => c.path ?? ''), ...(call.locations ?? []).map((l) => l.path)]
    if (this.o.agent?.qmdCodeOnly) {
      const raw = call.rawInput ?? {}
      const rawPath = [raw.file_path, raw.path, raw.filePath, raw.absolute_path, raw.AbsolutePath].find((p): p is string => typeof p === 'string')
      if (call.kind === 'edit' || call.kind === 'delete' || call.kind === 'move' || diffs.length) {
        const relative = (file: string) => paperPath(this.o.cwd, file)
        for (const file of new Set([...places, rawPath ?? ''].map(relative))) {
          if (!/\.qmd$/i.test(file)) continue
          const changes = diffs.filter((d) => d.path && relative(d.path) === file)
          const now = await readNow(this.o.cwd, file)
          const change = changes[0]
          if (call.kind !== 'edit' || !now.exists || changes.length !== 1 || change.oldText !== now.text ||
              typeof change.newText !== 'string' || !qmdCodeEditAllowed(now.text, change.newText)) {
            this.o.emit({ type: 'note', text: QMD_EDIT_DENIAL })
            return selected(pick('reject_once', 'reject_always'))
          }
        }
      }
      if (call.kind === 'read') {
        const file = call.locations?.[0]?.path ?? rawPath ?? ''
        const check = qmdReadCheck(this.o.cwd, file, {
          offset: raw.offset,
          limit: raw.limit,
          startLine: raw.start_line ?? raw.StartLine,
          endLine: raw.end_line ?? raw.EndLine,
        })
        if (!check.allowed) return selected(pick('reject_once', 'reject_always'))
      }
      if (call.kind === 'execute') {
        const cmd = typeof raw.command === 'string' ? raw.command : typeof raw.CommandLine === 'string' ? raw.CommandLine : ''
        if (cmd && qmdBashDumpBlocked(cmd)) return selected(pick('reject_once', 'reject_always'))
      }
    }
    // Even in a locked agent, inspection does not grant permission to change anything.
    if (pick('allow_once') && geminiInspection(this.o.cwd, call, mode === 'auto' || this.o.agent?.access === 'read-only')) {
      return selected(pick('allow_once'))
    }
    if (this.o.agent?.access === 'read-only') {
      const mutating = call.kind === 'edit' || call.kind === 'delete' || call.kind === 'move' || edits.length > 0 || tool.name === 'Bash'
      if (mutating) return selected(pick('reject_once', 'reject_always'))
    }
    // Only explicit Accept edits can grant a single edit. Every file must be
    // shown as a diff and belong to the paper. Anything else needs the author's say.
    const plainEdit = call.kind === 'edit' && diffs.length > 0 && edits.length === diffs.length && places.every((file) => paperFile(this.o.cwd, file))
    if (effectiveMode(mode, this.o.agent?.access) === 'edits' && plainEdit && pick('allow_once')) return selected(pick('allow_once'))

    const ask: ChatAsk = {
      kind: 'tool',
      tool: edits.length ? 'Edit' : tool.name,
      toolId: call.toolCallId,
      title: call.title && tool.name !== 'Bash' && !edits.length ? call.title : null,
      input: tool.input,
      canOnce: !!pick('allow_once'),
      canAlways: tool.name !== 'Edit' && !edits.length && !!pick('allow_always'),
      edits,
    }
    const id = String(++this.askSeq)
    this.o.emit({ type: 'ask', id, ask })
    const answer = await new Promise<ChatAnswer | null>((resolve) => this.asks.set(id, resolve))
    this.asks.delete(id)
    if (answer === null) {
      this.o.emit({ type: 'ask-closed', id })
      return { outcome: { outcome: 'cancelled' } }
    }
    if ('allow' in answer) return selected(answer.allow === 'always' && ask.canAlways ? pick('allow_always') : pick('allow_once'))
    if ('deny' in answer && answer.deny.trim() && this.sessionId) {
      // the protocol's refusal carries no words: stop the turn, then say why
      this.followUp = `I declined that. ${answer.deny.trim()}`
      const sessionId = this.sessionId
      setTimeout(() => this.peer?.notify('session/cancel', { sessionId }), 50)
    }
    return selected(pick('reject_once', 'reject_always'))
  }
}

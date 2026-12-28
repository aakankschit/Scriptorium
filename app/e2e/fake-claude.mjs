// A stand-in for the Claude Agent SDK's query(), for the app's tests: no model, no
// network, no cost. It behaves as a session does (an init message, words that stream
// in, tool calls that need the author's say, questions, a result with a cost) and
// what it does is chosen by the first word of the author's message:
//
//   edit FILE: OLD => NEW   an Edit that needs accepting; the file is changed if it is
//   run COMMAND             a Bash call that needs allowing ("always" is remembered)
//
// It keeps to the permission mode it is given, as Claude Code does: in "acceptEdits" an edit is made
// without asking; in "auto" so is a command, unless it is one a careful check would stop at (it has
// "rm " in it), which is asked about. SCRIPTORIUM_FAKE_CLAUDE_AUTO=no makes it refuse "auto" and stay
// in the mode it had, saying so.
//
//   ask                     a question with two choices
//   window                  calls the app's tools over MCP, as Claude Code would
//   slow                    words that keep coming until the turn is stopped
//   fail                    a turn that ends in an error
//   anything else           is said back, with the context that came along
//
// SCRIPTORIUM_FAKE_CLAUDE_LOG names a folder: started.json says what the session was
// started with (never the key itself), and each chat's messages are kept there so a
// chat can be gone back to.

import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'

const LOG = process.env.SCRIPTORIUM_FAKE_CLAUDE_LOG
let starts = 0
const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max']
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const textOf = (content) => (typeof content === 'string' ? content : content.map((b) => b.text ?? '').join(''))
const kept = (id) => path.join(LOG ?? '.', `chat-${id}.json`)

export async function getSessionMessages(sessionId) {
  return LOG && existsSync(kept(sessionId)) ? JSON.parse(readFileSync(kept(sessionId), 'utf8')) : []
}

export function query({ prompt, options }) {
  const sessionId = options.resume ?? 'chat' + randomUUID().slice(0, 8)
  const out = []
  let wake = null
  let closed = false
  let stopped = false
  let abort = new AbortController()
  let cost = 0
  let alwaysBash = false
  let model = options.model
  const noAuto = process.env.SCRIPTORIUM_FAKE_CLAUDE_AUTO === 'no'
  let mode = options.permissionMode === 'auto' && noAuto ? 'default' : options.permissionMode
  const modes = [mode]
  /** Whether the session was handed an API key: without one it runs on the sign-in the test says Claude Code has. */
  const onKey = !!options.env?.ANTHROPIC_API_KEY
  let app = null
  const history = LOG && existsSync(kept(sessionId)) ? JSON.parse(readFileSync(kept(sessionId), 'utf8')) : []

  const emit = (message) => {
    out.push({ session_id: sessionId, uuid: randomUUID(), parent_tool_use_id: null, ...message })
    wake?.()
  }
  const keep = (type, text) => {
    history.push({ type, uuid: randomUUID(), session_id: sessionId, message: { role: type, content: [{ type: 'text', text }] }, parent_tool_use_id: null })
    if (LOG) writeFileSync(kept(sessionId), JSON.stringify(history))
  }
  const say = async (text) => {
    for (const chunk of text.match(/[\s\S]{1,14}/g) ?? []) {
      if (stopped) return
      emit({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: chunk } } })
      await sleep(12)
    }
    emit({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } })
    keep('assistant', text)
  }
  const use = (name, input) => {
    const id = 'tool' + randomUUID().slice(0, 8)
    emit({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } })
    return id
  }
  const gave = (id, text, failed = false) =>
    emit({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text, is_error: failed }] } })
  const permit = (name, input, toolUseID) =>
    options.canUseTool(name, input, {
      signal: abort.signal,
      toolUseID,
      suggestions: [{ type: 'addRules', rules: [{ toolName: name }], behavior: 'allow', destination: 'localSettings' }],
    })
  const result = (ok = true, error = null) => {
    cost += 0.0123
    emit({
      type: 'result',
      subtype: ok ? 'success' : 'error_during_execution',
      is_error: !ok,
      result: ok ? 'done' : '',
      errors: error ? [error] : [],
      total_cost_usd: cost,
      duration_ms: 1234,
      duration_api_ms: 900,
      num_turns: 1,
      usage: {},
      modelUsage: {},
      permission_denials: [],
    })
  }
  /** Call one of the app's tools the way Claude Code does: over MCP, to the server the app registered. */
  const callApp = async (name, args) => {
    if (!app) {
      const [here, there] = InMemoryTransport.createLinkedPair()
      await options.mcpServers.app.instance.connect(there)
      app = new Client({ name: 'fake-claude', version: '1.0.0' })
      await app.connect(here)
    }
    const answer = await app.callTool({ name, arguments: args })
    return { text: answer.content[0].text, failed: answer.isError === true }
  }

  async function turn(full) {
    stopped = false
    const context = /<scriptorium-context>\n([\s\S]*?)\n<\/scriptorium-context>/.exec(full)?.[1] ?? ''
    const said = full.replace(/\n\n<scriptorium-context>[\s\S]*$/, '')
    keep('user', said)
    const word = said.split(/\s/)[0]
    if (word === 'edit') {
      const [, file, from, to] = /^edit (\S+): ([\s\S]*) => ([\s\S]*)$/.exec(said)
      const input = { file_path: path.join(options.cwd, file), old_string: from, new_string: to }
      await say('I will change that sentence.')
      const id = use('Edit', input)
      const say_ = mode === 'acceptEdits' || mode === 'auto' ? { behavior: 'allow' } : await permit('Edit', input, id)
      if (say_.behavior === 'allow') {
        writeFileSync(input.file_path, readFileSync(input.file_path, 'utf8').replace(from, to))
        gave(id, 'The file has been updated.')
        await say('Done. The sentence now reads as you asked.')
      } else {
        gave(id, say_.message, true)
        await say(`I left the text as it was. You said: ${say_.message}`)
      }
    } else if (word === 'run') {
      const input = { command: said.slice(4), description: 'What the author asked to run' }
      const id = use('Bash', input)
      const unasked = alwaysBash || (mode === 'auto' && !input.command.includes('rm '))
      const say_ = unasked ? { behavior: 'allow' } : await permit('Bash', input, id)
      if (say_.behavior === 'allow') {
        const asked = !unasked
        if (say_.updatedPermissions?.length) alwaysBash = say_.updatedPermissions.every((p) => p.destination === 'session')
        gave(id, `ran: ${input.command}`)
        await say(asked ? 'It ran.' : 'It ran, without asking this time.')
      } else {
        gave(id, say_.message, true)
        await say(`Not run. ${say_.message}`)
      }
    } else if (said === 'Show a scatter plot instead') {
      await say('Use a scatter plot for separate observations.\n\n```python\nax.scatter([1, 2, 3], [2, 4, 8])\n```')
    } else if (word === 'ask') {
      const input = {
        questions: [
          {
            question: 'Which journal style should the references follow?',
            header: 'Style',
            multiSelect: false,
            options: [
              { label: 'RSC', description: 'Royal Society of Chemistry' },
              { label: 'ACS', description: 'American Chemical Society' },
            ],
          },
          {
            question: 'Which sections should I check?',
            header: 'Sections',
            multiSelect: true,
            options: [
              { label: 'Introduction', description: 'Section 1' },
              { label: 'Results', description: 'Section 2' },
            ],
          },
        ],
      }
      const id = use('AskUserQuestion', input)
      const say_ = await permit('AskUserQuestion', input, id)
      if (say_.behavior === 'allow') {
        gave(id, JSON.stringify(say_.updatedInput.answers))
        await say('You chose: ' + Object.values(say_.updatedInput.answers).join(' / ') + '.')
      } else {
        gave(id, say_.message, true)
        await say('No answer, so I will go on with my best guess.')
      }
    } else if (word === 'show-review') {
      const args = { id: 'JS1.03' }
      const id = use('mcp__app__show_comment', args)
      const shown = await callApp('show_comment', args)
      gave(id, shown.text, shown.failed)
      await say(shown.text)
    } else if (word === 'window') {
      const id = use('mcp__app__editor_state', {})
      const state = await callApp('editor_state', {})
      gave(id, state.text)
      const where = { file: 'sections/_results.qmd', line: 4 }
      const id2 = use('mcp__app__open_location', where)
      const shown = await callApp('open_location', where)
      gave(id2, shown.text, shown.failed)
      const id3 = use('mcp__app__open_location', { file: 'no/such/file.qmd' })
      const missing = await callApp('open_location', { file: 'no/such/file.qmd' })
      gave(id3, missing.text, missing.failed)
      const seen = JSON.parse(state.text)
      await say(`You had ${seen.file} open at line ${seen.line}. ${shown.text} A file that is not there: ${missing.failed ? 'refused' : 'opened'}.`)
    } else if (word === 'slow') {
      for (let i = 1; i <= 400 && !stopped; i++) {
        emit({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: `word${i} ` } } })
        await sleep(40)
      }
    } else if (word === 'fail') {
      result(false, 'The model is overloaded. Try again in a moment.')
      return
    } else {
      await say(`You said: ${said}` + (context ? `\n\nWith it came:\n\n\`\`\`\n${context}\n\`\`\`` : ''))
    }
    result(!stopped, stopped ? 'interrupted' : null)
  }

  if (LOG) {
    mkdirSync(LOG, { recursive: true })
    const env = options.env ?? {}
    writeFileSync(
      path.join(LOG, 'started.json'),
      JSON.stringify({
        cwd: options.cwd,
        starts: ++starts,
        model: options.model ?? null,
        effort: options.effort ?? null,
        resume: options.resume ?? null,
        permissionMode: options.permissionMode,
        settingSources: options.settingSources,
        allowedTools: options.allowedTools,
        tools: options.tools,
        strictMcpConfig: options.strictMcpConfig,
        serverNames: Object.keys(options.mcpServers ?? {}),
        appendsPrompt: typeof options.systemPrompt?.append === 'string' && options.systemPrompt.append.includes('scriptorium-context'),
        plugins: options.plugins ?? null,
        keyEnding: (env.ANTHROPIC_API_KEY ?? '').slice(-4),
        otherCredentials: ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_AUTH_TOKEN'].filter((name) => name in env),
        hasPath: typeof env.PATH === 'string' && env.PATH.length > 0,
      }),
    )
  }

  ;(async () => {
    emit({
      type: 'system',
      subtype: 'init',
      apiKeySource: onKey ? (process.env.SCRIPTORIUM_FAKE_CLAUDE_SOURCE ?? 'ANTHROPIC_API_KEY') : 'none',
      model: model ?? 'claude-opus-5-5',
      cwd: options.cwd,
      claude_code_version: 'fake',
      tools: [],
      mcp_servers: [],
      permissionMode: mode,
      slash_commands: [],
      output_style: 'default',
      skills: ['scriptorium:review-walk'],
      plugins: [{ name: 'scriptorium', path: '' }],
    })
    for await (const message of prompt) {
      if (closed) return
      await turn(textOf(message.message.content)).catch((e) => result(false, String(e?.message ?? e)))
    }
  })()

  return {
    [Symbol.asyncIterator]() {
      return this
    },
    async next() {
      while (!out.length) {
        if (closed) return { value: undefined, done: true }
        await new Promise((resolve) => (wake = resolve))
        wake = null
      }
      return { value: out.shift(), done: false }
    },
    async return() {
      closed = true
      return { value: undefined, done: true }
    },
    async interrupt() {
      stopped = true
      abort.abort()
      abort = new AbortController()
    },
    async setModel(next) {
      model = next
      if (LOG) writeFileSync(path.join(LOG, 'model.json'), JSON.stringify({ model: model ?? null }))
    },
    async applyFlagSettings(settings) {
      if (LOG) writeFileSync(path.join(LOG, 'flags.json'), JSON.stringify(settings))
    },
    async setPermissionMode(next) {
      if (!(next === 'auto' && noAuto)) mode = next
      modes.push(next)
      if (LOG) writeFileSync(path.join(LOG, 'modes.json'), JSON.stringify({ asked: modes, now: mode }))
      emit({ type: 'system', subtype: 'status', status: null, permissionMode: mode })
    },
    /** What the process says of itself before any message: the credential it runs on, the models it offers. */
    async initializationResult() {
      return {
        // on a key, the key is what it reports; without one, whatever plan "Claude Code is signed in to" (none, unless the test names one)
        account: onKey
          ? { apiKeySource: process.env.SCRIPTORIUM_FAKE_CLAUDE_SOURCE ?? 'ANTHROPIC_API_KEY', apiProvider: 'firstParty' }
          : { ...(process.env.SCRIPTORIUM_FAKE_CLAUDE_PLAN ? { subscriptionType: process.env.SCRIPTORIUM_FAKE_CLAUDE_PLAN } : {}), apiProvider: 'firstParty' },
        models: [
          { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)', description: 'Opus 5.5 · The most capable', supportsEffort: true, supportedEffortLevels: LEVELS, supportsAutoMode: true },
          { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus', description: 'Opus 5.5 · The most capable', supportsEffort: true, supportedEffortLevels: LEVELS, supportsAutoMode: true },
          // one model that cannot be left to check its own actions, as some cannot
          { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet', description: 'Sonnet 5.5 · Quick, for everyday work', supportsEffort: true, supportedEffortLevels: LEVELS.slice(0, 3), supportsAutoMode: false },
        ],
        commands: [],
      }
    },
    close() {
      closed = true
      wake?.()
    },
  }
}

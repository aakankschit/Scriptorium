// A stand-in for an agent that speaks the Agent Client Protocol (as `agy acp` does), for the
// app's tests: no model, no network, no account. The first word of a message chooses what it does:
//
//   edit FILE: OLD => NEW   an edit put to the client as a diff, made if it is allowed
//   run COMMAND             a command put to the client, run if it is allowed
//   anything else           is said back, with the model and thinking level in force
//
// SCRIPTORIUM_FAKE_AGENT_LOG names a folder where it notes what it was asked.

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'

// asked what it can do, it names its ACP mode, as a real agent's help does: the app writes nothing to a program that does not
if (process.argv.includes('--help')) {
  console.log('Available subcommands:\n  acp   Run as an Agent Client Protocol server over stdio')
  process.exit(0)
}

const LOG = process.env.SCRIPTORIUM_FAKE_AGENT_LOG
const note = (name, value) => LOG && writeFileSync(path.join(LOG, name), JSON.stringify(value))
const out = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

let seq = 0
let cwd = process.cwd()
let model = 'g-flash'
let level = 'medium'
let cancelled = false
const waiting = new Map()
const ask = (method, params) => new Promise((resolve) => (waiting.set(++seq, resolve), out({ id: seq, method, params })))
const update = (sessionId, body) => out({ method: 'session/update', params: { sessionId, update: body } })
const options = () => [
  { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: model, options: [{ value: 'g-flash', name: 'Gemini Flash', description: 'Fast.' }, { value: 'g-pro', name: 'Gemini Pro', description: 'Careful.' }] },
  { id: 'thinking', name: 'Thinking', category: 'thought_level', type: 'select', currentValue: level, options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] },
]

async function prompt(p) {
  cancelled = false
  const whole = p.prompt.map((part) => part.text ?? '').join('')
  note('acp-prompt.json', { text: whole })
  const told = whole.includes('\n\n---\n\n')
  const said = whole.slice(told ? whole.indexOf('\n\n---\n\n') + 7 : 0).replace(/\n\n<scriptorium-context>[\s\S]*$/, '')
  const say = async (words) => {
    for (const chunk of words.match(/[\s\S]{1,16}/g) ?? []) (update(p.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: chunk } }), await sleep(8))
  }
  const edit = /^edit (\S+): ([\s\S]*) => ([\s\S]*)$/.exec(said)
  if (edit) {
    const file = path.join(cwd, edit[1])
    const oldText = readFileSync(file, 'utf8')
    const newText = oldText.replace(edit[2], edit[3])
    const call = { toolCallId: 'call' + ++seq, title: `Edit ${edit[1]}`, kind: 'edit', status: 'pending', content: [{ type: 'diff', path: file, oldText, newText }], locations: [{ path: file }] }
    await say('I will change that sentence.')
    update(p.sessionId, { sessionUpdate: 'tool_call', ...call })
    const { outcome } = await ask('session/request_permission', {
      sessionId: p.sessionId,
      toolCall: call,
      options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }],
    })
    const ok = outcome?.outcome === 'selected' && outcome.optionId === 'yes'
    if (ok) writeFileSync(file, newText)
    update(p.sessionId, { sessionUpdate: 'tool_call_update', toolCallId: call.toolCallId, status: ok ? 'completed' : 'failed' })
    if (!cancelled) await say(ok ? 'Done.' : 'I have left the text as it was.')
  } else if (/^(run|read|search) /.test(said)) {
    const command = said.slice(said.indexOf(' ') + 1)
    const kind = said.startsWith('read ') ? 'read' : said.startsWith('search ') ? 'search' : 'execute'
    const rawInput = kind === 'read' ? { path: path.join(cwd, command) } : kind === 'search' ? { query: command } : { command }
    const call = { toolCallId: 'call' + ++seq, title: command, kind, status: 'pending', rawInput }
    update(p.sessionId, { sessionUpdate: 'tool_call', ...call })
    const { outcome } = await ask('session/request_permission', {
      sessionId: p.sessionId,
      toolCall: call,
      options: [
        ...(command === 'ls -t' ? [] : [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }]),
        { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
        { optionId: 'no', name: 'Reject', kind: 'reject_once' },
      ],
    })
    const ok = outcome?.outcome === 'selected' && outcome.optionId === 'yes'
    update(p.sessionId, { sessionUpdate: 'tool_call_update', toolCallId: call.toolCallId, status: ok ? 'completed' : 'failed', content: [{ type: 'content', content: { type: 'text', text: ok ? 'ran: ' + command : '' } }] })
    if (!cancelled) await say(ok ? 'It ran.' : 'I did not run it.')
  } else await say(`You said: ${said} (${model}, ${level} thinking${told ? ', told about the app' : ''})`)
  return { stopReason: cancelled ? 'cancelled' : 'end_turn' }
}

const answers = {
  initialize: () => ({ protocolVersion: 1, agentCapabilities: { loadSession: !!LOG && existsSync(path.join(LOG, 'acp-load')) }, authMethods: [] }),
  'session/new': (p) => ((cwd = p.cwd), note('acp-started.json', { cwd: p.cwd, mcpServers: p.mcpServers }), { sessionId: 'session' + Date.now().toString(36), configOptions: options() }),
  'session/load': (p) => {
    cwd = p.cwd
    note('acp-loaded.json', { cwd, sessionId: p.sessionId })
    update(p.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Replayed message' } })
    return { configOptions: options() }
  },
  'session/set_config_option': (p) => {
    if (p.configId === 'model') model = p.value
    if (p.configId === 'thinking') level = p.value
    note('acp-options.json', { model, level })
    return { configOptions: options() }
  },
  'session/prompt': prompt,
}

createInterface({ input: process.stdin }).on('line', async (line) => {
  if (!line.trim()) return
  const m = JSON.parse(line)
  if (m.method === 'session/cancel') cancelled = true
  else if (m.method && m.id !== undefined) out(answers[m.method] ? { id: m.id, result: await answers[m.method](m.params ?? {}) } : { id: m.id, error: { code: -32601, message: 'no such method' } })
  else if (m.id !== undefined) (waiting.get(m.id)?.(m.result ?? {}), waiting.delete(m.id))
})

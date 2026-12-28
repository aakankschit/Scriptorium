// A stand-in for `codex app-server`, for the app's tests: no model, no network, no account.
// It speaks enough of the protocol for a chat: who is signed in, the models, a thread, and
// turns whose behaviour is chosen by the first word of the author's message:
//
//   edit FILE: OLD => NEW   a patch that needs accepting; the file is changed if it is
//   run COMMAND             a command that needs allowing ("for the session" is remembered)
//
// It keeps to the approval policy it is given, as Codex does: under "untrusted" both are asked about;
// under "on-request" neither is, inside the folder it was started in. The policy of each turn is noted.
//   anything else           is said back, with the model and effort the turn was given
//
// SCRIPTORIUM_FAKE_AGENT_LOG names a folder where it notes what it was started with.

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'

const LOG = process.env.SCRIPTORIUM_FAKE_AGENT_LOG
const note = (name, value) => LOG && writeFileSync(path.join(LOG, name), JSON.stringify(value))
const out = (message) => process.stdout.write(JSON.stringify(message) + '\n')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const efforts = [
  { reasoningEffort: 'low', description: 'Fast responses with lighter reasoning' },
  { reasoningEffort: 'high', description: 'Greater reasoning depth for complex problems' },
]
const MODELS = [
  { id: 'gpt-sol', model: 'gpt-sol', displayName: 'GPT-Sol', description: 'The workhorse.', hidden: false, isDefault: true, defaultReasoningEffort: 'low', supportedReasoningEfforts: efforts },
  { id: 'gpt-luna', model: 'gpt-luna', displayName: 'GPT-Luna', description: 'Fast and light.', hidden: false, isDefault: false, defaultReasoningEffort: 'low', supportedReasoningEfforts: efforts.slice(0, 1) },
]

let seq = 0
let cwd = process.cwd()
let threadId = null
let always = false
let policy = 'untrusted'
const policies = []
const waiting = new Map()
const history = () => (LOG && threadId && existsSync(path.join(LOG, `${threadId}.json`)) ? JSON.parse(readFileSync(path.join(LOG, `${threadId}.json`), 'utf8')) : [])
const keep = (items) => LOG && threadId && writeFileSync(path.join(LOG, `${threadId}.json`), JSON.stringify([...history(), { items }]))
const ask = (method, params) => new Promise((resolve) => (waiting.set(++seq, resolve), out({ id: seq, method, params })))
const tell = (method, params) => out({ method, params })

async function turn(turnId, text, given) {
  const said = text.replace(/\n\n<scriptorium-context>[\s\S]*$/, '')
  // Keep a parallel review in progress until the test stops its process.
  if (said === 'Review the discussion in depth') return
  const items = [{ type: 'userMessage', id: 'u' + turnId, content: [{ type: 'text', text }] }]
  const say = async (words) => {
    const id = 'm' + ++seq
    for (const chunk of words.match(/[\s\S]{1,16}/g) ?? []) (tell('item/agentMessage/delta', { threadId, turnId, itemId: id, delta: chunk }), await sleep(8))
    const item = { type: 'agentMessage', id, text: words }
    tell('item/completed', { item, threadId, turnId })
    items.push(item)
  }
  const edit = /^edit (\S+): ([\s\S]*) => ([\s\S]*)$/.exec(said)
  const run = /^run ([\s\S]+)$/.exec(said)
  if (edit) {
    const file = path.join(cwd, edit[1])
    const lines = readFileSync(file, 'utf8').split('\n')
    const at = lines.findIndex((line) => line.includes(edit[2]))
    const after = lines[at].replace(edit[2], edit[3])
    const id = 'p' + ++seq
    const item = { type: 'fileChange', id, status: 'inProgress', changes: [{ path: file, kind: { type: 'update', move_path: null }, diff: `@@ -${at + 1},1 +${at + 1},1 @@\n-${lines[at]}\n+${after}\n` }] }
    await say('I will change that sentence.')
    tell('item/started', { item, threadId, turnId })
    const { decision } = policy === 'on-request' ? { decision: 'accept' } : await ask('item/fileChange/requestApproval', { threadId, turnId, itemId: id, reason: null })
    if (decision === 'accept') writeFileSync(file, [...lines.slice(0, at), after, ...lines.slice(at + 1)].join('\n'))
    tell('item/completed', { item: { ...item, status: decision === 'accept' ? 'completed' : 'declined' }, threadId, turnId })
    if (decision !== 'cancel') await say(decision === 'accept' ? 'Done.' : 'I have left the text as it was.')
  } else if (run) {
    const id = 'c' + ++seq
    const item = { type: 'commandExecution', id, command: run[1], status: 'inProgress', aggregatedOutput: null, exitCode: null }
    tell('item/started', { item, threadId, turnId })
    const decision = always || policy === 'on-request' ? 'accept' : (await ask('item/commandExecution/requestApproval', { threadId, turnId, itemId: id, command: run[1], reason: null })).decision
    if (decision === 'acceptForSession') always = true
    const ok = decision === 'accept' || decision === 'acceptForSession'
    tell('item/completed', { item: { ...item, status: ok ? 'completed' : 'declined', aggregatedOutput: ok ? 'ran: ' + run[1] : null, exitCode: ok ? 0 : null }, threadId, turnId })
    if (decision !== 'cancel') await say(ok ? 'It ran.' : 'I did not run it.')
  } else await say(`You said: ${said} (${given.model ?? 'the default model'}, ${given.effort ?? 'usual'} effort)`)
  keep(items)
  tell('turn/completed', { threadId, turn: { id: turnId, status: 'completed', error: null, durationMs: 40 } })
}

const answers = {
  initialize: () => ({ userAgent: 'fake-codex', codexHome: '', platformFamily: 'unix', platformOs: 'macos' }),
  'account/read': () => ({ account: process.env.SCRIPTORIUM_FAKE_CODEX === 'signed-out' ? null : { type: 'chatgpt', email: 'someone@example.com', planType: 'plus' }, requiresOpenaiAuth: true }),
  'model/list': () => ({ data: MODELS, nextCursor: null }),
  'thread/start': (p) => {
    threadId = 'thread' + Date.now().toString(36)
    cwd = p.cwd
    policy = p.approvalPolicy ?? policy
    note('codex-started.json', { cwd: p.cwd, approvalPolicy: p.approvalPolicy, sandbox: p.sandbox, model: p.model ?? null, provider: p.modelProvider ?? null, told: typeof p.developerInstructions === 'string' && p.developerInstructions.includes('scriptorium-context'), developerInstructions: p.developerInstructions ?? '' })
    return { thread: { id: threadId }, model: p.model ?? 'gpt-sol' }
  },
  'thread/resume': (p) => ((threadId = p.threadId), (cwd = p.cwd), { thread: { id: threadId }, model: p.model ?? 'gpt-sol' }),
  'thread/read': (p) => ((threadId = p.threadId), { thread: { id: threadId, turns: history() } }),
  'turn/start': (p) => {
    policy = p.approvalPolicy ?? policy
    policies.push(policy)
    note('codex-turns.json', { policies })
    const id = 'turn' + ++seq
    setTimeout(() => void turn(id, p.input[0].text, { model: p.model, effort: p.effort }), 5)
    return { turn: { id, status: 'inProgress' } }
  },
  'turn/interrupt': () => ({}),
  'turn/steer': (p) => (note('codex-steer.json', { text: p.input[0].text }), {}),
}

createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return
  const m = JSON.parse(line)
  if (m.method && m.id !== undefined) out(answers[m.method] ? { id: m.id, result: answers[m.method](m.params ?? {}) } : { id: m.id, error: { code: -32601, message: 'no such method' } })
  else if (m.id !== undefined) (waiting.get(m.id)?.(m.result ?? {}), waiting.delete(m.id))
})

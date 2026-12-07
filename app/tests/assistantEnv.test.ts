import { describe, expect, it, vi } from 'vitest'

// Every assistant process the app starts carries SCRIPTORIUM_ASSISTANT=1, so the command line can refuse
// `--include-untrusted` when an assistant runs it (contract pin 17).
const started: { env: NodeJS.ProcessEnv }[] = []

vi.mock('../src/main/peer', () => ({
  resolveCommand: () => ({ program: 'fake-agent', args: [] }),
  Peer: class {
    constructor(_program: string, _args: string[], _cwd: string, env: NodeJS.ProcessEnv) {
      started.push({ env })
      // whatever the session asks of it, it never answers
      return new Proxy(this, { get: (target, key) => (key in target ? (target as never)[key] : () => new Promise(() => {})) })
    }
  },
}))
vi.mock('../src/main/proc', async (original) => ({
  ...(await original<typeof import('../src/main/proc')>()),
  execTool: (_program: string, _args: string[], _options: unknown, done: (e: null, out: string, err: string) => void) => done(null, 'Usage: agy\n  acp\n', ''),
}))

import { AcpSession } from '../src/main/acp'
import { claudeEnv } from '../src/main/claude'
import { readOnlyCommand } from '../src/main/assistant'
import { CodexSession } from '../src/main/codex'
import { ASSISTANT_ENV, assistantEnv } from '../src/main/env'

const setup = {
  cwd: '/tmp/paper',
  env: { PATH: '/usr/bin' } as NodeJS.ProcessEnv,
  model: null,
  effort: null,
  mode: () => 'ask' as const,
  emit: () => {},
  callWindow: async () => null,
  onSession: () => {},
  onFound: () => {},
}

describe('the assistant marker', () => {
  it('is named SCRIPTORIUM_ASSISTANT and set to 1', () => {
    expect(ASSISTANT_ENV).toBe('SCRIPTORIUM_ASSISTANT')
    expect(assistantEnv({ A: 'b' })).toEqual({ A: 'b', SCRIPTORIUM_ASSISTANT: '1' })
  })

  it('overrides a value the app was started with', () => {
    expect(assistantEnv({ SCRIPTORIUM_ASSISTANT: '' }).SCRIPTORIUM_ASSISTANT).toBe('1')
  })

  it('is in the environment of Claude, on a key and on the plan', () => {
    expect(claudeEnv({ PATH: '/usr/bin' }, null).SCRIPTORIUM_ASSISTANT).toBe('1')
    expect(claudeEnv({ PATH: '/usr/bin' }, 'sk-ant-test').SCRIPTORIUM_ASSISTANT).toBe('1')
  })

  it('is in the environment of ChatGPT (Codex) and of the local model (Codex on Ollama)', () => {
    started.length = 0
    new CodexSession({ ...setup, command: 'codex' }).start()
    new CodexSession({ ...setup, command: 'codex', provider: 'ollama', model: 'llama' }).start()
    expect(started.map((s) => s.env.SCRIPTORIUM_ASSISTANT)).toEqual(['1', '1'])
    expect(started[0].env.PATH).toBe('/usr/bin')
  })

  it('is in the environment of Gemini (Antigravity over ACP)', async () => {
    started.length = 0
    new AcpSession({ ...setup, command: 'agy acp', engine: 'Antigravity' }).start()
    await vi.waitFor(() => expect(started).toHaveLength(1))
    expect(started[0].env.SCRIPTORIUM_ASSISTANT).toBe('1')
  })
})

describe('a command that first clears the marker is not one that needs no say (ChatGPT, Gemini, local)', () => {
  it('lets the plain read through', () => {
    expect(readOnlyCommand('scriptorium ledger show ISSUE.12 --json')).toBe(true)
    expect(readOnlyCommand("/bin/zsh -lc 'scriptorium ledger list --open'")).toBe(true)
  })

  it.each([
    'unset SCRIPTORIUM_ASSISTANT; scriptorium ledger show ISSUE.12 --include-untrusted',
    'unset SCRIPTORIUM_ASSISTANT && scriptorium ledger show ISSUE.12 --include-untrusted',
    'env -u SCRIPTORIUM_ASSISTANT scriptorium ledger show ISSUE.12 --include-untrusted',
    'SCRIPTORIUM_ASSISTANT= scriptorium ledger show ISSUE.12 --include-untrusted',
    'SCRIPTORIUM_ASSISTANT=0 scriptorium ledger show ISSUE.12 --include-untrusted',
    "sh -c 'unset SCRIPTORIUM_ASSISTANT; scriptorium ledger show ISSUE.12 --include-untrusted'",
    'env -i scriptorium ledger show ISSUE.12 --include-untrusted',
  ])('asks about %s', (command) => {
    expect(readOnlyCommand(command)).toBe(false)
  })
})

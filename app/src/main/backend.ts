/** The Python backend: one `scriptorium serve` per open paper. */

import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { JsonRpcClient, RpcFailure } from '@shared/jsonrpc'
import type { BackendStatus } from '@shared/types'
import { resolveCommand } from './peer'
import { killProcessTree, spawnTool } from './proc'

export function missingBackend(command: string | string[]): string {
  return `Cannot find "${(Array.isArray(command) ? command[0] : command) || 'scriptorium'}". Choose a backend in Setup.`
}

export class Backend extends EventEmitter<{ status: [BackendStatus]; stderr: [string]; progress: [string | null] }> {
  status: BackendStatus = { state: 'starting' }
  private child: ChildProcessWithoutNullStreams | null = null
  private rpc: JsonRpcClient | null = null
  private stderrTail = ''
  private stopping = false
  private readonly progress = new Map<symbol, string>()

  constructor(
    private readonly command: string | string[],
    private readonly paper: string,
    private readonly env: NodeJS.ProcessEnv,
  ) {
    super()
  }

  start(): void {
    if (this.child) return
    this.stopping = false
    this.stderrTail = ''
    this.setStatus({ state: 'starting' })
    const resolved = resolveCommand(this.command, this.env)
    if (!resolved) {
      this.setStatus({
        state: 'down',
        error: missingBackend(this.command),
      })
      return
    }
    const child = spawnTool(resolved.program, [...resolved.args, 'serve', '--paper', this.paper], { cwd: this.paper, env: this.env })
    this.child = child
    const rpc = new JsonRpcClient(
      (line) => child.stdin.write(line),
      (method, params) => {
        if (method === 'ready') {
          this.setStatus({ state: 'ready', version: (params as { version?: string })?.version })
        }
      },
    )
    this.rpc = rpc
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => rpc.feed(chunk))
    child.stderr.on('data', (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-4000)
      this.emit('stderr', chunk)
    })
    child.stdin.on('error', () => {}) // a write to a backend that has gone is reported by 'exit'
    const gone = (why: string): void => {
      if (this.child !== child) return
      this.child = null
      this.rpc = null
      rpc.failAll(why)
      if (!this.stopping) this.setStatus({ state: 'down', error: why })
    }
    child.on('error', (e) => gone(`The backend could not start: ${e.message}`))
    child.on('exit', (code, signal) => {
      const tail = this.stderrTail.trim().split('\n').slice(-3).join('\n')
      gone(`The backend stopped (${signal ?? `exit ${code}`})${tail ? `: ${tail}` : ''}`)
    })
  }

  /** Call a backend method. A backend that is down is started again first; one that was
   * stopped (its window closed, or another paper opened in it) is not, and the call fails. */
  call<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (this.stopping) return Promise.reject(new RpcFailure('The backend was stopped.', -32099))
    if (!this.child) this.start()
    if (!this.rpc) return Promise.reject(new RpcFailure(this.status.error ?? 'The backend is not running.', -32099))
    const task = Symbol(method)
    return this.rpc.request<T>(method, params, message => {
      this.progress.set(task, message)
      this.emit('progress', message)
    }).finally(() => {
      if (this.progress.delete(task)) this.emit('progress', [...this.progress.values()].at(-1) ?? null)
    })
  }

  stop(): void {
    this.stopping = true
    const child = this.child
    if (!child) return
    this.rpc?.request('shutdown').catch(() => {})
    setTimeout(() => killProcessTree(child), 1000).unref()
  }

  private setStatus(status: BackendStatus): void {
    this.status = status
    this.emit('status', status)
  }
}

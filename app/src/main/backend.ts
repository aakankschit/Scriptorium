/** The Python backend: one `scriptorium serve` per open paper. */

import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { JsonRpcClient, RpcFailure } from '@shared/jsonrpc'
import type { BackendStatus } from '@shared/types'
import { splitCommand, which } from './env'
import { killProcessTree, spawnTool } from './proc'

/** How the backend is installed: from this project's repository (PyPI's `scriptorium` is another project). */
const INSTALL = 'uv tool install "scriptorium[google] @ git+https://github.com/aakankschit/Scriptorium"'

/** What to say when the backend's program is not on this Mac, with the way past it. */
export function missingBackend(program: string | undefined, platform = process.platform): string {
  const terminal = platform === 'win32' ? 'PowerShell or Windows Terminal' : 'Terminal'
  return (
    `Cannot find "${program ?? ''}", the command the app runs behind the window. ` +
    `Install it in ${terminal} (${INSTALL}), then try again. ` +
    'If it is installed under another name or path, set "backendCommand" in the app’s settings.json.'
  )
}

export class Backend extends EventEmitter<{ status: [BackendStatus]; stderr: [string] }> {
  status: BackendStatus = { state: 'starting' }
  private child: ChildProcessWithoutNullStreams | null = null
  private rpc: JsonRpcClient | null = null
  private stderrTail = ''
  private stopping = false

  constructor(
    private readonly command: string,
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
    const [program, ...args] = splitCommand(this.command)
    const resolved = program ? which(program, this.env) : null
    if (!resolved) {
      this.setStatus({
        state: 'down',
        error: missingBackend(program),
      })
      return
    }
    const child = spawnTool(resolved, [...args, 'serve', '--paper', this.paper], { cwd: this.paper, env: this.env })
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
    return this.rpc.request<T>(method, params)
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

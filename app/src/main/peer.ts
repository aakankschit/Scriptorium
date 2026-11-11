/** A program spoken to in JSON-RPC over its standard input and output: an
 * assistant's command-line agent, started in the paper's folder. */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { JsonRpcClient } from '@shared/jsonrpc'
import { splitCommand, which } from './env'

export interface PeerHandlers {
  notification: (method: string, params: unknown) => void
  /** Something the program asks, to be answered (or refused by throwing). */
  request: (method: string, params: unknown) => Promise<unknown> | unknown
  /** The program has gone, with why if it was not asked to. */
  gone: (why: string | null) => void
}

/** Where a command's program is, with its arguments; null when it is not installed. */
export function resolveCommand(line: string, env: NodeJS.ProcessEnv): { program: string; args: string[] } | null {
  const [name, ...args] = splitCommand(line)
  const program = name ? which(name, env) : null
  return program ? { program, args } : null
}

export class Peer {
  private child: ChildProcessWithoutNullStreams | null = null
  private rpc: JsonRpcClient | null = null
  private stderrTail = ''
  private asked = false

  constructor(
    private readonly program: string,
    private readonly args: string[],
    private readonly cwd: string,
    private readonly env: NodeJS.ProcessEnv,
    private readonly handlers: PeerHandlers,
  ) {}

  start(): void {
    if (this.child) return
    const child = spawn(this.program, this.args, { cwd: this.cwd, env: this.env })
    this.child = child
    const rpc = new JsonRpcClient((line) => child.stdin.write(line), this.handlers.notification, this.handlers.request)
    this.rpc = rpc
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => rpc.feed(chunk))
    child.stderr.on('data', (chunk: string) => (this.stderrTail = (this.stderrTail + chunk).slice(-3000)))
    child.stdin.on('error', () => {}) // a write to a program that has gone is reported by 'exit'
    const gone = (why: string): void => {
      if (this.child !== child) return
      this.child = null
      this.rpc = null
      rpc.failAll(why)
      this.handlers.gone(this.asked ? null : why)
    }
    child.on('error', (e) => gone(`It could not start: ${e.message}`))
    child.on('exit', (code, signal) => gone(`It stopped (${signal ?? `exit ${code}`})${this.tail() ? `: ${this.tail()}` : ''}`))
  }

  /** The last lines the program wrote about itself. */
  tail(lines = 3): string {
    return this.stderrTail.trim().split('\n').slice(-lines).join('\n')
  }

  request<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (!this.rpc) return Promise.reject(new Error('It is not running.'))
    return this.rpc.request<T>(method, params)
  }

  notify(method: string, params?: Record<string, unknown>): void {
    this.rpc?.notify(method, params)
  }

  stop(): void {
    this.asked = true
    const child = this.child
    if (!child) return
    child.stdin.end()
    child.kill()
    setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }, 1500).unref()
  }
}

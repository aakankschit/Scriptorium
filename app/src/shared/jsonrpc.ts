/** A JSON-RPC 2.0 client over lines of text. It knows nothing about processes:
 * give it a way to write a line, and feed it what comes back. */

export class RpcFailure extends Error {
  constructor(
    message: string,
    readonly code: number,
    readonly data?: string,
  ) {
    super(message)
    this.name = 'RpcFailure'
  }
}

interface Pending {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
}

export class JsonRpcClient {
  private nextId = 1
  private pending = new Map<number, Pending>()
  private buffer = ''

  constructor(
    private readonly write: (line: string) => void,
    private readonly onNotification: (method: string, params: unknown) => void = () => {},
  ) {}

  request<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject })
      try {
        this.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
      } catch (e) {
        this.pending.delete(id)
        reject(e instanceof Error ? e : new Error(String(e)))
      }
    })
  }

  /** Take in output from the other side; it may hold part of a line, or several. */
  feed(chunk: string): void {
    this.buffer += chunk
    let end: number
    while ((end = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, end).trim()
      this.buffer = this.buffer.slice(end + 1)
      if (line) this.handle(line)
    }
  }

  /** Reject everything still waiting, for when the other side has gone. */
  failAll(reason: string): void {
    const waiting = [...this.pending.values()]
    this.pending.clear()
    for (const p of waiting) p.reject(new RpcFailure(reason, -32099))
  }

  get waiting(): number {
    return this.pending.size
  }

  private handle(line: string): void {
    let msg: { id?: number | null; method?: string; params?: unknown; result?: unknown; error?: { code: number; message: string; data?: string } }
    try {
      msg = JSON.parse(line)
    } catch {
      return // not ours: a stray line on the stream
    }
    if (typeof msg !== 'object' || msg === null) return
    if (typeof msg.method === 'string' && msg.id === undefined) {
      this.onNotification(msg.method, msg.params)
      return
    }
    if (typeof msg.id !== 'number') return
    const p = this.pending.get(msg.id)
    if (!p) return
    this.pending.delete(msg.id)
    if (msg.error) p.reject(new RpcFailure(msg.error.message, msg.error.code, msg.error.data))
    else p.resolve(msg.result)
  }
}

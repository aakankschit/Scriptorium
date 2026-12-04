/** JSON-RPC 2.0 over lines of text. It knows nothing about processes: give it a
 * way to write a line, and feed it what comes back. It asks, and (given a way to
 * answer) it can be asked: some of the programs spoken to this way put questions
 * of their own, such as whether a command may run. */

export class RpcFailure extends Error {
  constructor(
    message: string,
    readonly code: number,
    readonly data?: unknown,
  ) {
    super(message)
    this.name = 'RpcFailure'
  }
}

interface Pending {
  progress?: (message: string) => void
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
    /** Answers what the other side asks. Without it, every such request is refused. */
    private readonly onRequest?: (method: string, params: unknown) => Promise<unknown> | unknown,
  ) {}

  /** Tell the other side something that needs no answer. */
  notify(method: string, params?: Record<string, unknown>): void {
    try {
      this.write(JSON.stringify({ jsonrpc: '2.0', method, ...(params ? { params } : {}) }) + '\n')
    } catch {
      // the other side has gone: whoever is waiting on it hears so from failAll
    }
  }

  request<T = unknown>(method: string, params: Record<string, unknown> = {}, progress?: (message: string) => void): Promise<T> {
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, progress })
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
    let msg: { id?: number | string | null; method?: string; params?: unknown; result?: unknown; error?: { code: number; message: string; data?: unknown } }
    try {
      msg = JSON.parse(line)
    } catch {
      return // not ours: a stray line on the stream
    }
    if (typeof msg !== 'object' || msg === null) return
    if (typeof msg.method === 'string') {
      if (msg.id === undefined || msg.id === null) {
        if (msg.method === 'progress') {
          const info = msg.params as { id?: number; message?: string } | null
          if (typeof info?.id === 'number' && typeof info.message === 'string') this.pending.get(info.id)?.progress?.(info.message)
        }
        this.onNotification(msg.method, msg.params)
      }
      else void this.answer(msg.id, msg.method, msg.params)
      return
    }
    if (typeof msg.id !== 'number') return
    const p = this.pending.get(msg.id)
    if (!p) return
    this.pending.delete(msg.id)
    if (msg.error) p.reject(new RpcFailure(msg.error.message, msg.error.code, msg.error.data))
    else p.resolve(msg.result)
  }

  private async answer(id: number | string, method: string, params: unknown): Promise<void> {
    let reply: Record<string, unknown>
    try {
      if (!this.onRequest) throw new RpcFailure(`Method not found: ${method}`, -32601)
      reply = { result: (await this.onRequest(method, params)) ?? null }
    } catch (e) {
      reply = { error: { code: e instanceof RpcFailure ? e.code : -32603, message: e instanceof Error ? e.message : String(e) } }
    }
    try {
      this.write(JSON.stringify({ jsonrpc: '2.0', id, ...reply }) + '\n')
    } catch {
      // gone before it heard
    }
  }
}

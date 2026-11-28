import {
  execFile,
  spawn,
  type ChildProcess,
  type ChildProcessWithoutNullStreams,
  type ExecFileException,
  type ExecFileOptions,
  type ExecFileOptionsWithStringEncoding,
  type SpawnOptions,
  type SpawnOptionsWithoutStdio,
} from 'node:child_process'
import path from 'node:path'

export function needsCmdShim(command: string, platform = process.platform): boolean {
  return platform === 'win32' && /\.(cmd|bat)$/i.test(command)
}

const CMD_PERCENT = 'SCRIPTORIUM_CMD_PERCENT'

/** Quote a batch argument. The shim may hand the resulting command line to a native executable via %*. */
export function quoteCmdArg(arg: string): string {
  // cmd reads one line. Do not let an argument introduce a second command line.
  if (/[\r\n]/.test(arg)) throw new Error('A Windows batch argument cannot contain a line break.')
  // Doubled quotes stay inside the quoted argument in both cmd and the native argv parser.
  // Double backslashes only before a quote, including the closing quote we add.
  const quoted = arg.replace(/\\+|"/g, (match, offset: number) => {
    if (match === '"') return '""'
    const next = arg[offset + match.length]
    return next === '"' || next === undefined ? match.repeat(2) : match
  })
  // Percent expansion happens before cmd reads quotes or carets. Insert literal percent signs
  // in one expansion, without interpreting the text they enclose as another variable name.
  return `"${quoted.replace(/%/g, `%${CMD_PERCENT}%`)}"`
}

export function buildCmdLine(command: string, args: string[]): string {
  return `"${[quoteCmdArg(path.win32.normalize(command)), ...args.map(quoteCmdArg)].join(' ')}"`
}

function cmdEnv(env: NodeJS.ProcessEnv | null | undefined): NodeJS.ProcessEnv {
  return {
    ...Object.fromEntries(Object.entries(env ?? process.env).filter(([key]) => key.toUpperCase() !== CMD_PERCENT)),
    [CMD_PERCENT]: '%',
  }
}

export function spawnTool(command: string, args: string[], options: SpawnOptionsWithoutStdio): ChildProcessWithoutNullStreams
export function spawnTool(command: string, args: string[], options: SpawnOptions): ChildProcess
export function spawnTool(command: string, args: string[], options: SpawnOptions): ChildProcess {
  if (process.platform !== 'win32') return spawn(command, args, options)

  // Node's AbortSignal kills only the immediate child. Keep a batch shim alive long enough for
  // taskkill to find its descendants, and remove the listener once the process has finished.
  const { signal, ...rest } = options
  const settings = { ...rest, windowsHide: options.windowsHide ?? true }
  const child = needsCmdShim(command)
    ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', buildCmdLine(command, args)], {
        ...settings, env: cmdEnv(options.env), shell: false, windowsVerbatimArguments: true,
      })
    : spawn(command, args, settings)
  if (signal) {
    const stop = (): void => killProcessTree(child)
    if (signal.aborted) stop()
    else signal.addEventListener('abort', stop, { once: true })
    child.once('close', () => signal.removeEventListener('abort', stop))
  }
  return child
}

type ExecCallback<T> = (error: ExecFileException | null, stdout: T, stderr: T) => void

export function execTool(command: string, args: string[], options: ExecFileOptionsWithStringEncoding, cb: ExecCallback<string>): ChildProcess
export function execTool(command: string, args: string[], options: ExecFileOptions, cb: ExecCallback<string | Buffer>): ChildProcess
export function execTool(command: string, args: string[], options: ExecFileOptions, cb: ExecCallback<string> | ExecCallback<string | Buffer>): ChildProcess {
  const done = cb as ExecCallback<string | Buffer>
  if (process.platform !== 'win32') return execFile(command, args, options, done)

  const settings = { ...options, windowsHide: options.windowsHide ?? true }
  return needsCmdShim(command)
    ? execFile(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', buildCmdLine(command, args)], {
        ...settings, env: cmdEnv(options.env), shell: false, windowsVerbatimArguments: true,
      }, done)
    : execFile(command, args, settings, done)
}

export function killProcessTree(child: ChildProcess | null | undefined, opts?: { detached?: boolean; forceAfterMs?: number; platform?: NodeJS.Platform }): void {
  if (!child || child.exitCode != null || child.signalCode != null) return
  if ((opts?.platform ?? process.platform) === 'win32') {
    if (!child.pid) {
      child.kill()
      return
    }
    const fallback = (): void => {
      if (child.exitCode == null && child.signalCode == null) child.kill()
    }
    const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    killer.once('error', fallback)
    killer.once('exit', (code) => { if (code !== 0) fallback() })
    return
  }

  const send = (signal: NodeJS.Signals): void => {
    try {
      if (opts?.detached && child.pid) process.kill(-child.pid, signal)
      else child.kill(signal)
    } catch {
      // The process group may have ended already.
    }
  }
  send('SIGTERM')
  if (opts?.forceAfterMs) {
    setTimeout(() => {
      if (child.exitCode == null && child.signalCode == null) send('SIGKILL')
    }, opts.forceAfterMs).unref()
  }
}

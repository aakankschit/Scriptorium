/** The environment child processes run in. An app started from Finder gets a bare
 * PATH, without Homebrew, uv's tools or Quarto, so the login shell is asked for its own. */

import { accessSync, constants, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execTool } from './proc'

const USUAL = [
  '/opt/homebrew/bin',
  '/usr/local/bin',
  path.join(os.homedir(), '.local/bin'),
  '/Applications/quarto/bin',
  '/Library/TeX/texbin',
  path.join(os.homedir(), 'Library/TinyTeX/bin/universal-darwin'),
  '/usr/bin',
  '/bin',
  '/usr/sbin',
  '/sbin',
]

/** Join PATH-style lists, keeping the first mention of each folder. */
export function mergePath(...lists: (string | undefined)[]): string {
  const seen = new Set<string>()
  for (const list of lists) {
    for (const dir of (list ?? '').split(path.delimiter)) {
      if (dir) seen.add(dir)
    }
  }
  return [...seen].join(path.delimiter)
}

/** The PATH an interactive login shell has, or undefined if the shell does not answer in time. */
export function shellPath(shell = process.env.SHELL || '/bin/zsh', timeout = 5000): Promise<string | undefined> {
  return new Promise((resolve) => {
    execTool(
      shell,
      ['-ilc', 'printf "__SCRIPTORIUM_PATH__%s__END__" "$PATH"'],
      { timeout, env: process.env },
      (_err, stdout) => {
        const m = /__SCRIPTORIUM_PATH__(.*?)__END__/s.exec(stdout ?? '')
        resolve(m?.[1] || undefined)
      },
    )
  })
}

/** Set in the environment of every assistant process the app starts (Claude, ChatGPT, Gemini, the local model), so the
 * command line can tell that an assistant is running it: it then refuses `--include-untrusted`, the flag that prints
 * what people who are not coauthors wrote in GitHub issues (contract pin 17). */
export const ASSISTANT_ENV = 'SCRIPTORIUM_ASSISTANT'

export function assistantEnv<T extends Record<string, string | undefined>>(env: T): T & Record<typeof ASSISTANT_ENV, string> {
  return { ...env, [ASSISTANT_ENV]: '1' }
}

export function findPathKey(env: NodeJS.ProcessEnv, platform = process.platform): string {
  if (platform !== 'win32' || env.PATH !== undefined) return 'PATH'
  return Object.keys(env).find((key) => key.toUpperCase() === 'PATH' && env[key] !== undefined) ?? 'PATH'
}

/** Node passes only one spelling of a case-insensitive environment key to Windows children. */
export function envWithPath(env: NodeJS.ProcessEnv, value: string, platform = process.platform): NodeJS.ProcessEnv {
  const key = findPathKey(env, platform)
  const next = { ...env }
  if (platform === 'win32') {
    for (const name of Object.keys(next)) {
      if (name.toUpperCase() === 'PATH') delete next[name]
    }
  }
  return { ...next, [key]: value }
}

export async function resolveEnv(): Promise<NodeJS.ProcessEnv> {
  if (process.env.SCRIPTORIUM_NO_SYSTEM_TOOLS === '1') {
    return envWithPath(process.env, process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32') : '/usr/bin:/bin')
  }
  if (process.platform === 'win32') {
    const { LOCALAPPDATA, APPDATA } = process.env
    const usual = [
      LOCALAPPDATA && path.join(LOCALAPPDATA, 'Programs', 'Quarto', 'bin'),
      APPDATA && path.join(APPDATA, 'TinyTeX', 'bin', 'windows'),
      LOCALAPPDATA && path.join(LOCALAPPDATA, 'TinyTeX', 'bin', 'windows'),
      path.join(os.homedir(), '.local', 'bin'),
      LOCALAPPDATA && path.join(LOCALAPPDATA, 'Programs', 'Ollama'),
      LOCALAPPDATA && path.join(LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links'),
      'C:\\Program Files\\Git\\cmd',
    ]
    return envWithPath(process.env, mergePath(process.env[findPathKey(process.env)], ...usual))
  }
  const fromShell = await shellPath()
  return envWithPath(process.env, mergePath(fromShell, process.env.PATH, ...USUAL))
}

/** Where `command` is on the PATH of `env`, or null. An explicit path skips the PATH search. */
export function which(command: string, env: NodeJS.ProcessEnv, platform = process.platform): string | null {
  const win = platform === 'win32'
  const paths = win ? path.win32 : path.posix
  const direct = command.includes('/') || (win && command.includes('\\'))
  const candidates = direct
    ? [command]
    : (env[findPathKey(env, platform)] ?? '').split(paths.delimiter).filter(Boolean)
      .map((dir) => paths.join(win ? dir.replace(/^"(.*)"$/, '$1') : dir, command))
  const extensions = win ? (env.PATHEXT || env.Pathext || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : []
  const isExecutable = (file: string): boolean => {
    try {
      accessSync(file, win ? constants.F_OK : constants.X_OK)
      return statSync(file).isFile()
    } catch {
      return false
    }
  }
  for (const candidate of candidates) {
    if (isExecutable(candidate)) return candidate
    for (const ext of extensions) {
      if (isExecutable(candidate + ext)) return candidate + ext
    }
  }
  return null
}

/** Split a command line into words, honouring single and double quotes. */
export function splitCommand(line: string): string[] {
  const words: string[] = []
  let word = ''
  let quote: string | null = null
  let started = false
  for (const ch of line) {
    if (quote) {
      if (ch === quote) quote = null
      else word += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
      started = true
    } else if (/\s/.test(ch)) {
      if (started || word) words.push(word)
      word = ''
      started = false
    } else {
      word += ch
    }
  }
  if (started || word) words.push(word)
  return words
}

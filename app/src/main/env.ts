/** The environment child processes run in. An app started from Finder gets a bare
 * PATH, without Homebrew, uv's tools or Quarto, so the login shell is asked for its own. */

import { execFile } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const USUAL = [
  '/opt/homebrew/bin',
  '/usr/local/bin',
  path.join(os.homedir(), '.local/bin'),
  '/Applications/quarto/bin',
  '/Library/TeX/texbin',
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
    execFile(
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

export async function resolveEnv(): Promise<NodeJS.ProcessEnv> {
  const fromShell = await shellPath()
  return { ...process.env, PATH: mergePath(fromShell, process.env.PATH, USUAL.join(path.delimiter)) }
}

/** Where `command` is on the PATH of `env`, or null. A path with a slash is checked as it is. */
export function which(command: string, env: NodeJS.ProcessEnv): string | null {
  const candidates = command.includes('/')
    ? [command]
    : (env.PATH ?? '').split(path.delimiter).filter(Boolean).map((dir) => path.join(dir, command))
  for (const candidate of candidates) {
    try {
      accessSync(candidate, constants.X_OK)
      return candidate
    } catch {
      // not here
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

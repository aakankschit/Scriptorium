/** GitHub without a paper open: who is signed in, signing in, the repositories a person can open, and
 * copying one to this computer. The backend knows how (`scriptorium github ...`, which drives GitHub's own
 * `gh`): this runs its command line once for each, as newPaper.ts does, and hands on what it prints. */

import type { ChildProcess } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { GitHubAccount, GitHubRepoChoice } from '@shared/types'
import { missingBackend } from './backend'
import { resolveCommand } from './peer'
import { execTool, killProcessTree, spawnTool } from './proc'

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g

/** What the one-time code of a sign-in is shown with. */
export interface LoginCode { code: string; url: string }

/** Only a link to github.com is ever opened from the window. The address is parsed, not matched as text:
 * `https://github.com.evil.example`, `https://github.com@evil.example` and `http://github.com` are not it. */
export function isGitHubUrl(url: unknown): url is string {
  // the address parser drops spaces and line breaks around and inside an address: what is opened is what was checked
  // eslint-disable-next-line no-control-regex
  if (typeof url !== 'string' || /[\u0000-\u0020\u007f]/.test(url)) return false
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  return parsed.protocol === 'https:' && parsed.hostname === 'github.com' && !parsed.username && !parsed.password && !parsed.port
}

function backend(command: string | string[], env: NodeJS.ProcessEnv): { program: string; args: string[] } {
  const resolved = resolveCommand(command, env)
  if (!resolved) throw new Error(missingBackend(command))
  return resolved
}

/** A line the backend printed, as JSON; null when it is not an object. */
export function jsonLine(line: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(line)
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch {
    return null
  }
}

const noAccount = (why: string): GitHubAccount => ({ installed: true, signed_in: false, login: null, name: null, why })

/** The one-time code line of a sign-in (`{"code", "url"}`), or null. */
export function codeFrom(line: string): LoginCode | null {
  const found = jsonLine(line)
  return found && typeof found.code === 'string' && typeof found.url === 'string' ? { code: found.code, url: found.url } : null
}

/** An account line (`{"installed", "signed_in", ...}`), or null. */
export function accountFrom(line: string): GitHubAccount | null {
  const found = jsonLine(line)
  if (!found || typeof found.signed_in !== 'boolean') return null
  return {
    installed: found.installed !== false,
    signed_in: found.signed_in,
    login: typeof found.login === 'string' ? found.login : null,
    name: typeof found.name === 'string' ? found.name : null,
    id: typeof found.id === 'number' ? found.id : null,
    email: typeof found.email === 'string' && found.email ? found.email : null,
    why: typeof found.why === 'string' ? found.why : null,
  }
}

/** What a failed command said, in the words a person can read: the last lines it wrote. */
export function failureWords(stderr: string, fallback: string): string {
  const lines = stderr.replace(ANSI, '').split(/\r?\n|\r/).map(l => l.trim()).filter(Boolean)
  return lines.slice(-2).join(' ') || fallback
}

/** The last `{"path"}` a clone printed. */
export function clonedPath(stdout: string): string | null {
  for (const line of stdout.trimEnd().split('\n').reverse()) {
    const found = jsonLine(line)
    if (found && typeof found.path === 'string') return found.path
  }
  return null
}

/** `owner/name`, as GitHub names a repository; the folder it is copied into is called `name`. */
export function cloneName(slug: string): string | null {
  const found = /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})$/.exec(slug.trim())
  return found && found[2] !== '.' && found[2] !== '..' ? found[2].replace(/\.git$/, '') || null : null
}

/** What stops a repository being copied into `parent/<name>`, or null. */
export async function cloneProblem(slug: string, parent: string): Promise<string | null> {
  const name = cloneName(slug)
  if (!name) return 'Choose a repository by its name on GitHub, such as owner/paper.'
  if (!parent.trim() || !path.isAbsolute(parent)) return 'Choose where to put the paper.'
  const up = await fs.stat(parent).catch(() => null)
  if (!up) return `${parent} does not exist.`
  if (!up.isDirectory()) return `${parent} is not a folder.`
  const target = path.join(parent, name)
  const there = await fs.stat(target).catch(() => null)
  if (!there) return null
  if (!there.isDirectory()) return `There is already a file called ${name} there. Choose another folder.`
  const inside = (await fs.readdir(target)).filter(entry => entry !== '.DS_Store')
  return inside.length ? `${name} already exists there and has things in it. Choose another folder, or one that has no ${name} in it.` : null
}

/** Run the backend once, from an empty folder of its own (it takes the folder it runs in for a paper). */
async function inEmptyFolder<T>(run: (cwd: string) => Promise<T>): Promise<T> {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'scriptorium-github-'))
  try {
    return await run(cwd)
  } finally {
    await fs.rm(cwd, { recursive: true, force: true })
  }
}

/** Run `scriptorium github ...` and read the JSON it prints. */
async function ask<T>(command: string | string[], env: NodeJS.ProcessEnv, args: string[], timeout: number): Promise<T> {
  const { program, args: first } = backend(command, env)
  return inEmptyFolder(cwd => new Promise<T>((resolve, reject) => {
    execTool(program, [...first, 'github', ...args], { cwd, env, maxBuffer: 8_000_000, timeout }, (error, stdout, stderr) => {
      if (error) return reject(new Error(failureWords(stderr || stdout, error.message)))
      try {
        resolve(JSON.parse(stdout) as T)
      } catch {
        reject(new Error('The backend did not answer as expected. Is it up to date?'))
      }
    })
  }))
}

/** Who is signed in to GitHub on this computer (`scriptorium github status --json`). */
export function account(command: string | string[], env: NodeJS.ProcessEnv): Promise<GitHubAccount> {
  return ask<GitHubAccount>(command, env, ['status', '--json'], 60_000)
}

/** The repositories the person can open (`scriptorium github repos --json`). */
export function repos(command: string | string[], env: NodeJS.ProcessEnv): Promise<GitHubRepoChoice[]> {
  return ask<GitHubRepoChoice[]>(command, env, ['repos', '--json'], 120_000)
}

export interface SignIn {
  done: Promise<GitHubAccount>
  /** End it where it is. */
  cancel: () => void
}

/** The process of a sign-in under way: the app has one at a time. */
let signingIn: SignIn | null = null

/** Sign in: `scriptorium github login --json`. Its first line is the one-time code, given to `onCode` at once;
 * its last is the account, which `done` gives. The backend opens no browser: the window shows the code and the
 * link. Cancel ends the command with a termination signal, and the backend then stops `gh`; `done` is then the
 * account as it stands, with why it is not signed in. */
export function login(command: string | string[], env: NodeJS.ProcessEnv, onCode: (code: LoginCode) => void): SignIn {
  if (signingIn) return { done: Promise.reject(new Error('A sign-in to GitHub is already under way.')), cancel: () => {} }
  const detached = process.platform !== 'win32'
  let child: ChildProcess | null = null
  let stopped = false
  const done = inEmptyFolder(cwd => new Promise<GitHubAccount>((resolve, reject) => {
    let program: string
    let args: string[]
    try {
      const found = backend(command, env)
      program = found.program
      args = [...found.args, 'github', 'login', '--json']
    } catch (e) {
      return reject(e)
    }
    if (stopped) return resolve(noAccount('Signing in was cancelled.'))
    const proc = spawnTool(program, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached })
    child = proc
    let pending = ''
    let last: GitHubAccount | null = null
    let shown = false
    let stderr = ''
    const line = (text: string): void => {
      const code = shown ? null : codeFrom(text)
      if (code) {
        shown = true
        return onCode(code)
      }
      last = accountFrom(text) ?? last
    }
    proc.stdout!.setEncoding('utf8').on('data', (chunk: string) => {
      pending += chunk
      const lines = pending.split('\n')
      pending = lines.pop() ?? ''
      lines.forEach(line)
    })
    proc.stderr!.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-4000) })
    proc.on('error', e => reject(new Error(`Signing in could not start: ${e.message}`)))
    proc.on('close', (exit) => {
      if (pending.trim()) line(pending)
      if (last) return resolve(last)
      if (stopped) return resolve(noAccount('Signing in was cancelled.'))
      reject(new Error(failureWords(stderr, `Signing in stopped (${exit === null ? 'ended' : `exit ${exit}`}). Try again.`)))
    })
  })).finally(() => { if (signingIn === handle) signingIn = null })
  const handle: SignIn = {
    done,
    cancel: () => {
      stopped = true
      killProcessTree(child, { detached })
    },
  }
  signingIn = handle
  return handle
}

/** Stop the sign-in under way, if there is one. */
export function cancelLogin(): void {
  signingIn?.cancel()
}

/** The account a sign-out prints (`scriptorium github logout --json`): its last account line. It is who is shown
 * afterwards, which is another stored account when `gh` had one. Null when no line is an account. */
export function logoutResult(stdout: string): GitHubAccount | null {
  let found: GitHubAccount | null = null
  for (const line of stdout.split('\n')) found = accountFrom(line.trim()) ?? found
  return found
}

let signingOut = false

/** Sign the account that is shown out of GitHub (`scriptorium github logout --json`). It is `gh`'s own sign-in, so
 * Terminal's `gh` is signed out too. Refused while a sign-in is under way, or another sign-out. */
export async function logout(command: string | string[], env: NodeJS.ProcessEnv): Promise<GitHubAccount> {
  if (signingIn) throw new Error('A sign-in to GitHub is under way. Cancel it first.')
  if (signingOut) throw new Error('Signing out of GitHub is already under way.')
  signingOut = true
  try {
    const { program, args: first } = backend(command, env)
    return await inEmptyFolder(cwd => new Promise<GitHubAccount>((resolve, reject) => {
      execTool(program, [...first, 'github', 'logout', '--json'], { cwd, env, maxBuffer: 1_000_000, timeout: 90_000 }, (error, stdout, stderr) => {
        if (error) return reject(new Error(failureWords(stderr || stdout, error.message)))
        const found = logoutResult(stdout)
        found ? resolve(found) : reject(new Error('The backend did not answer as expected. Is it up to date?'))
      })
    }))
  } finally {
    signingOut = false
  }
}

/** Whether a sign-in is under way. */
export function loginUnderWay(): boolean {
  return signingIn !== null
}

/** Copy `slug` into `parent/<name>` (`scriptorium github clone SLUG DEST --json`), giving what git says as it
 * goes (the backend's standard error, a line at a time) to `onLog`. Resolves with the folder. */
export async function clone(command: string | string[], env: NodeJS.ProcessEnv, slug: string, parent: string, onLog: (line: string) => void): Promise<string> {
  const problem = await cloneProblem(slug, parent)
  if (problem) throw new Error(problem)
  const dest = path.join(parent, cloneName(slug)!)
  const { program, args } = backend(command, env)
  return inEmptyFolder(cwd => new Promise<string>((resolve, reject) => {
    const child = spawnTool(program, [...args, 'github', 'clone', slug.trim(), dest, '--json'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let pending = ''
    const lines = (text: string): void => {
      pending += text
      // git rewrites its progress line with a carriage return
      const parts = pending.split(/\r\n|\n|\r/)
      pending = parts.pop() ?? ''
      for (const part of parts) {
        const clean = part.replace(ANSI, '').trimEnd()
        if (clean) onLog(clean)
      }
    }
    child.stdout!.setEncoding('utf8').on('data', (chunk: string) => { stdout = (stdout + chunk).slice(-100000) })
    child.stderr!.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-4000); lines(chunk) })
    child.on('error', e => reject(new Error(`Copying could not start: ${e.message}`)))
    child.on('close', (exit) => {
      lines('\n')
      const found = clonedPath(stdout)
      if (exit === 0 && found) return resolve(found)
      reject(new Error(failureWords(stderr, `Copying ${slug} stopped (${exit === null ? 'ended' : `exit ${exit}`}). Try again.`)))
    })
  }))
}

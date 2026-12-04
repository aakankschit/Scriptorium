/** Making a new paper. The backend knows the template: this asks it what can be asked for
 * (`scriptorium new --describe`), what a set of answers would make (`--tree`), and runs
 * `scriptorium new` itself, handing on what it prints. No paper is open yet, so there is no
 * `scriptorium serve` to ask: each of these is the command, run once. */

import type { ChildProcess } from 'node:child_process'
import { constants as fsConstants, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { EnvList, EnvRow, NewPaperAnswers, NewPaperMade, NewPaperOffer, NewPaperResult } from '@shared/types'
import { missingBackend } from './backend'
import { which } from './env'
import { resolveCommand } from './peer'
import { execTool, killProcessTree, spawnTool } from './proc'

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g

/** The backend's program and the arguments it is always given, or an error that says it is missing. */
function backend(command: string | string[], env: NodeJS.ProcessEnv): { program: string; args: string[] } {
  const resolved = resolveCommand(command, env)
  if (!resolved) throw new Error(missingBackend(command))
  return resolved
}

/** Run the backend once and read the JSON it prints. */
async function ask<T>(command: string | string[], env: NodeJS.ProcessEnv, args: string[]): Promise<T> {
  const { program, args: first } = backend(command, env)
  // From an empty folder of its own. The backend takes the folder it is run in for the paper: run
  // anywhere else, it would read that folder's settings, and count every environment under it
  // as the paper's own (in the temporary folder itself, that hides the ones tests make there).
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'scriptorium-ask-'))
  try {
    return await new Promise<T>((resolve, reject) => {
      execTool(program, [...first, ...args], { cwd, env, maxBuffer: 8_000_000, timeout: 120_000 }, (error, stdout, stderr) => {
        if (error) return reject(new Error((stderr || stdout || error.message).trim().split('\n').slice(-3).join('\n')))
        try {
          resolve(JSON.parse(stdout) as T)
        } catch {
          reject(new Error('The backend did not answer as expected. Is it up to date?'))
        }
      })
    })
  } finally {
    await fs.rm(cwd, { recursive: true, force: true })
  }
}

/** What the New Paper window offers: the templates and defaults, and the conda environments on this Mac. */
export async function offer(command: string | string[], env: NodeJS.ProcessEnv, parent: string): Promise<NewPaperOffer> {
  const described = await ask<Omit<NewPaperOffer, 'conda' | 'parent'>>(command, env, ['new', '--describe'])
  let conda: EnvRow[] = []
  try {
    const found = await ask<EnvList>(command, env, ['env', '--json', 'list'])
    conda = found.groups.find((g) => g.id === 'conda')?.envs.filter((e) => e.exists) ?? []
  } catch {
    // the paper can still be made: conda is one choice of three
  }
  return { ...described, conda, parent }
}

/** The answers as `scriptorium new` takes them: one `-d key=value` for each. */
export function answerData(a: NewPaperAnswers): string[] {
  const data: Record<string, string | boolean> = {
    journal: a.journal,
    title: a.title.trim(),
    journal_name: a.journal_name.trim(),
    author_name: a.author_name.trim(),
    author_email: a.author_email.trim(),
    author_orcid: a.author_orcid.trim(),
    affiliation: a.affiliation.trim(),
    pi_name: a.pi_name.trim(),
    ...(a.pi_name.trim() ? { pi_email: a.pi_email.trim() } : {}),
    include_si: a.include_si,
    use_lfs: a.use_lfs,
    ...(a.python === 'uv' ? { python_version: a.python_version.trim() } : {}),
  }
  // an answer left empty is left to the template's own default (its "TODO affiliation" is there to be found)
  return Object.entries(data)
    .filter(([key, value]) => value !== '' || key === 'journal_name' || key === 'pi_name')
    .flatMap(([key, value]) => ['-d', `${key}=${value}`])
}

function targetFolder(a: NewPaperAnswers): string {
  return a.in_place ? a.parent : path.join(a.parent, a.folder)
}

/** The arguments that make the paper. The environment is built only if asked for; a conda
 * environment or none yet is named with --python, which leaves uv alone. */
export function newArgs(a: NewPaperAnswers): string[] {
  const python = a.python === 'conda' ? ['--python', a.conda] : a.python === 'later' ? ['--python', ''] : a.build ? [] : ['--no-sync']
  return ['new', targetFolder(a), '--defaults', '--report-json', ...answerData(a), ...python]
}

/** The arguments that list what the answers would make. Prefix names that could be options. */
export function treeArgs(a: NewPaperAnswers): string[] {
  const name = a.in_place ? (path.basename(a.parent) || 'paper') : (a.folder ? `./${a.folder}` : 'paper')
  return ['new', name.startsWith('-') ? `./${name}` : name, '--tree', ...answerData(a)]
}

export function tree(command: string | string[], env: NodeJS.ProcessEnv, a: NewPaperAnswers): Promise<string[]> {
  return ask<string[]>(command, env, treeArgs(a))
}

/** Whether a paper can be made in the chosen folder or a folder inside it. */
export async function folderProblem(parent: string, name: string, inPlace = false): Promise<string | null> {
  if (!parent.trim()) return 'Choose where to put the paper.'
  if (!path.isAbsolute(parent)) return 'Give the whole path of the folder to put it in.'
  if (!inPlace) {
    if (!name.trim()) return 'Give the paper’s folder a name.'
    if (/[/\\:]/.test(name) || name === '.' || name === '..') return 'A folder’s name cannot have / or : in it.'
    if (process.platform === 'win32' && (/[<>"|?*]|[. ]$/.test(name) || /^(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(name))) {
      return 'Choose a folder name Windows can use.'
    }
  }
  const up = await fs.stat(parent).catch(() => null)
  if (!up) return `${parent} does not exist.`
  if (!up.isDirectory()) return `${parent} is not a folder.`
  const mode = inPlace && process.platform !== 'win32' ? fsConstants.W_OK | fsConstants.X_OK : fsConstants.W_OK
  if (!(await fs.access(parent, mode).then(() => true, () => false))) {
    return inPlace ? `You are not allowed to write files in ${parent}.` : `You are not allowed to make a folder in ${parent}.`
  }
  if (inPlace) {
    const inside = await fs.readdir(parent).catch(() => null)
    if (!inside) return `Could not read the contents of ${parent}.`
    return inside.some((entry) => entry !== '.DS_Store')
      ? 'This folder already has things in it. Choose an empty folder, or uncheck putting files straight into it.'
      : null
  }
  const target = path.join(parent, name)
  const there = await fs.stat(target).catch(() => null)
  if (!there) return null
  if (!there.isDirectory()) return `There is already a file called ${name} there.`
  const inside = (await fs.readdir(target)).filter((entry) => entry !== '.DS_Store')
  return inside.length ? `${name} already exists there and has things in it. Choose another name, or an empty folder.` : null
}

/** What is there after `scriptorium new` has stopped, whichever way it stopped. */
export async function whatWasMade(folder: string, env = process.env): Promise<NewPaperMade> {
  const has = (rel: string): Promise<boolean> =>
    fs.stat(path.join(folder, rel)).then(
      () => true,
      () => false,
    )
  const entries = await fs.readdir(folder).catch(() => [] as string[])
  const git = which('git', env)
  const committed = !!git && entries.includes('.git') && await new Promise<boolean>((resolve) => {
    execTool(git, ['rev-parse', '--verify', '-q', 'HEAD'], { cwd: folder, env }, (error) => resolve(!error))
  })
  return { folder: entries.length > 0, paper: await has('manuscript.qmd'), environment: await has('.venv/pyvenv.cfg'), commit: committed }
}

export interface Creation {
  done: Promise<NewPaperResult>
  /** Stop it where it is. What it had written stays, and the result says what that is. */
  stop: () => void
}

/** Run `scriptorium new` with the answers, handing on what it prints as it goes. */
export function create(command: string | string[], env: NodeJS.ProcessEnv, a: NewPaperAnswers, onLog: (text: string) => void): Creation {
  const folder = targetFolder(a)
  const cwd = a.in_place ? path.dirname(a.parent) : a.parent
  const detached = process.platform !== 'win32'
  let child: ChildProcess | null = null
  let stopped = false
  const done = (async (): Promise<NewPaperResult> => {
    const problem = await folderProblem(a.parent, a.folder, a.in_place)
    if (problem) return { ok: false, code: null, stopped: false, path: folder, error: problem, made: await whatWasMade(folder, env) }
    // stopped while the folder was being looked at: nothing is run
    if (stopped) return { ok: false, code: null, stopped, path: folder, error: null, made: await whatWasMade(folder, env) }
    const { program, args } = backend(command, env)
    const all = [...args, ...newArgs(a)]
    onLog(`$ scriptorium ${newArgs(a).map((word) => (/[\s"']/.test(word) || word === '' ? JSON.stringify(word) : word)).join(' ')}\n`)
    let stdout = ''
    let stderr = ''
    const run = (args: string[]) => new Promise<number | null>((resolve) => {
      // a process group of its own, so that Stop stops the uv or git it is running too
      child = spawnTool(program, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached })
      const log = (chunk: string): void => onLog(chunk.replace(ANSI, ''))
      child.stdout!.setEncoding('utf8').on('data', (chunk: string) => { stdout = (stdout + chunk).slice(-100000); log(chunk) })
      child.stderr!.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-4000); log(chunk) })
      child.on('error', (e) => {
        onLog(`\n${e.message}\n`)
        resolve(null)
      })
      child.on('close', (exit) => resolve(stopped && !detached ? null : exit))
    })
    let code = await run(all)
    if (!stopped && code === 2 && /unrecognized arguments: --report-json\s*$/.test(stderr)) {
      code = await run(all.filter(arg => arg !== '--report-json'))
    }
    let problems: NewPaperResult['problems'] = []
    try {
      const report = JSON.parse(stdout.trimEnd().split('\n').at(-1) || '')
      if (Array.isArray(report.problems)) problems = report.problems.filter((p: {step?: string; message?: string}) => typeof p?.step === 'string' && typeof p.message === 'string')
    } catch { /* Backends before --report-json printed only a human-readable summary. */ }
    const made = await whatWasMade(folder, env)
    // The backend reports open folders by their real path, including when one was chosen through a symlink.
    const openedFolder = a.in_place ? await fs.realpath(folder).catch(() => folder) : folder
    return { ok: code === 0 && made.paper, code, stopped, path: openedFolder, error: null, made, problems }
  })()
  return {
    done,
    stop: () => {
      stopped = true
      killProcessTree(child, { detached })
    },
  }
}

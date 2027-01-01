/** One open paper: its backend, its renders and its file watcher. */

import { promises as fs } from 'node:fs'
import path from 'node:path'
import {
  PREPRINT,
  renderKey,
  type BackendStatus,
  type FileChange,
  type FileContent,
  type PaperInfo,
  type PreparedFormat,
  type PythonEnv,
  type RenderJob,
  type RenderState,
  type ReplyRound,
} from '@shared/types'
import { Backend } from './backend'
import { dataFiles } from './dataFiles'
import { which } from './env'
import { killProcessTree, spawnTool } from './proc'
import { quartoRunner, type PreparedStyle } from './quarto'
import { RenderQueue } from './renderQueue'
import { syncShadow } from './shadow'
import { PaperWatcher } from './watch'

const LOG_LIMIT = 400_000
/** A change to one of these can change which files the paper is made of, or what it needs of its Python. */
const STRUCTURAL = /(\.qmd|\.py|_quarto\.ya?ml|scriptorium\.toml|manuscript-kit\.toml|pyproject\.toml|environment\.ya?ml)$/

const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
}

/**
 * Where the picture a figure line names may be, as paths from the paper's folder, most
 * likely first. Quarto reads the path from the document's folder; a path written for the
 * section file's own folder is tried too. `figures/fig-x`, with no extension, stands for
 * the file each format picks; a .pdf has no picture to show but often a .png beside it.
 */
export function figureCandidates(written: string, file: string): string[] {
  let clean = written
  try {
    clean = decodeURI(written)
  } catch {
    // not an encoded path: as written
  }
  const ext = path.posix.extname(clean).toLowerCase()
  const stem = ext === '.pdf' || ext === '' ? clean.slice(0, clean.length - ext.length) : null
  const names = stem === null ? [clean] : Object.keys(IMAGE_TYPES).map((e) => stem + e)
  const folders = ['', path.posix.dirname(file)].filter((dir, i, all) => dir !== '.' && all.indexOf(dir) === i)
  return folders.flatMap((dir) => names.map((name) => path.posix.normalize(path.posix.join(dir, name))))
}

export interface PaperEvents {
  info: (info: PaperInfo) => void
  dataFiles: (repo: string, paths: string[]) => void
  changes: (changes: FileChange[]) => void
  renderState: (state: RenderState) => void
  renderLog: (key: string, text: string, fresh: boolean) => void
  /** What a command run for the author prints (see `runFix`). */
  taskLog: (text: string, fresh: boolean) => void
  /** What the backend prints while it works (an export says what it is doing as it goes). */
  backendLog: (text: string) => void
  progress: (message: string | null) => void
  backend: (status: BackendStatus) => void
}

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g

/** Run one program to its end, handing on what it prints. Its exit code, or null if it could not be started
 * or was stopped. `signal` stops it, and whatever it started too: it runs as a process group of its own. */
export function runStep(argv: string[], cwd: string, env: NodeJS.ProcessEnv, onLog: (text: string) => void, signal?: AbortSignal): Promise<number | null> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve(null)
    const detached = process.platform !== 'win32'
    const program = detached ? argv[0] : which(argv[0], env) ?? argv[0]
    const child = spawnTool(program, argv.slice(1), { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached })
    const stop = (): void => killProcessTree(child, { detached })
    signal?.addEventListener('abort', stop, { once: true })
    const end = (code: number | null): void => {
      signal?.removeEventListener('abort', stop)
      resolve(code)
    }
    const log = (chunk: string): void => onLog(chunk.replace(ANSI, ''))
    child.stdout!.setEncoding('utf8').on('data', log)
    child.stderr!.setEncoding('utf8').on('data', log)
    child.on('error', (e) => {
      onLog(`\n${e.message}\n`)
      end(null)
    })
    child.on(detached ? 'exit' : 'close', (code) => end(signal?.aborted && !detached ? null : code))
  })
}

/** `rel` inside `root`, absolute; an error if it would land outside. */
export function resolveInside(root: string, rel: string): string {
  const full = path.resolve(root, rel)
  let inside = full === root || full.startsWith(root + path.sep)
  if (process.platform === 'win32') {
    const relative = path.relative(root, full)
    inside = relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
  }
  if (!inside) throw new Error(`${rel} is outside the paper's folder`)
  return full
}

export class PaperSession {
  readonly repo: string
  private readonly queue: RenderQueue
  private readonly watcher: PaperWatcher
  private readonly logs = new Map<string, string>()
  private refreshing: Promise<void> | null = null
  private disposed = false
  private fixing = false
  /** Stops a command run for the author (see `runFix`) when the paper is closed. */
  private readonly closed = new AbortController()

  private constructor(
    public info: PaperInfo,
    readonly backend: Backend,
    private readonly env: NodeJS.ProcessEnv,
    /** The folder Quarto renders in; see shadow.ts. */
    readonly shadow: string,
    private readonly events: PaperEvents,
    quarto?: string,
    private readonly waitTex?: () => Promise<void>,
  ) {
    this.repo = info.repo
    this.queue = new RenderQueue(
      quartoRunner({
        quarto,
        shadow: this.shadow,
        env,
        python: () => this.info.env ?? { python: this.info.python, activate: null },
        prepare: () => this.prepareShadow(),
        style: (job) => this.prepareStyle(job),
        kept: (job) => this.keptFolder(job),
      }),
      {
        state: (state) => this.events.renderState(state),
        log: (job, text, fresh) => {
          const key = renderKey(job)
          const log = fresh ? text : (this.logs.get(key) ?? '') + text
          this.logs.set(key, log.slice(-LOG_LIMIT))
          this.events.renderLog(key, text, fresh)
        },
      },
    )
    let listed: string[] | undefined
    this.watcher = new PaperWatcher(this.repo, (changes) => {
      this.events.changes(changes)
      if (changes.some((c) => STRUCTURAL.test(c.path))) void this.refreshInfo()
    }, {
      onScan: (files) => {
        const paths = dataFiles(this.info, files)
        if (listed && listed.length === paths.length && listed.every((p, i) => p === paths[i])) return
        listed = paths
        this.events.dataFiles(this.repo, paths)
      },
    })
    this.watcher.start()
    backend.on('status', (status) => this.events.backend(status))
    backend.on('progress', message => { if (!this.disposed) this.events.progress(message) })
    backend.on('stderr', (text) => this.events.backendLog(text))
  }

  static async open(
    folder: string,
    backendCommand: string | string[],
    env: NodeJS.ProcessEnv,
    shadowFor: (repo: string) => string,
    events: PaperEvents,
    quarto?: string,
    waitTex?: () => Promise<void>,
  ): Promise<PaperSession> {
    const backend = new Backend(backendCommand, folder, env)
    backend.start()
    try {
      const info = await backend.call<PaperInfo>('paper.open')
      return new PaperSession(info, backend, env, shadowFor(info.repo), events, quarto, waitTex)
    } catch (e) {
      backend.stop()
      throw e
    }
  }

  async call(method: string, params: Record<string, unknown>) {
    // A first launch can open an existing paper while LaTeX is unpacking.
    // Probe the finished installation, including when preparation failed.
    if (['format.list', 'doctor', 'journal.list', 'journal.acs'].includes(method)) await this.waitTex?.().catch(() => {})
    if (['sends.run', 'export.run', 'versions.diff_pdf', 'reply.diff'].includes(method)) await this.waitTex?.()
    return this.backend.call(method, params)
  }

  async read(rel: string): Promise<FileContent> {
    const full = resolveInside(this.repo, rel)
    const [text, st] = await Promise.all([fs.readFile(full, 'utf8'), fs.stat(full)])
    return { text, mtimeMs: st.mtimeMs }
  }

  async write(rel: string, text: string): Promise<FileContent> {
    const full = resolveInside(this.repo, rel)
    await fs.writeFile(full, text, 'utf8')
    const st = await fs.stat(full)
    if (STRUCTURAL.test(rel)) void this.refreshInfo()
    return { text, mtimeMs: st.mtimeMs }
  }

  /** A picture in the paper (a comment's page crop), as a data: URL the window can show. */
  async image(rel: string): Promise<string> {
    const type = IMAGE_TYPES[path.extname(rel).toLowerCase()]
    if (!type) throw new Error(`${rel} is not a picture`)
    const bytes = await fs.readFile(resolveInside(this.repo, rel))
    return `data:${type};base64,${bytes.toString('base64')}`
  }

  /**
   * Run the command that fixes the paper's Python (it adds the missing packages, or makes the
   * environment), in the paper's folder, sending what it prints to the window. Only the author's
   * click gets here, with `shown`, the command as they were shown it. The backend is asked afresh
   * what the fix is, and it is run only if it is still that command: nothing the window was not
   * showing is ever run. Returns the exit code of the step that ended it (0 when all went well).
   */
  async runFix(shown: string): Promise<number | null> {
    if (this.fixing) throw new Error('A command is already running.')
    this.fixing = true
    try {
      const fix = (await this.backend.call<PythonEnv>('env.current')).fix
      if (!fix?.run?.length || fix.run_command !== shown) {
        throw new Error('What needs running has changed since it was shown. Check again, and read the command once more.')
      }
      let fresh = true
      const log = (text: string): void => {
        this.events.taskLog(text, fresh)
        fresh = false
      }
      for (const step of fix.run) {
        log(`$ ${step.join(' ')}\n`)
        const code = await runStep(step, this.repo, this.env, log, this.closed.signal)
        if (this.disposed) return null
        if (code !== 0) {
          log(code === null ? '\nThe command could not be started.\n' : `\nThe command stopped with an error (exit ${code}).\n`)
          return code
        }
      }
      log('\nDone.\n')
      return 0
    } finally {
      this.fixing = false
    }
  }

  /** The file a figure line's picture is in (see `figureCandidates`), or null when there is none to show. */
  async figureFile(written: string, file: string): Promise<{ path: string; full: string; type: string } | null> {
    for (const rel of figureCandidates(written, file)) {
      const type = IMAGE_TYPES[path.extname(rel).toLowerCase()]
      if (!type) continue
      try {
        const full = resolveInside(this.repo, rel)
        if ((await fs.stat(full)).isFile()) return { path: rel, full, type }
      } catch {
        // not here, or outside the paper: try the next
      }
    }
    return null
  }

  /** A round's Google Doc as Google has it, saved as a page the window can show. */
  async replyView(round: string): Promise<{ path: string }> {
    const page = await this.backend.call<{ html: string }>('reply.html', { round })
    // beside the shadows, in a folder of this paper's own
    const dir = path.join(path.dirname(path.dirname(this.shadow)), 'replies', path.basename(this.shadow))
    await fs.mkdir(dir, { recursive: true })
    const file = path.join(dir, round.replace(/[^\w-]+/g, '_') + '.html')
    await fs.writeFile(file, page.html, 'utf8')
    return { path: file }
  }

  /** Build a round's diff PDF. The backend renders the text in a copy of the paper
   * made here (a second one, so a preview and a diff never render in one folder),
   * which keeps the paper's own .tex and PDF as they are. It takes minutes. */
  async replyDiff(round: string, rebuild: boolean): Promise<ReplyRound> {
    await this.waitTex?.()
    const copy = this.shadow + '-diff'
    await syncShadow(
      this.repo,
      copy,
      this.info.documents.map((d) => d.path),
    )
    return this.backend.call<ReplyRound>('reply.diff', { round, render_in: copy, rebuild })
  }

  /** Build the marked-up PDF of what changed since a version (a commit, tag, send or checkpoint), in
   * a separate copy so preparing a reply diff cannot replace its inputs. */
  async versionDiff(rev: string, rebuild: boolean): Promise<{ pdf: string | null; label: string; same?: boolean }> {
    await this.waitTex?.()
    const copy = this.shadow + '-version-diff'
    await syncShadow(
      this.repo,
      copy,
      this.info.documents.map((d) => d.path),
    )
    return this.backend.call('versions.diff_pdf', { rev, render_in: copy, rebuild })
  }

  async render(job: RenderJob): Promise<void> {
    if (!this.info.documents.some((d) => d.path === job.doc)) {
      throw new Error(`${job.doc} is not one of the paper's documents`)
    }
    if (job.format === 'pdf') await this.waitTex?.()
    this.queue.request(job)
  }

  renderStates(): RenderState[] {
    return this.queue.all()
  }

  renderLog(key: string): string {
    return this.logs.get(key) ?? ''
  }

  /** Ask the backend what the paper is made of again; tell the window if it changed. With `fresh`,
   * an answer already on its way is not taken for this one: the caller has just changed something. */
  async refreshInfo(fresh = false): Promise<void> {
    if (fresh && this.refreshing) await this.refreshing
    this.refreshing ??= (async () => {
      try {
        const next = await this.backend.call<PaperInfo>('paper.open')
        if (!this.disposed && JSON.stringify(next) !== JSON.stringify(this.info)) {
          this.info = next
          this.events.info(next)
        }
      } catch {
        // the backend's status says what went wrong; the last known layout stays
      } finally {
        this.refreshing = null
      }
    })()
    return this.refreshing
  }

  dispose(): void {
    this.disposed = true
    this.closed.abort()
    this.watcher.stop()
    this.queue.dispose()
    this.backend.stop()
  }

  /** Have the backend make the shadow ready for a journal's format (it puts the Quarto extension and a
   * metadata file under the shadow's `_extensions/`, nothing in the paper), and say what to run. */
  private async prepareStyle(job: RenderJob): Promise<PreparedStyle> {
    const prepared = await this.backend.call<PreparedFormat>('format.prepare', { folder: this.shadow, format: job.style })
    const doc = prepared.documents.find((d) => d.path === job.doc)
    if (!doc || doc.own) return { own: true, notes: doc?.notes ?? prepared.notes }
    return { args: doc.args, output: path.join(this.shadow, doc.output), keep: path.join(this.keptFolder(job), path.basename(doc.output)), notes: prepared.notes }
  }

  /** Where a PDF's last render in one format is kept: beside the shadows, in a folder of this paper's own,
   * one per format, the paper's own format (`preprint`) included. */
  private keptFolder(job: RenderJob): string {
    const style = String(job.style || PREPRINT)
    return path.join(path.dirname(path.dirname(this.shadow)), 'formats', path.basename(this.shadow), style.replace(/[^\w.-]+/g, '_'))
  }

  private async prepareShadow(): Promise<void> {
    await syncShadow(
      this.repo,
      this.shadow,
      this.info.documents.map((d) => d.path),
    )
  }
}

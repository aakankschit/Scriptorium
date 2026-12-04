/** Running Quarto in the paper's shadow folder. */

import { existsSync, promises as fs } from 'node:fs'
import path from 'node:path'
import { parse as parseYaml } from 'yaml'
import { PREPRINT, type PythonEnv, type RenderJob } from '@shared/types'
import { envWithPath, findPathKey, mergePath, which } from './env'
import { spawnTool } from './proc'
import type { Runner, RunResult } from './renderQueue'

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g

type Meta = Record<string, unknown>

function asMeta(value: unknown): Meta {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Meta) : {}
}

/** The YAML block that opens a .qmd, parsed; {} when there is none or it does not parse. */
export function frontMatter(text: string): Meta {
  const m = /^---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(text)
  if (!m) return {}
  try {
    return asMeta(parseYaml(m[1]))
  } catch {
    return {}
  }
}

/**
 * Whether the PDF numbers its sections: the document's own setting, else the
 * project's, the PDF format's before the general one. The HTML preview is made
 * to follow it, so a paper with hand-typed numbers is not numbered twice.
 */
export function pdfNumbersSections(docMeta: Meta, projectMeta: Meta): boolean {
  for (const meta of [docMeta, projectMeta]) {
    const pdf = asMeta(asMeta(meta.format).pdf)
    if (typeof pdf['number-sections'] === 'boolean') return pdf['number-sections']
    if (typeof meta['number-sections'] === 'boolean') return meta['number-sections']
  }
  return false
}

/** The arguments for `quarto` to render one document in one format. */
export function quartoArgs(job: RenderJob, numberSections: boolean): string[] {
  if (job.format === 'html') {
    return ['render', job.doc, '--to', 'html', '-M', `number-sections:${numberSections}`, '-M', 'embed-resources:false']
  }
  return ['render', job.doc, '--to', 'pdf']
}

/** Where Quarto writes a document's output: under the project's `output-dir`, when it sets one. */
export function outputPath(shadow: string, job: RenderJob, projectMeta: Meta = {}): string {
  const outputDir = asMeta(projectMeta.project)['output-dir']
  const base = typeof outputDir === 'string' && outputDir ? path.join(shadow, outputDir) : shadow
  const extension = process.platform === 'win32' ? /\.[^./\\]+$/ : /\.[^./]+$/
  return path.join(base, job.doc.replace(extension, `.${job.format}`))
}

async function readMeta(file: string): Promise<Meta> {
  try {
    return asMeta(parseYaml(await fs.readFile(file, 'utf8')))
  } catch {
    return {}
  }
}

export interface QuartoOptions {
  quarto?: string
  shadow: string
  env: NodeJS.ProcessEnv
  /** The paper's Python as it is now: asked at each render, since the author can change it in the window. */
  python: () => Pick<PythonEnv, 'python' | 'activate'> | null
  /** Called before each render, to bring the shadow up to date. */
  prepare: () => Promise<void>
  /** For a PDF set as a journal (`job.style`): makes the shadow ready for that format and says what to
   * run. Some journals use the ordinary PDF for SI and return only notes for that document. */
  style?: (job: RenderJob) => Promise<PreparedStyle>
  /** The folder a PDF is kept in after its render, one for each format (`job.style`), the paper's own
   * included: every format writes the same file in the shadow, and each one's last PDF must outlive the
   * next one's render. Without it, a PDF in the paper's own format is shown where Quarto wrote it. */
  kept?: (job: RenderJob) => string
}

export type PreparedStyle = StyleRun | { own: true; notes: string[] }

export interface StyleRun {
  /** What follows `quarto render <doc>`. */
  args: string[]
  /** Where Quarto writes the PDF, and where it is kept afterwards: every format writes one file name,
   * and each format's last PDF must outlive the next format's render. */
  output: string
  keep: string
  notes: string[]
}

/**
 * The environment Quarto renders in: the paper's Python named outright, with its
 * environment in use as if activated. Left to itself Quarto takes the first python3
 * on PATH and never looks in the paper's folder (scriptorium/pyenv.py says more);
 * the backend runs single cells with this same interpreter, and it is the one the
 * status bar names.
 */
export function renderEnv(base: NodeJS.ProcessEnv, python: Pick<PythonEnv, 'python' | 'activate'> | null): NodeJS.ProcessEnv {
  const env = { ...base }
  if (!python?.python) return env
  // An environment active where the app was started (a terminal with a venv on) is not the paper's,
  // and Quarto would prefer its kernel: only the paper's own activation below names one.
  delete env.VIRTUAL_ENV
  delete env.CONDA_PREFIX
  delete env.CONDA_DEFAULT_ENV
  env.QUARTO_PYTHON = python.python
  // A cell that imports the paper's own module (code/figlib.py) would have Python leave a
  // __pycache__ folder beside it, and in the shadow that folder is a link to the paper's.
  env.PYTHONDONTWRITEBYTECODE = '1'
  if (python.activate) {
    Object.assign(env, python.activate.vars)
    const searchPath = env[findPathKey(env)]
    // Activation can include another TeX installation (notably a conda environment).
    // Preserve the launcher's tool directories ahead of the paper environment.
    const dirs = (searchPath || '').split(path.delimiter)
    const texAt = env.SCRIPTORIUM_TEX_BIN ? dirs.indexOf(env.SCRIPTORIUM_TEX_BIN) : -1
    const tools = dirs.slice(0, texAt + 1).join(path.delimiter)
    return envWithPath(env, mergePath(tools, python.activate.path, searchPath))
  }
  return env
}

/** A runner for the render queue: `quarto render` in the shadow, its output streamed to the log. */
export function quartoRunner(options: QuartoOptions): Runner {
  return async (job, onLog, signal): Promise<RunResult> => {
    const quarto = options.quarto ?? which('quarto', options.env)
    if (!quarto) {
      onLog('Choose a Quarto installation in Setup.\n')
      return { code: null }
    }
    await options.prepare()
    const docText = await fs.readFile(path.join(options.shadow, job.doc), 'utf8').catch(() => '')
    const project = await readMeta(path.join(options.shadow, '_quarto.yml'))
    let args = quartoArgs(job, pdfNumbersSections(frontMatter(docText), project))
    let output = outputPath(options.shadow, job, project)
    const prepared = job.format === 'pdf' && job.style && job.style !== PREPRINT && options.style ? await options.style(job) : null
    const styled = prepared && 'args' in prepared ? prepared : null
    if (styled) {
      args = ['render', job.doc, ...styled.args]
      output = styled.output
    }
    if (job.format === 'pdf' && options.env.SCRIPTORIUM_TEX_BIN) {
      // Quarto otherwise prefers ~/Library/TinyTeX even when a different TeX heads PATH.
      args.push('-M', 'latex-tinytex:false')
      if (!options.env.SCRIPTORIUM_TEX_OWNED) args.push('-M', 'latex-auto-install:false')
    }
    const python = options.python()
    const env = renderEnv(options.env, python)
    onLog(`$ quarto ${args.join(' ')}\n`)
    if (job.format === 'pdf') onLog(styled ? `  set as ${job.style}\n` : job.style && job.style !== PREPRINT ? `  ${job.doc} is set in the paper’s own format for ${job.style}\n` : '  set in the paper’s own format\n')
    for (const note of prepared?.notes ?? []) onLog(`  note: ${note}\n`)
    if (python?.python) onLog(`  with ${python.python}\n`)
    if (process.platform === 'win32' && signal.aborted) return { code: null }
    const code = await new Promise<number | null>((resolve) => {
      const child = spawnTool(quarto, args, { cwd: options.shadow, env, signal, ...(process.platform === 'win32' ? { windowsHide: true } : {}) })
      child.stdout.setEncoding('utf8')
      child.stderr.setEncoding('utf8')
      const log = (chunk: string): void => onLog(chunk.replace(ANSI, ''))
      child.stdout.on('data', log)
      child.stderr.on('data', log)
      child.on('error', (e) => {
        if (e.name !== 'AbortError') onLog(`\n${e.message}\n`)
        resolve(null)
      })
      child.on(process.platform === 'win32' ? 'close' : 'exit', (exit) => resolve(process.platform === 'win32' && signal.aborted ? null : exit))
    })
    if (code === 0 && !existsSync(output)) {
      onLog(`\nQuarto finished, but ${path.basename(output)} was not written.\n`)
      return { code: 1 }
    }
    const keep = styled ? styled.keep : job.format === 'pdf' && options.kept ? path.join(options.kept(job), path.basename(output)) : null
    if (code === 0 && keep) {
      await fs.mkdir(path.dirname(keep), { recursive: true })
      await fs.copyFile(output, keep)
      return { code, output: keep, notes: prepared?.notes }
    }
    return { code, output }
  }
}

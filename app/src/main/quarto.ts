/** Running Quarto in the paper's shadow folder. */

import { spawn } from 'node:child_process'
import { existsSync, promises as fs } from 'node:fs'
import path from 'node:path'
import { parse as parseYaml } from 'yaml'
import type { RenderJob } from '@shared/types'
import { which } from './env'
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
  return path.join(base, job.doc.replace(/\.[^./]+$/, `.${job.format}`))
}

async function readMeta(file: string): Promise<Meta> {
  try {
    return asMeta(parseYaml(await fs.readFile(file, 'utf8')))
  } catch {
    return {}
  }
}

export interface QuartoOptions {
  shadow: string
  env: NodeJS.ProcessEnv
  /** The paper's Python for Quarto's Jupyter kernel, when it names one. */
  python: string | null
  /** Called before each render, to bring the shadow up to date. */
  prepare: () => Promise<void>
}

/** A runner for the render queue: `quarto render` in the shadow, its output streamed to the log. */
export function quartoRunner(options: QuartoOptions): Runner {
  return async (job, onLog, signal): Promise<RunResult> => {
    const quarto = which('quarto', options.env)
    if (!quarto) {
      onLog('Cannot find quarto on the PATH. Install it from https://quarto.org.\n')
      return { code: null }
    }
    await options.prepare()
    const docText = await fs.readFile(path.join(options.shadow, job.doc), 'utf8').catch(() => '')
    const project = await readMeta(path.join(options.shadow, '_quarto.yml'))
    const args = quartoArgs(job, pdfNumbersSections(frontMatter(docText), project))
    const env = { ...options.env }
    if (options.python) env.QUARTO_PYTHON = options.python
    onLog(`$ quarto ${args.join(' ')}\n`)
    const output = outputPath(options.shadow, job, project)
    const code = await new Promise<number | null>((resolve) => {
      const child = spawn(quarto, args, { cwd: options.shadow, env, signal })
      child.stdout.setEncoding('utf8')
      child.stderr.setEncoding('utf8')
      const log = (chunk: string): void => onLog(chunk.replace(ANSI, ''))
      child.stdout.on('data', log)
      child.stderr.on('data', log)
      child.on('error', (e) => {
        if (e.name !== 'AbortError') onLog(`\n${e.message}\n`)
        resolve(null)
      })
      child.on('exit', (exit) => resolve(exit))
    })
    if (code === 0 && !existsSync(output)) {
      onLog(`\nQuarto finished, but ${path.basename(output)} was not written.\n`)
      return { code: 1 }
    }
    return { code, output }
  }
}

/** The shadow of a paper: a folder outside the paper that Quarto renders in, so
 * a render writes nothing in the paper itself.
 *
 * It cannot go in the paper's `.scriptorium/`: under a folder whose name starts
 * with a dot, Quarto does not count the document as part of the project and
 * drops everything `_quarto.yml` sets (the bibliography, the PDF engine).
 *
 * Quarto puts its intermediate files beside the source. For a PDF that is
 * `<name>.tex`, written and then deleted, which removes a `manuscript.tex` the
 * paper tracks. In the shadow, the documents being rendered and the project
 * files are real copies; everything else is a link to the paper's own file or
 * folder, so includes, figures, the bibliography and the paper's Python modules
 * are all found. Earlier outputs for the same documents are left out, for
 * Quarto to write its own. So are dot-files: Quarto adds lines to a project's
 * `.gitignore`, and through a link that would be the paper's.
 */

import { promises as fs } from 'node:fs'
import path from 'node:path'

/** Top-level entries that a render writes. (Names starting with a dot are skipped at every level.) */
const SKIP_TOP = new Set(['_output', '_site', '_book', '_freeze'])

const PROJECT_FILE = /^_quarto(-[\w.-]+)?\.ya?ml$|^_metadata\.ya?ml$/
const OUTPUT_SUFFIXES = ['.tex', '.pdf', '.html', '.docx', '.quarto_ipynb', '_files', '.log', '.aux']

export interface ShadowReport {
  copied: string[]
  linked: number
  unlinked: number
}

/** Is `rel` something a render of one of `targets` writes beside it? */
export function isRenderOutput(rel: string, targets: string[]): boolean {
  return targets.some((target) => {
    const stem = target.replace(/\.[^./]+$/, '')
    return OUTPUT_SUFFIXES.some((suffix) => rel === stem + suffix)
  })
}

async function lstatOrNull(p: string) {
  try {
    return await fs.lstat(p)
  } catch {
    return null
  }
}

async function copyIfDifferent(from: string, to: string): Promise<boolean> {
  const next = await fs.readFile(from)
  const st = await lstatOrNull(to)
  if (st?.isSymbolicLink() || st?.isDirectory()) await fs.rm(to, { recursive: true, force: true })
  else if (st) {
    const current = await fs.readFile(to)
    if (current.equals(next)) return false
  }
  await fs.writeFile(to, next)
  return true
}

/** The paper's Quarto extensions. A journal's format is put in the shadow's own (formats.prepare
 * turns the link into a folder of links to each of the paper's extensions, beside its `scriptorium/`). */
const EXTENSIONS = '_extensions'

/** Link in `mine` each thing in `real` that it lacks, and unlink what `real` no longer has: an
 * extension the paper gains after a journal's render reaches the shadow too. What is not a link
 * (the journal's format) is left. */
async function linkChildren(real: string, mine: string, report: ShadowReport): Promise<void> {
  const there = new Set<string>()
  for (const entry of await fs.readdir(real, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
    there.add(entry.name)
    const to = path.join(mine, entry.name)
    if (await lstatOrNull(to)) continue
    await fs.symlink(path.join(real, entry.name), to)
    report.linked++
  }
  for (const entry of await fs.readdir(mine, { withFileTypes: true })) {
    if (entry.isSymbolicLink() && !entry.name.startsWith('.') && !there.has(entry.name)) {
      await fs.unlink(path.join(mine, entry.name))
      report.unlinked++
    }
  }
}

/**
 * Bring the shadow at `shadow` up to date with the paper at `repo`.
 * `targets` are the documents that get rendered, as paths from the paper's folder.
 */
export async function syncShadow(repo: string, shadow: string, targets: string[]): Promise<ShadowReport> {
  const report: ShadowReport = { copied: [], linked: 0, unlinked: 0 }
  const wanted = targets.map((t) => t.split(path.sep).join('/'))

  async function mirror(dirRel: string): Promise<void> {
    const real = path.join(repo, dirRel)
    const mine = path.join(shadow, dirRel)
    await fs.mkdir(mine, { recursive: true })
    const links = new Set<string>()
    for (const entry of await fs.readdir(real, { withFileTypes: true })) {
      const name = entry.name
      const rel = dirRel ? `${dirRel}/${name}` : name
      if (name.startsWith('.') || (!dirRel && SKIP_TOP.has(name))) continue
      if (isRenderOutput(rel, wanted)) continue
      const from = path.join(real, name)
      const to = path.join(mine, name)
      if (wanted.includes(rel) || (entry.isFile() && PROJECT_FILE.test(name))) {
        if (await copyIfDifferent(from, to)) report.copied.push(rel)
      } else if (entry.isDirectory() && wanted.some((t) => t.startsWith(rel + '/'))) {
        const st = await lstatOrNull(to)
        if (st?.isSymbolicLink()) await fs.unlink(to)
        await mirror(rel)
      } else {
        links.add(name)
        const st = await lstatOrNull(to)
        if (st?.isSymbolicLink()) {
          if ((await fs.readlink(to)) === from) continue
          await fs.unlink(to)
        } else if (st?.isDirectory() && !dirRel && name === EXTENSIONS && entry.isDirectory()) {
          await linkChildren(from, to, report)
          continue
        } else if (st) {
          continue // something a render made under this name: leave it
        }
        await fs.symlink(from, to)
        report.linked++
      }
    }
    // links to things the paper no longer has
    for (const entry of await fs.readdir(mine, { withFileTypes: true })) {
      if (entry.isSymbolicLink() && !links.has(entry.name)) {
        await fs.unlink(path.join(mine, entry.name))
        report.unlinked++
      }
    }
  }

  await mirror('')
  return report
}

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

import { constants, promises as fs, type Dirent } from 'node:fs'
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

type Fallback = 'hardlink' | 'copy'

interface ShadowOptions {
  platform?: NodeJS.Platform
  links?: Pick<typeof fs, 'symlink' | 'link'> & { readlink: (file: string) => Promise<string> }
}

/** Is `rel` something a render of one of `targets` writes beside it? */
export function isRenderOutput(rel: string, targets: string[], platform = process.platform): boolean {
  const win = platform === 'win32'
  const name = win ? rel.replaceAll('\\', '/') : rel
  return targets.some((target) => {
    const doc = win ? target.replaceAll('\\', '/') : target
    const stem = doc.replace(/\.[^./]+$/, '')
    return OUTPUT_SUFFIXES.some((suffix) => name === stem + suffix)
  })
}

async function lstatOrNull(p: string) {
  try {
    return await fs.lstat(p)
  } catch {
    return null
  }
}

async function copyIfDifferent(from: string, to: string, win: boolean): Promise<boolean> {
  const next = await fs.readFile(from)
  const st = await lstatOrNull(to)
  if (win && (st?.isSymbolicLink() || (st?.isFile() && st.nlink > 1))) await fs.unlink(to)
  else if (st?.isSymbolicLink() || st?.isDirectory()) await fs.rm(to, { recursive: true, force: true })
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
const GENERATED_EXTENSIONS = 'scriptorium'
const syncing = new Map<string, Promise<ShadowReport>>()

/** Fallback files look like ordinary files to lstat. Remember them beside the shadow so a
 * later run can refresh or remove them without touching files a render wrote. */
async function readFallbacks(file: string): Promise<Map<string, Fallback>> {
  const text = await fs.readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return '{}'
    throw error
  })
  const fallbacks = new Map<string, Fallback>()
  for (const [rel, kind] of Object.entries(JSON.parse(text) as Record<string, unknown>)) {
    if ((kind === 'copy' || kind === 'hardlink') && rel.split('/').every((part) => part && part !== '.' && part !== '..' && !/[\\:]/.test(part))) {
      fallbacks.set(rel, kind)
    }
  }
  return fallbacks
}

/**
 * Bring the shadow at `shadow` up to date with the paper at `repo`.
 * `targets` are the documents that get rendered, as paths from the paper's folder.
 */
export function syncShadow(repo: string, shadow: string, targets: string[], options: ShadowOptions = {}): Promise<ShadowReport> {
  if ((options.platform ?? process.platform) !== 'win32') return mirrorShadow(repo, shadow, targets, options)

  // Diff requests can share a shadow. Let a previous sync finish updating its fallback file list first.
  const key = path.resolve(shadow).toLowerCase()
  const previous = syncing.get(key)
  const next = (previous ?? Promise.resolve()).catch(() => {}).then(() => mirrorShadow(repo, shadow, targets, options))
  syncing.set(key, next)
  return next.finally(() => { if (syncing.get(key) === next) syncing.delete(key) })
}

async function mirrorShadow(repo: string, shadow: string, targets: string[], options: ShadowOptions): Promise<ShadowReport> {
  const report: ShadowReport = { copied: [], linked: 0, unlinked: 0 }
  const win = (options.platform ?? process.platform) === 'win32'
  const wanted = win ? targets.map((t) => t.replaceAll('\\', '/')) : targets
  const linkFs = options.links ?? fs
  const manifest = shadow + '.mirrored-files.json'
  const fallbacks = win ? await readFallbacks(manifest) : new Map<string, Fallback>()
  const before = JSON.stringify(Object.fromEntries(fallbacks))
  const live = new Set<string>()

  async function isDirectory(entry: Dirent, from: string): Promise<boolean> {
    return entry.isDirectory() || (win && entry.isSymbolicLink() && (await fs.stat(from).catch(() => null))?.isDirectory() === true)
  }

  async function mirrorLink(from: string, to: string, rel: string, entry: Dirent): Promise<void> {
    const st = await lstatOrNull(to)
    const kind = fallbacks.get(rel)
    const directory = win && await isDirectory(entry, from)
    if (st?.isSymbolicLink()) {
      const target = await linkFs.readlink(to)
      if (win ? path.resolve(path.dirname(to), target) === path.resolve(from) : target === from) {
        fallbacks.delete(rel)
        return
      }
      await fs.unlink(to)
    } else if (kind && st?.isFile()) {
      if (!directory) {
        if (kind === 'copy' && st.nlink === 1) {
          if (await copyIfDifferent(from, to, win)) report.copied.push(rel)
          return
        }
        const source = await fs.stat(from, { bigint: true })
        const dest = await fs.stat(to, { bigint: true })
        if (source.dev === dest.dev && source.ino === dest.ino) return
      }
      await fs.unlink(to)
    } else if (st) {
      return // something a render made under this name
    }

    fallbacks.delete(rel)
    if (!win || directory) {
      if (win) await linkFs.symlink(from, to, 'junction')
      else await linkFs.symlink(from, to)
    } else {
      try {
        await linkFs.symlink(from, to)
      } catch (error) {
        if (!['EPERM', 'ENOTSUP', 'UNKNOWN'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
        try {
          await linkFs.link(from, to)
          fallbacks.set(rel, 'hardlink')
        } catch {
          await fs.copyFile(from, to, constants.COPYFILE_EXCL)
          fallbacks.set(rel, 'copy')
        }
      }
    }
    report.linked++
  }

  /** A journal's format lives beside the paper's mirrored extensions and is left alone. */
  async function linkChildren(real: string | null, mine: string): Promise<void> {
    const there = new Set<string>()
    const entries = real ? await fs.readdir(real, { withFileTypes: true }) : []
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      // The backend creates and replaces extensions here when it prepares a journal.
      if (win && entry.name.toLowerCase() === GENERATED_EXTENSIONS) continue
      there.add(entry.name)
      const from = path.join(real!, entry.name)
      const to = path.join(mine, entry.name)
      if (win) {
        const rel = `${EXTENSIONS}/${entry.name}`
        live.add(rel)
        await mirrorLink(from, to, rel, entry)
      } else if (!(await lstatOrNull(to))) {
        await linkFs.symlink(from, to)
        report.linked++
      }
    }
    for (const entry of await fs.readdir(mine, { withFileTypes: true })) {
      if (entry.isSymbolicLink() && !entry.name.startsWith('.') && !there.has(entry.name)) {
        await fs.unlink(path.join(mine, entry.name))
        report.unlinked++
      }
    }
  }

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
        if (await copyIfDifferent(from, to, win)) report.copied.push(rel)
        fallbacks.delete(rel)
      } else if (entry.isDirectory() && wanted.some((t) => t.startsWith(rel + '/'))) {
        const st = await lstatOrNull(to)
        if (st?.isSymbolicLink() || (st?.isFile() && fallbacks.has(rel))) await fs.unlink(to)
        fallbacks.delete(rel)
        await mirror(rel)
      } else {
        links.add(name)
        if (!dirRel && name === EXTENSIONS && await isDirectory(entry, from)) {
          const st = await lstatOrNull(to)
          if (win) {
            // Python sees a junction as a directory. Keep _extensions itself local so
            // journal preparation cannot write into the paper through a junction.
            if (st?.isSymbolicLink() || (st?.isFile() && fallbacks.has(rel))) await fs.unlink(to)
            fallbacks.delete(rel)
            await fs.mkdir(to, { recursive: true })
          }
          if (win || st?.isDirectory()) {
            await linkChildren(from, to)
            continue
          }
        }
        live.add(rel)
        await mirrorLink(from, to, rel, entry)
      }
    }
    // links to things the paper no longer has
    for (const entry of await fs.readdir(mine, { withFileTypes: true })) {
      if (entry.isSymbolicLink() && !links.has(entry.name)) {
        await fs.unlink(path.join(mine, entry.name))
        report.unlinked++
      } else if (win && !dirRel && entry.name === EXTENSIONS && entry.isDirectory() && !links.has(entry.name)) {
        await linkChildren(null, path.join(mine, entry.name))
      }
    }
  }

  try {
    await mirror('')
    for (const rel of fallbacks.keys()) {
      if (live.has(rel)) continue
      const parts = rel.split('/')
      const name = parts.pop()!
      let dir = shadow
      for (const part of parts) {
        dir = path.join(dir, part)
        // lstat reports a Windows junction as a symlink. Never follow one during cleanup.
        if (!(await lstatOrNull(dir))?.isDirectory()) {
          dir = ''
          break
        }
      }
      if (dir) {
        const to = path.join(dir, name)
        if ((await lstatOrNull(to))?.isFile()) {
          await fs.unlink(to)
          report.unlinked++
        }
      }
      fallbacks.delete(rel)
    }
  } finally {
    const after = JSON.stringify(Object.fromEntries(fallbacks))
    if (after !== before) {
      const tmp = manifest + '.tmp'
      await fs.writeFile(tmp, after)
      await fs.rename(tmp, manifest)
    }
  }
  return report
}

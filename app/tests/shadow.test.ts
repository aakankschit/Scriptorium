/** The paper's Quarto extensions in the shadow, once a journal's format has been put beside them. */

import { existsSync, lstatSync, mkdirSync, mkdtempSync, promises as fs, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { syncShadow } from '../src/main/shadow'

let root: string
let repo: string
let shadow: string

const write = (rel: string, text = rel): void => {
  mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true })
  writeFileSync(path.join(repo, rel), text)
}
const isLink = (rel: string): boolean => lstatSync(path.join(shadow, rel)).isSymbolicLink()

/** What formats.prepare does to the shadow for a journal: `_extensions` becomes a folder of its own,
 * with a link to each of the paper's extensions and the journal's format beside them. */
function prepareJournal(): void {
  const mine = path.join(shadow, '_extensions')
  const real = path.join(repo, '_extensions')
  if (existsSync(mine) && lstatSync(mine).isSymbolicLink()) {
    unlinkSync(mine)
    mkdirSync(mine)
    symlinkSync(path.join(real, 'ext-a'), path.join(mine, 'ext-a'), 'dir')
  }
  mkdirSync(path.join(mine, 'scriptorium', 'jtest'), { recursive: true })
  writeFileSync(path.join(mine, 'scriptorium', 'jtest', '_extension.yml'), 'title: J. Tests\n')
}

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-shadow-'))
  repo = path.join(root, 'paper')
  shadow = path.join(root, 'cache', 'paper-shadow')
  write('manuscript.qmd')
  write('_quarto.yml')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('the paper’s extensions in the shadow', () => {
  it('follow the paper after a journal’s render: one added is linked, one removed is unlinked', async () => {
    write('_extensions/ext-a/_extension.yml')
    await syncShadow(repo, shadow, ['manuscript.qmd'])
    expect(isLink('_extensions')).toBe(process.platform !== 'win32')
    prepareJournal()
    write('_extensions/ext-b/_extension.yml')
    await syncShadow(repo, shadow, ['manuscript.qmd'])
    expect(isLink('_extensions')).toBe(false)
    expect(path.resolve(readlinkSync(path.join(shadow, '_extensions', 'ext-b')))).toBe(path.join(repo, '_extensions', 'ext-b'))
    expect(isLink('_extensions/ext-a')).toBe(true)
    // the journal's format is left as it is
    expect(isLink('_extensions/scriptorium')).toBe(false)
    expect(existsSync(path.join(shadow, '_extensions', 'scriptorium', 'jtest', '_extension.yml'))).toBe(true)
    rmSync(path.join(repo, '_extensions', 'ext-a'), { recursive: true })
    await syncShadow(repo, shadow, ['manuscript.qmd'])
    expect(existsSync(path.join(shadow, '_extensions', 'ext-a'))).toBe(false)
    expect(existsSync(path.join(shadow, '_extensions', 'scriptorium', 'jtest', '_extension.yml'))).toBe(true)
    // nothing to do the second time
    expect(await syncShadow(repo, shadow, ['manuscript.qmd'])).toEqual({ copied: [], linked: 0, unlinked: 0 })
  })

  it('reach the shadow when the paper had none before a journal’s render', async () => {
    await syncShadow(repo, shadow, ['manuscript.qmd'])
    prepareJournal()
    write('_extensions/ext-c/_extension.yml')
    await syncShadow(repo, shadow, ['manuscript.qmd'])
    expect(path.resolve(readlinkSync(path.join(shadow, '_extensions', 'ext-c')))).toBe(path.join(repo, '_extensions', 'ext-c'))
    expect(existsSync(path.join(shadow, '_extensions', 'scriptorium', 'jtest', '_extension.yml'))).toBe(true)
  })
})

describe('a Windows shadow without permission to create file symlinks', () => {
  function windowsLinks() {
    const symlink = vi.fn<typeof fs.symlink>(async (from, to, type) => {
      if (type === 'junction') return fs.symlink(from, to, type)
      throw Object.assign(new Error('Symlink privilege required'), { code: 'EPERM' })
    })
    const readlink = vi.fn((to: string) => fs.readlink(to))
    const link = vi.fn<typeof fs.link>(fs.link)
    return { symlink, link, readlink }
  }

  it('uses a hard link, updates it when a save replaces the inode, and removes it when the file goes away', async () => {
    const links = windowsLinks()
    const sync = () => syncShadow(repo, shadow, ['manuscript.qmd'], { platform: 'win32', links })
    const from = path.join(repo, 'references.bib')
    const to = path.join(shadow, 'references.bib')
    write('references.bib', 'first')
    await sync()
    expect(links.symlink).toHaveBeenCalledWith(from, to)
    expect(links.link).toHaveBeenCalledWith(from, to)
    expect(statSync(to).nlink).toBe(2)

    rmSync(from)
    write('references.bib', 'replacement')
    expect((await sync()).linked).toBe(1)
    expect(readFileSync(to, 'utf8')).toBe('replacement')
    expect(statSync(to).nlink).toBe(2)

    rmSync(from)
    expect((await sync()).unlinked).toBe(1)
    expect(existsSync(to)).toBe(false)
  })

  it('disconnects a hard-linked document when it becomes a render target', async () => {
    const links = windowsLinks()
    const opts = { platform: 'win32' as const, links }
    write('sections/main.qmd', 'paper')
    await syncShadow(repo, shadow, ['sections/main.qmd'], opts)
    const from = path.join(repo, 'manuscript.qmd')
    expect(statSync(from).nlink).toBe(2)
    await syncShadow(repo, shadow, ['manuscript.qmd'], opts)
    writeFileSync(path.join(shadow, 'manuscript.qmd'), 'shadow only')
    expect(readFileSync(from, 'utf8')).toBe('manuscript.qmd')
  })

  it('refreshes copied assets and removes stale copies in the root and extensions, keeping render files', async () => {
    const links = windowsLinks()
    links.link.mockRejectedValue(Object.assign(new Error('Cross-volume link'), { code: 'EXDEV' }))
    const sync = () => syncShadow(repo, shadow, ['manuscript.qmd'], { platform: 'win32', links })
    write('references.bib', 'first')
    write('_extensions/asset.txt', 'first')
    await sync()
    const bib = path.join(shadow, 'references.bib')
    const asset = path.join(shadow, '_extensions', 'asset.txt')
    expect(links.link).toHaveBeenCalledTimes(2)
    expect(readFileSync(bib, 'utf8')).toBe('first')
    expect(statSync(bib).nlink).toBe(1)
    expect(isLink('_extensions')).toBe(false)
    prepareJournal()
    const output = path.join(shadow, 'manuscript.html')
    writeFileSync(output, 'rendered')

    write('references.bib', 'other')
    write('_extensions/asset.txt', 'other')
    expect((await sync()).copied.sort()).toEqual(['_extensions/asset.txt', 'references.bib'])
    expect(readFileSync(bib, 'utf8')).toBe('other')
    expect(readFileSync(asset, 'utf8')).toBe('other')

    rmSync(path.join(repo, 'references.bib'))
    rmSync(path.join(repo, '_extensions'), { recursive: true })
    expect((await sync()).unlinked).toBe(2)
    expect(existsSync(bib)).toBe(false)
    expect(existsSync(asset)).toBe(false)
    expect(readFileSync(output, 'utf8')).toBe('rendered')
    expect(existsSync(path.join(shadow, '_extensions', 'scriptorium', 'jtest', '_extension.yml'))).toBe(true)
  })

  it('reuses junctions with a trailing separator and removes a stale junction without touching its target', async () => {
    const links = windowsLinks()
    const sync = () => syncShadow(repo, shadow, ['manuscript.qmd'], { platform: 'win32', links })
    write('figures/example.png')
    const from = path.join(repo, 'figures')
    const to = path.join(shadow, 'figures')
    await sync()
    expect(links.symlink).toHaveBeenCalledWith(from, to, 'junction')
    links.readlink.mockResolvedValueOnce(from + path.sep)
    expect((await sync()).linked).toBe(0)
    const saved = path.join(root, 'saved-figures')
    // Point a stale junction at a directory that still exists outside the paper.
    unlinkSync(to)
    await fs.rename(from, saved)
    await fs.symlink(saved, to, 'junction')
    expect((await sync()).unlinked).toBe(1)
    expect(existsSync(to)).toBe(false)
    expect(readFileSync(path.join(saved, 'example.png'), 'utf8')).toBe('figures/example.png')
  })

  it('keeps generated journal extensions local even if the paper has its own generated files', async () => {
    const rel = '_extensions/scriptorium/jtest/_extension.yml'
    write(rel, 'title: In the paper\n')
    const links = windowsLinks()
    await syncShadow(repo, shadow, ['manuscript.qmd'], { platform: 'win32', links })
    prepareJournal()
    expect(readFileSync(path.join(repo, rel), 'utf8')).toBe('title: In the paper\n')
    expect(readFileSync(path.join(shadow, rel), 'utf8')).toBe('title: J. Tests\n')
  })
})

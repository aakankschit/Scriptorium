import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { prepareTex } from '../src/main/tex'

let root: string, tex: string, archive: string
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'scriptorium-tex-'))
  tex = path.join(root, 'Support', 'TinyTeX')
  archive = path.join(root, 'TinyTeX.tar.gz')
  await fs.mkdir(path.join(root, 'TinyTeX'))
  await fs.writeFile(path.join(root, 'TinyTeX', 'release'), 'new')
  execFileSync('tar', ['-czf', archive, '-C', root, 'TinyTeX'])
})
afterEach(() => fs.rm(root, { recursive: true, force: true }))

it.each([undefined, 'other-build'])('recovers an interrupted installation or mismatch (marker %s)', async marker => {
  await fs.mkdir(tex, { recursive: true })
  await fs.mkdir(tex + '.partial-interrupted')
  await fs.writeFile(path.join(tex, 'obsolete'), 'old')
  if (marker) await fs.writeFile(path.join(tex, '.scriptorium-toolchain'), marker)
  const updates: number[] = []
  await prepareTex({ tex, archive, id: 'build-A' }, value => updates.push(value))
  expect(await fs.readdir(path.dirname(tex))).toEqual(['TinyTeX'])
  expect((await fs.readdir(tex)).sort()).toEqual(['.scriptorium-toolchain', 'release'])
  expect(await fs.readFile(path.join(tex, '.scriptorium-toolchain'), 'utf8')).toBe('build-A')
  expect(updates.at(-1)).toBe(100)
  // A matching marker skips even opening the installer.
  await fs.unlink(archive)
  await prepareTex({ tex, archive, id: 'build-A' }, () => { throw new Error('unpacked twice') })
})
it('publishes no marker after a damaged archive and preserves the old tree until recovery', async () => {
  await fs.mkdir(tex, { recursive: true })
  await fs.writeFile(path.join(tex, 'release'), 'old')
  const corrupt = archive + '.bad'
  await fs.writeFile(corrupt, 'incomplete')
  await expect(prepareTex({ tex, archive: corrupt, id: 'build-B' }, () => {})).rejects.toThrow()
  expect(await fs.readdir(path.dirname(tex))).toEqual([expect.stringMatching(/^TinyTeX\.old-/)])
  await prepareTex({ tex, archive, id: 'build-B' }, () => {})
  expect(await fs.readdir(path.dirname(tex))).toEqual(['TinyTeX'])
})

it('publishes one complete tree when multiple instances prepare TeX', async () => {
  await Promise.all(Array.from({ length: 4 }, () => prepareTex({ tex, archive, id: 'build-A' }, () => {})))
  expect(await fs.readdir(path.dirname(tex))).toEqual(['TinyTeX'])
  expect(await fs.readFile(path.join(tex, 'release'), 'utf8')).toBe('new')
  expect(await fs.readFile(path.join(tex, '.scriptorium-toolchain'), 'utf8')).toBe('build-A')
})

it('prepares LaTeX even when an interrupted extraction is still writing to its old folder', async () => {
  await fs.mkdir(path.dirname(tex), { recursive: true })
  const interrupted = tex + '.partial-interrupted'
  await fs.mkdir(interrupted)
  const cleanup = vi.spyOn(fs, 'rm').mockRejectedValueOnce(Object.assign(new Error('directory not empty'), { code: 'ENOTEMPTY' }))
  try {
    await prepareTex({ tex, archive, id: 'build-A' }, () => {})
    expect(cleanup).toHaveBeenCalledWith(interrupted, { recursive: true, force: true })
    expect(await fs.readFile(path.join(tex, 'release'), 'utf8')).toBe('new')
  } finally { cleanup.mockRestore() }
  await prepareTex({ tex, archive, id: 'build-A' }, () => {})
  expect(await fs.readdir(path.dirname(tex))).toEqual(['TinyTeX'])
})

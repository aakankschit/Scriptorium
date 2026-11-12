/** The paper's Quarto extensions in the shadow, once a journal's format has been put beside them. */

import { existsSync, lstatSync, mkdirSync, mkdtempSync, readlinkSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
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
    for (const name of ['ext-a']) symlinkSync(path.join(real, name), path.join(mine, name))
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
    expect(isLink('_extensions')).toBe(true)
    prepareJournal()
    write('_extensions/ext-b/_extension.yml')
    await syncShadow(repo, shadow, ['manuscript.qmd'])
    expect(isLink('_extensions')).toBe(false)
    expect(readlinkSync(path.join(shadow, '_extensions', 'ext-b'))).toBe(path.join(repo, '_extensions', 'ext-b'))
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
    expect(readlinkSync(path.join(shadow, '_extensions', 'ext-c'))).toBe(path.join(repo, '_extensions', 'ext-c'))
    expect(existsSync(path.join(shadow, '_extensions', 'scriptorium', 'jtest', '_extension.yml'))).toBe(true)
  })
})

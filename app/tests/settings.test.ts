/** The app's settings, as more than one window changes them. */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SettingsStore } from '../src/main/settings'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-settings-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('what is remembered of each paper', () => {
  it('is changed paper by paper: one window’s paper does not undo what another window chose for its own', () => {
    const file = path.join(dir, 'settings.json')
    const store = new SettingsStore(file)
    store.update({ papers: { '/papers/a': { open: ['a.qmd'], active: 'a.qmd', previewDoc: 'manuscript.qmd', pdfStyle: 'preprint' } } })
    store.update({ papers: { '/papers/b': { open: [], active: null, previewDoc: 'manuscript.qmd', pdfStyle: 'jtest-journal' } } })
    store.update({ papers: { '/papers/a': { open: ['a.qmd', 'b.qmd'], active: 'b.qmd', previewDoc: 'manuscript.qmd', pdfStyle: 'preprint' } } })
    expect(store.get().papers['/papers/b'].pdfStyle).toBe('jtest-journal')
    expect(store.get().papers['/papers/a'].active).toBe('b.qmd')
    // and so it is read next time
    expect(Object.keys(new SettingsStore(file).get().papers).sort()).toEqual(['/papers/a', '/papers/b'])
  })

  it('is left as it was by a change to anything else', () => {
    const store = new SettingsStore(path.join(dir, 'settings.json'))
    store.update({ papers: { '/papers/a': { open: [], active: null, previewDoc: null } } })
    store.update({ replyAuto: false })
    expect(Object.keys(store.get().papers)).toEqual(['/papers/a'])
  })
})

describe('the saved backend default', () => {
  it('migrates once on load and preserves a later explicit choice', () => {
    const file = path.join(dir, 'settings.json')
    writeFileSync(file, JSON.stringify({ backendCommand: 'scriptorium', recent: ['/paper'] }))
    const store = new SettingsStore(file)
    expect(store.get().backendCommand).toBe('')
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ backendCommand: '', settingsVersion: 1, recent: ['/paper'] })
    store.update({ backendCommand: 'scriptorium' })
    expect(new SettingsStore(file).get().backendCommand).toBe('scriptorium')
  })

  it.each([' scriptorium', 'scriptorium --verbose', '/my/bin/scriptorium'])('preserves the older explicit command %s', command => {
    const file = path.join(dir, 'settings.json')
    writeFileSync(file, JSON.stringify({ backendCommand: command }))
    expect(new SettingsStore(file).get().backendCommand).toBe(command)
  })
})

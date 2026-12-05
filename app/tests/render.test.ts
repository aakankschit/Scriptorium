/** A render in the shadow: where each format's PDF is kept, and the Python it is made with. */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { envWithPath } from '../src/main/env'
import { quartoRunner, renderEnv } from '../src/main/quarto'
import { PREPRINT, type RenderJob } from '../src/shared/types'

let root: string
let shadow: string
let bin: string

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-render-'))
  shadow = path.join(root, 'shadows', 'paper-1234')
  bin = path.join(root, 'bin')
  mkdirSync(shadow, { recursive: true })
  mkdirSync(bin)
  writeFileSync(path.join(shadow, 'manuscript.qmd'), 'A made-up paper.\n')
  // a stand-in for quarto: what it writes says how it was asked, and every format writes the same file names
  if (process.platform === 'win32') {
    writeFileSync(path.join(bin, 'quarto.cmd'), `@echo off\r\n"${process.execPath}" "%~dp0quarto.cjs" %*\r\n`)
    writeFileSync(path.join(bin, 'quarto.cjs'), `
      const { writeFileSync } = require('node:fs')
      const args = process.argv.slice(2).join(' ') + '\\n'
      for (const format of ['pdf', 'html']) writeFileSync('manuscript.' + format, args)
    `)
  } else {
    writeFileSync(path.join(bin, 'quarto'), '#!/bin/sh\necho "$*" > manuscript.pdf\necho "$*" > manuscript.html\n', { mode: 0o755 })
  }
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

/** Each format's folder, as the paper's session gives it. */
const kept = (job: RenderJob): string => path.join(root, 'formats', 'paper-1234', job.style || PREPRINT)

function runner(): ReturnType<typeof quartoRunner> {
  return quartoRunner({
    shadow,
    env: envWithPath(process.env, bin),
    python: () => null,
    prepare: async () => {},
    style: async (job) => job.style === PREPRINT
      ? { own: true, notes: ['This heading has a typed section number.'] }
      : { args: ['--to', 'jtest-pdf'], output: path.join(shadow, 'manuscript.pdf'), keep: path.join(kept(job), 'manuscript.pdf'), notes: ['The reference style prints notes.'] },
    kept,
  })
}

const render = (job: RenderJob): ReturnType<ReturnType<typeof quartoRunner>> => runner()(job, () => {}, new AbortController().signal)

describe('a PDF’s render', () => {
  it('keeps the paper’s own PDF by itself, so a journal’s render never stands in for it', async () => {
    const own = await render({ doc: 'manuscript.qmd', format: 'pdf' })
    expect(own).toEqual({ code: 0, notes: ['This heading has a typed section number.'], output: path.join(root, 'formats', 'paper-1234', 'preprint', 'manuscript.pdf') })
    const journal = await render({ doc: 'manuscript.qmd', format: 'pdf', style: 'jtest-journal' })
    expect(journal).toEqual({ code: 0, notes: ['The reference style prints notes.'], output: path.join(root, 'formats', 'paper-1234', 'jtest-journal', 'manuscript.pdf') })
    // back to the paper's own format: its last PDF is its own, though the journal's was written over it in the shadow
    expect(readFileSync(own.output!, 'utf8')).toBe('render manuscript.qmd --to pdf\n')
    expect(readFileSync(journal.output!, 'utf8')).toBe('render manuscript.qmd --to jtest-pdf\n')
    expect(readFileSync(path.join(shadow, 'manuscript.pdf'), 'utf8')).toBe('render manuscript.qmd --to jtest-pdf\n')
  })

  it('leaves the preview where Quarto wrote it', async () => {
    expect((await render({ doc: 'manuscript.qmd', format: 'html' })).output).toBe(path.join(shadow, 'manuscript.html'))
  })
})

describe('the Python a render is made with', () => {
  const started = { PATH: '/usr/bin', VIRTUAL_ENV: '/elsewhere/.venv', CONDA_PREFIX: '/opt/conda', CONDA_DEFAULT_ENV: 'base' }

  it('is the paper’s, not an environment active where the app was started', () => {
    const venv = renderEnv(started, { python: '/papers/p/.venv/bin/python', activate: { path: '/papers/p/.venv/bin', vars: { VIRTUAL_ENV: '/papers/p/.venv' } } })
    expect(venv).toMatchObject({ QUARTO_PYTHON: '/papers/p/.venv/bin/python', VIRTUAL_ENV: '/papers/p/.venv', PATH: ['/papers/p/.venv/bin', '/usr/bin'].join(path.delimiter) })
    expect(venv).not.toHaveProperty('CONDA_PREFIX')
    expect(venv).not.toHaveProperty('CONDA_DEFAULT_ENV')
    const conda = renderEnv(started, { python: '/opt/conda/envs/tactics/bin/python', activate: { path: '/opt/conda/envs/tactics/bin', vars: { CONDA_PREFIX: '/opt/conda/envs/tactics', CONDA_DEFAULT_ENV: 'tactics' } } })
    expect(conda).toMatchObject({ CONDA_PREFIX: '/opt/conda/envs/tactics', CONDA_DEFAULT_ENV: 'tactics' })
    expect(conda).not.toHaveProperty('VIRTUAL_ENV')
    // a Python in no environment: none is named
    const system = renderEnv(started, { python: '/usr/bin/python3', activate: null })
    expect(Object.keys(system).filter((name) => /VIRTUAL_ENV|CONDA_/.test(name))).toEqual([])
  })

  it('is left to Quarto when the paper names none', () => {
    expect(renderEnv(started, null)).toEqual(started)
  })
})

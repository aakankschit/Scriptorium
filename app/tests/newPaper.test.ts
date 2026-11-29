import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { answerData, create, folderProblem, newArgs, treeArgs, whatWasMade } from '../src/main/newPaper'
import { afterNote, extraRows, fieldErrors, firstAnswers, folderName, homePath, layoutKey, madeWords, treeRows } from '../src/renderer/src/lib/newPaper'
import type { NewPaperAnswers, NewPaperOffer, NewPaperResult } from '../src/shared/types'

const OFFER: NewPaperOffer = {
  templates: [
    { id: 'generic', name: 'Generic preprint (no journal yet)' },
    { id: 'acs', name: 'American Chemical Society' },
  ],
  defaults: { title: 'TODO working title', journal: 'generic', author_name: 'TODO lead author', affiliation: 'TODO affiliation', include_si: true, python_version: '3.13', use_lfs: true },
  help: {},
  identity: { author_name: 'Ada Author', author_email: 'ada@example.org' },
  layout_keys: ['journal', 'include_si', 'use_lfs'],
  tools: { uv: true, git: true, git_lfs: true },
  conda: [],
  parent: '/Users/ada/papers',
}
const ANSWERS: NewPaperAnswers = { ...firstAnswers(OFFER), title: 'Adaptive selection: a test', folder: 'adaptive-selection-a-test' }

describe('the New Paper window’s fields', () => {
  it('offers a folder name from the title', () => {
    expect(folderName('Adaptive selection: a test')).toBe('adaptive-selection-a-test')
    // an accent comes off its letter; a letter with no plain form becomes a hyphen
    expect(folderName('  Über-große Bibliotheken (2026)  ')).toBe('uber-gro-e-bibliotheken-2026')
    expect(folderName('')).toBe('')
    expect(folderName('x'.repeat(80)).length).toBe(60)
  })

  it('starts from the template’s defaults and git’s identity, without the template’s TODOs', () => {
    const first = firstAnswers(OFFER)
    expect(first).toMatchObject({ journal: 'generic', title: '', author_name: 'Ada Author', author_email: 'ada@example.org', affiliation: '', include_si: true, use_lfs: true })
    expect(first).toMatchObject({ python: 'uv', python_version: '3.13', build: true, parent: '/Users/ada/papers' })
    // with no uv, the choice falls to what there is
    expect(firstAnswers({ ...OFFER, tools: { ...OFFER.tools, uv: false, git_lfs: false } })).toMatchObject({ python: 'later', use_lfs: false })
  })

  it('says what is wrong beside the field it is wrong in', () => {
    expect(fieldErrors(ANSWERS)).toEqual({})
    expect(fieldErrors({ ...ANSWERS, title: ' ', folder: '' })).toEqual({
      title: 'Give the paper a working title. It can be changed later.',
      folder: 'Give the paper’s folder a name.',
    })
    expect(fieldErrors({ ...ANSWERS, folder: 'a/b' }).folder).toMatch(/cannot have/)
    expect(fieldErrors({ ...ANSWERS, author_orcid: '1234' }).author_orcid).toMatch(/0000-0002-1825-0097/)
    expect(fieldErrors({ ...ANSWERS, author_orcid: '0000-0002-1825-009X' })).toEqual({})
    expect(fieldErrors({ ...ANSWERS, python_version: 'three' }).python_version).toBe('Give a version like 3.13.')
    expect(fieldErrors({ ...ANSWERS, python: 'later', python_version: 'three' })).toEqual({})
    expect(fieldErrors({ ...ANSWERS, python: 'conda', conda: '' }).conda).toBeTruthy()
  })

  it('requires the title and skips folder name validation when writing into an existing folder', () => {
    expect(firstAnswers(OFFER).in_place).toBe(false)
    expect(firstAnswers(OFFER, true)).toMatchObject({ in_place: true, folder: '' })
    expect(fieldErrors({ ...ANSWERS, in_place: true, folder: '' })).toEqual({})
    expect(fieldErrors({ ...ANSWERS, in_place: true, folder: '../other', title: '' })).toEqual({
      title: 'Give the paper a working title. It can be changed later.',
    })
  })

  it('asks for the tree again only when an answer the layout depends on changes', () => {
    const key = layoutKey(ANSWERS, OFFER.layout_keys)
    expect(key).toBe('journal=generic&include_si=true&use_lfs=true')
    expect(layoutKey({ ...ANSWERS, title: 'Another title', author_name: 'B' }, OFFER.layout_keys)).toBe(key)
    expect(layoutKey({ ...ANSWERS, include_si: false }, OFFER.layout_keys)).not.toBe(key)
  })

  it('lays a list of files out as a tree, folders first', () => {
    const rows = treeRows(['SI.qmd', '_quarto.yml', 'code/figlib.py', 'code/pipeline/make_summary.py', 'manuscript.qmd', 'sections/_introduction.qmd', 'sections/si/_si-methods.qmd'])
    expect(rows.map((r) => '  '.repeat(r.depth) + r.name + (r.folder ? '/' : ''))).toEqual([
      'code/',
      '  pipeline/',
      '    make_summary.py',
      '  figlib.py',
      'sections/',
      '  si/',
      '    _si-methods.qmd',
      '  _introduction.qmd',
      'SI.qmd',
      '_quarto.yml',
      'manuscript.qmd',
    ])
    expect(extraRows(ANSWERS, OFFER).map((r) => r.name)).toEqual(['.git', '.venv'])
    expect(extraRows({ ...ANSWERS, build: false }, OFFER).map((r) => r.name)).toEqual(['.git'])
    expect(extraRows({ ...ANSWERS, python: 'later' }, { ...OFFER, tools: { ...OFFER.tools, git: false } })).toEqual([])
  })

  it('says what was and was not made', () => {
    expect(madeWords({ folder: false, paper: false, environment: false, commit: false }, ANSWERS)).toEqual(['Nothing was made: the folder is not there, or is empty.'])
    expect(madeWords({ folder: true, paper: true, environment: false, commit: false }, ANSWERS)).toEqual([
      'The paper’s files were written.',
      'Its Python environment was not built.',
      'Nothing was committed.',
    ])
    expect(madeWords({ folder: true, paper: true, environment: false, commit: true }, { ...ANSWERS, python: 'later' })).toEqual(['The paper’s files were written.', 'The first commit was made.'])
    const made = (environment: boolean, commit: boolean): NewPaperResult => ({ ok: true, code: 0, stopped: false, path: '/p', error: null, made: { folder: true, paper: true, environment, commit } })
    expect(afterNote(made(true, true), ANSWERS)).toBeNull()
    expect(afterNote(made(false, true), ANSWERS)).toMatch(/environment was not built/)
    expect(afterNote(made(false, true), { ...ANSWERS, build: false })).toBeNull()
    expect(afterNote(made(true, false), ANSWERS)).toMatch(/nothing was committed/)
    expect(homePath('/Users/ada/papers/x')).toBe('~/papers/x')
  })
})

describe('the arguments for scriptorium new', () => {
  it('answers each question, and leaves an empty one to the template', () => {
    expect(answerData({ ...ANSWERS, affiliation: '  ', author_orcid: '0000-0002-1825-0097' })).toEqual([
      '-d', 'journal=generic',
      '-d', 'title=Adaptive selection: a test',
      '-d', 'journal_name=',
      '-d', 'author_name=Ada Author',
      '-d', 'author_email=ada@example.org',
      '-d', 'author_orcid=0000-0002-1825-0097',
      '-d', 'pi_name=',
      '-d', 'include_si=true',
      '-d', 'use_lfs=true',
      '-d', 'python_version=3.13',
    ])
    expect(answerData({ ...ANSWERS, pi_name: 'P. Investigator', pi_email: 'pi@example.org' })).toContain('pi_email=pi@example.org')
  })

  it('builds the environment only when asked, and names another Python with --python', () => {
    const start = ['new', path.join(ANSWERS.parent, ANSWERS.folder), '--defaults']
    expect(newArgs(ANSWERS).slice(0, 3)).toEqual(start)
    expect(newArgs(ANSWERS)).not.toContain('--no-sync')
    expect(newArgs({ ...ANSWERS, build: false }).slice(-1)).toEqual(['--no-sync'])
    expect(newArgs({ ...ANSWERS, python: 'conda', conda: 'conda:TACTICS' }).slice(-2)).toEqual(['--python', 'conda:TACTICS'])
    expect(newArgs({ ...ANSWERS, python: 'later' }).slice(-2)).toEqual(['--python', ''])
    // a version is the uv environment's to have
    expect(newArgs({ ...ANSWERS, python: 'later' })).not.toContain('python_version=3.13')
  })

  it('lists what a folder whose name starts with a dash would hold, without taking the name for an option', () => {
    expect(treeArgs({ ...ANSWERS, folder: '-draft' }).slice(0, 3)).toEqual(['new', './-draft', '--tree'])
    expect(treeArgs({ ...ANSWERS, folder: '' }).slice(0, 3)).toEqual(['new', 'paper', '--tree'])
  })

  it('uses the existing folder as the destination and shows its basename in the tree', () => {
    const answers = { ...ANSWERS, parent: '/Users/ada/my paper/', in_place: true }
    expect(newArgs(answers).slice(0, 3)).toEqual(['new', '/Users/ada/my paper/', '--defaults'])
    expect(treeArgs(answers).slice(0, 3)).toEqual(['new', 'my paper', '--tree'])
    expect(treeArgs({ ...answers, parent: '/' }).slice(0, 3)).toEqual(['new', 'paper', '--tree'])
    expect(treeArgs({ ...answers, parent: '/Users/ada/-draft' }).slice(0, 3)).toEqual(['new', './-draft', '--tree'])
  })
})

describe('making the paper, and stopping it', () => {
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  async function until(done: () => boolean, ms = 5000): Promise<void> {
    const end = Date.now() + ms
    while (!done()) {
      if (Date.now() > end) throw new Error('waited too long')
      await new Promise((r) => setTimeout(r, 20))
    }
  }

  /** A stand-in for the backend that starts a program of its own (as `scriptorium new` starts uv and git),
   * says its process number, and waits for it. */
  function standIn(): { parent: string; command: string; env: NodeJS.ProcessEnv } {
    const parent = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-make-'))
    const script = path.join(parent, 'fake scriptorium.cjs')
    writeFileSync(script, `
      const { spawn } = require('node:child_process')
      const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30_000)'], { windowsHide: true })
      console.log('started', child.pid)
    `)
    return { parent, command: `"${process.execPath}" "${script}"`, env: process.env }
  }

  it('stops what the backend started too', async () => {
    const { parent, command, env } = standIn()
    let log = ''
    const creation = create(command, env, { ...ANSWERS, parent, folder: 'p' }, (text) => (log += text))
    await until(() => /started \d+/.test(log))
    const pid = Number(/started (\d+)/.exec(log)![1])
    try {
      creation.stop()
      expect(await creation.done).toMatchObject({ ok: false, stopped: true })
      await until(() => !alive(pid))
    } finally {
      if (alive(pid)) process.kill(pid)
      rmSync(parent, { recursive: true, force: true })
    }
  })

  it('runs nothing when stopped before it has started', async () => {
    const { parent, command, env } = standIn()
    let log = ''
    const creation = create(command, env, { ...ANSWERS, parent, folder: 'p' }, (text) => (log += text))
    creation.stop() // while the folder is still being looked at
    expect(await creation.done).toMatchObject({ ok: false, code: null, stopped: true, error: null })
    expect(log).toBe('')
    rmSync(parent, { recursive: true, force: true })
  })
})

describe('the folder a paper is made in', () => {
  const parent = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-new-'))
  mkdirSync(path.join(parent, 'empty'))
  mkdirSync(path.join(parent, 'taken'))
  writeFileSync(path.join(parent, 'taken', 'notes.txt'), 'mine\n')
  writeFileSync(path.join(parent, 'a-file'), '')

  it('can be new or empty, and nothing else', async () => {
    expect(await folderProblem(parent, 'my-paper')).toBeNull()
    expect(await folderProblem(parent, 'empty')).toBeNull()
    expect(await folderProblem(parent, 'taken')).toBe('taken already exists there and has things in it. Choose another name, or an empty folder.')
    expect(await folderProblem(parent, 'a-file')).toBe('There is already a file called a-file there.')
    expect(await folderProblem(path.join(parent, 'nowhere'), 'x')).toBe(`${path.join(parent, 'nowhere')} does not exist.`)
    expect(await folderProblem(parent, '')).toBe('Give the paper’s folder a name.')
    expect(await folderProblem(parent, 'a/b')).toMatch(/cannot have/)
    expect(await folderProblem('papers', 'x')).toMatch(/whole path/)
    expect(await folderProblem('', 'x')).toBe('Choose where to put the paper.')
  })

  it('in place, checks the selected folder itself and ignores Finder metadata', async () => {
    const empty = path.join(parent, 'empty')
    expect(await folderProblem(empty, '', true)).toBeNull()
    writeFileSync(path.join(empty, '.DS_Store'), '')
    expect(await folderProblem(empty, 'ignored/subfolder', true)).toBeNull()
    expect(await folderProblem(path.join(parent, 'taken'), 'unused', true)).toBe(
      'This folder already has things in it. Choose an empty folder, or uncheck putting files straight into it.',
    )
    expect(await folderProblem('', '', true)).toBe('Choose where to put the paper.')
    expect(await folderProblem('relative', '', true)).toMatch(/whole path/)
    expect(await folderProblem(path.join(parent, 'missing'), '', true)).toMatch(/does not exist/)
    expect(await folderProblem(path.join(parent, 'a-file'), '', true)).toMatch(/is not a folder/)
  })

  it.skipIf(process.platform === 'win32')('reports a directory without POSIX write permission', async () => {
    const locked = path.join(parent, 'locked')
    mkdirSync(locked, { mode: 0o555 })
    try {
      expect(await folderProblem(locked, 'x')).toBe(`You are not allowed to make a folder in ${locked}.`)
      expect(await folderProblem(locked, '', true)).toBe(`You are not allowed to write files in ${locked}.`)
    } finally {
      chmodSync(locked, 0o755)
    }
  })

  it('is looked at afterwards for what was made', async () => {
    expect(await whatWasMade(path.join(parent, 'my-paper'))).toEqual({ folder: false, paper: false, environment: false, commit: false })
    expect(await whatWasMade(path.join(parent, 'taken'))).toEqual({ folder: true, paper: false, environment: false, commit: false })
    writeFileSync(path.join(parent, 'taken', 'manuscript.qmd'), '# T\n')
    mkdirSync(path.join(parent, 'taken', '.venv'))
    writeFileSync(path.join(parent, 'taken', '.venv', 'pyvenv.cfg'), '')
    expect(await whatWasMade(path.join(parent, 'taken'))).toEqual({ folder: true, paper: true, environment: true, commit: false })
  })
})

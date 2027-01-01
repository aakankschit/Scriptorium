/** Noticing files changed outside the app, with and without the system's file events. */

import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { differing, isWatched, PaperWatcher, scan, type Listen } from '../src/main/watch'
import type { FileChange } from '../src/shared/types'

let repo: string
let watcher: PaperWatcher | null = null

beforeEach(() => {
  repo = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-watch-'))
  mkdirSync(path.join(repo, 'sections'))
  writeFileSync(path.join(repo, 'manuscript.qmd'), 'A made-up paper.\n')
  writeFileSync(path.join(repo, 'sections', '_results.qmd'), 'Recovery rose.\n')
})

afterEach(() => {
  watcher?.stop()
  watcher = null
  rmSync(repo, { recursive: true, force: true })
})

/** File events that never come: what a stuck fseventsd looks like to the app. */
const silent: Listen = () => ({ close: () => {} })

/** File events fired by the test. */
function byHand(): { listen: Listen; fire: (rel: string) => void } {
  let report: ((rel: string) => void) | null = null
  return {
    listen: (_repo, tell) => {
      report = tell
      return { close: () => (report = null) }
    },
    fire: (rel) => report?.(rel),
  }
}

async function until(done: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms
  while (!done()) {
    if (Date.now() > end) throw new Error('waited too long')
    await new Promise((r) => setTimeout(r, 10))
  }
}

const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** A watcher that looks through the folder often, and the changes it has told. */
async function watching(listen: Listen): Promise<FileChange[][]> {
  const told: FileChange[][] = []
  watcher = new PaperWatcher(repo, (changes) => told.push(changes), { delay: 10, every: 30, listen })
  watcher.start()
  await until(() => watcher!.ready()) // the first look through the folder is done
  return told
}

describe('looking through the paper’s folder', () => {
  it('collects dataset names without adding binary files to the source watch list', async () => {
    for (const rel of ['data/raw/a.npy', '_output/out.csv', 'tools/env/pyvenv.cfg', 'tools/env/package/data.csv', 'node_modules/a/a.csv']) {
      mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true })
      writeFileSync(path.join(repo, rel), Buffer.from([0, 255]))
    }
    const files: string[] = []
    const seen = await scan(repo, new Set(), files)
    expect(files.sort()).toEqual(['data/raw/a.npy', 'manuscript.qmd', 'sections/_results.qmd'])
    expect([...seen.keys()].sort()).toEqual(['manuscript.qmd', 'sections/_results.qmd'])
  })

  it('lists the watched files, and stays out of outputs and tool folders', async () => {
    mkdirSync(path.join(repo, '.git'))
    writeFileSync(path.join(repo, '.git', 'config.json'), '{}')
    mkdirSync(path.join(repo, '_output'))
    writeFileSync(path.join(repo, '_output', 'manuscript.tex'), 'x')
    mkdirSync(path.join(repo, 'code', 'node_modules', 'left-pad'), { recursive: true })
    writeFileSync(path.join(repo, 'code', 'node_modules', 'left-pad', 'package.json'), '{}')
    writeFileSync(path.join(repo, 'code', 'figlib.py'), 'x = 1\n')
    mkdirSync(path.join(repo, 'figures'))
    writeFileSync(path.join(repo, 'figures', 'a.png'), 'not text')
    const seen = await scan(repo)
    expect([...seen.keys()].sort()).toEqual(['code/figlib.py', 'manuscript.qmd', 'sections/_results.qmd'])
  })

  it('stays out of a Python environment, whatever its name and wherever it is', async () => {
    mkdirSync(path.join(repo, 'env', 'lib', 'python3.13', 'site-packages'), { recursive: true })
    writeFileSync(path.join(repo, 'env', 'pyvenv.cfg'), 'home = /usr/bin\n')
    writeFileSync(path.join(repo, 'env', 'lib', 'python3.13', 'site-packages', 'six.py'), 'x = 1\n')
    mkdirSync(path.join(repo, 'code', 'tools', 'conda-meta'), { recursive: true })
    writeFileSync(path.join(repo, 'code', 'tools', 'environment.yml'), 'name: tools\n')
    writeFileSync(path.join(repo, 'code', 'figlib.py'), 'x = 1\n')
    const envs = new Set<string>()
    const seen = await scan(repo, envs)
    expect([...seen.keys()].sort()).toEqual(['code/figlib.py', 'manuscript.qmd', 'sections/_results.qmd'])
    expect([...envs].sort()).toEqual(['code/tools', 'env'])
  })

  it.skipIf(process.platform === 'win32')('leaves out a folder it is not allowed to read, and finishes the look', async () => {
    mkdirSync(path.join(repo, 'private'))
    writeFileSync(path.join(repo, 'private', 'notes.md'), 'mine\n')
    chmodSync(path.join(repo, 'private'), 0o000)
    try {
      expect([...(await scan(repo)).keys()].sort()).toEqual(['manuscript.qmd', 'sections/_results.qmd'])
      const told = await watching(silent) // the first look is done
      writeFileSync(path.join(repo, 'manuscript.qmd'), 'A made-up paper, revised.\n')
      await until(() => told.length > 0)
      expect(told.flat()).toEqual([{ path: 'manuscript.qmd', exists: true }])
    } finally {
      chmodSync(path.join(repo, 'private'), 0o755)
    }
  })

  it('finds nothing in a folder that is gone', async () => {
    expect((await scan(path.join(repo, 'no-such-folder'))).size).toBe(0)
  })

  it('does not watch a tool folder at any depth', () => {
    for (const no of ['code/.venv/lib/six.py', 'code/node_modules/left-pad/package.json', 'code/__pycache__/figlib.py', 'sections/.ipynb_checkpoints/_a.qmd', 'sub/.git/config.json']) {
      expect(isWatched(no), no).toBe(false)
    }
    expect(isWatched('code/figlib.py')).toBe(true)
  })

  it('tells changed, new and removed files apart from the unchanged', () => {
    const told = new Map([['a.qmd', '1:5'], ['b.qmd', '1:5'], ['c.qmd', '1:5']])
    const now = new Map([['a.qmd', '1:5'], ['b.qmd', '2:9'], ['d.qmd', '3:1']])
    expect(differing(told, now).sort()).toEqual(['b.qmd', 'c.qmd', 'd.qmd'])
  })
})

describe('noticing a change with no file events at all', () => {
  it('tells a file written outside the app', async () => {
    const told = await watching(silent)
    writeFileSync(path.join(repo, 'sections', '_results.qmd'), 'Recovery rose to 94%.\n')
    await until(() => told.length > 0)
    expect(told).toEqual([[{ path: 'sections/_results.qmd', exists: true }]])
  })

  it('tells a new file and a removed one', async () => {
    const told = await watching(silent)
    writeFileSync(path.join(repo, 'sections', '_methods.qmd'), 'We measured.\n')
    await until(() => told.flat().some((c) => c.path === 'sections/_methods.qmd'))
    rmSync(path.join(repo, 'manuscript.qmd'))
    await until(() => told.flat().some((c) => c.path === 'manuscript.qmd'))
    expect(told.flat()).toEqual([
      { path: 'sections/_methods.qmd', exists: true },
      { path: 'manuscript.qmd', exists: false },
    ])
  })

  it('says nothing while nothing changes, and nothing about files it does not watch', async () => {
    const told = await watching(silent)
    mkdirSync(path.join(repo, 'figures'))
    writeFileSync(path.join(repo, 'figures', 'a.png'), 'not text')
    await pause(200)
    expect(told).toEqual([])
  })

  it('tells each change once, however many times the folder is looked through', async () => {
    const told = await watching(silent)
    writeFileSync(path.join(repo, 'manuscript.qmd'), 'A made-up paper, revised.\n')
    await until(() => told.length > 0)
    await pause(200)
    expect(told.flat()).toEqual([{ path: 'manuscript.qmd', exists: true }])
  })
})

describe('noticing a change with file events', () => {
  it('tells a change that both ways notice once', async () => {
    const events = byHand()
    const told = await watching(events.listen)
    writeFileSync(path.join(repo, 'manuscript.qmd'), 'A made-up paper, revised.\n')
    events.fire('manuscript.qmd')
    await until(() => told.length > 0)
    await pause(200)
    expect(told.flat()).toEqual([{ path: 'manuscript.qmd', exists: true }])
  })

  it('tells a second write to the same file', async () => {
    const events = byHand()
    const told = await watching(events.listen)
    writeFileSync(path.join(repo, 'manuscript.qmd'), 'Once.\n')
    events.fire('manuscript.qmd')
    await until(() => told.flat().length === 1)
    writeFileSync(path.join(repo, 'manuscript.qmd'), 'Twice, and longer.\n')
    events.fire('manuscript.qmd')
    await until(() => told.flat().length === 2)
    expect(told.flat().map((c) => c.path)).toEqual(['manuscript.qmd', 'manuscript.qmd'])
  })

  it('detects a Git commit and a remote change even without native file events', async () => {
    mkdirSync(path.join(repo, '.git/logs'), { recursive: true })
    const told = await watching(silent)
    writeFileSync(path.join(repo, '.git/logs/HEAD'), 'a new commit')
    writeFileSync(path.join(repo, '.git/config'), 'changed remote')
    writeFileSync(path.join(repo, '.git/index'), 'unrelated index update')
    await until(() => told.flat().length >= 2)
    expect(told.flat().map((change) => change.path).sort()).toEqual(['.git/config', '.git/logs/HEAD'])
  })

  it('drops an event for a file that has not changed, or is not watched', async () => {
    const events = byHand()
    const told = await watching(events.listen)
    events.fire('manuscript.qmd')
    events.fire('figures/a.png')
    events.fire('.git/index')
    await pause(150)
    expect(told).toEqual([])
  })

  it('drops events from a tool folder or a Python environment below the top', async () => {
    mkdirSync(path.join(repo, 'venv', 'lib'), { recursive: true })
    writeFileSync(path.join(repo, 'venv', 'pyvenv.cfg'), 'home = /usr/bin\n')
    const events = byHand()
    const told = await watching(events.listen)
    // an install into the paper's environment, and a tool's folders deep in the paper
    for (const rel of ['venv/lib/six.py', 'code/.venv/lib/six.py', 'code/node_modules/left-pad/package.json', 'code/__pycache__/figlib.py']) {
      mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true })
      writeFileSync(path.join(repo, rel), 'x = 1\n')
      events.fire(rel)
    }
    await pause(150)
    expect(told).toEqual([])
  })

  it('carries on by looking through the folder when file events fail', async () => {
    let fail: (() => void) | null = null
    let closed = false
    const told = await watching((_repo, _report, failed) => {
      fail = failed
      return { close: () => (closed = true) }
    })
    fail!()
    expect(closed).toBe(true)
    writeFileSync(path.join(repo, 'manuscript.qmd'), 'A made-up paper, revised.\n')
    await until(() => told.length > 0)
    expect(told.flat()).toEqual([{ path: 'manuscript.qmd', exists: true }])
  })

  it('tells nothing after it is stopped', async () => {
    const events = byHand()
    const told = await watching(events.listen)
    watcher!.stop()
    writeFileSync(path.join(repo, 'manuscript.qmd'), 'A made-up paper, revised.\n')
    events.fire('manuscript.qmd')
    await pause(150)
    expect(told).toEqual([])
  })
})

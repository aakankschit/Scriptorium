import { mkdirSync, mkdtempSync, readFileSync, readlinkSync, lstatSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mergePath, splitCommand, which } from '../src/main/env'
import { resolveInside } from '../src/main/paper'
import { frontMatter, outputPath, pdfNumbersSections, quartoArgs } from '../src/main/quarto'
import { errorExcerpt, RenderQueue, type RunResult } from '../src/main/renderQueue'
import { isRenderOutput, syncShadow } from '../src/main/shadow'
import { isWatched } from '../src/main/watch'
import { JsonRpcClient, RpcFailure } from '../src/shared/jsonrpc'
import type { RenderJob, RenderState } from '../src/shared/types'

describe('env', () => {
  it('merges PATH lists, first mention first', () => {
    expect(mergePath('/a:/b', undefined, '/b:/c', '')).toBe('/a:/b:/c')
  })

  it('splits a command line, keeping quoted words whole', () => {
    expect(splitCommand('scriptorium')).toEqual(['scriptorium'])
    expect(splitCommand(`uv run --project "/Users/me/My Papers/tool"  scriptorium`)).toEqual([
      'uv',
      'run',
      '--project',
      '/Users/me/My Papers/tool',
      'scriptorium',
    ])
    expect(splitCommand("a '' b")).toEqual(['a', '', 'b'])
    expect(splitCommand('   ')).toEqual([])
  })

  it('finds a program on the PATH it is given, and nothing that is not there', () => {
    expect(which('sh', { PATH: '/nowhere:/bin' })).toBe('/bin/sh')
    expect(which('sh', { PATH: '/nowhere' })).toBeNull()
    expect(which('/bin/sh', {})).toBe('/bin/sh')
  })
})

describe('JsonRpcClient', () => {
  it('matches replies to requests by id, whatever order and chunking they come in', async () => {
    const sent: { id: number; method: string }[] = []
    const client = new JsonRpcClient((line) => sent.push(JSON.parse(line)))
    const first = client.request<string>('a')
    const second = client.request<string>('b')
    expect(sent.map((m) => m.method)).toEqual(['a', 'b'])
    const replies =
      JSON.stringify({ jsonrpc: '2.0', id: sent[1].id, result: 'B' }) + '\n' + JSON.stringify({ jsonrpc: '2.0', id: sent[0].id, result: 'A' }) + '\n'
    client.feed(replies.slice(0, 17))
    client.feed(replies.slice(17))
    expect(await first).toBe('A')
    expect(await second).toBe('B')
    expect(client.waiting).toBe(0)
  })

  it('turns an error reply into a rejection that carries the code', async () => {
    let id = 0
    const client = new JsonRpcClient((line) => (id = JSON.parse(line).id))
    const call = client.request('paper.open')
    client.feed(JSON.stringify({ id, error: { code: -32000, message: 'no journal profile', data: 'trace' } }) + '\n')
    await expect(call).rejects.toMatchObject({ name: 'RpcFailure', code: -32000, message: 'no journal profile', data: 'trace' })
  })

  it('passes notifications on, and ignores lines that are not replies', () => {
    const seen: [string, unknown][] = []
    const client = new JsonRpcClient(
      () => {},
      (method, params) => seen.push([method, params]),
    )
    client.feed('a stray print\n{"method":"ready","params":{"version":"1"}}\n{"id":99,"result":1}\n\n')
    expect(seen).toEqual([['ready', { version: '1' }]])
  })

  it('rejects everything waiting when the other side goes', async () => {
    const client = new JsonRpcClient(() => {})
    const call = client.request('slow')
    client.failAll('The backend stopped')
    await expect(call).rejects.toBeInstanceOf(RpcFailure)
    await expect(call).rejects.toThrow('The backend stopped')
  })

  it('rejects a request it cannot write', async () => {
    const client = new JsonRpcClient(() => {
      throw new Error('pipe closed')
    })
    await expect(client.request('x')).rejects.toThrow('pipe closed')
    expect(client.waiting).toBe(0)
  })
})

describe('quarto helpers', () => {
  it('reads the front matter, and gives {} when there is none or it is broken', () => {
    expect(frontMatter('---\ntitle: T\nformat:\n  pdf:\n    number-sections: true\n---\n\nText')).toMatchObject({ title: 'T' })
    expect(frontMatter('# No front matter')).toEqual({})
    expect(frontMatter('---\nbroken: [unclosed\n---\n')).toEqual({})
    expect(frontMatter('---\n- a list\n---\n')).toEqual({})
  })

  it('numbers the preview only when the PDF is numbered', () => {
    const project = { format: { html: { 'number-sections': true }, pdf: { 'number-sections': false } } }
    expect(pdfNumbersSections({}, project)).toBe(false)
    expect(pdfNumbersSections({}, { 'number-sections': true })).toBe(true)
    expect(pdfNumbersSections({ format: { pdf: { 'number-sections': true } } }, project)).toBe(true)
    expect(pdfNumbersSections({ 'number-sections': false }, { 'number-sections': true })).toBe(false)
    expect(pdfNumbersSections({}, {})).toBe(false)
    expect(pdfNumbersSections({ format: 'pdf' }, { format: { pdf: 'default' } })).toBe(false)
  })

  it('builds the render commands', () => {
    expect(quartoArgs({ doc: 'manuscript.qmd', format: 'html' }, false)).toEqual([
      'render',
      'manuscript.qmd',
      '--to',
      'html',
      '-M',
      'number-sections:false',
      '-M',
      'embed-resources:false',
    ])
    expect(quartoArgs({ doc: 'SI.qmd', format: 'pdf' }, true)).toEqual(['render', 'SI.qmd', '--to', 'pdf'])
  })

  it('looks for the output under the project output-dir', () => {
    expect(outputPath('/s', { doc: 'manuscript.qmd', format: 'html' }, { project: { 'output-dir': '_output' } })).toBe('/s/_output/manuscript.html')
    expect(outputPath('/s', { doc: 'paper/main.qmd', format: 'pdf' }, {})).toBe('/s/paper/main.pdf')
  })
})

describe('errorExcerpt', () => {
  it('starts at the first line that mentions an error and drops the stack trace', () => {
    const log = ['$ quarto render x.qmd', 'pandoc', '  to: html', 'ERROR: YAMLException: missed comma (3:8)', '    at generateError (file:///q.js:1:2)', '    at async render (file:///q.js:3:4)', ' 2 | broken: [unclosed'].join('\n')
    expect(errorExcerpt(log)).toBe('ERROR: YAMLException: missed comma (3:8)\n 2 | broken: [unclosed')
  })

  it('falls back to the end of the log', () => {
    expect(errorExcerpt('one\ntwo\nthree', 2)).toBe('two\nthree')
  })
})

describe('RenderQueue', () => {
  const html: RenderJob = { doc: 'manuscript.qmd', format: 'html' }
  const pdf: RenderJob = { doc: 'manuscript.qmd', format: 'pdf' }

  function harness() {
    const states: RenderState[] = []
    const started: RenderJob[] = []
    const finish: ((result: RunResult) => void)[] = []
    let clock = 1000
    const queue = new RenderQueue(
      (job, onLog) => {
        started.push(job)
        onLog(`rendering ${job.doc}\n`)
        return new Promise<RunResult>((resolve) => finish.push(resolve))
      },
      { state: (s) => states.push(s), log: () => {} },
      () => clock,
    )
    const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))
    return { queue, states, started, finish, settle, tick: (ms: number) => (clock += ms) }
  }

  it('reports a render from queued to ok, with how long it took', async () => {
    const h = harness()
    h.queue.request(html)
    await h.settle()
    h.tick(2140)
    h.finish[0]({ code: 0, output: '/s/manuscript.html' })
    await h.settle()
    expect(h.states.map((s) => s.status)).toEqual(['queued', 'rendering', 'ok'])
    expect(h.queue.state(html)).toMatchObject({ status: 'ok', seconds: 2.1, output: '/s/manuscript.html', outputVersion: 1 })
  })

  it('runs one render at a time, and once more for a request made while it ran', async () => {
    const h = harness()
    h.queue.request(html)
    await h.settle()
    h.queue.request(html)
    h.queue.request(html)
    expect(h.started).toHaveLength(1)
    h.finish[0]({ code: 0, output: '/s/a.html' })
    await h.settle()
    expect(h.started).toHaveLength(2)
    h.finish[1]({ code: 0, output: '/s/a.html' })
    await h.settle()
    expect(h.started).toHaveLength(2)
    expect(h.queue.state(html).outputVersion).toBe(2)
  })

  it('keeps the last good output when a render fails, with the error', async () => {
    const h = harness()
    h.queue.request(html)
    await h.settle()
    h.finish[0]({ code: 0, output: '/s/a.html' })
    await h.settle()
    h.queue.request(html)
    await h.settle()
    h.finish[1]({ code: 1 })
    await h.settle()
    expect(h.queue.state(html)).toMatchObject({ status: 'failed', exitCode: 1, output: '/s/a.html', outputVersion: 1 })
    expect(h.queue.state(html).error).toContain('rendering manuscript.qmd')
    // and it recovers
    h.queue.request(html)
    await h.settle()
    h.finish[2]({ code: 0, output: '/s/a.html' })
    await h.settle()
    expect(h.queue.state(html)).toMatchObject({ status: 'ok', outputVersion: 2, error: undefined })
  })

  it('treats a runner that throws as a failed render', async () => {
    const states: RenderState[] = []
    const queue = new RenderQueue(
      () => Promise.reject(new Error('quarto is missing')),
      { state: (s) => states.push(s), log: () => {} },
    )
    queue.request(html)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(queue.state(html).status).toBe('failed')
    expect(queue.state(html).error).toContain('quarto is missing')
  })

  it('lets the preview go ahead of a PDF that is waiting', async () => {
    const h = harness()
    const si: RenderJob = { doc: 'SI.qmd', format: 'html' }
    h.queue.request(si)
    await h.settle()
    h.queue.request(pdf)
    h.queue.request(html)
    h.finish[0]({ code: 0, output: '/s/SI.html' })
    await h.settle()
    h.finish[1]({ code: 0, output: '/s/manuscript.html' })
    await h.settle()
    expect(h.started).toEqual([si, html, pdf])
  })

  it('starts nothing after it is disposed', async () => {
    const h = harness()
    h.queue.dispose()
    h.queue.request(html)
    await h.settle()
    expect(h.started).toHaveLength(0)
  })
})

describe('the shadow', () => {
  let root: string
  let repo: string
  let shadow: string
  const write = (rel: string, text = rel): void => {
    mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true })
    writeFileSync(path.join(repo, rel), text)
  }
  const isLink = (rel: string): boolean => lstatSync(path.join(shadow, rel)).isSymbolicLink()

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'shadow-test-'))
    repo = path.join(root, 'paper')
    shadow = path.join(root, 'cache', 'paper-shadow')
    for (const rel of ['manuscript.qmd', 'SI.qmd', '_quarto.yml', 'references.bib', 'sections/_intro.qmd', 'figures/a.png']) write(rel)
    write('manuscript.tex', 'tracked tex')
    write('.gitignore', '_output/\n')
    write('.git/HEAD')
    write('_output/manuscript.pdf')
    write('manuscript_files/libs/x.js')
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('copies the documents and project files, and links the rest', async () => {
    const report = await syncShadow(repo, shadow, ['manuscript.qmd', 'SI.qmd'])
    expect(report.copied.sort()).toEqual(['SI.qmd', '_quarto.yml', 'manuscript.qmd'])
    for (const copied of ['manuscript.qmd', 'SI.qmd', '_quarto.yml']) {
      expect(isLink(copied), copied).toBe(false)
      expect(readFileSync(path.join(shadow, copied), 'utf8')).toBe(copied)
    }
    for (const linked of ['references.bib', 'sections', 'figures']) {
      expect(isLink(linked), linked).toBe(true)
      expect(readlinkSync(path.join(shadow, linked))).toBe(path.join(repo, linked))
    }
    expect(readFileSync(path.join(shadow, 'sections/_intro.qmd'), 'utf8')).toBe('sections/_intro.qmd')
  })

  it('leaves out what a render writes, and every dot-file', async () => {
    await syncShadow(repo, shadow, ['manuscript.qmd', 'SI.qmd'])
    for (const absent of ['manuscript.tex', 'manuscript_files', '_output', '.git', '.gitignore']) {
      expect(existsSync(path.join(shadow, absent)), absent).toBe(false)
    }
  })

  it('a write in the shadow cannot reach the tracked .tex or the paper .gitignore', async () => {
    await syncShadow(repo, shadow, ['manuscript.qmd'])
    writeFileSync(path.join(shadow, 'manuscript.tex'), 'intermediate')
    rmSync(path.join(shadow, 'manuscript.tex'))
    writeFileSync(path.join(shadow, '.gitignore'), '/.quarto/\n')
    writeFileSync(path.join(shadow, 'manuscript.qmd'), 'changed in the shadow')
    expect(readFileSync(path.join(repo, 'manuscript.tex'), 'utf8')).toBe('tracked tex')
    expect(readFileSync(path.join(repo, '.gitignore'), 'utf8')).toBe('_output/\n')
    expect(readFileSync(path.join(repo, 'manuscript.qmd'), 'utf8')).toBe('manuscript.qmd')
  })

  it('follows the paper: new text, new files, and files that went away', async () => {
    await syncShadow(repo, shadow, ['manuscript.qmd'])
    // Quarto's own files in the shadow survive a sync
    mkdirSync(path.join(shadow, '.quarto'))
    writeFileSync(path.join(shadow, 'manuscript.html'), 'rendered')
    write('manuscript.qmd', 'edited')
    write('extra.csl')
    rmSync(path.join(repo, 'references.bib'))
    const report = await syncShadow(repo, shadow, ['manuscript.qmd'])
    expect(report.copied).toEqual(['manuscript.qmd'])
    expect(readFileSync(path.join(shadow, 'manuscript.qmd'), 'utf8')).toBe('edited')
    expect(isLink('extra.csl')).toBe(true)
    expect(existsSync(path.join(shadow, 'references.bib'))).toBe(false)
    expect(report.unlinked).toBe(1)
    expect(existsSync(path.join(shadow, '.quarto'))).toBe(true)
    expect(readFileSync(path.join(shadow, 'manuscript.html'), 'utf8')).toBe('rendered')
    // nothing to do the second time
    expect(await syncShadow(repo, shadow, ['manuscript.qmd'])).toEqual({ copied: [], linked: 0, unlinked: 0 })
  })

  it('makes real folders down to a document that is not at the top', async () => {
    write('paper/main.qmd')
    write('paper/_part.qmd')
    write('paper/main.tex', 'tracked')
    await syncShadow(repo, shadow, ['paper/main.qmd'])
    expect(isLink('paper')).toBe(false)
    expect(isLink('paper/main.qmd')).toBe(false)
    expect(isLink('paper/_part.qmd')).toBe(true)
    expect(existsSync(path.join(shadow, 'paper/main.tex'))).toBe(false)
    // manuscript.qmd is not a target here, so it is only linked
    expect(isLink('manuscript.qmd')).toBe(true)
  })

  it('knows a render output by its name', () => {
    const targets = ['manuscript.qmd', 'paper/main.qmd']
    expect(isRenderOutput('manuscript.tex', targets)).toBe(true)
    expect(isRenderOutput('manuscript_files', targets)).toBe(true)
    expect(isRenderOutput('paper/main.pdf', targets)).toBe(true)
    expect(isRenderOutput('main.pdf', targets)).toBe(false)
    expect(isRenderOutput('SI.tex', targets)).toBe(false)
    expect(isRenderOutput('tex/preprint.tex', targets)).toBe(false)
  })
})

describe('paths and watching', () => {
  it('keeps file access inside the paper', () => {
    expect(resolveInside('/papers/p', 'sections/_a.qmd')).toBe('/papers/p/sections/_a.qmd')
    expect(() => resolveInside('/papers/p', '../other/secret.txt')).toThrow('outside')
    expect(() => resolveInside('/papers/p', '/etc/passwd')).toThrow('outside')
    expect(() => resolveInside('/papers/p', '../p-evil/x')).toThrow('outside')
  })

  it('watches sources and the ledger, not outputs or tool folders', () => {
    for (const yes of ['manuscript.qmd', 'sections/_a.qmd', 'references.bib', '_quarto.yml', 'reviews/2026-09-07_mobley/comments.json', 'code/figlib.py']) {
      expect(isWatched(yes), yes).toBe(true)
    }
    for (const no of ['.git/index', '_output/manuscript.tex', '.scriptorium/preview/a.json', '.quarto/x.json', 'figures/a.png', 'sections/.#_a.qmd', 'sections/_a.qmd~', 'data/big.csv']) {
      expect(isWatched(no), no).toBe(false)
    }
  })
})

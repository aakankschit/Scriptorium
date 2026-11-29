import { mkdirSync, mkdtempSync, readFileSync, readlinkSync, lstatSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { claudeEnv, editPreview, questionsOf, resultText, textOf } from '../src/main/claude'
import { mergePath, splitCommand, which } from '../src/main/env'
import { resolveInside } from '../src/main/paper'
import { frontMatter, outputPath, pdfNumbersSections, quartoArgs } from '../src/main/quarto'
import { errorExcerpt, RenderQueue, type RunResult } from '../src/main/renderQueue'
import { KeyStore, looksLikeKey, type Cipher } from '../src/main/secrets'
import { isRenderOutput, syncShadow } from '../src/main/shadow'
import { isWatched } from '../src/main/watch'
import { JsonRpcClient, RpcFailure } from '../src/shared/jsonrpc'
import type { RenderJob, RenderState } from '../src/shared/types'

describe('env', () => {
  it('merges PATH lists, first mention first', () => {
    const list = (...dirs: string[]): string => dirs.join(path.delimiter)
    expect(mergePath(list('/a', '/b'), undefined, list('/b', '/c'), '')).toBe(list('/a', '/b', '/c'))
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
    const program = path.basename(process.execPath)
    const bin = path.dirname(process.execPath)
    const missing = path.join(bin, 'no-such-folder')
    expect(which(program, { PATH: [missing, bin].join(path.delimiter) })).toBe(process.execPath)
    expect(which(program, { PATH: missing })).toBeNull()
    expect(which(process.execPath, {})).toBe(process.execPath)
    expect(which(bin, {})).toBeNull()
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
    expect(outputPath('/s', { doc: 'manuscript.qmd', format: 'html' }, { project: { 'output-dir': '_output' } })).toBe(path.join('/s', '_output', 'manuscript.html'))
    expect(outputPath('/s', { doc: path.join('paper', 'main.qmd'), format: 'pdf' }, {})).toBe(path.join('/s', 'paper', 'main.pdf'))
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
    for (const linked of ['sections', 'figures']) {
      expect(isLink(linked), linked).toBe(true)
      expect(path.resolve(readlinkSync(path.join(shadow, linked)))).toBe(path.join(repo, linked))
    }
    if (process.platform !== 'win32') expect(isLink('references.bib')).toBe(true)
    expect(readFileSync(path.join(shadow, 'references.bib'), 'utf8')).toBe('references.bib')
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
    if (process.platform !== 'win32') expect(isLink('extra.csl')).toBe(true)
    expect(readFileSync(path.join(shadow, 'extra.csl'), 'utf8')).toBe('extra.csl')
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
    if (process.platform !== 'win32') expect(isLink('paper/_part.qmd')).toBe(true)
    expect(readFileSync(path.join(shadow, 'paper/_part.qmd'), 'utf8')).toBe('paper/_part.qmd')
    expect(existsSync(path.join(shadow, 'paper/main.tex'))).toBe(false)
    // manuscript.qmd is not a target here, so it is only linked
    if (process.platform !== 'win32') expect(isLink('manuscript.qmd')).toBe(true)
    expect(readFileSync(path.join(shadow, 'manuscript.qmd'), 'utf8')).toBe('manuscript.qmd')
  })

  it('knows a render output by its name', () => {
    const targets = ['manuscript.qmd', 'paper/main.qmd']
    expect(isRenderOutput('manuscript.tex', targets)).toBe(true)
    expect(isRenderOutput('manuscript_files', targets)).toBe(true)
    expect(isRenderOutput('paper/main.pdf', targets)).toBe(true)
    expect(isRenderOutput('paper\\main.pdf', ['paper\\main.qmd'], 'win32')).toBe(true)
    expect(isRenderOutput('main.pdf', targets)).toBe(false)
    expect(isRenderOutput('SI.tex', targets)).toBe(false)
    expect(isRenderOutput('tex/preprint.tex', targets)).toBe(false)
  })
})

describe('paths and watching', () => {
  it('keeps file access inside the paper', () => {
    const root = path.resolve('/papers/p')
    expect(resolveInside(root, 'sections/_a.qmd')).toBe(path.join(root, 'sections', '_a.qmd'))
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

describe('the API key', () => {
  const KEY = 'sk-ant-test-' + 'k'.repeat(40) + 'wxyz'
  /** A cipher that only disguises: enough to tell that the key on disk is not the key. */
  const cipher: Cipher = {
    available: () => true,
    encrypt: (text) => Buffer.from([...text].reverse().join(''), 'utf8'),
    decrypt: (data) => [...data.toString('utf8')].reverse().join(''),
  }
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-key-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('is kept encrypted, readable only by its owner, and reported by its last four characters', () => {
    const file = path.join(dir, 'sub', 'anthropic.key')
    const store = new KeyStore(file, cipher)
    expect(store.status()).toEqual({ present: false, hint: null })
    expect(store.read()).toBeNull()
    expect(store.set('  ' + KEY + '\n')).toEqual({ present: true, hint: 'wxyz' })
    expect(readFileSync(file, 'utf8')).not.toContain('sk-ant')
    if (process.platform !== 'win32') expect(lstatSync(file).mode & 0o777).toBe(0o600)
    // another launch of the app reads the same key
    expect(new KeyStore(file, cipher).read()).toBe(KEY)
    expect(store.clear()).toEqual({ present: false, hint: null })
    expect(existsSync(file)).toBe(false)
  })

  it('refuses what is not a key, and refuses to keep a key it cannot encrypt', () => {
    const file = path.join(dir, 'anthropic.key')
    const store = new KeyStore(file, cipher)
    for (const bad of ['', 'my password', 'sk-ant-short', 'sk-proj-' + 'a'.repeat(40), KEY + ' and more']) {
      expect(() => store.set(bad)).toThrow(/does not look like an Anthropic API key/)
    }
    expect(looksLikeKey(KEY)).toBe(true)
    expect(() => new KeyStore(file, { ...cipher, available: () => false }).set(KEY)).toThrow(/no way to keep the key encrypted/)
    expect(existsSync(file)).toBe(false)
  })

  it('treats a file it cannot decrypt as no key', () => {
    const file = path.join(dir, 'anthropic.key')
    writeFileSync(file, 'garbage')
    const broken: Cipher = { ...cipher, decrypt: () => { throw new Error('wrong keychain') } }
    expect(new KeyStore(file, broken).status()).toEqual({ present: false, hint: null })
  })

  it('with no file, lives only as long as the app runs', () => {
    const store = new KeyStore(null, cipher)
    expect(store.set(KEY).hint).toBe('wxyz')
    expect(store.read()).toBe(KEY)
    expect(new KeyStore(null, cipher).read()).toBeNull()
    expect(store.clear().present).toBe(false)
  })
})

describe('what Claude is started with, and what it asks', () => {
  it('gets the author’s environment with the key as its only credential', () => {
    const env = claudeEnv(
      { PATH: '/usr/bin', HOME: '/Users/me', CLAUDE_CODE_OAUTH_TOKEN: 'a login', ANTHROPIC_AUTH_TOKEN: 'a bearer', CLAUDE_CODE_USE_BEDROCK: '1', ANTHROPIC_API_KEY: 'an older key', CLAUDECODE: '1' },
      'sk-ant-the-key',
    )
    expect(env.ANTHROPIC_API_KEY).toBe('sk-ant-the-key')
    expect(env.PATH).toBe('/usr/bin')
    expect(Object.keys(env).filter((name) => /OAUTH|AUTH_TOKEN|USE_BEDROCK|^CLAUDECODE$/.test(name))).toEqual([])
  })

  it('works out what an edit would leave a file as', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-edit-'))
    mkdirSync(path.join(dir, 'sections'))
    const file = path.join(dir, 'sections', '_results.qmd')
    writeFileSync(file, 'One library.\nEvery library.\n')
    expect(await editPreview(dir, 'Edit', { file_path: file, old_string: 'Every library', new_string: 'All six' })).toEqual({
      path: 'sections/_results.qmd', before: 'One library.\nEvery library.\n', after: 'One library.\nAll six.\n', created: false,
    })
    // every occurrence, when asked; a replacement with a $ in it is taken as written
    expect((await editPreview(dir, 'Edit', { file_path: file, old_string: 'library', new_string: '$1 set', replace_all: true }))?.after).toBe('One $1 set.\nEvery $1 set.\n')
    // a relative path is the paper's; a new file is all additions; a file elsewhere keeps its full path
    expect(await editPreview(dir, 'Write', { file_path: 'sections/_new.qmd', content: 'New.\n' })).toEqual({ path: 'sections/_new.qmd', before: '', after: 'New.\n', created: true })
    const outside = path.join(os.tmpdir(), 'elsewhere-' + path.basename(dir) + '.txt')
    expect((await editPreview(dir, 'Write', { file_path: outside, content: 'x' }))?.path).toBe(outside)
    // nothing to show: text that is not there, another tool, no path
    expect(await editPreview(dir, 'Edit', { file_path: file, old_string: 'not there', new_string: 'x' })).toBeNull()
    expect(await editPreview(dir, 'Bash', { command: 'ls' })).toBeNull()
    expect(await editPreview(dir, 'Edit', {})).toBeNull()
    rmSync(dir, { recursive: true, force: true })
  })

  it('reads the questions of an AskUserQuestion call, dropping what is malformed', () => {
    expect(
      questionsOf({
        questions: [
          { question: 'Which style?', header: 'Style', multiSelect: true, options: [{ label: 'RSC', description: 'Royal Society' }, { label: 'ACS' }, 'junk'] },
          { header: 'no question' },
          'junk',
        ],
      }),
    ).toEqual([{ question: 'Which style?', header: 'Style', multiSelect: true, options: [{ label: 'RSC', description: 'Royal Society' }, { label: 'ACS', description: '' }] }])
    expect(questionsOf({})).toEqual([])
  })

  it('takes the words out of a message, and shortens what a tool gave back', () => {
    expect(textOf('plain')).toBe('plain')
    expect(textOf([{ type: 'text', text: 'one' }, { type: 'tool_use', id: 't' }, { type: 'text', text: 'two' }])).toBe('one\ntwo')
    expect(textOf(undefined)).toBe('')
    expect(resultText([{ type: 'text', text: 'done' }])).toBe('done')
    expect(resultText({ odd: true })).toBe('{"odd":true}')
    expect(resultText('x'.repeat(10_000)).length).toBeLessThan(6100)
  })
})

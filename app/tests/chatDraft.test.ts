import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ChatDraft, type DraftChange } from '../src/main/chatDraft'

const paper = 'chapters/main.qmd'
const original = '\uFEFFRésumé — α\r\n'
const oversized = Buffer.alloc(2 * 1024 * 1024 + 1, 97)
const invalid = Buffer.from([0xc3, 0x28])
let root: string
let repo: string
let drafts: ChatDraft[]

function write(base: string, path: string, data: string | Buffer): void {
  mkdirSync(dirname(join(base, path)), { recursive: true })
  writeFileSync(join(base, path), data)
}

const read = (base: string, path = paper): string => readFileSync(join(base, path), 'utf8')

async function draft(paths = [paper]): Promise<ChatDraft> {
  const copy = await ChatDraft.create(repo, paths)
  drafts.push(copy)
  return copy
}

function rejected(copy: ChatDraft, change: DraftChange): void {
  let error: unknown
  try {
    copy.apply(change)
  } catch (caught) {
    error = caught
  }
  expect(error).toBeInstanceOf(Error)
  expect((error as Error).message).toMatch(/\S/)
}

beforeEach(() => {
  drafts = []
  root = mkdtempSync(join(tmpdir(), 'scriptorium-chat-test-'))
  repo = join(root, 'paper')
  write(repo, paper, original)
})

afterEach(async () => {
  try {
    await Promise.all(drafts.map(copy => copy.dispose()))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('ChatDraft', () => {
  it('copies only requested safe text files into independent working directories', async () => {
    const blocked = [
      '.git/config', '.env', 'chapters/.private/notes.md', 'reviews/one.qmd',
      'node_modules/pkg/README.md', 'chapters/node_modules/mod/file.txt',
    ]
    for (const path of blocked) write(repo, path, 'secret')
    write(repo, 'unlisted.md', 'unlisted')
    write(repo, 'chapters/alias.qmd', 'alias')
    write(repo, 'chapters\\alias.qmd', 'alias')
    write(repo, 'front.md', 'front')
    write(repo, 'nul.qmd', 'a\0b')
    write(repo, 'invalid.md', invalid)
    write(repo, 'huge.txt', oversized)
    write(root, 'outside/secret.txt', 'private')
    symlinkSync(join(root, 'outside'), join(repo, 'linked'), 'dir')
    symlinkSync(join(root, 'outside/secret.txt'), join(repo, 'link.txt'))
    const [a, b] = await Promise.all([
      draft([
        paper, paper, ...blocked, 'missing.md', 'nul.qmd', 'invalid.md', 'huge.txt',
        'linked/secret.txt', 'link.txt', 'chapters', './front.md', 'chapters/../front.md',
        join(repo, 'front.md'), 'chapters\\alias.qmd',
      ]),
      draft(),
    ])
    expect(a.cwd).not.toBe(b.cwd)
    for (const copy of [a, b]) {
      expect(readdirSync(copy.cwd)).toEqual(['chapters'])
      expect(readdirSync(join(copy.cwd, 'chapters'))).toEqual(['main.qmd'])
      const file = lstatSync(join(copy.cwd, paper))
      expect(file.isFile()).toBe(true)
      expect(file.nlink).toBe(1)
      expect(read(copy.cwd)).toBe(original)
      expect(await copy.changes()).toEqual([])
    }
    write(a.cwd, paper, 'only a')
    expect(read(b.cwd)).toBe(original)
    expect(read(repo)).toBe(original)
    write(repo, paper, 'live')
    expect(read(b.cwd)).toBe(original)
    expect(await b.changes()).toEqual([])
  })

  it('previews sorted source changes with exact text and explicit empty-file operations', async () => {
    write(repo, 'empty.md', '')
    const copy = await draft([paper, 'empty.md'])
    write(copy.cwd, paper, '')
    rmSync(join(copy.cwd, 'empty.md'))
    write(copy.cwd, 'appendix/notes.md', '')
    const sources = ['qmd', 'MD', 'txt', 'bib', 'tex', 'yml', 'yaml', 'toml', 'py', 'R', 'csv', 'json']
      .map((ext, index) => `new/${10 + index}/data.${ext}`)
    for (const path of sources) write(copy.cwd, path, 'new')
    for (const path of ['file.pdf', 'index.html', '.git/config', '.hidden/a.md', 'reviews/r.qmd',
      'node_modules/pkg/x.md', 'new/.hidden.md', 'new/cache.bin']) write(copy.cwd, path, 'ignore')
    write(copy.cwd, 'nul.md', 'a\0b')
    write(copy.cwd, 'bad.qmd', invalid)
    write(copy.cwd, 'big.txt', oversized)
    symlinkSync(join(repo, paper), join(copy.cwd, 'alias.qmd'))
    symlinkSync(repo, join(copy.cwd, 'alias'), 'dir')

    const added = (path: string, after: string): DraftChange =>
      ({ path, before: '', after, created: true, deleted: false, conflict: false })
    expect(await copy.changes()).toEqual([
      added('appendix/notes.md', ''),
      { path: paper, before: original, after: '', created: false, deleted: false, conflict: false },
      { path: 'empty.md', before: '', after: '', created: false, deleted: true, conflict: false },
      ...sources.map(path => added(path, 'new')),
    ])
    expect(read(repo)).toBe(original)
    expect(read(repo, 'empty.md')).toBe('')
    expect(existsSync(join(repo, 'new'))).toBe(false)
  })

  it('publishes one reviewed file at a time and advances only that baseline', async () => {
    const copy = await draft()
    const extra = 'more/sub/new.md'
    write(copy.cwd, paper, 'first')
    write(copy.cwd, extra, '')
    const [edit, create] = await copy.changes()
    copy.apply({ ...create })
    expect(read(repo, extra)).toBe('')
    expect(read(repo)).toBe(original)
    expect(await copy.changes()).toEqual([edit])
    copy.apply(edit)
    expect(read(repo)).toBe('first')
    expect(await copy.changes()).toEqual([])
    rejected(copy, edit)

    write(copy.cwd, paper, 'second')
    rmSync(join(copy.cwd, extra))
    const [next, remove] = await copy.changes()
    expect(next).toMatchObject({ before: 'first', after: 'second', conflict: false })
    expect(remove).toMatchObject({ created: false, deleted: true, conflict: false })
    copy.apply(remove)
    expect(existsSync(join(repo, extra))).toBe(false)
    copy.apply(next)
    expect(read(repo)).toBe('second')
    expect(await copy.changes()).toEqual([])
    write(copy.cwd, extra, 'returned')
    const [recreate] = await copy.changes()
    expect(recreate).toMatchObject({ created: true, deleted: false, conflict: false })
    copy.apply(recreate)
    expect(read(repo, extra)).toBe('returned')
  })

  it('rejects a competing chat’s stale edit but allows its independent change', async () => {
    const [a, b] = await Promise.all([draft(), draft()])
    write(a.cwd, paper, 'winner')
    write(b.cwd, paper, 'loser')
    write(b.cwd, 'notes.md', 'separate')
    const [stale, separate] = await b.changes()
    a.apply((await a.changes())[0])
    rejected(b, stale)
    const [conflict] = await b.changes()
    expect(conflict).toEqual({ ...stale, conflict: true })
    rejected(b, conflict)
    rejected(b, { ...conflict, before: 'winner', conflict: false })
    b.apply(separate)
    expect(read(repo)).toBe('winner')
    expect(read(repo, 'notes.md')).toBe('separate')
    expect(await b.changes()).toEqual([conflict])
  })

  it('detects live creation and disappearance even when all file contents are empty', async () => {
    write(repo, 'old.md', '')
    const copy = await draft(['old.md'])
    rmSync(join(copy.cwd, 'old.md'))
    write(copy.cwd, 'new.md', '')
    const previews = await copy.changes()
    expect(previews).toHaveLength(2)
    rmSync(join(repo, 'old.md'))
    write(repo, 'new.md', '')
    for (const preview of previews) rejected(copy, preview)
    expect(await copy.changes()).toEqual(previews.map((change: DraftChange) => ({ ...change, conflict: true })))
    expect(read(repo, 'new.md')).toBe('')
    expect(existsSync(join(repo, 'old.md'))).toBe(false)
  })

  it('checks live bytes again before deleting, including invisible or invalid changes', async () => {
    const copy = await draft()
    rmSync(join(copy.cwd, paper))
    const [remove] = await copy.changes()
    for (const data of [original.slice(1), original.replace('\r\n', '\n'), invalid, 'a\0b', oversized]) {
      write(repo, paper, data)
      rejected(copy, remove)
      expect(await copy.changes()).toEqual([{ ...remove, conflict: true }])
      expect(readFileSync(join(repo, paper)).equals(Buffer.from(data))).toBe(true)
    }
  })

  it('rechecks every preview field and refuses aliases and protected paths', async () => {
    const copy = await draft()
    write(copy.cwd, paper, '')
    const [edit] = await copy.changes()
    for (const override of [
      { before: 'other' }, { after: 'injected' }, { deleted: true }, { created: true },
      { conflict: true }, { path: './' + paper }, { path: 'chapters/../' + paper },
      { path: join(repo, paper) }, { path: 'chapters\\main.qmd' },
    ]) {
      rejected(copy, { ...edit, ...override })
      expect(read(repo)).toBe(original)
    }
    for (const path of ['reviews/new.md', '.git/config', 'node_modules/new.md', 'render.pdf']) {
      write(copy.cwd, path, 'inject')
      rejected(copy, { path, before: '', after: 'inject', created: true, deleted: false, conflict: false })
      expect(existsSync(join(repo, path))).toBe(false)
    }
    expect(await copy.changes()).toEqual([edit])
    copy.apply(edit)
    expect(read(repo)).toBe('')
  })

  it('rejects previews if the draft was changed, removed or restored after review', async () => {
    const copy = await draft()
    write(copy.cwd, paper, 'reviewed')
    const [edit] = await copy.changes()
    write(copy.cwd, paper, 'unreviewed')
    rejected(copy, edit)
    rmSync(join(copy.cwd, paper))
    rejected(copy, edit)
    const [deletion] = await copy.changes()
    write(copy.cwd, paper, '')
    rejected(copy, deletion)
    expect(read(repo)).toBe(original)
    write(copy.cwd, 'nested/new.md', 'one')
    const [, creation] = await copy.changes()
    write(copy.cwd, 'nested/new.md', 'two')
    rejected(copy, creation)
    expect(existsSync(join(repo, 'nested'))).toBe(false)
  })

  it('never turns an unreadable text replacement into an implicit deletion', async () => {
    const copy = await draft()
    rmSync(join(copy.cwd, paper))
    const [remove] = await copy.changes()
    for (const data of [invalid, 'a\0b', oversized]) {
      write(copy.cwd, paper, data)
      expect(await copy.changes()).toEqual([])
      rejected(copy, remove)
      expect(read(repo)).toBe(original)
    }
  })

  it.each(['file', 'parent'])('blocks a private %s symlink even with identical preview bytes', async kind => {
    const copy = await draft()
    write(copy.cwd, paper, 'reviewed')
    const [edit] = await copy.changes()
    write(root, 'outside/main.qmd', 'reviewed')
    const file = kind === 'file'
    const dest = join(copy.cwd, file ? paper : 'chapters')
    rmSync(dest, { recursive: true })
    symlinkSync(join(root, file ? 'outside/main.qmd' : 'outside'), dest, file ? 'file' : 'dir')
    expect(await copy.changes()).toEqual([])
    rejected(copy, edit)
    expect(read(repo)).toBe(original)
    expect(read(root, 'outside/main.qmd')).toBe('reviewed')
  })

  it.each(['file', 'parent'])('treats a live %s symlink as a conflict even with identical baseline bytes', async kind => {
    const copy = await draft()
    write(copy.cwd, paper, 'reviewed')
    const [edit] = await copy.changes()
    write(root, 'outside/main.qmd', original)
    const file = kind === 'file'
    const dest = join(repo, file ? paper : 'chapters')
    rmSync(dest, { recursive: true })
    symlinkSync(join(root, file ? 'outside/main.qmd' : 'outside'), dest, file ? 'file' : 'dir')
    rejected(copy, edit)
    expect(await copy.changes()).toEqual([{ ...edit, conflict: true }])
    expect(lstatSync(dest).isSymbolicLink()).toBe(true)
    expect(read(root, 'outside/main.qmd')).toBe(original)
  })

  it('blocks a new file under a live directory link inserted after review', async () => {
    const copy = await draft()
    write(copy.cwd, 'extra/notes.md', 'new')
    const [create] = await copy.changes()
    mkdirSync(join(root, 'outside'))
    symlinkSync(join(root, 'outside'), join(repo, 'extra'), 'dir')
    rejected(copy, create)
    expect(await copy.changes()).toEqual([{ ...create, conflict: true }])
    expect(readdirSync(join(root, 'outside'))).toEqual([])
  })

  it('disposes only its own directory, leaves link targets intact and refuses further use', async () => {
    const [a, b] = await Promise.all([draft(), draft()])
    write(a.cwd, paper, 'one')
    write(b.cwd, paper, 'two')
    symlinkSync(repo, join(a.cwd, 'live'), 'dir')
    symlinkSync(b.cwd, join(a.cwd, 'other'), 'dir')
    const [preview] = await a.changes()
    await a.dispose()
    await a.dispose()
    expect(existsSync(a.cwd)).toBe(false)
    await expect(a.changes()).rejects.toThrow()
    rejected(a, preview)
    expect(read(repo)).toBe(original)
    expect(read(b.cwd)).toBe('two')
    b.apply((await b.changes())[0])
    expect(read(repo)).toBe('two')
  })
})

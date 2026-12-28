import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { ChatDraft } from '../src/main/chatDraft'

function put(dir: string, rel: string, data: string | Buffer) {
  const file = path.join(dir, rel)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, data)
}

function read(dir: string, rel: string) {
  return fs.readFileSync(path.join(dir, rel), 'utf8')
}

function fixture() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'durable-draft-')))
  onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }))
  const repo = path.join(root, 'paper')
  const parent = path.join(root, 'private')
  const storage = path.join(parent, 'one')
  fs.mkdirSync(parent, { mode: 0o700 })
  put(repo, 'main.qmd', 'original')
  const open = (paths = ['main.qmd'], existingOnly = false) => ChatDraft.open(repo, paths, storage, existingOnly)
  return { root, repo, parent, storage, open }
}

// Inspect the actual on-disk layout without assuming a manifest name or following links.
function files(dir: string, exclude?: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(dir, entry.name)
    if (file === exclude) return []
    return entry.isDirectory() ? files(file, exclude) : [file]
  }).sort()
}

function contents(dir: string) {
  return files(dir).map(file => [file, fs.readFileSync(file)])
}

describe('durable chat drafts', () => {
  it('keeps create ephemeral and rejects missing resumes without creating a directory', async () => {
    const { repo, storage, open } = fixture()
    const temporary = await ChatDraft.create(repo, ['main.qmd'])
    await temporary.dispose()
    expect(fs.existsSync(temporary.cwd)).toBe(false)
    await expect(open([], true)).rejects.toThrow(Error)
    await ChatDraft.discard(storage)
    expect(fs.existsSync(storage)).toBe(false)
  })

  it('refuses relative storage, storage inside the paper, and an unrelated directory', async () => {
    const { root, repo, storage, open } = fixture()
    // On Windows the checkout and temp folder can be on different drives,
    // in which case path.relative returns an absolute path. Use a unique leaf.
    const relative = path.basename(root)
    for (const bad of [relative, path.join(repo, 'copy')]) {
      await expect(ChatDraft.open(repo, ['main.qmd'], bad)).rejects.toThrow(Error)
      expect(fs.existsSync(bad)).toBe(false)
    }
    put(storage, 'only-copy.md', 'precious')
    const original = contents(storage)
    await expect(open()).rejects.toThrow(Error)
    await expect(ChatDraft.discard(storage)).rejects.toThrow(Error)
    expect(contents(storage)).toEqual(original)
  })

  it('copies only safe inputs into a private worktree and keeps metadata outside it', async () => {
    const { root, repo, storage, open } = fixture()
    put(root, 'outside.md', 'private')
    put(repo, 'notes/intro.md', 'α\r\n')
    for (const rel of ['.env', 'reviews/report.md', 'node_modules/pkg/a.md', '_site/out.md', 'linked.md']) {
      put(repo, rel, 'excluded')
    }
    fs.linkSync(path.join(repo, 'linked.md'), path.join(repo, 'alias.md'))
    fs.symlinkSync(path.join(root, 'outside.md'), path.join(repo, 'pointer.md'))
    fs.symlinkSync(root, path.join(repo, 'redirect'), 'dir')
    put(repo, 'binary.md', 'a\0b')
    put(repo, 'invalid.md', Buffer.from([0xff]))
    put(repo, 'huge.md', Buffer.alloc(2 * 1024 * 1024 + 1, 'x'))
    const draft = await open(['main.qmd', 'main.qmd', 'notes/intro.md', '../outside.md', '.env',
      'reviews/report.md', 'node_modules/pkg/a.md', '_site/out.md', 'linked.md', 'alias.md',
      'pointer.md', 'redirect/outside.md', 'binary.md', 'invalid.md', 'huge.md'])
    expect(draft.cwd.startsWith(storage + path.sep)).toBe(true)
    if (process.platform !== 'win32') expect(fs.statSync(storage).mode & 0o077).toBe(0)
    expect(files(storage, draft.cwd).length).toBeGreaterThan(0)
    expect(files(draft.cwd)).toEqual(['main.qmd', 'notes/intro.md'].map(rel => path.join(draft.cwd, rel)))
    expect(read(draft.cwd, 'notes/intro.md')).toBe('α\r\n')
    put(draft.cwd, 'notes/intro.md', 'local')
    put(draft.cwd, 'reviews/new.md', 'ignored')
    put(draft.cwd, 'build.sh', 'ignored')
    expect((await draft.changes()).map(c => c.path)).toEqual(['notes/intro.md'])
    expect(read(repo, 'notes/intro.md')).toBe('α\r\n')
    await draft.dispose()
  })

  it('restores the exact tree and pre-edit baseline, even for offline edits and empty files', async () => {
    const { repo, open } = fixture()
    put(repo, 'gone.md', '')
    const first = await open(['main.qmd', 'gone.md'])
    put(first.cwd, 'main.qmd', 'local')
    fs.unlinkSync(path.join(first.cwd, 'gone.md'))
    put(first.cwd, 'new/empty.md', '')
    put(first.cwd, 'scratch.bin', Buffer.from([0, 255]))
    const reviewed = await first.changes()
    await first.dispose()
    await first.dispose()
    await expect(first.changes()).rejects.toThrow(Error)
    expect(() => first.apply(reviewed[0])).toThrow(Error)
    put(repo, 'main.qmd', 'remote')
    put(repo, 'new/empty.md', 'collision')
    put(repo, 'late.md', 'not part of this draft')
    const next = await open(['late.md'], true)
    expect(next.cwd).toBe(first.cwd)
    expect(fs.readFileSync(path.join(next.cwd, 'scratch.bin'))).toEqual(Buffer.from([0, 255]))
    expect(fs.existsSync(path.join(next.cwd, 'late.md'))).toBe(false)
    expect(() => next.apply(reviewed[0])).toThrow(Error)
    expect(await next.changes()).toEqual([
      { path: 'gone.md', before: '', after: '', created: false, deleted: true, conflict: false },
      { path: 'main.qmd', before: 'original', after: 'local', created: false, deleted: false, conflict: true },
      { path: 'new/empty.md', before: '', after: '', created: true, deleted: false, conflict: true },
    ])
    expect(read(repo, 'gone.md')).toBe('')
    expect(read(repo, 'main.qmd')).toBe('remote')
    await next.dispose()
  })

  it('requires fresh review on reopen and rechecks both copies after review', async () => {
    const { open, repo } = fixture()
    const first = await open()
    put(first.cwd, 'main.qmd', 'revision')
    const [previous] = await first.changes()
    await first.dispose()
    const next = await open()
    expect(() => next.apply(previous)).toThrow(Error)
    const [change] = await next.changes()
    expect(() => next.apply({ ...change, after: 'forged' })).toThrow(Error)
    put(next.cwd, 'main.qmd', 'new revision')
    expect(() => next.apply(change)).toThrow(Error)
    expect(read(repo, 'main.qmd')).toBe('original')
    const [fresh] = await next.changes()
    put(repo, 'main.qmd', 'someone else')
    expect(() => next.apply(fresh)).toThrow(Error)
    const [conflict] = await next.changes()
    expect(conflict.conflict).toBe(true)
    expect(() => next.apply({ ...conflict, conflict: false })).toThrow(Error)
    expect(read(repo, 'main.qmd')).toBe('someone else')
    await next.dispose()
  })

  it('persists per-file apply across edit, creation, deletion and a second round of edits', async () => {
    const { repo, open } = fixture()
    put(repo, 'old.md', 'old')
    const first = await open(['main.qmd', 'old.md'])
    put(first.cwd, 'main.qmd', 'accepted')
    fs.unlinkSync(path.join(first.cwd, 'old.md'))
    put(first.cwd, 'new/item.md', '')
    put(first.cwd, 'pending.md', 'pending')
    for (const change of await first.changes()) {
      if (change.path !== 'pending.md') first.apply(change)
    }
    await first.dispose()
    expect(read(repo, 'main.qmd')).toBe('accepted')
    expect(read(repo, 'new/item.md')).toBe('')
    expect(fs.existsSync(path.join(repo, 'old.md'))).toBe(false)
    expect(fs.existsSync(path.join(repo, 'pending.md'))).toBe(false)
    const next = await open([], true)
    expect((await next.changes()).map(c => c.path)).toEqual(['pending.md'])
    put(next.cwd, 'main.qmd', 'another')
    fs.unlinkSync(path.join(next.cwd, 'new/item.md'))
    put(next.cwd, 'old.md', 'reborn')
    expect(await next.changes()).toEqual([
      { path: 'main.qmd', before: 'accepted', after: 'another', created: false, deleted: false, conflict: false },
      { path: 'new/item.md', before: '', after: '', created: false, deleted: true, conflict: false },
      { path: 'old.md', before: '', after: 'reborn', created: true, deleted: false, conflict: false },
      { path: 'pending.md', before: '', after: 'pending', created: true, deleted: false, conflict: false },
    ])
    await next.dispose()
  })

  it('surfaces failed atomic metadata publication and preserves unrelated changes and live edits', async () => {
    const { repo, storage, open } = fixture()
    const draft = await open()
    put(draft.cwd, 'main.qmd', 'approved')
    put(draft.cwd, 'other.md', 'still pending')
    const [approved] = await draft.changes()
    const rename = fs.renameSync
    let failed = false
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (!failed && String(to).startsWith(storage + path.sep)) {
        failed = true
        throw new Error('simulated metadata rename failure')
      }
      return rename(from, to)
    })
    try {
      expect(() => draft.apply(approved)).toThrow(Error)
      expect(failed).toBe(true)
    } finally {
      spy.mockRestore()
    }
    put(repo, 'main.qmd', 'new live edit')
    expect(() => draft.apply(approved)).toThrow(Error)
    await draft.dispose()
    const next = await open([], true)
    const changes = await next.changes()
    expect(changes).toContainEqual({ path: 'other.md', before: '', after: 'still pending',
      created: true, deleted: false, conflict: false })
    for (const change of changes.filter(c => c.path === 'main.qmd')) {
      expect(change.conflict).toBe(true)
      expect(() => next.apply(change)).toThrow(Error)
    }
    expect(read(repo, 'main.qmd')).toBe('new live edit')
    expect(fs.existsSync(path.join(repo, 'other.md'))).toBe(false)
    await next.dispose()
  })

  it('refuses a different paper and leaves the original session resumable', async () => {
    const { root, storage, open } = fixture()
    const draft = await open()
    put(draft.cwd, 'main.qmd', 'local')
    await draft.dispose()
    const other = path.join(root, 'other')
    put(other, 'main.qmd', 'original')
    const before = contents(storage)
    await expect(ChatDraft.open(other, [], storage)).rejects.toThrow(Error)
    expect(contents(storage)).toEqual(before)
    const next = await open([], true)
    expect(read(next.cwd, 'main.qmd')).toBe('local')
    await next.dispose()
  })

  it.each(['missing worktree', 'corrupt metadata', 'unsafe path'] as const)('refuses to reopen a store with %s', async kind => {
    const { repo, storage, open } = fixture()
    put(repo, 'seedabc.md', 'base')
    const draft = await open(['seedabc.md'])
    await draft.dispose()
    const state = files(storage, draft.cwd)
    if (kind === 'missing worktree') fs.rmSync(draft.cwd, { recursive: true })
    if (kind === 'corrupt metadata') {
      for (const file of state) fs.writeFileSync(file, 'unrecognized')
    }
    if (kind === 'unsafe path') {
      // Equal-length replacement preserves offsets and leaves text-based encodings well formed.
      let replaced = false
      for (const file of state) {
        const bytes = fs.readFileSync(file)
        const offset = bytes.indexOf('seedabc.md')
        if (offset < 0) continue
        bytes.write('../trap.md', offset)
        fs.writeFileSync(file, bytes)
        replaced = true
      }
      expect(replaced).toBe(true)
    }
    const before = contents(storage)
    await expect(open()).rejects.toThrow(Error)
    await expect(open([], true)).rejects.toThrow(Error)
    expect(contents(storage)).toEqual(before)
    if (kind !== 'missing worktree') {
      await expect(ChatDraft.discard(storage)).rejects.toThrow(Error)
      expect(contents(storage)).toEqual(before)
    }
  })

  it('will not reopen or delete through a symlink to otherwise valid metadata', async () => {
    const { root, storage, open } = fixture()
    const draft = await open()
    await draft.dispose()
    const state = files(storage, draft.cwd)
    expect(state.length).toBeGreaterThan(0)
    const moved = path.join(root, 'outside')
    fs.mkdirSync(moved)
    for (const [index, file] of state.entries()) {
      const target = path.join(moved, String(index))
      fs.renameSync(file, target)
      fs.symlinkSync(target, file)
    }
    const before = contents(moved)
    await expect(open()).rejects.toThrow(Error)
    await expect(ChatDraft.discard(storage)).rejects.toThrow(Error)
    expect(contents(moved)).toEqual(before)
    for (const file of state) expect(fs.lstatSync(file).isSymbolicLink()).toBe(true)
  })

  it.each(['storage', 'cwd'] as const)('refuses a replaced %s even if the link leads to the original inode', async kind => {
    const { repo, root, storage, open } = fixture()
    const draft = await open()
    put(draft.cwd, 'main.qmd', 'local')
    const [change] = await draft.changes()
    const victim = kind === 'storage' ? storage : draft.cwd
    const saved = path.join(root, 'moved')
    fs.renameSync(victim, saved)
    fs.symlinkSync(saved, victim, 'dir')
    const before = contents(saved)
    expect(() => draft.apply(change)).toThrow(Error)
    await draft.dispose()
    await expect(open()).rejects.toThrow(Error)
    await expect(ChatDraft.discard(storage)).rejects.toThrow(Error)
    expect(fs.lstatSync(victim).isSymbolicLink()).toBe(true)
    expect(contents(saved)).toEqual(before)
    expect(read(repo, 'main.qmd')).toBe('original')
  })

  it('discards only the selected chat, never following links out of its working copy', async () => {
    const { repo, parent, storage, open } = fixture()
    const one = await open()
    const two = await ChatDraft.open(repo, ['main.qmd'], path.join(parent, 'two'))
    put(two.cwd, 'main.qmd', 'other draft')
    fs.symlinkSync(repo, path.join(one.cwd, 'live'), 'dir')
    fs.symlinkSync(two.cwd, path.join(one.cwd, 'sibling'), 'dir')
    await one.dispose()
    await two.dispose()
    await ChatDraft.discard(storage)
    await ChatDraft.discard(storage)
    expect(fs.existsSync(storage)).toBe(false)
    expect(read(repo, 'main.qmd')).toBe('original')
    expect(read(two.cwd, 'main.qmd')).toBe('other draft')
  })
})

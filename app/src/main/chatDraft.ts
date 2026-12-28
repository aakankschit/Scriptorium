/** An extra chat edits its own copies. Only a reviewed change can travel back
 * to the paper. This is working-directory isolation, not a shell sandbox. */
import { isUtf8 } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import fs, { type Stats } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setImmediate } from 'node:timers/promises'

export interface DraftChange {
  path: string
  before: string
  after: string
  created: boolean
  deleted: boolean
  conflict: boolean
}

const MAX_BYTES = 2 * 1024 * 1024
const SOURCE = /\.(qmd|md|txt|bib|tex|ya?ml|toml|py|r|csv|json)$/i
const PROTECTED = /^(node_modules|reviews|__pycache__|_output|_site|_book|_freeze)$/i
const DEVICE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i

function safePart(part: string): boolean {
  if (process.platform === 'win32' && DEVICE.test(part)) return false
  return !!part && !part.startsWith('.') && !/[\\:\x00-\x1f]|[. ]$/.test(part) && !PROTECTED.test(part)
}

function safeRelative(rel: string): boolean {
  return typeof rel === 'string' && rel.split('/').every(safePart)
}

function sameDirectory(dir: string, original: Stats): boolean {
  const now = fs.lstatSync(dir, { throwIfNoEntry: false })
  return !!now?.isDirectory() && now.dev === original.dev && now.ino === original.ino
}

/** Check each ancestor before descending. A missing path is different from
 * one we cannot safely inspect, especially when deciding what was deleted. */
function inspect(root: string, rel: string): Stats | null | undefined {
  const parts = rel.split('/')
  let file = root
  for (const [index, part] of parts.entries()) {
    file = path.join(file, part)
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })
    if (!stat || index === parts.length - 1) return stat
    if (!stat.isDirectory()) return null
  }
  return null
}

// undefined = absent, null = unsafe, unreadable or not a text file.
function readText(root: string, rel: string): string | null | undefined {
  try {
    const stat = inspect(root, rel)
    if (!stat) return stat
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_BYTES) return null
    const bytes = fs.readFileSync(path.join(root, rel))
    return bytes.length <= MAX_BYTES && !bytes.includes(0) && isUtf8(bytes) ? bytes.toString('utf8') : null
  } catch {
    return null
  }
}

/** Write beside the destination so a failed write cannot truncate a paper.
 * An exclusive link publishes a new file only if the name is still free. */
function publish(file: string, text: string, created: boolean): void {
  const dir = path.dirname(file)
  const temporary = path.join(dir, `.scriptorium-${randomUUID()}.tmp`)
  const mode = created ? 0o666 : fs.lstatSync(file).mode & 0o777
  const firstNewDir = created ? fs.mkdirSync(dir, { recursive: true }) : undefined
  let staged = false
  try {
    const fd = fs.openSync(temporary, 'wx', mode)
    staged = true
    try {
      fs.writeFileSync(fd, text)
    } finally {
      fs.closeSync(fd)
    }
    if (created) {
      fs.linkSync(temporary, file)
      fs.unlinkSync(temporary)
    } else {
      fs.renameSync(temporary, file)
    }
  } catch (error) {
    if (staged) fs.rmSync(temporary, { force: true })
    // Only remove empty directories that this write just made.
    if (firstNewDir) {
      const stop = path.dirname(firstNewDir)
      for (let current = dir; current !== stop; current = path.dirname(current)) {
        try { fs.rmdirSync(current) } catch { break }
      }
    }
    throw error
  }
}

type Baseline = Map<string, string | undefined>
interface Store {
  dir: string
  stat: Stats
}

const MANIFEST = 'draft.json'
const WORK = 'work'

function directory(dir: string): Stats {
  const stat = fs.lstatSync(dir)
  if (!stat.isDirectory()) throw new Error('Expected a folder, not a link.')
  return stat
}

function identity(stat: Stats): string {
  return `${stat.dev}:${stat.ino}`
}

function storagePath(storage: string): string {
  if (!path.isAbsolute(storage) || storage.split(/[\\/]/).some(part => part === '.' || part === '..')) {
    throw new Error('Expected an absolute chat folder.')
  }
  const dir = path.resolve(storage)
  const parent = path.dirname(dir)
  if (parent === dir) throw new Error('Expected a chat folder.')
  directory(parent)
  // Normalize system aliases such as /tmp on macOS, never the store itself.
  return path.join(fs.realpathSync(parent), path.basename(dir))
}

function inside(root: string, dir: string): boolean {
  const rel = path.relative(root, dir)
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`)
}

function manifestText(store: Store): string {
  const file = path.join(store.dir, MANIFEST)
  const stat = fs.lstatSync(file)
  if (!stat.isFile() || stat.nlink !== 1) throw new Error('Unsafe chat draft metadata.')
  const bytes = fs.readFileSync(file)
  if (!isUtf8(bytes)) throw new Error('Invalid chat draft metadata.')
  return bytes.toString('utf8')
}

/** Only recognize a complete store belonging to this exact pair of directories.
 * The manifest is outside the assistant's working directory. Never take the
 * location of the working copy or any path to remove from the manifest. */
function load(store: Store): { repo: string, paperId: string, draftDir: Stats, baseline: Baseline } {
  for (const entry of fs.readdirSync(store.dir, { withFileTypes: true })) {
    if (entry.name === MANIFEST || entry.name === WORK) continue
    // An interrupted save can leave a temporary file beside the last good manifest.
    if (!entry.isFile() || !/^\.scriptorium-[\da-f-]{36}\.tmp$/.test(entry.name)) {
      throw new Error('Unexpected contents in the chat folder.')
    }
  }
  const draftDir = directory(path.join(store.dir, WORK))
  const data = JSON.parse(manifestText(store))
  if (data?.format !== 'scriptorium-chat' || data.version !== 1 ||
      data.storage !== store.dir || data.storageId !== identity(store.stat) ||
      data.workId !== identity(draftDir) || typeof data.repo !== 'string' ||
      !path.isAbsolute(data.repo) || data.repo.includes('\0') || data.repo !== path.resolve(data.repo) ||
      inside(data.repo, store.dir) || inside(store.dir, data.repo) ||
      typeof data.paperId !== 'string' || !/^\d+:\d+$/.test(data.paperId) ||
      !Array.isArray(data.baseline) || Object.keys(data).length !== 8) {
    throw new Error('Unrecognized chat draft.')
  }
  const baseline: Baseline = new Map()
  for (const pair of data.baseline) {
    if (!Array.isArray(pair) || pair.length !== 2) throw new Error('Invalid chat draft entry.')
    const [rel, text] = pair
    if (!safeRelative(rel) || baseline.has(rel) || (text !== null &&
        (typeof text !== 'string' || text.includes('\0') || Buffer.byteLength(text) > MAX_BYTES))) {
      throw new Error('Invalid chat draft baseline.')
    }
    baseline.set(rel, text ?? undefined)
  }
  return { repo: data.repo, paperId: data.paperId, draftDir, baseline }
}

export class ChatDraft {
  private reviewed = new Map<string, DraftChange>()
  private closing?: Promise<void>

  private constructor(
    private readonly repo: string,
    private readonly paperDir: Stats,
    readonly cwd: string,
    private readonly draftDir: Stats,
    private readonly store?: Store,
    private readonly baseline: Baseline = new Map(),
  ) {}

  static async create(repo: string, paths: string[]): Promise<ChatDraft> {
    if (!path.isAbsolute(repo)) throw new Error('Expected an absolute paper folder.')
    repo = path.resolve(repo)
    const paperDir = directory(repo)
    const cwd = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'scriptorium-chat-'))
    const draft = new ChatDraft(repo, paperDir, cwd, directory(cwd))
    try {
      await draft.copy(paths)
      return draft
    } catch (error) {
      await draft.dispose()
      throw error
    }
  }

  static async open(repo: string, paths: string[], storage: string, existingOnly = false): Promise<ChatDraft> {
    if (!path.isAbsolute(repo)) throw new Error('Expected an absolute paper folder.')
    const paperDir = directory(path.resolve(repo))
    repo = fs.realpathSync(path.resolve(repo))
    const dir = storagePath(storage)
    if (inside(repo, dir) || inside(dir, repo)) throw new Error('Choose storage outside the paper.')
    const cwd = path.join(dir, WORK)
    const stat = fs.lstatSync(dir, { throwIfNoEntry: false })
    if (stat) {
      if (!stat.isDirectory()) throw new Error('Unsafe chat folder.')
      const store = { dir, stat }
      const saved = load(store)
      if (saved.repo !== repo || saved.paperId !== identity(paperDir)) {
        throw new Error('This draft belongs to a different paper.')
      }
      return new ChatDraft(repo, paperDir, cwd, saved.draftDir, store, saved.baseline)
    }
    if (existingOnly) throw new Error('The saved chat draft is missing.')

    fs.mkdirSync(dir, { mode: 0o700 })
    const store = { dir, stat: directory(dir) }
    try {
      fs.mkdirSync(cwd, { mode: 0o700 })
      const draft = new ChatDraft(repo, paperDir, cwd, directory(cwd), store)
      await draft.copy(paths)
      draft.save(draft.baseline)
      return draft
    } catch (error) {
      if (sameDirectory(dir, store.stat)) await fs.promises.rm(dir, { recursive: true, force: true })
      throw error
    }
  }

  static async discard(storage: string): Promise<void> {
    let dir: string
    try {
      dir = storagePath(storage)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    const stat = fs.lstatSync(dir, { throwIfNoEntry: false })
    if (!stat) return
    if (!stat.isDirectory()) throw new Error('Unsafe chat folder.')
    load({ dir, stat })
    await fs.promises.rm(dir, { recursive: true, force: true })
  }

  private async copy(paths: string[]): Promise<void> {
    for (const rel of new Set(paths)) {
      if (!safeRelative(rel)) continue
      this.checkOpen()
      if (!sameDirectory(this.repo, this.paperDir)) throw new Error('The paper folder changed.')
      const text = readText(this.repo, rel)
      if (text == null) continue
      const file = path.join(this.cwd, rel)
      await fs.promises.mkdir(path.dirname(file), { recursive: true })
      this.checkOpen()
      await fs.promises.writeFile(file, text, { flag: 'wx' })
      this.baseline.set(rel, text)
    }
  }

  private checkOpen(): void {
    if (this.closing || (this.store && !sameDirectory(this.store.dir, this.store.stat)) ||
        !sameDirectory(this.cwd, this.draftDir)) throw new Error('This chat draft is closed.')
  }

  /** Stage first. If publication succeeds but the final rename fails, the old
   * baseline remains intact and the paper edit will surface as a conflict. */
  private save(next: Baseline, publishChange?: () => void): void {
    const store = this.store
    if (!store) return publishChange?.()
    this.checkOpen()
    const encode = (baseline: Baseline): string => JSON.stringify({
      format: 'scriptorium-chat', version: 1, repo: this.repo, paperId: identity(this.paperDir),
      storage: store.dir, storageId: identity(store.stat), workId: identity(this.draftDir),
      baseline: [...baseline],
    })
    if (publishChange && manifestText(store) !== encode(this.baseline)) {
      throw new Error('The saved chat draft changed. Reopen it before applying edits.')
    }
    const temp = path.join(store.dir, `.scriptorium-${randomUUID()}.tmp`)
    const fd = fs.openSync(temp, 'wx', 0o600)
    try {
      try {
        fs.writeFileSync(fd, encode(next))
      } finally {
        fs.closeSync(fd)
      }
      this.checkOpen()
      publishChange?.()
      try {
        fs.renameSync(temp, path.join(store.dir, MANIFEST))
      } catch (error) {
        if (!publishChange) throw error
        throw new Error('The paper was updated, but the draft baseline could not be saved.', { cause: error })
      }
    } catch (error) {
      if (sameDirectory(store.dir, store.stat)) fs.rmSync(temp, { force: true })
      throw error
    }
  }

  private preview(rel: string): DraftChange | undefined {
    const before = this.baseline.get(rel)
    const after = readText(this.cwd, rel)
    if (after === null || after === before) return
    return {
      path: rel,
      before: before ?? '',
      after: after ?? '',
      created: before === undefined,
      deleted: after === undefined,
      conflict: !sameDirectory(this.repo, this.paperDir) || readText(this.repo, rel) !== before,
    }
  }

  async changes(): Promise<DraftChange[]> {
    this.checkOpen()
    // Inspect tracked paths separately, even if an ancestor no longer appears
    // in the directory walk. A link in its place must not imply deletion.
    const paths = new Set(this.baseline.keys())
    const pending = ['']
    while (pending.length) {
      const dir = pending.pop()!
      this.checkOpen()
      if (dir && !inspect(this.cwd, dir)?.isDirectory()) continue
      for (const entry of fs.readdirSync(path.join(this.cwd, dir), { withFileTypes: true })) {
        if (!safePart(entry.name)) continue
        const rel = dir ? `${dir}/${entry.name}` : entry.name
        if (entry.isDirectory()) pending.push(rel)
        else if (entry.isFile() && SOURCE.test(rel)) paths.add(rel)
      }
      if (pending.length) await setImmediate()
    }

    const changes: DraftChange[] = []
    let count = 0
    for (const rel of [...paths].sort()) {
      if (++count % 32 === 0) {
        await setImmediate()
        this.checkOpen()
      }
      const change = this.preview(rel)
      if (change) changes.push(change)
    }
    this.reviewed = new Map(changes.map(change => [change.path, { ...change }]))
    return changes
  }

  apply(change: DraftChange): void {
    this.checkOpen()
    const shown = this.reviewed.get(change?.path)
    if (!shown || shown.conflict || change.conflict !== false ||
        change.before !== shown.before || change.after !== shown.after ||
        change.created !== shown.created || change.deleted !== shown.deleted) {
      throw new Error('Review this draft change again before applying it.')
    }

    const file = path.join(this.repo, shown.path)
    const next = new Map(this.baseline)
    next.set(shown.path, shown.deleted ? undefined : shown.after)
    this.save(next, () => {
      // No await between re-reading both copies and publishing this one file.
      const now = this.preview(shown.path)
      if (!now || now.conflict || now.before !== shown.before || now.after !== shown.after ||
          now.created !== shown.created || now.deleted !== shown.deleted) {
        throw new Error(`${shown.path} changed since review. Refresh the draft changes.`)
      }
      if (shown.deleted) fs.unlinkSync(file)
      else publish(file, shown.after, shown.created)
    })
    this.baseline.set(shown.path, next.get(shown.path))
    this.reviewed.delete(shown.path)
  }

  async dispose(): Promise<void> {
    this.baseline.clear()
    this.reviewed.clear()
    return this.closing ??= !this.store && sameDirectory(this.cwd, this.draftDir)
      ? fs.promises.rm(this.cwd, { recursive: true, force: true })
      : Promise.resolve()
  }
}

// The review-comment pane, for a paper set up with Scriptorium: browse the
// review ledger beside the conversation, see each comment (its page crop for a
// PDF round; the marked words and any suggested edit for Word or Google Docs)
// and its source line now, and act on it.
//
// The ledger (<reviews_dir>/<round>/comments.json) is written by the
// scriptorium CLI; this module only reads it, and changes a status by running
// `scriptorium ledger set`, so there is one writer. The paper is found from
// scriptorium.toml (its `root` and `reviews_dir`), in the session's folder or
// one above it.

import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Paper, ReviewItem, RoundSummary } from '../types'

const PANE = 'review-comments'
const COMMAND = 'comments'
const CLOSED = new Set(['applied', 'answered', 'declined', 'duplicate', 'noted'])
const INCLUDE = /\{\{<\s*include\s+([^\s>]+)\s*>\}\}/g
const CONFIGS = ['scriptorium.toml', 'manuscript-kit.toml']
const INSTALL = 'uv tool install "<path to Scriptorium>[google]"'

// Change a shape tag when that value's fields change: an older value is declined after a reload.
const items = atom({ plugin: 'scriptorium', key: 'items' } as const, [] as ReviewItem[], { shape: 'items-2' })
const rounds = atom({ plugin: 'scriptorium', key: 'rounds' } as const, [] as RoundSummary[], { shape: 'rounds-1' })
const selected = atom({ plugin: 'scriptorium', key: 'selected' } as const, null as string | null)
const showAll = atom({ plugin: 'scriptorium', key: 'showAll' } as const, false)
const paper = atom({ plugin: 'scriptorium', key: 'paper' } as const, null as Paper | null, { shape: 'paper-1' })

type LedgerComment = {
  id: string
  page?: number | null
  type?: string
  document?: string | null
  status: string
  kind?: string | null
  comment: string
  quote?: string
  anchor?: { file?: string; line?: number } | null
  current?: { file?: string; line?: number; state?: string } | null
  response?: string
  links?: { duplicate_of?: string | null; repeat_of?: string | null; related?: string[]; conflicts?: string[] }
  crop?: string | null
  crop_size?: number[] | null
  diff?: { page: number; line?: number | null; view?: string } | null
  suggestion?: { old: string; new: string } | null
  flags?: string[]
}
type Ledger = {
  round: { prefix: string; reviewer: string; source?: string; diff?: unknown }
  comments: LedgerComment[]
}

// --------------------------------------------------------------------------
// The paper and its ledger
// --------------------------------------------------------------------------

function dirOf(p: string): string {
  const i = p.lastIndexOf('/')
  return i < 0 ? '' : p.slice(0, i)
}

function joinPath(dir: string, rel: string): string {
  const out: string[] = []
  for (const part of (dir ? `${dir}/${rel}` : rel).split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') out.pop()
    else out.push(part)
  }
  return out.join('/')
}

/** A top-level `key = "value"` of a TOML file: before its first [table]. */
function tomlKey(text: string, key: string): string | null {
  const top = text.split(/^\s*\[/m)[0] ?? ''
  const m = top.match(new RegExp(`^\\s*${key}\\s*=\\s*["']([^"']+)["']`, 'm'))
  return m?.[1] ?? null
}

/** The paper the session is in: the nearest folder (this one or up to five above)
 * holding scriptorium.toml, else this folder if it has a reviews/ folder. */
async function findPaper($: EngineInterface, old: Paper | null): Promise<Paper | null> {
  const cwd = await $.session.cwd()
  let dir = cwd
  for (let up = 0; up < 6; up++) {
    for (const name of CONFIGS) {
      const p = `${dir}/${name}`
      if (await $.fs.exists(p)) {
        const text = await $.fs.read(p)
        const found = {
          dir,
          root: tomlKey(text, 'root') ?? 'manuscript.qmd',
          reviewsDir: tomlKey(text, 'reviews_dir') ?? 'reviews',
        }
        return { ...found, cli: old && old.dir === dir ? old.cli : null }
      }
    }
    const parent = dirOf(dir)
    if (!parent || parent === dir) break
    dir = parent
  }
  if (await $.fs.exists(`${cwd}/reviews`)) {
    return { dir: cwd, root: 'manuscript.qmd', reviewsDir: 'reviews', cli: old && old.dir === cwd ? old.cli : null }
  }
  return null
}

/** Does `scriptorium` run here? Asked once per paper; the answer is kept. */
async function checkCli($: EngineInterface, p: Paper): Promise<boolean> {
  try {
    const run = await $.process.run(['scriptorium', '--version'], { cwd: p.dir, timeoutMs: 15000 })
    return run.exitCode === 0
  } catch {
    return false
  }
}

// Source files in document order: the root with its includes, then the other
// top-level documents. Paths stay relative to the paper (as the ledger records
// them); reads go through `at`, which makes them absolute.
async function fileOrder($: EngineInterface, at: (p: string) => string, root: string): Promise<string[]> {
  const order: string[] = []
  const walk = async (p: string, depth: number): Promise<void> => {
    if (order.includes(p) || depth > 6 || !(await $.fs.exists(at(p)))) return
    order.push(p)
    const text = await $.fs.read(at(p))
    for (const m of text.matchAll(INCLUDE)) {
      const rel = m[1]
      if (rel) await walk(joinPath(dirOf(p), rel), depth + 1)
    }
  }
  await walk(root, 0)
  for (const entry of await $.fs.list(at('.'))) {
    if (entry.kind === 'file' && entry.name.endsWith('.qmd') && !entry.name.startsWith('_')) {
      await walk(entry.name, 0)
    }
  }
  return order
}

async function ledgerFiles($: EngineInterface, at: (p: string) => string, reviewsDir: string): Promise<string[]> {
  if (!(await $.fs.exists(at(reviewsDir)))) return []
  const out: string[] = []
  for (const entry of await $.fs.list(at(reviewsDir))) {
    const p = `${reviewsDir}/${entry.name}/comments.json`
    if (entry.kind === 'dir' && (await $.fs.exists(at(p)))) out.push(p)
  }
  return out.sort()
}

function linkText(c: LedgerComment): { text: string; hasConflict: boolean } {
  const lk = c.links ?? {}
  const parts: string[] = []
  if (lk.duplicate_of) parts.push(`dup of ${lk.duplicate_of}`)
  if (lk.repeat_of) parts.push(`repeat of ${lk.repeat_of}`)
  for (const r of lk.related ?? []) parts.push(`↔ ${r}`)
  for (const r of lk.conflicts ?? []) parts.push(`⚠ conflicts ${r}`)
  return { text: parts.join('  '), hasConflict: (lk.conflicts ?? []).length > 0 }
}

const SOURCE_NAMES: Record<string, string> = { pdf: 'PDF', docx: 'Word', gdoc: 'Google Doc' }

let lastSignature = ''
let refreshing: Promise<void> | null = null

async function refresh($: EngineInterface, force = false): Promise<void> {
  if (refreshing) return refreshing
  refreshing = load($, force).finally(() => {
    refreshing = null
  })
  return refreshing
}

async function load($: EngineInterface, force: boolean): Promise<void> {
  const before = await read($, paper)
  const p = await findPaper($, before)
  if (p && p.cli === null) p.cli = await checkCli($, p)
  if (JSON.stringify(p) !== JSON.stringify(before)) await update($, paper, () => p)
  if (!p) {
    lastSignature = ''
    await update($, items, () => [])
    await update($, rounds, () => [])
    $.ui.status(undefined)
    return
  }
  const at = (rel: string): string => (rel === '.' ? p.dir : rel.startsWith('/') ? rel : `${p.dir}/${rel}`)
  const ledgers = await ledgerFiles($, at, p.reviewsDir)
  const files = ledgers.length ? await fileOrder($, at, p.root) : []
  const stamps = await Promise.all(
    [...ledgers, ...files].map(async f => `${f}@${(await $.fs.stat(at(f))).mtimeMs}`),
  )
  const signature = `${p.dir}|${p.cli}|${stamps.join('|')}`
  if (!force && signature === lastSignature) return
  lastSignature = signature

  const cache = new Map<string, string[]>()
  const linesOf = async (f: string): Promise<string[]> => {
    let lines = cache.get(f)
    if (!lines) {
      lines = (await $.fs.exists(at(f))) ? (await $.fs.read(at(f))).split('\n') : []
      cache.set(f, lines)
    }
    return lines
  }

  const all: ReviewItem[] = []
  const sums: RoundSummary[] = []
  for (const ledger of ledgers) {
    let data: Ledger
    try {
      data = JSON.parse(await $.fs.read(at(ledger))) as Ledger
    } catch {
      continue
    }
    const source = data.round.source ?? 'pdf'
    let open = 0
    for (const c of data.comments) {
      if (!CLOSED.has(c.status)) open += 1
      const file = c.current?.file ?? c.anchor?.file ?? null
      const line = c.current?.line ?? c.anchor?.line ?? null
      const text = file && line ? ((await linesOf(file))[line - 1] ?? '') : ''
      const rank = file ? files.indexOf(file) : -1
      const links = linkText(c)
      const page = typeof c.page === 'number' ? c.page : null
      all.push({
        id: c.id,
        round: data.round.prefix,
        reviewer: data.round.reviewer,
        source,
        page,
        where: page !== null ? `p.${page}` : (c.document ?? SOURCE_NAMES[source] ?? source),
        type: c.type ?? '',
        status: c.status,
        kind: c.kind ?? null,
        comment: c.comment,
        quote: c.quote ?? '',
        file,
        line,
        state: c.current?.state ?? null,
        sourceNow: text.trim(),
        response: c.response ?? '',
        links: links.text,
        hasConflict: links.hasConflict,
        crop: c.crop ? `${at(dirOf(ledger))}/${c.crop}` : null,
        cropSize: c.crop_size ?? null,
        diffAt:
          data.round.diff && c.diff
            ? `${c.diff.view === 'removed' ? 'struck on ' : ''}diff p.${c.diff.page}${c.diff.line ? ` L${c.diff.line}` : ''}`
            : null,
        needsReview: (c.flags ?? []).includes('needs_review'),
        suggestion: c.suggestion ?? null,
        rank: (rank < 0 ? 999 : rank) * 100000 + (line ?? 0),
      })
    }
    sums.push({ prefix: data.round.prefix, reviewer: data.round.reviewer, open, total: data.comments.length })
  }
  all.sort((a, b) => a.rank - b.rank || (a.page ?? 0) - (b.page ?? 0) || a.id.localeCompare(b.id))

  await update($, items, () => all)
  await update($, rounds, () => sums)
  const sel = await read($, selected)
  if (!sel || !all.some(i => i.id === sel)) {
    const first = all.find(i => !CLOSED.has(i.status)) ?? all[0]
    await update($, selected, () => first?.id ?? null)
  }

  const live = sums.filter(r => r.open > 0)
  const total = live.reduce((n, r) => n + r.open, 0)
  const counts = total
    ? `review: ${total} open` +
      (live.length <= 3 ? ` (${live.map(r => `${r.prefix} ${r.open}/${r.total}`).join(', ')})` : '')
    : undefined
  $.ui.status(p.cli === false ? `scriptorium CLI not installed: ${INSTALL}` : counts)
}

// --------------------------------------------------------------------------
// Acting on a comment
// --------------------------------------------------------------------------

function visible(all: ReviewItem[], everything: boolean, keep: string | null): ReviewItem[] {
  return everything ? all : all.filter(i => !CLOSED.has(i.status) || i.id === keep)
}

async function move($: EngineInterface, delta: number): Promise<void> {
  const sel = await read($, selected)
  const list = visible(await read($, items), await read($, showAll), sel)
  if (!list.length) return
  const i = list.findIndex(x => x.id === sel)
  const j = Math.max(0, Math.min(list.length - 1, i < 0 ? 0 : i + delta))
  const next = list[j]
  if (next) await update($, selected, () => next.id)
}

async function setStatus($: EngineInterface, id: string, status: string): Promise<void> {
  const p = await read($, paper)
  if (!p || p.cli === false) {
    $.ui.toast(`The scriptorium CLI is not installed: ${INSTALL}`)
    return
  }
  const all = await read($, items)
  const i = all.findIndex(x => x.id === id)
  const after = all.slice(i + 1).find(x => !CLOSED.has(x.status) && x.id !== id)
  let run
  try {
    run = await $.process.run(['scriptorium', 'ledger', 'set', id, '--status', status], { cwd: p.dir })
  } catch (err) {
    $.ui.toast(`scriptorium ledger set failed: ${String(err).slice(0, 160)}`)
    return
  }
  if (run.exitCode !== 0) {
    $.ui.toast(`scriptorium ledger: ${(run.stderr || run.stdout).trim().slice(0, 160)}`)
    return
  }
  $.ui.toast(`${id}: ${status}`)
  await refresh($, true)
  if (CLOSED.has(status) && after) await update($, selected, () => after.id)
}

// A plugin's prompt runs once Claude is free, so a press while Claude works
// queues it. Not awaited: the press returns at once and the pane stays usable.
function fix($: EngineInterface, id: string): void {
  $.ui.toast(`${id} sent to Claude (it starts once Claude is free)`)
  void $.prompt
    .submit({ text: `Use the scriptorium:review-walk skill to address review comment ${id}.` })
    .then(r => {
      if (r.drop) $.ui.toast(`${id} was not sent: ${r.drop}`)
    })
    .catch(err => $.ui.toast(`${id} was not sent: ${String(err).slice(0, 160)}`))
}

// --------------------------------------------------------------------------
// Drawing
// --------------------------------------------------------------------------

function statusColor(status: string): string {
  if (status === 'open') return 'warning'
  if (status === 'applied' || status === 'answered') return 'success'
  if (status === 'declined') return 'error'
  if (status === 'partial' || status === 'deferred') return 'suggestion'
  return 'inactive'
}

function clip(text: string, n: number): string {
  const t = text.replace(/\s+/g, ' ').trim()
  return t.length > n ? `${t.slice(0, Math.max(1, n - 1))}…` : t
}

function baseName(p: string): string {
  return p.slice(p.lastIndexOf('/') + 1)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: COMMAND,
      description: "Show coauthors' review comments (PDF, Word, Google Docs) in a pane",
      argumentHint: '[comment ID]',
    })
    void refresh($).catch(() => undefined)
    return next(e)
  })

  on('command.run', { command: COMMAND }, async ($, e) => {
    await refresh($, true)
    const want = e.args.trim().toLowerCase()
    if (want) {
      const hit = (await read($, items)).find(i => i.id.toLowerCase() === want)
      if (hit) await update($, selected, () => hit.id)
    }
    await $.ui.open({ id: PANE, title: 'Review comments', focus: true, columns: 76 })
    const p = await read($, paper)
    const sums = await read($, rounds)
    const open = sums.reduce((n, r) => n + r.open, 0)
    if (!p) return { text: 'This folder is not a Scriptorium paper: no scriptorium.toml here or above it.' }
    if (p.cli === false) return { text: `The scriptorium CLI is not installed, so the pane can only read. ${INSTALL}` }
    return {
      text: sums.length
        ? `Review pane open: ${open} open comment(s) across ${sums.length} round(s).`
        : "No review rounds yet. Take a coauthor's comments in first (the review-intake skill).",
    }
  }).catch(() => ({ text: 'The review pane could not load the ledger.' }))

  // Anything Claude or an agent does may have changed the ledger or the sources.
  on('tool.call', async ($, e, next) => {
    const result = await next(e)
    void refresh($).catch(() => undefined)
    return result
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    void refresh($).catch(() => undefined)
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const width = Math.max(30, e.props.bodyColumns)
    const p = await read($, paper)
    const all = await read($, items)
    const sums = await read($, rounds)
    const sel = await read($, selected)
    const everything = await read($, showAll)

    if (!p) {
      return (
        <Box flexDirection="column">
          <Text dimColor>Not in a Scriptorium paper (no scriptorium.toml here or above).</Text>
        </Box>
      )
    }
    const warning = p.cli === false ? <Text color="warning">scriptorium CLI not installed: {INSTALL}</Text> : null
    if (!sums.length) {
      return (
        <Box flexDirection="column">
          {warning}
          <Text dimColor>No review rounds in {p.reviewsDir}/ yet.</Text>
          <Text dimColor>Ask Claude to take in a coauthor's comments (PDF, Word or Google Docs).</Text>
        </Box>
      )
    }

    const cur = all.find(i => i.id === sel) ?? null
    let picture = null
    if (cur?.crop && e.surface === 'terminal') {
      const { Image } = $.ui.resolve(e)
      const columns = Math.min(width, 110)
      // not `h`: JSX compiles to the global `h`, and a local one hides it
      const [cropW, cropH] = cur.cropSize ?? [1400, 300]
      const rows = Math.max(3, Math.min(24, Math.round((columns * ((cropH ?? 300) / (cropW ?? 1400))) / 2)))
      picture = (
        <Image
          key="crop"
          source={{ file: cur.crop, format: 'png' }}
          columns={columns}
          rows={rows}
          alt={cur.quote ? `[${cur.where}] ${clip(cur.quote, 80)}` : `[${cur.where}]`}
        />
      )
    }

    const detail = cur ? (
      <Box flexDirection="column" paddingBottom={1}>
        <Box flexDirection="row" columnGap={1} flexWrap="wrap">
          <Text bold>{cur.id}</Text>
          <Text color={statusColor(cur.status)}>{cur.status}</Text>
          <Text dimColor>
            {cur.reviewer} · {cur.where}
            {cur.source !== 'pdf' ? ` · ${SOURCE_NAMES[cur.source] ?? cur.source}` : ''}
            {cur.kind ? ` · ${cur.kind}` : ''}
          </Text>
        </Box>
        {picture}
        {cur.suggestion ? (
          <Box flexDirection="column">
            <Text>suggested: {clip(cur.suggestion.new || '(delete)', 400)}</Text>
            <Text dimColor>as sent: {clip(cur.suggestion.old, 400)}</Text>
          </Box>
        ) : (
          <Box flexDirection="column">
            <Text>{cur.comment || '(highlight only)'}</Text>
            {cur.quote ? <Text dimColor>on “{clip(cur.quote, 200)}”</Text> : null}
          </Box>
        )}
        <Text color="suggestion">
          {cur.file ? `${cur.file}:${cur.line ?? '?'}` : 'not located yet'}
          {cur.state && cur.state !== 'same' ? ` (${cur.state})` : ''}
          {cur.needsReview ? '  · location unchecked' : ''}
          {cur.diffAt ? `  · ${cur.diffAt}` : ''}
        </Text>
        {cur.sourceNow ? <Text dimColor>{clip(cur.sourceNow, 480)}</Text> : null}
        {cur.links ? <Text color={cur.hasConflict ? 'warning' : 'subtle'}>{cur.links}</Text> : null}
        {cur.response ? <Text color="success">reply: {cur.response}</Text> : null}
        {e.props.isFocused ? null : (
          <Box paddingTop={1}>
            <Text color="warning">Keys work while the pane has the keyboard: press ctrl+x tab, or click a button.</Text>
          </Box>
        )}
        <Box flexDirection="row" columnGap={2} flexWrap="wrap" paddingTop={1}>
          <Button plain hotkey="f" label="fix with Claude" onPress={() => fix($, cur.id)} />
          <Button plain hotkey="a" label="applied" onPress={() => setStatus($, cur.id, 'applied')} />
          <Button plain hotkey="d" label="defer" onPress={() => setStatus($, cur.id, 'deferred')} />
          <Button plain hotkey="x" label="decline" onPress={() => setStatus($, cur.id, 'declined')} />
          <Button plain hotkey="o" label="reopen" onPress={() => setStatus($, cur.id, 'open')} />
          <Button plain hotkey="p" label="prev" onPress={() => move($, -1)} />
          <Button plain hotkey="n" label="next" onPress={() => move($, 1)} />
        </Box>
      </Box>
    ) : (
      <Text dimColor>Nothing selected.</Text>
    )

    const list = visible(all, everything, sel)
    const rows = []
    let lastFile: string | null | undefined
    for (const it of list) {
      if (it.file !== lastFile) {
        lastFile = it.file
        rows.push(
          <Text color="suggestion" bold>
            {it.file ? baseName(it.file) : 'not located'}
          </Text>,
        )
      }
      const loc = it.line ? `:${it.line}` : ''
      const text = it.suggestion ? `(suggested) ${it.suggestion.new}` : it.comment || '(highlight only)'
      rows.push(
        <Button key={`row-${it.id}`} plain onPress={() => update($, selected, () => it.id)}>
          {it.id === sel ? '▸ ' : '  '}
          {it.id.padEnd(7)}
          <Text color={statusColor(it.status)}>{it.status.padEnd(9)}</Text>
          <Text dimColor>{loc.padEnd(6)}</Text>
          {clip(text, Math.max(10, width - 28))}
        </Button>,
      )
    }

    return (
      <Box flexDirection="column">
        {warning}
        <Box flexDirection="row" columnGap={2} flexWrap="wrap" paddingBottom={1}>
          <Text dimColor>{sums.map(r => `${r.prefix} ${r.open}/${r.total} open`).join('   ')}</Text>
          <Button
            plain
            hotkey="v"
            label={everything ? 'open only' : 'show all'}
            onPress={() => update($, showAll, v => !v)}
          />
          <Button plain hotkey="r" label="refresh" onPress={() => refresh($, true)} />
        </Box>
        {detail}
        {rows.length ? rows : <Text dimColor>All comments closed. Press v to show them.</Text>}
      </Box>
    )
  })
}

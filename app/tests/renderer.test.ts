import { describe, expect, it, vi } from 'vitest'
import { headings, headingTitle } from '../src/renderer/src/lib/outline'
import { describeDiff, describeReply, needsSignIn, parseEmails, plain, summarize, when } from '../src/renderer/src/lib/replyStatus'
import { byWhom, openThreads, placeThreads, quotedWords, said } from '../src/renderer/src/lib/replyThreads'
import { SyncQueue } from '../src/renderer/src/lib/syncQueue'
import { diffCount, diffLines, diffWords } from '../src/renderer/src/lib/diff'
import { blocks } from '../src/renderer/src/lib/markdownBlocks'
import {
  addUser,
  answered,
  applyEvent,
  contextLabel,
  EMPTY_CHAT,
  money,
  toolName,
  toolSummary,
  withContext,
  withPast,
  type ChatState,
} from '../src/renderer/src/lib/transcript'
import type { ChatEvent } from '../src/shared/types'
import type { GoogleStatus, ReplyRound, ReplyRow, ReplyThread, ReviewComment } from '../src/shared/types'
import { commentsIn, isLedgerFile, removedFrom } from '../src/renderer/src/lib/comments'
import { fuzzyScore } from '../src/renderer/src/lib/fuzzy'
import { layoutCards } from '../src/renderer/src/lib/marginLayout'

describe('headings', () => {
  it('lists ATX headings with their level and line', () => {
    const text = '# Introduction {#sec-intro}\n\nText.\n\n## 1.1 *Scope* of `this`\n\n### Deep ###\n'
    expect(headings(text)).toEqual([
      { level: 1, title: 'Introduction', line: 1 },
      { level: 2, title: '1.1 Scope of this', line: 5 },
      { level: 3, title: 'Deep', line: 7 },
    ])
  })

  it('skips the front matter and code cells', () => {
    const text = ['---', 'title: T', '# not a heading: a YAML comment', '---', '', '```{python}', '# a Python comment', '```', '', '~~~', '# also code', '~~~', '', '# Real'].join('\n')
    expect(headings(text)).toEqual([{ level: 1, title: 'Real', line: 14 }])
  })

  it('needs a space after the marks', () => {
    expect(headings('#hashtag\n#| label: x\n####### seven')).toEqual([])
  })

  it('cleans a title', () => {
    expect(headingTitle('See [the docs](https://example.org) **now** {.unnumbered}')).toBe('See the docs now')
  })
})

describe('fuzzyScore', () => {
  it('matches letters in order, and prefers them together', () => {
    expect(fuzzyScore('intro', 'sections/_introduction.qmd')).toBeGreaterThanOrEqual(0)
    expect(fuzzyScore('intro', 'sections/_introduction.qmd')).toBeLessThan(fuzzyScore('intro', 'index_notes_ready_overview.qmd'))
    expect(fuzzyScore('xyz', 'manuscript.qmd')).toBe(-1)
    expect(fuzzyScore('SI', 'SI.qmd')).toBe(1)
  })
})

describe('layoutCards', () => {
  const card = (id: string, top: number, height = 50) => ({ id, top, height })

  it('puts each card level with its line when there is room', () => {
    expect(layoutCards([card('a', 0), card('b', 100), card('c', 300)], 8)).toEqual({ a: 0, b: 100, c: 300 })
  })

  it('pushes a card down when the one above is in the way', () => {
    expect(layoutCards([card('a', 0), card('b', 10), card('c', 20)], 8)).toEqual({ a: 0, b: 58, c: 116 })
    // a tall card pushes further; a later card with room is left alone
    expect(layoutCards([card('a', 0, 200), card('b', 50), card('c', 400)], 8)).toEqual({ a: 0, b: 208, c: 400 })
  })

  it('keeps the selected card level with its line, moving its neighbours out of the way', () => {
    const cards = [card('a', 0), card('b', 10), card('c', 20, 300), card('d', 40)]
    expect(layoutCards(cards, 8, 'c')).toEqual({ a: -96, b: -38, c: 20, d: 328 })
    // unselected, c would have been pushed down
    expect(layoutCards(cards, 8).c).toBe(116)
  })

  it('goes by where the lines are, whatever order the cards come in', () => {
    expect(layoutCards([card('late', 500), card('early', 0), card('mid', 10)], 8)).toEqual({ early: 0, mid: 58, late: 500 })
    // two comments on one line keep the order they were given in
    expect(layoutCards([card('first', 40), card('second', 40)], 8)).toEqual({ first: 40, second: 98 })
  })

  it('ignores a selection that is not among the cards, and copes with none', () => {
    expect(layoutCards([card('a', 0), card('b', 10)], 8, 'elsewhere')).toEqual({ a: 0, b: 58 })
    expect(layoutCards([], 8, 'a')).toEqual({})
  })
})

describe('which comments show where', () => {
  const comment = (id: string, file: string, line: number, fields: Partial<ReviewComment> = {}): ReviewComment =>
    ({
      id, seq: Number(id.slice(-2)), round: id.slice(0, 3), reviewer: 'R', status: 'open', open: true,
      anchor: { file, line, text: 't' }, where: { file, line, state: 'same' }, ...fields,
    }) as ReviewComment
  const comments = [
    comment('JS1.01', 'a.qmd', 30),
    comment('JS1.02', 'a.qmd', 4),
    comment('JS1.03', 'b.qmd', 9, { status: 'applied', open: false }),
    comment('JD2.04', 'a.qmd', 4),
    comment('JD2.05', 'gone.qmd', 2),
  ]
  const texts = { 'a.qmd': '', 'b.qmd': '' }
  const open = { round: null, status: 'open' as const }
  const all = { round: null, status: 'all' as const }
  const ids = (list: { comment: ReviewComment }[]): string[] => list.map((p) => p.comment.id)

  it('lists a file\'s comments from the top down, the earlier comment first on a shared line', () => {
    expect(ids(commentsIn({ comments, places: {}, commentFilter: open }, 'a.qmd'))).toEqual(['JS1.02', 'JD2.04', 'JS1.01'])
    expect(commentsIn({ comments, places: {}, commentFilter: open }, null)).toEqual([])
  })

  it('goes by where the sentence is now, not where the ledger last had it', () => {
    const places = { 'JS1.01': { file: 'b.qmd', line: 2, state: 'moved' as const }, 'JS1.02': { file: 'a.qmd', line: 50, state: 'edited' as const } }
    expect(ids(commentsIn({ comments, places, commentFilter: open }, 'a.qmd'))).toEqual(['JD2.04', 'JS1.02'])
    expect(ids(commentsIn({ comments, places, commentFilter: all }, 'b.qmd'))).toEqual(['JS1.01', 'JS1.03'])
  })

  it('filters by round and by whether a comment is closed', () => {
    expect(ids(commentsIn({ comments, places: {}, commentFilter: open }, 'b.qmd'))).toEqual([])
    expect(ids(commentsIn({ comments, places: {}, commentFilter: all }, 'b.qmd'))).toEqual(['JS1.03'])
    expect(ids(commentsIn({ comments, places: {}, commentFilter: { round: 'JD2', status: 'open' } }, 'a.qmd'))).toEqual(['JD2.04'])
  })

  it('lists comments on text that is gone apart: with their file, or with every file when theirs is gone too', () => {
    const places = {
      'JS1.02': { file: 'a.qmd', line: 4, state: 'gone' as const },
      'JD2.05': { file: 'gone.qmd', line: 2, state: 'gone' as const },
    }
    const state = { comments, places, commentFilter: open, texts }
    expect(ids(commentsIn(state, 'a.qmd'))).toEqual(['JD2.04', 'JS1.01'])
    expect(removedFrom(state, 'a.qmd').map((c) => c.id)).toEqual(['JS1.02', 'JD2.05'])
    expect(removedFrom(state, 'b.qmd').map((c) => c.id)).toEqual(['JD2.05'])
    expect(removedFrom(state, null)).toEqual([])
  })

  it('knows a ledger file by its path', () => {
    expect(isLedgerFile('reviews/2026-10-02_smith/comments.json', 'reviews')).toBe(true)
    expect(isLedgerFile('reviews/2026-10-02_smith/comments.md', 'reviews')).toBe(false)
    expect(isLedgerFile('reviews/sends.json', 'reviews')).toBe(false)
    expect(isLedgerFile('reviews/issues/42.json', 'reviews')).toBe(true)
    expect(isLedgerFile('reviews/issues/drafts.json', 'reviews')).toBe(false)
    expect(isLedgerFile('feedback/issues/42.json', 'feedback')).toBe(true)
    expect(isLedgerFile('other/x/comments.json', 'reviews')).toBe(false)
  })
})

describe('SyncQueue', () => {
  /** A queue on vitest's clock whose jobs end when the test says so. */
  function setup(delay = 1000) {
    vi.useFakeTimers()
    const started: string[] = []
    const finish: Record<string, () => void> = {}
    const phases: string[] = []
    const queue = new SyncQueue(
      (key) =>
        new Promise<void>((resolve) => {
          started.push(key)
          finish[key] = resolve
        }),
      delay,
      (key, phase) => phases.push(key + ':' + phase),
    )
    const end = async (key: string): Promise<void> => {
      finish[key]()
      await vi.advanceTimersByTimeAsync(0)
    }
    return { queue, started, phases, end }
  }

  it('runs once after the delay, however often it was asked for meanwhile', async () => {
    const { queue, started, phases, end } = setup()
    queue.request('JD2')
    await vi.advanceTimersByTimeAsync(600)
    queue.request('JD2') // another answer: the wait starts again
    await vi.advanceTimersByTimeAsync(600)
    expect(started).toEqual([])
    expect(queue.phase('JD2')).toBe('waiting')
    await vi.advanceTimersByTimeAsync(400)
    expect(started).toEqual(['JD2'])
    expect(queue.phase('JD2')).toBe('running')
    await end('JD2')
    expect(queue.phase('JD2')).toBe('idle')
    expect(phases).toEqual(['JD2:waiting', 'JD2:waiting', 'JD2:running', 'JD2:idle'])
    vi.useRealTimers()
  })

  it('never runs a key twice at once: a request during a run is one more run after it', async () => {
    const { queue, started, end } = setup()
    queue.now('JD2')
    await vi.advanceTimersByTimeAsync(0)
    queue.request('JD2')
    queue.request('JD2')
    await vi.advanceTimersByTimeAsync(5000)
    expect(started).toEqual(['JD2'])
    await end('JD2')
    expect(queue.phase('JD2')).toBe('waiting')
    await vi.advanceTimersByTimeAsync(1000)
    expect(started).toEqual(['JD2', 'JD2'])
    await end('JD2')
    await vi.advanceTimersByTimeAsync(5000)
    expect(started).toEqual(['JD2', 'JD2'])
    vi.useRealTimers()
  })

  it('keeps rounds apart, and a wait can be given up', async () => {
    const { queue, started, end } = setup()
    queue.request('JD2')
    queue.request('JS3', 200)
    queue.cancel('JD2')
    await vi.advanceTimersByTimeAsync(2000)
    expect(started).toEqual(['JS3'])
    expect(queue.phase('JD2')).toBe('idle')
    queue.request('JD2', 60_000) // a retry far off
    queue.now('JD2') // asked for now: it does not wait for the retry
    await vi.advanceTimersByTimeAsync(0)
    expect(started).toEqual(['JS3', 'JD2'])
    await end('JS3')
    await end('JD2')
    queue.request('JD2')
    queue.clear()
    await vi.advanceTimersByTimeAsync(5000)
    expect(started).toEqual(['JS3', 'JD2'])
    vi.useRealTimers()
  })

  it('goes on after a job that throws', async () => {
    vi.useFakeTimers()
    let runs = 0
    const queue = new SyncQueue(async () => {
      runs++
      if (runs === 1) throw new Error('lost')
    }, 100)
    queue.now('JD2')
    await vi.advanceTimersByTimeAsync(0)
    expect(queue.phase('JD2')).toBe('idle')
    queue.now('JD2')
    await vi.advanceTimersByTimeAsync(0)
    expect(runs).toBe(2)
    vi.useRealTimers()
  })
})

describe('how a reply is described', () => {
  const round = (fields: Partial<ReplyRound> = {}): ReplyRound => ({
    prefix: 'JD2', reviewer: 'Jane Doe', initials: 'JD', doc: { id: 'f1', url: 'https://docs.google.com/document/d/f1/edit' },
    diff: null, base: '71659af615', published: '2026-11-09T14:05:00', stale: false, shared: [], rows: [], total: 66, unanswered: [], open: [], ...fields,
  })
  const google: GoogleStatus = { installed: true, client: true, signed_in: true, account: 'me@example.org' }
  const now = new Date('2026-11-09T18:00:00')

  it('says where the Doc stands', () => {
    expect(describeReply(round({ doc: null }), undefined, google, true, now)).toEqual({ tone: 'idle', text: 'No Google Doc yet' })
    expect(describeReply(round(), undefined, google, true, now).tone).toBe('ok')
    expect(describeReply(round(), undefined, google, true, now).text).toMatch(/^Up to date · updated 2:05\s?PM$/)
    expect(describeReply(round({ published: null }), undefined, google, true, now).text).toBe('Up to date')
    expect(describeReply(round({ stale: true }), undefined, google, true, now)).toEqual({ tone: 'busy', text: 'Behind your answers. Updating shortly…' })
    expect(describeReply(round({ stale: true }), undefined, google, false, now)).toEqual({ tone: 'busy', text: 'Behind your answers' })
    expect(describeReply(round({ stale: true }), { phase: 'waiting' }, google, true, now).text).toBe('Answers changed. Updating shortly…')
    expect(describeReply(round(), { phase: 'updating' }, google, true, now)).toEqual({ tone: 'busy', text: 'Updating the Google Doc…' })
  })

  it('names the trouble, and what it takes to get past it', () => {
    const failed = (kind: 'sign-in' | 'offline' | 'gone' | null, error = 'error: Google Drive answered 500: backend error') =>
      describeReply(round({ stale: true }), { phase: 'failed', kind, error }, google, true, now)
    expect(failed('sign-in')).toEqual({ tone: 'failed', text: 'Sign in to Google to update the Doc' })
    expect(failed('gone').text).toBe('The Google Doc is no longer in your Drive')
    expect(failed('offline').text).toBe('Could not reach Google. It will be tried again.')
    expect(failed(null).text).toBe('The update failed: Google Drive answered 500: backend error')
    // nobody signed in at all
    expect(describeReply(round(), undefined, { ...google, signed_in: false }, true, now).tone).toBe('failed')
    expect(needsSignIn({ ...google, signed_in: false }, undefined)).toBe(true)
    expect(needsSignIn(google, { phase: 'failed', kind: 'offline' })).toBe(false)
    expect(needsSignIn(null, undefined)).toBe(false)
  })

  it('says where the diff stands, and what to do about it', () => {
    const diff = { path: '/p/reviews/r/diff.pdf', built: '2026-11-09T14:05:00', behind: null, uncommitted: false, url: null, uploaded: false }
    expect(describeDiff(round({ base: null }), false, now)).toEqual({
      text: 'No diff can be built: JD2 does not record which version the reviewer read.', action: null, warn: false,
    })
    expect(describeDiff(round(), false, now)).toEqual({
      text: 'No diff yet. Without one the reviewer cannot see where each change was made.', action: 'Build the diff', warn: true,
    })
    expect(describeDiff(round(), true, now)).toEqual({ text: 'Building the diff…', action: null, warn: false })
    expect(describeDiff(round({ diff }), false, now).text).toMatch(/^Diff built 2:05\s?PM, not in the Doc yet\.$/)
    expect(describeDiff(round({ diff: { ...diff, uploaded: true, url: 'u' } }), false, now).text).toMatch(/^Diff built 2:05\s?PM, linked from the Doc\.$/)
    expect(describeDiff(round({ doc: null, diff }), false, now).text).toMatch(/^Diff built 2:05\s?PM\.$/)
    expect(describeDiff(round({ diff: { ...diff, uncommitted: true } }), false, now).text).toMatch(/It includes edits that are not committed\.$/)
    const text = describeDiff(round({ diff: { ...diff, behind: 'text' } }), false, now)
    expect(text.text).toMatch(/^The text has changed since the diff was built \(2:05\s?PM\)\.$/)
    expect([text.action, text.warn]).toEqual(['Update the diff', true])
    const status = describeDiff(round({ diff: { ...diff, behind: 'status' } }), false, now)
    expect(status.text).toMatch(/^Statuses have changed since the diff was built \(2:05\s?PM\): the colours of its margin IDs are old\.$/)
    expect(status.action).toBe('Update the diff')
  })

  it('picks the round most in need of attention for the status bar', () => {
    const line = (prefix: string, tone: 'ok' | 'busy' | 'failed') => ({ prefix, line: { tone, text: tone } })
    expect(summarize([line('JS3', 'ok'), line('JD2', 'failed'), line('XY1', 'busy')])?.prefix).toBe('JD2')
    expect(summarize([line('JS3', 'ok'), line('JD2', 'busy')])?.prefix).toBe('JD2')
    expect(summarize([line('JS3', 'ok'), line('JD2', 'ok')])?.prefix).toBe('JS3')
    expect(summarize([])).toBeNull()
  })

  it('says a time today by the clock, and another day with its date', () => {
    expect(when('2026-11-09T09:30:00', now)).toMatch(/^9:30\s?AM$/)
    expect(when('2026-11-08T09:30:00', now)).toMatch(/^Nov 8, 9:30\s?AM$/)
    expect(when(null, now)).toBe('')
    expect(when('not a date', now)).toBe('')
  })

  it('turns a backend message into a sentence', () => {
    expect(plain("Error invoking remote method 'backend:try': RpcFailure: error: there is no Google Doc for JD2 yet")).toBe(
      'there is no Google Doc for JD2 yet',
    )
    expect(plain('error: your Google sign-in has expired or was withdrawn: scriptorium google login')).toBe(
      'your Google sign-in has expired or was withdrawn',
    )
    expect(plain('error: not signed in to Google. Run `scriptorium google login --client FILE` (`scriptorium google -h` explains where the file comes from).')).toBe(
      'not signed in to Google',
    )
  })

  it('reads addresses out of what was typed or pasted', () => {
    expect(parseEmails('a@example.org, B@Example.org;c@example.org')).toEqual({
      emails: ['a@example.org', 'B@Example.org', 'c@example.org'], rest: [],
    })
    // one already there is not added again; angle brackets from a mail program are dropped
    expect(parseEmails('<a@example.org> A@example.org d@example.org', ['a@example.org'])).toEqual({ emails: ['d@example.org'], rest: [] })
    expect(parseEmails('nobody a@b js@example.org')).toEqual({ emails: ['js@example.org'], rest: ['nobody', 'a@b'] })
    expect(parseEmails('   ')).toEqual({ emails: [], rest: [] })
  })
})

describe('the comments made in a reply’s Google Doc', () => {
  const row = (id: string, also: string[] = []): ReplyRow => ({ id, also, page: '3', section: 'Results', now: '-' })
  const thread = (id: string, fields: Partial<ReplyThread> = {}): ReplyThread => ({
    id, author: 'Jane Doe', mine: false, content: 'Why?', created: '2026-11-09T14:05:00Z', resolved: false, quoted: null, about: null, replies: [], ...fields,
  })
  const rows = [row('JD2.01'), row('JD2.02', ['JD2.07']), row('JD2.03')]

  it('puts each under its row, open ones first, and keeps apart those about no row', () => {
    const placed = placeThreads(
      [
        thread('a', { about: 'JD2.02', resolved: true }),
        thread('b', { about: 'JD2.02' }),
        thread('c'),
        thread('d', { about: 'JD2.09' }), // a row the table no longer has
        thread('e', { about: 'JD2.03' }),
        thread('f', { about: 'JD2.02' }),
      ],
      rows,
    )
    expect(Object.fromEntries(Object.entries(placed.byRow).map(([id, list]) => [id, list.map((t) => t.id)]))).toEqual({
      'JD2.02': ['b', 'f', 'a'],
      'JD2.03': ['e'],
    })
    expect(placed.loose.map((t) => t.id)).toEqual(['c', 'd'])
  })

  it('counts those still open, by row in the table’s order', () => {
    const threads = [thread('a', { about: 'JD2.03' }), thread('b', { about: 'JD2.01' }), thread('c', { about: 'JD2.01', resolved: true }), thread('d'), thread('e', { resolved: true })]
    expect(openThreads(threads, rows)).toEqual({ count: 3, rows: ['JD2.01', 'JD2.03'], loose: 1 })
    expect(openThreads([thread('c', { resolved: true })], rows)).toEqual({ count: 0, rows: [], loose: 0 })
  })

  it('leaves out of a comment’s words the row ID the app put before them', () => {
    expect(said(thread('a', { about: 'JD2.02', content: 'JD2.02: Shall I cite it here?' }))).toBe('Shall I cite it here?')
    // a reader's own words stay as they are, and so does a comment that only mentions an ID
    expect(said(thread('a', { about: 'JD2.02', content: 'See JD2.02: it says the same.' }))).toBe('See JD2.02: it says the same.')
    expect(said(thread('a', { about: null, content: 'JD2.02: not placed' }))).toBe('JD2.02: not placed')
  })

  it('shows the words a comment was made on, unless they are only the row’s ID', () => {
    expect(quotedWords(thread('a', { about: 'JD2.02', quoted: 'JD2.02' }))).toBeNull()
    expect(quotedWords(thread('a', { about: 'JD2.02', quoted: ' we softened the claim ' }))).toBe('we softened the claim')
    expect(quotedWords(thread('a'))).toBeNull()
  })

  it('names who wrote something', () => {
    expect([byWhom({ author: 'Lead Author', mine: true }), byWhom({ author: 'Jane Doe', mine: false }), byWhom({ author: '', mine: false })]).toEqual(['You', 'Jane Doe', 'Someone'])
  })
})

describe('the chat with Claude, built from its events', () => {
  const run = (events: ChatEvent[], from: ChatState = EMPTY_CHAT): ChatState => events.reduce(applyEvent, from)
  const kinds = (state: ChatState): string[] => state.items.map((item) => item.kind)
  const toolAsk = (toolId: string, tool = 'Edit') => ({ kind: 'tool' as const, tool, toolId, title: null, input: {}, canAlways: true, edits: [] })

  it('shows words as they stream in, then the finished message in their place', () => {
    let state = run([{ type: 'delta', text: 'Recovery ' }, { type: 'delta', text: 'rose' }])
    expect(state.items).toEqual([{ kind: 'assistant', id: 'i1', text: 'Recovery rose', streaming: true }])
    state = run([{ type: 'assistant', id: 'u1', blocks: [{ kind: 'text', text: 'Recovery rose.' }] }], state)
    expect(state.items).toEqual([{ kind: 'assistant', id: 'i1', text: 'Recovery rose.', streaming: false }])
    // a message that did not stream is shown whole
    state = run([{ type: 'assistant', id: 'u2', blocks: [{ kind: 'text', text: 'Second.' }] }], state)
    expect(state.items.map((item) => (item.kind === 'assistant' ? item.text : ''))).toEqual(['Recovery rose.', 'Second.'])
  })

  it('follows a tool call from its start to what it gave back', () => {
    let state = run([
      { type: 'delta', text: 'Looking' },
      { type: 'assistant', id: 'u1', blocks: [{ kind: 'tool', id: 't1', name: 'Read', input: { file_path: '/p/sections/_intro.qmd' } }] },
      { type: 'assistant', id: 'u1', blocks: [{ kind: 'tool', id: 't2', name: 'Bash', input: { command: 'git status' } }] },
    ])
    // the words before the call are finished; two calls can run side by side
    expect(state.items.map((item) => (item.kind === 'assistant' ? item.streaming : item.kind === 'tool' ? item.state : null))).toEqual([false, 'running', 'running'])
    state = run([{ type: 'tool-result', toolId: 't1', ok: true, text: 'the file' }, { type: 'tool-result', toolId: 't2', ok: false, text: 'not a repository' }], state)
    expect(state.items.slice(1)).toMatchObject([{ state: 'done', result: 'the file' }, { state: 'failed', result: 'not a repository' }])
    // the same call told twice is one line
    expect(run([{ type: 'assistant', id: 'u1', blocks: [{ kind: 'tool', id: 't1', name: 'Read', input: {} }] }], state).items).toHaveLength(3)
  })

  it('keeps what Claude asked, how it was answered, and puts the call it is about before it', () => {
    let state = run([{ type: 'ask', id: '1', ask: toolAsk('t9') }])
    expect(state.items).toMatchObject([{ kind: 'ask', id: 'ask1', state: 'waiting' }])
    // the call arrives after the say it is waiting on: it reads first
    state = run([{ type: 'assistant', id: 'u1', blocks: [{ kind: 'tool', id: 't9', name: 'Edit', input: {} }] }], state)
    expect(kinds(state)).toEqual(['tool', 'ask'])
    expect(answered(state, 'ask1', 'allowed', 'Accepted').items[1]).toMatchObject({ state: 'allowed', said: 'Accepted' })
    expect(answered(state, 'ask1', 'denied', 'Rejected: no').items[1]).toMatchObject({ state: 'denied', said: 'Rejected: no' })
    // withdrawn by the session, or left waiting when the turn or the chat ends
    expect(run([{ type: 'ask-closed', id: '1' }], state).items[1]).toMatchObject({ state: 'withdrawn' })
    expect(run([{ type: 'result', ok: true, costUsd: 0.1, seconds: 2 }], state).items[1]).toMatchObject({ state: 'withdrawn' })
    expect(run([{ type: 'phase', phase: 'off' }], state).items).toMatchObject([{ state: 'done' }, { state: 'withdrawn' }])
    // an answer already given is not undone by the turn ending
    expect(run([{ type: 'result', ok: true, costUsd: 0.1, seconds: 2 }], answered(state, 'ask1', 'allowed', 'Accepted')).items[1]).toMatchObject({ state: 'allowed' })
  })

  it('counts the cost as the running total, and what the last turn added', () => {
    let state = run([{ type: 'result', ok: true, costUsd: 0.25, seconds: 3 }])
    expect([state.costUsd, state.turnUsd]).toEqual([0.25, 0.25])
    state = run([{ type: 'result', ok: true, costUsd: 0.4, seconds: 3 }], state)
    expect(state.costUsd).toBe(0.4)
    expect(state.turnUsd).toBeCloseTo(0.15)
    expect([money(0), money(0.004), money(0.4), money(12.345)]).toEqual(['$0.00', '<$0.01', '$0.40', '$12.35'])
  })

  it('says why a turn or the chat ended badly, and that a stop was a stop', () => {
    expect(run([{ type: 'result', ok: false, costUsd: 0, seconds: 1, error: 'overloaded' }]).items).toMatchObject([{ kind: 'note', tone: 'error', text: 'overloaded' }])
    expect(run([{ type: 'result', ok: true, costUsd: 0, seconds: 1, stopped: true }]).items).toMatchObject([{ kind: 'note', tone: 'info', text: 'Stopped.' }])
    const ended = run([{ type: 'delta', text: 'half a sen' }, { type: 'phase', phase: 'off', error: 'the process stopped' }])
    expect(ended.phase).toBe('off')
    expect(ended.items).toMatchObject([{ kind: 'assistant', streaming: false }, { kind: 'note', tone: 'error', text: 'the process stopped' }])
    // the same failure again is said once, under what was last said
    const again = run([{ type: 'phase', phase: 'off', error: 'the process stopped' }], addUser(ended, 'hello?', null, false))
    expect(kinds(again)).toEqual(['assistant', 'user', 'note'])
  })

  it('shows a message that waits its turn as waiting until its turn begins', () => {
    let state = addUser(addUser(EMPTY_CHAT, 'first', '_intro.qmd:4', false), 'second', null, true)
    expect(state.items).toMatchObject([{ text: 'first', context: '_intro.qmd:4', waiting: false }, { text: 'second', waiting: true }])
    state = run([{ type: 'phase', phase: 'idle' }, { type: 'phase', phase: 'running' }], state)
    expect(state.items[1]).toMatchObject({ waiting: false })
  })

  it('takes what the session says about itself', () => {
    const state = run([
      { type: 'init', sessionId: 's1', model: 'claude-opus-5-5', skills: ['scriptorium:review-walk'], plugins: ['scriptorium'] },
    ])
    expect([state.sessionId, state.model, state.skills, state.plugins]).toEqual(['s1', 'claude-opus-5-5', ['scriptorium:review-walk'], ['scriptorium']])
  })

  it('puts an earlier chat above the one that goes on', () => {
    const state = withPast(EMPTY_CHAT, [{ role: 'user', text: 'before' }, { role: 'assistant', text: 'answer' }])
    expect(state.items).toMatchObject([{ kind: 'user', text: 'before' }, { kind: 'assistant', text: 'answer', streaming: false }, { kind: 'note', text: 'The chat goes on from here.' }])
    expect(withPast(EMPTY_CHAT, []).items).toEqual([])
  })

  it('sends what is open along with a message, in a block of its own', () => {
    const context = { file: 'sections/_methods.qmd', line: 150, selection: 'We set $m_c=1$', comment: 'JD2.42' }
    expect(contextLabel(context)).toBe('_methods.qmd:150 · selection · JD2.42')
    expect(withContext('Why 1?', context)).toBe(
      'Why 1?\n\n<scriptorium-context>\nfile: sections/_methods.qmd\nline: 150\nselection: "We set $m_c=1$"\ncomment: JD2.42\n</scriptorium-context>',
    )
    const none = { file: null, line: null, selection: null, comment: null }
    expect(contextLabel(none)).toBeNull()
    expect(withContext('Hello', none)).toBe('Hello')
    expect(withContext('Hello', null)).toBe('Hello')
    expect(withContext('x', { ...none, selection: 'a'.repeat(3000) }).length).toBeLessThan(2200)
  })

  it('names a tool call by what it is about', () => {
    expect(toolSummary('Bash', { command: 'git status\nsecond line' })).toBe('git status')
    expect(toolSummary('Edit', { file_path: '/p/sections/_intro.qmd' })).toBe('_intro.qmd')
    expect(toolSummary('Grep', { pattern: 'recovery' })).toBe('recovery')
    expect(toolSummary('Skill', { skill: 'scriptorium:review-walk' })).toBe('scriptorium:review-walk')
    expect(toolSummary('mcp__app__open_location', { file: 'sections/_results.qmd', line: 4 })).toBe('_results.qmd:4')
    expect(toolSummary('Unknown', { anything: 1 })).toBe('')
    expect(toolName('mcp__app__open_location')).toBe('Showed')
    expect(toolName('mcp__zotero__search')).toBe('zotero: search')
    expect(toolName('Read')).toBe('Read')
  })
})

describe('what an edit changes', () => {
  const text = (lines: { kind: string; text: string }[]): string[] => lines.map((l) => (l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : ' ') + l.text)

  it('shows a rewritten sentence as one line out and one in, with the changed words marked', () => {
    const before = 'One.\nTwo.\nThe advantage held on every library in the panel.\nFour.\nFive.\nSix.'
    const [hunk] = diffLines(before, before.replace('every library', 'all six libraries'))
    expect(text(hunk.lines)).toEqual([
      ' One.', ' Two.', '-The advantage held on every library in the panel.', '+The advantage held on all six libraries in the panel.', ' Four.', ' Five.',
    ])
    expect(hunk.lines.map((l) => l.no)).toEqual([1, 2, 3, 3, 4, 5])
    expect(hunk.lines[2].pieces?.filter((p) => p.changed).map((p) => p.text)).toEqual(['every', 'library'])
    expect(hunk.lines[3].pieces?.filter((p) => p.changed).map((p) => p.text)).toEqual(['all', 'six', 'libraries'])
    expect(diffCount([hunk])).toEqual({ added: 1, removed: 1 })
  })

  it('keeps changes that are far apart in hunks of their own', () => {
    const lines = Array.from({ length: 30 }, (_, i) => `Sentence ${i + 1}.`)
    const after = [...lines]
    after[2] = 'Changed three.'
    after.splice(20, 1) // the 21st goes
    after.push('A new last sentence.')
    const hunks = diffLines(lines.join('\n'), after.join('\n'))
    expect(hunks).toHaveLength(3)
    expect(text(hunks[0].lines)).toEqual([' Sentence 1.', ' Sentence 2.', '-Sentence 3.', '+Changed three.', ' Sentence 4.', ' Sentence 5.'])
    expect(text(hunks[1].lines)).toEqual([' Sentence 19.', ' Sentence 20.', '-Sentence 21.', ' Sentence 22.', ' Sentence 23.'])
    expect(text(hunks[2].lines)).toEqual([' Sentence 29.', ' Sentence 30.', '+A new last sentence.'])
    expect(diffCount(hunks)).toEqual({ added: 2, removed: 2 })
  })

  it('copes with a new file, an emptied one, and no change at all', () => {
    expect(text(diffLines('', 'A.\nB.')[0].lines)).toEqual(['-', '+A.', '+B.'])
    expect(diffCount(diffLines('A.\nB.', 'A.'))).toEqual({ added: 0, removed: 1 })
    expect(diffLines('Same.\nText.', 'Same.\nText.')).toEqual([])
  })

  it('marks only the words that differ', () => {
    const [was, is] = diffWords('We set m to 1 until the warmup ends.', 'We set m to 2 until warmup ends.')
    expect(was.filter((p) => p.changed).map((p) => p.text)).toEqual(['1', 'the'])
    expect(is.filter((p) => p.changed).map((p) => p.text)).toEqual(['2'])
    expect(was.map((p) => p.text).join('')).toBe('We set m to 1 until the warmup ends.')
  })
})

describe('Markdown in a reply', () => {
  it('splits a reply into its blocks', () => {
    const reply = ['# Heading', '', 'A paragraph', 'on two lines.', '', '- one', '- two', '  wrapped', '', '1. first', '2. second', '', '```python', 'x = 1', '', '# not a heading', '```', '', '> quoted', '', '| a | b |', '|---|---|', '| 1 | 2 |', '', '---'].join('\n')
    expect(blocks(reply)).toEqual([
      { kind: 'heading', level: 1, text: 'Heading' },
      { kind: 'para', text: 'A paragraph\non two lines.' },
      { kind: 'list', ordered: false, items: ['one', 'two wrapped'] },
      { kind: 'list', ordered: true, items: ['first', 'second'] },
      { kind: 'code', lang: 'python', text: 'x = 1\n\n# not a heading' },
      { kind: 'quote', text: 'quoted' },
      { kind: 'table', head: ['a', 'b'], rows: [['1', '2']] },
      { kind: 'rule' },
    ])
  })

  it('shows code that is still streaming in as code', () => {
    expect(blocks('Here:\n\n```\nhalf a bl')).toEqual([{ kind: 'para', text: 'Here:' }, { kind: 'code', lang: '', text: 'half a bl' }])
  })
})

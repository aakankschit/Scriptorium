import { describe, expect, it, vi } from 'vitest'
import { headings, headingTitle } from '../src/renderer/src/lib/outline'
import { describeDiff, describeReply, needsSignIn, parseEmails, plain, summarize, when } from '../src/renderer/src/lib/replyStatus'
import { SyncQueue } from '../src/renderer/src/lib/syncQueue'
import type { GoogleStatus, ReplyRound, ReviewComment } from '../src/shared/types'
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
    comment('WJ1.01', 'a.qmd', 30),
    comment('WJ1.02', 'a.qmd', 4),
    comment('WJ1.03', 'b.qmd', 9, { status: 'applied', open: false }),
    comment('DM2.04', 'a.qmd', 4),
    comment('DM2.05', 'gone.qmd', 2),
  ]
  const texts = { 'a.qmd': '', 'b.qmd': '' }
  const open = { round: null, status: 'open' as const }
  const all = { round: null, status: 'all' as const }
  const ids = (list: { comment: ReviewComment }[]): string[] => list.map((p) => p.comment.id)

  it('lists a file\'s comments from the top down, the earlier comment first on a shared line', () => {
    expect(ids(commentsIn({ comments, places: {}, commentFilter: open }, 'a.qmd'))).toEqual(['WJ1.02', 'DM2.04', 'WJ1.01'])
    expect(commentsIn({ comments, places: {}, commentFilter: open }, null)).toEqual([])
  })

  it('goes by where the sentence is now, not where the ledger last had it', () => {
    const places = { 'WJ1.01': { file: 'b.qmd', line: 2, state: 'moved' as const }, 'WJ1.02': { file: 'a.qmd', line: 50, state: 'edited' as const } }
    expect(ids(commentsIn({ comments, places, commentFilter: open }, 'a.qmd'))).toEqual(['DM2.04', 'WJ1.02'])
    expect(ids(commentsIn({ comments, places, commentFilter: all }, 'b.qmd'))).toEqual(['WJ1.01', 'WJ1.03'])
  })

  it('filters by round and by whether a comment is closed', () => {
    expect(ids(commentsIn({ comments, places: {}, commentFilter: open }, 'b.qmd'))).toEqual([])
    expect(ids(commentsIn({ comments, places: {}, commentFilter: all }, 'b.qmd'))).toEqual(['WJ1.03'])
    expect(ids(commentsIn({ comments, places: {}, commentFilter: { round: 'DM2', status: 'open' } }, 'a.qmd'))).toEqual(['DM2.04'])
  })

  it('lists comments on text that is gone apart: with their file, or with every file when theirs is gone too', () => {
    const places = {
      'WJ1.02': { file: 'a.qmd', line: 4, state: 'gone' as const },
      'DM2.05': { file: 'gone.qmd', line: 2, state: 'gone' as const },
    }
    const state = { comments, places, commentFilter: open, texts }
    expect(ids(commentsIn(state, 'a.qmd'))).toEqual(['DM2.04', 'WJ1.01'])
    expect(removedFrom(state, 'a.qmd').map((c) => c.id)).toEqual(['WJ1.02', 'DM2.05'])
    expect(removedFrom(state, 'b.qmd').map((c) => c.id)).toEqual(['DM2.05'])
    expect(removedFrom(state, null)).toEqual([])
  })

  it('knows a ledger file by its path', () => {
    expect(isLedgerFile('reviews/2026-10-02_jespers/comments.json', 'reviews')).toBe(true)
    expect(isLedgerFile('reviews/2026-10-02_jespers/comments.md', 'reviews')).toBe(false)
    expect(isLedgerFile('reviews/sends.json', 'reviews')).toBe(false)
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
    queue.request('DM2')
    await vi.advanceTimersByTimeAsync(600)
    queue.request('DM2') // another answer: the wait starts again
    await vi.advanceTimersByTimeAsync(600)
    expect(started).toEqual([])
    expect(queue.phase('DM2')).toBe('waiting')
    await vi.advanceTimersByTimeAsync(400)
    expect(started).toEqual(['DM2'])
    expect(queue.phase('DM2')).toBe('running')
    await end('DM2')
    expect(queue.phase('DM2')).toBe('idle')
    expect(phases).toEqual(['DM2:waiting', 'DM2:waiting', 'DM2:running', 'DM2:idle'])
    vi.useRealTimers()
  })

  it('never runs a key twice at once: a request during a run is one more run after it', async () => {
    const { queue, started, end } = setup()
    queue.now('DM2')
    await vi.advanceTimersByTimeAsync(0)
    queue.request('DM2')
    queue.request('DM2')
    await vi.advanceTimersByTimeAsync(5000)
    expect(started).toEqual(['DM2'])
    await end('DM2')
    expect(queue.phase('DM2')).toBe('waiting')
    await vi.advanceTimersByTimeAsync(1000)
    expect(started).toEqual(['DM2', 'DM2'])
    await end('DM2')
    await vi.advanceTimersByTimeAsync(5000)
    expect(started).toEqual(['DM2', 'DM2'])
    vi.useRealTimers()
  })

  it('keeps rounds apart, and a wait can be given up', async () => {
    const { queue, started, end } = setup()
    queue.request('DM2')
    queue.request('WJ3', 200)
    queue.cancel('DM2')
    await vi.advanceTimersByTimeAsync(2000)
    expect(started).toEqual(['WJ3'])
    expect(queue.phase('DM2')).toBe('idle')
    queue.request('DM2', 60_000) // a retry far off
    queue.now('DM2') // asked for now: it does not wait for the retry
    await vi.advanceTimersByTimeAsync(0)
    expect(started).toEqual(['WJ3', 'DM2'])
    await end('WJ3')
    await end('DM2')
    queue.request('DM2')
    queue.clear()
    await vi.advanceTimersByTimeAsync(5000)
    expect(started).toEqual(['WJ3', 'DM2'])
    vi.useRealTimers()
  })

  it('goes on after a job that throws', async () => {
    vi.useFakeTimers()
    let runs = 0
    const queue = new SyncQueue(async () => {
      runs++
      if (runs === 1) throw new Error('lost')
    }, 100)
    queue.now('DM2')
    await vi.advanceTimersByTimeAsync(0)
    expect(queue.phase('DM2')).toBe('idle')
    queue.now('DM2')
    await vi.advanceTimersByTimeAsync(0)
    expect(runs).toBe(2)
    vi.useRealTimers()
  })
})

describe('how a reply is described', () => {
  const round = (fields: Partial<ReplyRound> = {}): ReplyRound => ({
    prefix: 'DM2', reviewer: 'David L. Mobley', initials: 'DM', doc: { id: 'f1', url: 'https://docs.google.com/document/d/f1/edit' },
    diff: null, base: '71659af615', published: '2026-11-09T14:05:00', stale: false, shared: [], total: 66, unanswered: [], open: [], ...fields,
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
      text: 'No diff can be built: DM2 does not record which version the reviewer read.', action: null, warn: false,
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
    expect(summarize([line('WJ3', 'ok'), line('DM2', 'failed'), line('XY1', 'busy')])?.prefix).toBe('DM2')
    expect(summarize([line('WJ3', 'ok'), line('DM2', 'busy')])?.prefix).toBe('DM2')
    expect(summarize([line('WJ3', 'ok'), line('DM2', 'ok')])?.prefix).toBe('WJ3')
    expect(summarize([])).toBeNull()
  })

  it('says a time today by the clock, and another day with its date', () => {
    expect(when('2026-11-09T09:30:00', now)).toMatch(/^9:30\s?AM$/)
    expect(when('2026-11-08T09:30:00', now)).toMatch(/^Nov 8, 9:30\s?AM$/)
    expect(when(null, now)).toBe('')
    expect(when('not a date', now)).toBe('')
  })

  it('turns a backend message into a sentence', () => {
    expect(plain("Error invoking remote method 'backend:try': RpcFailure: error: there is no Google Doc for DM2 yet")).toBe(
      'there is no Google Doc for DM2 yet',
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
    expect(parseEmails('nobody a@b wj@example.org')).toEqual({ emails: ['wj@example.org'], rest: ['nobody', 'a@b'] })
    expect(parseEmails('   ')).toEqual({ emails: [], rest: [] })
  })
})

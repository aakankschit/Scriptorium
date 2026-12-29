import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { GitHubPeople, ReviewComment, SubmitPreview } from '../src/shared/types'
import {
  assignedTo,
  assistantMayRead,
  contextComment,
  canCreate,
  CLOSED_STATUSES,
  disagrees,
  heldKind,
  heldWords,
  signOutBlocked,
  signOutNote,
  issueCount,
  noAssigningNote,
  notAssigned,
  passageOf,
  personName,
  placeDraft,
  postPlan,
  postWords,
  REFRESH_EVERY_MS,
  refreshDue,
  templateText,
} from '../src/renderer/src/lib/issues'
import { draftMessage, fixMessage, messageFor } from '../src/renderer/src/lib/assistants'
import { withContext } from '../src/renderer/src/lib/transcript'
import { commentsIn } from '../src/renderer/src/lib/comments'
import { passesFilter } from '../src/renderer/src/store'

const TEXT = 'First line of the paper.\nThompson sampling searches over reagents.\nIt is fast.\n\nLast paragraph here.\n'

describe('optional comment templates', () => {
  it('omits unfilled fields and preserves the original freeform comment', () => {
    expect(templateText('free', ' Please check. ', '')).toBe('Please check.')
    expect(templateText('clarify', 'Which protocol?', ' ')).toBe('Question — Which protocol?')
    expect(templateText('revision', ' ', ' ')).toBe('')
    expect(templateText('evidence', 'Effect size', 'Table 2')).toBe('Claim to support — Effect size\n\nSuggested source or evidence — Table 2')
  })
})

describe('a draft from a selection', () => {
  const at = (needle: string): [number, number] => [TEXT.indexOf(needle), TEXT.indexOf(needle) + needle.length]

  it('takes the words, their line, and the whole line as it reads', () => {
    const [from, to] = at('sampling searches')
    expect(passageOf(TEXT, from, to)).toEqual({
      line: 2,
      end_line: 2,
      quote: 'sampling searches',
      context: 'Thompson sampling searches over reagents.',
    })
  })

  it('runs over lines when the selection does, with every line it touches as context', () => {
    const [from, to] = at('reagents.\nIt is fast')
    expect(passageOf(TEXT, from, to)).toMatchObject({
      line: 2,
      end_line: 3,
      quote: 'reagents.\nIt is fast',
      context: 'Thompson sampling searches over reagents.\nIt is fast.',
    })
  })

  it('counts a whole line selected up to the start of the next one as that one line', () => {
    const from = TEXT.indexOf('Thompson')
    const to = TEXT.indexOf('It is fast') // the end of line 2 is the start of line 3
    expect(passageOf(TEXT, from, to)).toMatchObject({ line: 2, end_line: 2, quote: 'Thompson sampling searches over reagents.' })
  })

  it('leaves blanks at either end out, and a selection from the end to the start the same as the other way', () => {
    const [from, to] = at(' fast.\n')
    expect(passageOf(TEXT, to, from)?.quote).toBe('fast.')
    expect(passageOf(TEXT, 0, 5)).toMatchObject({ line: 1, quote: 'First' })
  })

  it('is nothing when only blanks are selected', () => {
    expect(passageOf(TEXT, TEXT.indexOf('fast.') + 5, TEXT.indexOf('Last'))).toBeNull()
    expect(passageOf(TEXT, 3, 3)).toBeNull()
  })

  it('gets the first line of the file', () => {
    expect(passageOf(TEXT, 0, 24)).toMatchObject({ line: 1, end_line: 1, context: 'First line of the paper.' })
  })

  it('drops the carriage return of a Windows line', () => {
    expect(passageOf('one\r\ntwo words\r\n', 5, 8)).toMatchObject({ line: 2, context: 'two words', quote: 'two' })
  })
})

describe('where a draft is after the text changed', () => {
  const draft = { line: 2, quote: 'sampling searches', context: 'Thompson sampling searches over reagents.' }

  it('stays where it was while the words are there', () => {
    expect(placeDraft(draft, TEXT)).toEqual({ line: 2, state: 'same' })
  })

  it('moves with its words when lines are added above', () => {
    expect(placeDraft(draft, 'new\nnew\n' + TEXT)).toEqual({ line: 4, state: 'moved' })
  })

  it('takes the nearest of the same words', () => {
    const twice = 'sampling searches\n\n\n\nx\nThompson sampling searches over reagents.\n'
    expect(placeDraft({ ...draft, line: 6 }, twice).line).toBe(6)
  })

  it('is gone when the words are not in the text any more', () => {
    expect(placeDraft(draft, 'Something else entirely.\n')).toEqual({ line: 2, state: 'gone' })
  })

  it('stays put when the text is not known', () => {
    expect(placeDraft(draft, undefined)).toEqual({ line: 2, state: 'same' })
  })
})

const preview = (over: Partial<SubmitPreview> = {}): SubmitPreview => ({
  confirmation: 'preview',
  author: 'jsmith',
  slug: 'jsmith/paper',
  url: 'https://github.com/jsmith/paper',
  private: true,
  visibility: 'private',
  has_issues: true,
  can_push: true,
  count: 2,
  people: [],
  unassignable: [],
  unlinked: 0,
  problems: [],
  ...over,
})

describe('whether Create n issues is on', () => {
  it('is on for a private repository with something ticked', () => {
    expect(canCreate(preview(), 2, false)).toBe(true)
  })
  it('stays off on a public repository until the box is ticked', () => {
    expect(canCreate(preview({ private: false, visibility: 'public' }), 2, false)).toBe(false)
    expect(canCreate(preview({ private: false, visibility: 'public' }), 2, true)).toBe(true)
  })
  it('is off with a problem, with nothing ticked, and before the backend has answered', () => {
    expect(canCreate(preview({ problems: ['Issues are turned off.'] }), 2, true)).toBe(false)
    expect(canCreate(preview(), 0, true)).toBe(false)
    expect(canCreate(null, 2, true)).toBe(false)
    expect(canCreate(preview({ count: 0 }), 2, true)).toBe(false)
  })
  it('counts in words', () => {
    expect(issueCount(1)).toBe('1 issue')
    expect(issueCount(2)).toBe('2 issues')
  })
})

describe('whether a status change is posted, asked about, or nothing', () => {
  const statuses = ['open', 'applied', 'partial', 'answered', 'declined', 'deferred', 'duplicate', 'noted']
  it('knows which statuses close', () => {
    expect([...CLOSED_STATUSES].sort()).toEqual(['answered', 'applied', 'declined', 'duplicate', 'noted'])
  })
  for (const status of statuses) {
    for (const state of ['open', 'closed'] as const) {
      for (const always of [false, true]) {
        const closes = CLOSED_STATUSES.includes(status)
        const agrees = state === 'open' ? !closes : closes
        const want = agrees ? 'none' : always ? 'post' : 'ask'
        it(`${status} on an ${state} issue${always ? ' when told to post from now on' : ''}: ${want}`, () => {
          expect(postPlan(status, state, always)).toBe(want)
          expect(disagrees(status, state)).toBe(!agrees)
        })
      }
    }
  }
  it('says what would be posted', () => {
    expect(postWords('applied', 'open', 'Done.')).toEqual(['your response, as a reply on the issue', 'closing the issue'])
    expect(postWords('applied', 'open', '  ')).toEqual(['closing the issue'])
    expect(postWords('declined', 'open', null)).toEqual(['closing the issue as not planned'])
    expect(postWords('open', 'closed', 'x')).toEqual(['opening the issue again'])
  })
})

const issueComment = (assignees: string[], over: Partial<ReviewComment> = {}): ReviewComment =>
  ({
    id: 'ISSUE.1',
    seq: 1,
    round: 'ISSUE',
    open: true,
    status: 'open',
    where: { file: 'a.qmd', line: 1, state: 'ok' },
    issue: { number: 1, url: '', state: 'open', state_reason: null, author: 'jdoe', assignees, pending: null, pending_why: null, trusted: true, edited: false },
    ...over,
  }) as unknown as ReviewComment

describe('the Assigned to me filter', () => {
  const mine = issueComment(['jsmith'])
  const theirs = issueComment(['jdoe'], { id: 'ISSUE.2', seq: 2 })
  const nobody = issueComment([], { id: 'ISSUE.3', seq: 3 })
  const other = { ...issueComment([]), id: 'JS1.01', issue: null } as ReviewComment
  const filter = { round: null, status: 'open' as const, assignee: 'jsmith' }

  it('keeps what is assigned to the login, in any letter case', () => {
    expect(assignedTo(mine, 'JSmith')).toBe(true)
    expect(assignedTo(theirs, 'jsmith')).toBe(false)
    expect(assignedTo(other, 'jsmith')).toBe(false)
    expect(assignedTo(mine, null)).toBe(false)
  })
  it('filters the cards', () => {
    const state = { comments: [mine, theirs, nobody, other], places: {}, commentFilter: filter }
    expect(commentsIn(state, 'a.qmd').map((p) => p.comment.id)).toEqual(['ISSUE.1'])
    expect(commentsIn({ ...state, commentFilter: { ...filter, assignee: null } }, 'a.qmd')).toHaveLength(4)
    expect(commentsIn({ ...state, commentFilter: { round: null, status: 'open' } }, 'a.qmd')).toHaveLength(4)
  })
  it('keeps a closed comment in view while its change has not reached GitHub', () => {
    const held = issueComment(['jsmith'], { open: false, issue: { ...mine.issue!, pending: 'held' } })
    expect(passesFilter(held, { round: null, status: 'open' })).toBe(true)
    expect(passesFilter({ ...mine, open: false }, { round: null, status: 'open' })).toBe(false)
  })
  it('combines with the status and the round', () => {
    expect(passesFilter({ ...mine, open: false }, filter)).toBe(false)
    expect(passesFilter({ ...mine, open: false }, { ...filter, status: 'all' })).toBe(true)
    expect(passesFilter(mine, { ...filter, round: 'JS1' })).toBe(false)
  })
})

describe('refreshing the issues', () => {
  const now = 10_000_000
  it('always happens when the paper opens or the person asks, unless it is under way', () => {
    expect(refreshDue(now, now - 1000, false, 'open')).toBe(true)
    expect(refreshDue(now, now - 1000, false, 'asked')).toBe(true)
    expect(refreshDue(now, now - 1000, true, 'asked')).toBe(false)
    expect(refreshDue(now, null, true, 'open')).toBe(false)
  })
  it('happens on regaining focus after the refresh cooldown', () => {
    expect(refreshDue(now, null, false, 'focus')).toBe(true)
    expect(refreshDue(now, now - REFRESH_EVERY_MS + 1, false, 'focus')).toBe(false)
    expect(refreshDue(now, now - REFRESH_EVERY_MS, false, 'focus')).toBe(true)
    expect(refreshDue(now, now - 1000, true, 'focus')).toBe(false)
  })
})

describe('a person as a name or as a login', () => {
  const people: GitHubPeople = {
    me: 'jsmith',
    assignable: [
      { login: 'jsmith', name: null },
      { login: 'jdoe', name: null },
      { login: 'mgarcia', name: 'Maria G.' },
    ],
    coauthors: [
      { initials: 'JD', name: 'Jane Doe', email: null, github: 'jdoe' },
      { initials: 'JS', name: 'John Smith', email: null, github: null },
    ],
  }
  it('is the coauthor’s name when a login is linked', () => {
    expect(personName('jdoe', people)).toBe('Jane Doe')
    expect(personName('JDOE', people)).toBe('Jane Doe')
  })
  it('is the name GitHub gave when there is one, else the login', () => {
    expect(personName('mgarcia', people)).toBe('Maria G.')
    expect(personName('jsmith', people)).toBe('jsmith')
    expect(personName('stranger', people)).toBe('stranger')
    expect(personName('jdoe', null)).toBe('jdoe')
  })
})


describe('sending a saved change after ledger.set', () => {
  const comment = (pending: 'held' | 'retry' | null) => ({ id: 'ISSUE.1', issue: { pending } }) as never

  it('pushes only when the person said to post and the change is waiting to retry', async () => {
    const { needsPush } = await import('../src/renderer/src/lib/issues')
    expect(needsPush(comment('retry'), true)).toBe(true)
    expect(needsPush(comment('retry'), false)).toBe(false)
    expect(needsPush(comment('retry'), undefined)).toBe(false)
    expect(needsPush(comment('held'), true)).toBe(false)
    expect(needsPush(comment(null), true)).toBe(false)
  })

  it('sets, pushes, then puts the returned comment in the store', async () => {
    const { pushInBackground } = await import('../src/renderer/src/lib/issues')
    const order: string[] = []
    const done = { id: 'ISSUE.1', issue: { pending: null } } as never
    await pushInBackground('ISSUE.1', new Set(), async () => (order.push('push'), done), (c) => order.push('put:' + (c as { id: string }).id), () => order.push('failed'))
    expect(order).toEqual(['push', 'put:ISSUE.1'])
  })

  it('a failure leaves the comment as it was and says why; the id is free again', async () => {
    const { pushInBackground } = await import('../src/renderer/src/lib/issues')
    const busy = new Set<string>()
    const put = vi.fn()
    const failed = vi.fn()
    await pushInBackground('ISSUE.1', busy, async () => { throw new Error('offline') }, put, failed)
    expect(put).not.toHaveBeenCalled()
    expect(failed).toHaveBeenCalledTimes(1)
    expect(busy.size).toBe(0)
  })

  it('does not push twice for one id while one is under way', async () => {
    const { pushInBackground } = await import('../src/renderer/src/lib/issues')
    const busy = new Set<string>()
    let release: () => void = () => {}
    const push = vi.fn(() => new Promise<never>((resolve) => { release = () => resolve({ id: 'ISSUE.1' } as never) }))
    const first = pushInBackground('ISSUE.1', busy, push, () => {}, () => {})
    expect(await pushInBackground('ISSUE.1', busy, push, () => {}, () => {})).toBe(false)
    expect(busy.has('ISSUE.1')).toBe(true)
    release()
    await first
    expect(push).toHaveBeenCalledTimes(1)
  })
})


describe('what a held card is holding back', () => {
  const held = (status: string, state: 'open' | 'closed', response: string | null) => ({ status, response, issue: { state } }) as never

  it('is the response when the status already agrees with the issue and a response exists', () => {
    expect(heldKind(held('applied', 'closed', 'Done.'))).toBe('response')
    expect(heldKind(held('declined', 'closed', 'No, because.'))).toBe('response')
    expect(heldKind(held('open', 'open', 'A note.'))).toBe('response')
  })

  it('is the status change when the status disagrees with the issue', () => {
    expect(heldKind(held('applied', 'open', 'Done.'))).toBe('status')
    expect(heldKind(held('applied', 'open', null))).toBe('status')
    expect(heldKind(held('open', 'closed', 'Reopened.'))).toBe('status')
  })

  it('is the status change when the status agrees but there is no response to be missing', () => {
    expect(heldKind(held('applied', 'closed', ''))).toBe('status')
    expect(heldKind(held('applied', 'closed', '   '))).toBe('status')
  })

  it('says each in its own words', () => {
    expect(heldWords('response').long).toBe('Your response is not on GitHub yet.')
    expect(heldWords('status').long).toBe('This change is not on GitHub yet.')
    expect(heldWords('response').short).not.toBe(heldWords('status').short)
  })
})

describe('signing out', () => {
  it('is refused while a sign-in or a submit is under way', () => {
    expect(signOutBlocked('idle', null)).toBeNull()
    expect(signOutBlocked('idle', 'review')).toBeNull()
    expect(signOutBlocked('starting', null)).toMatch(/sign-in/)
    expect(signOutBlocked('waiting', null)).toMatch(/sign-in/)
    expect(signOutBlocked('idle', 'busy')).toMatch(/sent to GitHub/)
  })

  it('says nothing when nobody is signed in afterwards, and says so when another account shows', () => {
    expect(signOutNote('jsmith', { signed_in: false, login: null })).toBeNull()
    expect(signOutNote('jsmith', { signed_in: true, login: 'jdoe' })).toBe('Signed out @jsmith. GitHub had another account on this computer, so you are now signed in as @jdoe.')
    expect(signOutNote('jsmith', { signed_in: true, login: 'JSmith' })).toBe('Still signed in as @JSmith.')
    expect(signOutNote(null, { signed_in: true, login: 'jdoe' })).toMatch(/now signed in as @jdoe/)
  })
})


describe('what is given to an assistant', () => {
  const trusted = { id: 'ISSUE.1', issue: { trusted: true } } as never
  const stranger = { id: 'ISSUE.2', issue: { trusted: false } } as never
  const plain = { id: 'JS1.01', issue: null } as never

  it('may read comments from coauthors and every ordinary round, and not an issue from someone else', () => {
    expect(assistantMayRead(trusted)).toBe(true)
    expect(assistantMayRead(plain)).toBe(true)
    expect(assistantMayRead(stranger)).toBe(false)
    expect(assistantMayRead(null)).toBe(true)
  })

  it('builds the Fix and Draft messages for a trusted issue and for an ordinary comment', () => {
    for (const who of ['claude', 'chatgpt', 'gemini'] as const) {
      expect(messageFor('fix', who, trusted)).toBe(fixMessage(who, 'ISSUE.1'))
      expect(messageFor('fix', who, plain)).toBe(fixMessage(who, 'JS1.01'))
    }
    expect(messageFor('draft', 'claude', trusted)).toBe(draftMessage('ISSUE.1'))
  })

  it('builds no message at all for an issue from someone who is not a coauthor', () => {
    for (const who of ['claude', 'chatgpt', 'gemini'] as const) {
      expect(messageFor('fix', who, stranger)).toBeNull()
      expect(messageFor('draft', who, stranger)).toBeNull()
    }
  })

  it('leaves such a comment out of the context the chat attaches by itself, however it was selected', () => {
    const all = [trusted, stranger, plain]
    expect(contextComment('ISSUE.1', all)).toBe('ISSUE.1')
    expect(contextComment('JS1.01', all)).toBe('JS1.01')
    expect(contextComment('ISSUE.2', all)).toBeNull()
    expect(contextComment(null, all)).toBeNull()
    const sent = withContext('What do you think?', { file: 'a.qmd', line: 3, selection: null, comment: contextComment('ISSUE.2', all) })
    expect(sent).not.toContain('ISSUE.2')
    expect(sent).not.toContain('comment:')
  })

  it('puts only an ID into a message, never what is in an issue', () => {
    const body = { ...(trusted as object), comment: 'SECRET WORDS', replies: [{ author: 'x', text: 'SECRET REPLY' }] }
    const out = [messageFor('fix', 'claude', body as never), messageFor('fix', 'gemini', body as never), messageFor('draft', 'claude', body as never)].join('\n')
    expect(out).not.toContain('SECRET')
  })

  // the places a comment can reach an assistant must never read a reply or an issue's text: this fails if one is added
  it.each(['src/renderer/src/chat.ts', 'src/renderer/src/lib/assistants.ts', 'src/renderer/src/lib/transcript.ts'])('%s never reads replies, quotes or the text of a comment', (file) => {
    const code = readFileSync(path.join(__dirname, '..', file), 'utf8')
      .split('\n')
      .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
      .join('\n')
    expect(code).not.toMatch(/\.replies\b|\breplies\b/)
    expect(code).not.toMatch(/\.quote\b|\.suggestion\b|comment\??\.proposal\b|\bc\.proposal\b/)
    expect(code).not.toMatch(/comment\??\.comment\b|\.comment\?\.trim/)
  })
})

describe('what is said when GitHub leaves people off', () => {
  const same = (l: string) => l
  it('names them and the reason the backend gave', () => {
    expect(notAssigned(['jdoe'], 'your account cannot assign people in this repository', same)).toBe(
      'GitHub did not assign jdoe: your account cannot assign people in this repository.',
    )
  })
  it('has a plain reason when the backend gave none, and lists several', () => {
    expect(notAssigned(['jdoe', 'mgarcia'], null, (l) => l.toUpperCase())).toBe('GitHub did not assign JDOE, MGARCIA: they cannot be assigned in this repository.')
  })
  it('warns before the click that the issues go without assignees', () => {
    expect(noAssigningNote('jsmith/paper')).toContain('created without assignees')
    expect(noAssigningNote('jsmith/paper')).toContain('jsmith/paper')
  })
})

import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { ConflictFile, GitHubRepoChoice, PullResult } from '../src/shared/types'
import {
  CANCELLED,
  CHECK_EVERY_MS,
  bothText,
  checkDue,
  choiceText,
  cloneFolder,
  cloneFolderName,
  emptyPicks,
  explainFailure,
  filterRepos,
  finishedOutcome,
  hasMarkers,
  joinPieces,
  lineEnding,
  nameFiles,
  noreplyEmail,
  identityFromAccount,
  authorName,
  kindOf,
  passages,
  pullOutcome,
  splitConflicts,
  startFile,
  undecided,
} from '../src/renderer/src/lib/sync'

// ---------------------------------------------------------------------------
// Real conflict markers: made by git itself, never typed by hand
// ---------------------------------------------------------------------------

const scratch = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-sync-test-'))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

function mergeFile(base: string, ours: string, theirs: string, ...flags: string[]): string {
  writeFileSync(path.join(scratch, 'base'), base)
  writeFileSync(path.join(scratch, 'ours'), ours)
  writeFileSync(path.join(scratch, 'theirs'), theirs)
  const r = spawnSync('git', ['merge-file', '-p', '-L', 'mine', '-L', 'base', '-L', 'theirs', ...flags, 'ours', 'base', 'theirs'], { cwd: scratch, encoding: 'utf8' })
  if (r.status === null || r.status < 0 || r.status > 127) throw new Error(`git merge-file failed: ${r.stderr}`)
  return r.stdout
}

const lines = (...l: string[]): string => l.join('\n') + '\n'

describe('what a person reads for each result of getting the latest', () => {
  const read = (r: PullResult): string => pullOutcome(r).text

  it('says nothing was missing when there is nothing incoming', () => {
    expect(pullOutcome({ state: 'current' })).toEqual({ tone: 'ok', text: expect.stringContaining('already have the latest') })
  })

  it('counts the versions and files brought in', () => {
    expect(read({ state: 'merged', versions: 1, files: ['a.qmd'] })).toContain('Brought in 1 version from your coauthors, which changed 1 file.')
    expect(read({ state: 'merged', versions: 3, files: ['a.qmd', 'b.qmd'] })).toContain('Brought in 3 versions from your coauthors, which changed 2 files.')
    expect(read({ state: 'merged', versions: 2, files: [] })).toContain('Brought in 2 versions from your coauthors.')
  })

  it('asks for a version first when files you changed are coming in too', () => {
    const one = pullOutcome({ state: 'needs_version', files: ['sections/_results.qmd'] })
    expect(one.tone).toBe('warn')
    expect(one.text).toContain('1 file you changed is also changed by your coauthors (_results.qmd)')
    expect(one.text).toContain('Save a version of it first')
    const many = read({ state: 'needs_version', files: ['a.qmd', 'b.qmd', 'c.qmd', 'd.qmd'] })
    expect(many).toContain('4 files you changed are also changed by your coauthors (a.qmd, b.qmd, c.qmd and 1 more)')
    expect(many).toContain('Save a version of them first')
  })

  it('sends a conflict to the choosing, and promises nothing is final yet', () => {
    const file = { path: 'a.qmd', kind: 'text', base: '', ours: '', theirs: '', merged: '' } as ConflictFile
    expect(read({ state: 'conflicts', files: [file] })).toBe('You and a coauthor changed the same words in 1 file. Choose what to keep in it: nothing is final until you finish.')
    expect(read({ state: 'conflicts', files: [file, file] })).toContain('in 2 files. Choose what to keep in each')
  })

  it('never uses git’s words', () => {
    const all: PullResult[] = [
      { state: 'current' },
      { state: 'merged', versions: 2, files: ['a'] },
      { state: 'needs_version', files: ['a'] },
      { state: 'conflicts', files: [{ path: 'a', kind: 'text', base: '', ours: '', theirs: '', merged: '' }] },
    ]
    for (const r of all) expect(read(r)).not.toMatch(/\b(pull|merge|commit|branch)\b/i)
    expect(finishedOutcome(2, 1).text).not.toMatch(/\b(pull|merge|commit|branch)\b/i)
    expect(CANCELLED.text).not.toMatch(/\b(pull|merge|commit|branch)\b/i)
    expect(finishedOutcome(1, 0).text).toBe('Done: 1 version from your coauthors is in, and your choices are saved as a version.')
  })

  it('names files in a sentence', () => {
    expect(nameFiles([])).toBe('')
    expect(nameFiles(['x/a.qmd'])).toBe('a.qmd')
    expect(nameFiles(['a', 'b'])).toBe('a and b')
  })
})

describe('explaining a failure', () => {
  it('knows a missing name and email, from saving or from getting the latest', () => {
    expect(explainFailure('Git does not know your name and email yet, and every version is saved with them.\n  git config --global user.name "x"').kind).toBe('identity')
    expect(explainFailure('Git does not know your name and email yet, and getting the latest versions makes a merge version').kind).toBe('identity')
  })

  it('says a paper with no remote is not connected, keeping the backend’s words under Details', () => {
    const f = explainFailure('This paper has no remote, so there are no coauthors’ versions to get. Open the paper from GitHub, or add a remote in Terminal.')
    expect(f.kind).toBe('noremote')
    expect(f.sentence).not.toMatch(/remote|Terminal/)
    expect(f.details).toContain('add a remote in Terminal')
  })

  it('says offline in a sentence and puts the raw text under Details', () => {
    const raw = 'Could not reach the remote to look for new versions. Git said:\nfatal: unable to access https://github.com/x/y.git/: Could not resolve host: github.com'
    const f = explainFailure(raw)
    expect(f.kind).toBe('offline')
    expect(f.sentence).toMatch(/^Could not reach GitHub\. Check your internet connection/)
    expect(f.sentence).not.toContain('fatal')
    expect(f.details).toBe(raw)
    expect(explainFailure('The remote did not answer within two minutes. Check the connection, then get the latest again.').kind).toBe('offline')
  })

  it('knows a sign-in that GitHub did not accept, before it says offline', () => {
    const f = explainFailure('Could not reach the remote to look for new versions. Git said:\nfatal: Authentication failed for https://github.com/x/y.git/')
    expect(f.kind).toBe('signin')
    expect(f.sentence).toContain('Sign in to GitHub')
    expect(explainFailure('fatal: could not read Username for https://github.com: terminal prompts disabled').kind).toBe('signin')
    expect(explainFailure('remote: Repository not found.\nfatal: repository not found').kind).toBe('signin')
  })

  it('passes any other sentence through, with git’s text as the details', () => {
    const f = explainFailure('The latest versions could not be brought in. Git said:\nerror: something odd')
    expect(f.kind).toBe('other')
    expect(f.sentence).toBe('The latest versions could not be brought in.')
    expect(f.details).toBe('error: something odd')
    expect(explainFailure('error: Getting the latest is already under way.').sentence).toBe('Getting the latest is already under way.')
    expect(explainFailure('').sentence).toBe('Something went wrong.')
  })

  it('makes the private address GitHub keeps for a person: with the account number when it is known', () => {
    expect(noreplyEmail('jdoe', 4242)).toBe('4242+jdoe@users.noreply.github.com')
    expect(noreplyEmail('jdoe', null)).toBe('jdoe@users.noreply.github.com')
    expect(noreplyEmail('jdoe')).toBe('jdoe@users.noreply.github.com')
  })

  it('offers the account’s name and public email, or the private address when the email is not public', () => {
    expect(identityFromAccount({ login: 'jdoe', name: 'Jane Doe', id: 4242, email: 'jane@example.org' })).toEqual({ name: 'Jane Doe', email: 'jane@example.org' })
    expect(identityFromAccount({ login: 'jdoe', name: 'Jane Doe', id: 4242, email: null })).toEqual({ name: 'Jane Doe', email: '4242+jdoe@users.noreply.github.com' })
    expect(identityFromAccount({ login: 'jdoe', name: null, id: null, email: null })).toEqual({ name: 'jdoe', email: 'jdoe@users.noreply.github.com' })
  })

  it('decides by the kind the backend names, and reads the text only when none arrives', () => {
    const said = 'Some sentence the backend wrote.'
    expect(explainFailure(said, 'offline')).toMatchObject({ kind: 'offline', details: said })
    expect(explainFailure(said, 'signed-out').kind).toBe('signin')
    expect(explainFailure(said, 'no-access').kind).toBe('noaccess')
    expect(explainFailure(said, 'no-remote').kind).toBe('noremote')
    expect(explainFailure(said, 'identity').kind).toBe('identity')
    expect(explainFailure(said, 'unfinished').kind).toBe('unfinished')
    expect(explainFailure(said, 'behind').kind).toBe('behind')
    // the kind wins over what the words look like
    expect(explainFailure('Could not reach the remote', 'no-access').kind).toBe('noaccess')
    // "other" shows the backend's own sentence
    expect(explainFailure(said, 'other')).toMatchObject({ kind: 'other', sentence: said })
    // no kind (an older backend, or an unknown one): the text decides
    expect(explainFailure('Could not resolve host: github.com', null).kind).toBe('offline')
    expect(explainFailure('Could not resolve host: github.com', 'something-new').kind).toBe('offline')
    expect(kindOf(undefined)).toBeNull()
  })

  it('shows a coauthor by name when the author is their GitHub login or their email', () => {
    const people = [{ name: 'Jane Doe', email: 'jdoe@example.org', github: 'jdoe' }, { name: 'Maria Garcia', email: null, github: null }]
    expect(authorName('jdoe', people)).toBe('Jane Doe')
    expect(authorName('@JDoe', people)).toBe('Jane Doe')
    expect(authorName('jdoe@example.org', people)).toBe('Jane Doe')
    expect(authorName('Jane D.', people)).toBe('Jane D.')
    expect(authorName('Somebody Else', [])).toBe('Somebody Else')
    expect(authorName(null, people)).toBeNull()
    expect(authorName('', people)).toBeNull()
  })
})

describe('how often GitHub is asked about new versions', () => {
  const at = Date.parse('2026-12-06T10:00:00Z')
  it('looks when the paper opens or when asked, unless a look is under way', () => {
    expect(checkDue(at, at - 1000, false, 'open')).toBe(true)
    expect(checkDue(at, at - 1000, false, 'asked')).toBe(true)
    expect(checkDue(at, null, true, 'open')).toBe(false)
    expect(checkDue(at, null, true, 'focus')).toBe(false)
  })
  it('looks when the window is regained after the fetch cooldown', () => {
    expect(checkDue(at, null, false, 'focus')).toBe(true)
    expect(checkDue(at, at - (CHECK_EVERY_MS - 1), false, 'focus')).toBe(false)
    expect(checkDue(at, at - CHECK_EVERY_MS, false, 'focus')).toBe(true)
  })
})

describe('searching the repositories', () => {
  const repos: GitHubRepoChoice[] = [
    { slug: 'jsmith/tactics-paper', private: true, description: 'Thompson sampling manuscript', updated: null },
    { slug: 'jsmith/notes', private: false, description: null, updated: null },
    { slug: 'jdoe/Docking-SI', private: false, description: 'Supporting information', updated: null },
  ]
  it('gives every repository for an empty search', () => {
    expect(filterRepos(repos, '')).toEqual(repos)
    expect(filterRepos(repos, '   ')).toEqual(repos)
  })
  it('matches the name or the description, in any case', () => {
    expect(filterRepos(repos, 'DOCKING').map((r) => r.slug)).toEqual(['jdoe/Docking-SI'])
    expect(filterRepos(repos, 'thompson').map((r) => r.slug)).toEqual(['jsmith/tactics-paper'])
    expect(filterRepos(repos, 'jsmith').map((r) => r.slug)).toEqual(['jsmith/tactics-paper', 'jsmith/notes'])
  })
  it('wants every word', () => {
    expect(filterRepos(repos, 'jsmith manuscript').map((r) => r.slug)).toEqual(['jsmith/tactics-paper'])
    expect(filterRepos(repos, 'jsmith nothing')).toEqual([])
  })
  it('names the folder a repository is copied into, in full', () => {
    expect(cloneFolderName('jsmith/tactics-paper')).toBe('tactics-paper')
    expect(cloneFolderName('jsmith/paper.git')).toBe('paper')
    expect(cloneFolderName('nonsense')).toBeNull()
    expect(cloneFolder('/Users/me/Papers/', 'jsmith/paper')).toBe('/Users/me/Papers/paper')
    expect(cloneFolder('C:\\Papers', 'jsmith/paper', true)).toBe('C:\\Papers\\paper')
    expect(cloneFolder('', 'jsmith/paper')).toBeNull()
  })
})

describe('cutting a conflicted file into passages', () => {
  // far enough apart that git keeps them as two passages
  const middle = ['The middle stays.', 'Nothing else.', 'Still the same.', 'Also the same.', 'And again.']
  const base = lines('# Results', '', 'Recovery rose.', ...middle, 'The end is here.')
  const ours = lines('# Results', '', 'Recovery rose a lot.', ...middle, 'My ending.')
  const theirs = lines('# Results', '', 'Recovery rose sharply.', ...middle, 'Their ending.')

  it('finds two passages and the text between them', () => {
    const merged = mergeFile(base, ours, theirs)
    const pieces = splitConflicts(merged)!
    expect(pieces.map((p) => p.kind)).toEqual(['text', 'passage', 'text', 'passage'])
    expect(passages(pieces)).toEqual([
      { ours: 'Recovery rose a lot.\n', theirs: 'Recovery rose sharply.\n' },
      { ours: 'My ending.\n', theirs: 'Their ending.\n' },
    ])
    expect(pieces[0]).toEqual({ kind: 'text', text: '# Results\n\n' })
    expect(pieces[2]).toEqual({ kind: 'text', text: lines(...middle) })
  })

  it('joins the choices back: mine, theirs, both, and an edit', () => {
    const pieces = splitConflicts(mergeFile(base, ours, theirs))!
    const [a, b] = passages(pieces)
    const picks = emptyPicks(pieces)
    expect(undecided(picks)).toBe(2)
    expect(joinPieces(pieces, picks)).toBeNull() // nothing decided yet: nothing to join
    picks[0] = { choice: 'ours', text: choiceText(a, 'ours'), edited: false }
    expect(joinPieces(pieces, picks)).toBeNull() // one left
    picks[1] = { choice: 'theirs', text: choiceText(b, 'theirs'), edited: false }
    expect(undecided(picks)).toBe(0)
    expect(joinPieces(pieces, picks)).toBe(lines('# Results', '', 'Recovery rose a lot.', ...middle, 'Their ending.'))
    picks[0] = { choice: 'both', text: choiceText(a, 'both'), edited: false }
    picks[1] = { choice: 'ours', text: choiceText(b, 'ours'), edited: false }
    expect(joinPieces(pieces, picks)).toBe(
      lines('# Results', '', 'Recovery rose a lot.', 'Recovery rose sharply.', ...middle, 'My ending.'),
    )
    picks[0] = { choice: 'both', text: 'Recovery rose a lot, and sharply.\n', edited: true }
    expect(joinPieces(pieces, picks)).toContain('Recovery rose a lot, and sharply.\nThe middle stays.')
  })

  it('treats a hand-edited passage as decided, even with no choice', () => {
    const pieces = splitConflicts(mergeFile(base, ours, theirs))!
    const picks = emptyPicks(pieces)
    picks[0] = { choice: null, text: 'Typed.\n', edited: true }
    picks[1] = { choice: null, text: '', edited: true }
    expect(undecided(picks)).toBe(0)
    expect(joinPieces(pieces, picks)).toBe('# Results\n\nTyped.\n' + lines(...middle))
  })

  it('keeps carriage returns: a file with CRLF line endings comes back with them', () => {
    const crlf = (t: string): string => t.replace(/\n/g, '\r\n')
    const merged = mergeFile(crlf(base), crlf(ours), crlf(theirs))
    expect(merged).toContain('\r\n')
    const pieces = splitConflicts(merged)!
    expect(passages(pieces)[0]).toEqual({ ours: 'Recovery rose a lot.\r\n', theirs: 'Recovery rose sharply.\r\n' })
    const picks = emptyPicks(pieces).map((_, i) => ({ choice: 'both' as const, text: choiceText(passages(pieces)[i], 'both', '\r\n'), edited: false }))
    const joined = joinPieces(pieces, picks)!
    expect(joined).toBe(crlf(lines('# Results', '', 'Recovery rose a lot.', 'Recovery rose sharply.', ...middle, 'My ending.', 'Their ending.')))
    expect(joined.replace(/\r\n/g, '')).not.toContain('\n')
    expect(lineEnding(joined)).toBe('\r\n')
    expect(lineEnding('one\ntwo\n')).toBe('\n')
    expect(lineEnding('no ending')).toBe('\n')
  })

  it('puts a line ending between both sides when mine lacks one', () => {
    expect(bothText('mine', 'theirs\n')).toBe('mine\ntheirs\n')
    expect(bothText('mine', 'theirs', '\r\n')).toBe('mine\r\ntheirs')
    expect(bothText('mine\n', 'theirs\n')).toBe('mine\ntheirs\n')
    expect(bothText('', 'theirs\n')).toBe('theirs\n')
    expect(bothText('mine\n', '')).toBe('mine\n')
  })

  it('handles a passage at the end of a file with no final line ending', () => {
    const b = 'Intro.\nThe end is here.'
    const o = 'Intro.\nMy ending.'
    const t = 'Intro.\nTheir ending.'
    const merged = mergeFile(b, o, t)
    const pieces = splitConflicts(merged)!
    expect(pieces.map((p) => p.kind)).toEqual(['text', 'passage'])
    const [p] = passages(pieces)
    const sides = { ours: o, theirs: t }
    const pick = (choice: 'ours' | 'theirs' | 'both') => [{ choice, text: choiceText(p, choice), edited: false }]
    // as git printed it, the passage ends in a line ending that neither side has
    expect(joinPieces(pieces, pick('ours'), sides)).toBe(o)
    expect(joinPieces(pieces, pick('theirs'), sides)).toBe(t)
    expect(joinPieces(pieces, pick('both'), sides)).toBe('Intro.\nMy ending.\nTheir ending.')
    // a passage with something after it is not touched
    const mid = splitConflicts(mergeFile(base, ours, theirs))!
    const picks = emptyPicks(mid).map((_, i) => ({ choice: 'ours' as const, text: passages(mid)[i].ours, edited: false }))
    expect(joinPieces(mid, picks, { ours, theirs })).toBe(ours)
  })

  it('reads a diff3 conflict without the text both started from', () => {
    const merged = mergeFile(base, ours, theirs, '--diff3')
    expect(merged).toContain('|||||||')
    const pieces = splitConflicts(merged)!
    expect(passages(pieces)[0]).toEqual({ ours: 'Recovery rose a lot.\n', theirs: 'Recovery rose sharply.\n' })
  })

  it('does not take a heading underline for a separator', () => {
    const merged = mergeFile('Title\nA line.\n', 'Title\nMine.\n', 'Title\nTheirs.\n')
    const text = merged.replace('Title\n', 'Title\n=======\n').replace(/^Title\n=======\n/, 'Title\n=======\n')
    const pieces = splitConflicts(text)!
    expect(pieces[0]).toEqual({ kind: 'text', text: 'Title\n=======\n' })
    expect(passages(pieces)).toEqual([{ ours: 'Mine.\n', theirs: 'Theirs.\n' }])
  })

  it('refuses markers that are not whole', () => {
    expect(splitConflicts('a\n<<<<<<< mine\nx\n=======\ny\n')).toBeNull()
    expect(splitConflicts('a\n<<<<<<< mine\nx\n<<<<<<< again\ny\n=======\nz\n>>>>>>> t\n')).toBeNull()
    expect(splitConflicts('<<<<<<< mine\nx\n')).toBeNull()
  })

  it('has one text piece when there is no conflict at all', () => {
    expect(splitConflicts('just text\nno markers\n')).toEqual([{ kind: 'text', text: 'just text\nno markers\n' }])
    expect(splitConflicts('')).toEqual([])
  })

  it('starts a file from its merged text, or from nothing when it cannot be cut', () => {
    const merged = mergeFile(base, ours, theirs)
    const file = (over: Partial<ConflictFile>): ConflictFile => ({ path: 'a.qmd', kind: 'text', base, ours, theirs, merged, ...over })
    expect(startFile(file({})).picks).toHaveLength(2)
    expect(startFile(file({ kind: 'binary', merged: null }))).toEqual({ pieces: null, picks: [] })
    expect(startFile(file({ kind: 'deleted', ours: null }))).toEqual({ pieces: null, picks: [] })
    expect(startFile(file({ merged: 'no markers' }))).toEqual({ pieces: null, picks: [] })
    expect(startFile(file({ merged: '<<<<<<< x\nnever closed' }))).toEqual({ pieces: null, picks: [] })
  })

  it('knows when a text still has markers', () => {
    expect(hasMarkers(mergeFile(base, ours, theirs))).toBe(true)
    expect(hasMarkers('Title\n=======\nA line.\n')).toBe(false)
    expect(hasMarkers(ours)).toBe(false)
  })
})

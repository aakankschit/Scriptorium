import { describe, expect, it } from 'vitest'
import { draftSummary, findNear, since, slug } from '../src/renderer/src/lib/versionText'

const DAY = 86_400_000

describe('how long ago', () => {
  const now = Date.parse('2026-11-14T12:00:00Z')
  it('says hours, days, months and years in words', () => {
    expect(since('2026-11-14T11:59:30Z', now)).toBe('just now')
    expect(since('2026-11-14T09:00:00Z', now)).toBe('3 hours ago')
    expect(since(new Date(now - DAY).toISOString(), now)).toBe('yesterday')
    expect(since(new Date(now - 12 * DAY).toISOString(), now)).toBe('12 days ago')
    expect(since(new Date(now - 90 * DAY).toISOString(), now)).toBe('3 months ago')
    expect(since(new Date(now - 800 * DAY).toISOString(), now)).toBe('2 years ago')
    expect(since(null, now)).toBe('')
    expect(since('not a date', now)).toBe('')
  })
})

describe('a draft title for a version', () => {
  it('names the comments it holds, at most four', () => {
    expect(draftSummary(['a.qmd'], ['WJ3.08', 'DM2.19'])).toBe('Revise for WJ3.08, DM2.19')
    expect(draftSummary([], ['A1.01', 'A1.02', 'A1.03', 'A1.04', 'A1.05', 'A1.06'])).toBe('Revise for A1.01, A1.02, A1.03, A1.04 and 2 more')
  })
  it('else names the files, by their names', () => {
    expect(draftSummary(['sections/_results.qmd', 'references.bib'], [])).toBe('Edit _results.qmd, references.bib')
    expect(draftSummary(['a', 'b', 'c', 'd', 'e'], [])).toBe('Edit a, b and 3 more files')
    expect(draftSummary([], [])).toBe('')
  })
})

describe('the tag a name becomes', () => {
  it('is lower case, with anything else made a dash', () => {
    expect(slug('Revision 1')).toBe('revision-1')
    expect(slug('  Submitted to JCTC!  ')).toBe('submitted-to-jctc')
    expect(slug('v2.1_final')).toBe('v2.1_final')
    expect(slug('!!!')).toBe('')
    expect(slug('x'.repeat(80)).length).toBe(60)
  })
})

describe('finding the words of a change near its line', () => {
  const text = 'one well\ntwo\nthree well\nfour\nfive well\n'
  it('takes the one place the words are', () => {
    expect(findNear(text, 'three', 9)).toBe(text.indexOf('three'))
  })
  it('takes the nearest of several to the line', () => {
    expect(findNear(text, 'well', 1)).toBe(text.indexOf('well'))
    expect(findNear(text, 'well', 3)).toBe(text.indexOf('three well') + 6)
    expect(findNear(text, 'well', 5)).toBe(text.lastIndexOf('well'))
  })
  it('finds nothing for words that are not there, or none', () => {
    expect(findNear(text, 'six', 1)).toBe(-1)
    expect(findNear(text, '', 1)).toBe(-1)
  })
})

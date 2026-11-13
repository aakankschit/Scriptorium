import { describe, expect, it } from 'vitest'
import {
  BACKEND_TOO_OLD,
  citationsIn,
  citeText,
  collectionTree,
  fitsBare,
  inPaperAlready,
  insertCitation,
  insideOpenSpan,
  isCrossRef,
  keyIndex,
  knownAs,
  matchReferences,
  partialAt,
  partialEnd,
  refreshSentence,
  refsFrom,
  zoteroWords,
} from '../src/renderer/src/lib/citations'
import type { RefEntry, RefIndex, ZoteroItem, ZoteroStatus } from '../src/shared/types'

const entry = (key: string, more: Partial<RefEntry> = {}): RefEntry => ({
  key, type: 'article', title: '', authors: '', year: '', container: '', doi: '', line: 1, file: 'references.bib', ...more,
})

describe('keys in the text (the backend’s R1 and R2)', () => {
  it('writes a key bare when Pandoc reads all of it, and in braces when it would not', () => {
    for (const key of ['smith2020', 'smith:2020:J.Chem', 'a-b_c', '_x', '9lives', 'x', 'a/b', 'tag:x/y:1']) {
      expect(fitsBare(key), key).toBe(true)
      expect(citeText(key)).toBe('@' + key)
    }
    for (const key of ['smith:2021:J.Chem.', "o'brien2020", 'a..b', '-a', 'a b', 'a:', 'é2020', 'Smith.2020.']) {
      expect(fitsBare(key), key).toBe(false)
      expect(citeText(key)).toBe('@{' + key + '}')
    }
    expect(fitsBare('')).toBe(false)
  })

  it('refuses a key no citation can name', () => {
    expect(() => citeText('')).toThrow()
    expect(() => citeText('a{b')).toThrow(/brace/)
    expect(() => citeText('a}b')).toThrow(/brace/)
  })
})

describe('cross-references', () => {
  it('are Quarto’s prefixes followed by a hyphen', () => {
    for (const key of ['fig-scatter', 'tbl-x', 'sec-intro', 'eq-energy', 'thm-a', 'lst-code']) expect(isCrossRef(key), key).toBe(true)
    for (const key of ['fig', 'figure-1', 'smith2020', 'Fig-x', 'sect-a', 'fig_x']) expect(isCrossRef(key), key).toBe(false)
  })
})

describe('the citations of a text', () => {
  const keys = (text: string): string[] => citationsIn(text).map((c) => c.key)

  it('finds bare keys by R1’s grammar: a period that ends the sentence is not part of the key', () => {
    expect(keys('As @smith2020 showed. And [@a; @b, p. 3].')).toEqual(['smith2020', 'a', 'b'])
    expect(keys('Shown by @smith:2021:J.Chem.')).toEqual(['smith:2021:J.Chem'])
    expect(keys('See @lee2021: it agrees.')).toEqual(['lee2021'])
  })

  it('finds a braced key whole, whatever is in the braces', () => {
    const [c] = citationsIn('Shown [@{smith:2021:J.Chem.}].')
    expect(c).toEqual({ from: 7, to: 28, key: 'smith:2021:J.Chem.', braced: true })
    expect(keys("by @{o'brien 2020} and @{}")).toEqual(["o'brien 2020"])
  })

  it('gives where each token is, without the suppress-author hyphen', () => {
    const text = 'As [-@smith2020] says'
    const [c] = citationsIn(text)
    expect(text.slice(c.from, c.to)).toBe('@smith2020')
    expect(c.braced).toBe(false)
  })

  it('takes no e-mail address for a citation', () => {
    expect(keys('Write to ada@example.org or a.b@c.de, or j_x@y.z, or 9@x.')).toEqual([])
    expect(keys('(@smith2020) "@lee" -@kim')).toEqual(['smith2020', 'lee', 'kim'])
  })

  it('finds keys that begin with a digit or an underscore, and cross-references too', () => {
    expect(keys('@2020smith @_x @fig-scatter')).toEqual(['2020smith', '_x', 'fig-scatter'])
  })

  it('needs something after the @', () => {
    expect(keys('@ @. @{ @-x')).toEqual([])
  })
})

describe('the citation being typed', () => {
  const at = (before: string, after = '') => partialAt(before + after, before.length)

  it('is the @ and what follows it up to the cursor', () => {
    expect(at('As @')).toEqual({ from: 3, to: 4, typed: '' })
    expect(at('As [@smi')).toEqual({ from: 4, to: 8, typed: 'smi' })
    expect(at('As @{smi')).toEqual({ from: 3, to: 8, typed: 'smi' })
    expect(at('@smi')).toEqual({ from: 0, to: 4, typed: 'smi' })
  })

  it('keeps going through punctuation that more of the key may follow', () => {
    expect(at('see @smith:')?.typed).toBe('smith:')
    expect(at('see @smith:2021:J.Chem.')?.typed).toBe('smith:2021:J.Chem.')
    expect(at('see @{smith:2021:J.Chem.')?.typed).toBe('smith:2021:J.Chem.')
  })

  it('is not a cross-reference, nor an e-mail address, nor anything after a space', () => {
    expect(at('as @fig')?.typed).toBe('fig')
    expect(at('as @fig-')).toBeNull()
    expect(at('as @sec-int')).toBeNull()
    expect(at('ada@exa')).toBeNull()
    expect(at('a.@x')).toBeNull()
    expect(at('as @smith ')).toBeNull()
    expect(at('no at sign')).toBeNull()
  })

  it('ends past the brace the editor closes @{ with', () => {
    const text = 'as @{smi} more'
    const partial = partialAt(text, 8)!
    expect(partialEnd(text, partial)).toBe(9)
    const bare = 'as @smi} more'
    expect(partialEnd(bare, partialAt(bare, 7)!)).toBe(7)
  })

  it('is not taken for one inside inline code or maths that is still being typed', () => {
    expect(insideOpenSpan('Run `x = ')).toBe(true)
    expect(insideOpenSpan('Run `x` then ')).toBe(false)
    expect(insideOpenSpan('So $x')).toBe(true)
    expect(insideOpenSpan('So $x$ and ')).toBe(false)
    expect(insideOpenSpan('So $$x')).toBe(true)
    expect(insideOpenSpan('It costs $ 5, as ')).toBe(false)
    expect(insideOpenSpan('Escaped \\$x and ')).toBe(false)
    expect(insideOpenSpan('As ')).toBe(false)
  })
})

describe('putting a citation into the text', () => {
  it('replaces a citation being typed with the keys, no brackets added', () => {
    expect(insertCitation('as @smi', 7, ['smith2020'], { from: 3, to: 7 })).toEqual({ from: 3, to: 7, insert: '@smith2020' })
    expect(insertCitation('as [@smi]', 8, ['smith2020', 'lee:2021.'], { from: 4, to: 8 })).toEqual({ from: 4, to: 8, insert: '@smith2020; @{lee:2021.}' })
  })

  it('adds to a bracket group that already holds a citation, before its ]', () => {
    const text = 'as [see @a, p. 3] shows'
    expect(insertCitation(text, 16, ['b'])).toEqual({ from: 16, to: 16, insert: '; @b' })
    // from anywhere in the group
    expect(insertCitation('x [@a; @b] y', 5, ['c', 'd'])).toEqual({ from: 9, to: 9, insert: '; @c; @d' })
  })

  it('makes a new group, after a space when the text before needs one', () => {
    expect(insertCitation('as shown.', 8, ['smith2020'])).toEqual({ from: 8, to: 8, insert: ' [@smith2020]' })
    expect(insertCitation('as shown .', 9, ['a'])).toEqual({ from: 9, to: 9, insert: '[@a]' })
    expect(insertCitation('as shown (', 10, ['a'])).toEqual({ from: 10, to: 10, insert: '[@a]' })
    expect(insertCitation('one\ntwo', 4, ['a'])).toEqual({ from: 4, to: 4, insert: '[@a]' })
    expect(insertCitation('', 0, ['a'])).toEqual({ from: 0, to: 0, insert: '[@a]' })
  })

  it('does not take a link, a cross-reference group or a closed group for a citation group', () => {
    expect(insertCitation('see [the docs](x) now', 13, ['a']).insert).toBe(' [@a]')
    expect(insertCitation('see [@fig-x] now', 9, ['a']).insert).toBe(' [@a]')
    expect(insertCitation('[@a] then', 9, ['b'])).toEqual({ from: 9, to: 9, insert: ' [@b]' })
  })

  it('writes each key as Pandoc can read it, and writes nothing when one key cannot be cited', () => {
    expect(insertCitation('x', 1, ['smith:2021:J.Chem.']).insert).toBe(' [@{smith:2021:J.Chem.}]')
    expect(() => insertCitation('x', 1, ['good', 'bad}'])).toThrow()
    expect(() => insertCitation('x', 1, [])).toThrow()
  })
})

describe('matching the paper’s references to what is typed', () => {
  const entries = [
    entry('zhou2019', { authors: 'Zhou', year: '2019', title: 'Smith chart methods' }),
    entry('smith2020', { authors: 'Smith et al.', year: '2020', title: 'Adaptive selection' }),
    entry('asmith2018', { authors: 'Asmith', year: '2018', title: 'Something' }),
    entry('Lee2021', { authors: 'Lee and Kim', year: '2021', title: 'Gaussian processes' }),
  ]

  it('takes key prefixes first, then keys holding the word, then the rest; ties by key', () => {
    expect(matchReferences(entries, 'smith', 10).map((e) => e.key)).toEqual(['smith2020', 'asmith2018', 'zhou2019'])
  })

  it('needs every word, in any field, ignoring case', () => {
    expect(matchReferences(entries, 'GAUSSIAN 2021', 10).map((e) => e.key)).toEqual(['Lee2021'])
    expect(matchReferences(entries, 'kim lee', 10).map((e) => e.key)).toEqual(['Lee2021'])
    expect(matchReferences(entries, 'gaussian 2020', 10)).toEqual([])
  })

  it('gives the first by key for an empty query, at most `limit`, and leaves the list as it was', () => {
    const before = entries.map((e) => e.key)
    expect(matchReferences(entries, '  ', 2).map((e) => e.key)).toEqual(['asmith2018', 'Lee2021'])
    expect(matchReferences(entries, 's', 1)).toHaveLength(1)
    expect(entries.map((e) => e.key)).toEqual(before)
  })
})

describe('whether a key is known', () => {
  const index = keyIndex([entry('Smith2020'), entry('lee2021'), entry('LEE2021')])
  const refs: RefIndex = {
    files: ['references.bib'], target: 'references.bib', entries: [entry('Smith2020')], duplicates: [], problems: [], link: { library: null, collection: null, exporter: null },
  }

  it('reads the paper’s index as it is, or its keys', () => {
    expect(knownAs(refs, 'Smith2020').as).toBe('known')
    expect(knownAs(refs, 'smith2020')).toEqual({ as: 'case', entry: expect.objectContaining({ key: 'Smith2020' }) })
    expect(knownAs(refs, 'other').as).toBe('unknown')
  })

  it('is known only when spelled exactly so: Pandoc tells cases apart', () => {
    expect(knownAs(index, 'Smith2020')).toEqual({ as: 'known', entry: expect.objectContaining({ key: 'Smith2020' }) })
    expect(knownAs(index, 'smith2020')).toEqual({ as: 'case', entry: expect.objectContaining({ key: 'Smith2020' }) })
    expect(knownAs(index, 'LEE2021').as).toBe('known')
    expect(knownAs(index, 'Lee2021')).toEqual({ as: 'case', entry: expect.objectContaining({ key: 'lee2021' }) })
    expect(knownAs(index, 'nobody')).toEqual({ as: 'unknown', entry: null })
  })
})

describe('a Zotero row the paper already has', () => {
  const row = (key: string | null, more: Partial<ZoteroItem> = {}): ZoteroItem => ({
    library: 'user', item: 'AAAA1111', key, type: 'journalArticle', title: '', creators: '', year: '', container: '', doi: '',
    library_name: 'My Library', in_paper: false, ...more,
  })
  const entries = [entry('smith2021', { title: 'Stacking {Gaussian} processes', doi: '10.1000/example' }), entry('mine2000', { title: 'My notes' })]

  it('is the same key and the same work, by DOI, else by title, else taken as the same', () => {
    expect(inPaperAlready(entries, row('Smith2021', { doi: '10.1000/EXAMPLE' }))).toBe(true)
    expect(inPaperAlready(entries, row('smith2021', { doi: '10.1000/other' }))).toBe(false)
    expect(inPaperAlready(entries, row('mine2000', { title: 'My  notes!' }))).toBe(true)
    expect(inPaperAlready(entries, row('mine2000', { title: 'Something else entirely' }))).toBe(false)
    expect(inPaperAlready(entries, row('mine2000'))).toBe(true)
    expect(inPaperAlready(entries, row('other'))).toBe(false)
    expect(inPaperAlready(entries, row(null))).toBe(false)
  })
})

describe('where the backend and Zotero stand', () => {
  const index: RefIndex = { files: ['references.bib'], target: 'references.bib', entries: [], duplicates: [], problems: [], link: { library: null, collection: null, exporter: null } }

  it('keeps the index, or says the backend is too old without calling it an error', () => {
    expect(refsFrom({ ok: true, result: index })).toEqual({ refs: index, refsOld: false, refsError: null })
    expect(refsFrom({ ok: false, message: "no method 'refs.list'", kind: null, code: -32601 })).toEqual({ refs: null, refsOld: true, refsError: null })
    expect(refsFrom({ ok: false, message: 'error: the file cannot be read', kind: null, code: 1 })).toEqual({ refs: null, refsOld: false, refsError: 'the file cannot be read' })
  })

  it('says nothing of a Zotero that works, and in a sentence what is wrong otherwise', () => {
    const status = (state: ZoteroStatus['state'], message: string | null = null): ZoteroStatus => ({
      state, message, version: null, better_bibtex: null, libraries: [], link: index.link, exporter: null,
    })
    expect(zoteroWords(status('ok'), false)).toBeNull()
    expect(zoteroWords(null, false)).toBeNull()
    expect(zoteroWords(status('closed', 'error: Zotero is not open.'), false)).toContain('Zotero is not open')
    expect(zoteroWords(status('off', 'error: Switch it on in Settings.'), false)).toBe('Switch it on in Settings.')
    expect(zoteroWords(status('ok'), true)).toBe(BACKEND_TOO_OLD)
  })
})

describe('collections and refreshes, in the window', () => {
  it('lists each collection under its parent', () => {
    const c = (key: string, name: string, parent: string | null = null) => ({ key, name, parent, items: 0 })
    const tree = collectionTree([c('B', 'Beta'), c('A1', 'Inner', 'A'), c('A', 'Alpha'), c('X', 'Orphan', 'GONE')])
    expect(tree.map((t) => [t.collection.key, t.depth])).toEqual([['A', 0], ['A1', 1], ['B', 0], ['X', 0]])
  })

  it('says what a refresh did in a sentence', () => {
    expect(refreshSentence({ file: 'r.bib', updated: ['a', 'b', 'c'], added: ['d', 'e'], unchanged: 28, unknown: [], conflicts: [], failed: [], exporter: 'zotero', skipped: null })).toBe(
      '3 updated, 2 added, 28 unchanged',
    )
  })
})
